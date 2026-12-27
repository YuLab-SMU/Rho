// The resident CLI, its child processes and the WebUI it serves outlive the
// .app that launched them. Never switch the files under an existing process.
const { createHash } = require('node:crypto');
const fs = require('node:fs');
const { join, resolve, sep, isAbsolute } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');

// One canonical traversal for packaging, runtime verification and Windows
// staging. Windows doesn't ship service links, including directory junctions.
function* entries(root, windows, relative = '') {
  const path = join(root, relative);
  const stat = fs.lstatSync(path);
  if (stat.isSymbolicLink()) {
    const target = fs.readlinkSync(path);
    if (windows || !resolve(path, '..', target).startsWith(root + sep) || isAbsolute(target))
      throw new Error('External service link.');
    yield { header: ['link', relative, target] };
  } else if (stat.isDirectory()) {
    yield { header: ['dir', relative] };
    for (const name of fs.readdirSync(path).sort()) yield* entries(root, windows, relative ? relative + '/' + name : name);
  } else if (stat.isFile()) {
    yield { header: ['file', relative, stat.size, windows ? 0 : stat.mode & 0o111], path };
  } else throw new Error('Unexpected service file.');
}

function hashEntry(hash, { header, path }, chunk, bytes) {
  hash.update(JSON.stringify(header));
  if (!path) return;
  if (bytes) {
    hash.update(bytes);
    return;
  }
  const fd = fs.openSync(path, 'r');
  try {
    for (let count; (count = fs.readSync(fd, chunk)) > 0;) hash.update(chunk.subarray(0, count));
  } finally { fs.closeSync(fd); }
}

function fingerprint(root, windows = process.platform === 'win32') {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  for (const entry of entries(root, windows)) hashEntry(hash, entry, chunk);
  return hash.digest('hex');
}

// Cold Windows opens can each stall for milliseconds. Overlap small reads
// but feed SHA-256 in the same order as the packager. Limit pending file
// operations to 32 and small-file buffers to 8 MiB. Stream larger files.
async function windowsFiles(root, copyTo, onBatch) {
  const hash = copyTo ? null : createHash('sha256');
  const chunk = copyTo ? null : Buffer.allocUnsafe(1024 * 1024);
  const batch = [];
  let processed = 0;
  async function flush() {
    const results = await Promise.allSettled(batch.map(({ path, header }) => {
      if (!path) return;
      if (copyTo) return fs.promises.copyFile(path, join(copyTo, header[1]), fs.constants.COPYFILE_EXCL);
      if (header[2] <= 256 * 1024) return fs.promises.readFile(path);
    }));
    for (const [i, result] of results.entries()) {
      if (result.status === 'rejected') throw result.reason;
      if (!copyTo) hashEntry(hash, batch[i], chunk, result.value);
    }
    processed += batch.length;
    batch.length = 0;
    onBatch?.(processed);
  }
  for (const entry of entries(root, true)) {
    if (copyTo && !entry.path) fs.mkdirSync(join(copyTo, entry.header[1]));
    batch.push(entry);
    if (batch.length === 32) await flush();
  }
  if (batch.length) await flush();
  return copyTo ? processed : hash.digest('hex');
}

async function publish(staging, destination, windows) {
  // A transient Windows sharing violation must not discard an already
  // verified tree immediately. Never retry an integrity or copy failure.
  for (let attempt = 0; ; attempt++) {
    try { return await fs.promises.rename(staging, destination); }
    catch (error) {
      if (!windows || attempt >= 5 || !['EPERM', 'EBUSY', 'EACCES'].includes(error.code)) throw error;
      await delay(50 * 2 ** attempt);
    }
  }
}

async function retainedRuntime(resources, profile, expected, onFirstCopy) {
  const source = join(resources, 'service');
  const windows = process.platform === 'win32';
  if (expected !== undefined && (typeof expected !== 'string' || !/^[a-f0-9]{64}$/.test(expected)))
    throw new Error('Bundled runtime differs from its composition.');
  // The composition already names the intended Windows tree. Copy first,
  // then verify both trees before publishing, avoiding a serial cold pass.
  const id = windows && expected ? expected : fingerprint(source);
  if (expected && expected !== id) throw new Error('Bundled runtime differs from its composition.');
  const parent = join(profile, 'runtimes');
  const destination = join(parent, id);
  fs.mkdirSync(parent, { recursive: true, mode: 0o700 });
  if (!fs.lstatSync(parent).isDirectory()) throw new Error('Unexpected runtime directory.');
  const exists = fs.existsSync(destination);
  const staging = exists ? null : fs.mkdtempSync(join(parent, '.staging-'));
  try {
    const copy = join(staging ?? destination, 'service');
    let progress, count;
    if (staging) {
      if (windows) {
        progress = await onFirstCopy?.();
        count = await windowsFiles(source, copy, progress && (() => progress()));
      } else fs.cpSync(source, copy, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
    } else if (!fs.lstatSync(destination).isDirectory()) throw new Error('Unexpected runtime directory.');
    // Report entries in canonical order. Only advance after all pending
    // operations in a batch have settled, so closing can safely unwind it.
    const verify = (tree, offset) => windowsFiles(tree, undefined,
      progress && (n => progress(offset + n, expected ? count * 2 : count)));
    if (windows && expected && await verify(source, 0) !== id)
      throw new Error('Bundled runtime differs from its composition.');
    const checked = windows ? await verify(copy, expected ? count : 0) : fingerprint(copy);
    if (checked !== id)
      throw new Error(staging ? 'Incomplete service copy.' : 'The retained service files changed.');
    if (staging) await publish(staging, destination, windows);
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  }
  return destination;
}

module.exports = { retainedRuntime, fingerprint };
