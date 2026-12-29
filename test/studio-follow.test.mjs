import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect } from '@playwright/test';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { CheckedClient } from './checked-client.mjs';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

// An ACP peer drives a real conversation. Each signal comes from the test
// directory outside the project and waits for an observable UI transition.
const peer = String.raw`import fs from 'node:fs';
import { createInterface } from 'node:readline';
import { setTimeout as wait } from 'node:timers/promises';
const until = async name => { while (!fs.existsSync('../' + name)) await wait(40); };
const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }));
createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method } = JSON.parse(line), reply = result => send({ id, result });
  const sessionId = 'orders';
  const update = update => send({ method: 'session/update', params: { sessionId, update } });
  const say = (messageId, text) => update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
  if (method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (method === 'session/new') return reply({ sessionId });
  if (method !== 'session/prompt') return;
  say('plan', 'Checking');
  await until('more');
  say('plan', ' regional totals.');
  await until('exports');
  update({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: { command: 'node export.js' } });
  fs.mkdirSync('results');
  for (let i = 0; i < 12; i++) fs.writeFileSync('results/export-' + i + '.tsv', 'region\titems\nnorth\t' + i + '\n');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'a', status: 'completed' });
  say('found', 'See results/export-10.tsv.');
  await until('report');
  update({ sessionUpdate: 'tool_call', toolCallId: 'b', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: { command: 'node report.js' } });
  fs.writeFileSync('report.md', '# Regional totals\n');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'b', status: 'completed' });
  say('done', 'Wrote report.md.');
  await until('finish');
  update({ sessionUpdate: 'tool_call', toolCallId: 'panel', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: { command: 'node panel.js' } });
  fs.writeFileSync('orders.rho.html', '<button>Choose</button><button>Clear</button><button>Large</button><script>' +
    'window.rho?.select(["on load"]);' +
    'const [choose,clear,large]=document.querySelectorAll("button");' +
    'choose.onclick=()=>rho.select(["南","西"],"orders");clear.onclick=()=>rho.select([]);large.onclick=()=>rho.select(Array(65).fill("item"));' +
    '</script>');
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'panel', status: 'completed' });
  say('complete', 'Totals checked.\n\n## Results\n\n[Open report](report.md)\n\n:codex-file-citation{path="results/export-10.tsv" purpose="output"}');
  reply({ stopReason: 'end_turn' });
});
`;

