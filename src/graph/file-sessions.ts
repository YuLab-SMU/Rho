import type { Touch, WorkLayers, WorkNode } from '../work-layers.js';
import { projectNotesPath } from '../project-notes.js';
import type { CoordinationEvent, HandoffReceipt, HandoffStatus, WriteReceipt } from './coordination-store.js';

export type SessionEventKind = 'read' | 'edit' | 'run' | 'note' | 'failed' | 'conflict' | 'handoff';

export interface FileSession {
  id: string;
  title: string;
  agent: string;
  running: boolean;
  turns: WorkNode[];
  issues: WorkNode[];
}

export interface SessionEvent {
  key: string;
  kind: SessionEventKind;
  at: number;
  sessionId: string;
  agent: string;
  path?: string;
  label: string;
  node?: WorkNode;
  touch?: Touch;
  handoffStatus?: HandoffStatus;
  heldBy?: string | null;
  reroutedTo?: string | null;
  expectedDigest?: string | null;
  actualDigest?: string | null;
  receiptId?: string;
  reason?: string | null;
}

export interface FileEvent {
  key: string;
  session: FileSession;
  node: WorkNode;
  touch: Touch;
  // Place a recorded result at its end, retaining the original path timestamp.
  at: number;
  kind: SessionEventKind;
  handoffStatus?: HandoffStatus;
  heldBy?: string | null;
  reroutedTo?: string | null;
  expectedDigest?: string | null;
  actualDigest?: string | null;
  receiptId?: string;
  reason?: string | null;
}

export interface FileHandoffArc {
  id: string;
  fromSessionId: string | null;
  toSessionId: string;
  reroutedToSessionId: string | null;
  reroutedToAgent?: string | null;
  atMs: number;
  takeoverAtMs?: number;
  takeoverReceiptId?: string;
  status: HandoffStatus;
  heldBy: string | null;
  reason: string | null;
  path: string | null;
  sourceKind: HandoffReceipt['sourceKind'];
  sourceRef: string;
  targetAgent: string;
  noteText?: string | null;
}

export interface SessionFile {
  path: string;
  sessions: FileSession[];
  events: FileEvent[];
  handoffs: FileHandoffArc[];
}

export interface FileSessionsOptions {
  coordinationEvents?: readonly CoordinationEvent[];
  dedupeWriteWindowMs?: number;
}

export interface SessionTimelineRow {
  session: FileSession;
  records: FileEvent[];
  turns: WorkNode[];
}

export interface SessionTimelineResult {
  rows: SessionTimelineRow[];
  start: number;
  end: number;
  handoffs: FileHandoffArc[];
}

export interface CoordinationSpan {
  id: string;
  turn?: string;
  title: string;
  startMs: number;
  endMs: number;
  running: boolean;
  failed: number;
}

export interface CoordinationLane {
  sessionId: string;
  title: string;
  agent: string;
  running: boolean;
  synthetic: boolean;
  startMs: number;
  endMs: number;
  spans: CoordinationSpan[];
  events: SessionEvent[];
  writes: number;
  conflicts: number;
  blockedHandoffs: number;
  files: string[];
}

export interface CoordinationSwimlaneModel {
  scopePath: string | null;
  startMs: number;
  endMs: number;
  lanes: CoordinationLane[];
  events: SessionEvent[];
  handoffs: FileHandoffArc[];
  contestedPaths: string[];
}

interface MutableFileBucket {
  participants: Set<FileSession>;
  explicit: Set<FileSession>;
  events: FileEvent[];
}

function normalizeRelPath(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return cleaned || null;
}

function isBlockedHandoffStatus(status: HandoffStatus): boolean {
  return status === 'busy_held' || status === 'offline' || status === 'claim_expired' || status === 'failed';
}

function touchEventKind(node: WorkNode, touch: Touch): SessionEventKind {
  if (node.level === 'step' && node.failed > 0) return 'failed';
  if (touch.path === projectNotesPath) return 'note';
  if (touch.verb === 'ran') return 'run';
  if (touch.makes) return 'edit';
  return 'read';
}

function makeSyntheticNode(params: {
  id: string;
  session: FileSession;
  title: string;
  at: number;
  failed: boolean;
  outcome: WorkNode['outcome'];
}): WorkNode {
  return {
    id: params.id,
    level: 'step',
    parent: null,
    children: [],
    title: params.title,
    start: params.at,
    end: params.at,
    running: false,
    steps: 1,
    failed: params.failed ? 1 : 0,
    conversationId: params.session.id,
    agent: params.session.agent,
    outcome: params.outcome,
  };
}

