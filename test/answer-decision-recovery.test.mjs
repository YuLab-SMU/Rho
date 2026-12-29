import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { RhoClient } from '../dist/client.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';

const shortTemp = process.platform === 'win32' ? tmpdir() : '/tmp';

// Peer producing a real captured results/out.csv on the first prompt and replying with text on follow-ups.
const peerScript = `import fs from 'node:fs';
import readline from 'node:readline';
const out = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n');
const update = u => out({ method: 'session/update', params: { sessionId: 'wp16', update: u } });
let count = 0;
readline.createInterface({ input: process.stdin }).on('line', line => {
  const req = JSON.parse(line);
  const reply = result => out({ id: req.id, result });
  if (req.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (req.method === 'session/new') reply({ sessionId: 'wp16' });
  if (req.method === 'session/load') reply({});
  if (req.method === 'session/prompt') {
    count++;
    if (count === 1) {
      fs.mkdirSync('results', { recursive: true });
      fs.writeFileSync('results/out.csv', 'month,ozone\\nMay,24.1\\nJune,29.4\\n');
      update({
        sessionUpdate: 'tool_call',
        toolCallId: 'write-out',
        title: 'Write',
        kind: 'edit',
        status: 'completed',
        locations: [{ path: process.cwd() + '/results/out.csv' }],
        rawInput: { file_path: process.cwd() + '/results/out.csv' },
      });
      update({
        sessionUpdate: 'agent_message_chunk',
        content: {
          type: 'text',
          text: [
            'Computed monthly ozone summary in results/out.csv.',
            '',
            'May mean ozone is 24.1 ppb and June mean ozone is 29.4 ppb across the retained observations.',
            'Each monthly estimate was checked against the raw monitoring feed, and output rows were written cleanly to results/out.csv for downstream inspection and plotting in Studio.',
            'Additional per-station diagnostics, missingness breakdowns, and sensitivity notes are retained in the conversation transcript so Overview stays focused on the primary table and decisive limits.',
            '',
            '## Limits',
            '- June includes imputed days.',
          ].join('\\n'),
        },
        messageId: 'm-' + count,
      });
    } else {
      update({
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text: 'Acknowledged revision request #' + count + '.' },
        messageId: 'm-' + count,
      });
    }
    reply({ stopReason: 'end_turn' });
  }
});`;

const noSnapPeerScript = `import readline from 'node:readline';
const out = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n');
const update = u => out({ method: 'session/update', params: { sessionId: 'wp16-nosnap', update: u } });
readline.createInterface({ input: process.stdin }).on('line', line => {
  const req = JSON.parse(line);
  const reply = result => out({ id: req.id, result });
  if (req.method === 'initialize') reply({ protocolVersion: 1, agentCapabilities: { loadSession: true } });
  if (req.method === 'session/new') reply({ sessionId: 'wp16-nosnap' });
  if (req.method === 'session/load') reply({});
  if (req.method === 'session/prompt') {
    update({
      sessionUpdate: 'agent_message_chunk',
      content: { type: 'text', text: 'Explained methodology with no generated file artifacts.' },
      messageId: 'm-nosnap',
    });
    reply({ stopReason: 'end_turn' });
  }
});`;

async function waitAnswered(call, conversationId) {
  for (let i = 0; i < 300; i++) {
    const read = await call('conversation.read', { conversationId });
    const last = read.turns.at(-1);
    if (last && last.state !== 'running' && (last.evidence?.records ?? []).every(r => r.state !== 'pending')) return read;
    await new Promise(r => setTimeout(r, 20));
  }
  throw new Error('Turn did not finish answering.');
}

