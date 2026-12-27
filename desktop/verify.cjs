// Only the first Windows copy needs a wider I/O pool. Run the packaged
// verifier in Electron's own utility process. Never execute a staged file.
if (process.parentPort) {
  const { windowsFingerprint } = require('./runtime.cjs');
  const port = process.parentPort;
  port.once('message', async ({ data: root }) => {
    // Exit normally once the parent has received the final message.
    port.once('message', () => process.exit(0));
    try {
      const digest = await windowsFingerprint(root, processed => port.postMessage({ processed }));
      port.postMessage({ digest });
    } catch (error) {
      port.postMessage({ error: error.message, code: error.code });
    }
  });
} else {
  module.exports = async function verifyNewCopy(root, report) {
    const { utilityProcess } = require('electron');
    return new Promise((resolve, reject) => {
      const child = utilityProcess.fork(__filename, [], {
        serviceName: 'Rho service verification',
        env: { ...process.env, UV_THREADPOOL_SIZE: '32' },
      });
      let result, failure;
      child.once('spawn', () => child.postMessage(root));
      child.once('error', () => { failure = new Error('Service verification failed.'); });
      child.on('message', message => {
        if (result || failure) return;
        if (message.processed) {
          try { report?.(message.processed); return; }
          catch (error) { failure = error; child.kill(); return; }
        } else if (message.error) {
          failure = Object.assign(new Error(message.error), { code: message.code });
        } else if (typeof message.digest === 'string') {
          result = message.digest;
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