function collectTurnSessions(layers: WorkLayers): Map<string, FileSession> {
  const sessions = new Map<string, FileSession>();
  for (const n of layers.nodes.values()) {
    if (n.level !== 'ask' || !n.conversationId) continue;
    const session = sessions.get(n.conversationId);
    if (session) {
      session.running ||= n.running;
      session.turns.push(n);
    } else {
      sessions.set(n.conversationId, {
        id: n.conversationId,
        title: n.said || n.title,
        agent: n.agent ?? '',
        running: n.running,
        turns: [n],
        issues: [],
      });
    }
  }
  for (const n of layers.nodes.values()) {
    if (n.level === 'step' && n.failed && n.conversationId) sessions.get(n.conversationId)?.issues.push(n);
  }
  return sessions;
}

function getOrCreateSession(
  sessions: Map<string, FileSession>,
  id: string,
  agent?: string | null,
  title?: string,
): FileSession {
  const existing = sessions.get(id);
  if (existing) {
    if (!existing.agent && agent) existing.agent = agent;
    return existing;
  }
  const cleanAgent = (agent ?? '').trim();
  const created: FileSession = {
    id,
    title: title || (cleanAgent && cleanAgent !== id ? `${cleanAgent} · ${id}` : id),
    agent: cleanAgent,
    running: false,
    turns: [],
    issues: [],
  };
  sessions.set(id, created);
  return created;
}

function ensureBucket(files: Map<string, MutableFileBucket>, relPath: string): MutableFileBucket {
  let bucket = files.get(relPath);
  if (!bucket) {
    bucket = { participants: new Set(), explicit: new Set(), events: [] };
    files.set(relPath, bucket);
  }
  return bucket;
}

export function cleanSessionDisplayName(rawTitle: string, agentHint?: string | null): string {
  const hint = (agentHint ?? '').trim();
  const roleFromHint = hint.includes('·') ? hint.split('·').slice(1).join('·').trim() : '';
  const cleaned = rawTitle.replace(/\s+/g, ' ').trim();
  const agentParen = /^You are Agent\s+\d+\s*\(([^)]+)\)/i.exec(cleaned);
  if (agentParen?.[1]) return agentParen[1].trim();
  const extAgent = /^You are (?:an? )?(?:external )?Agent\s+[`'"]?([A-Za-z0-9._-]{2,32})[`'"]?/i.exec(cleaned);
  if (extAgent?.[1]) return extAgent[1].trim();
  if (roleFromHint && /^You are\b/i.test(cleaned)) return roleFromHint;
  if (cleaned.length <= 44) return cleaned || roleFromHint || hint;
  return cleaned.slice(0, 42).trimEnd() + '…';
}

function extractMatchTokens(raw?: string | null): string[] {
  if (!raw) return [];
  const lower = raw.toLowerCase();
  const stop = new Set(['codex', 'claude', 'code', 'agent', 'cli', 'local', 'held', 'session', 'mcp', 'rho', 'worker']);
  return lower.split(/[^a-z0-9]+/).filter(tok => tok.length >= 4 && !stop.has(tok));
}

function correlateRealSession(
  sessions: Map<string, FileSession>,
  hint: { id?: string | null; conversationId?: string | null; agent?: string | null; atMs?: number },
): FileSession | null {
  if (hint.conversationId && sessions.has(hint.conversationId)) return sessions.get(hint.conversationId)!;
  if (hint.id && sessions.has(hint.id)) return sessions.get(hint.id)!;

  const realSessions = [...sessions.values()].filter(s => s.turns.length > 0);
  if (!realSessions.length) return null;

  // 1. Exact role phrase or token overlap against real transcript session titles.
  const rolePhrase = (hint.agent ?? '').includes('·')
    ? (hint.agent ?? '').split('·').slice(1).join('·').trim().toLowerCase()
    : '';
  if (rolePhrase.length >= 4) {
    const exactPhrase = realSessions.filter(s => s.title.toLowerCase().includes(rolePhrase));
    if (exactPhrase.length === 1) return exactPhrase[0];
  }
  const tokens = [...new Set([...extractMatchTokens(hint.agent), ...extractMatchTokens(hint.id)])];
  if (tokens.length > 0) {
    const scored = realSessions
      .map(s => {
        const hay = `${s.title} ${s.agent}`.toLowerCase();
        const hits = tokens.filter(t => hay.includes(t)).length;
        const inWindow = hint.atMs !== undefined && s.turns.some(tr => hint.atMs! >= tr.start - 2000 && hint.atMs! <= tr.end + 4000);
        return { s, hits, inWindow };
      })
      .filter(x => x.hits > 0)
      .sort((a, b) => (b.hits - a.hits) || (Number(b.inWindow) - Number(a.inWindow)));
    if (scored.length === 1 || (scored.length > 1 && (scored[0].hits > scored[1].hits || (scored[0].inWindow && !scored[1].inWindow)))) {
      return scored[0].s;
    }
  }
  return null;
}

