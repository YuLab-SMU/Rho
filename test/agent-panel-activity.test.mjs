import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { expect } from '@playwright/test';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoService } from '../dist/server.js';
import { RhoClient } from '../dist/client.js';
import { BrowserClient } from '../dist/browser.js';
import { standIn } from './support/stand-in.mjs';

const stand = { skip: process.platform === 'win32' && 'POSIX shell stub binaries run on macOS and Linux only' };

// Minimal ACP JSON-RPC stub executable representing a locally installed ACP CLI (e.g. OpenCode)
// that completes `initialize`, `session/new`, and `session/close` cleanly.
const fakeAcpAgent = (name, modelName) => `#!/usr/bin/env node
const { createInterface } = require('node:readline');
const send = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n');
createInterface({ input: process.stdin }).on('line', line => {
  if (!line.trim()) return;
  const r = JSON.parse(line);
  if (r.method === 'initialize') {
    return send({ id: r.id, result: { protocolVersion: 1, agentInfo: { name: ${JSON.stringify(name)}, version: '1.0.0' }, agentCapabilities: { sessionCapabilities: { close: {} } } } });
  }
  if (r.method === 'session/new') {
    return send({ id: r.id, result: { sessionId: 'acp-sess-1', configOptions: [{ id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'default', options: [{ value: 'default', name: ${JSON.stringify(modelName)} }] }] } });
  }
  if (r.method === 'session/close' || r.method === 'session/delete') {
    return send({ id: r.id, result: {} });
  }
  if (r.method === 'session/prompt') {
    return send({ id: r.id, result: { stopReason: 'end_turn' } });
  }
});
`;

// Claude CLI stand-in: "slow" stays running until stopped; any other prompt finishes immediately.
const fakeClaude = `#!/usr/bin/env node
const args = process.argv.slice(2), at = name => args[args.indexOf(name) + 1];
const session = args.includes('--resume') ? at('--resume') : at('--session-id');
let text = ''; process.stdin.on('data', d => text += d);
process.stdin.on('end', () => {
  const out = record => process.stdout.write(JSON.stringify({ session_id: session, ...record }) + '\\n');
  out({ type: 'system', subtype: 'init', model: 'claude-sonnet-4-6' });
  if (text.trim().startsWith('slow')) {
    out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool-slow', name: 'Read', input: { file_path: 'counts.csv' } }] } });
    setInterval(() => {}, 1000);
    return;
  }
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'Completed analysis summary.' }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'Completed analysis summary.', num_turns: 1, duration_ms: 14 });
});
`;

