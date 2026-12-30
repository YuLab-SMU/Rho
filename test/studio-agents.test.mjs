import { test } from 'node:test';
import assert from 'node:assert/strict';
import { buildConnectSummary } from '../dist/connection-activity.js';
import { buildStudioAgents, resolveWorkspacePresences } from '../dist/studio-agents.js';

const baseNow = Date.UTC(2026, 11, 10, 12, 30, 0);
const ago = (sec) => new Date(baseNow - sec * 1000).toISOString();

test('refusing a nonexistent compute place never claims a notebook cell ran', () => {
  const principal = 'agent:codex';
  const last = { at: ago(1), method: 'kernel.run', outcome: 'rejected' };
  const connectSummary = buildConnectSummary({ now: baseNow,
    agents: [{ principal, activeConnections: 1, transport: 'mcp-stdio', currentCell: null, label: 'codex', methods: ['kernel.run'], last }],
    activity: [{ cursor: 1, principal, ...last, errorKind: 'not_found' }],
  });
  const studio = buildStudioAgents({ connectSummary });
  assert.equal(studio.items[0].action, 'Refused · kernel.run · Notebook');
  assert.equal(studio.items[0].status, 'rejected');
  assert.equal(studio.operatingItems.length, 0);
  assert.equal(connectSummary.operations[0].label, 'kernel.run · Notebook');
});

test('buildStudioAgents merges concurrent live sessions and external MCP/CLI Agents with resolved file targets', () => {
  const connectSummary = buildConnectSummary({
    now: baseNow,
    documents: [
      { id: 'doc-analyze', path: 'scripts/analyze.R' },
      { id: 'doc-notes', path: 'project-notes.md' },
    ],
    resources: [
      { id: 'res-ozone', version: 'v1', path: 'data/ozone.csv' },
    ],
    agents: [
      { principal: 'agent:claude', activeConnections: 1, label: 'claude-code', profile: 'layered-business', methods: ['document.open', 'graph.read'], expiresAt: null, ended: false, conversationId: null, client: { name: 'claude-code', version: '2.1.5' }, added: null, last: { at: ago(8), method: 'document.open', outcome: 'returned' } },
      { principal: 'agent:opencode', currentCell: { cellId: 'active', state: 'running', language: 'r', purpose: 'Count unique samples' }, label: 'opencode', profile: 'layered-business', methods: ['kernel.run'], expiresAt: null, ended: false, conversationId: null, client: { name: 'opencode', version: '1.0' }, added: null, last: { at: ago(5), method: 'kernel.run', outcome: 'returned' } },
      { principal: 'agent:codex', label: 'codex', profile: 'layered-business', methods: ['document.edit'], expiresAt: null, ended: false, conversationId: null, client: { name: 'codex', version: '0.4.0' }, added: null, last: { at: ago(10), method: 'document.edit', outcome: 'rejected' } },
      { principal: 'agent:hermes', label: 'hermes-agent', profile: 'layered-business', methods: ['graph.read'], expiresAt: null, ended: false, conversationId: null, client: { name: 'mcp', version: '1.0' }, added: null, last: null },
    ],
    externalSessions: [
      { id: 'x-agy', producer: 'antigravity', sessionId: 'agy-1', title: 'Antigravity Ozone Audit', lastAt: ago(2), observedAt: ago(1), state: 'running', turns: 1, sourceCursor: 512, omittedTurns: 0, where: 'Antigravity', open: { where: 'Antigravity' } },
    ],
    activity: [
      { cursor: 1, principal: 'agent:codex', method: 'document.edit', at: ago(10), outcome: 'rejected', errorKind: 'stale', documentId: 'doc-notes' },
      { cursor: 2, principal: 'agent:claude', method: 'document.open', at: ago(8), outcome: 'returned', documentId: 'doc-analyze' },
      { cursor: 3, principal: 'agent:opencode', method: 'kernel.run', at: ago(5), outcome: 'returned' },
    ],
  });

  const studio = buildStudioAgents({
    connectSummary,
    projectRoot: '/tmp/proj',
    runningSessions: [
      {
        conversationId: 'x-agy',
        title: 'Antigravity Ozone Audit',
        agent: 'Antigravity',
        running: true,
        external: true,
        lastAt: ago(2),
        waiting: null,
        latestAction: { verb: 'Read', target: '/tmp/proj/scripts/analyze.R', action: 'read', outcome: 'requested' },
        files: [
          { key: '1', path: 'data/ozone.csv', action: 'read', verb: 'Read', outcome: 'completed' },
          { key: '2', path: 'scripts/analyze.R', action: 'read', verb: 'Read', outcome: 'requested' },
        ],
      },
      // A second concurrent in-Rho conversation running alongside external Agents!
      {
        conversationId: 'conv-local-1',
        title: 'Fix plot scale',
        agent: 'Claude Code',
        running: true,
        external: false,
        lastAt: ago(1),
        waiting: 'Allow writing results/plot.png',
        latestAction: { verb: 'Edit', target: 'scripts/plot.R', action: 'edit', outcome: 'requested' },
        files: [
          { key: '3', path: 'scripts/plot.R', action: 'edit', verb: 'Edit', outcome: 'requested' },
        ],
      },
    ],
  });

  // Waiting-for-input session ranks first, followed by operating Agents, then rejected, then waiting.
  assert.equal(studio.waitingItem?.conversationId, 'conv-local-1');
  assert.equal(studio.operatingItems.length, 3); // local choice, native run and actual cell
  assert.deepEqual(
    studio.items.map(i => [i.name, i.status, i.action]),
    [
      ['Claude Code', 'waiting-input', 'Allow writing results/plot.png'],
      ['Antigravity', 'operating', 'Reading analyze.R'],
      ['OpenCode', 'operating', 'Count unique samples'],
      ['Codex', 'rejected', 'Refused · document.edit · project-notes.md'],
      ['Claude Code', 'idle', 'Opened analyze.R'],
      ['Hermes Agent', 'authorized', 'Authorized · waiting to connect'],
    ],
  );

  // A completed file open stays in history without a live badge beside the ongoing read.
  const presences = resolveWorkspacePresences({
    agents: studio.items,
    documents: [
      { id: 'doc-analyze', path: 'scripts/analyze.R' },
      { id: 'doc-notes', path: 'project-notes.md' },
    ],
    resources: [
      { id: 'res-ozone', version: 'v1', path: 'data/ozone.csv' },
    ],
    views: [
      { id: 'v-analyze', component: 'rho.editor', bindings: { document: { kind: 'live-document', documentId: 'doc-analyze' } } },
      { id: 'v-notes', component: 'rho.editor', bindings: { document: { kind: 'live-document', documentId: 'doc-notes' } } },
      { id: 'v-ozone', component: 'rho.table', bindings: { data: { id: 'res-ozone', version: 'v1' } } },
      { id: 'v-nb', component: 'rho.notebook', bindings: {} },
    ],
  });

  const onAnalyze = presences.filter(p => p.viewId === 'v-analyze');
  assert.deepEqual(
    onAnalyze.map(p => [p.agentName, p.verb, p.live]),
    [
      ['Antigravity', 'Reading', true],
    ],
  );

  // Finished earlier read (ozone.csv) does not leave a stale tab badge once Antigravity moved on to analyze.R.
  const onOzone = presences.filter(p => p.viewId === 'v-ozone');
  assert.deepEqual(onOzone, []);

  const onNotes = presences.filter(p => p.viewId === 'v-notes');
  assert.deepEqual(onNotes.map(p => [p.agentName, p.verb, p.warn]), [['Codex', 'Refused', true]]);

  const onNb = presences.filter(p => p.viewId === 'v-nb');
  assert.deepEqual(onNb.map(p => [p.agentName, p.verb, p.live]), [['OpenCode', 'Running', true]]);
});