test('Graph follows text before files exist and Studio keeps a selected table as a report arrives', async t => {
  let launched;
  try { launched = await launchCaptureBrowser('auto'); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-follow-')));
  const file = path.join(root, 'peer.mjs'), command = { file: process.execPath, args: [file] };
  const signal = name => fs.writeFile(path.join(root, name), '');
  const service = new RhoService({
    root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing', rscript: '/missing',
    codexAcp: { command }, claudeAcp: { command, env: { HOME: root, USERPROFILE: root } }, conversations: { stopGraceMs: 300 },
  });
  try {
    await fs.mkdir(path.join(root, 'Orders'));
    await fs.writeFile(file, peer);
    await service.start();
    const client = new CheckedClient({ url: service.url, token: service.adminToken });
    const person = new BrowserClient({ url: service.url });
    const project = await client.call('project.open', { path: 'Orders' });
    const { conversation } = await person.call('conversation.start', { projectId: project.id, changeId: 'orders', text: 'Check regional totals.' });
    const page = await browser.newPage({ viewport: { width: 1400, height: 860 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    const url = service.url + '/#project=' + project.id + '&conversation=' + conversation.conversationId;
    await page.goto(url + '&page=graph&panel=none');
    const words = page.getByRole('complementary', { name: 'Conversation updates' });
    await expect(words).toContainText('Checking', { timeout: 15000 });
    await signal('more');
    await expect(words).toContainText('Checking regional totals.');
    await signal('exports');
    await expect(words).toContainText('See results/export-10.tsv.');
    const group = page.locator('.lg-bundle.output').first();
    await group.click({ timeout: 15000 });
    // On a fast filesystem some changes can predate the tool receipt.
    // They belong to the message and need not be in the command's stack.
    const member = (await group.getAttribute('title')).split('\n')[0].split('/').at(-1);
    await expect(page.locator('[data-kind=file]').filter({ hasText: member }).first()).toBeVisible();
    await group.click();
    await words.getByRole('button', { name: 'export-10.tsv', exact: true }).click();
    await expect(page.getByRole('complementary', { name: /export-10\.tsv/ })).toBeVisible();
    await expect(page.locator('[data-kind=file]').filter({ hasText: 'export-10.tsv' }).first()).toBeVisible();
    await page.getByRole('button', { name: 'Previous step' }).click();
    await expect(words).toContainText('Checking regional totals.');
    await expect(page.getByRole('complementary', { name: /export-10\.tsv/ })).toHaveCount(0);

    await page.goto(url + '&page=studio');
    await page.reload();
    const setLayout = async name => {
      await page.getByRole('button', { name: 'Studio layout', exact: true }).click();
      await page.getByRole('menuitemradio', { name }).click();
    };
    const pickOutput = async label => {
      await page.getByRole('button', { name: 'Find window', exact: true }).click();
      await page.getByRole('option', { name: label, exact: true }).click();
    };
    await page.getByRole('button', { name: 'Find window', exact: true }).waitFor({ timeout: 15000 });
    const flow = page.getByRole('region', { name: 'Windows by first appearance' });
    await expect(flow.locator('.flow-message').filter({ hasText: 'Checking regional totals.' })).toBeVisible();
    const liveCommands = flow.getByRole('region', { name: 'Commands', exact: true }).first();
    await liveCommands.locator('.flow-title').click();
    await expect(liveCommands.locator('.flow-brief')).toContainText('export.js');
    await liveCommands.locator('.flow-title').click();
    const stack = flow.getByRole('button', { name: '12 TSV files', exact: true });
    await expect(stack).toBeVisible();
    await expect(flow.locator('.flow-window')).toHaveCount(2);
    await stack.click();
    await flow.locator('.flow-files').getByRole('button', { name: 'export-10.tsv', exact: true }).click();
    await expect(flow.locator('.ag-row').first()).toContainText('10', { timeout: 15000 });
    await flow.getByRole('button', { name: 'Text', exact: true }).click();
    await expect(page.locator('.table-text pre')).toHaveText('region\titems\nnorth\t10\n');
    await page.keyboard.press('Escape');
    await flow.getByRole('button', { name: 'Previous file in stack' }).click();
    await expect(flow.locator('.ag-row').first()).toContainText('9', { timeout: 15000 });
    await flow.locator('.flow-window[data-stack] .flow-title').click();
    await expect(flow.locator('.ag-row:visible')).toHaveCount(0);
    await pickOutput('results/export-11.tsv');
    await expect(flow.locator('.ag-row').first()).toContainText('11', { timeout: 15000 });
    await setLayout(/^Panels/);
    await expect(page.getByRole('tab', { selected: true, name: /export-11\.tsv/ })).toBeVisible();
    // Observe actual browser animations as the slots change. A later
    // assertion about a short animation must not depend on the test clock.
    await page.evaluate(() => {
      const stage = document.querySelector('.process-stage');
      const seen = new WeakSet();
      window.arrivals = [];
      window.selections = [];
      new MutationObserver(() => {
        const selected = [...stage.querySelectorAll('[role=tab][aria-selected=true]')].map(el => el.textContent);
        const active = selected.at(-1);
        if (active && active !== window.selections.at(-1)) window.selections.push(active);
        for (const el of stage.querySelectorAll('.shell-panel,.shell-pane,.shell-group,.shell-tab')) {
          for (const animation of el.getAnimations()) {
            if (seen.has(animation) || !animation.effect.getKeyframes().some(frame => 'opacity' in frame || 'margin' in frame)) continue;
            seen.add(animation);
            window.arrivals.push(el.classList[0]);
            if (el.classList.contains('shell-pane')) {
              const dim = el.parentElement.dataset.axis === 'horizontal' ? 'clientWidth' : 'clientHeight';
              const content = el.firstElementChild;
              const start = content[dim];
              window.paneSize = animation.finished.then(() => [start, content[dim]], () => null);
            }
          }
        }
      }).observe(stage, { childList: true, subtree: true });
    });
    const takeChanges = () => page.evaluate(() => ({ arrivals: window.arrivals.splice(0), selections: window.selections.splice(0) }));
    await pickOutput('results/export-6.tsv');
    const row = page.locator('.ag-row:visible').first();
    await expect(row).toContainText('north', { timeout: 15000 });
    await expect(row).toContainText('6');
    assert.deepEqual((await takeChanges()).arrivals, [], 'reduced motion');
    await page.emulateMedia({ reducedMotion: 'no-preference' });
    await pickOutput('results/export-8.tsv');
    await expect(row).toContainText('8', { timeout: 15000 });
    const swap = await takeChanges();
    assert.ok(swap.selections.every(name => !name.includes('Commands')), 'keep the old table while reading the new one');
    assert.equal(swap.arrivals.filter(kind => kind === 'shell-panel').length, 1);
    await signal('report');
    await expect(page.getByRole('tab', { name: /report\.md/ })).toBeAttached({ timeout: 15000 });
    await expect(page.getByRole('tab', { selected: true, name: /export-8\.tsv/ })).toBeVisible();
    await expect(row).toContainText('north');
    const background = await takeChanges();
    assert.ok(background.arrivals.includes('shell-tab'));
    assert.ok(!background.arrivals.includes('shell-panel'));
    // Unsent drafts stay with their view across tab navigation and layout switches.
    const commands = page.getByRole('tab', { name: /Commands/ });
    await commands.click();
    const draft = page.locator('.console-prompt textarea');
    await draft.fill('unsent draft');
    await pickOutput('results/export-6.tsv');
    const result = page.getByRole('tab', { name: /export-6\.tsv/ });
    const report = page.getByRole('tab', { name: /report\.md/ });
    await expect(result).toHaveAttribute('aria-selected', 'true');
    await result.focus();
    await page.keyboard.press('ArrowRight');
    await expect(report).toBeFocused();
    await expect(draft).toHaveValue('unsent draft');
    await page.keyboard.press('ArrowLeft');
    await expect(result).toBeFocused();
    await expect(row).toContainText('6');
    await setLayout(/^Timeline/);
    await expect(flow.locator('.flow-window')).toHaveCount(3);
    await expect(flow.locator('.flow-window').last()).toContainText('report.md');
    await expect(flow.locator('.ag-row').first()).toContainText('6');
    await expect(draft).toHaveValue('unsent draft');
    await expect(flow.locator('.flow-message').filter({ hasText: 'See results/export-10.tsv.' })).toBeVisible();
    await signal('finish');
    const panel = flow.locator('[data-row="orders.rho.html"]');
    await panel.scrollIntoViewIfNeeded({ timeout: 15000 });
    const ui = panel.frameLocator('iframe');
    const choose = ui.getByText('Choose', { exact: true });
    await expect(choose).toBeVisible({ timeout: 15000 });
    // *.rho.html panels inherit live Rho host theme tokens without reloading on light/dark switch.
    const hostStyle = ui.locator('#rho-host-theme');
    await expect(hostStyle).toBeAttached();
    const initialBg = await choose.evaluate(() => getComputedStyle(document.body).backgroundColor);
    await choose.evaluate(() => { window.__rhoThemeCheckToken = 'kept-across-theme'; });
    await page.getByRole('button', { name: 'Switch to dark theme' }).click();
    await expect(ui.locator('html')).toHaveAttribute('data-rho-theme', 'dark', { timeout: 5000 });
    const darkBg = await choose.evaluate(() => getComputedStyle(document.body).backgroundColor);
    assert.notEqual(darkBg, initialBg, 'rho.html panel background switches live with host theme');
    assert.equal(await choose.evaluate(() => window.__rhoThemeCheckToken), 'kept-across-theme', 'theme switch preserves live iframe state without reload');
    await page.getByRole('button', { name: 'Switch to light theme' }).click();
    await expect(ui.locator('html')).toHaveAttribute('data-rho-theme', 'light', { timeout: 5000 });
    if (!await page.locator('#conversation-input').isVisible()) await page.getByRole('button', { name: 'Agent panel' }).click();
    await expect(page.locator('#conversation-input')).toBeVisible();
    const composer = page.locator('.panel-attachment');
    await expect(composer).toHaveCount(0);
    await choose.evaluate(button => button.click());
    await expect(composer).toHaveCount(0);
    await choose.click();
    await expect(composer).toContainText('2 selected');
    await composer.locator('summary').click();
    await expect(composer.locator('li')).toHaveText(['南', '西']);
    await ui.getByText('Clear', { exact: true }).click();
    await expect(composer).toHaveCount(0);
    await ui.getByText('Large', { exact: true }).click();
    await expect(composer).toContainText('up to 64');
    await composer.getByRole('button', { name: 'Remove panel selection' }).click();
    await expect(composer).toHaveCount(0);
    // Return to the same recorded work. Replay should not reopen a live
    // panel, and glancing at the earlier command must not move the clock.
    await page.goto(url + '&page=studio&panel=none&replayAt=' + Date.now());
    await page.reload();
    const byTime = page.getByRole('region', { name: 'Work by time' });
    await expect(byTime).toContainText('Checking regional totals.', { timeout: 15000 });
    await expect(byTime.locator('iframe')).toHaveCount(0);
    const answer = byTime.locator('.studio-answer');
    await expect(answer.getByRole('heading', { name: 'Results' })).toBeVisible();
    await expect(answer).not.toContainText('codex-file-citation');
    await expect(answer.getByRole('button', { name: 'export-10.tsv' })).toBeVisible();
    const stamp = page.getByRole('slider', { name: 'Moment shown' });
    const answerTime = await stamp.getAttribute('aria-valuenow');
    await answer.getByRole('button', { name: 'Open report' }).click();
    await expect(page.getByRole('dialog')).toContainText('Regional totals');
    await page.keyboard.press('Escape');
    await expect(page.getByRole('dialog')).toHaveCount(0);
    assert.equal(await stamp.getAttribute('aria-valuenow'), answerTime);
    const stepStack = byTime.getByLabel('12 TSV files', { exact: true }).first();
    await stepStack.selectOption({ value: 'results/export-6.tsv' }, { timeout: 5000 });
    await expect(byTime.locator('.visit-inspect')).toContainText('results/export-6.tsv');
    assert.equal(await stamp.getAttribute('aria-valuenow'), answerTime);
    await page.getByRole('button', { name: 'Close preview', exact: true }).click();
    const latest = byTime.getByRole('region', { name: 'Commands', exact: true }).last();
    await expect(latest.locator('.visit-brief')).toContainText(['panel.js']);
    await expect(latest.locator('.visit-counts')).toContainText('finished');
    await page.setViewportSize({ width: 680, height: 760 });
    await expect.poll(() => byTime.evaluate(e => e.scrollWidth <= e.clientWidth + 1)).toBe(true);
    await page.setViewportSize({ width: 1400, height: 860 });
    await latest.getByRole('button', { name: /Commands/ }).click();
    const cursor = page.getByRole('slider', { name: 'Moment shown' });
    const before = await cursor.getAttribute('aria-valuenow');
    await latest.getByRole('button', { name: 'Previous use' }).click();
    await expect(latest.getByRole('complementary')).toContainText('report.js');
    await page.keyboard.press('Escape');
    await expect(latest.getByRole('complementary')).toHaveCount(0);
    await expect(latest).toContainText('panel.js');
    assert.equal(await cursor.getAttribute('aria-valuenow'), before);
    await page.getByRole('button', { name: 'Replay', exact: true }).click();
    await page.getByRole('button', { name: /Exit replay/ }).click();
    await expect(flow).toBeVisible();

    // Resume the conversation, including an explicit choice from its result stack.
    await page.getByRole('button', { name: 'Overview', exact: true }).click();
    await page.locator('.board-results').getByLabel('12 TSV files', { exact: true }).selectOption({ label: 'export-9.tsv' }, { timeout: 10000 });
    await page.getByRole('button', { name: 'Open Workspace', exact: true }).click();
    await expect(flow.locator('[data-current] .flow-title')).toContainText('export-9.tsv', { timeout: 10000 });
    await expect(flow.locator('[data-current] .ag-row').first()).toContainText('9');
    assert.equal(new URLSearchParams(new URL(page.url()).hash.slice(1)).get('conversation'), conversation.conversationId);
    await setLayout(/^Panels/);
    const tabs = page.locator('.shell-tab');
    await tabs.getByLabel('12 TSV files', { exact: true }).selectOption({ label: 'export-11.tsv' }, { timeout: 6000 });
    await expect(tabs.getByRole('tab', { name: 'export-11.tsv' })).toHaveAttribute('aria-selected', 'true');
    await setLayout(/^Timeline/);
    await expect(flow.locator('[data-current] .flow-title')).toContainText('export-11.tsv');

    // Saving a split records its mounted panes. Inspect a file outside
    // that limit, then switch back without undoing the split.
    await setLayout(/^Panels/);
    const beforeSplit = await page.locator('.shell-pane').count();
    await tabs.getByRole('tab', { name: 'export-11.tsv' }).click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Split right', exact: true }).click({ timeout: 5000 });
    await expect(page.locator('.shell-pane')).toHaveCount(beforeSplit + 1);
    await page.getByRole('button', { name: 'Studio layout', exact: true }).click();
    await expect(page.getByRole('menuitemradio', { name: /^Tabs/ })).toHaveCount(0);
    await page.keyboard.press('Escape');
    const panes = await page.locator('.shell-pane').count();
    assert.ok(panes > 1);
    await pickOutput('results/export-8.tsv');
    await expect(tabs.getByRole('tab', { name: 'export-8.tsv' })).toHaveAttribute('aria-selected', 'true');
    await setLayout(/^Timeline/);
    await expect(flow.locator('[data-current] .flow-title')).toContainText('export-8.tsv');
    await setLayout(/^Panels/);
    await expect(page.locator('.shell-pane')).toHaveCount(panes);
    await expect(tabs.getByRole('tab', { name: 'export-11.tsv' })).toHaveAttribute('aria-selected', 'true');
    await expect(tabs.getByRole('tab', { name: 'export-8.tsv' })).toHaveAttribute('aria-selected', 'true');
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});

const splitContinuityPeer = String.raw`import fs from 'node:fs';
import { createInterface } from 'node:readline';
const send = data => console.log(JSON.stringify({ jsonrpc: '2.0', ...data }));
createInterface({ input: process.stdin }).on('line', async line => {
  const { id, method } = JSON.parse(line), reply = result => send({ id, result });
  const sessionId = 'split-continuity';
  const update = update => send({ method: 'session/update', params: { sessionId, update } });
  const say = (messageId, text) => update({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } });
  if (method === 'initialize') return reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (method === 'session/new') return reply({ sessionId });
  if (method !== 'session/prompt') return;
  update({ sessionUpdate: 'tool_call', toolCallId: 'mk', title: 'Terminal', kind: 'execute', status: 'pending', rawInput: { command: 'node make-panel.js' } });
  fs.mkdirSync('results', { recursive: true });
  fs.writeFileSync('results/metrics.tsv', 'item\tstatus\nItem-1\tfail\nItem-2\tfail\nItem-3\tpass\n');
  fs.writeFileSync('findings.rho.html', [
    '<!doctype html><html><body>',
    '<div id="summary">8 of 8 items</div>',
    '<button id="toggle-filter" type="button">Filter failing</button>',
    '<button id="toggle-detail" type="button" aria-expanded="false">Expand row</button>',
    '<div id="detail-body" hidden>Expanded diagnostic details</div>',
    '<button id="sel-a" type="button">Select A</button>',
    '<button id="sel-b1" type="button">Select B1</button>',
    '<button id="sel-b2" type="button">Select B2</button>',
    '<button id="sel-b3" type="button">Select B3</button>',
    '<button id="sel-fallback" type="button">Select Fallback</button>',
    '<button id="sel-clear" type="button">Clear</button>',
    '<div style="height:900px"></div>',
    '<script>',
    'window.rho?.select(["untrusted-on-load"]);',
    'window.__rhoSplitToken = "kept-" + Math.random().toString(36).slice(2);',
    'let filtered = false;',
    'const summary = document.getElementById("summary");',
    'const detailBtn = document.getElementById("toggle-detail");',
    'const detailBody = document.getElementById("detail-body");',
    'document.getElementById("toggle-filter").onclick = () => { filtered = !filtered; summary.textContent = filtered ? "5 of 8 items" : "8 of 8 items"; };',
    'detailBtn.onclick = () => { const open = detailBody.hidden; detailBody.hidden = !open; detailBtn.setAttribute("aria-expanded", String(open)); };',
    'const currentFilter = () => summary.textContent;',
    'document.getElementById("sel-a").onclick = () => window.rho?.select(["Item-A1", "Item-A2"], currentFilter());',
    'document.getElementById("sel-b1").onclick = () => window.rho?.select(["Item-B1a", "Item-B1b"], currentFilter());',
    'document.getElementById("sel-b2").onclick = () => window.rho?.select(["Item-B2a", "Item-B2b"], currentFilter());',
    'document.getElementById("sel-b3").onclick = () => window.rho?.select(["Item-B3a", "Item-B3b"], currentFilter());',
    'document.getElementById("sel-fallback").onclick = () => window.rho?.select(["Item-FB1", "Item-FB2"], currentFilter());',
    'document.getElementById("sel-clear").onclick = () => window.rho?.select([]);',
    '</script></body></html>',
  ].join(''));
  update({ sessionUpdate: 'tool_call_update', toolCallId: 'mk', status: 'completed' });
  say('done', 'Wrote results/metrics.tsv and findings.rho.html.');
  reply({ stopReason: 'end_turn' });
});
`;

test('Studio split-right keeps interactive reading state and delivers 3/3 fresh selections without touching user draft', async t => {
  let launched;
  try { launched = await launchCaptureBrowser('auto'); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-split-continuity-')));
  const file = path.join(root, 'split-peer.mjs'), command = { file: process.execPath, args: [file] };
  const service = new RhoService({
    root, stateDir: path.join(root, 'state'), example: false, coreBinary: '/missing', rscript: '/missing',
    codexAcp: { command }, claudeAcp: { command, env: { HOME: root, USERPROFILE: root } }, conversations: { stopGraceMs: 300 },
  });
  try {
    await fs.mkdir(path.join(root, 'SplitCase'));
    await fs.writeFile(file, splitContinuityPeer);
    await service.start();
    const client = new CheckedClient({ url: service.url, token: service.adminToken });
    const person = new BrowserClient({ url: service.url });
    const project = await client.call('project.open', { path: 'SplitCase' });
    const { conversation } = await person.call('conversation.start', {
      projectId: project.id, changeId: 'split-case', text: 'Build interactive findings panel.',
    });
    const page = await browser.newPage({ viewport: { width: 1640, height: 900 }, reducedMotion: 'reduce' });
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.goto(service.url + '/#project=' + project.id + '&conversation=' + conversation.conversationId + '&page=studio');
    await page.getByRole('button', { name: 'Studio layout', exact: true }).waitFor({ timeout: 15000 });
    await page.getByRole('button', { name: 'Studio layout', exact: true }).click();
    await page.getByRole('menuitemradio', { name: /^Panels/ }).click();

    const panelTab = page.getByRole('tab', { name: /findings\.rho\.html/ });
    await expect(panelTab).toBeVisible({ timeout: 15000 });
    await expect(page.getByRole('tab', { name: /metrics\.tsv/ })).toBeVisible({ timeout: 15000 });
    await panelTab.click();
    const ui = page.locator('.shell-view iframe.rho-html-frame').first().contentFrame();
    await expect(ui.locator('#toggle-filter')).toBeVisible({ timeout: 15000 });

    if (!await page.locator('#conversation-input').isVisible()) {
      await page.getByRole('button', { name: 'Agent panel' }).click();
    }
    const chatInput = page.locator('#conversation-input');
    await expect(chatInput).toBeVisible();
    const typedDraft = 'Keep my unsent question intact across splits.';
    await chatInput.fill(typedDraft);

    const attachment = page.locator('.panel-attachment');
    // On-load untrusted selection must never attach automatically.
    await expect(attachment).toHaveCount(0);

    // Set non-default reading state: filter to 5 of 8 items and expand the detail row.
    await ui.locator('#toggle-filter').click();
    await expect(ui.locator('#summary')).toHaveText('5 of 8 items');
    await ui.locator('#toggle-detail').click();
    await expect(ui.locator('#detail-body')).toBeVisible();
    const initialToken = await ui.locator('#summary').evaluate(() => window.__rhoSplitToken);
    const hasMoveBefore = await page.evaluate(() => typeof Element.prototype.moveBefore === 'function');

    const cycles = [
      { btn: '#sel-b1', expected: ['Item-B1a', 'Item-B1b'] },
      { btn: '#sel-b2', expected: ['Item-B2a', 'Item-B2b'] },
      { btn: '#sel-b3', expected: ['Item-B3a', 'Item-B3b'] },
    ];
    for (let i = 0; i < cycles.length; i++) {
      const cycle = cycles[i];
      // Select A -> verify -> Clear -> verify empty -> Split right -> Select B -> verify ONLY B.
      await ui.locator('#sel-a').click();
      await expect(attachment).toContainText('2 selected');
      await attachment.locator('summary').click();
      await expect(attachment.locator('li')).toHaveText(['Item-A1', 'Item-A2']);
      await ui.locator('#sel-clear').click();
      await expect(attachment).toHaveCount(0);
      await expect(chatInput).toHaveValue(typedDraft);

      const groupsBefore = await page.locator('.shell-group').count();
      await panelTab.click({ button: 'right' });
      await page.getByRole('menuitem', { name: 'Split right', exact: true }).click({ timeout: 5000 });
      await expect(page.locator('.shell-group')).toHaveCount(groupsBefore + 1);

      if (hasMoveBefore) {
        // Atomic moveBefore preserves live iframe DOM state without reloading the frame.
        await expect(ui.locator('#summary')).toHaveText('5 of 8 items');
        await expect(ui.locator('#detail-body')).toBeVisible();
        assert.equal(await ui.locator('#summary').evaluate(() => window.__rhoSplitToken), initialToken, `cycle ${i + 1} kept live iframe without reload`);
      }

      // Synthetic clicks must never modify draft after split.
      await ui.locator('#sel-a').evaluate(btn => btn.click());
      await expect(attachment).toHaveCount(0);

      // Real user selection B must arrive cleanly with ONLY B (3/3).
      await ui.locator(cycle.btn).click();
      await expect(attachment).toContainText('2 selected', { timeout: 5000 });
      await attachment.locator('summary').click();
      await expect(attachment.locator('li')).toHaveText(cycle.expected);
      await expect(chatInput).toHaveValue(typedDraft);

      // Clear and dock back into previous group before next split cycle.
      await ui.locator('#sel-clear').click();
      await expect(attachment).toHaveCount(0);
      if (i < cycles.length - 1) {
        await panelTab.click();
        await page.locator('.command-trigger').first().click();
        await page.locator('#command-layout-previous').click();
        await expect(page.locator('.shell-group')).toHaveCount(groupsBefore);
      }
    }

    // Also verify non-moveBefore fallback path: force DOM detach/reload on split and verify
    // generation-token reconnect still delivers ONLY the fresh selection without touching chat draft.
    await panelTab.click();
    await page.locator('.command-trigger').first().click();
    await page.locator('#command-layout-previous').click();
    await expect(page.locator('.shell-group')).toHaveCount(2);
    await page.evaluate(() => {
      Object.defineProperty(Element.prototype, 'moveBefore', { value: undefined, configurable: true, writable: true });
    });
    const groupsBeforeFallback = await page.locator('.shell-group').count();
    await panelTab.click({ button: 'right' });
    await page.getByRole('menuitem', { name: 'Split right', exact: true }).click({ timeout: 5000 });
    await expect(page.locator('.shell-group')).toHaveCount(groupsBeforeFallback + 1);
    const reloadedUi = page.locator('.shell-view iframe.rho-html-frame').first().contentFrame();
    await expect(reloadedUi.locator('#sel-fallback')).toBeVisible({ timeout: 15000 });
    await expect(attachment).toHaveCount(0);
    await reloadedUi.locator('#sel-fallback').click();
    await expect(attachment).toContainText('2 selected', { timeout: 5000 });
    await attachment.locator('summary').click();
    await expect(attachment.locator('li')).toHaveText(['Item-FB1', 'Item-FB2']);
    await expect(chatInput).toHaveValue(typedDraft);
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
    await service.close({ stopSessions: true });
    await fs.rm(root, { recursive: true, force: true, maxRetries: 5 });
  }
});
