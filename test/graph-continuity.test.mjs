import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { observeDshSession } from '@rho-workspace/plugin-agent/dsh-session';
import { externalSessionId } from '@rho-workspace/plugin-agent/external-session';
import { RhoService } from '../dist/server.js';
import { BrowserClient } from '../dist/browser.js';
import { RhoClient } from '../dist/client.js';
import { launchCaptureBrowser } from '../dist/capture/browser.js';
import { WorkLayersService } from '../dist/graph/service.js';

const at = sec => new Date(1700000000000 + sec * 1000).toISOString();

async function fixture(t) {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-graph-continuity-')));
  const project = { id: 'test', root: path.join(dir, 'project') };
  const nativeSources = {
    codexHome: path.join(dir, 'codex'), claudeConfigDir: path.join(dir, 'claude'),
    antigravityDir: path.join(dir, 'antigravity'), opencodeDataDir: path.join(dir, 'opencode'),
  };
  await fs.mkdir(project.root);
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const open = () => {
    const service = new WorkLayersService({ nativeSources });
    t.after(() => service.close());
    return service;
  };
  return { project, nativeSources, open };
}

test('Graph invalidates the earlier Console command when commands exit in reverse order', async t => {
  const { project, open } = await fixture(t);
  const graph = open();
  const slow = { commandId: 'slow', command: 'sleep 3; exit 7', cwd: '.', by: 'operator', startedAt: at(0),
    endedAt: null, state: 'running', exit: null, problem: null };
  const fast = { ...slow, commandId: 'fast', command: 'exit 0', startedAt: at(1),
    endedAt: at(2), state: 'exited', exit: { code: 0, signal: null } };
  const ports = { readConsoleCommands: async () => [slow, fast] };
  const read = () => graph.syncProject(project, ports);
  const first = await read();
  assert.equal(first.projection.turns[0].turn.state, 'running');
  assert.equal((await read()).l2Hit, true);

  Object.assign(slow, { state: 'exited', endedAt: at(3), exit: { code: 7, signal: null } });
  const live = await read();
  assert.equal(live.l2Hit, false);
  assert.notEqual(live.projection.revision, first.projection.revision);
  assert.deepEqual(live.projection.turns[0].turn.steps.map(s => s.exitCode), [7, 0]);
  assert.deepEqual(live.projection.turns[0].turn.steps.map(s => s.outcome), ['returned', 'returned']);
  assert.equal(live.projection.turns[0].turn.state, 'failed');
  assert.equal((await read()).l2Hit, true);
  graph.close();
  const coldGraph = open();
  const cold = await coldGraph.syncProject(project, ports);
  assert.equal(cold.projection.revision, live.projection.revision);
  assert.deepEqual(cold.projection.turns, live.projection.turns);

  let revision = cold.projection.revision;
  for (const change of [{ endedAt: at(4) }, { exit: { code: 0, signal: null } },
    { exit: { code: null, signal: 'SIGTERM' } }, { exit: { code: null, signal: 'SIGINT' } },
    { problem: 'Output truncated' }, { state: 'stopped' }]) {
    Object.assign(slow, change);
    const next = await coldGraph.syncProject(project, ports);
    assert.notEqual(next.projection.revision, revision, JSON.stringify(change));
    revision = next.projection.revision;
  }
});

const sessionId = '019a0000-0000-7000-8000-000000000208';
const childId = '019a0000-0000-7000-8000-000000000209';
const ownedId = 'c-0000000000000208';
const ownedTurn = { id: 't1', by: 'browser:local', text: 'Owned message', sentAt: at(0),
  startedAt: at(0), endedAt: at(5), state: 'completed', steps: [], omitted: 0 };

