import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildConnectSummary, describeRhoMethod, EXTERNAL_AGENT_ACTIVE_MS, EXTERNAL_AGENT_REJECTED_MS } from '../dist/connection-activity.js';

const baseNow = Date.UTC(2026, 11, 10, 12, 0, 0);
const ago = (sec) => new Date(baseNow - sec * 1000).toISOString();

test('empty project with only historical idle sessions keeps collapsed Connect icon quiet', () => {
  const summary = buildConnectSummary({
    now: baseNow,
    agents: [
      // Rho-owned panel conversation grant is excluded from external Agents.
      { principal: 'agent:rho-conv', label: 'claude-code', profile: 'layered-business', methods: ['kernel.run'], expiresAt: null, ended: false, conversationId: 'c-123', client: null, added: null, last: { at: ago(2), method: 'kernel.run', outcome: 'returned' } },
      // Expired external grant stays in history list but not in collapsed badge stack.
      { principal: 'agent:old', label: 'codex', profile: 'layered-business', methods: ['graph.read'], expiresAt: ago(600), ended: true, conversationId: null, client: null, added: null, last: { at: ago(700), method: 'graph.read', outcome: 'returned' } },
    ],
    externalSessions: [
      { id: 'x-old', producer: 'antigravity', sessionId: 's-1', title: 'Past analysis', lastAt: ago(3600), observedAt: ago(1), state: 'completed', turns: 2, sourceCursor: 100, omittedTurns: 0, open: null },
    ],
    activity: [],
  });

  assert.equal(summary.badgeAgents.length, 0);
  assert.equal(summary.agents.length, 1);
  assert.equal(summary.agents[0].state, 'disconnected');
  assert.equal(summary.operatingCount, 0);
  assert.equal(summary.headline, null);
});

test('multiple external Agents keep per-instance identity, distinguish persistent MCP vs CLI, and build live operations feed', () => {
  const summary = buildConnectSummary({
    now: baseNow,
    agents: [
      { principal: 'agent:claude-1', label: 'claude-pca', profile: 'layered-business', methods: ['kernel.run', 'document.edit'], expiresAt: null, ended: false, conversationId: null, client: { name: 'claude-code', version: '2.1.5' }, added: null, transport: 'mcp-stdio', activeConnections: 1, last: { at: ago(6), method: 'kernel.run', outcome: 'returned' } },
      { principal: 'agent:claude-2', label: 'claude-review', profile: 'layered-business', methods: ['graph.read'], expiresAt: null, ended: false, conversationId: null, client: { name: 'claude-code', version: '2.1.5' }, added: null, transport: 'mcp-stdio', activeConnections: 1, last: { at: ago(180), method: 'graph.read', outcome: 'returned' } },
      { principal: 'agent:codex-1', label: 'codex', profile: 'layered-business', methods: ['document.edit'], expiresAt: null, ended: false, conversationId: null, client: { name: 'codex', version: '0.4.0' }, added: null, transport: 'mcp-stdio', activeConnections: 1, last: { at: ago(12), method: 'document.edit', outcome: 'rejected' } },
      { principal: 'agent:hermes', label: 'hermes-agent', profile: 'layered-business', methods: ['graph.read'], expiresAt: null, ended: false, conversationId: null, client: { name: 'mcp', version: '1.0' }, added: null, last: null },
    ],
    externalSessions: [
      { id: 'x-agy', producer: 'antigravity', sessionId: 'agy-1', title: 'Live Ozone Review', lastAt: ago(3), observedAt: ago(1), state: 'running', turns: 1, sourceCursor: 512, omittedTurns: 0, where: 'Antigravity', open: { where: 'Antigravity' } },
      // Separate native Claude Code session stays distinct from MCP grants rather than silently collapsing by brand.
      { id: 'x-claude', producer: 'claude-code', sessionId: 'cc-1', title: 'Terminal check', lastAt: ago(20), observedAt: ago(1), state: 'completed', turns: 1, sourceCursor: 256, omittedTurns: 0, where: 'Terminal', open: { where: 'Terminal', pid: 42 } },
    ],
    activity: [
      { cursor: 1, principal: 'agent:claude-2', method: 'graph.read', at: ago(180), outcome: 'returned' },
      { cursor: 2, principal: 'agent:codex-1', method: 'document.edit', at: ago(12), outcome: 'rejected', errorKind: 'stale' },
      { cursor: 3, principal: 'agent:claude-1', method: 'kernel.run', at: ago(6), outcome: 'returned' },
    ],
  });

  // 6 distinct external Agent instances — two Claude Code MCP grants + 1 native Claude Code window are NOT merged by brand.
  assert.equal(summary.badgeAgents.length, 6);
  const claudeInstances = summary.badgeAgents.filter(a => a.familyKey === 'claude-code');
  assert.equal(claudeInstances.length, 3);
  assert.deepEqual(
    claudeInstances.map(a => [a.name, a.state, a.online]).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    [
      ['Claude Code · claude-pca', 'idle', true],
      ['Claude Code · claude-review', 'idle', true],
      ['Claude Code · Terminal check', 'idle', true],
    ],
  );
  const codex = summary.badgeAgents.find(a => a.familyKey === 'codex');
  assert.equal(codex.state, 'idle');
  assert.equal(codex.online, true);
  assert.equal(codex.recentError?.method, 'document.edit');
  assert.equal(codex.recentError?.errorKind, 'stale');
  const hermes = summary.badgeAgents.find(a => a.brandName === 'Hermes Agent');
  assert.equal(hermes.state, 'authorized');
  assert.equal(hermes.online, false);
  assert.equal(summary.operatingCount, 1); // Only the running native session, not the returned kernel call.
  assert.equal(summary.rejectedCount, 1);
  assert.equal(summary.onlineCount, 5);

  // Operations feed is newest-first with human-readable labels and technical-method classification.
  assert.deepEqual(summary.operations.map(o => [o.agentName, o.label, o.outcome, o.live, o.technical]), [
    ['Claude Code · claude-pca', 'Ran notebook cell', 'returned', true, false],
    ['Codex', 'document.edit', 'rejected', true, false],
    ['Claude Code · claude-review', 'Read work graph', 'returned', false, true],
  ]);
  assert.equal(summary.headline?.agentName, 'Antigravity');
  assert.equal(summary.headline?.text, 'Live Ozone Review');
  assert.equal(summary.headline?.outcome, 'operating');
  assert.equal(describeRhoMethod('composition.apply'), 'Updated Studio workspace');
});

