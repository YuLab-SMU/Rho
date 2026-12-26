import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { retainedRuntime } from '../runtime.cjs';
import { macZip, desktopUpdates, canReplace } from '../updates.cjs';

const zip = { url: 'Rho-0.5.39-arm64.zip', size: 1224, sha512: Buffer.alloc(64).toString('base64') };
const offer = { version: '0.5.39', files: [zip] };

test('the Mac feed selects one stable relative archive with its SHA-512', () => {
  assert.ok(macZip(offer));
  for (const changed of [{ sha512: 'bad' }, { size: -1 }, { url: '../' + zip.url },
    { url: 'https://example.org/' + zip.url }, { url: 'Rho-0.5.39-x64.zip' }]) {
    assert.ok(!macZip({ ...offer, files: [{ ...zip, ...changed }] }));
  }
  assert.ok(!macZip({ ...offer, files: [zip, zip] }));
  assert.ok(!macZip({ ...offer, version: '0.5.39-beta' }));
});

test('an old in-bundle service or an unknown lock owner defers installation', async () => {
  const resources = '/Applications/Rho.app/Contents/Resources';
  const running = process => ({ running: true, pid: 42, lock: { pid: 42, process } });
  const check = status => canReplace(async () => ({ status, others: [] }), resources, 'darwin-arm64');
  assert.ok(await check({ running: false }));
  assert.ok(await check(running('/opt/local/node')));
  assert.ok(!await check({ running: true }));
  const legacy = running(resources + '/service/bin/node');
  assert.ok(!await check(legacy));
  const calls = [];
  assert.ok(!await canReplace(async (...args) => {
    calls.push(args);
    return args.length > 1 ? { status: legacy } : { status: { running: false }, others: [{ state: 'another' }] };
  }, resources, 'darwin-arm64'));
  assert.deepEqual(calls, [['--status'], ['--status', '--state-dir', 'another']]);
});

test('separate runtime copies keep earlier service files and refuse damage', t => {
  const home = fs.mkdtempSync(join(tmpdir(), 'rho-runtime-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const source = join(home, 'service');
  fs.mkdirSync(source);
  fs.writeFileSync(join(source, 'cli'), 'old');
  if (process.platform !== 'win32') fs.symlinkSync('cli', join(source, 'rho'));
  const first = retainedRuntime(home, home);
  assert.equal(first, retainedRuntime(home, home));
  fs.writeFileSync(join(source, 'cli'), 'new');
  const second = retainedRuntime(home, home);
  assert.notEqual(first, second);
  assert.equal(fs.readFileSync(join(first, process.platform === 'win32' ? 'service/cli' : 'service/rho'), 'utf8'), 'old');
  assert.throws(() => retainedRuntime(home, home, 'changed'), /differs/);
  fs.writeFileSync(join(second, 'service/cli'), 'damaged');
  assert.throws(() => retainedRuntime(home, home));
  if (process.platform !== 'win32') {
    fs.symlinkSync('../outside', join(source, 'broken'));
    assert.throws(() => retainedRuntime(home, home));
  }
});

test('wait for macOS verification and user choice before an explicit relaunch', async t => {
  const updater = new EventEmitter(), native = new EventEmitter();
  let menu, checks = 0, installs = 0, defer = true, accept = false;
  updater.checkForUpdates = async () => { checks++; return { isUpdateAvailable: true, updateInfo: offer }; };
  updater.downloadUpdate = async () => { updater.emit('update-downloaded'); };
  updater.quitAndInstall = () => installs++;
  const stop = desktopUpdates({ updater, native, platform: 'darwin-arm64', canStage: async () => !defer,
    render: next => { menu = next; }, confirmRestart: async () => accept });
  t.after(stop);
  assert.equal(updater.autoInstallOnAppQuit, true);
  assert.equal(updater.autoDownload, false);
  const check = menu.submenu.at(-1).click;
  await Promise.all([check(), check()]);
  assert.equal(checks, 1);
  assert.match(menu.submenu[0].label, /deferred/);
  defer = false;
  await check();
  assert.match(menu.submenu[0].label, /Verifying/);
  updater.emit('error', new Error('signature rejected'));
  native.emit('update-downloaded');
  assert.match(menu.submenu[0].label, /could not verify/);
  await check();
  native.emit('update-downloaded');
  assert.equal(menu.label, 'Update Ready');
  await check();
  assert.equal(checks, 3);
  await menu.submenu.at(-1).click();
  assert.equal(installs, 0);
  accept = true;
  const restart = menu.submenu.at(-1).click;
  await Promise.all([restart(), restart()]);
  assert.equal(installs, 1);
});