test('a viewport heartbeat updates unseen outputs without reindexing work history', async t => {
  const { project, open } = await fixture(t);
  const service = open(), output = path.join(project.root, 'sample.csv');
  await fs.writeFile(output, 'x\n1\n');
  await fs.utimes(output, new Date(at(10)), new Date(at(10)));
  const turn = { ...ownedTurn, steps: [{ kind: 'tool', id: 'w', tool: 'Write',
    at: at(2), detail: output, outcome: 'returned' }] };
  let time = 5;
  const ports = {
    readConversations: async () => [{ id: ownedId, agent: 'Codex', title: 'Results', turns: [turn] }],
    readPersonPerspective: () => time === null ? null : { connected: true, page: 'graph',
      updatedAt: at(time), updatedAtMs: Date.parse(at(time)), panes: [], workspace: null, activeViewId: null },
  };
  const read = () => service.syncProject(project, ports);
  const first = await read(), index = first.hot.searchIndex;
  time = 15;
  const next = await read();
  assert.notEqual(next.projection.revision, first.projection.revision);
  assert.equal(next.projection.perspective.person.updatedAt, at(15));
  assert.deepEqual(next.projection.perspective.person.unseenOutputs, []);
  assert.deepEqual(first.hot.perspective.person.unseenOutputs, ['sample.csv']);
  assert.equal(first.hot.perspective.person.updatedAt, at(5));
  assert.ok(next.hot.graph === first.hot.graph, 'the relationship graph was rebuilt');
  assert.ok(next.hot.searchIndex === index, 'the search index was rebuilt');
  assert.equal(next.projection.turns, first.projection.turns);
  assert.equal((await read()).projection, next.projection);
  const cold = await open().syncProject(project, ports);
  assert.deepEqual(next.projection, cold.projection);
  time = null;
  const disconnected = await read();
  assert.equal(disconnected.projection.perspective.person.connected, false);
  assert.equal(disconnected.hot.searchIndex, index);
  turn.text = 'Changed message';
  const edited = await read();
  assert.notEqual(edited.hot.graph, first.hot.graph);
  assert.notEqual(edited.hot.searchIndex, index);
});

async function rollout(project, sources, id, text, parent) {
  const dir = path.join(sources.codexHome, 'sessions', '2026', '12', '15');
  await fs.mkdir(dir, { recursive: true });
  const events = [
    { type: 'session_meta', payload: { id, cwd: project.root, originator: 'codex_cli_rs',
      thread_source: parent ? 'subagent' : 'user',
      ...(parent ? { source: { subagent: { thread_spawn: { parent_thread_id: parent, depth: 1 } } } } : {}) } },
    { type: 'event_msg', payload: { type: 'user_message', message: text } },
    { type: 'event_msg', payload: { type: 'agent_message', message: 'Summary ready' } },
    { type: 'event_msg', payload: { type: 'task_complete' } },
  ];
  await fs.writeFile(path.join(dir, 'rollout-2026-12-15T09-00-00-' + id + '.jsonl'),
    events.map((event, i) => JSON.stringify({ ...event, timestamp: at(i) })).join('\n') + '\n');
}

test('Graph scopes native suppression, trash and cached child links to the owning producer', async t => {
  const { project, nativeSources, open } = await fixture(t);
  await rollout(project, nativeSources, sessionId, 'Codex parent');
  await rollout(project, nativeSources, childId, 'Codex worker', sessionId);
  const service = open();
  const nativeId = externalSessionId('codex', sessionId);
  async function check(producer, trashed, expected, parent) {
    const conversation = { id: ownedId, agent: 'Codex', title: 'Owned', principal: null, producer,
      sessionId, trashed, turns: [ownedTurn] };
    const { turns } = await service.projection(project, { readConversations: async () => [conversation] });
    assert.deepEqual(turns.map(t => t.turn.text).sort(), expected);
    assert.equal(turns.find(t => t.subagent)?.parentConversationId, parent);
  }
  const all = ['Codex parent', 'Codex worker', 'Owned message'];
  await check(undefined, false, all, nativeId); // A display name is not evidence.
  await check('claude-code', false, all, nativeId);
  await check('codex', false, ['Codex worker', 'Owned message'], ownedId);
  await check('claude-code', false, all, nativeId); // The child's file never changed.
  await check('claude-code', true, all.slice(0, 2), nativeId);
  await check('codex', true, [], undefined);
  const other = { id: 'second', root: path.join(path.dirname(project.root), 'second') };
  await fs.mkdir(other.root);
  // A second project's same-ID Harness records are outside this index.
  let count;
  await service.projection(other, { readExternalHarness: async ids => { count = ids.size; return []; } });
  assert.equal(count, 0);
  await check('codex', false, ['Codex worker', 'Owned message'], ownedId);
});