function resolveHandoffTargetId(ev: HandoffReceipt, sessions: Map<string, FileSession>): string {
  const matched = correlateRealSession(sessions, {
    id: ev.targetSessionId,
    conversationId: ev.targetConversationId,
    agent: ev.targetAgent,
    atMs: Date.parse(ev.at),
  });
  if (matched) return matched.id;
  return ev.targetSessionId || ev.targetConversationId || `agent:${ev.targetAgent || 'unknown'}`;
}

function resolveReroutedId(ev: HandoffReceipt, sessions: Map<string, FileSession>): string | null {
  if (!ev.reroutedToSessionId && !ev.reroutedToConversationId && !ev.reroutedToAgent) return null;
  const matched = correlateRealSession(sessions, {
    id: ev.reroutedToSessionId,
    conversationId: ev.reroutedToConversationId,
    agent: ev.reroutedToAgent,
    atMs: Date.parse(ev.at),
  });
  if (matched) return matched.id;
  return ev.reroutedToSessionId || ev.reroutedToConversationId || null;
}

function resolveFromId(ev: HandoffReceipt, sessions: Map<string, FileSession>): string | null {
  if (!ev.callerId) return null;
  if (sessions.has(ev.callerId)) return ev.callerId;
  if (ev.callerId.startsWith('agent:')) return ev.callerId;
  return null;
}

function applyWriteReceipts(
  files: Map<string, MutableFileBucket>,
  sessions: Map<string, FileSession>,
  receipts: readonly WriteReceipt[],
  scopePath: string | null,
  dedupeWriteWindowMs: number,
): void {
  for (const ev of receipts) {
    const relPath = normalizeRelPath(ev.path);
    if (!relPath || (scopePath && relPath !== scopePath)) continue;
    const atMs = Date.parse(ev.at);
    if (!Number.isFinite(atMs)) continue;
    const actorId = ev.sessionId || ev.principalId;
    if (!actorId) continue;
    const matched = correlateRealSession(sessions, { id: ev.sessionId, agent: ev.agent ?? ev.principalId, atMs });
    const session = matched ?? getOrCreateSession(sessions, actorId, ev.agent);
    if (matched && ev.agent && matched.title.startsWith('You are ')) {
      matched.title = cleanSessionDisplayName(matched.title, ev.agent);
    }
    const bucket = ensureBucket(files, relPath);

    if (ev.kind === 'write-accepted') {
      const covered = bucket.events.find(
        e => e.session.id === session.id && !e.receiptId && e.touch.makes && Math.abs(e.at - atMs) <= dedupeWriteWindowMs,
      );
      if (covered) {
        covered.receiptId = ev.id;
        covered.expectedDigest = ev.expectedDigest;
        covered.actualDigest = ev.newDigest ?? ev.actualDigest;
        continue;
      }
      const node = makeSyntheticNode({
        id: 'coord:' + ev.id,
        session,
        title: `Wrote ${relPath}`,
        at: atMs,
        failed: false,
        outcome: 'returned',
      });
      const touch: Touch = { work: node.id, path: relPath, verb: 'wrote', basis: 'reported', at: atMs, makes: true };
      bucket.participants.add(session);
      bucket.explicit.add(session);
      bucket.events.push({
        key: 'coord:' + ev.id,
        session,
        node,
        touch,
        at: atMs,
        kind: 'edit',
        expectedDigest: ev.expectedDigest,
        actualDigest: ev.newDigest ?? ev.actualDigest,
        receiptId: ev.id,
        reason: ev.reason,
      });
      continue;
    }

    const node = makeSyntheticNode({
      id: 'coord:' + ev.id,
      session,
      title: `Write conflict (${ev.reason}) on ${relPath}`,
      at: atMs,
      failed: true,
      outcome: 'rejected',
    });
    if (!session.issues.some(i => i.id === node.id)) session.issues.push(node);
    const touch: Touch = { work: node.id, path: relPath, verb: 'edited', basis: 'reported', at: atMs, makes: false };
    bucket.participants.add(session);
    bucket.explicit.add(session);
    bucket.events.push({
      key: 'coord:' + ev.id,
      session,
      node,
      touch,
      at: atMs,
      kind: 'conflict',
      expectedDigest: ev.expectedDigest,
      actualDigest: ev.actualDigest,
      receiptId: ev.id,
      reason: ev.reason,
    });
  }
}

