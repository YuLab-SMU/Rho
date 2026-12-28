// Only the first Windows copy needs a wider I/O pool. Run the packaged
// copy and verification code in Electron's own utility process. Never
// execute a staged file.
if (process.parentPort) {
  const { prepareWindows } = require('./runtime.cjs');
  const port = process.parentPort;
  port.once('message', async ({ data: roots }) => {
    // Exit normally once the parent has received the final message.
    port.once('message', () => process.exit(0));
    try {
      const digests = await prepareWindows(roots, (processed = 0, total = 0) => port.postMessage({ processed, total }));
      port.postMessage({ digests });
    } catch (error) {
      port.postMessage({ error: error.message, code: error.code });
    }
  });
} else {
  module.exports = async function prepareNewRuntime(roots, report) {
    const { utilityProcess } = require('electron');
    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(__filename, [], {
        serviceName: 'Rho service verification',
        env: { ...process.env, UV_THREADPOOL_SIZE: '32' },
      });
      let result, failure;
      child.once('spawn', () => child.postMessage(roots));
      child.once('error', () => { failure = new Error('Service verification failed.'); });
      child.on('message', message => {
        if (result || failure) return;
        if (Number.isSafeInteger(message.processed)) {
          try { report?.(message.processed, message.total); return; }
          catch (error) { failure = error; child.kill(); return; }
        } else if (message.error) {
          failure = Object.assign(new Error(message.error), { code: message.code });
        } else if (Array.isArray(message.digests) && message.digests.length === 2 &&
          message.digests.every(value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value))) {
          result = message.digests;
        } else failure = new Error('Invalid verification response.');
        child.postMessage('received');
      });
      // Wait until all file handles have been released, even on cancel.
      child.once('exit', code => {
        if (result && !failure && code === 0) resolve(result);
        else reject(failure ?? new Error('Service verification exited without a digest.'));
      });
    });
  };
}