async function retained(project, fields, records) {
  const dir = path.join(project.root, '.rho', 'rho', 'conversations');
  const record = { id: ownedId, format: 2, client: 'claude-code', backend: 'claude-acp', title: 'Owned',
    version: 1, changeId: 'owned', createdAt: at(0), updatedAt: at(1), turns: [], acpSessionId: sessionId, ...fields };
  if (records) {
    record.version = (records.load(ownedId)?.version ?? 0) + 1;
    await records.write(record, 0);
    return records.replaceIndex({ format: 1, conversations: [{ conversationId: ownedId }] });
  }
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(path.join(dir, ownedId + '.json'), JSON.stringify(record));
  await fs.writeFile(path.join(dir, 'index.json'), JSON.stringify({ format: 1, conversations: [{ conversationId: ownedId }] }));
}

test('cold Graph distinguishes a continued Codex record from a copy, a fork or a different producer', async t => {
  const { project, nativeSources, open } = await fixture(t);
  await rollout(project, nativeSources, sessionId, 'Codex parent');
  const origin = { producer: 'codex', sessionId, where: 'terminal', copy: false };
  for (const [fields, visible] of [
    [{ client: 'claude-code' }, true],
    [{ client: 'acp', backend: 'acp' }, true],
    [{ client: 'codex', origin: { ...origin, copy: true } }, true],
    [{ client: 'acp', origin: { ...origin, mode: 'context-fork', copy: true } }, true],
    [{ client: 'codex', backend: 'codex-acp', origin }, false],
    [{ client: 'codex', backend: 'codex-acp' }, false],
  ]) {
    await retained(project, { ...fields, turns: [ownedTurn] });
    const service = open();
    const { turns } = await service.projection(project);
    assert.equal(turns.some(t => t.turn.text === 'Codex parent'), visible, JSON.stringify(fields));
    service.close();
  }
});

test('local Graph and session listing agree on Harness ownership while a paired tab keeps its grants', async t => {
  const { project } = await fixture(t);
  const root = path.dirname(project.root);
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'),
    coreBinary: '/missing', rscript: '/missing', example: false }).start();
  t.after(() => service.close());
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const p = await admin.call('project.open', { path: 'project' });
  const person = new BrowserClient({ url: service.url });
  const input = { projectId: p.id };
  const events = [['turn/start', { turn: 1 }], ['user/message', { source: { kind: 'user' }, content: 'Harness work' }],
    ['turn/end', { turn: 1, reason: { kind: 'completed' } }]].map(([type, data], seq) => ({ seq, type, data, time: 1000 + seq }));
  observeDshSession(p.root, { version: 4, id: sessionId, cwd: p.root, createdAt: 1000 }, events);
  const same = { client: 'acp', backend: 'acp', origin: { producer: 'dsh', sessionId, where: 'Harness', copy: false } };
  for (const [fields, visible, linked] of [
    [{}, true, false], [{ trashedAt: at(2) }, true, false], [same, false, true],
    [{ ...same, trashedAt: at(2) }, false, false], [{}, true, false],
  ]) {
    await retained(p, fields, service.plugins.records.get(p.id).conversations);
    const listed = (await person.call('agent.sessions.list', input)).sessions.find(s => s.producer === 'dsh');
    assert.equal(!!listed, visible || linked);
    assert.equal(listed?.conversationId, linked ? ownedId : undefined);
    const { turns } = await person.call('project.graph.read', input);
    assert.equal(turns.some(t => t.turn.text === 'Harness work'), visible);
  }
  // Stop at a deliberately absent adapter. Only a real owner should
  // reject an in-place continuation before that check.
  const start = producer => service.conversations.start(p, 'browser:local', {
    changeId: 'check-' + producer, text: 'Continue', continue: { producer, sessionId, copy: false,
      where: 'test', title: 'Test', backend: 'acp:missing-adapter' },
  });
  await assert.rejects(start('claude-code'), /already continues/);
  await assert.rejects(start('dsh'), /not added/);
  const { code } = await service.browser.createPairing();
  const paired = new BrowserClient({ url: service.url, ...await service.browser.pair(code) });
  const snapshot = await paired.call('observation.snapshot', input);
  for (const method of ['project.graph.read', 'console.list', 'agent.sessions.list']) {
    assert.ok(!snapshot.catalog.operations.some(o => o.method === method && o.authorized));
    await assert.rejects(paired.call(method, input), e => ['scope', 'unauthorized'].includes(e.error.kind));
  }
  assert.ok((await paired.call('graph.read', { ...input, mode: 'overview' })).counts);
});