function buildHandoffArcs(
  receipts: readonly HandoffReceipt[],
  sessions: Map<string, FileSession>,
): { arcs: FileHandoffArc[]; arcByReceiptId: Map<string, FileHandoffArc> } {
  const ordered = [...receipts]
    .map(ev => ({ ev, atMs: Date.parse(ev.at) }))
    .filter(item => Number.isFinite(item.atMs))
    .sort((a, b) => a.atMs - b.atMs);
  const arcs: FileHandoffArc[] = [];
  const arcByReceiptId = new Map<string, FileHandoffArc>();

  for (const { ev, atMs } of ordered) {
    const toSessionId = resolveHandoffTargetId(ev, sessions);
    const reroutedToSessionId = resolveReroutedId(ev, sessions);
    const fromSessionId = resolveFromId(ev, sessions);
    const evPath = normalizeRelPath(ev.path);

    if (ev.status === 'accepted' && reroutedToSessionId) {
      const priorBlocked = [...arcs].reverse().find(arc =>
        isBlockedHandoffStatus(arc.status) &&
        !arc.reroutedToSessionId &&
        (arc.id === ev.sourceRef || (arc.toSessionId === toSessionId && (!evPath || !arc.path || arc.path === evPath))),
      );
      if (priorBlocked) {
        priorBlocked.reroutedToSessionId = reroutedToSessionId;
        priorBlocked.reroutedToAgent = ev.reroutedToAgent ?? null;
        priorBlocked.takeoverAtMs = atMs;
        priorBlocked.takeoverReceiptId = ev.id;
        if (!priorBlocked.path && evPath) priorBlocked.path = evPath;
        arcByReceiptId.set(ev.id, priorBlocked);
        continue;
      }
    }

    const arc: FileHandoffArc = {
      id: ev.id,
      fromSessionId,
      toSessionId,
      reroutedToSessionId,
      ...(ev.reroutedToAgent ? { reroutedToAgent: ev.reroutedToAgent } : {}),
      atMs,
      status: ev.status,
      heldBy: ev.heldBy ?? null,
      reason: ev.reason ?? null,
      path: evPath,
      sourceKind: ev.sourceKind,
      sourceRef: ev.sourceRef,
      targetAgent: ev.targetAgent,
      ...(ev.noteText ? { noteText: ev.noteText } : {}),
    };
    arcs.push(arc);
    arcByReceiptId.set(ev.id, arc);
  }
  return { arcs, arcByReceiptId };
}

function makeHandoffFileEvent(params: {
  key: string;
  session: FileSession;
  relPath: string;
  atMs: number;
  status: HandoffStatus;
  heldBy: string | null;
  reroutedTo: string | null;
  receiptId: string;
  reason: string | null;
  title: string;
}): FileEvent {
  const blocked = isBlockedHandoffStatus(params.status);
  const node = makeSyntheticNode({
    id: params.key,
    session: params.session,
    title: params.title,
    at: params.atMs,
    failed: blocked,
    outcome: blocked ? 'rejected' : 'returned',
  });
  if (blocked && !params.session.issues.some(i => i.id === node.id)) params.session.issues.push(node);
  const touch: Touch = { work: node.id, path: params.relPath, verb: 'named', basis: 'reported', at: params.atMs, makes: false };
  return {
    key: params.key,
    session: params.session,
    node,
    touch,
    at: params.atMs,
    kind: 'handoff',
    handoffStatus: params.status,
    heldBy: params.heldBy,
    reroutedTo: params.reroutedTo,
    receiptId: params.receiptId,
    reason: params.reason,
  };
}

function resolveHandoffTargetPaths(
  files: Map<string, MutableFileBucket>,
  directPath: string | null,
  scopePath: string | null,
  toSessionId: string,
  reroutedId: string | null,
): string[] {
  if (directPath) return !scopePath || directPath === scopePath ? [directPath] : [];
  const targetPaths: string[] = [];
  for (const [p, bucket] of files) {
    if (scopePath && p !== scopePath) continue;
    const memberIds = new Set([...bucket.participants].map(s => s.id));
    if (memberIds.has(toSessionId) || (reroutedId && memberIds.has(reroutedId))) targetPaths.push(p);
  }
  return targetPaths;
}

