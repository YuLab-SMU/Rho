import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

const MINIMAL_PDF = Buffer.from(
  '%PDF-1.4\n1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj\n2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj\n3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj\nxref\n0 4\n0000000000 65535 f \n0000000009 00000 n \n0000000058 00000 n \n0000000115 00000 n \ntrailer << /Size 4 /Root 1 0 R >>\nstartxref\n190\n%%EOF\n',
  'utf8',
);

const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=',
  'base64',
);

test('Episode 2 ("Can a person read the answer?"): stale Project notes badges, 1-click TableComparison, single-line Graph fit, zero-404 static PNG, and PDF page viewer', async t => {
  let launched;
  try {
    launched = await launchCaptureBrowser('auto');
  } catch {
    t.skip('No local Chromium/Chrome binary available');
    return;
  }

  const shotDir = process.env.RHO_EP2_SHOT_DIR ? path.resolve(process.env.RHO_EP2_SHOT_DIR) : null;
  if (shotDir) await fs.mkdir(shotDir, { recursive: true });

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-ep2-answer-')));
  const projectsRoot = path.join(root, 'projects');
  const stateDir = path.join(root, 'state');
  const projDir = path.join(projectsRoot, 'base-r-airquality-dirty');
  await fs.mkdir(path.join(projDir, 'analysis'), { recursive: true });
  await fs.mkdir(path.join(projDir, 'results'), { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });

  const csvV1 = [
    'month_key,month,n,mean_ozone',
    'month-05,May,24,24.125',
    'month-06,Jun,9,29.444444',
    'month-07,Jul,26,59.115385',
    'month-08,Aug,23,60.0',
    'month-09,Sep,29,31.448276',
  ].join('\n') + '\n';

  const csvV2 = [
    'month_key,month,n,mean_ozone',
    'month-05,May,26,23.615385',
    'month-06,Jun,9,29.444444',
    'month-07,Jul,26,59.115385',
    'month-08,Aug,26,59.961538',
    'month-09,Sep,29,31.448276',
  ].join('\n') + '\n';

  await fs.writeFile(path.join(projDir, 'analysis', 'ozone.R'), '# Monthly ozone summary\nwrite.csv(df, "results/monthly_ozone.csv", row.names = FALSE)\n', 'utf8');
  await fs.writeFile(path.join(projDir, 'results', 'monthly_ozone_v1_complete.csv'), csvV1, 'utf8');
  await fs.writeFile(path.join(projDir, 'results', 'monthly_ozone.csv'), csvV1, 'utf8');
  await fs.writeFile(path.join(projDir, 'results', 'monthly_bar_external.png'), PNG_1X1);
  await fs.writeFile(path.join(projDir, 'results', 'qc_report.pdf'), MINIMAL_PDF);
  // Overview shows the 3 most recently modified of these 4 results. Files written back to back
  // can share a timestamp on Linux, so give each a distinct time: the earlier complete-cases
  // table is the one folded into "1 more in Files", the PNG and PDF stay on the Overview.
  const nowSec = Date.now() / 1000;
  await fs.utimes(path.join(projDir, 'results', 'monthly_ozone_v1_complete.csv'), nowSec - 300, nowSec - 300);
  await fs.utimes(path.join(projDir, 'results', 'monthly_ozone.csv'), nowSec - 240, nowSec - 240);
  await fs.utimes(path.join(projDir, 'results', 'monthly_bar_external.png'), nowSec - 180, nowSec - 180);
  await fs.utimes(path.join(projDir, 'results', 'qc_report.pdf'), nowSec - 120, nowSec - 120);
  await fs.writeFile(
    path.join(projDir, 'project-notes.md'),
    [
      '# Airquality monthly ozone analysis',
      '',
      '## Monthly ozone summary',
      '<!-- rho:session=c-airq-01 -->',
      '',
      '### Finding',
      'With complete-cases filtering, **May has n = 24 observations (mean = 24.125 ppb) and August has n = 23 observations (mean = 60.000 ppb)** in [results/monthly_ozone.csv](results/monthly_ozone.csv).',
      '',
    ].join('\n'),
    'utf8',
  );

  const service = await new RhoService({
    root: projectsRoot,
    stateDir,
    port: 0,
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
  }).start();

  const browser = launched.browser;
  const pageErrors = [];
  const consoleErrors = [];
  const failedRequests = [];

  try {
    const admin = new RhoClient({ url: service.url, token: service.adminToken });
    const proj = await admin.call('project.open', { path: 'base-r-airquality-dirty' });

    // Record v1 claim birth hashes in the work graph, then mutate results/monthly_ozone.csv to v2.
    await admin.call('graph.read', { projectId: proj.id, mode: 'overview' });
    await fs.writeFile(path.join(projDir, 'results', 'monthly_ozone.csv'), csvV2, 'utf8');
    // Touch analysis/ozone.R and open it so project has a workspace composition too.
    await admin.call('project.openFile', {
      projectId: proj.id,
      path: 'analysis/ozone.R',
      compositionId: 'workspace',
      expectedVersion: 0,
      changeId: 'ep2-open-ozone',
    });

    const afterGraph = await admin.call('graph.read', { projectId: proj.id, mode: 'overview' });
    assert.equal(afterGraph.staleClaims.total, 1, 'server work graph must detect 1 stale claim after CSV mutation');

    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    const page = await context.newPage();
    page.on('pageerror', err => pageErrors.push(String(err)));
    page.on('console', msg => {
      if (msg.type() === 'error') consoleErrors.push(msg.text());
    });
    page.on('response', res => {
      if (res.status() >= 400) failedRequests.push(`${res.status()} ${res.url()}`);
    });

    // 1. Overview (1440px): quiet pull-on-demand History menu (no nagging banner) + table thumbnail shows month-08.
    await page.goto(`${service.url}/#project=${encodeURIComponent(proj.id)}&page=overview`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.overview-history-trigger', { timeout: 15000 });
    assert.equal(await page.locator('.overview-stale-card').count(), 0, 'Overview must not show a nagging top banner');
    // Wait for featured table thumbnail to render and check month-08 is visible (6-row preview).
    await page.waitForSelector('.figure-thumb.table', { timeout: 10000 });
    const thumbText = await page.locator('.figure-thumb.table').first().textContent();
    assert.match(thumbText ?? '', /month-08/, 'table thumbnail on Overview should show August (month-08)');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, '01-overview-1440.png') });

    // 2. Open the pull-based History popover -> Project notes: header stale pill + inline Outdated banner + [See diff] button.
    await page.locator('.overview-history-trigger').click();
    await page.waitForSelector('.overview-history-pop', { timeout: 10000 });
    const historyPopText = await page.locator('.overview-history-pop').textContent();
    assert.match(historyPopText ?? '', /Updated since notes/i);
    assert.match(historyPopText ?? '', /monthly_ozone\.csv/);
    await page.locator('.overview-history-pop button:has-text("Open notes")').first().click();
    await page.waitForSelector('.notes-stale-pill', { timeout: 10000 });
    await page.waitForSelector('.rho-md-stale-block', { timeout: 10000 });
    await page.waitForSelector('.rho-md-stale-bar', { timeout: 10000 });
    const notesPill = await page.locator('.notes-stale-pill').textContent();
    assert.match(notesPill ?? '', /1 outdated/i);
    const staleBarText = await page.locator('.rho-md-stale-bar').first().textContent();
    assert.match(staleBarText ?? '', /Outdated/i);
    assert.match(staleBarText ?? '', /monthly_ozone\.csv/);
    assert.ok(await page.locator('.rho-md-stale-bar .rho-md-stale-btn:has-text("See diff")').count() >= 1);

    // 3. Click [See diff] directly inside Project notes -> Studio opens monthly_ozone.csv right into TableComparison!
    await page.locator('.rho-md-stale-bar .rho-md-stale-btn').first().click();
    await page.waitForSelector('.rho-comparison table tbody tr', { timeout: 15000 });
    const diffText = await page.locator('.rho-comparison').textContent();
    assert.match(diffText ?? '', /What changed/);
    assert.match(diffText ?? '', /2\s*changed/);
    assert.match(diffText ?? '', /month-05/);
    assert.match(diffText ?? '', /month-08/);
    assert.match(diffText ?? '', /\+2/);
    assert.match(diffText ?? '', /\+3/);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, '02-studio-notes-diff-1440.png') });

    // Close comparison back to AG Grid and verify Compare with... button exists in Studio header.
    await page.locator('.rho-comparison button:has-text("Back to table")').click();
    await page.waitForSelector('button:has-text("Compare with")', { timeout: 10000 });

    // 4. Mobile viewport (390x844): Project notes still visibly displays Outdated badge and inline warning.
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForSelector('.context-sheet .notes-stale-pill', { timeout: 10000 });
    await page.waitForTimeout(350);
    assert.ok(await page.locator('.context-sheet .notes-stale-pill').first().isVisible(), '390px notes header pill must be visible');
    assert.ok(await page.locator('.context-sheet .rho-md-stale-bar').first().isVisible(), '390px inline stale banner must be visible');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, '03-notes-390.png') });
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.waitForTimeout(350);
    await page.locator('button[aria-label="Hide notes"]').first().click();

    // 5. Read the changed source in Findings, then check the same claim on the activity map.
    await page.locator('button:has-text("Graph")').first().click();
    const modes = page.getByRole('group', { name: 'Graph view' });
    const findings = modes.getByRole('button', { name: 'Findings', exact: true });
    await findings.waitFor({ timeout: 15000 });
    assert.equal(await findings.getAttribute('aria-pressed'), 'true');
    const selected = page.locator('.finding-list button[aria-pressed="true"]');
    await selected.getByText('monthly_ozone.csv changed since this note', { exact: true }).waitFor({ timeout: 10000 });
    assert.match(await selected.innerText(), /May has n = 24/);
    const history = page.getByRole('region', { name: 'File history' });
    assert.match(await history.innerText(), /results\/monthly_ozone\.csv/);
    assert.equal(await page.locator('.graph-coverage').count(), 0);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, '04-findings-1440.png') });
    const openVersion = history.getByRole('button', { name: /Open saved version/ });
    await openVersion.click();
    const may = page.locator('.snapshot-view tr').filter({ hasText: 'month-05' });
    await may.waitFor({ timeout: 10000 });
    assert.match(await may.innerText(), /May\s+26\s+23\.615385/);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, '04-saved-table-1440.png') });
    await page.keyboard.press('Escape');
    await page.locator('.snapshot-view').waitFor({ state: 'hidden' });

    // Single-line auto-expand still fits the viewport, without an empty Work column.
    await modes.getByRole('button', { name: 'Activity map', exact: true }).click();
    await page.waitForSelector('.lg-claim', { timeout: 15000 });
    await page.waitForTimeout(350);
    const graphMetrics = await page.evaluate(() => {
      const claim = document.querySelector('.lg-claim');
      const rect = claim?.getBoundingClientRect();
      const labels = [...document.querySelectorAll('.lg-label')].map(el => el.textContent?.trim());
      const allText = document.querySelector('.graph-canvas')?.textContent ?? '';
      return {
        claimVisible: !!rect && rect.left >= 0 && rect.right <= window.innerWidth + 2 && rect.width > 40,
        claimRect: rect ? { left: Math.round(rect.left), right: Math.round(rect.right), top: Math.round(rect.top), bottom: Math.round(rect.bottom) } : null,
        labels,
        hasConcluded: labels.includes('Concluded') || allText.includes('Concluded'),
        hasEmptyWorkLabel: labels.includes('Work'),
      };
    });
    assert.equal(graphMetrics.claimVisible, true, `Stale claim card must fit inside 1440px viewport without clipping: ${JSON.stringify(graphMetrics)}`);
    assert.equal(graphMetrics.hasConcluded, true);
    assert.equal(graphMetrics.hasEmptyWorkLabel, false, `Single-line graph with 0 steps must collapse empty Work column: ${JSON.stringify(graphMetrics)}`);
    if (shotDir) await page.screenshot({ path: path.join(shotDir, '04-graph-1440.png') });
    await findings.click();
    await selected.waitFor({ timeout: 10000 });
    assert.match(await selected.innerText(), /May has n = 24/);

    // 6. External static PNG: renders honest "Static image · not row-bound" pill + sibling shortcut + ZERO 404 figure.read requests!
    await page.locator('button:has-text("Overview")').first().click();
    await page.waitForSelector('button:has-text("monthly_bar_external.png")', { timeout: 10000 });
    await page.locator('button:has-text("monthly_bar_external.png")').first().click();
    await page.waitForSelector('.media-static-badge', { timeout: 10000 });
    const staticBadge = await page.locator('.media-static-badge').textContent();
    assert.match(staticBadge ?? '', /Static image.*not row-bound/i);
    const picture = 'figure img[alt*="monthly_bar_external.png"]';
    await page.locator(picture).evaluate(image => image.decode());
    if (shotDir) await page.screenshot({ path: path.join(shotDir, '05-static-png-1440.png') });

    // Leave the next figure as soon as it mounts, before Chrome has fetched its blob.
    // Removing the DOM node alone does not cancel the browser's queued image load.
    await page.locator('button:has-text("Overview")').first().click();
    const png = page.locator('button:has-text("monthly_bar_external.png")').first();
    await png.waitFor();
    await page.evaluate(selector => {
      const observer = new MutationObserver(() => {
        const image = document.querySelector(selector);
        if (!image) return;
        observer.disconnect();
        const revoke = URL.revokeObjectURL;
        const url = image.src;
        URL.revokeObjectURL = function (value) {
          if (value === url) {
            window.figureReleased = image.complete ? 'settled' : 'pending';
            URL.revokeObjectURL = revoke;
          }
          revoke.call(URL, value);
        };
        Array.from(document.querySelectorAll('button')).find(button => button.innerText.includes('Overview')).click();
      });
      observer.observe(document.body, { subtree: true, childList: true });
    }, picture);
    await png.click();
    await page.waitForFunction(() => window.figureReleased, null, { timeout: 10000 });
    assert.equal(await page.evaluate(() => window.figureReleased), 'settled', 'the detached figure still needs its URL until the read settles');

    // 7. Wait for the rendered page, then check both ways to use the original PDF.
    await page.waitForSelector('button:has-text("qc_report.pdf")', { timeout: 10000 });
    await page.locator('button:has-text("qc_report.pdf")').first().click();
    const viewer = page.locator('.rho-pdf[data-rho-view-state="ready"]');
    await viewer.locator('canvas[data-pdf-page="1"]').waitFor({ timeout: 10000 });
    const openPdf = viewer.getByRole('link', { name: 'Open in new tab' });
    const savePdf = viewer.getByRole('link', { name: 'Download' });
    assert.equal(await openPdf.getAttribute('target'), '_blank');
    assert.match(await openPdf.getAttribute('href'), /^blob:/);
    assert.equal(await savePdf.getAttribute('href'), await openPdf.getAttribute('href'));
    const [download] = await Promise.all([page.waitForEvent('download', { timeout: 10000 }), savePdf.click()]);
    assert.equal(download.suggestedFilename(), 'qc_report.pdf');
    assert.deepEqual(await fs.readFile(await download.path()), MINIMAL_PDF);
    assert.equal(await page.locator('.notice-bar').count(), 0, 'PDF must open cleanly without an unsupported-file error notice');
    if (shotDir) await page.screenshot({ path: path.join(shotDir, '06-pdf-viewer-1440.png') });

    // 8. A partial file listing is visible before interpreting a missing result in either view.
    const folder = path.join(projDir, 'exports', 'tables');
    await fs.mkdir(folder, { recursive: true });
    await Promise.all(Array.from({ length: 251 }, (_, i) => fs.writeFile(path.join(folder, i + '.txt'), '')));
    await page.locator('button:has-text("Graph")').first().click();
    await selected.waitFor({ timeout: 15000 });
    const coverage = page.locator('.graph-coverage');
    await coverage.waitFor({ timeout: 10000 });
    assert.match(await coverage.innerText(), /exports\/tables/);
    await modes.getByRole('button', { name: 'Activity map', exact: true }).click();
    await page.waitForSelector('.lg-claim', { timeout: 15000 });
    assert.match(await coverage.innerText(), /exports\/tables/);

    assert.deepEqual(failedRequests, [], `Zero 404/4xx/5xx requests expected, got: ${failedRequests.join('; ')}`);
    assert.deepEqual(pageErrors, [], `Zero page errors expected, got: ${pageErrors.join('; ')}`);
    assert.deepEqual(consoleErrors, [], `Zero console errors expected, got: ${consoleErrors.join('; ')}`);
  } finally {
    await browser.close().catch(() => {});
    if (service.server.listening) await service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});
