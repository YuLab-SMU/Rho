import type { RhoClient } from '../client.js';
import type { ConversationTurn } from '../conversation-presentation.js';
import { externalWork } from '../external-work.js';
import { chapters } from '../studio-chapters.js';
import { CaptureError, captureLimits, type ReplayGranularity, type ReplayPoint } from './types.js';

export interface ReplayPlan {
  conversationId: string;
  title: string;
  granularity: ReplayGranularity;
  points: ReplayPoint[];
  omittedPoints: number;
}

export interface BuildReplayPlanOptions {
  client: Pick<RhoClient, 'call'>;
  projectId: string;
  projectRoot?: string;
  conversationId?: string;
  granularity?: ReplayGranularity;
  fromMs?: number;
  toMs?: number;
  includeFinalNow?: boolean;
  maxPoints?: number;
}

const endOfSecond = (ms: number) => Math.floor(ms / 1000) * 1000 + 999;

const holdForChapter = (kind: string) => {
  if (kind === 'answer') return 2000;
  if (kind === 'build') return 1400;
  return 1000;
};

async function readAllConversationTurns(
  client: Pick<RhoClient, 'call'>,
  projectId: string,
  conversationId: string,
  projectRoot: string,
): Promise<{ turns: ConversationTurn[]; title: string }> {
  // First try Rho-managed conversation records.
  try {
    let page = await client.call('conversation.read', { projectId, conversationId, limit: 50 }) as {
      first: number;
      conversation?: { title?: string | null };
      turns: ConversationTurn[];
    };
    let all = [...page.turns];
    while (page.first > 0 && all.length < 400) {
      page = await client.call('conversation.read', { projectId, conversationId, limit: 50, before: page.first }) as typeof page;
      all = [...page.turns, ...all];
    }
    return { turns: all, title: page.conversation?.title || conversationId };
  } catch (error) {
    // Fall back to external native sessions (Claude Code, Codex, Harness) when authorized.
    const kind = (error as { error?: { kind?: string } })?.error?.kind;
    if (kind !== 'not_found') throw error;
  }

  let page = await client.call('agent.sessions.read', { projectId, session: conversationId, limit: 50 }) as {
    first: number;
    session: { title?: string | null };
    turns: unknown[];
  };
  let collected = externalWork(page as never, { id: projectId, root: projectRoot } as never).map(g => g.turn);
  while (page.first > 0 && collected.length < 400) {
    page = await client.call('agent.sessions.read', { projectId, session: conversationId, limit: 50, before: page.first }) as typeof page;
    collected = [...externalWork(page as never, { id: projectId, root: projectRoot } as never).map(g => g.turn), ...collected];
  }
  return { turns: collected, title: page.session?.title || conversationId };
}

async function resolveConversationId(client: Pick<RhoClient, 'call'>, projectId: string, requested?: string): Promise<string> {
  if (requested) return requested;
  let unauthorizedMsg = '';
  try {
    const res = await client.call('conversation.list', { projectId }) as
      | { conversations?: Array<{ conversationId: string; trashedAt?: string | null }> }
      | Array<{ conversationId: string; trashedAt?: string | null }>;
    const listed = Array.isArray(res) ? res : (res?.conversations ?? []);
    const active = listed.filter(c => !c.trashedAt);
    if (active.length > 0) return active[0]!.conversationId;
  } catch (error) {
    const e = error as { error?: { kind?: string; message?: string }; message?: string };
    if (e?.error?.kind === 'unauthorized') unauthorizedMsg = e.error.message ?? e.message ?? '';
  }

  try {
    const external = await client.call('agent.sessions.list', { projectId });
    if (external.sessions?.[0]?.id) return external.sessions[0].id;
  } catch (error) {
    const e = error as { error?: { kind?: string; message?: string }; message?: string };
    if (e?.error?.kind === 'unauthorized' && !unauthorizedMsg) unauthorizedMsg = e.error.message ?? e.message ?? '';
  }

  if (unauthorizedMsg) {
    throw new CaptureError(
      'failed',
      `Conversation history is not authorized on this session: ${unauthorizedMsg}`,
      'Run replay from this machine against a local loopback Rho URL.',
    );
  }
  throw new CaptureError(
    'failed',
    'This project has no recorded conversations to replay.',
    'Run a conversation in Rho first, or pass --conversation ID explicitly.',
  );
}

