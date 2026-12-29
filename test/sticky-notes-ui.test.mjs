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

  const service = await new RhoService({
    root,
    stateDir,
    port: 0,
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
    stickyIntent: async (_project, req) => ({
      items: req.notes.map(n => ({
        annotationId: n.annotationId,
        intent: n.annotationId === 'note-r-1' ? '核实 P_ADJ 过滤阈值' : '保留 P_ADJ 原始数值列',
      })),
      backend: 'claude-acp',
      backendName: 'Claude Code',
      model: 'claude-test',
      durationMs: 12,
    }),
  }).start();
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
  await page.addInitScript(pid => {
    localStorage.setItem('rho.theme.v1', JSON.stringify({ mode: 'dark', preset: 'obsidian' }));
    // Pre-seed a deleted conversation target to verify zero silent fallback.
    localStorage.setItem('rho.sticky.handoffTarget.v1:' + pid, JSON.stringify({
      id: 'conv:deleted-session-99',
      channel: 'rho-conversation',
      label: 'Deleted Session',
    }));
  }, project.id);

  await page.goto(service.url + '/#project=' + project.id);
  await page.getByText('run.R', { exact: true }).first().click();
  await page.locator('.cm-content').first().waitFor();

  // 1. Dark-mode sticky card: no legacy 4-word stance dropdown, translucent dark reply/edit textareas, single-line footer actions (no vertical wrap), and split target button showing stale warning
  await page.locator('.rho-cm-sticky-pin.human').first().click();
  const card = page.locator('article.rho-postit.human').first();
  await card.waitFor();
  assert.equal(await card.locator('.rho-postit-stance').count(), 0);
  assert.match(await card.locator('.rho-target-split').innerText(), /目标离线/);
  const linkHeights = await card.locator('.rho-postit-foot .rho-postit-link').evaluateAll(els =>
    els.map(el => Math.round(el.getBoundingClientRect().height)),
  );
  assert.ok(linkHeights.length > 0 && linkHeights.every(h => h <= 28), `Footer action links must stay single-line without vertical wrap, got heights ${JSON.stringify(linkHeights)}`);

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

  // 1b. Composer: minimal read-only toggle + "仅贴便签" + 4-channel Target Split Button (stale warning refuses silent fallback & clicking picker does not close composer)
  await page.locator('button.rho-view-notes-btn:not(.has-open)').first().click();
  const composer = page.locator('.rho-postit.composer');
  await composer.waitFor();
  assert.equal(await composer.locator('.rho-postit-stance-chip').count(), 0);
  await composer.locator('.rho-postit-ro-toggle').waitFor();
  await composer.getByRole('button', { name: '仅贴便签' }).waitFor();
  await composer.locator('.rho-target-split-caret').click();
  const targetMenu = page.locator('.rho-target-menu');
  await targetMenu.waitFor();
  assert.match(await targetMenu.locator('.rho-target-menu-warn').innerText(), /Deleted Session/);
  await targetMenu.getByRole('menuitemradio', { name: /仅复制指令/ }).click();
  // Composer stayed open and split button updated to chosen target!
  await composer.waitFor();
  assert.match(await composer.locator('.rho-target-split').innerText(), /贴上并复制/);
  await page.keyboard.press('Escape');

  // 2. Sticky board (便签墙): AI organize intents + dynamic intent chips + read-only filter + target thumbnails + grouping + jump-to-note
  assert.match(await page.locator('.topbar').innerText(), /便签/);
  await page.locator('.nav-review-card').click();
  const drawer = page.locator('.review-drawer');
  await drawer.waitFor();
  const listText = await drawer.innerText();
  assert.match(listText, /便签墙/);
  assert.match(listText, /2 项待解决/);
  assert.match(listText, /L2/);
  assert.match(listText, /列 P_ADJ/);
  assert.match(listText, /只读/);
  assert.ok(!listText.includes('operator'), 'Local notes should display localized You instead of raw operator');
  assert.ok(!listText.includes('Column P_ADJ'), 'Table column subloc should be localized in zh-CN');
  assert.equal(await drawer.locator('.review-stance-filter').count(), 0, 'Hardcoded 4-word stance filter row should be gone');

  // Trigger AI Organize Intents -> hits /api/browser/notes/intent and populates Agentic intents on cards
  await drawer.locator('.review-ai-intent-btn').click();
  await drawer.locator('.review-card-intent', { hasText: '核实 P_ADJ 过滤阈值' }).waitFor();
  await drawer.locator('.review-card-intent', { hasText: '保留 P_ADJ 原始数值列' }).waitFor();
  // Dynamic intent pills appear in filter bar
  await drawer.locator('.review-intent-pill', { hasText: '核实 P_ADJ 过滤阈值' }).waitFor();

  // Target thumbnails render for code and table notes
  await drawer.locator('.note-thumb.is-code').first().waitFor();
  await drawer.locator('.note-thumb.is-table').first().waitFor();

  // Toggle group-by-file mode
  await drawer.locator('.review-group-btn').click();
  await drawer.locator('.review-file-group').first().waitFor();
  assert.equal(await drawer.locator('.review-file-group').count(), 2);

  // Jump from table note card -> opens table and unfolds note with Read-only badge & AI intent clear of the Sticky Board
  await drawer.locator('.review-card').filter({ hasText: 'Keep P_ADJ column raw' }).locator('.review-card-act').last().click();
  await page.locator('.ag-root').first().waitFor();
  const jumpedCard = page.locator('article.rho-postit.human').first();
  await jumpedCard.waitFor();
  await jumpedCard.locator('.rho-postit-readonly-pill').waitFor();
  await jumpedCard.locator('.rho-postit-intent-chip', { hasText: '保留 P_ADJ 原始数值列' }).waitFor();
  const overlap = await page.evaluate(() => {
    const postit = document.querySelector('article.rho-postit')?.getBoundingClientRect();
    const panel = document.querySelector('.review-drawer')?.getBoundingClientRect();
    if (!postit || !panel) return null;
    return { postitRight: postit.right, panelLeft: panel.left };
  });
  assert.ok(overlap && overlap.postitRight <= overlap.panelLeft + 4, `Jumped sticky note overlapped review drawer: ${JSON.stringify(overlap)}`);

  assert.deepEqual(errors, []);
});

