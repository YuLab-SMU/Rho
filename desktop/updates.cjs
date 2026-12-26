const { execFileSync } = require('node:child_process');
const { existsSync } = require('node:fs');
const { join, resolve, sep } = require('node:path');

function hasFeed(resources) {
  if (!existsSync(join(resources, 'app-update.yml'))) return false;
  try {
    // An ad hoc signature has no signing identity across releases. Squirrel
    // checks the next bundle against this app's designated requirement.
    execFileSync('/usr/bin/codesign', ['--verify', '--strict', '-R=certificate leaf[subject.CN] exists',
      resolve(resources, '../..')], { stdio: 'ignore', timeout: 15000 });
    return true;
  } catch { return false; }
}

function macZip(info) {
  const file = info.files?.[0];
  return typeof info.version === 'string' && /^\d+\.\d+\.\d+$/.test(info.version)
    && Array.isArray(info.files) && info.files.length === 1
    && file?.url === `Rho-${info.version}-arm64.zip`
    && Number.isSafeInteger(file.size) && file.size > 0
    && typeof file.sha512 === 'string' && /^[a-zA-Z0-9+/]{86}==$/.test(file.sha512);
}

// Earlier previews launched the resident service inside the replaceable app.
// Never stage a replacement if a known service still depends on that path.
async function canReplace(cli, resources) {
  const bundle = resolve(resources, '../..') + sep;
  const safe = s => (s.running === false && !s.lock) || (s.running === true && s.pid > 0 && s.pid === s.lock?.pid
    && typeof s.lock.process === 'string' && s.lock.process.startsWith('/') && !resolve(s.lock.process).startsWith(bundle));
  const { status, others } = await cli('--status');
  if (!safe(status)) return false;
  for (const { state } of others) {
    if (!safe((await cli('--status', '--state-dir', state)).status)) return false;
  }
  return true;
}

function desktopUpdates({ updater, native, canStage, render, progress, confirmRestart }) {
  updater.logger = null; // Keep feed URLs and error response bodies out of diagnostics.
  updater.autoDownload = false; // Check the offered artifact before fetching it.
  updater.autoInstallOnAppQuit = true;
  updater.autoRunAppAfterInstall = true;
  updater.disableDifferentialDownload = true;
  updater.allowDowngrade = false;
  updater.allowPrerelease = false;

  let phase = 'idle', version, timer;
  function display(next, status) {
    phase = next;
    const ready = next === 'ready';
    const busy = ['checking', 'downloading', 'verifying', 'restarting'].includes(next);
    render({
      label: ready ? 'Update Ready' : 'Updates',
      submenu: [
        ...(status ? [{ id: 'update-status', label: status, enabled: false }] : []),
        ...(ready ? [
          { label: 'Installs when you quit Rho', enabled: false },
          { label: 'Restart to Update…', click: restart },
        ] : [{ label: 'Check for Updates', enabled: !busy, click: check }]),
      ],
    });
  }

  async function restart() {
    if (phase !== 'ready') return;
    display('restarting', 'Waiting to restart…');
    try {
      if (await confirmRestart(version)) return updater.quitAndInstall();
      display('ready', `Rho Desktop ${version} is ready`);
    } catch { display('ready', 'Restart failed. Quit Rho to finish updating.'); }
  }

  function failed() {
    if (phase === 'checking') return display('error', 'Could not check for updates');
    if (phase === 'verifying') return display('error', 'macOS could not verify the update');
    if (phase !== 'error') display('error', 'Update failed. Try again.');
  }
  updater.on('error', failed);
  updater.on('download-progress', ({ percent }) => {
    if (phase === 'downloading' && Number.isFinite(percent)) progress(`Downloading ${version} · ${Math.floor(percent)}%`);
  });
  // electron-updater has checked the ZIP here. Native signature validation
  // happens afterwards, so only the native event can enable restart.
  updater.on('update-downloaded', () => display('verifying', `Verifying ${version}…`));
  native.on('update-downloaded', () => {
    if (phase === 'verifying') display('ready', `Rho Desktop ${version} is ready`);
  });

  async function check() {
    if (!['idle', 'error'].includes(phase)) return;
    display('checking', 'Checking for updates…');
    try {
      const result = await updater.checkForUpdates();
      if (!result) return failed();
      if (!result.isUpdateAvailable) return display('idle', 'No update available');
      if (!macZip(result.updateInfo)) return display('error', 'Unexpected Mac update package');
      if (!await canStage()) return display('error', 'Update deferred. The app may still be in use by a service.');
      version = result.updateInfo.version;
      display('downloading', `Downloading ${version}…`);
      await updater.downloadUpdate(result.cancellationToken);
    } catch { if (phase !== 'error') failed(); }
  }

  display('idle');
  timer = setTimeout(() => {
    void check();
    timer = setInterval(check, 30 * 60 * 1000);
  }, 15000);
  return () => clearTimeout(timer);
}

module.exports = { hasFeed, macZip, canReplace, desktopUpdates };
