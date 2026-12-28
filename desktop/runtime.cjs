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

// Bound outstanding opens and stream the oldest file through one buffer
// in the packager's order, regardless of the order opens complete in.
async function windowsFingerprint(root, onBatch, maxPending = 96) {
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
      if (pending.length === maxPending) await consume();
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

async function prepareWindows(roots, progress, verify = windowsFingerprints, copyNode) {
  const [root, copyTo] = roots;
  const large = [], small = [];
  const pending = new Set();
  let openingNode, failure;
  let processed = 0;
  let stopped = false;
  function stop(error) {
    if (!stopped) failure = error;
    stopped = true;
  }
  // A first read-only open can be slow on either side of an upgrade.
  // Close these handles before verification reopens both final trees.
  async function warm(path) {
    const handle = await fs.promises.open(path, 'r');
    await handle.close();
  }
  async function warmSource(queue) {
    while (!stopped && queue.length) await warm(queue.pop().path);
  }
  async function copy(queue) {
    while (!stopped && queue.length) {
      const { path, header } = queue.pop();
      const target = join(copyTo, header[1]);
      await fs.promises.copyFile(path, target, fs.constants.COPYFILE_EXCL);
      if (stopped) return;
      if (queue === large) await warm(target);
      else if (pending.size < 8) {
        // Never queue small copies behind a slow read. Skip the hint
        // when all eight slots are busy. Verification still reads every file.
        const read = warm(target).catch(stop).finally(() => pending.delete(read));
        pending.add(read);
      }
      if (++processed % 32 === 0) progress?.();
    }
  }
  async function flush() {
    large.sort((a, b) => a.header[2] - b.header[2]);
    // On the first launch after installation, medium source files can
    // still delay the digest. Give larger ones priority in this queue.
    const originals = small.filter(entry => entry.header[2] >= 8 * 1024).concat(large);
    const workers = (run, queue, limit) => Array.from({ length: Math.min(limit, queue.length) }, () =>
      run(queue).catch(stop));
    // Drain readers and writers before discarding or verifying staging.
    await Promise.all([
      ...workers(warmSource, originals, 16), ...workers(copy, large, 16), ...workers(copy, small, 8),
    ]);
    await Promise.all(pending);
    if (stopped) throw failure;
  }
  try {
    for (const entry of entries(root, true)) {
      if (stopped) break;
      if (!entry.path) {
        fs.mkdirSync(join(copyTo, entry.header[1]));
        processed++;
      } else if (copyNode && entry.header[1] === 'bin/node.exe') {
        // Open the installed executable while enumerating node_modules.
        // The independent version check reads only the private copy.
        copyNode(entry.path, join(copyTo, entry.header[1]));
        openingNode = warm(entry.path).catch(stop);
        processed++;
      } else {
        const queue = entry.header[2] >= 16 * 1024 ? large : small;
        queue.push(entry);
        // Bound queued path metadata even for an unexpectedly large tree.
        if (large.length + small.length === 8192) await flush();
      }
    }
    await flush();
  } finally { await openingNode; }
  if (stopped) throw failure;
  progress?.();
  // Only the first copy uses a wider read-ahead window on the new tree.
  return verify(roots, progress && (n => progress(n, processed * 2)), 192);
}

async function windowsFingerprints([source, copy], progress, copyWindow, readSource = windowsFingerprint) {
  // The two digests are independent. Wait for both readers to release
  // their files before either publishing or discarding the staging tree.
  const completed = [0, 0];
  const report = index => progress && (n => {
    completed[index] = n;
    progress(completed[0] + completed[1]);
  });
  const [original, retained] = await Promise.allSettled([
    readSource(source, report(0)),
    windowsFingerprint(copy, report(1), copyWindow),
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

async function firstWindowsCopy(roots, show, prepare) {
  // Loading the progress page and starting the copy are independent.
  // Neither a late window failure nor an unfinished writer may outlive
  // the staging directory. Report the most recent progress on load.
  if (!show) return prepare(roots);
  let report, latest, failure;
  const ready = Promise.resolve(show()).then(callback => {
    report = callback;
    if (latest) report?.(...latest);
  }).catch(error => { failure = error || new Error('Startup window failed.'); });
  let digests;
  try {
    digests = await prepare(roots, (...progress) => {
      if (failure) throw failure;
      if (report) report(...progress);
      else latest = progress;
    });
  } finally { await ready; }
  if (failure) throw failure;
  return digests;
}

async function retainedRuntime(resources, profile, expected, onFirstCopy, prepare = prepareWindows) {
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
    if (!staging && !fs.lstatSync(destination).isDirectory()) throw new Error('Unexpected runtime directory.');
    let checked;
    if (windows) {
      const [original, retained] = staging
        ? await firstWindowsCopy([source, copy], onFirstCopy, prepare)
        : await windowsFingerprints([source, copy]);
      if (original !== id) throw new Error('Bundled runtime differs from its composition.');
      checked = retained;
    } else {
      if (staging) fs.cpSync(source, copy, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
      checked = fingerprint(copy);
    }
    if (checked !== id)
      throw new Error(staging ? 'Incomplete service copy.' : 'The retained service files changed.');
    if (staging) await publish(staging, destination, windows);
  } finally {
    if (staging) fs.rmSync(staging, { recursive: true, force: true, maxRetries: 3 });
  }
  return destination;
}

module.exports = { retainedRuntime, prepareWindows, fingerprint, windowsFingerprint, windowsFingerprints };
