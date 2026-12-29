import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { buildWorkLayers } from '../dist/work-layers.js';
import {
  fileSessions,
  projectCoordinationLanes,
  sessionTimeline,
} from '../dist/graph/file-sessions.js';
import {
  appendCoordinationEvent,
  conditionalWriteProjectFile,
  readCoordinationEvents,
} from '../dist/graph/coordination-store.js';
import { annotations, buildAnnotationHandoffReceipt } from '../dist/operations/handlers/annotation.js';
import { conversationSend, conversationStart } from '../dist/operations/handlers/conversation.js';
import { localBrowserId } from '../dist/browser-access.js';

function emptyGraph() {
  return { nodes: [], edges: [] };
}

function makeTurnLayers(root, entries, coordinationEvents) {
  const base = buildWorkLayers(
    { turns: [], graph: emptyGraph(), project: { root }, now: 100_000 },
    coordinationEvents,
  );
  for (const item of entries) {
    base.nodes.set(item.askId, {
      id: item.askId,
      level: 'ask',
      parent: 'w',
      children: item.stepId ? [item.stepId] : [],
      title: item.title ?? item.askId,
      said: item.title ?? item.askId,
      start: item.start,
      end: item.end,
      running: false,
      steps: item.stepId ? 1 : 0,
      failed: 0,
      turn: item.turn ?? item.askId,
      conversationId: item.sessionId,
      agent: item.agent ?? 'Codex',
    });
    if (item.stepId) {
      base.nodes.set(item.stepId, {
        id: item.stepId,
        level: 'step',
        parent: item.askId,
        children: [],
        title: item.stepTitle ?? `Edited ${item.path}`,
        start: item.touchAt,
        end: item.touchAt,
        running: false,
        steps: 1,
        failed: 0,
        turn: item.turn ?? item.askId,
        conversationId: item.sessionId,
        agent: item.agent ?? 'Codex',
        outcome: 'returned',
      });
      base.touches.push({
        work: item.stepId,
        path: item.path,
        verb: item.verb ?? 'edited',
        basis: 'reported',
        at: item.touchAt,
        makes: item.makes ?? true,
      });
    }
  }
  return base;
}

test('blocked busy_held handoff to zero-turn Session A followed by Session B takeover appears with explicit arc', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-handoff-arc-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const t1 = '2026-12-29T10:00:00.000Z';
  const t2 = '2026-12-29T10:00:15.000Z';
  const t3 = Date.parse('2026-12-29T10:00:25.000Z');

  await appendCoordinationEvent(root, {
    kind: 'handoff',
    id: 'ho_blocked_a',
    at: t1,
    callerId: 'browser:local',
    sourceKind: 'conversation-continue',
    sourceRef: 'chg-1',
    path: 'handoff.md',
    targetSessionId: 'session-A',
    targetAgent: 'claude-code',
    status: 'busy_held',
    heldBy: 'Claude Desktop',
    reason: 'Claude Desktop is active in this session now.',
    noteText: 'Continue writing handoff.md summary',
  });
  await appendCoordinationEvent(root, {
    kind: 'handoff',
    id: 'ho_takeover_b',
    at: t2,
    callerId: 'browser:local',
    sourceKind: 'conversation-continue',
    sourceRef: 'ho_blocked_a',
    path: 'handoff.md',
    targetSessionId: 'session-A',
    targetAgent: 'claude-code',
    status: 'accepted',
    heldBy: 'Claude Desktop',
    reason: 'Takeover conversation started after blocked handoff.',
    reroutedToConversationId: 'session-B',
    reroutedToSessionId: 'session-B',
    reroutedToAgent: 'codex',
    noteText: 'Continue writing handoff.md summary',
  });

  const { events } = await readCoordinationEvents(root);
  assert.equal(events.length, 2);

  // Session A has ZERO turns anywhere; only Session B has a turn editing handoff.md.
  const layers = makeTurnLayers(
    root,
    [
      {
        askId: 'a:b1',
        stepId: 's:b1',
        turn: 'session-B/t1',
        sessionId: 'session-B',
        agent: 'codex',
        title: 'Take over handoff.md',
        path: 'handoff.md',
        start: Date.parse(t2),
        end: t3 + 2000,
        touchAt: t3,
      },
    ],
    events,
  );

  // Legacy default check: omitting coordinationEvents yields [].
  const legacyLayers = buildWorkLayers({ turns: [], graph: emptyGraph(), project: { root }, now: t3 });
  assert.deepEqual(legacyLayers.coordinationEvents, []);

  const files = fileSessions(layers, 'handoff.md');
  assert.equal(files.length, 1);
  const file = files[0];
  assert.equal(file.path, 'handoff.md');
  assert.deepEqual(file.sessions.map(s => s.id), ['session-A', 'session-B']);
  assert.equal(file.sessions[0].turns.length, 0);

  const blockedEv = file.events.find(e => e.session.id === 'session-A' && e.kind === 'handoff');
  assert.ok(blockedEv, 'Session A blocked handoff event is projected');
  assert.equal(blockedEv.handoffStatus, 'busy_held');
  assert.equal(blockedEv.heldBy, 'Claude Desktop');
  assert.equal(blockedEv.reroutedTo, 'session-B');
  assert.equal(blockedEv.receiptId, 'ho_blocked_a');

  const takeoverEv = file.events.find(e => e.session.id === 'session-B' && e.kind === 'handoff');
  assert.ok(takeoverEv, 'Session B takeover event is projected');
  assert.equal(takeoverEv.handoffStatus, 'accepted');

  assert.equal(file.handoffs.length, 1);
  assert.equal(file.handoffs[0].toSessionId, 'session-A');
  assert.equal(file.handoffs[0].reroutedToSessionId, 'session-B');
  assert.equal(file.handoffs[0].status, 'busy_held');
  assert.equal(file.handoffs[0].heldBy, 'Claude Desktop');

  // Verify projectCoordinationLanes for both per-file and cross-file views.
  const model = projectCoordinationLanes(layers, 'handoff.md');
  assert.equal(model.scopePath, 'handoff.md');
  assert.deepEqual(model.contestedPaths, ['handoff.md']);
  assert.deepEqual(model.lanes.map(l => l.sessionId), ['session-A', 'session-B']);
  assert.equal(model.lanes[0].synthetic, true);
  assert.equal(model.lanes[0].blockedHandoffs, 1);
  assert.equal(model.lanes[1].synthetic, false);
  assert.equal(model.lanes[1].writes, 1);
  assert.equal(model.handoffs.length, 1);
  assert.equal(model.handoffs[0].toSessionId, 'session-A');
  assert.equal(model.handoffs[0].reroutedToSessionId, 'session-B');

  const globalModel = projectCoordinationLanes(layers);
  assert.equal(globalModel.scopePath, null);
  assert.equal(globalModel.lanes.length, 2);
  assert.equal(globalModel.handoffs.length, 1);
  assert.ok(globalModel.startMs <= Date.parse(t1));
  assert.ok(globalModel.endMs >= t3 + 2000);
});