test('stale external file calls and idle Agents clear out of Studio attention items and tab presences', () => {
  const connectSummary = buildConnectSummary({
    now: baseNow,
    documents: [{ id: 'doc-analyze', path: 'scripts/analyze.R' }],
    agents: [
      // Opened analyze.R 30 minutes ago, then called graph.read 4s ago -> a recent read, with no execution.
      { principal: 'agent:claude', label: 'claude-code', profile: 'layered-business', methods: ['document.open', 'graph.read'], expiresAt: null, ended: false, conversationId: null, client: { name: 'claude-code', version: '2.1.5' }, added: null, last: { at: ago(4), method: 'graph.read', outcome: 'returned' } },
      // Idle connected Agent from 10 minutes ago.
      { principal: 'agent:codex', label: 'codex', profile: 'layered-business', methods: ['document.edit'], expiresAt: null, ended: false, conversationId: null, client: { name: 'codex', version: '0.4.0' }, added: null, last: { at: ago(600), method: 'document.edit', outcome: 'rejected' } },
    ],
    activity: [
      { cursor: 1, principal: 'agent:claude', method: 'document.open', at: ago(1800), outcome: 'returned', documentId: 'doc-analyze' },
      { cursor: 2, principal: 'agent:codex', method: 'document.edit', at: ago(600), outcome: 'rejected', errorKind: 'stale', documentId: 'doc-analyze' },
      { cursor: 3, principal: 'agent:claude', method: 'graph.read', at: ago(4), outcome: 'returned' },
    ],
  });

  const studio = buildStudioAgents({ connectSummary, runningSessions: [] });
  // A graph read without a live transport does not imply ongoing work.
  assert.deepEqual(studio.attentionItems, []);

  // Neither Claude Code (30m-old open) nor Codex (10m-old refusal) sticks a ghost badge onto analyze.R!
  const presences = resolveWorkspacePresences({
    agents: studio.items,
    documents: [{ id: 'doc-analyze', path: 'scripts/analyze.R' }],
    views: [{ id: 'v-analyze', component: 'rho.editor', bindings: { document: { kind: 'live-document', documentId: 'doc-analyze' } } }],
  });
  assert.deepEqual(presences, []);
});

test('quiet project with no active Agents produces empty studio summary and zero presences', () => {
  const connectSummary = buildConnectSummary({ now: baseNow, agents: [], externalSessions: [], activity: [] });
  const studio = buildStudioAgents({ connectSummary, runningSessions: [] });
  assert.equal(studio.items.length, 0);
  assert.equal(studio.operatingItems.length, 0);
  assert.equal(studio.waitingItem, null);
  const presences = resolveWorkspacePresences({
    agents: studio.items,
    views: [{ id: 'v-1', component: 'rho.notebook', bindings: {} }],
  });
  assert.deepEqual(presences, []);
});
