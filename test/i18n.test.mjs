import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import ts from 'typescript';
import { Fault } from '@rho-workspace/plugin-contracts';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoClient } from '../dist/client.js';
import { RhoService } from '../dist/server.js';
import { en, withEnglishFallback } from '../web/i18n/en.ts';
import { zhCN } from '../web/i18n/zh-CN.ts';

test('both catalogs format the same arguments and an omitted entry falls back to English', () => {
  assert.deepEqual(Object.keys(zhCN).sort(), Object.keys(en).sort());
  for (const [key, source] of Object.entries(en)) {
    const translation = zhCN[key];
    assert.equal(typeof translation, typeof source, key);
    if (typeof source === 'string') {
      assert.ok(translation.trim(), key);
      continue;
    }
    assert.equal(source.length, translation.length, key);
    const args = Array.from({ length: source.length }, (_, i) => String(637 + i));
    for (const value of args) {
      assert.ok(source(...args).includes(value), key);
      assert.ok(translation(...args).includes(value), key);
    }
  }
  assert.equal(en.sourceCount(1), '1 source folder');
  assert.equal(en.sourceCount(2), '2 source folders');
  assert.equal(zhCN.sourceCount(2), '2 个源文件夹');
  assert.equal(en.expires('Today at 14:28'), 'Expires today at 14:28');
  const partial = withEnglishFallback({ projects: zhCN.projects });
  assert.equal(partial.projects, '项目');
  assert.equal(partial.reconnect, 'Reconnect');
  assert.equal(partial.noMatch('数据.csv'), 'No projects match “数据.csv”.');
});

test('migrated controls have no literal JSX captions, tooltips or accessible names', async () => {
  const exceptions = new Set(['Rho', 'Agent', 'Esc', 'v']);
  const attributes = new Set(['aria-label', 'title', 'placeholder', 'label', 'loadingLabel']);
  const found = [];
  for (const file of ['home', 'project-list', 'project-guide', 'project', 'shell-project-remove', 'shell-chrome',
    'connection-status', 'commands', 'theme-switcher', 'i18n/language-switcher']) {
    const source = await readFile(new URL('../web/' + file + '.tsx', import.meta.url), 'utf8');
    const tree = ts.createSourceFile(file + '.tsx', source, ts.ScriptTarget.Latest);
    function check(node) {
      const attribute = ts.isJsxAttribute(node) && attributes.has(node.name.text) && node.initializer;
      const literal = ts.isJsxText(node) ? node.text.trim()
        : attribute && ts.isStringLiteral(attribute) ? attribute.text : '';
      if (/\p{L}/u.test(literal) && !exceptions.has(literal)) found.push([file, literal]);
      ts.forEachChild(node, check);
    }
    check(tree);
  }
  assert.deepEqual(found, []);
});

const button = (page, name) => page.getByRole('button', { name, exact: true });
const capture = async (page, name) => {
  if (!process.env.RHO_LANGUAGE_CAPTURE) return;
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(300);
  await page.screenshot({ path: join(process.env.RHO_LANGUAGE_CAPTURE, name + '.png') });
};
async function language(page, lang) {
  await page.locator('html[lang="' + lang + '"]').waitFor();
  assert.equal(await page.title(), lang === 'en' ? 'Rho Workspace' : 'Rho 工作区');
}
async function changeSystem(page, language) {
  await page.evaluate(language => {
    Object.defineProperty(navigator, 'language', { value: language, configurable: true });
    window.dispatchEvent(new Event('languagechange'));
  }, language);
}
async function pick(page, label) {
  const popover = page.locator('.nav-tools-pop');
  if (!(await popover.isVisible())) await page.locator('.nav-tools-trigger').click();
  const option = await button(popover, label).elementHandle();
  await option.click();
  await page.waitForFunction(el => el.getAttribute('aria-pressed') === 'true', option);
  await option.dispose();
}
async function closeMenu(page) {
  await page.keyboard.press('Escape');
  await page.locator('.nav-tools-pop').waitFor({ state: 'hidden' });
}

