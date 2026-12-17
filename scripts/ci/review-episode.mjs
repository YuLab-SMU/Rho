// Run with node scripts/ci/review-episode.mjs after npm run build.
// Real browser, disposable local files and service. No runtime, Agent or external message.
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { RhoService } from '../../dist/server.js';
import { RhoClient } from '../../dist/client.js';
import { launchCaptureBrowser } from '../../dist/capture/browser.js';

async function episode(browser, limited) {
  const root = await mkdtemp(path.join(tmpdir(), 'rho-review-ui-'));
  const service = new RhoService({
    root, stateDir: path.join(root, '.service'), port: 0, example: false,
    coreBinary: '/missing', rscript: '/missing',
    ...(limited ? { plugins: ['documents', 'files'] } : {})
  });
  const page = await browser.newPage({ viewport: { width: 1024, height: 808 }, reducedMotion: 'reduce' });
  page.setDefaultTimeout(10000);
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  try {
    await service.start();
    const client = new RhoClient({ url: service.url, token: service.adminToken });
    const project = await client.call('project.create', { name: 'Weekly review' });
    const projectId = project.id;
    const go = section => page.goto(service.url + '/#project=' + projectId + '&page=' + section);
    const button = name => page.getByRole('button', { name, exact: true });
    if (limited) {
      await go('review');
      await expect(page.locator('.review-results')).toContainText('New questions are unavailable');
      await expect(button('Browse files')).toHaveCount(0);
      await expect(page.locator('.review-draft')).toHaveCount(0);
      assert.deepEqual(errors, []);
      return;
    }
    for (const [name, text] of Object.entries({
      '说明.md': '# Weekly report\nCheck Wednesday.',
      'weekly.csv': 'day,count\nMon,1\nWed,42\n',
      'other.csv': 'day,count\nMon,2\nWed,15\n'
    })) await writeFile(path.join(project.root, name), text);
    await client.call('composition.apply', {
      projectId, compositionId: 'workspace', expectedVersion: 0, changeId: 'setup',
      operations: [{ op: 'replace', rootId: 'root', nodes: [
        { kind: 'group', id: 'root', children: ['files'] },
        { id: 'files', kind: 'view', component: 'rho.files', version: '1', props: { title: 'Files' }, bindings: {} }
      ] }]
    });
    await go('plugins');
    const search = page.locator('#plugin-search');
    await search.fill('missing-plugin-xyz');
    await button('Clear search').click();
    await expect(search).toBeFocused();
    await search.fill('Markdown');
    const card = page.locator('.plugin-card').filter({ hasText: 'Documents' });
    await expect(card.locator('.plugin-match')).toHaveText('View · Markdown');
    await expect(card.locator('img')).toHaveAttribute('alt', /^Markdown view/);
    await card.press('Enter');
    await expect(page.locator('.plugin-detail h1')).toBeFocused();
    await page.locator('main .plugin-back').click();
    await expect(card).toBeFocused();
    await expect(search).toHaveValue('Markdown');

    await go('review');
    await button('Browse files').click();
    const file = name => page.locator('.files-row[title="' + name + '"]').first();
    await file('说明.md').click();
    await file('weekly.csv').click();
    // Three columns no longer fit at this width. Let the new file come forward
    // before requesting the narrow Files panel beside it.
    await expect(page.getByRole('tab', { name: 'weekly.csv', exact: true })).toHaveAttribute('aria-selected', 'true');
    await expect(button('Tabs')).toHaveAttribute('aria-pressed', 'true');
    await button('Split view').click();
    await expect(button('Split view')).toHaveAttribute('aria-pressed', 'true');
    const filter = page.locator('.tool-files .tool-search input').first();
    const type = page.getByRole('combobox', { name: 'Filter files by type' });
    await expect(type).toBeVisible();
    await expect(filter).toBeVisible();
    await filter.fill('missing');
    await expect(page.locator('.tool-files')).toContainText('missing');
    await filter.fill('说明');
    await expect(file('说明.md')).toBeVisible();
    await expect(file('weekly.csv')).toHaveCount(0);
    await filter.clear();
    await type.selectOption('notes');
    await expect(file('说明.md')).toBeVisible();
    await expect(file('weekly.csv')).toHaveCount(0);
    await type.selectOption('all');
    // Hold back a real placement response until after the person has left Studio.
    let intercepted = false, resume;
    const release = new Promise(resolve => { resume = resolve; });
    await page.route('**/api/v2/composition.apply', async route => {
      const response = await route.fetch();
      intercepted = true;
      await release;
      await route.fulfill({ response });
    }, { times: 1 });
    await file('other.csv').click();
    await expect.poll(() => intercepted).toBe(true);
    await page.getByText('Review', { exact: true }).first().click();
    const results = page.locator('.review-result');
    await expect(results).toHaveCount(2);
    const acknowledged = page.waitForResponse('**/api/v2/composition.apply');
    resume();
    await acknowledged;
    const first = results.filter({ hasText: 'other.csv' });
    const second = results.filter({ hasText: 'weekly.csv' });
    await first.click();
    const editor = page.locator('.review-draft [contenteditable=true]').first();
    const question = '请核对周三的数量。';
    await editor.click();
    await page.keyboard.insertText(question);
    await expect(button('Keep question')).toBeEnabled();
    await first.click();
    const resultSearch = page.getByRole('searchbox', { name: 'Find a result' });
    await resultSearch.fill('missing-file');
    await expect(results).toHaveCount(0);
    await expect(page.locator('.review-search')).toContainText('No matches');
    await resultSearch.fill('WEEKLY');
    await expect(results).toHaveCount(1);
    await expect(second).toBeVisible();
    await expect(editor).toHaveText(question);
    await resultSearch.fill('');
    await second.click();
    await expect(second).toHaveAttribute('aria-pressed', 'true');
    await expect(first).toHaveAttribute('aria-pressed', 'false');
    await expect(editor).toHaveText(question);
    const picker = page.locator('.review-version select');
    const selection = await picker.inputValue();
    await picker.selectOption({ index: 2 });
    await picker.selectOption(selection);
    await expect(editor).toHaveText(question);
    const [id, version] = JSON.parse(selection);
    await expect(page.locator('.review-subject')).toContainText('weekly.csv');
    await button('Keep question').click();
    await expect(page.locator('.review-question')).toContainText(question);
    const saved = await client.call('annotation.list', { projectId });
    assert.equal(saved.length, 1);
    // Captured resources can live under a restored path. Check the exact
    // reference and the original name presented after the save.
    await expect(page.locator('.review-question .review-subject')).toContainText('weekly.csv');
    await expect(page.locator('.review-question .review-subject')).toContainText(version.slice(0, 8));
    assert.deepEqual(saved[0].anchor.resource, { id, version });
    await expect(page.locator('.rho-review')).toContainText('has not been sent');
    // The project can receive a direct reply without a frozen-context send.
    const grant = await client.call('session.grant', { projectId, externalSessionId: 'ui-fixture' });
    const agent = await RhoClient.fromFile(grant.connectionFile);
    const { annotationId } = saved[0];
    const originalQuestion = await agent.call('annotation.read', { projectId, annotationId });
    await agent.call('annotation.reply', {
      projectId, annotationId, expectedVersion: originalQuestion.version,
      changeId: 'direct-reply', replyTo: originalQuestion.messages[0].id, text: 'Checked Wednesday.'
    });
    await expect(page.locator('.review-reply')).toContainText('Checked Wednesday.');
    await expect(page.locator('.rho-review')).toContainText('An Agent replied to this question. No frozen context');

    assert.deepEqual(errors, []);

    // Independent result revisions. Reading one never supplies a link or a decision.
    const capture = (file, declaration) => client.call('resource.capture', {
      projectId, path: file, ...(declaration ? { declaration } : {})
    });
    const columns = [{ name: 'day', type: 'string', nullValues: [] }, { name: 'count', type: 'number', nullValues: [] }];
    const table = (namespace = 'week') => capture('weekly.csv', {
      path: 'weekly.csv', kind: 'table', format: { encoding: 'csv', columns, key: { column: 'day', namespace } }
    });
    const { id: tableId, version: originalTable } = await table();
    await client.call('annotation.create', {
      projectId, annotationId: 'days', expectedVersion: 0, changeId: 'check-days',
      anchor: { kind: 'table', resource: { id: tableId, version: originalTable }, target: 'rows', entities: ['Mon', 'Wed'] },
      text: 'Which days changed?'
    });
    const report = await capture('说明.md');
    await writeFile(path.join(project.root, 'weekly.csv'), 'day,count\nTue,3\nWed,52\n');
    await table('other-week');
    await go('overview');
    await page.locator('.resume-review').click();
    await expect(page.getByText('Cannot compare these row keys.')).toHaveCount(2);
    await writeFile(path.join(project.root, 'weekly.csv'), 'day,count\nTue,3\nWed,53\n');
    await table();
    await expect(page.locator('.review-results')).toHaveCount(0);
    await expect(page.getByText('No matching row', { exact: true })).toBeVisible();
    await button('Compare fields').click();
    await expect(page.locator('.row-fields tr[data-changed=true]')).toHaveText('count4253');
    await page.keyboard.press('Escape');
    await button('说明.md').click();
    await expect(page.locator('.snapshot-view .turn-text')).toContainText('Check Wednesday.');
    await button('Check against disk').click();
    await expect(page.locator('.disk-check')).toContainText('File matched');
    await writeFile(path.join(project.root, '说明.md'), '# Earlier report\nStill on Monday.');
    await button('Check against disk').click();
    await button('View disk copy').click();
    await expect(page.locator('.snapshot-view')).toContainText('Still on Monday.');
    await button('View recorded copy').click();
    await expect(page.locator('.snapshot-view')).toContainText('Check Wednesday.');
    await expect(page.getByText('Accept these versions')).toHaveCount(0);
    assert.equal((await client.call('annotation.list', { projectId })).length, 2);
    await button('Ask about this version').click();
    await editor.click();
    const followup = '请核对交接报告。';
    await page.keyboard.insertText(followup);
    await button('Keep question').click();
    await expect(page.locator('.review-question')).toContainText(followup);
    const after = await client.call('annotation.list', { projectId });
    assert.deepEqual(after.find(t => t.messages[0].draft.text === followup).anchor.resource,
      { id: report.id, version: report.version });
    await go('overview');
    await page.reload();
    await page.locator('.resume-review').click();
    await expect(page.locator('.review-question')).toContainText(followup);
    await button('Open original').click();
    await expect(page.locator('.snapshot-view')).toContainText('Check Wednesday.');
    await page.keyboard.press('Escape');
    await expect(button('Open original')).toBeFocused();
    await button('3 questions').click();
    await page.locator('.review-thread').filter({ hasText: 'Which days changed?' }).click();
    await expect(page.getByText('Row found', { exact: true })).toBeVisible();

    // Run only local, read-only commands in this disposable folder.
    await go('console');
    const prompt = page.locator('.console-line textarea').first();
    const commands = page.locator('.console-command.mine');
    const read = process.platform === 'win32' ? 'type ' : 'cat ';
    const failed = read + 'missing.csv', corrected = read + 'weekly.csv';
    await prompt.fill(failed);
    await prompt.press('Enter');
    const original = commands.filter({ hasText: failed }).last();
    await expect(original.locator('.console-end')).toContainText('Exit');
    if (!await original.locator('details').evaluate(e => e.open)) await original.locator('summary').click();
    await original.getByText('Edit command').click();
    await expect(prompt).toHaveValue(failed);
    await expect(commands).toHaveCount(1);
    await prompt.fill(corrected);
    await original.getByText('Edit command').click();
    await expect(page.locator('.console-prompt [role=alert]')).toBeVisible();
    await expect(prompt).toHaveValue(corrected);
    await original.getByText('Run again').click();
    await expect(commands).toHaveCount(2);
    await expect(prompt).toHaveValue(corrected);
    await prompt.press('Enter');
    await expect(commands).toHaveCount(3);
    await expect(prompt).toHaveValue('');
    const success = commands.filter({ hasText: corrected }).first();
    if (!await success.locator('details').evaluate(e => e.open)) await success.locator('summary').click();
    await expect(success).toContainText('Wed,53');
    assert.deepEqual(errors, []);
  } finally {
    await page.close();
    await service.close();
    await rm(root, { recursive: true, force: true });
  }
}
const { browser } = await launchCaptureBrowser('auto');
try {
  await episode(browser, true);
  await episode(browser, false);
  console.log('Verified unavailable Review, plugin search and focus, narrow Files, late navigation, exact questions, row comparison, report handoff and Console recovery.');
} finally {
  await browser.close();
}
