import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { RhoService } from '../dist/server.js';
import { CheckedClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

function buildMultiPagePdf(pageCount, padBytes = 0) {
  const chunks = [];
  let offset = 0;
  const push = buf => {
    const b = typeof buf === 'string' ? Buffer.from(buf, 'latin1') : buf;
    chunks.push(b);
    offset += b.length;
  };
  push('%PDF-1.4\n');
  const offsets = [0];
  const kids = [];
  for (let i = 0; i < pageCount; i++) kids.push(`${4 + i * 2} 0 R`);

  offsets.push(offset);
  push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');

  offsets.push(offset);
  push(`2 0 obj\n<< /Type /Pages /Kids [${kids.join(' ')}] /Count ${pageCount} >>\nendobj\n`);

  offsets.push(offset);
  push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  for (let i = 0; i < pageCount; i++) {
    const pageObj = 4 + i * 2;
    const contentObj = 5 + i * 2;
    offsets.push(offset);
    push(`${pageObj} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 360 220] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObj} 0 R >>\nendobj\n`);

    const stream = `BT /F1 18 Tf 40 120 Td (Rho Study Page ${i + 1}) Tj ET\n`;
    offsets.push(offset);
    push(`${contentObj} 0 obj\n<< /Length ${Buffer.byteLength(stream, 'latin1')} >>\nstream\n${stream}endstream\nendobj\n`);
  }

  if (padBytes > 0) {
    // Valid PDF comment padding (100-byte lines starting with '%') to exceed the 8 MiB budget.
    const line = '%' + '0'.repeat(98) + '\n';
    const lineBuf = Buffer.from(line, 'latin1');
    const repeats = Math.ceil(padBytes / lineBuf.length);
    for (let i = 0; i < repeats; i++) push(lineBuf);
  }

  const xrefOffset = offset;
  const totalObjs = offsets.length;
  let xref = `xref\n0 ${totalObjs}\n0000000000 65535 f \n`;
  for (let i = 1; i < totalObjs; i++) {
    xref += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  }
  xref += `trailer\n<< /Size ${totalObjs} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  push(xref);
  return Buffer.concat(chunks);
}

const sha256 = buf => crypto.createHash('sha256').update(buf).digest('hex');

test('PDF #page=N routing, already-open jump, out-of-range notice, retained version identity and > 8 MiB budget guard', { timeout: 90000 }, async t => {
  let launched;
  try { launched = await launchCaptureBrowser('auto'); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-pdf-routing-')));
  const service = new RhoService({
    root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing', rscript: '/missing',
  });
  try {
    const projectDir = path.join(root, 'PdfCase');
    const papersDir = path.join(projectDir, 'papers');
    await fs.mkdir(papersDir, { recursive: true });

    const studyPdf = buildMultiPagePdf(6);
    const retainedV1Pdf = buildMultiPagePdf(3);
    const retainedV2DiskPdf = buildMultiPagePdf(2);
    const bigRetainedPdf = buildMultiPagePdf(4, 9 * 1024 * 1024);
    const bigDiskPdf = buildMultiPagePdf(4, 9 * 1024 * 1024);

    await fs.writeFile(path.join(papersDir, 'study.pdf'), studyPdf);
    await fs.writeFile(path.join(papersDir, 'retained.pdf'), retainedV1Pdf);
    await fs.writeFile(path.join(papersDir, 'big-retained.pdf'), bigRetainedPdf);
    await fs.writeFile(path.join(papersDir, 'big-disk.pdf'), bigDiskPdf);
    await fs.writeFile(path.join(projectDir, 'report.md'), [
      '# Literature Verification',
      '',
      '- [Study page 4](papers/study.pdf#page=4)',
      '- [Study page 2](papers/study.pdf#page=2)',
      '- [Journal page 1275](papers/study.pdf#page=1275)',
      '- [Retained snapshot page 2](papers/retained.pdf#page=2)',
      '- [Big retained paper page 4](papers/big-retained.pdf#page=4)',
      '- [Big disk paper page 4](papers/big-disk.pdf#page=4)',
      '- [Open HTML summary](summary.html)',
      '',
    ].join('\n'));
    await fs.writeFile(path.join(projectDir, 'summary.html'), [
      '<!doctype html><html><body>',
      '<h1>HTML Evidence Summary</h1>',
      '<p><a id="html-pdf-link" href="papers/study.pdf#page=3">HTML Study page 3</a></p>',
      '</body></html>',
    ].join('\n'));

    await service.start();
    const admin = new CheckedClient({ url: service.url, token: service.adminToken });
    const project = await admin.call('project.open', { path: 'PdfCase' });

    // Capture an immutable retained snapshot BEFORE mutating retained.pdf on disk.
    const retainedDigest = sha256(retainedV1Pdf);
    const capturedRetained = await admin.call('resource.capture', {
      projectId: project.id,
      path: 'papers/retained.pdf',
      expectedDigest: retainedDigest,
      declaration: { path: 'papers/retained.pdf', kind: 'media', format: { mimeType: 'application/pdf' } },
    });
    assert.equal(capturedRetained.version, retainedDigest);

    // Overwrite retained.pdf on disk with a 2-page file so we prove the retained 3-page version opens.
    await fs.writeFile(path.join(papersDir, 'retained.pdf'), retainedV2DiskPdf);

    // Register > 8 MiB paper (within 64 MiB resource.register limit, over 8 MiB in-app preview budget).
    const bigRetainedDigest = sha256(bigRetainedPdf);
    await admin.call('resource.register', {
      projectId: project.id,
      expectedDigest: bigRetainedDigest,
      declaration: { path: 'papers/big-retained.pdf', kind: 'media', format: { mimeType: 'application/pdf' } },
    });

    const page = await browser.newPage({ viewport: { width: 1400, height: 880 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const revealCalls = [];
    await page.route('**/api/rpc', async route => {
      const post = route.request().postData() ?? '';
      if (post.includes('"project.reveal"')) revealCalls.push(post);
      await route.continue();
    });

    // Open project Overview and open report.md in Studio.
    await page.goto(service.url + '/#project=' + project.id + '&panel=none');
    await page.getByText('report.md', { exact: true }).first().click({ timeout: 15000 });
    const studyP4 = page.locator('.rho-md-page a', { hasText: 'Study page 4' });
    await expect(studyP4).toBeVisible({ timeout: 15000 });

    // 1. Markdown #page=4 opens small multi-page PDF directly at page 4 of 6.
    await studyP4.click();
    await expect(page.locator('canvas[data-pdf-page="4"]')).toBeVisible({ timeout: 20000 });
    await expect(page.locator('.rho-pdf-tools')).toContainText('Page 4 of 6');
    const studyTabsAfterFirst = await page.getByRole('tab', { name: /study\.pdf/ }).count();
    assert.equal(studyTabsAfterFirst, 1);

    // 2. Clicking #page=2 on an already-open PDF jumps directly to page 2 without opening a duplicate tab.
    await page.getByRole('tab', { name: /report\.md/ }).click();
    await page.locator('.rho-md-page a', { hasText: 'Study page 2' }).click();
    await expect(page.locator('canvas[data-pdf-page="2"]')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.rho-pdf-tools')).toContainText('Page 2 of 6');
    assert.equal(await page.getByRole('tab', { name: /study\.pdf/ }).count(), 1, 'no duplicate PDF tab created');

    // 3. Clicking #page=3 from an HTML document jumps the already-open PDF to page 3.
    await page.getByRole('tab', { name: /report\.md/ }).click();
    await page.locator('.rho-md-page a', { hasText: 'Open HTML summary' }).click();
    const htmlFrame = page.locator('.shell-view iframe.rho-html-frame').first().contentFrame();
    await expect(htmlFrame.locator('#html-pdf-link')).toBeVisible({ timeout: 15000 });
    await htmlFrame.locator('#html-pdf-link').click();
    await expect(page.locator('canvas[data-pdf-page="3"]')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.rho-pdf-tools')).toContainText('Page 3 of 6');

    // 4. Out-of-range #page=1275 shows honest page-count & printed-vs-PDF-page notice without crashing.
    await page.getByRole('tab', { name: /report\.md/ }).click();
    await page.locator('.rho-md-page a', { hasText: 'Journal page 1275' }).click();
    const outOfRange = page.locator('[data-pdf-page-notice="out-of-range"]');
    await expect(outOfRange).toBeVisible({ timeout: 15000 });
    await expect(outOfRange).toContainText('1275');
    await expect(outOfRange).toContainText('6 pages');
    await expect(page.locator('canvas[data-pdf-page]')).toBeVisible();
    // Full-document navigation works and clears the out-of-range notice.
    await page.getByLabel('Go to page').fill('5');
    await page.locator('.rho-pdf-tools button[type="submit"]').click();
    await expect(page.locator('canvas[data-pdf-page="5"]')).toBeVisible({ timeout: 15000 });
    await expect(outOfRange).toHaveCount(0);

    // 5. Retained immutable snapshot opens the retained 3-page version and displays version identity.
    await page.getByRole('tab', { name: /report\.md/ }).click();
    await page.locator('.rho-md-page a', { hasText: 'Retained snapshot page 2' }).click();
    await expect(page.locator('canvas[data-pdf-page="2"]')).toBeVisible({ timeout: 15000 });
    await expect(page.locator('.rho-pdf-tools')).toContainText('Page 2 of 3');
    await expect(page.locator('[data-pdf-version]')).toContainText(retainedDigest.slice(0, 8));

    // 6. > 8 MiB retained PDF triggers memory-budget guard cleanly with local user-clicked affordance.
    await page.getByRole('tab', { name: /report\.md/ }).click();
    await page.locator('.rho-md-page a', { hasText: 'Big retained paper page 4' }).click();
    const budgetCard = page.locator('[data-pdf-budget="exceeded"]');
    await expect(budgetCard).toBeVisible({ timeout: 15000 });
    await expect(budgetCard).toContainText('big-retained.pdf');
    await expect(budgetCard).toContainText('8 MiB');
    await expect(budgetCard.locator('[data-pdf-target-page="4"]')).toBeVisible();
    await expect(budgetCard.locator('[data-pdf-version]')).toContainText(bigRetainedDigest.slice(0, 12));
    await expect(budgetCard.locator('[data-pdf-local-open="true"]')).toBeVisible();
    await expect(budgetCard.locator('[data-pdf-remote-limit="true"]')).toHaveCount(0);
    assert.equal(revealCalls.length, 0, 'opening a >8 MiB PDF must never auto-launch local system viewer');

    // 7. > 8 MiB unregistered disk PDF shows honest budget notice preserving filename & page 4 hint.
    await page.getByRole('tab', { name: /report\.md/ }).click();
    await page.locator('.rho-md-page a', { hasText: 'Big disk paper page 4' }).click();
    const notice = page.locator('.notice-bar');
    await expect(notice).toBeVisible({ timeout: 10000 });
    await expect(notice).toContainText('papers/big-disk.pdf');
    await expect(notice).toContainText('8 MiB');
    await expect(notice).toContainText('page 4');
    await expect(notice.getByRole('button', { name: /Reveal project folder|Open in system PDF reader/ })).toBeVisible();
    assert.equal(revealCalls.length, 0, 'disk >8 MiB PDF guard must never auto-invoke project.reveal');

    // 8. Remote/paired browser session honestly explains local-reader limitation without local launch button.
    const pairing = await admin.call('session.browser.pair', {});
    const pairedContext = await browser.newContext({ viewport: { width: 1400, height: 880 }, reducedMotion: 'reduce' });
    const pairedPage = await pairedContext.newPage();
    const pairedErrors = [];
    pairedPage.on('pageerror', e => pairedErrors.push(e.message));
    try {
      await pairedPage.goto(service.url + '/#pair=' + pairing.code + '&project=' + project.id + '&panel=none');
      // The overview can also list report.md in the saved layout. Open
      // the file from Notes and wait for the reader, including a cold mount.
      const notes = pairedPage.locator('[aria-controls="nav-files-notes"]');
      if (await notes.getAttribute('aria-expanded') === 'false') await notes.click();
      await pairedPage.locator('#nav-files-notes').getByText('report.md', { exact: true }).click({ timeout: 15000 });
      const pairedBigRetainedLink = pairedPage.locator('.rho-md-page a', { hasText: 'Big retained paper page 4' });
      await expect(pairedBigRetainedLink).toBeVisible({ timeout: 15000 });

      await pairedBigRetainedLink.click();
      const pairedBudget = pairedPage.locator('[data-pdf-budget="exceeded"]');
      await expect(pairedBudget).toBeVisible({ timeout: 15000 });
      await expect(pairedBudget).toContainText('big-retained.pdf');
      await expect(pairedBudget.locator('[data-pdf-target-page="4"]')).toBeVisible();
      await expect(pairedBudget.locator('[data-pdf-remote-limit="true"]')).toBeVisible();
      await expect(pairedBudget.locator('[data-pdf-local-open="true"]')).toHaveCount(0);

      await pairedPage.getByRole('tab', { name: /report\.md/ }).click();
      await pairedPage.locator('.rho-md-page a', { hasText: 'Big disk paper page 4' }).click();
      const pairedNotice = pairedPage.locator('.notice-bar');
      await expect(pairedNotice).toBeVisible({ timeout: 10000 });
      await expect(pairedNotice).toContainText('papers/big-disk.pdf');
      await expect(pairedNotice).toContainText('page 4');
      await expect(pairedNotice).toContainText('Remote or paired');
      await expect(pairedNotice.getByRole('button', { name: /Reveal project folder|Open in system PDF reader/ })).toHaveCount(0);
      assert.deepEqual(pairedErrors, []);
    } finally {
      await pairedContext.close();
    }

    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
