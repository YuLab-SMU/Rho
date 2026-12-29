import type { Touch, WorkLayers, WorkNode } from '../work-layers.js';

export interface FileSession {
  id: string;
  title: string;
  agent: string;
  running: boolean;
  turns: WorkNode[];
  issues: WorkNode[];
}

export interface FileEvent {
  key: string;
  session: FileSession;
  node: WorkNode;
  touch: Touch;
  // Place a recorded result at its end, retaining the original path timestamp.
  at: number;
}

export interface SessionFile {
  path: string;
  sessions: FileSession[];
  events: FileEvent[];
}

// Index the existing, scoped work projection, including read-only conversations.
// Matching a path never establishes a transfer, a common version or who made a change.
export function fileSessions(layers: WorkLayers) {
  const sessions = new Map<string, FileSession>();
  for (const n of layers.nodes.values()) {
    if (n.level !== 'ask' || !n.conversationId) continue;
    const session = sessions.get(n.conversationId);
    if (session) {
      session.running ||= n.running;
      session.turns.push(n);
    } else sessions.set(n.conversationId, {
      id: n.conversationId, title: n.said || n.title, agent: n.agent ?? '', running: n.running, turns: [n], issues: [],
    });
  }
  for (const n of layers.nodes.values()) {
    if (n.level === 'step' && n.failed && n.conversationId) sessions.get(n.conversationId)?.issues.push(n);
  }
  const occurrences = new Map<string, number>();
  const files = new Map<string, { participants: Set<FileSession>; explicit: Set<FileSession>; events: FileEvent[] }>();
  for (const touch of layers.touches) {
    const node = layers.nodes.get(touch.work);
    const session = node?.conversationId && sessions.get(node.conversationId);
    if (!session || !node) continue;
    let file = files.get(touch.path);
    if (!file) {
      file = { participants: new Set(), explicit: new Set(), events: [] };
      files.set(touch.path, file);
    }
    file.participants.add(session);
    if (touch.basis !== 'observed') file.explicit.add(session);
    // Keep distinct receipts even if a step names the same path twice in a tick.
    const id = JSON.stringify([touch.path, node.id, touch.at, touch.verb, touch.basis, touch.source]);
    const n = occurrences.get(id) ?? 0;
    occurrences.set(id, n + 1);
    const at = node.level === 'step' && node.outcome !== 'requested' && node.end > touch.at ? node.end : touch.at;
    file.events.push({ key: id + n, session, node, touch, at });
  }
  // Stable sort keeps the source order for simultaneous events.
  const paths: SessionFile[] = Array.from(files, ([path, { participants, events }]) => ({
    path, sessions: [...participants].sort((a, b) => a.turns[0].start - b.turns[0].start),
    events: events.sort((a, b) => a.at - b.at),
  }));
  // Overlapping disk observations can put housekeeping files in every session.
  return paths.sort((a, b) => files.get(b.path)!.explicit.size - files.get(a.path)!.explicit.size
    || b.sessions.length - a.sessions.length || b.events.length - a.events.length || a.path.localeCompare(b.path));
}

// Only draw turns linked to this file. Two visits by one session do not
// imply continuous work in the gap, or a transfer between adjacent marks.
export function sessionTimeline(file: SessionFile) {
  const bySession = new Map<FileSession, FileEvent[]>();
  for (const event of file.events) {
    const records = bySession.get(event.session) ?? [];
    records.push(event);
    bySession.set(event.session, records);
  }
  let start = file.events[0].at, end = file.events[file.events.length - 1].at;
  const rows = file.sessions.map(session => {
    const records = bySession.get(session)!;
    const linked = new Set(records.map(e => e.node.turn).filter(Boolean));
    const turns = session.turns.filter(t => linked.has(t.turn));
    for (const t of turns) {
      start = Math.min(start, t.start);
      end = Math.max(end, t.end);
    }
    return { session, records, turns };
  });
  return { rows, start, end };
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
