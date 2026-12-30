import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  listMcpAgentSessions,
  MCP_SESSION_WHERE,
  normalizeMcpProducer,
  parseNotesSessionBody,
  readMcpAgentSession,
} from '../dist/mcp-agent-sessions.js';

const sampleNotes = `# Project notes

## Mouse KO vs WT RNA-seq DGE & GO enrichment
<!-- rho:session agent:ceaa5e02ebd68b76dea340677bdfa538 -->

### Question
Which genes change in KO vs WT in [data/raw_counts_mouseKO.csv](data/raw_counts_mouseKO.csv)?

### Data & method
Rounded counts to integers and ran DESeq2 Wald test (~ condition).

### Key results
- KO depletes immune genes (766 down) and elevates mitosis (590 up) — [results/volcano_ko_vs_wt.png](results/volcano_ko_vs_wt.png).

### Choices
- Kept ~ condition primary; verified ~ pair + condition (98.7% overlap).

### Files
- [results/volcano_ko_vs_wt.png](results/volcano_ko_vs_wt.png)
- [results/dge_explorer.rho.html](results/dge_explorer.rho.html)

### To-do
- Confirm whether replicates 1-2 and 3-4 came from separate batches.
`;

test('normalizeMcpProducer maps common external Agent labels to canonical producer slugs', () => {
  assert.equal(normalizeMcpProducer({ label: 'antigravity', client: null }), 'antigravity');
  assert.equal(normalizeMcpProducer({ label: 'antigravity', client: { name: 'rho tool' } }), 'antigravity');
  assert.equal(normalizeMcpProducer({ label: 'antigravity', client: { name: 'rho-tool' } }), 'antigravity');
  assert.equal(normalizeMcpProducer({ label: 'Claude Code', client: null }), 'claude-code');
  assert.equal(normalizeMcpProducer({ label: 'codex', client: null }), 'codex');
  assert.equal(normalizeMcpProducer({ label: 'custom-bot', client: null }), 'custom-bot');
});

test('parseNotesSessionBody extracts structured Question, Method, Choices, Key results, and file links', () => {
  const parsed = parseNotesSessionBody(sampleNotes, 'agent:ceaa5e02ebd68b76dea340677bdfa538');
  assert.ok(parsed);
  assert.equal(parsed.title, 'Mouse KO vs WT RNA-seq DGE & GO enrichment');
  assert.match(parsed.question, /raw_counts_mouseKO\.csv/);
  assert.match(parsed.dataAndMethod, /DESeq2 Wald test/);
  assert.match(parsed.choices, /98\.7% overlap/);
  assert.match(parsed.keyResults, /766 down/);
  assert.ok(parsed.linkedPaths.includes('results/volcano_ko_vs_wt.png'));
  assert.ok(parsed.linkedPaths.includes('results/dge_explorer.rho.html'));
});