test('Agent composer menu surfaces installed local ACP & desktop Agents with 1-click enable, and unified Agent Activity window tracks multiple Agents and parallel sessions', { ...stand, timeout: 90_000 }, async t => {
  let launched;
  try { launched = await launchCaptureBrowser(); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  t.after(() => browser.close());

  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-agent-hub-')));
  const fakeHome = path.join(root, 'home');
  const opencodeBinDir = path.join(fakeHome, '.opencode', 'bin');
  const kimiBinDir = path.join(fakeHome, '.kimi-code', 'bin');
  const workbuddyDir = path.join(fakeHome, '.workbuddy');
  await fs.mkdir(path.join(root, 'study'), { recursive: true });
  await fs.writeFile(path.join(root, 'study', 'counts.csv'), 'gene,a,b\nTP53,12,24\n');
  await fs.mkdir(opencodeBinDir, { recursive: true });
  await fs.mkdir(kimiBinDir, { recursive: true });
  await fs.mkdir(workbuddyDir, { recursive: true });

  await fs.writeFile(path.join(opencodeBinDir, 'opencode'), fakeAcpAgent('opencode', 'OpenCode Default'), { mode: 0o755 });
  await fs.writeFile(path.join(kimiBinDir, 'kimi'), fakeAcpAgent('kimi', 'Kimi K2'), { mode: 0o755 });
  await fs.writeFile(path.join(workbuddyDir, 'settings.json'), '{"configured":true}\n');
  const claude = await standIn(path.join(root, 'claude-stub.mjs'), fakeClaude, { exe: true });

  // Point HOME to our hermetic fakeHome so detectLocalAgents & installedAcpAgents see exact local installs!
  const prevHome = process.env.HOME;
  const prevPath = process.env.PATH;
  const prevWorkbuddy = process.env.WORKBUDDY_HOME;
  const prevOpencodeData = process.env.OPENCODE_DATA_DIR;
  const prevXdgConfig = process.env.XDG_CONFIG_HOME;
  const prevDsh = process.env.DSH_HOME;
  process.env.HOME = fakeHome;
  process.env.PATH = `${path.dirname(process.execPath)}:/usr/bin:/bin`;
  process.env.WORKBUDDY_HOME = workbuddyDir;
  process.env.OPENCODE_DATA_DIR = path.join(fakeHome, '.local', 'share', 'opencode');
  process.env.XDG_CONFIG_HOME = path.join(fakeHome, '.config');
  process.env.DSH_HOME = path.join(fakeHome, '.dsh');

  const service = await new RhoService({
    root,
    stateDir: path.join(root, '.state'),
    example: false,
    rscript: '/missing',
    claude,
    agentBackend: 'claude-cli',
  }).start();

  t.after(async () => {
    await service.close().catch(() => {});
    process.env.HOME = prevHome;
    process.env.PATH = prevPath;
    if (prevWorkbuddy === undefined) delete process.env.WORKBUDDY_HOME; else process.env.WORKBUDDY_HOME = prevWorkbuddy;
    if (prevOpencodeData === undefined) delete process.env.OPENCODE_DATA_DIR; else process.env.OPENCODE_DATA_DIR = prevOpencodeData;
    if (prevXdgConfig === undefined) delete process.env.XDG_CONFIG_HOME; else process.env.XDG_CONFIG_HOME = prevXdgConfig;
    if (prevDsh === undefined) delete process.env.DSH_HOME; else process.env.DSH_HOME = prevDsh;
    await fs.rm(root, { recursive: true, force: true });
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.open', { path: 'study' });
  const person = new BrowserClient({ url: service.url });

  // Start TWO separate Claude Code conversations (one running, one completed) + ONE external MCP Agent (Antigravity).
  const conv1 = await person.call('conversation.start', {
    projectId: project.id,
    changeId: 'hub-c1',
    text: 'Summarize counts.csv',
  });
  for (let i = 0; i < 80; i++) {
    const r = await person.call('conversation.read', { projectId: project.id, conversationId: conv1.conversation.conversationId });
    if (r.turns.at(-1)?.state !== 'running') break;
    await new Promise(res => setTimeout(res, 40));
  }
  const conv2 = await person.call('conversation.start', {
    projectId: project.id,
    changeId: 'hub-c2',
    text: 'slow: run long qc pass on counts.csv',
  });
  // Wait for slow turn to emit its tool call.
  for (let i = 0; i < 80; i++) {
    const r = await person.call('conversation.read', { projectId: project.id, conversationId: conv2.conversation.conversationId });
    if (r.turns.at(-1)?.steps.length > 0) break;
    await new Promise(res => setTimeout(res, 40));
  }

  // Register an external MCP/CLI Agent ("Antigravity") and have it call project.entries so it shows live!
  const agyGrant = path.join(root, 'agy.json');
  await service.agentConnection(project.id, 'antigravity-main', agyGrant, undefined, undefined, 'layered-business', { label: 'Antigravity' });
  const agyClient = new RhoClient(JSON.parse(await fs.readFile(agyGrant, 'utf8')));
  await agyClient.call('project.entries', { projectId: project.id });

  const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce', viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));

  await page.goto(`${service.url}/#project=${project.id}&page=studio&workspace=workspace&panel=agent`);

  // Switching away from a running session must not dispatch its queue into another one.
  const switchTo = async title => {
    await page.locator('.conversation-title').click();
    await page.locator('.history-row').filter({ hasText: title }).click();
    await expect(page.locator('.conversation-turns')).toContainText(title);
  };
  await switchTo('slow:');
  await page.locator('#conversation-input').fill('Follow up only in the slow session');
  await page.locator('.composer-send:not(.stop)').evaluate(button => { button.click(); button.click(); });
  const queued = page.locator('.composer-queue-row');
  await expect(queued).toHaveCount(1);
  await switchTo('Summarize');
  await expect(queued).toHaveCount(0);
  await switchTo('slow:');
  await expect(queued.locator('.composer-queue-text')).toHaveText('Follow up only in the slow session');
  await page.getByRole('button', { name: 'Clear queue' }).click();
  await page.locator('.conversation-head button[aria-label="New conversation"]').click();
  await expect(page.locator('.conversation-turns')).toHaveCount(0);
  const other = await person.call('conversation.read', { projectId: project.id, conversationId: conv1.conversation.conversationId });
  assert.equal(other.turns.length, 1);

  // --- PART 1: Composer `< Agent` menu shows installed local ACP CLIs & external desktop Agents ---
  await page.locator('.setting-chip').first().click();
  await page.locator('[data-row="agent"]').click();

  const menu = page.locator('.menu-pop');
  await expect(menu.getByText('Installed locally · click to enable')).toBeVisible();
  await expect(menu.locator('.menu-choice-install').filter({ hasText: 'OpenCode' })).toBeVisible();
  await expect(menu.locator('.menu-choice-install').filter({ hasText: /Kimi (CLI|Code)/ })).toBeVisible();
  await expect(menu.getByText('External window · MCP / CLI')).toBeVisible();
  await expect(menu.locator('.menu-choice-external').filter({ hasText: 'WorkBuddy' })).toBeVisible();

  // 1-click enable OpenCode right inside the composer menu -> adds & switches active Agent to OpenCode!
  await menu.locator('.menu-choice-install').filter({ hasText: 'OpenCode' }).click();
  // After enabling, menu returns to root view with OpenCode selected as the active Agent!
  await expect(menu.locator('[data-row="agent"]')).toContainText('OpenCode', { timeout: 10000 });
  await page.keyboard.press('Escape');

  // --- PART 2: Unified Agent Activity window for multiple Agents & multiple sessions of same Agent ---
  const activityBtn = page.locator('.conv-activity-btn');
  await expect(activityBtn).toBeVisible();
  await expect(activityBtn).toContainText(/[1-9]/);
  await activityBtn.click();

  const hub = page.locator('.aah-pane');
  await expect(hub).toBeVisible();

  // Verify BOTH Claude Code sessions are shown distinctly (#1 and #2) alongside Antigravity!
  const claudeCards = hub.locator('.aah-card[data-agent-key="claude-code"]');
  await expect(claudeCards).toHaveCount(2);
  await expect(claudeCards.nth(0).locator('.aah-session-num')).toHaveText('#1');
  await expect(claudeCards.nth(1).locator('.aah-session-num')).toHaveText('#2');
  await expect(hub.locator('.aah-card[data-agent-key="antigravity"]')).toHaveCount(1);

  // Filter by Claude Code pill -> hides Antigravity, keeps both Claude Code sessions.
  await hub.locator('.aah-pill').filter({ hasText: 'Claude Code' }).click();
  await expect(hub.locator('.aah-card')).toHaveCount(2);
  // Reset back to All Agents.
  await hub.locator('.aah-pill').filter({ hasText: 'All Agents' }).click();
  await expect(hub.locator('.aah-card')).toHaveCount(3);

  // Toggle "Group by Agent" -> renders separate groups for Claude Code (2) and Antigravity (1).
  await hub.getByRole('button', { name: 'Group by Agent', exact: true }).click();
  await expect(hub.locator('.aah-group')).toHaveCount(2);
  await hub.getByRole('button', { name: 'Group by Agent', exact: true }).click();

  // Switch to "Live feed" -> shows unified chronological events across Agents.
  await hub.getByRole('tab', { name: /Live feed/i }).click();
  await expect(hub.locator('.aah-feed-row').first()).toBeVisible();

  // Switch back to Sessions and stop the running Claude Code session right from the unified monitor!
  await hub.getByRole('tab', { name: /Sessions/i }).click();
  const runningCard = hub.locator('.aah-card.state-running').filter({ hasText: 'slow:' }).first();
  await expect(runningCard).toBeVisible();
  await runningCard.getByRole('button', { name: 'Stop', exact: true }).click();
  await expect(hub.locator('.aah-card.state-running').filter({ hasText: 'slow:' })).toHaveCount(0, { timeout: 10000 });

  assert.deepEqual(errors, []);
});

test('Conversation keeps drafts and search local and retries a lost acknowledgement under the original identity', { ...stand, timeout: 60_000 }, async t => {
  let launched;
  try { launched = await launchCaptureBrowser(); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-conversation-')));
  await fs.mkdir(path.join(root, 'study'));
  const claude = await standIn(path.join(root, 'claude.mjs'), fakeClaude, { exe: true });
  const service = await new RhoService({
    root, stateDir: path.join(root, '.state'), coreBinary: '/missing', rscript: '/missing',
    example: false, claude, agentBackend: 'claude-cli',
  }).start();
  t.after(async () => {
    await browser.close();
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const { id: projectId } = await admin.call('project.open', { path: 'study' });
  const client = new BrowserClient({ url: service.url });
  const start = async text => (await client.call('conversation.start', { projectId, text, changeId: text })).conversation.conversationId;
  const first = await start('Alpha');
  const second = await start('Beta');
  const read = conversationId => client.call('conversation.read', { projectId, conversationId });
  for (const id of [first, second]) await expect.poll(async () => (await read(id)).turns.at(-1).state).toBe('completed');

  const slow = await start('slow-queue');
  await expect.poll(async () => (await read(slow)).turns.at(-1).steps.length).toBeGreaterThan(0);
  const page = await browser.newPage({ locale: 'en-US', viewport: { width: 1440, height: 900 } });
  const errors = [];
  page.on('pageerror', err => errors.push(err.message));
  const input = page.locator('#conversation-input');
  const select = async title => {
    await page.locator('.conversation-title').click();
    await page.locator('.history-row').filter({ hasText: title }).click();
    await expect(page.locator('.conversation-turns')).toContainText(title);
  };
  await page.goto(service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=agent');
  await select('Alpha');
  // Completing a reference uses Tab or Enter without submitting the draft.
  for (const key of ['Tab', 'Enter']) {
    await input.fill('@chat:Beta');
    await expect(page.locator('.composer-ref-pop .composer-ac-item')).toHaveCount(1);
    await input.press('ArrowDown');
    await input.press(key);
    await expect(input).toHaveValue('');
    await expect(page.locator('.composer-ref-chip-main')).toHaveCount(1);
  }
  await input.fill('@chat:Beta');
  await input.press('Escape');
  await expect(page.locator('.composer-ref-pop')).toHaveCount(0);
  await expect(input).toHaveValue('@chat:Beta');
  await select('Beta');
  await expect(page.locator('.composer-ref-chip-main')).toHaveCount(0);
  await select('Alpha');
  assert.equal((await read(first)).turns.length, 1);
  await input.fill('草稿 α');
  await page.getByRole('button', { name: 'Stash draft', exact: true }).click();
  await expect(input).toHaveValue('');
  await page.locator('.conversation button[aria-label^="Stashed drafts"]').click();
  await expect(input).toHaveValue('草稿 α');
  await input.press('Control+f');
  await page.locator('.conv-find-bar input').fill('ALPHA');
  await expect(page.locator('.turn.is-find-active')).toHaveCount(1);
  await select('Beta');
  await expect(page.locator('.conv-find-bar')).toHaveCount(0);
  await expect(input).toHaveValue('');
  await input.fill('Keep beta');
  await select('Alpha');
  await expect(input).toHaveValue('草稿 α');

  // The service accepts the turn, but its first acknowledgement never reaches the panel.
  const requests = [];
  let nextReply = 'drop';
  await page.route('**/api/v2/conversation.send', async route => {
    requests.push(route.request().postDataJSON());
    const reply = nextReply;
    nextReply = 'pass';
    if (reply === 'pass') return route.continue();
    if (reply === 'refuse') {
      return route.fulfill({ status: 409, json: { ok: false, error: { kind: 'conflict', message: 'Queue refusal' } } });
    }
    await route.fetch();
    await route.abort();
  });
  await page.locator('.composer-send').evaluate(button => { button.click(); button.click(); });
  const retry = page.getByRole('button', { name: 'Retry', exact: true });
  await expect.poll(() => requests.length).toBe(1);
  await expect(retry).toBeVisible();
  assert.equal(requests.length, 1);
  await page.reload();
  await expect(input).toHaveValue('草稿 α');
  await expect(retry).toBeVisible();
  if (process.env.RHO_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.RHO_SCREENSHOT_DIR, 'conversation-retry.png') });
  assert.equal(requests.length, 1);
  await retry.click();
  await expect(input).toHaveValue('');
  assert.deepEqual(requests, [requests[0], requests[0]]);
  assert.equal(requests[0].conversationId, first);
  assert.deepEqual((await read(first)).turns.map(turn => turn.text), ['Alpha', '草稿 α']);
  await select('Beta');
  await expect(input).toHaveValue('Keep beta');

  // A queued send must not consume a new draft written while the previous turn runs.
  await select('slow-queue');
  await input.fill('Queued follow-up');
  await page.locator('.composer-send:not(.stop)').click();
  await expect(page.locator('.composer-queue-row')).toHaveCount(1);
  await input.fill('Still drafting');
  nextReply = 'refuse';
  await page.getByRole('button', { name: 'Stop & send', exact: true }).click();
  await expect.poll(() => requests.length).toBe(3);
  await expect(page.locator('.composer-queue-text')).toHaveText('Queued follow-up');
  await expect(input).toHaveValue('Still drafting');
  assert.equal((await read(slow)).turns.length, 1);

  // A lost reply belongs to the queued send. Retrying it must preserve the newer draft.
  nextReply = 'drop';
  await page.getByRole('button', { name: 'Send now', exact: true }).click();
  await expect(retry).toBeVisible();
  await page.reload();
  await expect(retry).toBeVisible();
  await expect(input).toHaveValue('Queued follow-up');
  assert.equal(requests.length, 4);
  await retry.click();
  await expect(input).toHaveValue('Still drafting');
  await expect(page.locator('.composer-queue-row')).toHaveCount(0);
  assert.equal(requests.length, 5);
  assert.equal(Object.hasOwn(requests[3], 'queued'), false);
  assert.deepEqual(requests[4], requests[3]);
  assert.deepEqual((await read(slow)).turns.map(t => t.text), ['slow-queue', 'Queued follow-up']);
  if (process.env.RHO_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.RHO_SCREENSHOT_DIR, 'conversation-queue-retry.png') });
  // A refused Stop & send must not turn a later ordinary Stop into a send.
  const another = await start('slow-refused-stop');
  await expect.poll(async () => (await read(another)).turns.at(-1).steps.length).toBeGreaterThan(0);
  await select('slow-refused-stop');
  await input.fill('Keep this queued');
  await page.locator('.composer-send:not(.stop)').click();
  await input.fill('New draft β');
  const stops = [];
  await page.route('**/api/v2/conversation.stop', route => {
    stops.push(route.request().postDataJSON());
    return route.fulfill({ status: 409, json: { ok: false, error: { kind: 'conflict', message: 'Stop refused' } } });
  });
  await page.getByRole('button', { name: 'Stop & send', exact: true }).evaluate(button => { button.click(); button.click(); });
  await expect(page.locator('.conversation [role=alert]')).toContainText('Stop refused');
  await page.unroute('**/api/v2/conversation.stop');
  await page.locator('.composer-send.stop').click();
  await expect(page.locator('.composer-send.stop')).toHaveCount(0);
  await expect.poll(async () => (await read(another)).turns.at(-1).state).toBe('stopped');
  await expect(page.locator('.composer-queue-text')).toHaveText('Keep this queued');
  await expect(input).toHaveValue('New draft β');
  assert.equal(stops.length, 1);
  assert.equal(stops[0].conversationId, another);
  assert.equal(requests.length, 5);
  if (process.env.RHO_SCREENSHOT_DIR) await page.screenshot({ path: path.join(process.env.RHO_SCREENSHOT_DIR, 'conversation-stop-refused.png') });

  // Hold the stop while the user changes which item is first.
  const reordered = await start('slow-reorder');
  await expect.poll(async () => (await read(reordered)).turns.at(-1).steps.length).toBeGreaterThan(0);
  await select('slow-reorder');
  for (const text of ['First item', 'Second item']) {
    await input.fill(text);
    await input.press('Enter');
  }
  const queuedText = page.locator('.composer-queue-text');
  await expect(queuedText).toHaveText(['First item', 'Second item']);
  let release;
  const pendingStop = new Promise(resolve => { release = resolve; });
  await page.route('**/api/v2/conversation.stop', route => release(route), { times: 1 });
  await page.getByRole('button', { name: 'Stop & send', exact: true }).click();
  const route = await pendingStop;
  assert.equal(route.request().postDataJSON().conversationId, reordered);
  await page.getByRole('button', { name: 'Move up', exact: true }).click();
  await expect(queuedText).toHaveText(['Second item', 'First item']);
  await route.continue();
  await expect(page.getByRole('button', { name: 'Send now', exact: true })).toBeVisible();
  await expect.poll(async () => (await read(reordered)).turns.at(-1).state).toBe('stopped');
  await expect(queuedText).toHaveText(['Second item', 'First item']);
  assert.equal(requests.length, 5);
  assert.deepEqual(errors, []);
});
