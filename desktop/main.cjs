const { app, BrowserWindow, dialog, Menu, session, shell } = require('electron');
const { mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { serviceCommand, connect, localPage, place } = require('./service.cjs');

// Chromium's profile must not share the service's configuration and state folder.
const home = process.env.RHO_HOME || app.getPath('home');
const profile = join(home, 'Library/Application Support/Rho Desktop');
mkdirSync(profile, { recursive: true, mode: 0o700 });
app.setPath('userData', profile);
const cli = serviceCommand(process.resourcesPath, home);
const bookmark = join(profile, 'last-place');
const webPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false };
const workspaces = new Map();
let opening;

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
  contents.on('did-create-window', child => protect(child.webContents, { origin: target.origin }));
}

function lastPlace(projects) {
  try {
    const hash = place(readFileSync(bookmark, 'utf8'));
    if (projects.has(new URLSearchParams(hash.slice(1)).get('project'))) return hash;
  } catch { /* First launch or unavailable profile. */ }
  return '';
}

function createWorkspace(origin, state) {
  const win = new BrowserWindow({
    title: 'Rho', width: 1380, height: 900, minWidth: 760, minHeight: 540,
    show: false, backgroundColor: '#f6f7f8', webPreferences,
  });
  const target = { origin, state };
  workspaces.set(win, target);
  protect(win.webContents, target);
  win.on('focus', () => {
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
  const { origin, projects, project, state } = await connect(cli, folder, target?.state);
  if (reload?.isDestroyed()) return;
  if (target) target.origin = origin;
  // A freshly registered folder is absent from an existing tab's project list.
  // Opening a separate document also preserves any draft in the current window.
  const win = reload ?? createWorkspace(origin, state);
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
      catch {
        const { response } = await dialog.showMessageBox({
          type: 'warning',
          message: folder ? 'Rho could not open this folder.' : 'Rho could not connect to its local service.',
          detail: folder ? 'Check that the folder is available and that you have access to it.'
            : 'Check the service log in ~/Library/Logs/Rho and try again. Existing sessions have been left running.',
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
  app.on('window-all-closed', () => {}); // Dock activation reopens observation. The CLI owns the service.
  app.whenReady().then(() => {
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    Menu.setApplicationMenu(Menu.buildFromTemplate([
      { role: 'appMenu' },
      { label: 'File', submenu: [
        { label: 'Open Folder…', accelerator: 'Cmd+O', click: chooseProject },
        { label: 'Show Workspace', accelerator: 'Cmd+1', click: () => openWorkspace() },
        { type: 'separator' }, { role: 'close' },
      ] },
      { role: 'editMenu' },
      { label: 'View', submenu: [
        { label: 'Reconnect to Rho', accelerator: 'Cmd+R', click: (_item, win) => {
          if (win && !workspaces.has(win)) win.webContents.reload();
          else void openWorkspace(undefined, win);
        } },
        { type: 'separator' }, { role: 'resetZoom' }, { role: 'zoomIn' }, { role: 'zoomOut' },
        { type: 'separator' }, { role: 'togglefullscreen' },
      ] },
      { role: 'windowMenu' },
    ]));
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) openWorkspace(); });
    return openWorkspace();
  });
}