function applyHandoffReceipts(
  files: Map<string, MutableFileBucket>,
  sessions: Map<string, FileSession>,
  receipts: readonly HandoffReceipt[],
  arcByReceiptId: Map<string, FileHandoffArc>,
  scopePath: string | null,
): void {
  const ordered = [...receipts]
    .map(ev => ({ ev, atMs: Date.parse(ev.at) }))
    .filter(item => Number.isFinite(item.atMs))
    .sort((a, b) => a.atMs - b.atMs);

  for (const { ev, atMs } of ordered) {
    const arc = arcByReceiptId.get(ev.id);
    const toSessionId = resolveHandoffTargetId(ev, sessions);
    const reroutedId = resolveReroutedId(ev, sessions) ?? (arc?.reroutedToSessionId ?? null);
    const directPath = normalizeRelPath(ev.path) ?? arc?.path ?? null;
    const targetPaths = resolveHandoffTargetPaths(files, directPath, scopePath, toSessionId, reroutedId);

    for (const relPath of targetPaths) {
      const bucket = ensureBucket(files, relPath);
      const isTakeoverAccept = ev.status === 'accepted' && Boolean(reroutedId && reroutedId !== toSessionId);
      if (isTakeoverAccept && reroutedId) {
        const taker = getOrCreateSession(sessions, reroutedId, ev.reroutedToAgent ?? ev.targetAgent);
        bucket.participants.add(taker);
        bucket.explicit.add(taker);
        bucket.events.push(makeHandoffFileEvent({
          key: `coord:${ev.id}:${relPath}`,
          session: taker, relPath, atMs, status: 'accepted', heldBy: null, reroutedTo: null, receiptId: ev.id,
          reason: ev.reason ?? `Took over handoff from ${toSessionId}`, title: `Handoff accepted (${ev.sourceKind})`,
        }));
        continue;
      }

      const targetSession = getOrCreateSession(sessions, toSessionId, ev.targetAgent);
      bucket.participants.add(targetSession);
      bucket.explicit.add(targetSession);
      bucket.events.push(makeHandoffFileEvent({
        key: `coord:${ev.id}:${relPath}`,
        session: targetSession, relPath, atMs, status: ev.status, heldBy: ev.heldBy ?? null,
        reroutedTo: reroutedId && reroutedId !== toSessionId ? reroutedId : null, receiptId: ev.id,
        reason: ev.reason ?? null, title: `Handoff ${ev.status}${ev.heldBy ? ` (${ev.heldBy})` : ''}`,
      }));

      if (ev.status !== 'accepted' && ev.reroutedToSessionId && reroutedId && reroutedId !== toSessionId) {
        const taker = getOrCreateSession(sessions, reroutedId, ev.reroutedToAgent);
        bucket.participants.add(taker);
        bucket.explicit.add(taker);
        bucket.events.push(makeHandoffFileEvent({
          key: `coord:${ev.id}:takeover:${relPath}`,
          session: taker, relPath, atMs, status: 'accepted', heldBy: null, reroutedTo: null, receiptId: ev.id,
          reason: ev.reason ?? `Took over after ${ev.status}`, title: `Takeover after ${ev.status}`,
        }));
      }
    }
  }
}

function sessionOrderKey(session: FileSession, minAtBySession: Map<string, number>): number {
  return session.turns.length > 0 ? session.turns[0].start : (minAtBySession.get(session.id) ?? 0);
}

// Index the existing, scoped work projection, including read-only conversations and
// durable coordination receipts (CAS write conflicts/accepts and handoff receipts).
// Matching a path never establishes a transfer, a common version or who made a change.
export function fileSessions(
  layers: WorkLayers,
  filterPath?: string,
  options: FileSessionsOptions = {},
): SessionFile[] {
  const scopePath = normalizeRelPath(filterPath);
  const sessions = collectTurnSessions(layers);
  const occurrences = new Map<string, number>();
  const files = new Map<string, MutableFileBucket>();

  for (const touch of layers.touches) {
    if (scopePath && normalizeRelPath(touch.path) !== scopePath) continue;
    const node = layers.nodes.get(touch.work);
    const session = node?.conversationId && sessions.get(node.conversationId);
    if (!session || !node) continue;
    const file = ensureBucket(files, touch.path);
    file.participants.add(session);
    if (touch.basis !== 'observed') file.explicit.add(session);
    // Keep distinct receipts even if a step names the same path twice in a tick.
    const id = JSON.stringify([touch.path, node.id, touch.at, touch.verb, touch.basis, touch.source]);
    const n = occurrences.get(id) ?? 0;
    occurrences.set(id, n + 1);
    const at = node.level === 'step' && node.outcome !== 'requested' && node.end > touch.at ? node.end : touch.at;
    file.events.push({ key: id + n, session, node, touch, at, kind: touchEventKind(node, touch) });
  }

  const coordEvents = options.coordinationEvents ?? layers.coordinationEvents ?? [];
  const writeReceipts = coordEvents.filter((e): e is WriteReceipt => e.kind === 'write-conflict' || e.kind === 'write-accepted');
  const handoffReceipts = coordEvents.filter((e): e is HandoffReceipt => e.kind === 'handoff');
  if (writeReceipts.length > 0) {
    applyWriteReceipts(files, sessions, writeReceipts, scopePath, options.dedupeWriteWindowMs ?? 2000);
  }
  const { arcs, arcByReceiptId } = handoffReceipts.length > 0
    ? buildHandoffArcs(handoffReceipts, sessions)
    : { arcs: [] as FileHandoffArc[], arcByReceiptId: new Map<string, FileHandoffArc>() };
  if (handoffReceipts.length > 0) {
    applyHandoffReceipts(files, sessions, handoffReceipts, arcByReceiptId, scopePath);
  }

  // Stable sort keeps the source order for simultaneous events.
  const paths: SessionFile[] = Array.from(files, ([filePath, { participants, events }]) => {
    const sortedEvents = events.sort((a, b) => a.at - b.at);
    const minAtBySession = new Map<string, number>();
    for (const e of sortedEvents) {
      if (!minAtBySession.has(e.session.id)) minAtBySession.set(e.session.id, e.at);
    }
    const memberIds = new Set([...participants].map(s => s.id));
    const fileHandoffs = arcs.filter(arc =>
      arc.path === filePath || (!arc.path && (memberIds.has(arc.toSessionId) || (arc.reroutedToSessionId ? memberIds.has(arc.reroutedToSessionId) : false))),
    );
    return {
      path: filePath,
      sessions: [...participants].sort((a, b) => sessionOrderKey(a, minAtBySession) - sessionOrderKey(b, minAtBySession)),
      events: sortedEvents,
      handoffs: fileHandoffs,
    };
  });
  // Overlapping disk observations can put housekeeping files in every session.
  return paths.sort((a, b) => files.get(b.path)!.explicit.size - files.get(a.path)!.explicit.size
    || b.sessions.length - a.sessions.length || b.events.length - a.events.length || a.path.localeCompare(b.path));
}

