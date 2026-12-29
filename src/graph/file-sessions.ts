import type { Touch, WorkLayers, WorkNode } from '../work-layers.js';

export interface FileSession {
  id: string;
  title: string;
  agent: string;
  running: boolean;
  issues: WorkNode[];
}

export interface FileEvent {
  key: string;
  session: FileSession;
  node: WorkNode;
  touch: Touch;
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
    if (session) session.running ||= n.running;
    else sessions.set(n.conversationId, {
      id: n.conversationId, title: n.said || n.title, agent: n.agent ?? '', running: n.running, issues: [],
    });
  }
  for (const n of layers.nodes.values()) {
    if (n.level === 'step' && n.failed && n.conversationId) sessions.get(n.conversationId)?.issues.push(n);
  }
  const occurrences = new Map<string, number>();
  const files = new Map<string, { participants: Set<FileSession>; events: FileEvent[] }>();
  for (const touch of layers.touches) {
    const node = layers.nodes.get(touch.work);
    const session = node?.conversationId && sessions.get(node.conversationId);
    if (!session || !node) continue;
    let file = files.get(touch.path);
    if (!file) {
      file = { participants: new Set(), events: [] };
      files.set(touch.path, file);
    }
    file.participants.add(session);
    // Keep distinct receipts even if a step names the same path twice in a tick.
    const id = JSON.stringify([touch.path, node.id, touch.at, touch.verb, touch.basis, touch.source]);
    const n = occurrences.get(id) ?? 0;
    occurrences.set(id, n + 1);
    file.events.push({ key: id + n, session, node, touch });
  }
  // Stable sort keeps the source order for simultaneous events.
  const paths: SessionFile[] = Array.from(files, ([path, { participants, events }]) => ({
    path, sessions: [...participants], events: events.sort((a, b) => a.touch.at - b.touch.at),
  }));
  return paths.sort((a, b) => b.sessions.length - a.sessions.length || a.path.localeCompare(b.path));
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
