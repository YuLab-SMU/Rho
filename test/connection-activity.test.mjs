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
  assert.equal(summary.agents[0].state, 'ended');
  assert.equal(summary.operatingCount, 0);
  assert.equal(summary.headline, null);
});

test('multiple external Agents deduplicate per Agent family, rank operating first, and build live operations feed', () => {
  const summary = buildConnectSummary({
    now: baseNow,
    agents: [
      { principal: 'agent:claude-1', label: 'claude-code', profile: 'layered-business', methods: ['kernel.run', 'document.edit'], expiresAt: null, ended: false, conversationId: null, client: { name: 'claude-code', version: '2.1.5' }, added: null, last: { at: ago(6), method: 'kernel.run', outcome: 'returned' } },
      { principal: 'agent:claude-2', label: 'claude-code', profile: 'layered-business', methods: ['graph.read'], expiresAt: null, ended: false, conversationId: null, client: { name: 'claude-code', version: '2.1.5' }, added: null, last: { at: ago(180), method: 'graph.read', outcome: 'returned' } },
      { principal: 'agent:codex-1', label: 'codex', profile: 'layered-business', methods: ['document.edit'], expiresAt: null, ended: false, conversationId: null, client: { name: 'codex', version: '0.4.0' }, added: null, last: { at: ago(12), method: 'document.edit', outcome: 'rejected' } },
      { principal: 'agent:hermes', label: 'hermes-agent', profile: 'layered-business', methods: ['graph.read'], expiresAt: null, ended: false, conversationId: null, client: { name: 'mcp', version: '1.0' }, added: null, last: null },
    ],
    externalSessions: [
      { id: 'x-agy', producer: 'antigravity', sessionId: 'agy-1', title: 'Live Ozone Review', lastAt: ago(3), observedAt: ago(1), state: 'running', turns: 1, sourceCursor: 512, omittedTurns: 0, where: 'Antigravity', open: { where: 'Antigravity' } },
      // Same family as Claude Code MCP grant above -> merges into one badge entry!
      { id: 'x-claude', producer: 'claude-code', sessionId: 'cc-1', title: 'Terminal check', lastAt: ago(20), observedAt: ago(1), state: 'completed', turns: 1, sourceCursor: 256, omittedTurns: 0, where: 'Terminal', open: { where: 'Terminal', pid: 42 } },
    ],
    activity: [
      { cursor: 1, principal: 'agent:claude-2', method: 'graph.read', at: ago(180), outcome: 'returned' },
      { cursor: 2, principal: 'agent:codex-1', method: 'document.edit', at: ago(12), outcome: 'rejected', errorKind: 'stale' },
      { cursor: 3, principal: 'agent:claude-1', method: 'kernel.run', at: ago(6), outcome: 'returned' },
    ],
  });

  // 4 distinct external Agents: Antigravity (operating), Claude Code (operating, 2 windows + 1 session merged), Codex (rejected), Hermes (waiting)
  assert.equal(summary.badgeAgents.length, 4);
  assert.deepEqual(summary.badgeAgents.map(a => [a.name, a.state]), [
    ['Antigravity', 'operating'],
    ['Claude Code', 'operating'],
    ['Codex', 'rejected'],
    ['hermes-agent', 'waiting'],
  ]);
  const claude = summary.badgeAgents.find(a => a.key === 'claude-code');
  assert.equal(claude.windowCount, 2);
  assert.equal(claude.sessionCount, 1);
  assert.equal(claude.sessionId, 'x-claude');
  assert.equal(summary.operatingCount, 2);
  assert.equal(summary.rejectedCount, 1);

  // Operations feed is newest-first with human-readable labels.
  assert.deepEqual(summary.operations.map(o => [o.agentName, o.label, o.outcome, o.live]), [
    ['Claude Code', 'Ran notebook cell', 'returned', true],
    ['Codex', 'Edited document', 'rejected', true],
    ['Claude Code', 'Read work graph', 'returned', false],
  ]);
  assert.equal(summary.headline?.agentName, 'Claude Code');
  assert.equal(summary.headline?.text, 'Ran notebook cell');
  assert.equal(summary.headline?.outcome, 'operating');
  assert.equal(summary.nextDecayAt, Date.parse(ago(12)) + EXTERNAL_AGENT_ACTIVE_MS);
  assert.equal(describeRhoMethod('composition.apply'), 'Updated Studio layout');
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

test('operating and rejected states automatically decay after their windows elapse', () => {
  const staleNow = baseNow + EXTERNAL_AGENT_REJECTED_MS + 5_000;
  const summary = buildConnectSummary({
    now: staleNow,
    documents: [{ id: 'doc-1', path: 'scripts/analyze.R' }],
    agents: [
      { principal: 'agent:claude', label: 'claude-code', profile: 'layered-business', methods: ['document.open'], expiresAt: null, ended: false, conversationId: null, client: { name: 'claude-code', version: '2.1.5' }, added: null, last: { at: ago(4), method: 'document.open', outcome: 'returned' } },
      { principal: 'agent:codex', label: 'codex', profile: 'layered-business', methods: ['document.edit'], expiresAt: null, ended: false, conversationId: null, client: { name: 'codex', version: '0.4.0' }, added: null, last: { at: ago(4), method: 'document.edit', outcome: 'rejected' } },
    ],
    activity: [
      { cursor: 1, principal: 'agent:claude', method: 'document.open', at: ago(4), outcome: 'returned', documentId: 'doc-1' },
      { cursor: 2, principal: 'agent:codex', method: 'document.edit', at: ago(4), outcome: 'rejected', errorKind: 'stale', documentId: 'doc-1' },
    ],
  });

  // Both grants stay listed as connected in the Connect drawer, but neither stays stuck operating/rejected.
  assert.deepEqual(summary.badgeAgents.map(a => [a.name, a.state, a.operating]), [
    ['Claude Code', 'connected', false],
    ['Codex', 'connected', false],
  ]);
  assert.equal(summary.operatingCount, 0);
  assert.equal(summary.rejectedCount, 0);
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
    agents: [{ principal, methods: [method], label: 'reader', last: { method, at, outcome: 'rejected' } }],
  });
  const reader = summary.badgeAgents[0];
  assert.equal(reader.state, 'rejected');
  assert.equal(reader.lastTarget, null);
  assert.equal(reader.detail, 'Refused · Read document');
  assert.deepEqual(reader.recentFiles.map(f => f.path), ['README.md']);
});