const holdingAcpPeer = `import fs from 'node:fs';
import { createInterface } from 'node:readline';
const releaseFile = process.env.RHO_TEST_RELEASE;
const projDir = process.env.RHO_TEST_PROJECT || '';
const out = v => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...v }) + '\\n');
const settings = [
  { id: 'model', name: 'Model', category: 'model', type: 'select', currentValue: 'test-model', options: [{ value: 'test-model', name: 'Test Model' }] },
];
let n = 0;
let permReqId = 100;
createInterface({ input: process.stdin }).on('line', line => {
  const r = JSON.parse(line), p = r.params, reply = result => out({ id: r.id, result });
  if (!r.method) return;
  if (r.method === 'initialize') return reply({ protocolVersion: 1, agentInfo: { name: 'Claude Code', version: '1.0.0' }, agentCapabilities: { loadSession: true, sessionCapabilities: { close: {}, delete: {} } } });
  if (r.method === 'session/new') return reply({ sessionId: 's-' + (++n), configOptions: settings });
  if (r.method === 'session/load') return reply({ configOptions: settings });
  if (r.method === 'session/set_config_option') return reply({ configOptions: settings });
  if (r.method === 'session/delete' || r.method === 'session/close') return reply({});
  if (r.method === 'session/prompt') {
    out({ method: 'session/update', params: { sessionId: p.sessionId, update: { sessionUpdate: 'tool_call', toolCallId: 'tc1', title: 'Used mcp__rho__rho_graph_read', kind: 'read', status: 'in_progress' } } });
    if (process.env.RHO_TEST_ASK_PERM === '1') {
      out({
        id: ++permReqId,
        method: 'session/request_permission',
        params: {
          sessionId: p.sessionId,
          toolCall: { toolCallId: 'tc-perm', title: 'rtk ls -la ' + projDir + ' ' + projDir + '/results' },
          options: [
            { optionId: 'allow', name: 'Yes', kind: 'allow_once' },
            { optionId: 'always', name: "Yes, and don't ask again for rtk ls * commands", kind: 'allow_always' },
            { optionId: 'deny', name: 'No', kind: 'reject_once' },
          ],
        },
      });
    }
    const timer = setInterval(() => {
      if (releaseFile && fs.existsSync(releaseFile)) {
        clearInterval(timer);
        out({ method: 'session/update', params: { sessionId: p.sessionId, update: { sessionUpdate: 'tool_call_update', toolCallId: 'tc1', status: 'completed' } } });
        out({ method: 'session/update', params: { sessionId: p.sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Done reviewing note.' }, messageId: 'm1' } } });
        reply({ stopReason: 'end_turn' });
      }
    }, 40);
  }
});`;

