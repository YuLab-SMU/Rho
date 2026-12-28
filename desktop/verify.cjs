// Only the first Windows copy needs a wider I/O pool. Run the packaged
// copy and verification code in Electron's own utility process. Only
// the separately pinned Node version check can run before publication.
if (process.parentPort) {
  const { prepareWithNode } = require('./windows-node.cjs');
  const port = process.parentPort;
  port.once('message', async ({ data: roots }) => {
    // Even on cancellation, drain the version check and release its
    // private executable before the parent removes the staging directory.
    let cancelled = false;
    port.on('message', ({ data }) => {
      if (data === 'cancel') cancelled = true;
      if (data === 'received') process.exit(0);
    });
    try {
      const digests = await prepareWithNode(roots, (processed = 0, total = 0) => {
        if (cancelled) throw new Error('Startup window closed.');
        port.postMessage({ processed, total });
      });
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
        if (result) return;
        if (Number.isSafeInteger(message.processed)) {
          if (failure) return;
          try { report?.(message.processed, message.total); return; }
          catch (error) { failure = error; child.postMessage('cancel'); return; }
        } else if (failure) {
          // A final response may already have been in flight at cancel.
          child.postMessage('received');
          return;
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
