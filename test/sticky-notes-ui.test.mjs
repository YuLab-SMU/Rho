import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoClient } from '../dist/client.js';
import { RhoService } from '../dist/server.js';

function parseAlpha(rgba) {
  const m = /^rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)$/.exec(rgba || '');
  if (!m) return null;
  return { r: Number(m[1]), g: Number(m[2]), b: Number(m[3]), a: m[4] === undefined ? 1 : Number(m[4]) };
}

test('dark-mode sticky note textareas stay dark-translucent and ReviewDrawer manages, groups and jumps to notes', { timeout: 60000 }, async t => {
  let launched;
  try { launched = await launchCaptureBrowser('auto'); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  t.after(() => browser.close());

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-sticky-ui-')));
  const projDir = path.join(root, 'study');
  const stateDir = path.join(root, '.state');
  await fs.mkdir(path.join(projDir, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(projDir, 'data'), { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const csv = 'GENE,P_ADJ\nTP53,0.001\nMKI67,0.04\n';
  await fs.writeFile(path.join(projDir, 'data', 'de.csv'), csv);
  await fs.writeFile(path.join(projDir, 'scripts', 'run.R'), 'df <- read.csv("data/de.csv")\nfiltered <- subset(df, P_ADJ < 0.05)\n');

  const service = await new RhoService({ root, stateDir, port: 0, example: false, coreBinary: '/missing', rscript: '/missing' }).start();
  t.after(async () => {
    try { await service.close(); }
    finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.open', { path: 'study' });
  const doc = await admin.call('document.open', { projectId: project.id, path: 'scripts/run.R' });
  const tableRes = await admin.call('resource.register', {
    projectId: project.id,
    expectedDigest: createHash('sha256').update(csv).digest('hex'),
    declaration: {
      path: 'data/de.csv',
      kind: 'table',
      format: {
        encoding: 'csv',
        columns: [
          { name: 'GENE', type: 'string', nullValues: [] },
          { name: 'P_ADJ', type: 'number', nullValues: [] },
        ],
        key: null,
      },
    },
  });

  await admin.call('annotation.create', {
    projectId: project.id,
    annotationId: 'note-r-1',
    expectedVersion: 0,
    changeId: 'c-r1',
    kind: 'question',
    stance: 'revise',
    pinned: true,
    text: 'Check P_ADJ threshold',
    anchor: { kind: 'document', documentId: doc.id, version: doc.version, from: 30, to: 66, path: 'scripts/run.R', lines: [2, 2] },
  });
  await admin.call('annotation.create', {
    projectId: project.id,
    annotationId: 'note-t-1',
    expectedVersion: 0,
    changeId: 'c-t1',
    kind: 'note',
    stance: 'protect',
    pinned: true,
    text: 'Keep P_ADJ column raw',
    anchor: { kind: 'table', resource: { id: tableRes.id, version: tableRes.version }, path: 'data/de.csv', target: 'columns', columns: ['P_ADJ'] },
  });

  const page = await browser.newPage({ locale: 'zh-CN', reducedMotion: 'reduce', viewport: { width: 1380, height: 840 } });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    localStorage.setItem('rho.theme.v1', JSON.stringify({ mode: 'dark', preset: 'obsidian' }));
  });

  await page.goto(service.url + '/#project=' + project.id);
  await page.getByText('run.R', { exact: true }).first().click();
  await page.locator('.cm-content').first().waitFor();

  // 1. Dark-mode sticky card: localized stance badge + translucent dark reply/edit textareas (never white box on white ink)
  await page.locator('.rho-cm-sticky-pin.human').first().click();
  const card = page.locator('article.rho-postit.human').first();
  await card.waitFor();
  assert.equal((await card.locator('.rho-postit-stance').innerText()).trim(), '修订');

  await card.getByRole('button', { name: '回复' }).click();
  await card.locator('.rho-postit-reply-box textarea').fill('dark reply');
  const replyStyle = await card.locator('.rho-postit-reply-box textarea').evaluate(el => {
    const st = getComputedStyle(el);
    return { bg: st.backgroundColor, color: st.color };
  });
  const bg = parseAlpha(replyStyle.bg);
  assert.ok(bg && bg.a <= 0.25, `Expected dark-translucent reply textarea background, got ${replyStyle.bg}`);

  await card.locator('.rho-postit-reply-box').getByRole('button', { name: '取消' }).click();
  await card.locator('.rho-postit-text.editable').first().click();
  const editStyle = await card.locator('.rho-postit-inline-edit textarea').evaluate(el => getComputedStyle(el).backgroundColor);
  const editBg = parseAlpha(editStyle);
  assert.ok(editBg && editBg.a <= 0.25, `Expected dark-translucent edit textarea background, got ${editStyle}`);
  await card.locator('.rho-postit-tool[aria-label="收起便签"]').click();

  // 1b. Composer stays minimal (no stance chips) and clearly labels "仅贴便签" vs "贴上并问 Agent"
  await page.locator('button.rho-view-notes-btn:not(.has-open)').first().click();
  const composer = page.locator('.rho-postit.composer');
  await composer.waitFor();
  assert.equal(await composer.locator('.rho-postit-stance-chip').count(), 0);
  await composer.getByRole('button', { name: '仅贴便签' }).waitFor();
  await composer.getByRole('button', { name: '贴上并问 Agent' }).waitFor();
  await page.keyboard.press('Escape');

  // 2. Sticky board (便签墙) management UI: renamed topbar button, target thumbnails, exact sub-locations, grouping, and jump-to-note
  assert.match(await page.locator('.topbar').innerText(), /便签/);
  await page.locator('.nav-review-card').click();
  const drawer = page.locator('.review-drawer');
  await drawer.waitFor();
  const listText = await drawer.innerText();
  assert.match(listText, /便签墙/);
  assert.match(listText, /2 项待解决/);
  assert.match(listText, /L2/);
  assert.match(listText, /列 P_ADJ/);
  assert.ok(!listText.includes('operator'), 'Local notes should display localized You instead of raw operator');
  assert.ok(!listText.includes('Column P_ADJ'), 'Table column subloc should be localized in zh-CN');
  // Target thumbnails render for code and table notes
  await drawer.locator('.note-thumb.is-code').first().waitFor();
  await drawer.locator('.note-thumb.is-table').first().waitFor();

  // Toggle group-by-file mode
  await drawer.locator('.review-group-btn').click();
  await drawer.locator('.review-file-group').first().waitFor();
  assert.equal(await drawer.locator('.review-file-group').count(), 2);

  // Jump from table note card -> opens table and unfolds note clear of the ReviewDrawer
  await drawer.locator('.review-card').filter({ hasText: 'Keep P_ADJ column raw' }).locator('.review-card-act').last().click();
  await page.locator('.ag-root').first().waitFor();
  const jumpedCard = page.locator('article.rho-postit.human').first();
  await jumpedCard.waitFor();
  const overlap = await page.evaluate(() => {
    const postit = document.querySelector('article.rho-postit')?.getBoundingClientRect();
    const panel = document.querySelector('.review-drawer')?.getBoundingClientRect();
    if (!postit || !panel) return null;
    return { postitRight: postit.right, panelLeft: panel.left };
  });
  assert.ok(overlap && overlap.postitRight <= overlap.panelLeft + 4, `Jumped sticky note overlapped review drawer: ${JSON.stringify(overlap)}`);

  assert.deepEqual(errors, []);
});