test('sticky note cards, pins, header pill and Sticky Board animate in sync with a live Agent turn and stop when replied', { timeout: 60000 }, async t => {
  let launched;
  try { launched = await launchCaptureBrowser('auto'); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  t.after(() => browser.close());

  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-sticky-live-')));
  const projDir = path.join(root, 'study');
  const stateDir = path.join(root, '.state');
  await fs.mkdir(path.join(projDir, 'scripts'), { recursive: true });
  await fs.mkdir(stateDir, { recursive: true });
  await fs.writeFile(path.join(projDir, 'scripts', 'run.R'), 'df <- read.csv("data/de.csv")\nfiltered <- subset(df, P_ADJ < 0.05)\n');

  const peerFile = path.join(root, 'holding-peer.mjs');
  const releaseFile = path.join(root, 'release.flag');
  await fs.writeFile(peerFile, holdingAcpPeer, 'utf8');

  const service = await new RhoService({
    root,
    stateDir,
    port: 0,
    example: false,
    coreBinary: '/missing',
    rscript: '/missing',
    claudeAcp: { command: { file: process.execPath, args: [peerFile] }, env: { RHO_TEST_RELEASE: releaseFile, RHO_TEST_PROJECT: projDir, RHO_TEST_ASK_PERM: '1' } },
  }).start();
  t.after(async () => {
    try { await fs.writeFile(releaseFile, '1').catch(() => {}); await service.close(); }
    finally { await fs.rm(root, { recursive: true, force: true }); }
  });

  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.open', { path: 'study' });
  const doc = await admin.call('document.open', { projectId: project.id, path: 'scripts/run.R' });
  const created = await admin.call('annotation.create', {
    projectId: project.id,
    annotationId: 'note-live-1',
    expectedVersion: 0,
    changeId: 'c-live-1',
    kind: 'question',
    pinned: true,
    text: 'Check live animation sync',
    anchor: { kind: 'document', documentId: doc.id, version: doc.version, from: 30, to: 66, path: 'scripts/run.R', lines: [2, 2] },
  });

  const page = await browser.newPage({ locale: 'zh-CN', viewport: { width: 1380, height: 840 } });
  page.setDefaultTimeout(12000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(pid => {
    localStorage.setItem('rho.theme.v1', JSON.stringify({ mode: 'dark', preset: 'obsidian' }));
    localStorage.setItem('rho.sticky.handoffTarget.v1:' + pid, JSON.stringify({
      id: 'new:claude-acp',
      channel: 'new-conversation',
      label: '新开 Claude Code',
    }));
  }, project.id);

  await page.goto(service.url + '/#project=' + project.id);
  await page.getByText('run.R', { exact: true }).first().click();
  await page.locator('.cm-content').first().waitFor();

  // Open note card, pin it on screen so approving in the Agent panel keeps it visible, and dispatch.
  await page.locator('.rho-cm-sticky-pin.human').first().click();
  const card = page.locator('article.rho-postit.human').first();
  await card.waitFor();
  await card.locator('.rho-postit-tool[aria-label="固定显示在屏幕上"]').click();
  await card.locator('.rho-target-split-main').click();

  // While the Agent turn is actively running or waiting for permission, the floating card hides the
  // redundant handoff button, renders crisp non-repeating status copy, formats the Agent chat bubble
  // cleanly, and compacts verbose absolute paths in the redesigned permission approval card.
  await page.locator('article.rho-postit.is-agent-waiting').first().waitFor();
  assert.equal(await card.locator('.rho-target-split').count(), 0, 'Redundant handoff button must hide once Agent task starts');
  const waitStrip = page.locator('article.rho-postit.is-agent-waiting .rho-postit-status.is-live.tone-waiting').first();
  await waitStrip.waitFor();
  const waitText = await waitStrip.innerText();
  assert.match(waitText, /等待确认/);
  assert.ok(!/等待确认.*等待你确认/.test(waitText), `Waiting status must not duplicate copy, got: ${waitText}`);

  // Agent panel renders structured sticky-note prompt card + redesigned permission card with shortened project paths.
  await page.locator('.turn-note-prompt .turn-note-prompt-body', { hasText: 'Check live animation sync' }).waitFor();
  const permCard = page.locator('.turn-permission').first();
  await permCard.waitFor();
  const permCmd = await permCard.locator('.permission-cmd code').innerText();
  assert.match(permCmd, /\.\/results/);
  assert.ok(!permCmd.includes(projDir), `Permission command should strip verbose project root, got: ${permCmd}`);
  await permCard.locator('.perm-btn.is-primary', { hasText: 'Yes' }).click();

  // After approving permission, the card transitions to live working state (handoff button still hidden).
  await page.locator('article.rho-postit.is-agent-working').first().waitFor();
  assert.equal(await card.locator('.rho-target-split').count(), 0);
  const liveStrip = page.locator('article.rho-postit.is-agent-working .rho-postit-status.is-live.tone-working').first();
  await liveStrip.waitFor();
  await liveStrip.locator('.rho-live-beacon').waitFor();
  await liveStrip.locator('.rho-live-bars').waitFor();
  assert.match(await liveStrip.innerText(), /处理中/);

  await page.locator('.cm-line button.rho-cm-sticky-pin.is-working .rho-sticky-pin-live.working').first().waitFor();
  await page.locator('.rho-view-notes-btn.has-working .rho-view-notes-live-dot').first().waitFor();

  // Open Sticky Board and verify the board card also pulses in sync.
  await page.locator('.nav-review-card').click();
  const drawer = page.locator('.review-drawer');
  await drawer.waitFor();
  await drawer.locator('.review-card.is-working .review-card-live-badge .rho-live-beacon').first().waitFor();

  // Now simulate Agent replying to the note and completing the turn -> all live animations stop cleanly!
  const grant = await admin.call('session.grant', { projectId: project.id, externalSessionId: 'agent-live-reply' });
  const agentConn = JSON.parse(await fs.readFile(grant.connectionFile, 'utf8'));
  const agentClient = new RhoClient({ url: agentConn.url, token: agentConn.token });
  const latestNote = await agentClient.call('annotation.read', { projectId: project.id, annotationId: 'note-live-1' });
  await agentClient.call('annotation.reply', {
    projectId: project.id,
    annotationId: 'note-live-1',
    expectedVersion: latestNote.version,
    ...(latestNote.handoff?.epoch ? { handoffEpoch: latestNote.handoff.epoch } : {}),
    changeId: 'reply-live-1',
    replyTo: created.messages[0].id,
    text: 'Threshold looks good.',
  });
  await fs.writeFile(releaseFile, '1', 'utf8');

  await page.waitForFunction(() => document.querySelectorAll('.is-agent-working, .review-card.is-working, .rho-cm-sticky-pin.is-working').length === 0);
  assert.match(await drawer.locator('.review-card').first().innerText(), /1 条回复/);
  assert.deepEqual(errors, []);
});
