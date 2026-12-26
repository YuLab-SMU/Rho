const { app, BrowserWindow, dialog, Menu, session, shell } = require('electron');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { serviceCommand, connect, localPage, place } = require('./service.cjs');
const { IncompatibleService, requires } = require('./compatibility.cjs');
const { retainedRuntime } = require('./runtime.cjs');
const { host, layout } = require('./platform.cjs');
const { hasFeed, desktopUpdates, canReplace } = require('./updates.cjs');

// Chromium's profile must not share the service's configuration and state folder.
const home = process.env.RHO_HOME || app.getPath('home');
const { profile, logs, windows } = layout(home);
mkdirSync(profile, { recursive: true, mode: 0o700 });
app.setPath('userData', profile);
let cli;
const bookmark = join(profile, 'last-place');
const webPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false };
const workspaces = new Map();
let opening;
let serviceLabel = 'Connecting to service…';

function protect(contents, target) {
  const guard = event => {
    if (event.isMainFrame && !localPage(event.url, target.origin)) event.preventDefault();
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.setWindowOpenHandler(({ url }) => {
    if (localPage(url, target.origin)) return { action: 'allow', overrideBrowserWindowOptions: { webPreferences } };
    const link = URL.parse(url);
    if (link?.protocol === 'https:' && !link.username && !link.password) {
      void shell.openExternal(link.href).catch(() => {});
    }
    return { action: 'deny' };
  });
  contents.on('did-create-window', child => {
    const { origin, version } = target;
    child.on('focus', () => showVersion(version));
    protect(child.webContents, { origin, version });
  });
}

function lastPlace(projects) {
  try {
    const hash = place(readFileSync(bookmark, 'utf8'));
    if (projects.has(new URLSearchParams(hash.slice(1)).get('project'))) return hash;
  } catch { /* First launch or unavailable profile. */ }
  return '';
}

function showVersion(version) {
  serviceLabel = version ? `Connected Rho ${version}` : 'Service version unknown';
  Menu.getApplicationMenu().getMenuItemById('service-version').label = serviceLabel;
}

function createWorkspace(origin, state, version) {
  const win = new BrowserWindow({
    title: 'Rho', width: 1380, height: 900, minWidth: 760, minHeight: 540,
    show: false, backgroundColor: '#f6f7f8', webPreferences,
  });
  const target = { origin, state, version };
  workspaces.set(win, target);
  protect(win.webContents, target);
  win.on('focus', () => {
    showVersion(target.version);
    workspaces.delete(win);
    workspaces.set(win, target);
  });
  win.on('close', () => {
    if (workspaces.size > 1) return;
    try { writeFileSync(bookmark, place(new URL(win.webContents.getURL()).hash), { mode: 0o600 }); }
    catch { /* Closing never depends on saving a bookmark. */ }
  });
  win.on('closed', () => workspaces.delete(win));
  return win;
}

async function show(folder, reload) {
  const target = workspaces.get(reload);
  const { origin, projects, project, state, version } = await connect(cli, folder, target?.state);
  if (reload?.isDestroyed()) return;
  if (target) Object.assign(target, { origin, version });
  showVersion(version);
  // A freshly registered folder is absent from an existing tab's project list.
  // Opening a separate document also preserves any draft in the current window.
  const win = reload ?? createWorkspace(origin, state, version);
  const hash = project ? '#project=' + encodeURIComponent(project)
    : reload ? place(new URL(win.webContents.getURL()).hash) : lastPlace(projects);
  // Loading the same URL with a fragment can be a same-document navigation.
  // Reload it explicitly so the WebUI subscribes to the answering service again.
  if (reload && localPage(win.webContents.getURL(), origin)) {
    win.webContents.reload();
    return;
  }
  try {
    await win.loadURL(origin + '/' + hash);
    if (!win.isDestroyed()) win.show();
  } catch (error) {
    if (win.isDestroyed()) return;
    if (!reload) win.destroy();
    throw error;
  }
}

async function openWorkspace(folder, reload) {
  if (opening) return;
  const recent = [...workspaces.keys()].at(-1);
  if (recent && !folder && !reload) {
    if (recent.isMinimized()) recent.restore();
    recent.show();
    return;
  }
  opening = true;
  try {
    for (;;) {
      try { await show(folder, reload); return; }
      catch (error) {
        const incompatible = error instanceof IncompatibleService;
        const { response } = await dialog.showMessageBox({
          type: 'warning',
          message: incompatible ? 'This Rho service does not support the desktop interface.'
            : folder ? 'Rho could not open this folder.' : 'Rho could not connect to its local service.',
          detail: incompatible
            ? `Rho Desktop needs API ${requires.apiVersion} with project listing and opening. Keep using the current service in your browser or CLI. Switch to a compatible version when your work is finished. No service was stopped.`
            : folder ? 'Check that the folder is available and that you have access to it.'
            : `Check the service log in ${logs} and try again. Existing sessions have been left running.`,
          buttons: ['Try Again', 'Cancel'], cancelId: 1,
        });
        if (response !== 0) {
          if (!BrowserWindow.getAllWindows().length) app.quit();
          return;
        }
      }
    }
  } finally { opening = false; }
}

async function chooseProject() {
  const { filePaths, canceled } = await dialog.showOpenDialog({
    title: 'Open a project folder in Rho', properties: ['openDirectory'],
  });
  if (!canceled) await openWorkspace(filePaths[0]);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => openWorkspace());
  // On Windows closing the last window should release the shell executable.
  // On macOS Dock activation reopens observation. The CLI owns the service.
  app.on('window-all-closed', () => { if (windows) app.quit(); });
  app.whenReady().then(() => {
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    let bundled;
    const setMenu = updates => Menu.setApplicationMenu(Menu.buildFromTemplate([
      ...(windows ? [] : [{ role: 'appMenu' }]),
      { label: 'File', submenu: [
        { label: 'Open Folder…', accelerator: 'CmdOrCtrl+O', click: chooseProject },
        { label: 'Show Workspace', accelerator: 'CmdOrCtrl+1', click: () => openWorkspace() },
        { type: 'separator' }, { role: 'close' },
        ...(windows ? [{ role: 'quit' }] : []),
      ] },
      { role: 'editMenu' },
      { label: 'View', submenu: [
        { label: 'Reconnect to Rho', accelerator: 'CmdOrCtrl+R', click: (_item, win) => {
          if (win && !workspaces.has(win)) win.webContents.reload();
          else void openWorkspace(undefined, win);
        } },
        { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' }, { role: 'togglefullscreen' },
      ] },
      { label: updates?.label ?? 'Versions', submenu: [
        { label: `Rho Desktop ${app.getVersion()}`, enabled: false },
        { id: 'bundled-version', label: `Bundled Rho ${bundled}`, enabled: false },
        { id: 'service-version', label: serviceLabel, enabled: false },
        ...(updates ? [{ type: 'separator' }, ...updates.submenu] : []),
      ] },
      { role: 'windowMenu' },
    ]));
    const configured = app.isPackaged && hasFeed(process.resourcesPath);
    try {
      const record = JSON.parse(readFileSync(join(process.resourcesPath, 'desktop-composition.json'), 'utf8'));
      if (record.platform !== host || record.desktop.version !== app.getVersion()) throw new Error('Desktop version mismatch.');
      bundled = record.rho.version;
      const resources = configured || windows ? retainedRuntime(process.resourcesPath, profile, record.serviceSha256) : process.resourcesPath;
      cli = serviceCommand(resources, home);
    } catch {
      dialog.showErrorBox('Rho could not prepare its local service.',
        `Check free space and the service files in ${join(profile, 'runtimes')}. Existing services were left running.`);
      return app.quit();
    }
    if (configured && process.env.RHO_NO_UPDATE_CHECK !== '1') {
      const stop = desktopUpdates({
        updater: require('electron-updater').autoUpdater,
        native: require('electron').autoUpdater,
        canStage: () => canReplace(cli, process.resourcesPath),
        render: setMenu,
        progress: label => { Menu.getApplicationMenu().getMenuItemById('update-status').label = label; },
        confirmRestart: async version => (await dialog.showMessageBox({
          message: `Restart Rho Desktop to install ${version}?`,
          detail: 'Save your work before restarting. Your current service and computations will keep running. Rho Desktop uses the new service the next time it starts one.',
          buttons: ['Restart to Update', 'Later'], cancelId: 1, defaultId: 1,
        })).response === 0,
      });
      app.once('will-quit', stop);
    } else setMenu();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) openWorkspace(); });
    return openWorkspace();
  });
}