function timelineForFile(file: SessionFile): SessionTimelineResult {
  const bySession = new Map<FileSession, FileEvent[]>();
  for (const event of file.events) {
    const records = bySession.get(event.session) ?? [];
    records.push(event);
    bySession.set(event.session, records);
  }
  let start = file.events.length > 0 ? file.events[0].at : Infinity;
  let end = file.events.length > 0 ? file.events[file.events.length - 1].at : -Infinity;
  const rows = file.sessions.map(session => {
    const records = bySession.get(session) ?? [];
    const linked = new Set(records.map(e => e.node.turn).filter(Boolean));
    const turns = session.turns.filter(t => linked.has(t.turn));
    for (const t of turns) {
      start = Math.min(start, t.start);
      end = Math.max(end, t.end);
    }
    for (const r of records) {
      start = Math.min(start, r.at);
      end = Math.max(end, r.at);
    }
    return { session, records, turns };
  });
  return {
    rows,
    start: Number.isFinite(start) ? start : 0,
    end: Number.isFinite(end) ? end : 0,
    handoffs: file.handoffs ?? [],
  };
}

// Only draw turns linked to this file. Two visits by one session do not
// imply continuous work in the gap, or a transfer between adjacent marks.
export function sessionTimeline(file: SessionFile): SessionTimelineResult;
export function sessionTimeline(layers: WorkLayers, options?: FileSessionsOptions & { path?: string }): SessionTimelineResult;
export function sessionTimeline(
  target: SessionFile | WorkLayers,
  options?: FileSessionsOptions & { path?: string },
): SessionTimelineResult {
  if ('events' in target && 'sessions' in target) return timelineForFile(target);
  const files = fileSessions(target, options?.path, options);
  if (files.length === 1) return timelineForFile(files[0]);
  const bySessionId = new Map<string, FileSession>();
  const events: FileEvent[] = [];
  const handoffById = new Map<string, FileHandoffArc>();
  for (const f of files) {
    for (const s of f.sessions) if (!bySessionId.has(s.id)) bySessionId.set(s.id, s);
    events.push(...f.events);
    for (const h of f.handoffs) handoffById.set(h.id, h);
  }
  events.sort((a, b) => a.at - b.at);
  return timelineForFile({
    path: options?.path ?? '*',
    sessions: [...bySessionId.values()],
    events,
    handoffs: [...handoffById.values()].sort((a, b) => a.atMs - b.atMs),
  });
}

function toSessionEvent(event: FileEvent, filePath?: string): SessionEvent {
  return {
    key: event.key,
    kind: event.kind,
    at: event.at,
    sessionId: event.session.id,
    agent: event.session.agent,
    ...(filePath ?? event.touch.path ? { path: filePath ?? event.touch.path } : {}),
    label: event.node.title || event.touch.verb,
    node: event.node,
    touch: event.touch,
    ...(event.handoffStatus !== undefined ? { handoffStatus: event.handoffStatus } : {}),
    ...(event.heldBy !== undefined ? { heldBy: event.heldBy } : {}),
    ...(event.reroutedTo !== undefined ? { reroutedTo: event.reroutedTo } : {}),
    ...(event.expectedDigest !== undefined ? { expectedDigest: event.expectedDigest } : {}),
    ...(event.actualDigest !== undefined ? { actualDigest: event.actualDigest } : {}),
    ...(event.receiptId !== undefined ? { receiptId: event.receiptId } : {}),
    ...(event.reason !== undefined ? { reason: event.reason } : {}),
  };
}