test('listMcpAgentSessions & readMcpAgentSession surface connected external Agent work without exposing read-only probes', () => {
  const principalId = 'agent:ceaa5e02ebd68b76dea340677bdfa538';
  const input = {
    projectId: 'proj-1',
    principals: [
      { id: 'browser:local', kind: 'browser', projectId: 'proj-1', methods: [] },
      { id: 'agent:probe-only', kind: 'agent', label: 'probe', projectId: 'proj-1', methods: ['graph.read'] },
      { id: principalId, kind: 'agent', label: 'antigravity', projectId: 'proj-1', methods: ['kernel.run', 'notes.append', 'skills.change'] },
      { id: 'agent:already-owned', kind: 'agent', label: 'codex', projectId: 'proj-1', conversationId: 'conv-1', methods: ['kernel.run'] },
    ],
    activityEntries: [
      { cursor: 1, principal: 'agent:probe-only', method: 'graph.read', at: '2026-12-26T20:40:00Z', outcome: 'returned' },
      { cursor: 2, principal: principalId, method: 'kernel.run', at: '2026-12-26T20:48:00Z', outcome: 'returned' },
      { cursor: 3, principal: principalId, method: 'skills.change', at: '2026-12-26T20:51:00Z', outcome: 'returned' },
      { cursor: 4, principal: principalId, method: 'notes.append', at: '2026-12-26T20:52:00Z', outcome: 'returned', returnedVersion: 3 },
    ],
    kernelCells: [
      {
        cellId: 'k-d6aeae1a2c6c5f16',
        sessionId: 's-1',
        number: 1,
        by: principalId,
        language: 'r',
        code: 'dds <- DESeq(dds)\ncat("DONE\\n")',
        state: 'done',
        queuedAt: '2026-12-26T20:47:50Z',
        startedAt: '2026-12-26T20:47:51Z',
        endedAt: '2026-12-26T20:48:00Z',
        outputs: [{ kind: 'stdout', text: 'DONE' }],
        files: [
          { path: 'data/raw_counts_mouseKO.csv', how: 'read' },
          { path: 'results/volcano_ko_vs_wt.png', how: 'wrote' },
        ],
        saved: [],
        bytes: 4,
        kept: 4,
        cut: false,
        changeId: 'c-1',
      },
    ],
    notesText: sampleNotes,
    existingSessions: [],
    ownedConversationPrincipals: new Set(['agent:already-owned']),
  };

  const listed = listMcpAgentSessions(input);
  assert.equal(listed.length, 1, 'only the substantive unowned external Agent principal is surfaced');
  const summary = listed[0];
  assert.equal(summary.producer, 'antigravity');
  assert.equal(summary.where, MCP_SESSION_WHERE);
  assert.equal(summary.title, 'Mouse KO vs WT RNA-seq DGE & GO enrichment');
  assert.equal(summary.inputOwner, 'external');
  assert.equal(summary.continueWith, null);

  const read = readMcpAgentSession({ ...input, session: summary.id });
  assert.ok(read);
  assert.equal(read.turns.length, 1);
  const turn = read.turns[0];
  assert.match(turn.prompt, /Which genes change in KO vs WT/);
  assert.doesNotMatch(turn.prompt, /\[data\/raw_counts_mouseKO\.csv\]\(/, 'prompt bubble strips raw markdown link syntax');
  assert.equal(turn.messages.length, 2, 'Data & method + Choices surface as visible rationale messages');
  assert.equal(turn.tools.length, 3, 'kernel.run cell + skills.change + notes.append');
  assert.equal(turn.tools[0].id, 'k-d6aeae1a2c6c5f16');
  assert.equal(turn.tools[0].name, 'kernel.run');
  assert.equal(turn.tools[0].output, 'DONE');
  assert.ok(turn.results.some(r => r.path === 'results/volcano_ko_vs_wt.png'));
  assert.ok(turn.results.some(r => r.path === 'results/dge_explorer.rho.html'));
  assert.equal(turn.results.some(r => r.path === 'data/raw_counts_mouseKO.csv'), false, 'read-only input cited in Question must not be reported as a written result');
  assert.match(turn.reply, /766 down/);

  // Per-instance isolation (P0-4): an unrelated native session sharing the same Agent brand
  // MUST NOT suppress a distinct MCP principal's observed work.
  const alongside = listMcpAgentSessions({
    ...input,
    existingSessions: [{ id: 'x-' + 'a'.repeat(64), producer: 'antigravity', sessionId: 'native-ag-1' }],
  });
  assert.equal(alongside.length, 1, 'same-brand native session must not suppress a separate MCP principal');

  // Passive read-only buffer polling (e.g. repeated document.read) must not spawn an empty
  // conversation card, and a rejected latest call must not falsely mark a session `running`.
  const passiveOnly = listMcpAgentSessions({
    projectId: 'proj-1',
    principals: [{ id: 'agent:reader', kind: 'agent', label: 'reader', projectId: 'proj-1', methods: ['document.read'] }],
    activityEntries: [
      { cursor: 1, principal: 'agent:reader', method: 'document.read', at: '2026-12-26T20:40:00Z', outcome: 'returned', documentId: 'doc-1' },
    ],
    kernelCells: [],
    existingSessions: [],
  });
  assert.equal(passiveOnly.length, 0, 'passive document.read probe does not project an empty session');

  const nowMs = Date.parse('2026-12-26T20:40:05Z');
  const afterRefusal = listMcpAgentSessions({
    projectId: 'proj-1',
    principals: [{ id: 'agent:editor', kind: 'agent', label: 'editor', projectId: 'proj-1', methods: ['document.open', 'document.read'] }],
    activityEntries: [
      { cursor: 1, principal: 'agent:editor', method: 'document.open', at: '2026-12-26T20:40:00Z', outcome: 'returned', documentId: 'doc-1' },
      { cursor: 2, principal: 'agent:editor', method: 'document.read', at: '2026-12-26T20:40:04Z', outcome: 'rejected', errorKind: 'invalid' },
    ],
    kernelCells: [],
    existingSessions: [],
    nowMs,
  });
  assert.equal(afterRefusal.length, 1);
  assert.notEqual(afterRefusal[0].state, 'running', 'a refused latest call must not keep session state running');
});

test('each collaborator keeps their own last workspace and time across another editor’s save and a read-only reconnect', () => {
  const principal = 'agent:reviewer';
  const at = '2026-12-29T12:00:00Z';
  const later = '2026-12-29T12:01:00Z';
  const latest = '2026-12-29T12:02:00Z';
  const input = {
    projectId: 'p', principals: [{ id: principal, kind: 'agent', projectId: 'p', label: 'codex' }],
    existingSessions: [], kernelCells: [],
    compositions: [
      { compositionId: 'review', title: 'Label review', author: 'browser:local', acknowledgedAt: latest,
        collaborators: [{ principal, lastAt: later }] },
      { compositionId: 'older', title: 'Earlier', createdBy: principal, createdAt: at, author: 'browser:local', acknowledgedAt: latest },
    ],
    activityEntries: ['composition.read', 'annotation.read', 'kernel.read'].map((method, i) =>
      ({ principal, method, cursor: i + 1, at: latest, outcome: 'returned' })),
    activeConnectionPrincipals: new Set([principal]),
  };
  const [summary] = listMcpAgentSessions(input);
  assert.equal(summary.title, 'Label review');
  assert.equal(summary.lastAt, later);
  assert.equal(summary.state, 'unknown');
  assert.equal(summary.sourceCursor, 0);
  assert.equal(summary.open.where, 'MCP');
  const turn = readMcpAgentSession({ ...input, session: summary.id }).turns[0];
  assert.match(turn.reply, /No task outcome/);
  assert.equal(turn.tools.length, 0);
  const failed = readMcpAgentSession({
    ...input, session: summary.id, kernelCells: [{
      by: principal, cellId: 'failed', state: 'error', queuedAt: latest, endedAt: latest,
      code: 'stop("invalid")', outputs: [], problem: 'invalid',
    }],
  });
  assert.equal(failed.session.state, 'failed');
  assert.match(failed.turns[0].reply, /cell failed/);
});
