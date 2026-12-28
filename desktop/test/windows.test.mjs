import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import fs, { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { launcher, layout, target } from '../platform.cjs';
import { desktopUpdates, validOffer, canReplace } from '../updates.cjs';
import { copyWindowsService } from '../windows-service.mjs';
import { prepareWithNode } from '../windows-node.cjs';
import { fingerprint } from '../runtime.cjs';

const win = 'win32-x64', base = 'C:\\Program Files\\Rho\\resources', home = 'D:\\用户\\研究 01';
const env = { Path: 'C:\\Windows;D:\\R Tools', LOCALAPPDATA: home + '\\Local', APPDATA: home + '\\Roaming' };

function nodeFixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'rho node 测试-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'service'), stage = join(root, 'stage'), copy = join(stage, 'service');
  mkdirSync(join(source, 'bin'), { recursive: true });
  mkdirSync(stage);
  writeFileSync(join(source, 'bin/node.exe'), 'test executable');
  writeFileSync(join(source, 'bin/other.dll'), 'not part of the version check');
  writeFileSync(join(source, 'cli.js'), 'service');
  return { source, stage, copy };
}

test('the Windows Node check overlaps both tree digests and never links to the installation', async t => {
  const { source, stage, copy } = nodeFixture(t);
  const expected = fingerprint(source, true), checked = Promise.withResolvers();
  let checking = false;
  const result = await prepareWithNode([source, copy], (n, total) => {
    if (total && n === total) {
      assert.ok(checking);
      checked.resolve();
    }
  }, async directory => {
    checking = true;
    assert.deepEqual(fs.readdirSync(directory), ['node.exe']);
    const node = join(directory, 'node.exe');
    assert.equal(fs.statSync(node).ino, fs.statSync(join(copy, 'bin/node.exe')).ino);
    assert.equal(fs.statSync(join(source, 'bin/node.exe')).nlink, 1);
    await checked.promise;
    checking = false;
  });
  assert.equal(checking, false);
  assert.deepEqual(result, [expected, expected]);
  assert.deepEqual(fs.readdirSync(stage), ['service']);
  assert.equal(fs.statSync(join(copy, 'bin/node.exe')).nlink, 1);
});

test('Windows rejects an unpinned executable before the version probe and removes its alias', async t => {
  const { source, stage, copy } = nodeFixture(t);
  await assert.rejects(prepareWithNode([source, copy]), /Unexpected Windows Node runtime/);
  assert.deepEqual(fs.readdirSync(stage), ['service']);
  assert.equal(fs.statSync(join(copy, 'bin/node.exe')).nlink, 1);
});

test('the installed Node file is opened independently of the private version check', async t => {
  const { source, stage, copy } = nodeFixture(t);
  const open = fs.promises.open;
  t.mock.method(fs.promises, 'open', async (file, flags) => {
    if (file === join(source, 'bin/node.exe')) throw new Error('Unreadable installed Node');
    return open(file, flags);
  });
  await assert.rejects(prepareWithNode([source, copy], undefined, async () => {}), /Unreadable installed Node/);
  assert.deepEqual(fs.readdirSync(stage), ['service']);
  assert.equal(fs.statSync(join(copy, 'bin/node.exe')).nlink, 1);
});

test('cancelling a Windows copy waits for the independent executable check', async t => {
  const { source, stage, copy } = nodeFixture(t);
  const closing = Promise.withResolvers();
  let released = false;
  await assert.rejects(prepareWithNode([source, copy], () => {
    closing.resolve();
    throw new Error('Window closed');
  }, async directory => {
    await closing.promise;
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(existsSync(join(directory, 'node.exe')));
    released = true;
  }), /Window closed/);
  assert.ok(released);
  assert.deepEqual(fs.readdirSync(stage), ['service']);
});