test('a Graph link waits for pairing before the first project read and stays scoped on reload', { timeout: 60000 }, async t => {
  const { launchCaptureBrowser } = await import('../dist/capture/browser.js');
  let browser;
  try { ({ browser } = await launchCaptureBrowser()); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());
  const { project } = await fixture(t);
  const root = path.dirname(project.root);
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'),
    coreBinary: '/missing', rscript: '/missing', example: false }).start();
  t.after(() => service.close());
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const { id } = await admin.call('project.open', { path: 'project' });
  const { code } = await service.browser.createPairing();
  const page = await browser.newPage();
  const reads = [];
  let pairings = 0;
  page.on('request', request => {
    const method = new URL(request.url()).pathname.split('/api/v2/')[1];
    if (method) reads.push({ method, scoped: !!request.headers().authorization });
  });
  // Hold the exchange across the first render. A concurrent local project.list
  // can otherwise finish first and mount Graph with the wrong catalog.
  const pending = Promise.withResolvers(), release = Promise.withResolvers();
  await page.route('**/api/browser/pair', async route => {
    pairings++;
    pending.resolve();
    await release.promise;
    await route.continue();
  });
  try {
    await page.goto(service.url + '/#project=' + id + '&page=graph&panel=none&pair=' + code);
    await pending.promise;
    await page.evaluate(() => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done()))));
    assert.deepEqual(reads, []);
    assert.ok(!new URLSearchParams(new URL(page.url()).hash.slice(1)).has('pair'));
  } finally { release.resolve(); }
  for (const reload of [false, true]) {
    if (reload) await page.reload();
    await page.locator('.graph-page').first().waitFor();
    await page.locator('.graph-page .loading-state').first().waitFor({ state: 'hidden' });
    assert.equal(pairings, 1);
    assert.ok(reads.some(r => r.method === 'observation.snapshot'));
    assert.deepEqual(reads.filter(r => !r.scoped || ['project.graph.read', 'agent.sessions.list',
      'console.list', 'console.terminal.commands'].includes(r.method)), []);
    reads.length = 0;
  }
  await page.close();
});

test('Graph fingerprints all retained terminal steps and their displayed inputs', async t => {
  const { project, open } = await fixture(t), graph = open();
  let label = 'Name';
  const slow = { commandId: 'tc-one', terminalId: 'a', command: 'first', by: ['agent:a'], enteredBy: 'agent:a',
    cwd: '.', startedAt: at(0), endedAt: null, state: 'running', exit: null,
    stored: false, screens: 0, output: 'old', outputBytes: 3, problem: null };
  const fast = { ...slow, commandId: 'tc-two', terminalId: 'b', command: 'second', startedAt: at(1), endedAt: at(2), state: 'exited', exit: 0 };
  const ports = { readTerminalCommands: async () => [slow, fast], readAgentLabels: async () => ({ 'agent:a': label }) };
  const read = () => graph.syncProject(project, ports);
  let previous = await read();
  assert.equal((await read()).l2Hit, true);
  for (const change of [{ state: 'exited', endedAt: at(3), exit: 7 }, { output: 'new' }, { outputBytes: 12 },
    { endedAt: at(4) }, { stored: true }, { screens: 1 }, { problem: 'shortened' }, { command: 'first edited' },
    { cwd: 'folder' }, { by: ['agent:a', 'operator'] }, { terminalId: 'third' }, { enteredBy: 'operator' }, null]) {
    if (change) Object.assign(slow, change);
    else label = 'Other';
    const next = await read();
    assert.equal(next.l2Hit, false, JSON.stringify(change));
    assert.notEqual(next.projection.revision, previous.projection.revision);
    assert.equal((await read()).l2Hit, true);
    previous = next;
  }
  const cold = await open().syncProject(project, ports);
  assert.deepEqual(cold.projection.turns, previous.projection.turns);
  assert.equal(cold.projection.revision, previous.projection.revision);
});