test('activity entries resolve document and resource paths onto targets and recentFiles', () => {
  const summary = buildConnectSummary({
    now: baseNow,
    documents: [{ id: 'doc-1', path: 'scripts/analyze.R' }],
    resources: [{ id: 'res-1', version: 'v1', path: 'data/ozone.csv' }],
    agents: [
      { principal: 'agent:claude', label: 'claude-code', profile: 'layered-business', methods: ['document.open', 'data.page'], expiresAt: null, ended: false, conversationId: null, client: { name: 'claude-code', version: '2.1.5' }, added: null, last: { at: ago(4), method: 'document.open', outcome: 'returned' } },
    ],
    activity: [
      { cursor: 1, principal: 'agent:claude', method: 'data.page', at: ago(15), outcome: 'returned', resource: { id: 'res-1', version: 'v1' } },
      { cursor: 2, principal: 'agent:claude', method: 'document.open', at: ago(4), outcome: 'returned', documentId: 'doc-1' },
    ],
  });

  const claude = summary.badgeAgents[0];
  assert.equal(claude.detail, 'Opened analyze.R');
  assert.equal(claude.lastTarget?.path, 'scripts/analyze.R');
  assert.deepEqual(claude.recentFiles.map(f => [f.path, f.verb]), [
    ['scripts/analyze.R', 'Opened'],
    ['data/ozone.csv', 'Inspected'],
  ]);
  assert.equal(summary.operations[0].label, 'Opened analyze.R');
  assert.equal(summary.operations[1].label, 'Inspected ozone.csv');
});

test('15s pulse decays honestly: live persistent MCP stays idle while unconfirmed CLI becomes unknown', () => {
  const staleNow = baseNow + EXTERNAL_AGENT_REJECTED_MS + 5_000;
  const summary = buildConnectSummary({
    now: staleNow,
    documents: [{ id: 'doc-1', path: 'scripts/analyze.R' }],
    agents: [
      { principal: 'agent:claude', label: 'claude-code', profile: 'layered-business', methods: ['document.open'], expiresAt: null, ended: false, conversationId: null, client: { name: 'claude-code', version: '2.1.5' }, added: null, transport: 'mcp-stdio', activeConnections: 1, last: { at: ago(4), method: 'document.open', outcome: 'returned' } },
      { principal: 'agent:codex', label: 'codex', profile: 'layered-business', methods: ['document.edit'], expiresAt: null, ended: false, conversationId: null, client: { name: 'rho tool', version: '0.5.51' }, added: null, transport: 'cli-oneshot', activeConnections: 0, last: { at: ago(4), method: 'document.edit', outcome: 'rejected' } },
    ],
    activity: [
      { cursor: 1, principal: 'agent:claude', method: 'document.open', at: ago(4), outcome: 'returned', documentId: 'doc-1' },
      { cursor: 2, principal: 'agent:codex', method: 'document.edit', at: ago(4), outcome: 'rejected', errorKind: 'stale', documentId: 'doc-1' },
    ],
  });

  // Persistent MCP stays honestly online as `idle`; short-lived CLI call past its window becomes `unknown`.
  assert.deepEqual(summary.badgeAgents.map(a => [a.name, a.state, a.operating, a.online]), [
    ['Claude Code', 'idle', false, true],
    ['Codex', 'unknown', false, false],
  ]);
  assert.equal(summary.operatingCount, 0);
  assert.equal(summary.rejectedCount, 0);
  assert.equal(summary.onlineCount, 1);
  assert.equal(summary.badgeAgents[0].recentFiles[0].live, false);
  assert.equal(summary.nextDecayAt, null);
});