function collectGlobalHandoffEvents(
  receipts: readonly HandoffReceipt[],
  arcs: readonly FileHandoffArc[],
  arcByReceiptId: Map<string, FileHandoffArc>,
  sessions: Map<string, FileSession>,
  seenReceiptKeys: Set<string>,
): SessionEvent[] {
  const out: SessionEvent[] = [];
  for (const ev of receipts) {
    const arc = arcByReceiptId.get(ev.id);
    if (normalizeRelPath(ev.path) || arc?.path) continue;
    const atMs = Date.parse(ev.at);
    if (!Number.isFinite(atMs)) continue;
    const toSessionId = resolveHandoffTargetId(ev, sessions);
    const reroutedId = resolveReroutedId(ev, sessions) ?? (arc?.reroutedToSessionId ?? null);
    const isTakeoverAccept = ev.status === 'accepted' && Boolean(reroutedId && reroutedId !== toSessionId);
    const laneId = isTakeoverAccept && reroutedId ? reroutedId : toSessionId;
    const agent = isTakeoverAccept ? (ev.reroutedToAgent ?? ev.targetAgent) : ev.targetAgent;
    const key = `coord:${ev.id}:global`;
    if (seenReceiptKeys.has(`${ev.id}:${laneId}`)) continue;
    const session = getOrCreateSession(sessions, laneId, agent);
    out.push({
      key,
      kind: 'handoff',
      at: atMs,
      sessionId: session.id,
      agent: session.agent,
      label: isTakeoverAccept ? `Handoff accepted (${ev.sourceKind})` : `Handoff ${ev.status}${ev.heldBy ? ` (${ev.heldBy})` : ''}`,
      handoffStatus: isTakeoverAccept ? 'accepted' : ev.status,
      heldBy: isTakeoverAccept ? null : (ev.heldBy ?? null),
      reroutedTo: !isTakeoverAccept && reroutedId && reroutedId !== toSessionId ? reroutedId : null,
      receiptId: ev.id,
      reason: ev.reason ?? null,
    });
    if (ev.status !== 'accepted' && ev.reroutedToSessionId && reroutedId && reroutedId !== toSessionId) {
      const taker = getOrCreateSession(sessions, reroutedId, ev.reroutedToAgent);
      if (!seenReceiptKeys.has(`${ev.id}:${taker.id}`)) {
        out.push({
          key: `coord:${ev.id}:takeover:global`,
          kind: 'handoff',
          at: atMs,
          sessionId: taker.id,
          agent: taker.agent,
          label: `Takeover after ${ev.status}`,
          handoffStatus: 'accepted',
          heldBy: null,
          reroutedTo: null,
          receiptId: ev.id,
          reason: ev.reason ?? `Took over after ${ev.status}`,
        });
      }
    }
  }
  for (const arc of arcs) {
    if (!arc.path) {
      getOrCreateSession(sessions, arc.toSessionId, arc.targetAgent);
      if (arc.reroutedToSessionId) getOrCreateSession(sessions, arc.reroutedToSessionId, arc.reroutedToAgent);
    }
  }
  return out;
}

function buildCoordinationLane(
  session: FileSession,
  rawEvents: readonly SessionEvent[],
  scopePath: string | null,
): CoordinationLane {
  const events = [...rawEvents].sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  const linkedTurns = scopePath ? new Set(events.map(e => e.node?.turn).filter(Boolean)) : null;
  const rawTurns = linkedTurns ? session.turns.filter(t => linkedTurns.has(t.turn)) : session.turns;
  const spans: CoordinationSpan[] = rawTurns
    .filter(t => Number.isFinite(t.start) && Number.isFinite(t.end))
    .map(t => ({
      id: t.id,
      ...(t.turn ? { turn: t.turn } : {}),
      title: t.title,
      startMs: t.start,
      endMs: Math.max(t.start, t.end),
      running: t.running,
      failed: t.failed,
    }))
    .sort((a, b) => a.startMs - b.startMs);

  let laneStart = Infinity;
  let laneEnd = -Infinity;
  for (const sp of spans) { laneStart = Math.min(laneStart, sp.startMs); laneEnd = Math.max(laneEnd, sp.endMs); }
  for (const ev of events) { laneStart = Math.min(laneStart, ev.at); laneEnd = Math.max(laneEnd, ev.at); }
  const fileSet = new Set(events.map(e => e.path).filter((p): p is string => Boolean(p)));
  return {
    sessionId: session.id,
    title: session.title,
    agent: session.agent,
    running: session.running,
    synthetic: session.turns.length === 0,
    startMs: Number.isFinite(laneStart) ? laneStart : 0,
    endMs: Number.isFinite(laneEnd) ? laneEnd : 0,
    spans,
    events,
    writes: events.filter(e => e.kind === 'edit' || e.kind === 'note').length,
    conflicts: events.filter(e => e.kind === 'conflict').length,
    blockedHandoffs: events.filter(e => e.kind === 'handoff' && Boolean(e.handoffStatus && isBlockedHandoffStatus(e.handoffStatus))).length,
    files: [...fileSet].sort(),
  };
}

