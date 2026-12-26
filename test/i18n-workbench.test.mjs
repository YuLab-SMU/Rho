import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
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
  await exact('窗口').waitFor();
  await exact('概览').click();
  await exact('plot.py').click();
  await exact('准备 Python 单元格').waitFor();
  await capture('studio-files');
  await switchTo('en');
  await exact('Windows').waitFor();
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