test('volumes without hard links still verify the complete service copy', async t => {
  const { source, stage, copy } = nodeFixture(t);
  t.mock.method(fs, 'linkSync', () => { throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' }); });
  const digests = await prepareWithNode([source, copy], (_n, total) => {
    if (!total) writeFileSync(join(copy, 'bin/node.exe'), 'changed');
  }, () => assert.fail('Unexpected version check'));
  assert.equal(digests[0], fingerprint(source, true));
  assert.equal(digests[1], fingerprint(copy, true));
  assert.notEqual(digests[0], digests[1]);
  assert.deepEqual(fs.readdirSync(stage), ['service']);
});

test('cancelling verification waits for both readers before releasing the private Node alias', async t => {
  const { source, stage, copy } = nodeFixture(t);
  for (let i = 0; i < 70; i++) writeFileSync(join(source, 'file' + i), 'content');
  await assert.rejects(prepareWithNode([source, copy], (done, total) => {
    if (total && done > total / 2) throw new Error('Window closed');
  }, async () => {}), /Window closed/);
  assert.deepEqual(fs.readdirSync(stage), ['service']);
  assert.equal(fs.statSync(join(copy, 'bin/node.exe')).nlink, 1);
});

test('Windows traces both Node loaders and keeps unreviewed packages intact', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rho service 测试-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'install', 'rho'), target = join(root, 'service');
  function write(file, body) {
    mkdirSync(dirname(join(source, file)), { recursive: true });
    writeFileSync(join(source, file), body);
  }
  const pkg = 'node_modules/yaml/';
  const manifest = { name: 'yaml', version: '2.9.1', exports: { import: './index.mjs', require: './index.cjs' } };
  write(pkg + 'package.json', JSON.stringify(manifest));
  write(pkg + 'index.mjs', "export const parse = () => import('./lazy.js')");
  write(pkg + 'lazy.js', 'export default 42');
  write(pkg + 'index.cjs', "module.exports = require('./parse.cjs')");
  write(pkg + 'parse.cjs', 'module.exports = 42');
  write(pkg + 'browser.js', 'unused');
  write(pkg + 'LICENSE', 'license');
  write(pkg + 'data.json', '{}');
  write(pkg + 'node_modules/other/worker.js', 'independent()');
  write('dist/index.js', "export { parse } from 'yaml'");
  write('dist/index.cjs', "require('yaml')");
  write('dist/index.d.ts', 'declare const x: number');
  write('dist/web/app.js', 'browser()');
  write('node_modules/other/worker.js', 'independent()');
  write('node_modules/diff/package.json', JSON.stringify({ name: 'diff', version: '9.0.0' }));
  write('node_modules/diff/untraced.js', 'dynamic()');
  await copyWindowsService(source, target);
  for (const file of ['index.mjs', 'lazy.js', 'index.cjs', 'parse.cjs', 'LICENSE', 'data.json', 'package.json',
    'node_modules/other/worker.js']) {
    assert.deepEqual(readFileSync(join(target, pkg, file)), readFileSync(join(source, pkg, file)));
  }
  assert.equal(existsSync(join(target, 'dist/index.d.ts')), false);
  assert.equal(existsSync(join(target, pkg, 'browser.js')), false);
  assert.ok(existsSync(join(target, 'node_modules/other/worker.js')));
  assert.ok(existsSync(join(target, 'node_modules/diff/untraced.js')));
  assert.ok(existsSync(join(target, 'dist/web/app.js')));
  assert.ok(existsSync(join(source, pkg, 'browser.js')));
  // A linked installation directory can give the tracer and copier different paths to the same file.
  const linked = join(root, 'linked');
  symlinkSync(join(root, 'install'), linked, 'junction');
  const alias = join(linked, 'rho');
  const fromAlias = join(root, 'from-alias');
  await copyWindowsService(alias, fromAlias);
  for (const file of ['index.mjs', 'lazy.js', 'index.cjs', 'parse.cjs', 'browser.js']) {
    assert.equal(existsSync(join(fromAlias, pkg, file)), file !== 'browser.js', file);
  }
  write(pkg + 'package.json', JSON.stringify({ ...manifest, version: '9.0.0' }));
  const unknown = join(root, 'unknown');
  await copyWindowsService(source, unknown);
  assert.ok(existsSync(join(unknown, pkg, 'browser.js')));
});

test('Windows compacts only private modules behind one entry and keeps both loaders usable', async t => {
  const root = mkdtempSync(join(tmpdir(), 'rho-bundles-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const source = join(root, 'install'), target = join(root, 'copy');
  const name = 'zod-to-json-schema', pkg = join('node_modules', name);
  for (const format of ['esm', 'cjs']) {
    const dir = join(source, pkg, 'dist', format);
    mkdirSync(dir, { recursive: true });
    const esm = format === 'esm';
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ type: esm ? 'module' : 'commonjs' }));
    writeFileSync(join(dir, 'index.js'), esm ? "export { value } from './part.js'" : "exports.value = require('./part').value");
    writeFileSync(join(dir, 'part.js'), esm ? "export const value = 'esm'" : "exports.value = 'cjs'");
  }
  writeFileSync(join(source, pkg, 'package.json'), JSON.stringify({ name, version: '3.25.2',
    exports: { import: './dist/esm/index.js', require: './dist/cjs/index.js' } }));
  writeFileSync(join(source, pkg, 'LICENSE'), 'keep');
  writeFileSync(join(source, 'esm.mjs'), "export { value } from 'zod-to-json-schema'");
  writeFileSync(join(source, 'cjs.cjs'), "module.exports = require('zod-to-json-schema')");
  await copyWindowsService(source, target);
  assert.equal((await import(pathToFileURL(join(target, 'esm.mjs')))).value, 'esm');
  assert.equal((await import(pathToFileURL(join(target, 'cjs.cjs')))).default.value, 'cjs');
  assert.equal(readFileSync(join(target, pkg, 'LICENSE'), 'utf8'), 'keep');
  for (const format of ['esm', 'cjs']) {
    const part = join(pkg, 'dist', format, 'part.js');
    assert.ok(existsSync(join(source, part)));
    assert.ok(!existsSync(join(target, part)));
  }
  writeFileSync(join(source, 'other.mjs'), "import './node_modules/zod-to-json-schema/dist/esm/part.js'");
  const fallback = join(root, 'fallback');
  await copyWindowsService(source, fallback);
  assert.ok(existsSync(join(fallback, pkg, 'dist/esm/part.js')));
  assert.ok(!existsSync(join(fallback, pkg, 'dist/cjs/part.js')));
});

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
