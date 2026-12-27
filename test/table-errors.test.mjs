import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { digest } from '@rho-workspace/plugin-contracts';
import { explainFailure } from '../dist/failure.js';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

test('explainFailure translates worker CSV, filesystem and SQLite failures without leaking internal paths', () => {
  const root = '/tmp/project';
  assert.deepEqual(
    explainFailure({ code: 'CSV_RECORD_INCONSISTENT_FIELDS_LENGTH' }, { readOnly: true, root }),
    ['invalid', 'Rows have different numbers of fields. Open Text to inspect the separators and quotes.', { code: 'CSV_RECORD_INCONSISTENT_FIELDS_LENGTH' }],
  );
  assert.deepEqual(
    explainFailure({ code: 'CSV_QUOTE_NOT_CLOSED' }, { readOnly: true, root }),
    ['invalid', 'The table has inconsistent quoting. Open Text to inspect the original lines.', { code: 'CSV_QUOTE_NOT_CLOSED' }],
  );
  assert.deepEqual(
    explainFailure({ code: 'CSV_MAX_RECORD_SIZE' }, { readOnly: true, root }),
    ['limit', 'A row exceeds the table record byte limit. Open Text to inspect the file.', { code: 'CSV_MAX_RECORD_SIZE', limit: 'maxRecordBytes' }],
  );
  assert.deepEqual(
    explainFailure({ code: 'ENOENT', path: '/tmp/project/data/raw_counts.csv' }, { readOnly: true, root }),
    ['not_found', 'The original file could not be found. Check Files before retrying.', { code: 'ENOENT', path: 'data/raw_counts.csv' }],
  );
  assert.deepEqual(
    explainFailure({ code: 'ENOENT', path: '/tmp/project/.rho/plugins/snapshots/abc' }, { readOnly: true, root }),
    ['storage', 'A retained snapshot or project record is missing. Check the original files before retrying.', { code: 'ENOENT' }],
  );
  assert.deepEqual(
    explainFailure({ code: 'EACCES', path: '/tmp/project/data/raw_counts.csv' }, { readOnly: true, root }),
    ['scope', 'Rho may not read this file. Check the folder permissions.', { code: 'EACCES', path: 'data/raw_counts.csv' }],
  );
  assert.deepEqual(
    explainFailure({ errcode: 5 }, { readOnly: true, root }),
    ['unavailable', 'Project records are temporarily busy. Try again in a moment.', { code: 'SQLITE_BUSY' }],
  );
  assert.deepEqual(
    explainFailure(new Error('boom'), { readOnly: true, root, fallback: 'Project inputs could not be read. Check the original files before retrying.' }),
    ['storage', 'Project inputs could not be read. Check the original files before retrying.', {}],
  );
});