test('a refusal with no target cannot borrow an older successful read of the same method', () => {
  const principal = 'agent:reader', method = 'document.read', at = ago(2);
  const activity = [
    { cursor: 1, principal, method, at, outcome: 'returned', documentId: 'doc-1' },
    { cursor: 2, principal, method, at, outcome: 'rejected', errorKind: 'invalid' },
  ];
  const summary = buildConnectSummary({ now: baseNow, documents: [{ id: 'doc-1', path: 'README.md' }], activity,
    agents: [{ principal, methods: [method], label: 'reader', transport: 'mcp-stdio', activeConnections: 1, last: { method, at, outcome: 'rejected' } }],
    externalSessions: [{ id: 'x-reader', producer: 'reader', sessionId: principal, title: 'reader · README.md', lastAt: at, observedAt: at, state: 'running', turns: 1, sourceCursor: 2, omittedTurns: 0, open: { where: 'MCP' } }],
  });
  const reader = summary.badgeAgents[0];
  assert.equal(reader.state, 'idle');
  assert.equal(reader.operating, false);
  assert.equal(reader.recentError?.method, method);
  assert.equal(reader.recentError?.errorKind, 'invalid');
  assert.equal(reader.lastTarget, null);
  assert.equal(reader.taskSummary, null);
  assert.equal(reader.detail, 'Refused · document.read');
  assert.deepEqual(reader.recentFiles.map(f => f.path), ['README.md']);
});

test('multiple live windows share one participant, while receipts and heartbeats never restart work', () => {
  const principal = 'agent:shared';
  const link = (id, status = 'connected') => ({
    connectionId: id, connectedAt: ago(120), lastSeenAt: ago(1), transport: 'mcp-stdio', status,
  });
  const grant = { principal, methods: [], label: 'codex', transport: 'mcp-stdio', currentCell: null,
    last: { method: 'composition.read', at: ago(1), outcome: 'returned' } };
  const observe = (connections, extra = {}) => buildConnectSummary({
    agents: [{ ...grant, connections, ...extra }], now: baseNow,
    externalSessions: [{ sessionId: principal, id: 'work', state: 'running', title: 'Stale poll' }],
  }).agents[0];
  const shared = observe([link('second'), link('first')]);
  assert.equal(shared.state, 'idle');
  assert.equal(shared.recentActivity, true);
  assert.deepEqual(shared.connections.map(c => c.connectionId), ['first', 'second']);
  assert.equal(observe([link('first','disconnected'), link('second')]).activeConnections, 1);
  const ended = observe([link('second','disconnected')]);
  assert.equal(ended.state, 'disconnected');
  assert.equal(ended.online, false);
  const busy = observe([link('second','disconnected')], {
    currentCell: { cellId: 'abc', state: 'running', language: 'r', purpose: 'Review sample IDs' },
  });
  assert.equal(busy.online, false);
  assert.equal(busy.operating, true);
  assert.equal(busy.taskSummary, 'Review sample IDs');
  assert.equal(busy.lastTarget.kind, 'notebook');
  assert.equal(observe([link('third')]).state, 'idle');
});

test('live work follows the participant’s receipt or explicit claim and respects task vocabulary', () => {
  const principal = 'agent:codex';
  const options = {
    now: baseNow,
    agents: [{ principal, methods: [], currentCell: null, label: 'codex', activeConnections: 1 }],
    compositions: [
      { compositionId: 'newer', collaborators: [{ principal, lastAt: ago(90) }] },
      { compositionId: 'older', createdBy: principal, createdAt: ago(120), author: 'browser:local', acknowledgedAt: ago(1) },
    ],
    taskMap: { vocabulary: { states: { active: { role: 'done' }, checking: { role: 'working' } } },
      items: [{ author: principal, state: 'active', title: 'Finished' }] },
  };
  const observe = () => buildConnectSummary(options).agents[0];
  assert.equal(observe().operating, false);
  assert.equal(observe().activeWorkspaceId, 'newer');
  options.taskMap.items.push({ author: principal, state: 'checking', title: 'Check sample names' });
  assert.equal(observe().taskSummary, 'Check sample names');
  options.annotations = [{ intent: 'Inspect labels', claim: { principal, workspaceId: 'older', expiresAt: ago(-10) } }];
  assert.equal(observe().activeWorkspaceId, 'older');
  assert.match(observe().taskSummary, /Inspect labels/);
  options.now += 11_000;
  assert.equal(observe().taskSummary, 'Check sample names');
  assert.equal(observe().activeWorkspaceId, 'newer');
});