test('a running cell output, notebook title, agent label or managed action can change alone', async t => {
  const { project, open } = await fixture(t), graph = open();
  const cell = { cellId: 'c1', sessionId: 's', state: 'running', notebook: 'abc', number: 1, language: 'python',
    code: '1', by: 'agent:a', files: [], startedAt: at(0), queuedAt: at(0), outputs: [{ kind: 'stdout', text: 'old' }] };
  const operation = { operationId: 'action', action: 'managed', execution: 'unknown', delivery: 'unknown', acceptedAt: at(0) };
  const dir = path.join(project.root, '.rho/rho/operations');
  await fs.mkdir(dir, { recursive: true });
  const save = () => fs.writeFile(path.join(dir, '0'.repeat(64) + '.json'), JSON.stringify(operation));
  await save();
  const labels = { 'agent:a': 'One' }, names = { abc: 'Notebook' };
  const read = () => graph.syncProject(project, { readKernelCells: async () => [cell], readAgentLabels: async () => labels, notebookNames: async () => names });
  let last = await read();
  for (const change of [() => cell.outputs[0].text = 'new', () => names.abc = 'New', () => labels['agent:a'] = 'Two',
    () => cell.files.push({ how: 'wrote', path: 'out.txt' }), () => operation.action = 'other', () => operation.acceptedAt = at(1)]) {
    change();
    await save();
    const next = await read();
    assert.notEqual(next.projection.revision, last.projection.revision, change.toString());
    assert.equal((await read()).l2Hit, true);
    last = next;
  }
});

test('unavailable and truncated command sources never become cached empty history', async t => {
  const { project, open } = await fixture(t), graph = open();
  const ports = { readTerminalCommands: async () => [], readConsoleCommands: async () => [] };
  const read = () => graph.syncProject(project, ports);
  await read();
  assert.equal((await read()).l2Hit, true);
  for (const name of ['readTerminalCommands', 'readConsoleCommands', 'readKernelCells']) {
    ports[name] = async () => { throw Error('read failed'); };
    assert.match((await read()).projection.observationIssues.join(' '), /unavailable/);
    assert.equal((await read()).l2Hit, false);
    ports[name] = async () => [];
  }
  const record = { command: 'echo ready', terminalId: 't', by: ['operator'], enteredBy: 'operator',
    startedAt: at(1), endedAt: at(2), state: 'exited', exit: 0, output: '猫猫猫', outputBytes: 9 };
  ports.commandLimits = { terminal: 1, output: 4 };
  ports.readTerminalCommands = async () => [{ ...record, commandId: 'tc-old' }, { ...record, commandId: 'tc-new' }];
  const truncated = await read();
  assert.equal(truncated.projection.observationIssues.length, 2);
  assert.equal((await read()).l2Hit, false);
  const steps = truncated.projection.turns.flatMap(t => t.turn.steps);
  assert.equal(steps.length, 1);
  assert.equal(steps[0].terminal.commandId, 'tc-new');
  assert.equal(steps[0].output.text, '猫');
  assert.equal(steps[0].output.cut, true);
  ports.readTerminalCommands = async () => [];
  assert.equal((await read()).projection.turns.length, 0);
  assert.equal((await read()).l2Hit, true);
});

test('opening Graph on an empty project renders the empty state without a React hook error', { timeout: 30000 }, async t => {
  let browser;
  try { ({ browser } = await launchCaptureBrowser('auto')); }
  catch { return t.skip('No local Chromium/Chrome binary available'); }
  t.after(() => browser.close());
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-empty-graph-')));
  const service = await new RhoService({ root, stateDir: path.join(root, '.service'),
    coreBinary: '/missing', rscript: '/missing', example: false }).start();
  t.after(async () => {
    await service.close();
    await fs.rm(root, { recursive: true, force: true });
  });
  const admin = new RhoClient({ url: service.url, token: service.adminToken });
  const project = await admin.call('project.create', { name: 'Empty graph' });
  const page = await browser.newPage({ locale: 'en-US', reducedMotion: 'reduce', viewport: { width: 1280, height: 800 } });
  const pageErrors = [];
  page.on('pageerror', error => pageErrors.push(error.stack ?? error.message));
  await page.goto(`${service.url}/#project=${encodeURIComponent(project.id)}&page=graph`);
  await page.getByRole('heading', { name: 'Nothing recorded yet', exact: true }).waitFor({ timeout: 10000 });
  assert.deepEqual(pageErrors, []);
});
