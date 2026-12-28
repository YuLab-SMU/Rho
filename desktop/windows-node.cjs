const { createHash } = require('node:crypto');
const { dirname, join } = require('node:path');
const { Worker, workerData, parentPort } = require('node:worker_threads');
const fs = process.versions.electron ? require('original-fs') : require('node:fs');

// Shared with the packager. Never take the executable pin from the files
// being installed, a command line or the user's environment.
const version = 'v22.22.3';
const nodeExeSha256 = '780f44f2c53c108bae261ada21a525b4bfe733c020ac85e41bfe94479090ac9b';

async function checkVersion(directory) {
  const file = join(directory, 'node.exe');
  if (!fs.lstatSync(directory).isDirectory() || !fs.lstatSync(file).isFile())
    throw new Error('Unexpected Windows Node path.');
  const hash = createHash('sha256');
  for await (const chunk of fs.createReadStream(file, { highWaterMark: 1024 * 1024 })) hash.update(chunk);
  if (hash.digest('hex') !== nodeExeSha256 || fs.readdirSync(directory).length !== 1)
    throw new Error('Unexpected Windows Node runtime.');
  // No service script, inherited NODE_OPTIONS or user search path.
  const result = require('node:child_process').spawnSync(file, ['--version'], {
    cwd: directory, env: { SystemRoot: process.env.SystemRoot }, encoding: 'utf8',
    windowsHide: true, timeout: 10000,
  });
  if (result.status !== 0 || result.stdout.trim() !== version) throw new Error('Windows Node version check failed.');
}

// Process creation and synchronous hash updates can each block the
// verifier's file queue. Wait for worker exit as well as its result.
function runWorker(data, onBatch) {
  return new Promise((resolve, reject) => {
    const worker = new Worker(__filename, { workerData: data });
    let failure, result;
    worker.on('message', value => {
      if (failure) return;
      if (Number.isSafeInteger(value)) {
        try { onBatch?.(value); }
        catch (error) { failure = error; }
      } else result = value;
    });
    worker.once('error', error => { failure ??= error; });
    worker.once('exit', code => {
      const valid = data.directory ? result === version : typeof result === 'string' && /^[a-f0-9]{64}$/.test(result);
      if (failure || code || !valid) reject(failure ?? new Error('Windows verification worker exited unexpectedly.'));
      else resolve(result);
    });
  });
}

async function prepareWithNode(roots, progress, check = directory => runWorker({ directory })) {
  const { prepareWindows, windowsFingerprints } = require('./runtime.cjs');
  const verify = (paths, report, limit) => windowsFingerprints(paths, report, limit,
    (source, onBatch) => runWorker({ source }, onBatch));
  let pending, directory, failure;
  function copyNode(source, target) {
    // Both names are private to this first copy. Never link to the
    // installation or a previous runtime, which must remain independent.
    directory = fs.mkdtempSync(join(dirname(roots[1]), '.node-'));
    const file = join(directory, 'node.exe');
    fs.copyFileSync(source, target, fs.constants.COPYFILE_EXCL);
    try { fs.linkSync(target, file); }
    catch (error) {
      // Volumes without hard links use the ordinary verified copy.
      if (!['ENOSYS', 'ENOTSUP', 'EPERM', 'EACCES', 'EINVAL', 'EXDEV'].includes(error.code)) throw error;
      return;
    }
    pending = check(directory).catch(error => { failure = error; });
  }
  let digests;
  try { digests = await prepareWindows(roots, progress, verify, copyNode); }
  finally {
    await pending;
    // Windows may briefly keep the image open after process exit.
    if (directory) await fs.promises.rm(directory, { recursive: true, maxRetries: 5 });
  }
  if (failure) throw failure;
  return digests;
}

if (require.main === module && workerData) {
  const send = value => parentPort.postMessage(value);
  if (workerData.directory) checkVersion(workerData.directory).then(() => send(version));
  else require('./runtime.cjs').windowsFingerprint(workerData.source, send).then(send);
}
module.exports = { nodeExeSha256, version, prepareWithNode };
