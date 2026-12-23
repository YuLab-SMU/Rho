import { test } from 'node:test';
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { expect } from '@playwright/test';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { RhoService } from '../dist/server.js';
import { CheckedClient as RhoClient } from './checked-client.mjs';
import { BrowserClient } from '../dist/browser.js';
import { standIn } from './support/stand-in.mjs';

// A stand-in for the Claude Code CLI: it records each start, confirms the session it was
// given, and answers in the stream-json shape the real CLI writes. "slow" keeps working until
// it is stopped; "provider" fails the way an unavailable model provider does.
const fakeClaude = log => `#!/usr/bin/env node
import fs from 'node:fs';
const args = process.argv.slice(2), at = name => args[args.indexOf(name) + 1];
const session = args.includes('--resume') ? at('--resume') : at('--session-id');
let text = ''; process.stdin.on('data', d => text += d);
process.stdin.on('end', () => {
  fs.appendFileSync(${JSON.stringify(log)}, JSON.stringify({ resume: args.includes('--resume'), session, text, args, tools: at('--allowedTools'), mcp: JSON.parse(at('--mcp-config')) }) + '\\n');
  const out = record => process.stdout.write(JSON.stringify({ session_id: session, ...record }) + '\\n');
  out({ type: 'system', subtype: 'init', model: 'fake-model' });
  if (text === 'slow') { out({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'tool-1', name: 'mcp__rho__rho_call', input: { operation: 'document.read' } }] } }); setInterval(() => {}, 1000); return; }
  if (text === 'provider') { out({ type: 'assistant', is_api_error_message: true, message: { model: '<synthetic>', content: [{ type: 'text', text: 'API Error: 502 upstream' }] } }); out({ type: 'result', subtype: 'success', is_error: true, result: 'API Error: 502 upstream', num_turns: 1, duration_ms: 5 }); return; }
  out({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'hidden' }, { type: 'tool_use', id: 'tool-2', name: 'mcp__rho__rho_call', input: { operation: 'capability.list' } }] } });
  out({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-2', is_error: false, content: 'ok' }] } });
  out({ type: 'assistant', message: { content: [{ type: 'text', text: 'echo: ' + text }] } });
  out({ type: 'result', subtype: 'success', is_error: false, result: 'echo: ' + text, num_turns: 2, duration_ms: 12, total_cost_usd: 0.001 });
});
`;
async function fixture(root) {
  const state = path.join(root, '.service'), log = path.join(root, 'claude.jsonl');
  await fs.mkdir(path.join(root, 'work'), { recursive: true });
  const claude = await standIn(path.join(root, 'claude-stub.mjs'), fakeClaude(log), { exe: true });
  const service = await new RhoService({ root, stateDir: state, rscript: 'Rscript', claude, agentBackend: 'claude-cli' }).start();
  const operator = new RhoClient({ url: service.url, token: service.adminToken });
  const p = await operator.call('project.open', { path: 'work' });
  const person = new BrowserClient({ url: service.url });
  const starts = async () => (await fs.readFile(log, 'utf8').catch(() => '')).trim().split('\n').filter(Boolean).map(line => JSON.parse(line));
  const settled = async (conversationId, count) => {
    for (let i = 0; i < 200; i++) {
      const read = await person.call('conversation.read', { projectId: p.id, conversationId });
      if (read.turns.length === count && read.turns.at(-1).state !== 'running') return read;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('message did not end');
  };
  const running = async (conversationId, steps) => {
    for (let i = 0; i < 200; i++) {
      const read = await person.call('conversation.read', { projectId: p.id, conversationId });
      if (read.turns.at(-1).state === 'running' && read.turns.at(-1).steps.length >= steps) return read;
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    throw new Error('message did not start working');
  };
  return { service, operator, p, person, starts, settled, running };
}

test('Ask Agent and Nudge Agent on a chart note distinguish saving, copying and sending', async t => {
  let launched;
  try { launched = await launchCaptureBrowser(); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  const { browser } = launched;
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-note-send-')));
  const f = await fixture(root);
  try {
    const { p, person, operator } = f;
    const projectId = p.id;
    const page = await browser.newPage({ viewport: { width: 1300, height: 820 }, reducedMotion: 'reduce' });
    const button = name => page.getByRole('button', { name, exact: true });
    const card = page.locator('article.rho-postit');
    const receipt = card.getByRole('status');
    const alert = card.getByRole('alert');
    const notes = async () => (await operator.call('observation.snapshot', { projectId })).annotations;
    const draft = async (x, text) => {
      await button('Stick note').click();
      const area = page.locator('.rho-media-overlay.annotating');
      await area.click({ position: { x, y: 120 } });
      await page.getByRole('dialog').getByRole('textbox').fill(text);
      await button('Audit').click();
    };
    await page.screenshot({ path: path.join(p.root, 'chart.png'), clip: { x: 0, y: 0, width: 720, height: 420 } });
    const { id, version } = await operator.call('agent.activity.capture', { projectId, path: 'chart.png' });
    const { catalog } = await operator.call('observation.snapshot', { projectId });
    const chart = { kind: 'view', id: 'chart', component: 'rho.media', version: catalog.components.find(c => c.id === 'rho.media').version,
      props: { title: 'chart.png' }, bindings: { data: { id, version } } };
    await operator.call('composition.apply', { projectId, compositionId: 'workspace', expectedVersion: 0, changeId: 'chart-view',
      operations: [{ op: 'replace', rootId: 'holder', nodes: [{ kind: 'group', id: 'holder', children: ['chart'] }, chart] }] });
    await page.goto(f.service.url + '/#project=' + projectId + '&page=studio&workspace=workspace&panel=none');

    // No conversation. Keep the user's actual clipboard out of the test.
    await page.evaluate(() => Object.defineProperty(navigator, 'clipboard', {
      value: { writeText: async () => { throw new Error('denied'); } },
    }));
    await draft(100, '核查第一个标签');
    await button('Stick').click();
    await card.getByRole('button', { name: 'Ask Agent' }).click();
    await expect(alert).toContainText('Could not copy');
    await expect(receipt).toHaveText('Requested');
    await page.evaluate(() => { navigator.clipboard.writeText = async text => { window.copied = text; }; });
    await button('Nudge Agent').click();
    await expect(receipt).toHaveText('Prompt copied');
    assert.match(await page.evaluate(() => window.copied), /核查第一个标签/);
    assert.equal((await f.starts()).length, 0);

    const first = await person.call('conversation.start', { projectId, changeId: 'start', text: 'slow' });
    const conversationId = first.conversation.conversationId;
    await f.running(conversationId, 1);
    await page.reload();
    await button('#1').click();
    await expect(receipt).toHaveText('Requested');
    await button('Fold sticky note').click();
    await draft(240, '核查第二个标签');
    await button('Ask Agent').click();
    await expect(alert).toContainText('still answering');
    await expect(receipt).toHaveText('Requested');
    assert.equal((await f.starts()).length, 1);
    await person.call('conversation.stop', { projectId, conversationId, turnId: first.turn.id });
    await f.settled(conversationId, 1);

    await button('Nudge Agent').click();
    await expect(receipt).toHaveText('Sent to Agent');
    await expect(alert).toHaveCount(0);
    const saved = await notes();
    assert.equal(saved.length, 2, 'retry reuses the saved note');
    const target = saved.find(n => n.handoff?.targetConversationId === conversationId);
    const sent = (await f.settled(conversationId, 2)).turns[1];
    assert.ok(sent.text.includes(target.annotationId));
    assert.match(sent.text, /chart\.png.*核查第二个标签/);
    assert.equal((await f.starts()).length, 2);

    // The second explicit nudge reaches the service, but its acknowledgement is lost.
    await page.route('**/api/v2/conversation.send', async route => {
      await route.fetch();
      await route.abort();
    }, { times: 1 });
    await button('Nudge Agent').click();
    await expect(alert).toContainText('Check the conversation');
    await expect(receipt).toHaveText('Requested');
    assert.equal((await f.settled(conversationId, 3)).turns[2].text, sent.text);
    assert.equal((await f.starts()).length, 3, 'no automatic resend after a missing acknowledgement');

    await page.reload();
    await draft(380, '核查第三个标签');
    await button('Ask Agent').click();
    await expect(receipt).toHaveText('Sent to Agent');
    assert.match((await f.settled(conversationId, 4)).turns[3].text, /核查第三个标签/);
  } finally {
    await browser.close();
    await f.service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('messages freeze the sending tab location and carry it to an existing Agent session', async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-ui-context-'));
  const f = await fixture(root);
  try {
    const { p, person, operator } = f;
    const layout = (id, version, changeId) => operator.call('composition.apply', { projectId: p.id, compositionId: id, expectedVersion: version, changeId, operations: [{ op: 'replace', rootId: 'root', nodes: [{ id: 'root', kind: 'group', children: [] }] }] });
    await fs.writeFile(path.join(p.root, 'README.md'), 'The project contains files even though its Studio is empty.');
    await layout('workspace-3', 0, 'layout-3');
    const uiContext = { page: 'studio', compositionId: 'workspace-3', compositionVersion: 1, replayAt: null };
    const request = { projectId: p.id, changeId: 'delete-empty', text: '删除这个空的workspace', uiContext };
    const first = await person.call('conversation.start', request), id = first.conversation.conversationId;
    const read = await f.settled(id, 1), context = read.turns[0].uiContext;
    assert.equal(read.turns[0].text, request.text, 'the person\'s words remain unchanged');
    assert.equal(context.workspace.title, 'Workspace 3');
    assert.equal(context.workspace.empty, true);
    assert.equal(context.workspace.viewCount, 0);
    assert.equal(context.workspace.state, 'current');
    assert.deepEqual(context.project, { id: p.id, name: p.name ?? path.basename(p.root) });
    assert.match((await f.starts())[0].text, /distinct from the project folder/);
    assert.match((await f.starts())[0].text, /composition.delete/);
    await layout('workspace-3', 1, 'changed-after-send');
    const repeated = await person.call('conversation.start', request);
    assert.deepEqual(repeated.turn.uiContext, context, 'a retry never recaptures newer UI state');
    await assert.rejects(person.call('conversation.start', { ...request, uiContext: { ...uiContext, compositionId: 'workspace-2' } }), e => e.error.kind === 'conflict');
    await layout('workspace-2', 0, 'layout-2');
    await person.call('conversation.send', { projectId: p.id, conversationId: id, changeId: 'at-workspace-2', text: '现在这个呢', uiContext: { ...uiContext, compositionId: 'workspace-2' } });
    const next = await f.settled(id, 2), starts = await f.starts();
    assert.equal(next.turns[1].uiContext.workspace.title, 'Workspace 2');
    assert.equal(starts[1].resume, true);
    assert.match(starts[1].text, /"compositionId":"workspace-2"/);
    await person.call('conversation.send', { projectId: p.id, conversationId: id, changeId: 'old-screen', text: '看看布局', uiContext });
    assert.equal((await f.settled(id, 3)).turns[2].uiContext.workspace.state, 'changed');
    assert.equal((await fs.readFile(path.join(p.root, 'README.md'), 'utf8')).startsWith('The project'), true);
    assert.equal((await f.starts()).length, 3);
    assert.equal((await person.call('observation.snapshot', { projectId: p.id })).operations.length, 0);
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});

const stand = {};
test('a stopped message has no pending tool outcome while its last file is still being captured', async t => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-stopped-tool-'));
  const f = await fixture(root), release = Promise.withResolvers();
  try {
    const { person, p, service } = f, projectId = p.id;
    const { ports } = service.conversations, capture = ports.capture;
    t.mock.method(ports, 'capture', async (...args) => {
      await release.promise;
      return capture(...args);
    });
    const first = await person.call('conversation.start', { projectId, changeId: 'first', text: 'slow' });
    const conversationId = first.conversation.conversationId;
    const running = await f.running(conversationId, 1);
    assert.equal(running.turns[0].steps[0].outcome, 'requested');
    await fs.writeFile(path.join(p.root, 'result.txt'), 'partial result');
    await person.call('conversation.stop', { projectId, conversationId, turnId: first.turn.id });
    const [turn] = (await f.settled(conversationId, 1)).turns;
    assert.equal(turn.state, 'stopped');
    assert.equal(turn.steps[0].outcome, 'unknown');
  } finally {
    release.resolve();
    await f.service.close();
    await fs.rm(root, { recursive: true, force: true });
  }
});

test('a conversation started in Rho keeps one identity per message and resumes its own session', stand, async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-conversation-'));
  let f = await fixture(root);
  try {
    const { p, person } = f;
    const started = await person.call('conversation.start', { projectId: p.id, changeId: 'first', text: 'hello 你好' });
    const id = started.conversation.conversationId;
    let read = await f.settled(id, 1);
    assert.equal(read.turns[0].state, 'completed');
    assert.deepEqual(read.turns[0].steps.map(s => s.kind === 'tool' ? `${s.operation}:${s.outcome}` : s.text), ['capability.list:returned', 'echo: hello 你好']);
    assert.ok(!JSON.stringify(read).includes('hidden'), 'hidden reasoning is never kept');
    // A repeat of the same request returns the original and starts nothing; changed words are refused.
    assert.equal((await person.call('conversation.start', { projectId: p.id, changeId: 'first', text: 'hello 你好' })).conversation.conversationId, id);
    await assert.rejects(person.call('conversation.start', { projectId: p.id, changeId: 'first', text: 'other' }), e => e.error.kind === 'conflict');
    let starts = await f.starts();
    assert.equal(starts.length, 1);
    assert.equal(starts[0].resume, false); assert.equal(starts[0].text, 'hello 你好');
    assert.equal(starts[0].tools, 'mcp__rho__rho_index');
    for (const flag of ['--tools', '--strict-mcp-config', '--permission-mode', '--dangerously-skip-permissions']) {
      assert.ok(!starts[0].args.includes(flag), `Rho must not override native tools or permissions with ${flag}`);
    }
    assert.match(starts[0].args[starts[0].args.indexOf('--append-system-prompt') + 1], /Use your native tools normally/);
    // The Agent gets the project grant `rho --grant` gives, under its own principal; never conversation methods.
    const grant = JSON.parse(await fs.readFile(starts[0].mcp.mcpServers.rho.env.RHO_AGENT_CONNECTION, 'utf8'));
    assert.equal(grant.projectId, p.id);
    assert.ok(!grant.methods.some(m => m.startsWith('conversation.') || m.startsWith('session.')));
    const agent = new RhoClient(grant);
    // The shared folder listing and canonical path map supplement native file tools; other project methods stay operator work.
    assert.deepEqual((await agent.call('project.entries', { projectId: p.id })).entries.map(e => e.name), []);
    assert.equal((await agent.call('project.paths', { projectId: p.id })).root, p.root);
    assert.ok(!grant.methods.some(m => m.startsWith('project.') && m !== 'project.entries' && m !== 'project.paths'));
    await assert.rejects(agent.call('project.open', { path: 'work' }), e => e.error.kind === 'unauthorized');
    await assert.rejects(agent.call('conversation.start', { projectId: p.id, changeId: 'agent', text: 'x' }), e => e.error.kind === 'unauthorized');
    await assert.rejects(f.operator.call('conversation.start', { projectId: p.id, changeId: 'operator', text: 'x' }), e => e.error.kind === 'unauthorized');
    await assert.rejects(f.operator.call('session.grant', { projectId: p.id, externalSessionId: 'x', methods: ['conversation.start'] }), e => e.error.kind === 'invalid');
    const snapshot = await person.call('observation.snapshot', { projectId: p.id });
    assert.equal(snapshot.conversations.length, 1);
    assert.ok(snapshot.conversations[0].principal.startsWith('agent:'));
    assert.equal(snapshot.agents.find(a => a.principal === snapshot.conversations[0].principal)?.conversationId, id);
    assert.deepEqual((await f.operator.call('observation.snapshot', { projectId: p.id })).conversations, []);

    // A terminal state can precede the last evidence write. Take the baseline
    // after it lands so that t1 is actually unchanged during the next turn.
    await Promise.all([...f.service.conversations.live.values()].map(live => live.done));
    const firstVersion = (await person.call('conversation.read', { projectId: p.id, conversationId: id })).conversation.version;
    const oldTurns = (await person.call('project.graph.read', { projectId: p.id, knownTurns: [] })).turnOrder;
    assert.ok(oldTurns.length);
    // The next message resumes the same native session. A second one is refused while it works.
    await person.call('conversation.send', { projectId: p.id, conversationId: id, changeId: 'second', text: 'slow' });
    await f.running(id, 1);
    await assert.rejects(person.call('conversation.send', { projectId: p.id, conversationId: id, changeId: 'third', text: 'more' }), e => e.error.kind === 'conflict');
    const stopping = await person.call('conversation.stop', { projectId: p.id, conversationId: id, turnId: 't2' });
    assert.equal(stopping.turn.stop.reason, 'person');
    read = await f.settled(id, 2);
    assert.equal(read.turns[1].state, 'stopped');
    const single = { projectId: p.id, conversationId: id };
    assert.deepEqual((await person.call('conversation.read', { ...single, turnId: 't1' })).turns, [read.turns[0]]);
    assert.deepEqual((await person.call('conversation.read', { ...single, afterVersion: firstVersion })).turns, [read.turns[1]]);
    await assert.rejects(person.call('conversation.read', { ...single, turnId: 't3' }), e => e.error.kind === 'not_found');
    const changed = await person.call('project.graph.read', { projectId: p.id, knownTurns: oldTurns });
    assert.ok(changed.turnOrder.some(key => oldTurns.includes(key)));
    assert.equal(changed.turns.length, changed.turnOrder.filter(key => !oldTurns.includes(key)).length);
    assert.equal(read.turns[1].steps[0].outcome, 'unknown');
    starts = await f.starts();
    assert.equal(starts.length, 2);
    assert.equal(starts[1].resume, true); assert.equal(starts[1].session, starts[0].session);

    // A provider failure is the message's ending, not the Agent's words.
    await person.call('conversation.send', { projectId: p.id, conversationId: id, changeId: 'provider', text: 'provider' });
    read = await f.settled(id, 3);
    assert.equal(read.turns[2].state, 'failed'); assert.equal(read.turns[2].result.message, 'API Error: 502 upstream');
    assert.deepEqual(read.turns[2].steps.map(s => s.kind), ['error']);

    // Closing Rho stops a message being answered and records the stop; nothing is sent again.
    await person.call('conversation.send', { projectId: p.id, conversationId: id, changeId: 'closing', text: 'slow' });
    await f.running(id, 1);
    await f.service.close();
    f = await fixture(root);
    read = await f.person.call('conversation.read', { projectId: f.p.id, conversationId: id });
    assert.equal(read.turns[3].state, 'stopped'); assert.equal(read.turns[3].stop.reason, 'closing');
    assert.equal((await f.starts()).length, 4);
    await f.person.call('conversation.send', { projectId: f.p.id, conversationId: id, changeId: 'after', text: 'again' });
    read = await f.settled(id, 5);
    assert.equal(read.turns[4].state, 'completed');
    starts = await f.starts();
    assert.equal(starts.length, 5); assert.equal(starts[4].resume, true); assert.equal(starts[4].session, starts[0].session);
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});

test('a message Rho stopped observing stays unknown and is never sent again', stand, async () => {
  const root = await fs.mkdtemp(path.join(tmpdir(), 'rho-conversation-lost-'));
  let f = await fixture(root);
  try {
    const started = await f.person.call('conversation.start', { projectId: f.p.id, changeId: 'first', text: 'hello' });
    const id = started.conversation.conversationId;
    await f.settled(id, 1);
    await f.service.close();
    // As if the service died while a message was being answered.
    const file = path.join(root, 'work', '.rho', 'rho', 'conversations', id + '.json');
    const record = JSON.parse(await fs.readFile(file, 'utf8'));
    record.format = 1; delete record.backend; // Legacy on-disk conversation, before ACP.
    record.turns.push({ ...record.turns[0], id: 't2', changeId: 'lost', text: 'lost words', state: 'running', steps: [], result: null, endedAt: null, pid: null });
    await fs.writeFile(file, JSON.stringify(record));
    const indexFile = path.join(path.dirname(file), 'index.json'), index = JSON.parse(await fs.readFile(indexFile, 'utf8'));
    index.conversations[0].state = 'running'; index.conversations[0].turns = 2;
    await fs.writeFile(indexFile, JSON.stringify(index));
    f = await fixture(root);
    let read = await f.person.call('conversation.read', { projectId: f.p.id, conversationId: id });
    assert.equal(read.turns[1].state, 'unknown'); assert.match(read.turns[1].problem, /not sent again/);
    assert.equal((await f.person.call('observation.snapshot', { projectId: f.p.id })).conversations[0].state, 'unknown');
    await f.person.call('conversation.send', { projectId: f.p.id, conversationId: id, changeId: 'next', text: 'next' });
    read = await f.settled(id, 3);
    assert.equal(read.turns[1].state, 'unknown');
    assert.deepEqual((await f.starts()).map(s => s.text), ['hello', 'next']);
  } finally { await f.service.close(); await fs.rm(root, { recursive: true, force: true }); }
});
