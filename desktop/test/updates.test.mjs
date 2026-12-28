import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import test from 'node:test';
import { fingerprint, retainedRuntime, prepareWindows, windowsFingerprint, windowsFingerprints } from '../runtime.cjs';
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

test('separate runtime copies keep earlier service files and refuse damage', async t => {
  const home = fs.mkdtempSync(join(tmpdir(), 'rho-runtime-'));
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const source = join(home, 'service');
  fs.mkdirSync(source);
  fs.writeFileSync(join(source, 'cli'), 'old');
  if (process.platform !== 'win32') fs.symlinkSync('cli', join(source, 'rho'));
  const first = await retainedRuntime(home, home);
  assert.equal(first, await retainedRuntime(home, home));
  fs.writeFileSync(join(source, 'cli'), 'new');
  const second = await retainedRuntime(home, home);
  assert.notEqual(first, second);
  assert.equal(fs.readFileSync(join(first, process.platform === 'win32' ? 'service/cli' : 'service/rho'), 'utf8'), 'old');
  await assert.rejects(retainedRuntime(home, home, 'changed'), /differs/);
  fs.writeFileSync(join(second, 'service/cli'), 'damaged');
  await assert.rejects(retainedRuntime(home, home));
  if (process.platform !== 'win32') {
    fs.symlinkSync('../outside', join(source, 'broken'));
    await assert.rejects(retainedRuntime(home, home));
  }
});

test('Windows verification hashes in packaging order and drains pending opens on error', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'rho-open-queue-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  for (let i = 0; i < 210; i++) fs.writeFileSync(join(root, String(i)), Buffer.alloc(i, i));
  fs.writeFileSync(join(root, 'large'), Buffer.alloc(2 * 1024 * 1024 + 1, 37));
  const expected = fingerprint(root, true);
  const open = fs.open, close = fs.closeSync;
  const outstanding = new Set();
  let peak = 0, started = 0, fail = false;
  t.mock.method(fs, 'open', (file, flags, callback) => {
    started++;
    if (fail && file === join(root, '1')) return callback(new Error('Unreadable file'));
    open(file, flags, (error, fd) => {
      if (!error) outstanding.add(fd);
      peak = Math.max(peak, outstanding.size);
      if (file === join(root, '0')) setImmediate(callback, error, fd);
      else callback(error, fd);
    });
  });
  t.mock.method(fs, 'closeSync', fd => {
    outstanding.delete(fd);
    return close(fd);
  });
  assert.equal(await windowsFingerprint(root), expected);
  assert.ok(peak <= 96);
  assert.equal(outstanding.size, 0);
  started = 0;
  fail = true;
  await assert.rejects(windowsFingerprint(root), /Unreadable file/);
  assert.ok(started > 1 && started <= 97);
  assert.equal(outstanding.size, 0);
});

test('the selected runtime matches packaging across batches and never publishes a mismatched tree', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'rho-verified-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'service');
  fs.mkdirSync(join(source, '空目录'), { recursive: true });
  for (let i = 0; i < 70; i++) fs.writeFileSync(join(source, String(i)), Buffer.alloc(i, i));
  fs.writeFileSync(join(source, 'large'), Buffer.alloc(1024 * 1024 + 1, 37));
  const expected = fingerprint(source);
  await assert.rejects(retainedRuntime(root, root, '../outside'), /differs/);
  await assert.rejects(retainedRuntime(root, root, '0'.repeat(64)), /differs/);
  const parent = join(root, 'runtimes');
  if (fs.existsSync(parent)) assert.deepEqual(fs.readdirSync(parent), []);
  const dest = await retainedRuntime(root, root, expected);
  assert.equal(dest, join(parent, expected));
  assert.equal(fingerprint(join(dest, 'service')), expected);
  assert.equal(await retainedRuntime(root, root, expected), dest);
  fs.writeFileSync(join(source, '5'), 'wrong');
  await assert.rejects(retainedRuntime(root, root, expected), /differs/);
  fs.writeFileSync(join(source, '5'), Buffer.alloc(5, 5));
  fs.writeFileSync(join(dest, 'service', 'large'), 'wrong');
  await assert.rejects(retainedRuntime(root, root, expected), /changed/);
  if (process.platform === 'win32') {
    fs.symlinkSync(parent, join(source, 'outside'), 'junction');
    await assert.rejects(retainedRuntime(root, root, '1'.repeat(64)), /External service link/);
    assert.deepEqual(fs.readdirSync(parent), [expected]);
  }
});