test('write-conflict (stale_digest) followed by write-accepted retry projects conflict -> edit with digest metadata', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-cas-lanes-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const first = await conditionalWriteProjectFile(root, {
    path: 'handoff.md',
    content: '# Handoff\nInitial draft\n',
    expectedDigest: 'none',
    principalId: 'agent:alpha',
    sessionId: 'sess-alpha',
    agent: 'Claude Code',
    changeId: 'w-1',
  });
  assert.equal(first.ok, true);

  const staleDigest = '0'.repeat(64);
  const conflict = await conditionalWriteProjectFile(root, {
    path: 'handoff.md',
    content: '# Handoff\nBeta stale overwrite\n',
    expectedDigest: staleDigest,
    principalId: 'agent:beta',
    sessionId: 'sess-beta',
    agent: 'Codex',
    changeId: 'w-2',
  });
  assert.equal(conflict.ok, false);
  assert.equal(conflict.reason, 'stale_digest');

  const retry = await conditionalWriteProjectFile(root, {
    path: 'handoff.md',
    content: 'Beta merged update\n',
    mode: 'append',
    expectedDigest: first.digest,
    principalId: 'agent:beta',
    sessionId: 'sess-beta',
    agent: 'Codex',
    changeId: 'w-3',
  });
  assert.equal(retry.ok, true);

  const { events } = await readCoordinationEvents(root);
  assert.equal(events.length, 3);

  // Zero prior turns in WorkLayers: both actors appear purely from CAS receipts!
  const layers = buildWorkLayers(
    { turns: [], graph: emptyGraph(), project: { root }, now: Date.now() },
    events,
  );
  const [file] = fileSessions(layers, 'handoff.md');
  assert.ok(file);
  assert.deepEqual(file.sessions.map(s => s.id).sort(), ['sess-alpha', 'sess-beta']);

  const betaEvents = file.events.filter(e => e.session.id === 'sess-beta');
  assert.deepEqual(betaEvents.map(e => e.kind), ['conflict', 'edit']);
  assert.equal(betaEvents[0].expectedDigest, staleDigest);
  assert.equal(betaEvents[0].actualDigest, first.digest);
  assert.equal(betaEvents[0].reason, 'stale_digest');
  assert.equal(betaEvents[0].receiptId, conflict.receiptId);
  assert.equal(betaEvents[1].expectedDigest, first.digest);
  assert.equal(betaEvents[1].actualDigest, retry.digest);
  assert.equal(betaEvents[1].receiptId, retry.receiptId);

  const timeline = sessionTimeline(layers, { path: 'handoff.md' });
  assert.equal(timeline.rows.length, 2);
  assert.ok(timeline.end >= timeline.start);

  const swimlane = projectCoordinationLanes(layers, 'handoff.md');
  const betaLane = swimlane.lanes.find(l => l.sessionId === 'sess-beta');
  assert.ok(betaLane);
  assert.equal(betaLane.conflicts, 1);
  assert.equal(betaLane.writes, 1);
  assert.deepEqual(betaLane.events.map(e => e.kind), ['conflict', 'edit']);

  // Verify 2-second deduplication: a matching turn edit on sess-alpha within 2s does not duplicate write-accepted.
  const firstAt = Date.parse(events[0].at);
  const layersWithTurn = makeTurnLayers(
    root,
    [
      {
        askId: 'a:alpha1',
        stepId: 's:alpha1',
        sessionId: 'sess-alpha',
        agent: 'Claude Code',
        path: 'handoff.md',
        start: firstAt - 500,
        end: firstAt + 500,
        touchAt: firstAt + 300,
      },
    ],
    events,
  );
  const [dedupedFile] = fileSessions(layersWithTurn, 'handoff.md');
  const alphaEvents = dedupedFile.events.filter(e => e.session.id === 'sess-alpha');
  assert.equal(alphaEvents.length, 1, 'write-accepted within 2s of identical turn edit is deduplicated');
  assert.equal(alphaEvents[0].receiptId, first.receiptId);
});

