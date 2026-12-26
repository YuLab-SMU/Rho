import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { format, languageController, systemLanguage } from '../language.cjs';
import { desktopUpdates } from '../updates.cjs';

test('desktop language follows the preferred script and leaves values as data', () => {
  for (const tag of ['zh-CN', 'zh-SG', 'zh-Hans-HK']) assert.equal(systemLanguage(tag), 'zh-CN');
  for (const tag of ['zh-HK', 'zh-Hant-TW', 'en-US', 'invalid!', undefined]) assert.equal(systemLanguage(tag), 'en');
  assert.equal(format('zh-CN', 'Connected Rho {0}', '1.2.3'), '已连接 Rho 1.2.3');
  assert.equal(format('zh-CN', 'Untranslated {0}', 'Open$&{1}'), 'Untranslated Open$&{1}');
});

test('only a verified workspace can adopt or change the profile choice', t => {
  const root = mkdtempSync(join(tmpdir(), 'rho-menu-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const app = { getPreferredSystemLanguages: () => ['zh-Hans'] };
  const ipc = new EventEmitter();
  ipc.handle = (name, handler) => { ipc[name] = handler; };
  const language = languageController(app, root, ipc, () => {});
  const origin = 'http://127.0.0.1:4857';
  const states = [];
  const sender = Object.assign(new EventEmitter(), {
    mainFrame: { url: origin + '/#project=a' }, getURL: () => sender.mainFrame.url,
    send: (_name, state) => states.push(state),
  });
  const event = { sender, senderFrame: sender.mainFrame };
  const read = ipc['rho-language:read'];
  assert.equal(read(event, 'en'), null);
  language.observe(sender, { origin });
  assert.equal(read({ sender, senderFrame: { ...sender.mainFrame } }, 'en'), null);
  assert.equal(read(event, 'en').mode, 'en');
  assert.equal(read(event, 'zh-CN').mode, 'en');
  for (const value of ['zh', 'EN', 123, null, ['system'], {}]) ipc.emit('rho-language:set', event, value);
  assert.equal(language.text('File'), 'File');
  for (const url of [origin + '/#pair=x', origin + '/api/v2', 'https://example.org/']) {
    sender.mainFrame.url = url;
    ipc.emit('rho-language:set', event, 'zh-CN');
    assert.equal(read(event, 'zh-CN'), null);
  }
  assert.equal(states.length, 1);
  sender.mainFrame.url = origin + '/';
  language.options()[0].click();
  assert.equal(language.text('File'), '文件');
  assert.deepEqual(states.at(-1), { mode: 'system', system: 'zh-CN' });
  sender.emit('destroyed');
  language.options()[1].click();
  assert.equal(states.length, 2);
  assert.equal(languageController(app, root, ipc, () => {}).text('File'), 'File');
});

test('changing language preserves update progress and verification gate', async t => {
  const updater = new EventEmitter(), native = new EventEmitter();
  const zip = { url: 'Rho-0.5.50-arm64.zip', size: 128, sha512: Buffer.alloc(64).toString('base64') };
  let language = 'en', menu, progress, checks = 0;
  updater.checkForUpdates = async () => {
    checks++;
    return { isUpdateAvailable: true, updateInfo: { version: '0.5.50', files: [zip] } };
  };
  updater.downloadUpdate = async () => updater.emit('download-progress', { percent: 49.5 });
  t.after(desktopUpdates({ updater, native, platform: 'darwin-arm64', canStage: async () => true,
    text: (...args) => format(language, ...args), progress: next => { progress = next; }, render: next => { menu = next; } }));
  await menu.submenu.at(-1).click();
  assert.equal(progress(), 'Downloading 0.5.50 · 49%');
  language = 'zh-CN';
  assert.equal(progress(), '正在下载 0.5.50 · 49%');
  updater.emit('update-downloaded');
  assert.equal(menu.submenu[0].label, '正在验证 0.5.50…');
  assert.equal(menu.submenu.at(-1).enabled, false);
  native.emit('update-downloaded');
  assert.equal(menu.label, '更新已就绪');
  language = 'en';
  assert.equal(menu.submenu.at(-1).label, 'Restart to Update…');
  assert.equal(checks, 1);
});