if (process.platform === 'win32') test('first-copy progress counts both trees and closing discards an unfinished copy', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'rho-preparation-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'service');
  fs.mkdirSync(source);
  for (let i = 0; i < 35; i++) fs.writeFileSync(join(source, String(i)), 'data');
  const digest = fingerprint(source);
  const prepare = start => retainedRuntime(root, root, digest, start);
  for (const stage of ['copy', 'verify']) {
    await assert.rejects(prepare(() => (_n, total) => {
      if (stage === 'copy' || total) throw new Error('Closed');
    }), /Closed/);
    assert.deepEqual(fs.readdirSync(join(root, 'runtimes')), []);
  }
  const batches = [];
  const saved = await prepare(() => (n, total) => { if (total) batches.push([n, total]); });
  // Either reader can finish a batch first. Both must report the
  // directory and all 35 files before publication.
  assert.deepEqual(batches.map(([n], i) => n - (batches[i - 1]?.[0] ?? 0)).sort((a, b) => a - b), [4, 4, 32, 32]);
  assert.ok(batches.every(([, total]) => total === 72));
  assert.deepEqual(batches.at(-1), [72, 72]);
  assert.equal(await prepare(() => assert.fail('Repeated first-copy screen')), saved);
});

if (process.platform === 'win32') test('first copy overlaps page loading but publication requires a working window', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'rho-start-page-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'service');
  fs.mkdirSync(source);
  fs.writeFileSync(join(source, 'cli'), 'selected');
  const digest = fingerprint(source);
  const parent = join(root, 'runtimes');
  for (const fail of [true, false]) {
    const page = Promise.withResolvers();
    const updates = [];
    let started = false;
    const result = retainedRuntime(root, root, digest, () => page.promise, async (roots, progress) => {
      started = true;
      const verified = await prepareWindows(roots, progress);
      assert.equal(fs.existsSync(join(parent, digest)), false);
      if (fail) page.reject(new Error('Window failed to load'));
      else page.resolve((...batch) => updates.push(batch));
      return verified;
    });
    assert.ok(started);
    if (fail) {
      await assert.rejects(result, /Window failed to load/);
      assert.deepEqual(fs.readdirSync(parent), []);
    } else {
      assert.equal(await result, join(parent, digest));
      assert.deepEqual(updates, [[4, 4]]);
    }
  }
});

test('Windows preparation reopens both trees after the early reads', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'rho-prepare-check-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'service'), copy = join(root, 'copy');
  fs.mkdirSync(source);
  const body = Buffer.alloc(32 * 1024, 1);
  fs.writeFileSync(join(source, 'large'), body);
  fs.writeFileSync(join(source, 'small'), 'ok');
  const expected = fingerprint(source, true);
  const opened = new Set(), open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (file, flags) => {
    opened.add(file);
    return open(file, flags);
  });
  let copied = false;
  const [original, retained] = await prepareWindows([source, copy], (_done, total) => {
    if (total) return;
    copied = true;
    assert.deepEqual(opened, new Set([join(source, 'large'), join(copy, 'large'), join(copy, 'small')]));
    fs.writeFileSync(join(source, 'large'), Buffer.alloc(body.length, 2));
    body[body.length - 1] ^= 1;
    fs.writeFileSync(join(copy, 'large'), body);
    fs.writeFileSync(join(copy, 'small'), 'no');
  });
  assert.ok(copied);
  assert.notEqual(original, expected);
  assert.equal(original, fingerprint(source, true));
  assert.notEqual(retained, expected);
  assert.equal(retained, fingerprint(copy, true));
});