test('language is a client preference across project opening, drafts and network loss', { timeout: 90000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-language-')));
  let service;
  t.after(async () => {
    try { await service?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
  const folder = join(root, '项目 01');
  await mkdir(folder);
  const csv = 'name,value\n苏州,5\n';
  await writeFile(join(folder, '数据.csv'), csv);
  service = await new RhoService({ root, stateDir: join(root, '.state'), example: false,
    coreBinary: '/missing', rscript: '/missing' }).start();
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const client = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce', viewport: { width: 1250, height: 820 } });
  const errors = [];
  client.setDefaultTimeout(8500);
  client.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  const page = await client.newPage();
  await page.goto(service.url);
  await page.getByText('还没有项目').waitFor();
  await language(page, 'zh-CN');
  await button(page, '新建项目').click();
  await page.getByLabel('项目名称', { exact: true }).fill('A/B');
  await page.getByRole('alert').filter({ hasText: '保留名称' }).waitFor();
  await button(page, '取消').click();
  const project = await admin.call('project.open', { path: '项目 01' });
  await page.reload();
  await page.locator('.project-row').waitFor();
  await t.test('system changes, explicit choices, accessible names and reload', async () => {
    const query = page.getByRole('textbox', { name: '查找项目' });
    await query.fill('项目<🌱>');
    await page.getByText('没有找到与“项目<🌱>”匹配的项目。').waitFor();
    await button(page, '设置与工具').click();
    const group = page.getByRole('group', { name: '语言', exact: true });
    assert.equal(await button(group, '跟随系统').getAttribute('aria-pressed'), 'true');
    await pick(page, 'English');
    await language(page, 'en');
    await capture(page, 'english');
    assert.equal(await page.getByLabel('Find a project', { exact: true }).inputValue(), '项目<🌱>');
    await changeSystem(page, 'zh-SG');
    await language(page, 'en');
    await page.reload();
    await button(page, 'New project').first().waitFor();
    await language(page, 'en');
    await pick(page, 'Follow system');
    await language(page, 'zh-CN');
    for (const [code, expected] of [['fr-FR', 'en'], ['zh-Hans', 'zh-CN'], ['zh-Hant-TW', 'en'], ['zh-SG', 'zh-CN']]) {
      await changeSystem(page, code);
      await language(page, expected);
    }
    await pick(page, '简体中文');
    await changeSystem(page, 'en-US');
    await language(page, 'zh-CN');
    await capture(page, 'settings');
    await closeMenu(page);
    assert.match(await page.locator('.project-row-time').innerText(), /今天/);
    await button(page, '项目操作：项目 01').first().click();
    const remove = page.getByRole('menuitem', { name: zhCN.removeProject('项目 01'), exact: true });
    assert.equal(await remove.getAttribute('title'), zhCN.removeHint);
    await page.keyboard.press('Escape');
  });
  await t.test('the system picker can cancel, fail and retry through the real project endpoint', async () => {
    let calls = 0;
    await button(page, '新建项目').first().click();
    const sheet = page.locator('dialog.project-sheet');
    await sheet.waitFor();
    const choose = button(sheet, '选择文件夹…');
    let resume;
    const gate = new Promise(resolve => { resume = resolve; });
    // Replace just the host dialog. No native window should steal focus in CI.
    service.folderPicker.choose = async () => {
      calls++;
      if (calls === 1) { await gate; return null; }
      if (calls === 2) throw new Fault('unavailable', 'Picker diagnostic');
      return folder;
    };
    await choose.click();
    await sheet.getByText(zhCN.pickerHint).waitFor();
    await capture(page, 'choosing');
    resume();
    await choose.waitFor();
    await page.waitForFunction(() => document.activeElement?.textContent.includes('选择文件夹'));
    await choose.click();
    await sheet.getByRole('alert').filter({ hasText: zhCN.chooseFailed }).waitFor();
    await sheet.getByText(/Picker diagnostic/).waitFor();
    await capture(page, 'picker-failure');
    await choose.click();
    await button(sheet, '打开项目').click();
    await page.getByText('数据.csv', { exact: true }).first().waitFor();
    assert.equal(calls, 3);
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('project'), project.id);
    await capture(page, 'project');
  });
  const epoch = await page.evaluate(() => performance.timeOrigin);
  const requests = [];
  page.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/api/v2/')) requests.push(path.split('/').pop());
  });
  await t.test('same-origin windows follow, another client stays independent and drafts survive', async () => {
    const peer = await client.newPage();
    await peer.goto(page.url());
    await peer.locator('.rail-settings-btn.live').first().waitFor();
    const other = await browser.newPage({ locale: 'en-US' });
    other.setDefaultTimeout(8500);
    await other.goto(page.url());
    await other.getByText('数据.csv', { exact: true }).first().waitFor();
    await language(other, 'en');
    await button(page, 'Agent 面板').click();
    const draft = page.locator('#conversation-input');
    const text = '尚未发送 · 数据.csv 🌱';
    await draft.fill(text);
    await draft.evaluate(el => el.setSelectionRange(2, 5));
    const before = await draft.elementHandle();
    const url = page.url();
    await pick(page, 'English');
    await language(peer, 'en');
    await button(peer, 'Settings and tools').first().waitFor();
    await pick(page, '简体中文');
    await language(peer, 'zh-CN');
    await language(other, 'en');
    await button(other, 'Settings and tools').first().waitFor();
    assert.equal(await before.evaluate(el => el.isConnected), true);
    assert.deepEqual(await draft.evaluate(el => [el.value, el.selectionStart, el.selectionEnd]), [text, 2, 5]);
    assert.equal(page.url(), url);
    assert.deepEqual(requests.filter(m => /^(project\.list|project\.open|project\.pick|conversation\.send|action\.submit)$/.test(m)), []);
    await closeMenu(page);
    await button(page, 'Agent 面板').click();
    await peer.close();
    await other.close();
  });
  await t.test('offline labels switch in place and reconnect only reads', async () => {
    const status = page.locator('.rail-settings-btn').first();
    await status.click();
    await page.locator('.nav-tools-conn-main').click();
    await page.locator('.nav-tools-pop').waitFor({ state: 'hidden' });
    await page.getByText('已同步', { exact: true }).waitFor();
    assert.equal(await status.getAttribute('data-rho-connection'), 'live');
    assert.match(await status.getAttribute('aria-description'), /读取/);
    await capture(page, 'connection');
    await client.setOffline(true);
    const alert = page.locator('.offline-bar[role=alert]');
    await button(alert, '重新连接').waitFor();
    assert.match(await alert.innerText(), /无法连接到 Rho/);
    await capture(page, 'offline');
    await pick(page, 'English');
    await button(alert, 'Reconnect').waitFor();
    await page.locator('.connect-service-strip').getByText(en.unreachable, { exact: true }).waitFor();
    assert.match(await status.getAttribute('aria-description'), /Reconnecting only reads again/);
    await pick(page, '简体中文');
    await closeMenu(page);
    await writeFile(join(folder, '断线时新增.csv'), 'value\n2\n');
    await client.setOffline(false);
    await page.locator('.rail-settings-btn.live').first().waitFor();
    await page.getByText('断线时新增.csv', { exact: true }).first().waitFor();
    await alert.waitFor({ state: 'hidden' });
    await capture(page, 'recovered');
    assert.equal(await page.evaluate(() => performance.timeOrigin), epoch);
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('project'), project.id);
    assert.equal(await readFile(join(folder, '数据.csv'), 'utf8'), csv);
    await button(page, '关闭上下文面板').click();
    // An unpaired local client also observes the list of places and live variables.
    assert.deepEqual(requests.filter(m => /^(action\.|kernel\.|conversation\.send|project\.(pick|open|create))/.test(m)
      && !['kernel.read', 'kernel.places'].includes(m)), []);
  });
  await t.test('short windows can reach both language and the last command', async () => {
    await page.setViewportSize({ width: 390, height: 455 });
    await button(page, '打开导航').click();
    await pick(page, 'English');
    const menu = page.locator('.nav-tools-pop');
    const last = menu.getByRole('menuitem', { name: 'Clean stage (PNG)' });
    await last.scrollIntoViewIfNeeded();
    assert.ok(await menu.evaluate(el => el.scrollTop > 0 && el.lastElementChild.getBoundingClientRect().bottom <= innerHeight));
    await pick(page, '简体中文');
    await capture(page, 'narrow');
    await closeMenu(page);
  });
  await t.test('a paired observation reports revoked access in the current language', async () => {
    const { code } = await admin.call('session.browser.pair', {});
    const scoped = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce' });
    scoped.setDefaultTimeout(8500);
    await scoped.goto(service.url + '/#project=' + project.id + '&pair=' + code);
    await scoped.locator('.rail-settings-btn.live').first().waitFor();
    await scoped.getByText('数据.csv', { exact: true }).first().waitFor();
    const sessionId = await scoped.evaluate(() => JSON.parse(sessionStorage.getItem('rho.browser.session.v1')).principalId);
    assert.notEqual(sessionId, 'browser:local');
    await pick(scoped, '简体中文');
    await closeMenu(scoped);
    await admin.call('session.browser.revoke', { sessionId });
    const message = scoped.locator('.notice-bar p').first();
    await message.waitFor();
    assert.equal(await message.innerText(), zhCN.linkInvalid);
    assert.equal(await scoped.evaluate(() => sessionStorage.getItem('rho.browser.session.v1')), null);
    await scoped.close();
  });
  await t.test('corrupt or unavailable storage does not block opening or switching', async () => {
    const fresh = await browser.newPage({ locale: 'en-US' });
    fresh.setDefaultTimeout(8500);
    await fresh.addInitScript(() => {
      try { localStorage.setItem('rho.language.v1', 'unsupported'); } catch {}
    });
    await fresh.goto(service.url);
    await button(fresh, 'New project').first().waitFor();
    await language(fresh, 'en');
    await fresh.addInitScript(() => Object.defineProperty(window, 'localStorage', {
      get() { throw new DOMException('Unavailable', 'SecurityError'); },
    }));
    await fresh.reload();
    await pick(fresh, '简体中文');
    await language(fresh, 'zh-CN');
    await button(fresh, '新建项目').first().waitFor();
    await closeMenu(fresh);
    await button(fresh, '项目操作：项目 01').first().click();
    await fresh.getByRole('menuitem', { name: zhCN.removeProject('项目 01'), exact: true }).click();
    await fresh.getByText(zhCN.removed('项目 01')).waitFor();
    await button(fresh, '撤销').click();
    await fresh.locator('.project-row').waitFor();
    assert.equal(await readFile(join(folder, '数据.csv'), 'utf8'), csv);
    await fresh.close();
  });
  assert.deepEqual(errors, []);
});