test('R row-name count matrices open as real tables and truly unparseable CSVs fall back inline to readable text', { timeout: 65000 }, async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-table-errors-')));
  t.after(() => fs.rm(root, { recursive: true, force: true, maxRetries: 5 }));
  const dir = path.join(root, 'Mouse-KO');
  await fs.mkdir(dir);
  // Real-world DESeq2/R count matrix shape: leading \t + 8 header names above 9 data columns
  const rawCountsCsv = '\tKO1,KO2,KO3,KO4,WT1,WT2,WT3,WT4\nENSMUSG00000000001,5424.67,5957.84,5451.39,4182.13,7148.09,8003.04,5802.75,6195.81\nENSMUSG00000000003,0,0,0,0,0,0,0,0\n';
  const raggedCsv = 'WT_1,KO_1\nGene1,10,20\nGene2,30\n';
  const brokenCsv = 'gene,note\nCd74,"unterminated\n';
  const vanishedCsv = 'gene,count\nCd74,104\n';
  await fs.writeFile(path.join(dir, 'raw_counts_mouseKO.csv'), rawCountsCsv);
  await fs.writeFile(path.join(dir, 'ragged.csv'), raggedCsv);
  await fs.writeFile(path.join(dir, 'broken.csv'), brokenCsv);
  await fs.writeFile(path.join(dir, 'vanished.csv'), vanishedCsv);

  const service = await new RhoService({
    root,
    stateDir: path.join(root, '.state'),
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();
  t.after(() => service.close({ stopSessions: true }));

  const client = new CheckedClient({ url: service.url, token: service.adminToken });
  const project = await client.call('project.open', { path: 'Mouse-KO' });

  // 1. Real R row-name count matrix succeeds directly through compute worker!
  const rawCounts = await client.call('agent.activity.capture', { projectId: project.id, path: 'raw_counts_mouseKO.csv' });
  const countsPage = await client.call('data.page', { projectId: project.id, resource: { id: rawCounts.id, version: rawCounts.version }, offset: 0, limit: 50 });
  assert.equal(countsPage.total, 2);
  assert.deepEqual(countsPage.columns.map(c => c.name), ['row', 'KO1', 'KO2', 'KO3', 'KO4', 'WT1', 'WT2', 'WT3', 'WT4']);
  assert.equal(countsPage.rows[0].row, 'ENSMUSG00000000001');
  assert.equal(countsPage.rows[0].KO1, '5424.67');

  // 2. Truly ragged & broken-quote CSVs still report typed Faults at the API level.
  const ragged = await client.call('agent.activity.capture', { projectId: project.id, path: 'ragged.csv' });
  await assert.rejects(
    client.call('data.page', { projectId: project.id, resource: { id: ragged.id, version: ragged.version }, offset: 0, limit: 50 }),
    err => err?.error?.kind === 'invalid'
      && err?.error?.message === 'Rows have different numbers of fields. Open Text to inspect the separators and quotes.'
      && err?.error?.details?.code === 'CSV_RECORD_INCONSISTENT_FIELDS_LENGTH',
  );

  const broken = await client.call('agent.activity.capture', { projectId: project.id, path: 'broken.csv' });
  await assert.rejects(
    client.call('data.page', { projectId: project.id, resource: { id: broken.id, version: broken.version }, offset: 0, limit: 50 }),
    err => err?.error?.kind === 'invalid'
      && err?.error?.message === 'The table has inconsistent quoting. Open Text to inspect the original lines.'
      && err?.error?.details?.code === 'CSV_QUOTE_NOT_CLOSED',
  );

  // 3. Deleted original file for a registered table reports not_found instead of generic storage fallback.
  const registered = await client.call('resource.register', {
    projectId: project.id,
    expectedDigest: digest(vanishedCsv),
    declaration: {
      path: 'vanished.csv',
      kind: 'table',
      format: {
        encoding: 'csv',
        columns: [
          { name: 'gene', type: 'string', nullValues: [] },
          { name: 'count', type: 'number', nullValues: [] },
        ],
        key: null,
      },
    },
  });
  await fs.unlink(path.join(dir, 'vanished.csv'));
  await assert.rejects(
    client.call('data.page', { projectId: project.id, resource: { id: registered.id, version: registered.version }, offset: 0, limit: 50 }),
    err => err?.error?.kind === 'not_found'
      && err?.error?.message === 'The original file could not be found. Check Files before retrying.'
      && err?.error?.details?.path === 'vanished.csv',
  );

  let browser;
  try { ({ browser } = await launchCaptureBrowser('auto')); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());

  const page = await browser.newPage({ locale: 'zh-CN', colorScheme: 'dark', reducedMotion: 'reduce', viewport: { width: 1280, height: 760 } });
  page.setDefaultTimeout(10000);
  const pageErrors = [];
  page.on('pageerror', err => pageErrors.push(err.message));

  await page.goto(service.url + '/#project=' + project.id + '&page=studio&workspace=workspace&panel=none');

  // Opening raw_counts_mouseKO.csv renders the real interactive grid with zero warnings
  // and offers a quiet pull-based Format note popover for scientists who want to verify alignment.
  await page.getByText('raw_counts_mouseKO.csv', { exact: true }).first().click();
  await expect(page.locator('.ag-root').first()).toContainText('ENSMUSG00000000001');
  await expect(page.locator('.rho-table-meta').first()).toContainText('2 行 · 9 列');
  assert.equal(await page.locator('.rho-table-alert').count(), 0);
  await page.getByRole('button', { name: '解析说明', exact: true }).click();
  const formatPop = page.getByRole('dialog', { name: '解析说明' });
  await expect(formatPop).toContainText('表头含 8 列，数据行含 9 列');
  await expect(formatPop).toContainText('"\\tKO1"');

  if (process.env.RHO_TABLE_ERROR_CAPTURE) {
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(process.env.RHO_TABLE_ERROR_CAPTURE, 'raw-counts-format-note-dark.png') });
  }
  await page.keyboard.press('Escape');

  // Opening truly unparseable broken.csv displays calm line-numbered text with line 2 marked
  // and a pull-based Parse details popover (no blank void, no red warning banner).
  await page.getByText('broken.csv', { exact: true }).first().click();
  const inlineText = page.locator('.table-text-inline').first();
  await expect(inlineText.locator('.table-text-line[data-line="2"].marked')).toContainText('Cd74,"unterminated');
  await expect(page.locator('.table-text-inline-reason').first()).toContainText('文本视图');
  assert.equal(await page.locator('.rho-table-alert').count(), 0);
  await page.getByRole('button', { name: '解析详情', exact: true }).click();
  const detailsPop = page.getByRole('dialog', { name: '解析详情' });
  await expect(detailsPop).toContainText('第 2 行：引号不匹配');
  await expect(detailsPop).toContainText('CSV_QUOTE_NOT_CLOSED');
  await expect(detailsPop.getByRole('button', { name: '定位到第 2 行', exact: true })).toBeVisible();

  if (process.env.RHO_TABLE_ERROR_CAPTURE) {
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(process.env.RHO_TABLE_ERROR_CAPTURE, 'broken-parse-details-zh-dark.png') });
  }
  await page.keyboard.press('Escape');

  // Switching to English updates the inline view and pull-based popover in place.
  await page.locator('.nav-tools-trigger').click();
  await page.locator('.nav-tools-pop button[lang="en"]').click();
  await page.locator('html[lang="en"]').waitFor();
  await page.keyboard.press('Escape');
  await expect(page.locator('.table-text-inline-reason').first()).toContainText('Text view');
  await page.getByRole('button', { name: 'Parse details', exact: true }).click();
  await expect(page.getByRole('dialog', { name: 'Parse details' })).toContainText('Line 2: Inconsistent quoting');

  if (process.env.RHO_TABLE_ERROR_CAPTURE) {
    await page.waitForTimeout(200);
    await page.screenshot({ path: path.join(process.env.RHO_TABLE_ERROR_CAPTURE, 'broken-parse-details-en-dark.png') });
  }

  assert.deepEqual(pageErrors, []);
});