test('annotation expired claim -> new Agent reply produces claim_expired + reroutedTo handoff record and swimlane arc', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-note-expired-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const nowMs = Date.parse('2026-12-29T12:10:00.000Z');
  const expiredAt = '2026-12-29T12:05:00.000Z';
  const beforeThread = {
    annotationId: 'note-1',
    version: 3,
    status: 'open',
    anchor: { kind: 'document', path: 'handoff.md', documentId: 'doc1', version: 1, from: 0, to: 10 },
    messages: [
      { id: 'm1', author: 'browser:local', at: '2026-12-29T12:00:00.000Z', draft: { text: 'Verify QC thresholds in handoff.md' } },
    ],
    handoff: {
      epoch: 1,
      requestedAt: '2026-12-29T12:00:05.000Z',
      requestedBy: 'browser:local',
      targetChannel: 'external-agent',
      targetLabel: 'Agent A',
      targetPrincipal: 'agent:a',
    },
    claim: {
      principal: 'agent:a',
      label: 'Agent A',
      sessionId: 'sess-agent-a',
      claimedAt: '2026-12-29T12:01:00.000Z',
      expiresAt: expiredAt,
      ttlMs: 240_000,
    },
  };
  const afterReply = {
    ...beforeThread,
    version: 4,
    claim: null,
    messages: [
      ...beforeThread.messages,
      { id: 'm2', author: 'agent:b', at: new Date(nowMs).toISOString(), sessionId: 'sess-agent-b', draft: { text: 'QC verified by Agent B.' } },
    ],
  };

  // 1. Direct unit check of buildAnnotationHandoffReceipt
  const direct = buildAnnotationHandoffReceipt({
    method: 'annotation.reply',
    b: { annotationId: 'note-1', expectedVersion: 3, changeId: 'r-1', sessionId: 'sess-agent-b', text: 'QC verified by Agent B.' },
    before: beforeThread,
    result: afterReply,
    principal: { id: 'agent:b', label: 'Agent B' },
    nowMs,
  });
  assert.ok(direct);
  assert.equal(direct.sourceKind, 'sticky-note');
  assert.equal(direct.sourceRef, 'note-1');
  assert.equal(direct.path, 'handoff.md');
  assert.equal(direct.status, 'claim_expired');
  assert.equal(direct.targetSessionId, 'sess-agent-a');
  assert.equal(direct.targetAgent, 'Agent A');
  assert.equal(direct.reroutedToSessionId, 'sess-agent-b');
  assert.equal(direct.reroutedToAgent, 'Agent B');

  // 2. Handler integration check: annotations() persists the receipt to .rho/coordination/events.jsonl
  let threadState = structuredClone(beforeThread);
  const emitted = [];
  const fakeService = {
    emit: async (_p, type, subject) => { emitted.push({ type, subject }); },
  };
  const fakeOwner = {
    state: async () => [threadState],
    reply: async () => {
      threadState = structuredClone(afterReply);
      return threadState;
    },
  };
  await annotations.call(fakeService, {
    method: 'annotation.reply',
    principal: { id: 'agent:b', label: 'Agent B', tokenHash: 'x', methods: [] },
    b: { annotationId: 'note-1', expectedVersion: 3, changeId: 'r-1', sessionId: 'sess-agent-b', text: 'QC verified by Agent B.' },
    p: { id: 'p1', root, name: 'demo' },
    owners: { need: () => fakeOwner },
  });
  assert.equal(emitted.length, 1);

  const { events } = await readCoordinationEvents(root);
  assert.equal(events.length, 1);
  assert.equal(events[0].kind, 'handoff');
  assert.equal(events[0].status, 'claim_expired');
  assert.equal(events[0].reroutedToSessionId, 'sess-agent-b');
  assert.equal(events[0].reroutedToAgent, 'Agent B');

  // 3. Project the persisted annotation expiry + takeover into swimlane model
  const layers = buildWorkLayers(
    { turns: [], graph: emptyGraph(), project: { root }, now: nowMs },
    events,
  );
  const model = projectCoordinationLanes(layers, 'handoff.md');
  assert.deepEqual(model.lanes.map(l => l.sessionId), ['sess-agent-a', 'sess-agent-b']);
  assert.equal(model.lanes[0].blockedHandoffs, 1);
  assert.equal(model.handoffs.length, 1);
  assert.equal(model.handoffs[0].status, 'claim_expired');
  assert.equal(model.handoffs[0].toSessionId, 'sess-agent-a');
  assert.equal(model.handoffs[0].reroutedToSessionId, 'sess-agent-b');
});