// Pure planner helper usable directly in unit tests without live RPC calls.
export function planReplayFromTurns(
  turns: readonly ConversationTurn[],
  options: {
    conversationId: string;
    title?: string;
    projectRoot?: string;
    granularity?: ReplayGranularity;
    fromMs?: number;
    toMs?: number;
    includeFinalNow?: boolean;
    maxPoints?: number;
  },
): ReplayPlan {
  const granularity: ReplayGranularity = options.granularity ?? 'chapter';
  const maxPoints = Math.min(options.maxPoints ?? captureLimits.maxSteps, captureLimits.maxSteps);
  const bySecond = new Map<number, ReplayPoint>();

  if (granularity === 'chapter') {
    for (const turn of turns) {
      const turnChapters = chapters(turn, turn.id, options.projectRoot ?? null);
      if (turnChapters.length === 0) {
        const sent = Date.parse(turn.sentAt);
        if (Number.isFinite(sent)) {
          const at = endOfSecond(sent);
          bySecond.set(at, { name: turn.text.split('\n')[0]?.slice(0, 60) || 'Turn', at, holdMs: 1200, kind: 'work' });
        }
        continue;
      }
      for (const ch of turnChapters) {
        const raw = Number.isFinite(ch.end) ? ch.end : ch.start;
        if (!Number.isFinite(raw)) continue;
        const at = endOfSecond(raw);
        bySecond.set(at, { name: ch.title, at, holdMs: holdForChapter(ch.kind), kind: ch.kind });
      }
    }
  } else {
    for (const turn of turns) {
      const sent = Date.parse(turn.sentAt);
      if (Number.isFinite(sent)) {
        const at = endOfSecond(sent);
        if (!bySecond.has(at)) {
          bySecond.set(at, { name: turn.text.split('\n')[0]?.slice(0, 60) || 'Asked', at, holdMs: 900, kind: 'ask' });
        }
      }
      for (const step of turn.steps) {
        const raw = Date.parse(step.at);
        if (!Number.isFinite(raw)) continue;
        const at = endOfSecond(raw);
        const label = step.kind === 'tool' ? (step.title || step.operation || 'Tool step') : step.kind === 'text' ? 'Response' : step.kind;
        bySecond.set(at, { name: label.slice(0, 80), at, holdMs: step.kind === 'text' ? 1400 : 900, kind: step.kind });
      }
      if (turn.endedAt) {
        const ended = Date.parse(turn.endedAt);
        if (Number.isFinite(ended)) {
          const at = endOfSecond(ended);
          bySecond.set(at, { name: 'Answered', at, holdMs: 1800, kind: 'answer' });
        }
      }
    }
  }

  let points = [...bySecond.values()].sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  if (options.fromMs !== undefined) points = points.filter(p => p.at === null || p.at >= options.fromMs!);
  if (options.toMs !== undefined) points = points.filter(p => p.at === null || p.at <= options.toMs!);

  let omittedPoints = 0;
  const reserveFinal = options.includeFinalNow !== false && options.toMs === undefined ? 1 : 0;
  const budget = Math.max(1, maxPoints - reserveFinal);
  if (points.length > budget) {
    // Keep evenly sampled points across the whole trajectory, always preserving first and last.
    const sampled: ReplayPoint[] = [];
    for (let i = 0; i < budget; i += 1) {
      const idx = Math.round((i * (points.length - 1)) / Math.max(1, budget - 1));
      sampled.push(points[idx]!);
    }
    omittedPoints = points.length - sampled.length;
    points = sampled;
  }

  if (reserveFinal) {
    points.push({ name: 'final-now', at: null, holdMs: captureLimits.defaultEndHoldMs, kind: 'now' });
  }

  if (points.length === 0) {
    throw new CaptureError(
      'failed',
      `No replay moments matched for conversation ${options.conversationId}.`,
      'Widen --from / --to or try --granularity step.',
    );
  }

  return {
    conversationId: options.conversationId,
    title: options.title || options.conversationId,
    granularity,
    points,
    omittedPoints,
  };
}

export async function buildReplayPlan(options: BuildReplayPlanOptions): Promise<ReplayPlan> {
  const conversationId = await resolveConversationId(options.client, options.projectId, options.conversationId);
  let projectRoot = options.projectRoot ?? '';
  if (!projectRoot) {
    const list = await options.client.call('project.list', {}).catch(() => []) as Array<{ id: string; root: string }>;
    projectRoot = list.find(p => p.id === options.projectId)?.root ?? '';
  }
  const { turns, title } = await readAllConversationTurns(options.client, options.projectId, conversationId, projectRoot);
  return planReplayFromTurns(turns, {
    conversationId,
    title,
    projectRoot,
    granularity: options.granularity,
    fromMs: options.fromMs,
    toMs: options.toMs,
    includeFinalNow: options.includeFinalNow,
    maxPoints: options.maxPoints,
  });
}
