import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { conversationBlocks, type Activity } from '../src/conversation-presentation.js';
import { commandFiles, projectPath, type GraphTurn } from '../src/work-graph.js';
import { externalWork, workSessions } from '../src/external-work.js';

// What the Agents in this project are doing now, from the conversation records Rho keeps:
// whether turns are running, whether any waits for the person, and the files their actions
// named. These are the Agents' own reports; the bytes are read by their owners when shown.
export interface FileAction { key: string; path: string; action: 'read' | 'edit' | 'write' | 'run'; verb: string; outcome: Activity['outcome']; lines?: [number, number] }
export interface AgentNow {
  conversationId: string; title: string; agent: string; running: boolean;
  external?: boolean;
  // Reuse the turn already read for this project while the larger projection catches up.
  activeTurn?: GraphTurn;
  lastAt?: string;
  // The title of a native permission request waiting for the person, if any.
  waiting: string | null;
  // The newest action of the running turn, and every action in it that named a project file.
  latest: Activity | null; files: FileAction[];
}

export const agentName = (client?: string | null) => client === 'codex' ? 'Codex' : client === 'claude-code' ? 'Claude Code' : 'Agent';
export { commandFiles, projectPath };

const MAX_TRACKED_RUNNING = 6;

function buildAgentNow(
  session: ReturnType<typeof workSessions>[number],
  read: GraphTurn | null | undefined,
  snapshot: WorkspaceSnapshot,
): AgentNow | null {
  if (!read || read.conversationId !== session.id) return null;
  const turn = read.turn;
  const running = session.state === 'running' && turn?.state === 'running';
  const activities = turn
    ? conversationBlocks(turn, read.observation ?? null, snapshot.project.root).flatMap(block => block.kind === 'activity' ? block.activities : [])
    : [];
  const files: FileAction[] = [];
  for (const activity of activities) {
    if (activity.action === 'execute') {
      // A command names the files it works on: the script it runs, the table it prints.
      for (const path of commandFiles(activity.step.detail ?? '', snapshot.project)) {
        files.push({ key: activity.key + ':' + path, path, action: 'run', verb: uiText("Ran"), outcome: activity.outcome });
      }
      continue;
    }
    if (activity.action !== 'read' && activity.action !== 'edit' && activity.action !== 'write') continue;
    const path = projectPath(activity.location ?? activity.step.detail ?? '', snapshot.project);
    if (path) {
      const detail = activity.step.detail ?? '';
      const lineMatch = /\bL(\d+)(?:[-–](\d+))?\b/i.exec(detail) ?? /\blines?\s+(\d+)(?:\s*[-–to]+\s*(\d+))?/i.exec(detail);
      const lines: [number, number] | undefined = lineMatch
        ? [Number(lineMatch[1]), Number(lineMatch[2] ?? lineMatch[1])]
        : undefined;
      files.push({ key: activity.key, path, action: activity.action, verb: activity.verb, outcome: activity.outcome, ...(lines ? { lines } : {}) });
    }
  }
  return {
    conversationId: session.id,
    title: session.title,
    agent: session.agent,
    running,
    external: !!session.external,
    ...(running && !session.external ? { activeTurn: read } : {}),
    lastAt: session.lastAt,
    waiting: running ? turn?.permissions?.find(p => p.state === 'pending')?.title ?? null : null,
    latest: activities.at(-1) ?? null,
    files,
  };
}

export function useAgentSessionsNow(
  client: BrowserClient,
  snapshot: WorkspaceSnapshot | null,
  outside: RhoOutput<'agent.sessions.list'>['sessions'] = [],
): { primary: AgentNow | null; all: AgentNow[]; runningCount: number; pendingCount: number } {
  const list = useMemo(() => workSessions(snapshot?.conversations ?? [], outside), [snapshot?.conversations, outside]);
  // Bound turn reads, but keep a pending choice in view even after newer
  // sessions report progress. Session totals come from the existing list.
  const running = useMemo(() => list.filter(s => s.state === 'running'), [list]);
  const tracked = useMemo(() => {
    const recent = (a: typeof list[number], b: typeof list[number]) => b.lastAt.localeCompare(a.lastAt);
    if (!running.length) return [...list].sort(recent).slice(0, 1);
    return [...running].sort((a, b) => Number(!!b.owned?.waitingPermission) - Number(!!a.owned?.waitingPermission) || recent(a, b))
      .slice(0, MAX_TRACKED_RUNNING).sort(recent);
  }, [list, running]);

  const [reads, setReads] = useState<Record<string, { version: string; turn: GraphTurn | null }>>({});
  const readsRef = useRef(reads);
  readsRef.current = reads;
  const projectId = snapshot?.project.id;
  const trackedKey = tracked.map(s => `${s.id}@${s.version}`).join('|');

  useEffect(() => {
    if (!projectId || !tracked.length) {
      setReads(prev => Object.keys(prev).length ? {} : prev);
      return;
    }
    let live = true;
    for (const item of tracked) {
      const cacheKey = `${projectId}:${item.id}`;
      const cached = readsRef.current[cacheKey];
      if (cached && cached.version === String(item.version)) continue;
      const pending = item.external
        ? client.call('agent.sessions.read', { projectId, session: item.id, limit: 1 }).then(value => externalWork(value, snapshot!.project)[0] ?? null)
        : client.call('conversation.read', { projectId, conversationId: item.id, limit: 1 }).then(value => value.turns[0]
          ? { conversationId: item.id, conversationTitle: item.title, agent: item.agent, turn: value.turns[0], observation: value.observation }
          : null);
      pending.then(
        turn => {
          if (!live) return;
          setReads(prev => ({ ...prev, [cacheKey]: { version: String(item.version), turn } }));
        },
        () => undefined,
      );
    }
    return () => { live = false; };
  }, [client, projectId, trackedKey]);

  return useMemo(() => {
    if (!snapshot || !tracked.length) return { primary: null, all: [], runningCount: 0, pendingCount: 0 };
    const all: AgentNow[] = [];
    for (const item of tracked) {
      const entry = reads[`${snapshot.project.id}:${item.id}`];
      const built = buildAgentNow(item, entry?.turn, snapshot);
      if (built) all.push(built);
    }
    const pending = new Set(running.filter(s => s.owned?.waitingPermission).map(s => s.id));
    for (const session of all) if (session.waiting) pending.add(session.conversationId);
    return { primary: all[0] ?? null, all, runningCount: running.length, pendingCount: pending.size };
  }, [snapshot, tracked, reads, running]);
}

export function useAgentNow(client: BrowserClient, snapshot: WorkspaceSnapshot | null, outside: RhoOutput<'agent.sessions.list'>['sessions'] = []): AgentNow | null {
  return useAgentSessionsNow(client, snapshot, outside).primary;
}