test('conversationStart and conversationSend handlers record busy_held and accepted handoff receipts', async t => {
  const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'rho-conv-handoff-')));
  t.after(() => fs.rm(root, { recursive: true, force: true }));

  const busyListed = {
    id: 'opencode:ses_busy',
    sessionId: 'ses_busy',
    producer: 'opencode',
    title: 'Busy OpenCode',
    continueWith: 'acp:opencode',
    open: { where: 'OpenCode TUI' },
  };
  const idleListed = {
    id: 'opencode:ses_idle',
    sessionId: 'ses_idle',
    producer: 'opencode',
    title: 'Idle OpenCode',
    continueWith: 'acp:opencode',
    open: null,
  };
  const baseService = {
    plugins: { need: () => {} },
    agentSessions: async () => ({ sessions: [busyListed, idleListed] }),
    conversations: {
      acpBackendForProducer: async () => ({ command: { file: 'opencode', args: ['acp'] } }),
      start: async () => ({ conversation: { conversationId: 'c-started-1', client: 'acp' }, turn: { id: 't1' } }),
      send: async () => {
        const err = new Error('The Agent is still answering the previous message.');
        err.kind = 'conflict';
        throw err;
      },
    },
  };
  const p = { id: 'p1', root, name: 'demo' };
  const principal = { id: localBrowserId, kind: 'browser', tokenHash: '', methods: [] };

  // 1. conversationStart blocked on busy OpenCode session -> busy_held receipt
  await assert.rejects(
    () => conversationStart.call(baseService, {
      method: 'conversation.start',
      principal,
      p,
      b: { changeId: 'chg-busy', text: 'Continue analysis', continue: { session: busyListed.id, copy: false } },
    }),
    err => err?.kind === 'condition',
  );

  // 2. conversationStart succeeds on idle session -> accepted receipt with reroutedToConversationId
  await conversationStart.call(baseService, {
    method: 'conversation.start',
    principal,
    p,
    b: { changeId: 'chg-ok', text: 'Resume analysis', continue: { session: idleListed.id, copy: false } },
  });

  // 3. conversationSend fails with conflict in conversations.send -> busy_held receipt
  await assert.rejects(
    () => conversationSend.call(baseService, {
      method: 'conversation.send',
      principal,
      p,
      b: { conversationId: 'c-started-1', changeId: 'chg-send', text: 'Follow up' },
    }),
    err => err?.kind === 'conflict',
  );

  const { events } = await readCoordinationEvents(root);
  assert.equal(events.length, 3);
  assert.equal(events[0].status, 'busy_held');
  assert.equal(events[0].targetSessionId, 'opencode:ses_busy');
  assert.equal(events[0].heldBy, 'OpenCode TUI');
  assert.equal(events[1].status, 'accepted');
  assert.equal(events[1].targetSessionId, 'opencode:ses_idle');
  assert.equal(events[1].reroutedToConversationId, 'c-started-1');
  assert.equal(events[2].sourceKind, 'conversation-send');
  assert.equal(events[2].status, 'busy_held');
  assert.equal(events[2].targetConversationId, 'c-started-1');
});