test('slow small-file reads are bounded, do not stall copying and drain on failure', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'rho-prepare-reads-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'service'), copy = join(root, 'copy');
  fs.mkdirSync(source);
  for (let i = 0; i < 64; i++) fs.writeFileSync(join(source, String(i)), 'ok');
  const release = Promise.withResolvers();
  let started = 0, closed = 0, beforeRelease;
  t.mock.method(fs.promises, 'open', async () => {
    const first = ++started === 1;
    await release.promise;
    if (first) throw new Error('Read refused');
    return { async close() {
      await new Promise(resolve => setImmediate(resolve));
      closed++;
    } };
  });
  const result = prepareWindows([source, copy], () => {
    // At least 31 files have been copied even though no read has finished.
    beforeRelease ??= started;
    release.resolve();
  }, () => assert.fail('Verified after a read failure'));
  await assert.rejects(result, /Read refused/);
  assert.equal(beforeRelease, 8);
  assert.equal(started, 8);
  assert.equal(closed, 7);
});

test('a failed Windows preparation stops scheduling and drains outstanding copies before cleanup', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'rho-prepare-fail-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'service'), copy = join(root, 'copy');
  fs.mkdirSync(source);
  for (let i = 0; i < 64; i++) fs.writeFileSync(join(source, String(i)), Buffer.alloc(i % 2 ? 16384 : 32));
  let pending = 0, started = 0;
  const copyFile = fs.promises.copyFile;
  t.mock.method(fs.promises, 'copyFile', async (...args) => {
    if (++started === 1) throw new Error('Copy refused');
    pending++;
    try { await copyFile(...args); } finally { pending--; }
  });
  await assert.rejects(prepareWindows([source, copy]), /Copy refused/);
  assert.ok(started > 1 && started <= 24);
  assert.equal(pending, 0);
});

if (process.platform === 'win32') test('first Windows publication requires both digests from the verifier', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'rho-staging-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'service');
  fs.mkdirSync(source);
  fs.writeFileSync(join(source, 'cli'), 'selected');
  const expected = fingerprint(source);
  const prepare = verify => retainedRuntime(root, root, expected, undefined,
    (roots, report) => prepareWindows(roots, report, verify));
  await assert.rejects(prepare(async roots => {
    fs.writeFileSync(join(roots[1], 'cli'), 'replaced');
    return windowsFingerprints(roots);
  }), /Incomplete service copy/);
  await assert.rejects(prepare(async () => ['0'.repeat(64), expected]), /differs/);
  await assert.rejects(prepare(async () => [expected]), /Incomplete service copy/);
  await assert.rejects(prepare(async () => { throw new Error('Verifier exited'); }), /Verifier exited/);
  assert.deepEqual(fs.readdirSync(join(root, 'runtimes')), []);
  const destination = await prepare(windowsFingerprints);
  assert.equal(await prepare(() => assert.fail('Cold verifier reused')), destination);
});

if (process.platform === 'win32') test('a short Windows sharing violation retries only the verified rename', async t => {
  const root = fs.mkdtempSync(join(tmpdir(), 'rho-sharing-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'service');
  fs.mkdirSync(source);
  fs.writeFileSync(join(source, 'cli'), 'verified');
  const expected = fingerprint(source);
  const rename = fs.promises.rename;
  const attempts = [];
  t.mock.method(fs.promises, 'rename', async (from, to) => {
    attempts.push(from);
    assert.equal(fingerprint(join(from, 'service')), expected);
    if (attempts.length === 1) throw Object.assign(new Error('locked'), { code: 'EBUSY' });
    return rename(from, to);
  });
  const installed = await retainedRuntime(root, root, expected);
  assert.equal(fingerprint(join(installed, 'service')), expected);
  assert.deepEqual(attempts, [attempts[0], attempts[0]]);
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
