const { app, BrowserWindow, dialog, ipcMain, Menu, nativeTheme, screen, session, shell } = require('electron');
const { mkdirSync, readFileSync, statSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { serviceCommand, connect, localPage, place } = require('./service.cjs');
const { IncompatibleService, requires } = require('./compatibility.cjs');
const { retainedRuntime } = require('./runtime.cjs');
const { languageController } = require('./language.cjs');
const { chromeController, startupPage, TITLEBAR_HEIGHT } = require('./chrome.cjs');
const { host, layout } = require('./platform.cjs');
const { hasFeed, desktopUpdates, canReplace } = require('./updates.cjs');

// Chromium's profile must not share the service's configuration and state folder.
const home = process.env.RHO_HOME || app.getPath('home');
const { profile, logs, windows } = layout(home);
mkdirSync(profile, { recursive: true, mode: 0o700 });
app.setPath('userData', profile);
let cli;
const bookmark = join(profile, 'last-place');
const webPreferences = { sandbox: true, contextIsolation: true, nodeIntegration: false, preload: join(__dirname, 'preload.cjs') };
const workspaces = new Map();
let startup;
let opening;
let language;
let chrome;
const pendingFolders = [];
const text = (...args) => language.text(...args);
let serviceLabel = () => text('Connecting to service…');

function protect(contents, target) {
  language.observe(contents, target);
  const guard = event => {
    if (event.isMainFrame && !localPage(event.url, target.origin)) event.preventDefault();
  };
  contents.on('will-navigate', guard);
  contents.on('will-redirect', guard);
  contents.setWindowOpenHandler(({ url }) => {
    if (localPage(url, target.origin)) {
      return { action: 'allow', overrideBrowserWindowOptions: { ...chrome.companionOptions(), webPreferences } };
    }
    const link = URL.parse(url);
    if (link?.protocol === 'https:' && !link.username && !link.password) {
      void shell.openExternal(link.href).catch(() => {});
    }
    return { action: 'deny' };
  });
  contents.on('did-create-window', child => {
    const { origin, version } = target;
    child.on('focus', () => showVersion(version));
    chrome.observe(child, { origin, version });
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
  serviceLabel = () => version ? text('Connected Rho {0}', version) : text('Service version unknown');
  Menu.getApplicationMenu().getMenuItemById('service-version').label = serviceLabel();
}

function workspaceFrame() {
  const anchor = [...workspaces.keys()].at(-1);
  const { options, maximized } = chrome.workspaceOptions(anchor);
  const win = new BrowserWindow({ ...options, webPreferences });
  if (windows) {
    // The constructor and setBounds round the overlay frame differently.
    // Restore the saved client dimensions before making the window visible.
    const { width, height } = options;
    const { x, y } = win.getBounds();
    win.setBounds({ x: options.x ?? x, y: options.y ?? y, width, height });
  }
  return { win, maximized };
}

const blockNavigation = event => event.preventDefault();

async function firstCopy() {
  Menu.setApplicationMenu(null);
  startup = workspaceFrame();
  const { win, maximized } = startup;
  const contents = win.webContents;
  contents.on('will-navigate', blockNavigation);
  contents.setWindowOpenHandler(() => ({ action: 'deny' }));
  await win.loadURL(startupPage(chrome.currentTheme()));
  contents.send('rho-desktop:startup', text('Copying local service files…'));
  if (maximized) win.maximize();
  win.show();
  const verifying = text('Verifying local service files…');
  return (done, total) => {
    if (win.isDestroyed()) throw new Error('Startup window closed.');
    if (total) contents.send('rho-desktop:startup', verifying, done, total);
  };
}

function createWorkspace(origin, state, version) {
  const frame = startup ?? workspaceFrame();
  const { win } = frame;
  if (startup) {
    win.webContents.off('will-navigate', blockNavigation);
    startup = undefined;
  }
  const target = { origin, state, version };
  workspaces.set(win, target);
  chrome.observe(win, target, { persistBounds: true });
  protect(win.webContents, target);
  win.on('focus', () => {
    showVersion(target.version);
    workspaces.delete(win);
    workspaces.set(win, target);
  });
  let lastLocation;
  win.on('close', () => {
    try { lastLocation = place(new URL(win.webContents.getURL()).hash); }
    catch { lastLocation = undefined; }
  });
  win.on('closed', () => {
    workspaces.delete(win);
    if (workspaces.size || lastLocation === undefined) return;
    try { writeFileSync(bookmark, lastLocation, { mode: 0o600 }); }
    catch { /* Closing never depends on saving a bookmark. */ }
  });
  return frame;
}

async function show(folder, reload) {
  const target = workspaces.get(reload);
  const { origin, projects, project, state, version } = await connect(cli, folder, target?.state);
  if (reload?.isDestroyed() || startup?.win.isDestroyed()) return;
  if (target) Object.assign(target, { origin, version });
  showVersion(version);
  // A freshly registered folder is absent from an existing tab's project list.
  // Opening a separate document also preserves any draft in the current window.
  const alreadyShown = !!startup;
  const created = reload ? null : createWorkspace(origin, state, version);
  const win = reload ?? created.win;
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
    if (!win.isDestroyed() && !alreadyShown) {
      if (created?.maximized) win.maximize();
      win.show();
    }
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
          message: incompatible ? text('This Rho service does not support the desktop interface.')
            : folder ? text('Rho could not open this folder.') : text('Rho could not connect to its local service.'),
          detail: incompatible
            ? text('Rho Desktop needs API {0} with project listing and opening. Keep using the current service in your browser or CLI. Switch to a compatible version when your work is finished. No service was stopped.', requires.apiVersion)
            : folder ? text('Check that the folder is available and that you have access to it.')
            : text('Check the service log in {0} and try again. Existing sessions have been left running.', logs),
          buttons: [text('Try Again'), text('Cancel')], cancelId: 1,
        });
        if (response !== 0) {
          if (startup || !BrowserWindow.getAllWindows().length) app.quit();
          return;
        }
      }
    }
  } finally { opening = false; }
}

