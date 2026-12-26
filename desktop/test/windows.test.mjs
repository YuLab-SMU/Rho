import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { launcher, layout, target } from '../platform.cjs';
import { desktopUpdates, validOffer, canReplace } from '../updates.cjs';

const win = 'win32-x64', base = 'C:\\Program Files\\Rho\\resources', home = 'D:\\用户\\研究 01';
const env = { Path: 'C:\\Windows;D:\\R Tools', LOCALAPPDATA: home + '\\Local', APPDATA: home + '\\Roaming' };

test('Windows uses its own profile, target runtime and one case-insensitive PATH without a shell', () => {
  assert.equal(layout(home, env, win).profile, home + '\\Local\\Rho Desktop');
  assert.equal(layout(home, {}, win).profile, home + '\\AppData\\Local\\Rho Desktop');
  assert.equal(layout('/Users/test', {}, 'darwin-arm64').profile, '/Users/test/Library/Application Support/Rho Desktop');
  const service = launcher(base, home, env, win);
  assert.equal(service.executable, base + '\\service\\bin\\node.exe');
  assert.equal(service.cli, base + '\\service\\node_modules\\@rho-workspace\\rho\\dist\\cli.js');
  assert.deepEqual(service.env.PATH.split(';'), [base + '\\service\\bin', 'C:\\Windows', 'D:\\R Tools', home + '\\Roaming\\npm']);
  assert.equal(service.env.Path, undefined);
  assert.throws(() => target('win32-arm64'), /Unsupported/);
});

test('Windows locks inside the application and ambiguous paths defer updates', async () => {
  const check = process => canReplace(async () => ({
    status: { running: true, pid: 9, lock: { pid: 9, process } }, others: [],
  }), base, win);
  assert.ok(!await check('c:\\program files\\RHO\\resources\\service\\bin\\node.exe'));
  assert.ok(!await check('node.exe'));
  assert.ok(!await check('\\node.exe'));
  assert.ok(await check('C:\\Program Files\\Rho Test\\node.exe'));
  assert.ok(await check(home + '\\Local\\Rho Desktop\\runtimes\\one\\node.exe'));
});

test('only the expected NSIS payload is eligible and its verified event needs no Mac installer', async t => {
  const updater = new EventEmitter();
  let menu, installs = 0;
  const offer = { version: '2.0.0', files: [{ url: 'Rho-2.0.0-win32-x64.exe', size: 20, sha512: Buffer.alloc(64).toString('base64') }] };
  assert.ok(validOffer(offer, win));
  assert.ok(!validOffer(offer, 'darwin-arm64'));
  for (const url of ['Rho-2.0.0-win32-ia32.exe', '../Rho-2.0.0-win32-x64.exe', 'Rho-2.0.0-win32-x64.zip'])
    assert.ok(!validOffer({ ...offer, files: [{ ...offer.files[0], url }] }, win));
  updater.checkForUpdates = async () => ({ isUpdateAvailable: true, updateInfo: offer });
  updater.downloadUpdate = async () => updater.emit('update-downloaded');
  updater.quitAndInstall = () => installs++;
  t.after(desktopUpdates({ updater, platform: win, canStage: async () => true,
    render: value => { menu = value; }, confirmRestart: async () => true }));
  assert.equal(updater.disableDifferentialDownload, false);
  await menu.submenu.at(-1).click();
  assert.equal(menu.label, 'Update Ready');
  await menu.submenu.at(-1).click();
  assert.equal(installs, 1);
});
