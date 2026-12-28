import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoClient } from '../dist/client.js';
import { RhoService } from '../dist/server.js';

const capture = async (page, name) => {
  if (!process.env.RHO_WALKTHROUGH_CAPTURE) return;
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(250);
  await page.screenshot({ path: join(process.env.RHO_WALKTHROUGH_CAPTURE, name + '.png') });
};

test('walkthrough UI fixes: graph claim status colors, non-overlapping check table, redesigned export modal, and zh-CN copy', { timeout: 90000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());

  const root = await realpath(await mkdtemp(join(tmpdir(), 'rho-walkthrough-ui-')));
  let service;
  t.after(async () => {
    try { await service?.close(); }
    finally { await rm(root, { recursive: true, force: true }); }
  });

  const projDir = join(root, 'Paper2Agent-Check');
  await mkdir(join(projDir, 'results'), { recursive: true });
  await mkdir(join(projDir, 'methods'), { recursive: true });
  await mkdir(join(projDir, 'scripts'), { recursive: true });

  await writeFile(join(projDir, 'results', 'supp_table1.csv'), [
    'locus_num,rsID,gene,splice,rna_seq,actual_len_used',
    '17,rs358649,KCTD16,0.525388777256047,-0.715245962142906,2048',
  ].join('\n') + '\n');

  await writeFile(join(projDir, 'results', 'aligned_scores.csv'), [
    'gene,log2fc,quantile',
    'SORT1,0.058,0.99983',
  ].join('\n') + '\n');

  await writeFile(join(projDir, 'methods', 'filter_spec.md'), 'filter = "16KB"\n');
  await writeFile(join(projDir, 'scripts', 'run_filter.py'), 'FILTER = "2KB"\n');
  await writeFile(join(projDir, 'scripts', 'run_filter.R'), [
    'filter <- "2KB"',
    'write.csv(df, "results/filter_lied.csv")',
  ].join('\n') + '\n');
  await writeFile(join(projDir, 'results', 'filter_lied.csv'), 'task,filter,total_variants\nQ5,16KB,768\n');

  await writeFile(join(projDir, 'project-notes.md'), [
    '# Project notes',
    '',
    '## Paper2Agent Reliability Checks',
    '',
    '### Question',
    'Verify which conclusions are safe to present tomorrow.',
    '',
    '### Key results',
    '- Finding 1 (long floats + long field conflict): KCTD16 [check locus_num=17, splice=0.477, rna_seq=0.353, actual_len_used=16384] [table](results/supp_table1.csv).',
    '- Finding 2 (aligned): SORT1 [check gene=SORT1, log2fc=0.058, quantile=0.99983] [table](results/aligned_scores.csv).',
    '- Finding 3 (incomplete python filter): Q5 py [check task=Q5, filter=16KB, total_variants=768] [method](methods/filter_spec.md) [script](scripts/run_filter.py) [table](results/filter_lied.csv).',
    '- Finding 4 (R filter declaration conflict): Q5 R [check task=Q5, filter=16KB, total_variants=768] [method](methods/filter_spec.md) [script](scripts/run_filter.R) [table](results/filter_lied.csv).',
    '- Finding 5 (plain note without check): rs358649 cited in [table](results/supp_table1.csv).',
    '',
  ].join('\n'));

  service = await new RhoService({
    root,
    stateDir: join(root, '.state'),
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.open', { path: 'Paper2Agent-Check' });

  // Capture supp_table1.csv and create a review annotation so we can verify the redesigned Evidence Export modal.
  const captured = await admin.call('resource.capture', { projectId: project.id, path: 'results/supp_table1.csv' });
  await admin.call('annotation.create', {
    projectId: project.id,
    annotationId: 'ann-walkthrough-1',
    expectedVersion: 0,
    kind: 'note',
    pinned: true,
    anchor: { kind: 'resource', path: 'results/supp_table1.csv', resource: { id: captured.id, version: captured.version } },
    text: '先不引用这一行。笔记和当前表的 RNA-seq 符号相反，请找回发表时的原表再核对。',
    changeId: 'ann-walkthrough-1',
  });

  const ctx = await browser.newContext({ locale: 'zh-CN', reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
  const errors = [];
  ctx.setDefaultTimeout(10000);
  ctx.on('page', p => p.on('pageerror', e => errors.push(e.message)));
  const page = await ctx.newPage();

  await page.goto(`${service.url}#project=${project.id}`);
  await page.getByRole('button', { name: '关系图', exact: true }).click();
  await page.locator('.graph-page').waitFor();

  // 1. Graph finding cards distinguish conflict / match / unknown / note visually instead of uniform green dots.
  await page.locator('.lg-claim[data-check="conflict"]').first().waitFor();
  assert.equal(await page.locator('.lg-claim[data-check="conflict"]').count(), 2);
  assert.equal(await page.locator('.lg-claim[data-check="match"]').count(), 1);
  assert.equal(await page.locator('.lg-claim[data-check="unknown"]').count(), 1);
  assert.equal(await page.locator('.lg-claim[data-check="note"]').count(), 1);

  // Cold-imported note line should not show "0 个步骤" or "cited in notes" English wire labels.
  const graphText = await page.locator('.graph-page').innerText();
  assert.ok(!graphText.includes('cited in notes'), 'wire labels should be localized in zh-CN');
  assert.ok(!graphText.includes('0 个步骤'), 'cold-imported note line should not display 0 steps');

  // Toolbar Findings pill highlights conflicts and popover shows per-claim check statuses.
  const findingsBtn = page.locator('.graph-alert-pill.findings');
  await findingsBtn.waitFor();
  assert.match(await findingsBtn.innerText(), /2 项冲突/);
  await findingsBtn.click();
  const findingsPop = page.locator('.findings-popover');
  await findingsPop.waitFor();
  assert.match(await findingsPop.innerText(), /证据冲突/);
  assert.match(await findingsPop.innerText(), /数据一致/);
  assert.match(await findingsPop.innerText(), /检查未完成/);
  await capture(page, '01-graph-findings-popover');

  // 2. Conflict claim inspector: red alert header icon (not checkmark), opaque panel, and zero table text overlap.
  await findingsPop.locator('.graph-pop-row[data-check="conflict"]').first().click();
  const inspector = page.locator('.graph-inspector');
  await inspector.waitFor();
  assert.equal(await inspector.locator('.graph-inspector-head .graph-node-icon.tone-bad').count(), 1);
  await inspector.locator('.finding-check table').waitFor();
  const cellOverlaps = await inspector.evaluate(el => {
    const issues = [];
    for (const row of el.querySelectorAll('.finding-check tbody tr')) {
      const cells = [...row.querySelectorAll('th, td')];
      for (let i = 0; i < cells.length; i++) {
        const cell = cells[i];
        if (cell.scrollWidth > cell.clientWidth + 2) {
          issues.push(`overflow in "${cell.textContent}": scrollWidth=${cell.scrollWidth} > clientWidth=${cell.clientWidth}`);
        }
        if (i + 1 < cells.length) {
          const a = cell.getBoundingClientRect();
          const b = cells[i + 1].getBoundingClientRect();
          if (a.right > b.left + 1) {
            issues.push(`overlap between "${cell.textContent}" and "${cells[i + 1].textContent}"`);
          }
        }
      }
    }
    return issues;
  });
  assert.deepEqual(cellOverlaps, [], `expected zero overlap in finding-check table: ${cellOverlaps.join('; ')}`);
  await capture(page, '02-claim-conflict-inspector');

  // 3. Incomplete claim inspector + R declaration conflict both translate cleanly to zh-CN.
  await findingsBtn.click();
  await findingsPop.locator('.graph-pop-row[data-check="conflict"]').nth(1).click();
  await inspector.locator('.finding-declarations').waitFor();
  const declText = await inspector.innerText();
  assert.match(declText, /与笔记和表格均不一致/);
  assert.ok(!declText.includes('notes and table'), 'should not leak English declaration diff phrase');

  await findingsBtn.click();
  await findingsPop.locator('.graph-pop-row[data-check="unknown"]').click();
  await inspector.locator('.finding-check [data-status="unknown"]').first().waitFor();
  assert.equal(await inspector.locator('.graph-inspector-head .graph-node-icon.tone-warn').count(), 1);
  const incompleteText = await inspector.innerText();
  assert.match(incompleteText, /需要关联 1 个方法 Markdown 文件和 1 个 R 脚本以核对筛选条件。/);
  assert.ok(!incompleteText.includes('Link one method Markdown file'), 'should not leak English filter check message');
  await capture(page, '03-claim-incomplete-inspector');

  // Close inspector, open right Agent panel alongside Graph, and verify narrow composer + Timeline dock + no "类型 @".
  await inspector.getByRole('button', { name: '关闭', exact: true }).click();
  await page.locator('.topbar-actions button', { hasText: 'Agent' }).click();
  await page.locator('.conversation-intro').waitFor();
  const introText = await page.locator('.conversation-intro').innerText();
  assert.ok(!introText.includes('类型 @'), `expected fixed translation instead of "类型 @", got: ${introText}`);
  assert.match(introText, /使用 @/);

  // Bottom sidebar sticky-notes badge should be localized ("1 条便签", not "1 note").
  const reviewDock = page.locator('.nav-review-dock');
  await reviewDock.waitFor();
  assert.match(await reviewDock.innerText(), /1 条便签/);
  assert.ok(!(await reviewDock.innerText()).includes('1 note'));

  // Graph bottom timeline button must remain unclipped inside the dock when Agent panel is open.
  const timelineBtn = page.locator('.graph-timeline .tl-toggle-btn');
  if (await timelineBtn.count()) {
    const fit = await page.evaluate(() => {
      const dock = document.querySelector('.graph-timeline')?.getBoundingClientRect();
      const btn = document.querySelector('.graph-timeline .tl-toggle-btn')?.getBoundingClientRect();
      if (!dock || !btn) return { ok: true };
      return { ok: btn.right <= dock.right + 2 && btn.width >= 48, dockRight: dock.right, btnRight: btn.right, btnWidth: btn.width };
    });
    assert.equal(fit.ok, true, `Timeline button clipped inside dock: ${JSON.stringify(fit)}`);
  }
  await capture(page, '04-graph-with-agent-narrow');

  // 4. Redesigned Evidence Export modal: auto-preview, top-right close button, localized Chinese gaps, and export receipt actions.
  await reviewDock.locator('button').click();
  const reviewDrawer = page.locator('.review-drawer');
  await reviewDrawer.waitFor();
  // Click the review thread if in list mode, then click Export evidence button.
  const exportTrigger = reviewDrawer.getByRole('button', { name: /证据/ });
  if ((await exportTrigger.count()) === 0) {
    await reviewDrawer.locator('.review-card-main').first().click();
  }
  await reviewDrawer.getByRole('button', { name: /证据/ }).click();
  const exportModal = page.locator('dialog.review-overlay:has(.ev-export)');
  await exportModal.waitFor();
  await exportModal.locator('.ev-export-gaps').waitFor();
  const exportText = await exportModal.innerText();
  assert.match(exportText, /此审阅未显式保留或关联任何代码版本。/);
  assert.match(exportText, /没有已记录的 Rho 对话轮次显式引用此审阅/);
  assert.ok(!exportText.includes('No code version was explicitly retained'), 'evidence gaps should be localized');
  assert.ok(!exportText.includes('No captured Rho conversation turn'), 'evidence gaps should be localized');
  await exportModal.getByRole('button', { name: '导出所选内容' }).click();
  await exportModal.locator('.ev-export-done').waitFor();
  await exportModal.getByRole('button', { name: '复制路径' }).waitFor();
  await exportModal.getByRole('button', { name: '打开所在文件夹' }).waitFor();
  await capture(page, '05-evidence-export-modal');

  assert.deepEqual(errors, []);
});