async function chooseProject() {
  const { filePaths, canceled } = await dialog.showOpenDialog({
    title: text('Open a project folder in Rho'), properties: ['openDirectory'],
  });
  if (!canceled) await openWorkspace(filePaths[0]);
}

if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on('second-instance', () => { if (cli) void openWorkspace(); });
  app.on('open-file', (event, targetPath) => {
    event.preventDefault();
    try {
      if (!statSync(targetPath).isDirectory()) return;
    } catch { return; }
    if (app.isReady() && cli) void openWorkspace(targetPath);
    else pendingFolders.push(targetPath);
  });
  // On Windows closing the last window should release the shell executable.
  // On macOS Dock activation reopens observation. The CLI owns the service.
  app.on('window-all-closed', () => {
    // During the first copy, let the current batch drain and remove the
    // staging directory before quitting. No service has been started yet.
    if (windows && (!startup || cli)) app.quit();
  });
  app.whenReady().then(async () => {
    session.defaultSession.setPermissionCheckHandler(() => false);
    session.defaultSession.setPermissionRequestHandler((_contents, _permission, callback) => callback(false));
    let bundled, updateMenu, downloadProgress;
    const role = (role, label) => ({ role, label: text(label) });
    const separator = { type: 'separator' };
    function renderMenu() {
      const updateItems = updateMenu?.submenu.map(item => ({
        ...item, label: item.id === 'update-status' && downloadProgress ? downloadProgress() : item.label,
      }));
      Menu.setApplicationMenu(Menu.buildFromTemplate([
        ...(windows ? [] : [{ role: 'appMenu', label: 'Rho', submenu: [
          role('about', 'About Rho'), separator, { ...role('services', 'Services'), submenu: [] }, separator,
          role('hide', 'Hide Rho'), role('hideOthers', 'Hide Others'), role('unhide', 'Show All'),
          separator, role('quit', 'Quit Rho'),
        ] }]),
        { label: text('File'), submenu: [
          { id: 'open-folder', label: text('Open Folder…'), accelerator: 'CmdOrCtrl+O', click: chooseProject },
          { label: text('Show Workspace'), accelerator: 'CmdOrCtrl+1', click: () => openWorkspace() },
          separator, role('close', 'Close'), ...(windows ? [role('quit', 'Quit Rho')] : []),
        ] },
        { role: 'editMenu', label: text('Edit'), submenu: [
          role('undo', 'Undo'), role('redo', 'Redo'), separator, role('cut', 'Cut'), role('copy', 'Copy'),
          role('paste', 'Paste'), role('pasteAndMatchStyle', 'Paste and Match Style'), role('delete', 'Delete'),
          role('selectAll', 'Select All'),
          ...(windows ? [] : [separator, { label: text('Speech'), submenu: [
            role('startSpeaking', 'Start Speaking'), role('stopSpeaking', 'Stop Speaking'),
          ] }]),
        ] },
        { label: text('View'), submenu: [
          { id: 'reconnect', label: text('Reconnect to Rho'), accelerator: 'CmdOrCtrl+R', click: (_item, win) => {
            if (win && !workspaces.has(win)) win.webContents.reload();
            else void openWorkspace(undefined, win);
          } },
          { id: 'language', label: text('Language'), submenu: language.options() },
          separator, role('resetZoom', 'Actual Size'), role('zoomIn', 'Zoom In'), role('zoomOut', 'Zoom Out'),
          separator, role('togglefullscreen', 'Toggle Full Screen'),
        ] },
        { label: updateMenu?.label ?? text('Versions'), submenu: [
          { label: text('Rho Desktop {0}', app.getVersion()), enabled: false },
          { id: 'bundled-version', label: text('Bundled Rho {0}', bundled), enabled: false },
          { id: 'service-version', label: serviceLabel(), enabled: false },
          ...(updateItems ? [separator, ...updateItems] : []),
        ] },
        { role: 'windowMenu', label: text('Window'), submenu: [
          role('minimize', 'Minimize'), ...(windows ? [role('close', 'Close')]
            : [role('zoom', 'Zoom'), separator, role('front', 'Bring All to Front')]),
        ] },
      ]));
    }
    function setMenu(updates) {
      updateMenu = updates;
      downloadProgress = undefined;
      renderMenu();
    }
    language = languageController(app, profile, ipcMain, renderMenu);
    chrome = chromeController({
      nativeTheme, screen, profile, ipcMain, windows,
      showMenu: win => Menu.getApplicationMenu()?.popup({
        window: win, x: Math.max(0, win.getContentBounds().width - 190), y: TITLEBAR_HEIGHT,
      }),
    });
    const configured = app.isPackaged && hasFeed(process.resourcesPath);
    try {
      const record = JSON.parse(readFileSync(join(process.resourcesPath, 'desktop-composition.json'), 'utf8'));
      if (record.platform !== host || record.desktop.version !== app.getVersion() || !record.serviceSha256)
        throw new Error('Desktop composition mismatch.');
      bundled = record.rho.version;
      const resources = configured || windows
        ? await retainedRuntime(process.resourcesPath, profile, record.serviceSha256, firstCopy, require('./verify.cjs'))
        : process.resourcesPath;
      if (startup?.win.isDestroyed()) return app.quit();
      startup?.win.webContents.send('rho-desktop:startup', text('Connecting to service…'));
      cli = serviceCommand(resources, home);
    } catch (error) {
      if (startup?.win.isDestroyed()) return app.quit();
      const code = /^E[A-Z0-9_]+$/.test(error.code) ? ' (' + error.code + ')' : '';
      dialog.showErrorBox(text('Rho could not prepare its local service.') + code,
        text('Check free space and the service files in {0}. Existing services were left running.', join(profile, 'runtimes')));
      return app.quit();
    }
    if (configured && process.env.RHO_NO_UPDATE_CHECK !== '1') {
      const stop = desktopUpdates({
        updater: require('electron-updater').autoUpdater,
        native: require('electron').autoUpdater,
        canStage: () => canReplace(cli, process.resourcesPath),
        render: setMenu, text,
        progress: label => {
          downloadProgress = label;
          Menu.getApplicationMenu().getMenuItemById('update-status').label = label();
        },
        confirmRestart: async version => (await dialog.showMessageBox({
          message: text('Restart Rho Desktop to install {0}?', version),
          detail: text('Save your work before restarting. Your current service and computations will keep running. Rho Desktop uses the new service the next time it starts one.'),
          buttons: [text('Restart to Update'), text('Later')], cancelId: 1, defaultId: 1,
        })).response === 0,
      });
      app.once('will-quit', stop);
    } else setMenu();
    app.on('activate', () => { if (!BrowserWindow.getAllWindows().length) openWorkspace(); });
    const initialFolder = pendingFolders.shift();
    return openWorkspace(initialFolder);
  });
}