async function setupEnv(t, script = peerScript) {
  const root = await fs.realpath(await fs.mkdtemp(path.join(shortTemp, 'rho-wp16-e2e-')));
  await fs.writeFile(path.join(root, 'peer.mjs'), script, 'utf8');
  await fs.mkdir(path.join(root, 'project'), { recursive: true });
  await fs.writeFile(path.join(root, 'project', 'data.csv'), 'month,ozone\nMay,24.1\nJune,29.4\n', 'utf8');
  const webRoot = process.env.RHO_TEST_WEB_ROOT || undefined;
  const service = await new RhoService({
    root,
    stateDir: path.join(root, '.service'),
    port: 0,
    coreBinary: '/missing',
    rscript: '/missing',
    ...(webRoot ? { webRoot } : {}),
    claudeAcp: { command: { file: process.execPath, args: [path.join(root, 'peer.mjs')] } },
  }).start();
  const launched = await launchCaptureBrowser();
  const browser = launched.browser;
  t.after(async () => {
    await browser.close().catch(() => {});
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.open', { path: 'project' });
  const local = new BrowserClient({ url: service.url });
  const call = (m, b = {}) => local.call(m, { projectId: project.id, ...b });
  return { service, browser, admin, project, local, call, root };
}

async function openOverview(browser, serviceUrl, projectId, locale = 'en', viewport = { width: 1440, height: 900 }) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(lang => {
    try { localStorage.setItem('rho.language.v1', lang); } catch {}
  }, locale);
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', err => errors.push(String(err)));
  await page.goto(`${serviceUrl}/#project=${encodeURIComponent(projectId)}&page=overview`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('.application[data-rho-phase="live"]', { timeout: 15000 });
  await page.waitForSelector('.answer-board .board-decision-trigger', { timeout: 15000 });
  return { context, page, errors };
}

async function maybeSnap(page, name) {
  const dir = process.env.RHO_SCREENSHOT_DIR;
  if (!dir) return;
  await fs.mkdir(dir, { recursive: true });
  await page.screenshot({ path: path.join(dir, name), fullPage: false });
}

test('Chrome E2E (WP-16 §1): pre-click disk edit (mtime < decidedAt) is detected on Accept, plus decisive limits and no-snapshot honesty in EN & zh-CN', async t => {
  const { service, browser, project, call } = await setupEnv(t, peerScript);
  const started = await call('conversation.start', { changeId: 'pre-click-start', text: 'Summarize monthly ozone.' });
  const conversationId = started.conversation.conversationId;
  await waitAnswered(call, conversationId);

  // Edit results/out.csv on disk BEFORE clicking Accept, with mtime 60s in the past (mtime < decidedAt).
  const outPath = path.join(project.root, 'results', 'out.csv');
  await fs.writeFile(outPath, 'month,ozone\nMay,24.1\nJune,99.9\n', 'utf8');
  const earlier = new Date(Date.now() - 60_000);
  await fs.utimes(outPath, earlier, earlier);

  const { context, page, errors } = await openOverview(browser, service.url, project.id, 'en');
  try {
    // Decisive limits extracted from `## Limits` are shown cleanly.
    const limitsText = await page.locator('[data-section="decisive-limits"]').textContent();
    assert.match(limitsText ?? '', /June includes imputed days/);

    // Click Record decision -> Use this answer (Accept).
    await page.click('.board-decision-trigger');
    await page.getByRole('menuitem', { name: /Use this answer/ }).click();

    // Must immediately show drifted state even though file mtime < decidedAt!
    const driftEl = page.locator('[data-drift-state="drifted"]');
    await driftEl.waitFor({ state: 'visible', timeout: 8000 });
    await maybeSnap(page, '01-preclick-drift-en.png');
    const driftText = await driftEl.textContent();
    assert.match(driftText ?? '', /Accepted the version attached to this answer\. The current file has other changes\./);
    assert.match(driftText ?? '', /out\.csv \(changed before decision\)/);
    assert.deepEqual(errors, [], 'expected zero page errors in EN pre-click drift flow');
  } finally {
    await context.close();
  }

  // Verify zh-CN copy on the same drifted decision.
  const zh = await openOverview(browser, service.url, project.id, 'zh-CN');
  try {
    const driftEl = zh.page.locator('[data-drift-state="drifted"]');
    await driftEl.waitFor({ state: 'visible', timeout: 8000 });
    const text = await driftEl.textContent();
    assert.match(text ?? '', /采纳的是回答所附版本。当前文件另有变化。/);
    assert.match(text ?? '', /决定前已修改/);
    assert.deepEqual(zh.errors, [], 'expected zero page errors in zh-CN');
  } finally {
    await zh.context.close();
  }

  // Verify no-captured-snapshot answer honestly states no snapshot is attached.
  const noSnap = await setupEnv(t, noSnapPeerScript);
  const nsStart = await noSnap.call('conversation.start', { changeId: 'ns-e2e', text: 'Explain method.' });
  await waitAnswered(noSnap.call, nsStart.conversation.conversationId);
  const nsView = await openOverview(noSnap.browser, noSnap.service.url, noSnap.project.id, 'en');
  try {
    await nsView.page.click('.board-decision-trigger');
    await nsView.page.getByRole('menuitem', { name: /Use this answer/ }).click();
    const noSnapEl = nsView.page.locator('[data-drift-state="no-snapshot"]');
    await noSnapEl.waitFor({ state: 'visible', timeout: 8000 });
    assert.match((await noSnapEl.textContent()) ?? '', /No captured file snapshot is attached to this answer\./);
    assert.deepEqual(nsView.errors, []);
  } finally {
    await nsView.context.close();
  }
});

test('Chrome E2E (WP-16 §2): empty follow-up enters returned-unsent, locks decision, and retry sends Step 2 with 0 duplicate decisions', async t => {
  const { service, browser, project, call } = await setupEnv(t, peerScript);
  const started = await call('conversation.start', { changeId: 'ret-unsent-start', text: 'Summarize monthly ozone.' });
  const conversationId = started.conversation.conversationId;
  await waitAnswered(call, conversationId);

  const { context, page, errors } = await openOverview(browser, service.url, project.id, 'en');
  const decideCalls = [];
  const sendCalls = [];
  await page.route('**/api/v2/conversation.decide', async route => {
    decideCalls.push(JSON.parse(route.request().postData() ?? '{}'));
    await route.continue();
  });
  await page.route('**/api/v2/conversation.send', async route => {
    sendCalls.push(JSON.parse(route.request().postData() ?? '{}'));
    await route.continue();
  });

  try {
    await page.click('.board-decision-trigger');
    await page.getByRole('menuitem', { name: /Needs changes/ }).click();
    await page.waitForSelector('[data-return-form="true"]', { timeout: 5000 });

    // Fill return reason (Step 1), clear revision request message (Step 2 fails validation).
    await page.getByLabel('Return reason (recorded on this decision)').fill('June row uses wrong denominator');
    await page.getByLabel('Revision request message (sent to Agent separately)').fill('');
    await page.getByRole('button', { name: 'Record return & send request' }).click();

    // State 1: returned-unsent!
    const unsentCard = page.locator('[data-recovery-state="returned-unsent"]');
    await unsentCard.waitFor({ state: 'visible', timeout: 8000 });
    await maybeSnap(page, '02-returned-unsent-en.png');
    assert.match((await unsentCard.textContent()) ?? '', /Return recorded; revision request not sent/);
    assert.equal(decideCalls.length, 1, 'Step 1 conversation.decide must have run exactly once');
    assert.equal(sendCalls.length, 0, 'Empty follow-up must not have dispatched conversation.send');

    // Verify Needs changes menu item is LOCKED while returned-unsent is active.
    await page.click('.board-decision-trigger');
    const needsChangesItem = page.getByRole('menuitem', { name: /Needs changes/ });
    assert.equal(await needsChangesItem.isDisabled(), true, 'duplicate return decision must be disabled/locked');
    await page.keyboard.press('Escape');

    // Edit follow-up message and click Send revision request -> sends ONLY Step 2!
    await unsentCard.getByLabel('Revision request message (sent to Agent separately)').fill('Please recompute June using the paired denominator.');
    await unsentCard.getByRole('button', { name: 'Send revision request' }).click();

    // State 4: follow-up-sent!
    const sentCard = page.locator('[data-recovery-state="follow-up-sent"]');
    await sentCard.waitFor({ state: 'visible', timeout: 8000 });
    assert.match((await sentCard.textContent()) ?? '', /Revision request sent — waiting for follow-up work/);
    assert.equal(decideCalls.length, 1, 'retrying Step 2 must trigger ZERO duplicate conversation.decide calls');
    assert.equal(sendCalls.length, 1, 'Step 2 conversation.send must run once');
    assert.notEqual(sendCalls[0].changeId, decideCalls[0].changeId, 'followUpRequestId must be decoupled from decisionChangeId');

    await waitAnswered(call, conversationId);
    const finalRead = await call('conversation.read', { conversationId });
    assert.equal(finalRead.turns[0].decisions.length, 1, 'server must hold exactly 1 decision (0 duplicates)');
    assert.equal(finalRead.turns.length, 2, 'server must hold original turn + 1 follow-up turn');
    assert.equal(finalRead.turns[1].changeId, sendCalls[0].changeId);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Chrome E2E (WP-16 §3 & §4): network drop + reload enters delivery-unconfirmed without auto-resend, retries with same followUpRequestId, and reconciles server-received drop', async t => {
  const { service, browser, project, call } = await setupEnv(t, peerScript);
  const started = await call('conversation.start', { changeId: 'drop-start', text: 'Summarize monthly ozone.' });
  const conversationId = started.conversation.conversationId;
  await waitAnswered(call, conversationId);

  const { context, page, errors } = await openOverview(browser, service.url, project.id, 'en');
  let dropMode = 'abort-before-server';
  const sendAttempts = [];
  const decideAttempts = [];
  await page.route('**/api/v2/conversation.decide', async route => {
    decideAttempts.push(JSON.parse(route.request().postData() ?? '{}'));
    await route.continue();
  });
  await page.route('**/api/v2/conversation.send', async route => {
    const body = JSON.parse(route.request().postData() ?? '{}');
    sendAttempts.push(body);
    if (dropMode === 'abort-before-server') {
      await route.abort('failed');
      return;
    }
    if (dropMode === 'server-receives-then-drop-reply') {
      await fetch(route.request().url(), {
        method: 'POST',
        headers: { 'content-type': 'application/json', origin: service.url },
        body: route.request().postData() ?? '{}',
      });
      await route.abort('failed');
      return;
    }
    await route.continue();
  });

  try {
    // Trigger Step 1 (succeeds) + Step 2 (network drops before server).
    await page.click('.board-decision-trigger');
    await page.getByRole('menuitem', { name: /Needs changes/ }).click();
    await page.getByLabel('Return reason (recorded on this decision)').fill('Recalculate p-values');
    await page.getByRole('button', { name: 'Record return & send request' }).click();

    const unconfirmed = page.locator('[data-recovery-state="delivery-unconfirmed"]');
    await unconfirmed.waitFor({ state: 'visible', timeout: 8000 });
    await maybeSnap(page, '03-delivery-unconfirmed-en.png');
    assert.match((await unconfirmed.textContent()) ?? '', /Delivery unconfirmed — check the conversation before retrying/);
    assert.equal(decideAttempts.length, 1);
    assert.equal(sendAttempts.length, 1);
    const originalFollowUpId = sendAttempts[0].changeId;

    // Reload page! Must re-read conversation and MUST NOT auto-resend!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.application[data-rho-phase="live"]', { timeout: 15000 });
    await unconfirmed.waitFor({ state: 'visible', timeout: 15000 });
    await page.waitForTimeout(350);
    assert.equal(sendAttempts.length, 1, 'reload MUST NEVER auto-resend delivery-unconfirmed follow-up');
    assert.equal(decideAttempts.length, 1, 'reload MUST NEVER re-send decision');

    // Now simulate server-receives-then-drop-reply on user-initiated Retry, then reload:
    // on reload, read-only conversation.read finds originalFollowUpId and transitions to follow-up-sent!
    dropMode = 'server-receives-then-drop-reply';
    await unconfirmed.getByRole('button', { name: 'Retry sending revision request' }).click();
    await page.waitForTimeout(300);
    assert.equal(sendAttempts.length, 2);
    assert.equal(sendAttempts[1].changeId, originalFollowUpId, 'retry MUST reuse the exact original followUpRequestId');
    assert.equal(decideAttempts.length, 1, 'retry MUST NOT call conversation.decide again');

    // Wait for server turn to settle, then reload: AnswerBoard must reconcile via conversation.read to follow-up-sent with 0 extra sends!
    await waitAnswered(call, conversationId);
    dropMode = 'normal';
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.application[data-rho-phase="live"]', { timeout: 15000 });
    const sentCard = page.locator('[data-recovery-state="follow-up-sent"]');
    await sentCard.waitFor({ state: 'visible', timeout: 15000 });
    assert.match((await sentCard.textContent()) ?? '', /Revision request sent — waiting for follow-up work/);
    assert.equal(sendAttempts.length, 2, 'reconciliation after server-confirmed delivery must issue 0 extra sends');
    assert.equal(decideAttempts.length, 1, '0 duplicate decisions across entire drop+reload+retry lifecycle');

    const finalRead = await call('conversation.read', { conversationId });
    assert.equal(finalRead.turns[0].decisions.length, 1);
    assert.equal(finalRead.turns.length, 2);
    assert.equal(finalRead.turns[1].changeId, originalFollowUpId);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }
});

test('Chrome E2E (WP-16 §5): multi-window supersession pauses stale follow-up draft and surfaces latest decision chain', async t => {
  const { service, browser, project, call } = await setupEnv(t, peerScript);
  const started = await call('conversation.start', { changeId: 'sup-start', text: 'Summarize monthly ozone.' });
  const conversationId = started.conversation.conversationId;
  const read = await waitAnswered(call, conversationId);
  const turnId = read.turns[0].id;

  const { context, page, errors } = await openOverview(browser, service.url, project.id, 'en');
  let sendCount = 0;
  await page.route('**/api/v2/conversation.send', async route => {
    sendCount++;
    await route.continue();
  });

  try {
    // Window 1 records return decision A with empty follow-up -> enters returned-unsent.
    await page.click('.board-decision-trigger');
    await page.getByRole('menuitem', { name: /Needs changes/ }).click();
    await page.getByLabel('Return reason (recorded on this decision)').fill('Window 1 concern');
    await page.getByLabel('Revision request message (sent to Agent separately)').fill('');
    await page.getByRole('button', { name: 'Record return & send request' }).click();
    await page.locator('[data-recovery-state="returned-unsent"]').waitFor({ state: 'visible', timeout: 8000 });

    // Window 2 concurrently issues newer decision B (Accepted) replacing decision A!
    await call('conversation.decide', {
      conversationId,
      turnId,
      changeId: 'window-2-accept',
      decision: 'accepted',
      basis: 'verified',
      note: 'Verified independently in Window 2.',
    });

    // Reload Window 1 (or let live observation sync): must surface Decision B chain and pause A's stale draft!
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('.application[data-rho-phase="live"]', { timeout: 15000 });

    const supersededCard = page.locator('[data-recovery-state="superseded-by-newer-decision"]');
    await supersededCard.waitFor({ state: 'visible', timeout: 15000 });
    await maybeSnap(page, '04-superseded-en.png');
    assert.match((await supersededCard.textContent()) ?? '', /Superseded by a newer decision/);
    assert.equal(await supersededCard.getByRole('button', { name: /Send revision request/ }).count(), 0, 'paused stale draft must NOT expose a send button');

    const chain = await page.locator('[data-decision-chain="2"]').textContent();
    assert.match(chain ?? '', /Decision chain \(2\):.*Needs changes → Accepted/);
    assert.match((await page.locator('.board-decision-trigger').textContent()) ?? '', /Accepted/);
    assert.equal(sendCount, 0, 'stale draft must never send a follow-up message');

    // Dismissing stale draft clears it cleanly while leaving Decision B visible.
    await supersededCard.getByRole('button', { name: 'Dismiss stale draft' }).click();
    await supersededCard.waitFor({ state: 'hidden', timeout: 5000 });
    assert.match((await page.locator('.board-decision-trigger').textContent()) ?? '', /Accepted/);
    assert.deepEqual(errors, []);
  } finally {
    await context.close();
  }

  // Verify zh-CN labels and 390px narrow mobile layout for returned-unsent with zero page errors.
  const narrow = await openOverview(browser, service.url, project.id, 'zh-CN', { width: 390, height: 844 });
  try {
    await narrow.page.click('.board-decision-trigger');
    await narrow.page.getByRole('menuitem', { name: /需要修改/ }).click();
    await narrow.page.getByLabel('退回理由（记录于本次决定）').fill('请补充六月配对检验');
    await narrow.page.getByLabel('修改请求消息（单独发送给 Agent）').fill('');
    await narrow.page.getByRole('button', { name: '记录退回并发送请求' }).click();
    const zhUnsent = narrow.page.locator('[data-recovery-state="returned-unsent"]');
    await zhUnsent.waitFor({ state: 'visible', timeout: 8000 });
    await maybeSnap(narrow.page, '05-returned-unsent-zh-390.png');
    assert.match((await zhUnsent.textContent()) ?? '', /已记录退回，消息未发出/);
    assert.deepEqual(narrow.errors, []);
  } finally {
    await narrow.context.close();
  }
});