// Build the full cross-file or per-file Multi-Agent Parallel Swimlane model:
// all participating sessions on one shared clock + turn spans + edits/writes +
// CAS conflicts + explicit blocked-handoff -> takeover arcs.
export function projectCoordinationLanes(
  layers: WorkLayers,
  filterPath?: string,
  options: FileSessionsOptions = {},
): CoordinationSwimlaneModel {
  const scopePath = normalizeRelPath(filterPath);
  const coordEvents = options.coordinationEvents ?? layers.coordinationEvents ?? [];
  const files = fileSessions(layers, scopePath ?? undefined, options);
  const sessions = collectTurnSessions(layers);
  const laneEvents = new Map<string, SessionEvent[]>();
  const seenReceiptOnLane = new Set<string>();
  const allEvents: SessionEvent[] = [];
  const contestedPaths: string[] = [];

  for (const file of files) {
    const hasConflictOrBlock = file.events.some(e => e.kind === 'conflict' || (e.kind === 'handoff' && e.handoffStatus && isBlockedHandoffStatus(e.handoffStatus)));
    if (file.sessions.length >= 2 || hasConflictOrBlock) contestedPaths.push(file.path);
    for (const s of file.sessions) if (!sessions.has(s.id)) sessions.set(s.id, s);
    for (const ev of file.events) {
      const se = toSessionEvent(ev, file.path);
      allEvents.push(se);
      const list = laneEvents.get(se.sessionId) ?? [];
      list.push(se);
      laneEvents.set(se.sessionId, list);
      if (se.receiptId) seenReceiptOnLane.add(`${se.receiptId}:${se.sessionId}`);
    }
  }

  let handoffs: FileHandoffArc[];
  if (scopePath) {
    handoffs = files.flatMap(f => f.handoffs);
  } else {
    const handoffReceipts = coordEvents.filter((e): e is HandoffReceipt => e.kind === 'handoff');
    const built = buildHandoffArcs(handoffReceipts, sessions);
    handoffs = built.arcs;
    for (const ge of collectGlobalHandoffEvents(handoffReceipts, built.arcs, built.arcByReceiptId, sessions, seenReceiptOnLane)) {
      allEvents.push(ge);
      const list = laneEvents.get(ge.sessionId) ?? [];
      list.push(ge);
      laneEvents.set(ge.sessionId, list);
    }
  }

  allEvents.sort((a, b) => a.at - b.at || a.key.localeCompare(b.key));
  handoffs = [...handoffs].sort((a, b) => a.atMs - b.atMs || a.id.localeCompare(b.id));

  const includedSessions = scopePath
    ? [...new Map(files.flatMap(f => f.sessions).map(s => [s.id, s])).values()]
    : [...sessions.values()].filter(s => s.turns.length > 0 || (laneEvents.get(s.id)?.length ?? 0) > 0);

  let globalStart = Infinity;
  let globalEnd = -Infinity;
  const lanes = includedSessions.map(session => {
    const lane = buildCoordinationLane(session, laneEvents.get(session.id) ?? [], scopePath);
    if (lane.spans.length > 0 || lane.events.length > 0) {
      globalStart = Math.min(globalStart, lane.startMs);
      globalEnd = Math.max(globalEnd, lane.endMs);
    }
    return lane;
  });

  for (const h of handoffs) {
    if (Number.isFinite(h.atMs)) { globalStart = Math.min(globalStart, h.atMs); globalEnd = Math.max(globalEnd, h.atMs); }
    if (h.takeoverAtMs && Number.isFinite(h.takeoverAtMs)) globalEnd = Math.max(globalEnd, h.takeoverAtMs);
  }
  lanes.sort((a, b) => a.startMs - b.startMs || a.sessionId.localeCompare(b.sessionId));

  return {
    scopePath,
    startMs: Number.isFinite(globalStart) ? globalStart : 0,
    endMs: Number.isFinite(globalEnd) ? globalEnd : 0,
    lanes,
    events: allEvents,
    handoffs,
    contestedPaths: [...new Set(contestedPaths)].sort(),
  };
}

// Each marker is anchored to its first event. Group against that anchor, not
// the previous event, so a busy lane cannot collapse into one long chain.
export function groupMarkers(records: FileEvent[], minGap: number) {
  const groups: FileEvent[][] = [];
  for (const e of records) {
    const group = groups.at(-1);
    if (group && e.at - group[0].at < minGap) group.push(e);
    else groups.push([e]);
  }
  return groups;
}

// Stay in the recorded order of one turn. Matching tool names say nothing about
// arguments, intent, or whether a later call resolved an earlier failure.
export function adjacentToolCalls(layers: WorkLayers, node: WorkNode) {
  const tool = node.record?.tool;
  if (!tool || !node.turn || !node.conversationId) return {};
  let previous: WorkNode | undefined;
  let seen = false;
  for (const entry of layers.nodes.values()) {
    if (entry.level !== 'step' || entry.turn !== node.turn || entry.conversationId !== node.conversationId || entry.record?.tool !== tool) continue;
    if (entry.id === node.id) seen = true;
    else if (seen) return { previous, next: entry };
    else previous = entry;
  }
  return seen ? { previous } : {};
}
