import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoClient } from '../dist/client.js';
import { RhoService } from '../dist/server.js';
import { zhCN } from '../web/i18n/workbench-zh-CN.ts';

test('workbench labels preserve every positional value', () => {
  for (const [source, target] of Object.entries(zhCN)) {
    assert.ok(target.trim(), source);
    assert.deepEqual(target.match(/\{\d+\}/g)?.sort(), source.match(/\{\d+\}/g)?.sort(), source);
  }
});

test('an open workspace, plugin search and table controls follow language without translating data', { timeout: 65000 }, async t => {
  const { browser } = await launchCaptureBrowser();
  t.after(() => browser.close());
  const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-language-tools-')));
  const project = join(root, 'Open 项目');
  await mkdir(project);
  const csv = 'Name,Open\nSave,23\n';
  await writeFile(join(project, '数据.csv'), csv);
  await writeFile(join(project, '研究.md'), '# Save\n\nClose 你好。');
  await writeFile(join(project, 'plot.py'), 'print("Open")\n');
  const service = await new RhoService({ root, stateDir: join(root, '.state'), example: false,
    coreBinary: '/missing', rscript: '/missing' }).start();
  t.after(async () => {
    try { await service.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const opened = await admin.call('project.open', { path: 'Open 项目' });
  const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', viewport: { width: 1336, height: 833 } });
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const exact = text => page.getByText(text, { exact: true }).first();
  const switchTo = async lang => {
    await page.locator('.nav-tools-trigger').click();
    await page.locator('.nav-tools-pop button[lang="' + lang + '"]').click();
    await page.locator('html[lang="' + lang + '"]').waitFor();
    await page.keyboard.press('Escape');
  };
  const capture = async name => {
    if (!process.env.RHO_LANGUAGE_CAPTURE) return;
    await page.waitForTimeout(300);
    await page.screenshot({ path: join(process.env.RHO_LANGUAGE_CAPTURE, name + '.png') });
  };
  await page.goto(service.url + '/#project=' + opened.id);
  await page.locator('.nav-tools-trigger').click();
  await page.locator('.nav-tools-pop').getByRole('menuitem', { name: '技能', exact: true }).click();
  const skillSearch = page.getByPlaceholder('搜索技能…');
  const query = 'Open 保存 🌱';
  await skillSearch.fill(query);
  await capture('skills');
  await switchTo('en');
  await page.getByRole('tablist', { name: 'Skill categories' }).waitFor();
  assert.equal(await page.getByPlaceholder('Search skills…').inputValue(), query);
  await switchTo('zh-CN');
  assert.equal(await skillSearch.inputValue(), query);
  await exact('概览').click();
  await exact('数据.csv').click();
  await exact('筛选').waitFor();
  const epoch = await page.evaluate(() => performance.timeOrigin);
  const grid = page.locator('.ag-root').first();
  await grid.getByText('Save', { exact: true }).waitFor();
  assert.match(await page.locator('.rho-table-meta').first().innerText(), /1 行 · 2 列/);
  await exact('筛选').click();
  const filter = page.getByRole('dialog', { name: '筛选行' });
  assert.equal(await filter.locator('option[value=contains]').innerText(), '包含');
  await filter.getByLabel('值', { exact: true }).fill('Save');
  await capture('table-filter');
  await filter.getByRole('button', { name: '应用' }).click();
  await page.locator('.rho-table-chip-clear').waitFor();
  await switchTo('en');
  await exact('Filter').waitFor();
  await page.getByRole('button', { name: 'Remove filter', exact: true }).first().click();
  await grid.getByText('Save', { exact: true }).waitFor();
  await switchTo('zh-CN');
  await exact('概览').click();
  await exact('研究.md').click();
  await exact('Close 你好。').waitFor();
  await page.getByRole('button', { name: '打开视图', exact: true }).waitFor();
  await exact('概览').click();
  await exact('plot.py').click();
  await exact('准备 Python 单元格').waitFor();
  await capture('studio-files');
  await switchTo('en');
  await page.getByRole('button', { name: 'Open view', exact: true }).waitFor();
  await switchTo('zh-CN');
  await page.locator('.nav-tools-trigger').click();
  await page.locator('.nav-tools-pop').getByText('插件', { exact: true }).click();
  const search = page.locator('#plugin-search');
  await search.waitFor();
  await exact('本机无法运行脚本').waitFor();
  await search.fill('表格');
  const tables = page.locator('.plugin-card').filter({ hasText: '浏览和比较' }).first();
  await tables.waitFor();
  await capture('catalog-search');
  await search.fill('Tables');
  await tables.click();
  await page.locator('.plugin-description').filter({ hasText: '按声明的列类型' }).waitFor();
  await capture('plugin-detail');
  await switchTo('en');
  await page.locator('.plugin-description').filter({ hasText: 'Tables reads CSV' }).waitFor();
  await switchTo('zh-CN');
  await page.locator('.plugin-description').filter({ hasText: '按声明的列类型' }).waitFor();
  assert.equal(await page.evaluate(() => performance.timeOrigin), epoch);
  assert.equal(await readFile(join(project, '数据.csv'), 'utf8'), csv);
  assert.equal(await readFile(join(project, 'plot.py'), 'utf8'), 'print("Open")\n');
  assert.deepEqual(errors, []);
});

const extensionPath = fileURLToPath(new URL('../../Rho-plugins/plugins/semantic-figures', import.meta.url));
test('an installed HTML plugin keeps its input, figure and selection across language changes',
  { timeout: 45000, skip: !existsSync(extensionPath) && 'Needs the optional semantic-figures source' }, async t => {
    const { browser } = await launchCaptureBrowser();
    t.after(() => browser.close());
    const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-extension-lang-')));
    const dir = join(root, 'study'), record = join(dir, '.rho-figures', 'a'.repeat(32));
    await mkdir(record, { recursive: true });
    const bytes = Buffer.from('saved snapshot');
    await writeFile(join(dir, 'source.rds'), bytes);
    await writeFile(join(record, 'figure.json'), JSON.stringify({
      schema: 'rho.semantic-figure/1', title: 'Open', adapter: 'ggtree', notes: [],
      source: { path: 'source.rds', sha256: createHash('sha256').update(bytes).digest('hex') },
      entities: [{ key: 'clade:test', kind: 'clade', label: 'Save', members: ['α', '叶'], related: [] }],
      plots: [{ id: 'rectangular', title: 'Rectangular', svg: '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><circle cx="50" cy="50" r="5" data-rho-key="clade:test"/></svg>' }],
    }));
    const service = await new RhoService({ root, stateDir: join(root, '.state'), example: false,
      coreBinary: '/missing', rscript: '/missing' }).start();
    t.after(async () => {
      try { await service.close(); } finally { await rm(root, { recursive: true, force: true }); }
    });
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await client.call('project.open', { path: 'study' });
    const plugin = await client.call('extension.install', { source: extensionPath });
    const view = { id: 'fig', kind: 'view', component: 'rho.extension.html', version: '1', bindings: {},
      props: { pluginId: plugin.id, expectedDigest: plugin.digest, title: 'Interactive figures', entryId: 'workbench' } };
    await client.call('composition.apply', { projectId: project.id, compositionId: 'workspace', expectedVersion: 0,
      changeId: 'figure-view', operations: [{ op: 'replace', rootId: 'root',
        nodes: [{ id: 'root', kind: 'group', children: [view.id] }, view] }] });
    const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce' });
    page.setDefaultTimeout(8000);
    const calls = [], errors = [];
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', req => {
      if (req.url().endsWith('/extension.call')) calls.push(req.postDataJSON().operation);
    });
    await page.goto(service.url + '/#project=' + project.id + '&page=studio&workspace=workspace&panel=none');
    const frame = page.frameLocator('.extension-view iframe').first();
    await frame.locator('#entity-picker').selectOption('clade:test');
    await frame.locator('#status').filter({ hasText: '已保存选择' }).waitFor();
    await frame.locator('#prepare summary').click();
    const path = frame.locator('#source');
    await path.fill('results/Open 数据.rds');
    const input = await path.elementHandle();
    const before = await readFile(join(record, 'selection.json'), 'utf8');
    const previous = [...calls];
    assert.equal(JSON.parse(before).revision, 1);
    for (const [language, label] of [['en', 'Capture figure'], ['zh-CN', '采集图形']]) {
      await page.locator('.nav-tools-trigger').click();
      await page.locator('.nav-tools-pop button[lang="' + language + '"]').click();
      await page.keyboard.press('Escape');
      await frame.getByRole('button', { name: label, exact: true }).waitFor();
      assert.equal(await input.inputValue(), 'results/Open 数据.rds');
      assert.equal(await frame.locator('#selection-title').innerText(), 'Save');
      assert.equal(await frame.locator('#entity-picker').inputValue(), 'clade:test');
      assert.equal(await frame.locator('html').getAttribute('lang'), language);
      assert.deepEqual(calls, previous);
    }
    assert.deepEqual(previous, ['list', 'read', 'select']);
    assert.equal(await readFile(join(record, 'selection.json'), 'utf8'), before);
    assert.deepEqual((await client.call('kernel.read', { projectId: project.id })).sessions, []);
    assert.deepEqual(errors, []);
  });
