// The resident CLI, its child processes and the WebUI it serves outlive the
// .app that launched them. Never switch the files under an existing process.
const { createHash } = require('node:crypto');
// The Windows service is a physical tree beside app.asar. Use the same
// filesystem semantics as the packager, including for names ending in .asar.
const fs = process.platform === 'win32' && process.versions.electron
  ? require('original-fs') : require('node:fs');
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

function hashEntry(hash, { header, path }, chunk, opened) {
  hash.update(JSON.stringify(header));
  if (!path) return;
  const fd = opened ?? fs.openSync(path, 'r');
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

// Cold opens dominate the first Windows verification. Queue at most 96
// descriptors per tree, including large files. Wait for the oldest at
// capacity and stream it through one buffer in the packager's order.
async function windowsFingerprint(root, onBatch) {
  const hash = createHash('sha256');
  const chunk = Buffer.allocUnsafe(1024 * 1024);
  const pending = [];
  let processed = 0;
  async function consume() {
    const { entry, fd, error } = await pending.shift();
    if (error) throw error;
    hashEntry(hash, entry, chunk, fd);
    if (++processed % 32 === 0) onBatch?.(processed);
  }
  try {
    for (const entry of entries(root, true)) {
      // Store errors as results until their turn. Later opens can fail
      // before an earlier one finishes.
      pending.push(entry.path ? new Promise(done => {
        fs.open(entry.path, 'r', (error, fd) => done({ entry, fd, error }));
      }) : { entry });
      if (pending.length === 96) await consume();
    }
    while (pending.length) await consume();
    if (processed % 32) onBatch?.(processed);
    return hash.digest('hex');
  } finally {
    for (const { fd, error } of await Promise.all(pending)) {
      if (!error && fd !== undefined) fs.closeSync(fd);
    }
  }
}

async function copyWindows(root, copyTo, onBatch) {
  const batch = [];
  let processed = 0;
  async function flush() {
    const results = await Promise.allSettled(batch.map(({ path, header }) =>
      path && fs.promises.copyFile(path, join(copyTo, header[1]), fs.constants.COPYFILE_EXCL)));
    for (const result of results) if (result.status === 'rejected') throw result.reason;
    processed += batch.length;
    batch.length = 0;
    onBatch?.();
  }
  for (const entry of entries(root, true)) {
    if (!entry.path) fs.mkdirSync(join(copyTo, entry.header[1]));
    batch.push(entry);
    if (batch.length === 32) await flush();
  }
  if (batch.length) await flush();
  return processed;
}

async function windowsFingerprints([source, copy], progress) {
  // The two digests are independent. Wait for both readers to release
  // their files before either publishing or discarding the staging tree.
  const completed = [0, 0];
  const report = index => progress && (n => {
    completed[index] = n;
    progress(completed[0] + completed[1]);
  });
  const [original, retained] = await Promise.allSettled([
    windowsFingerprint(source, report(0)),
    windowsFingerprint(copy, report(1)),
  ]);
  if (original.status === 'rejected') throw original.reason;
  if (retained.status === 'rejected') throw retained.reason;
  return [original.value, retained.value];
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

async function retainedRuntime(resources, profile, expected, onFirstCopy, verifyNewRuntime = windowsFingerprints) {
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
        count = await copyWindows(source, copy, progress);
      } else fs.cpSync(source, copy, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
    } else if (!fs.lstatSync(destination).isDirectory()) throw new Error('Unexpected runtime directory.');
    let checked;
    if (windows) {
      const verify = staging ? verifyNewRuntime : windowsFingerprints;
      const [original, retained] = await verify([source, copy], progress && (n => progress(n, count * 2)));
      if (original !== id) throw new Error('Bundled runtime differs from its composition.');
      checked = retained;
    } else checked = fingerprint(copy);
    if (checked !== id)
      throw new Error(staging ? 'Incomplete service copy.' : 'The retained service files changed.');
    if (staging) await publish(staging, destination, windows);
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  }
  return destination;
}

module.exports = { retainedRuntime, fingerprint, windowsFingerprint, windowsFingerprints };
