// Only included in the isolated update test. LaunchServices may relaunch
// without the original environment, so carry isolation across the update.
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const { join } = require('node:path');

const { home, next } = JSON.parse(fs.readFileSync(join(process.resourcesPath, 'fixture.json')));
if (!fs.existsSync(join(home, 'running'))) app.exit(1);
else {
  process.env.HOME = process.env.RHO_HOME = home;
  app.setPath('home', home);
  app.setPath('appData', join(home, 'Library/Application Support'));
  app.dock.hide();
  const watchdog = setInterval(() => {
    if (!fs.existsSync(join(home, 'running'))) return app.quit();
    if (app.getVersion() !== next || fs.existsSync(join(home, 'connected'))) return;
    const win = BrowserWindow.getAllWindows()[0];
    if (!win || win.webContents.isLoading()) return;
    win.webContents.executeJavaScript('!!document.querySelector(".connect-trigger.live")').then(async live => {
      if (!live) return;
      fs.writeFileSync(join(home, 'reopened.png'), (await win.webContents.capturePage()).toPNG());
      fs.writeFileSync(join(home, 'connected'), app.getVersion());
    }).catch(() => {});
  }, 300);
  app.on('will-quit', () => clearInterval(watchdog));
  if (app.getVersion() === next) app.on('quit', () => fs.writeFileSync(join(home, 'closed'), ''));
  require('./main.cjs');
}
