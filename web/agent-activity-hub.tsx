import { useContext, useEffect, useMemo, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { ConnectSummary, ExternalOperationItem } from '../src/connection-activity.js';
import { shortFileName } from '../src/connection-activity.js';
import { conversationAgentName, workAgent } from '../src/external-work.js';
import type { StudioAgentFileRef, StudioAgentsSummary } from '../src/studio-agents.js';
import type { AgentNow } from './agent-now.js';
import { money, tokens } from './agent-manage.js';
import { AgentActivity } from './agent-activity.js';
import { agentDisplayName, brandOf, ProviderMark } from './brand-marks.js';
import { customConversationTitle } from './canvas.js';
import { sessionAgent, sessionWhere, type ExternalSummary } from './external-conversations.js';
import { uiLocale, uiText } from './i18n/messages.js';
import { Icon } from './icons.js';
import { StudioToolsContext } from './studio-tools-context.js';
import './agent-activity-hub.css';

export type UnifiedSessionStatus =
  | 'waiting-input'
  | 'running'
  | 'open'
  | 'connected'
  | 'completed'
  | 'failed'
  | 'stopped'
  | 'unknown'
  | 'ended';

export type UnifiedSessionSource = 'panel' | 'external-session' | 'mcp-cli';

export interface UnifiedSessionFile {
  path: string;
  verb: string;
  live: boolean;
  outcome: StudioAgentFileRef['outcome'];
}

export interface UnifiedAgentSession {
  id: string;
  agentKey: string;
  agentName: string;
  markName: string;
  sessionNumber?: number;
  title: string;
  source: UnifiedSessionSource;
  sourceLabel: string;
  status: UnifiedSessionStatus;
  live: boolean;
  needsInput: boolean;
  waitingPrompt: string | null;
  currentAction: string | null;
  files: UnifiedSessionFile[];
  lastAt: string | null;
  conversationId: string | null;
  studioConversationId: string | null;
  canStop: boolean;
  model?: string | null;
  turns?: number;
  usage?: { used: number; size: number } | null;
  costText?: string | null;
  subagent?: boolean;
  agentRole?: string | null;
  windowCount?: number;
  methodCount?: number;
}

export interface UnifiedFeedEvent {
  id: string;
  at: string;
  agentKey: string;
  agentName: string;
  markName: string;
  sessionTitle: string;
  conversationId: string | null;
  verb: string;
  detail: string;
  filePath: string | null;
  outcome: 'live' | 'ok' | 'rejected' | 'failed' | 'unknown';
  source: 'api' | 'session';
}

const STATUS_PRIORITY: Record<UnifiedSessionStatus, number> = {
  'waiting-input': 0,
  running: 1,
  open: 2,
  connected: 3,
  failed: 4,
  unknown: 5,
  completed: 6,
  stopped: 7,
  ended: 8,
};

function agentFamilyKey(raw: string): string {
  const canonical = workAgent(raw);
  const brand = brandOf(canonical) ?? brandOf(raw);
  return brand ?? ('name:' + canonical.toLowerCase());
}

function relativeTime(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diff = Math.max(0, nowMs - ts);
  if (diff < 10_000) return uiText("just now");
  if (diff < 60_000) return uiText("{0}s ago", Math.floor(diff / 1000));
  if (diff < 3_600_000) return uiText("{0}m ago", Math.floor(diff / 60_000));
  if (diff < 86_400_000) return uiText("{0}h ago", Math.floor(diff / 3_600_000));
  return new Date(iso).toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric' });
}

function clockTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' });
}

function statusText(status: UnifiedSessionStatus, sourceLabel?: string): string {
  if (status === 'waiting-input') return uiText("Needs choice");
  if (status === 'running') return uiText("Working");
  if (status === 'open') return sourceLabel ? uiText("Open in {0}", sourceLabel) : uiText("Open elsewhere");
  if (status === 'connected') return uiText("Connected");
  if (status === 'failed') return uiText("Failed");
  if (status === 'stopped') return uiText("Stopped");
  if (status === 'unknown') return uiText("Outcome unknown");
  if (status === 'ended') return uiText("Ended");
  return uiText("Completed");
}

function summarizeLiveSessionAction(live: AgentNow | undefined): string | null {
  if (!live) return null;
  if (live.waiting) return live.waiting;
  const latestFile = live.files.at(-1);
  if (latestFile) return `${latestFile.verb} ${shortFileName(latestFile.path)}`;
  if (live.latest) {
    const parts = [live.latest.verb, live.latest.target].filter(Boolean);
    if (parts.length) return parts.join(' ');
  }
  return live.running ? uiText("Working…") : null;
}

export function buildUnifiedAgentSessions({
  projectId,
  conversations,
  externalSessions,
  runningSessions,
  studioAgents,
  connectSummary,
  notesTitles,
  localBrowser,
}: {
  projectId: string;
  conversations: NonNullable<WorkspaceSnapshot['conversations']>;
  externalSessions: readonly ExternalSummary[];
  runningSessions: readonly AgentNow[];
  studioAgents?: StudioAgentsSummary | null;
  connectSummary?: ConnectSummary | null;
  notesTitles?: ReadonlyMap<string, string>;
  localBrowser?: boolean;
}): UnifiedAgentSession[] {
  const liveByConv = new Map<string, AgentNow>();
  for (const s of runningSessions) liveByConv.set(s.conversationId, s);
  const studioByConv = new Map(
    (studioAgents?.items ?? []).filter(i => i.conversationId).map(i => [i.conversationId!, i] as const),
  );

  const sessions: UnifiedAgentSession[] = [];
  const coveredAgentKeys = new Set<string>();

  // 1. All non-trashed Rho-panel conversations (across all Agents and parallel sessions).
  for (const conv of conversations) {
    if (conv.trashedAt) continue;
    const rawAgent = conversationAgentName(conv);
    const agentName = agentDisplayName(rawAgent);
    const agentKey = agentFamilyKey(rawAgent);
    const live = liveByConv.get(conv.conversationId);
    const studioItem = studioByConv.get(conv.conversationId);
    const running = conv.state === 'running' || Boolean(live?.running);
    const needsInput = Boolean(conv.waitingPermission || live?.waiting || studioItem?.status === 'waiting-input');
    const status: UnifiedSessionStatus = needsInput
      ? 'waiting-input'
      : running
        ? 'running'
        : conv.state === 'failed'
          ? 'failed'
          : conv.state === 'stopped'
            ? 'stopped'
            : conv.state === 'unknown'
              ? 'unknown'
              : 'completed';
    const title = customConversationTitle(projectId, conv.conversationId)
      || notesTitles?.get(conv.conversationId)
      || conv.agentTitle
      || conv.title
      || uiText("Conversation");
    const files: UnifiedSessionFile[] = [];
    const seenPaths = new Set<string>();
    for (const f of [...(live?.files ?? [])].reverse()) {
      if (seenPaths.has(f.path)) continue;
      seenPaths.add(f.path);
      files.push({
        path: f.path,
        verb: f.verb,
        live: f.outcome === 'requested',
        outcome: f.outcome,
      });
    }
    for (const f of studioItem?.files ?? []) {
      if (seenPaths.has(f.path)) continue;
      seenPaths.add(f.path);
      files.push({ path: f.path, verb: f.verb, live: f.live, outcome: f.outcome });
    }
    const costText = conv.usage?.cost
      ? money(conv.usage.cost.amount, conv.usage.cost.currency)
      : typeof conv.costUsd === 'number'
        ? money(conv.costUsd)
        : null;
    sessions.push({
      id: 'panel:' + conv.conversationId,
      agentKey,
      agentName,
      markName: rawAgent,
      title,
      source: 'panel',
      sourceLabel: conv.origin?.where ? uiText("Rho Panel · from {0}", conv.origin.where) : uiText("Rho Panel"),
      status,
      live: running || needsInput,
      needsInput,
      waitingPrompt: live?.waiting ?? studioItem?.waitingPrompt ?? (conv.waitingPermission ? uiText("Waiting for permission choice") : null),
      currentAction: summarizeLiveSessionAction(live) ?? (running ? (studioItem?.action || uiText("Working…")) : null),
      files: files.slice(0, 6),
      lastAt: conv.lastAt,
      conversationId: conv.conversationId,
      studioConversationId: conv.conversationId,
      canStop: Boolean(localBrowser && running),
      model: conv.model ?? null,
      turns: conv.turns,
      usage: conv.usage ? { used: conv.usage.used, size: conv.usage.size } : null,
      costText,
    });
    if (running || needsInput) coveredAgentKeys.add(agentKey);
  }

  // 2. All external native sessions discovered in this project (excluding ones already continued in Rho).
  for (const ext of externalSessions) {
    if (ext.conversationId) continue;
    const rawAgent = sessionAgent(ext);
    const agentName = agentDisplayName(rawAgent);
    const agentKey = agentFamilyKey(rawAgent);
    const live = liveByConv.get(ext.id);
    const studioItem = studioByConv.get(ext.id);
    const running = ext.state === 'running' || Boolean(live?.running);
    const needsInput = Boolean(live?.waiting || studioItem?.status === 'waiting-input');
    const isOpen = Boolean(ext.open);
    const status: UnifiedSessionStatus = needsInput
      ? 'waiting-input'
      : running
        ? 'running'
        : isOpen
          ? 'open'
          : ext.state === 'failed'
            ? 'failed'
            : ext.state === 'stopped'
              ? 'stopped'
              : ext.state === 'unknown'
                ? 'unknown'
                : 'completed';
    const where = ext.open?.where ?? sessionWhere(ext);
    const files: UnifiedSessionFile[] = [];
    const seenPaths = new Set<string>();
    for (const f of [...(live?.files ?? [])].reverse()) {
      if (seenPaths.has(f.path)) continue;
      seenPaths.add(f.path);
      files.push({
        path: f.path,
        verb: f.verb,
        live: f.outcome === 'requested',
        outcome: f.outcome,
      });
    }
    for (const f of studioItem?.files ?? []) {
      if (seenPaths.has(f.path)) continue;
      seenPaths.add(f.path);
      files.push({ path: f.path, verb: f.verb, live: f.live, outcome: f.outcome });
    }
    sessions.push({
      id: 'ext:' + ext.id,
      agentKey,
      agentName,
      markName: rawAgent,
      title: customConversationTitle(projectId, ext.id) || notesTitles?.get(ext.id) || ext.title || where,
      source: 'external-session',
      sourceLabel: where,
      status,
      live: running || needsInput || isOpen,
      needsInput,
      waitingPrompt: live?.waiting ?? studioItem?.waitingPrompt ?? null,
      currentAction: summarizeLiveSessionAction(live) ?? (running ? (studioItem?.action || uiText("Working in {0}…", where)) : isOpen ? uiText("Open in {0}", where) : null),
      files: files.slice(0, 6),
      lastAt: ext.lastAt,
      conversationId: ext.id,
      studioConversationId: ext.id,
      canStop: false,
      subagent: Boolean(ext.subagent),
      agentRole: ext.agentRole ?? null,
    });
    coveredAgentKeys.add(agentKey);
  }

  // 3. Connected external MCP/CLI Agents that do not already have a matching native session row
  // (e.g. Antigravity, WorkBuddy, Cursor, custom CLI tools calling Rho via MCP or `rho tool`).
  for (const agent of connectSummary?.agents ?? []) {
    const hasMatchingNative = Boolean(agent.sessionId && sessions.some(s => s.conversationId === agent.sessionId));
    if (hasMatchingNative) continue;
    // If an ended grant belongs to an Agent family already represented by native/panel sessions, skip redundant noise.
    if (agent.state === 'ended' && coveredAgentKeys.has(agent.key)) continue;
    const status: UnifiedSessionStatus = agent.operating
      ? 'running'
      : agent.state === 'open'
        ? 'open'
        : agent.state === 'connected' || agent.state === 'waiting' || agent.state === 'rejected'
          ? 'connected'
          : 'ended';
    sessions.push({
      id: 'mcp:' + agent.key,
      agentKey: agent.key,
      agentName: agentDisplayName(agent.name),
      markName: agent.markName,
      title: agent.sessionTitle || uiText("{0} (MCP / CLI)", agentDisplayName(agent.name)),
      source: 'mcp-cli',
      sourceLabel: agent.where || uiText("MCP · CLI"),
      status,
      live: agent.operating || agent.state === 'connected' || agent.state === 'open',
      needsInput: false,
      waitingPrompt: null,
      currentAction: agent.detail || null,
      files: agent.recentFiles.slice(0, 6).map(f => ({
        path: f.path,
        verb: f.verb,
        live: f.live,
        outcome: f.outcome,
      })),
      lastAt: agent.lastAt,
      conversationId: agent.sessionId,
      studioConversationId: agent.sessionId,
      canStop: false,
      windowCount: agent.windowCount,
      methodCount: agent.methodCount,
    });
  }

  // Sort: needs-input -> running -> open -> connected -> failed/unknown -> completed/ended, newest first within rank.
  sessions.sort((a, b) => {
    const rankDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
    if (rankDiff !== 0) return rankDiff;
    return (b.lastAt ?? '').localeCompare(a.lastAt ?? '');
  });

  // Number multiple sessions belonging to the SAME Agent software (#1, #2, #3...) so users can tell them apart.
  const countsByAgent = new Map<string, number>();
  for (const s of sessions) countsByAgent.set(s.agentKey, (countsByAgent.get(s.agentKey) ?? 0) + 1);
  const seenByAgent = new Map<string, number>();
  for (const s of sessions) {
    if ((countsByAgent.get(s.agentKey) ?? 0) > 1) {
      const n = (seenByAgent.get(s.agentKey) ?? 0) + 1;
      seenByAgent.set(s.agentKey, n);
      s.sessionNumber = n;
    }
  }

  return sessions;
}

export function buildUnifiedFeed({
  sessions,
  operations,
}: {
  sessions: readonly UnifiedAgentSession[];
  operations: readonly ExternalOperationItem[];
}): UnifiedFeedEvent[] {
  const events: UnifiedFeedEvent[] = [];
  const seen = new Set<string>();

  // 1. Structured Rho API operations across all external & panel Agents.
  for (const op of operations) {
    const id = `op:${op.cursor}:${op.principal}:${op.method}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const linked = sessions.find(s => s.agentKey === op.agentKey && s.conversationId);
    events.push({
      id,
      at: op.at,
      agentKey: op.agentKey,
      agentName: agentDisplayName(op.agentName),
      markName: op.markName,
      sessionTitle: linked?.title ?? agentDisplayName(op.agentName),
      conversationId: linked?.conversationId ?? null,
      verb: op.label,
      detail: op.target?.label && !op.label.includes(op.target.label) ? op.target.label : op.method,
      filePath: op.target?.path ?? null,
      outcome: op.outcome === 'rejected' ? 'rejected' : op.live ? 'live' : 'ok',
      source: 'api',
    });
  }

  // 2. Active & recent session activity + touched files from all sessions.
  const apiAgents = new Set(operations.map(op => op.agentKey));
  for (const session of sessions) {
    if (!session.lastAt) continue;
    if (session.source === 'mcp-cli' && apiAgents.has(session.agentKey)) continue;
    if (session.files.length > 0) {
      for (const file of session.files.slice(0, 3)) {
        const dedup = `file:${session.agentKey}:${file.path}:${session.lastAt.slice(0, 16)}`;
        if (seen.has(dedup)) continue;
        seen.add(dedup);
        events.push({
          id: `sf:${session.id}:${file.path}`,
          at: session.lastAt,
          agentKey: session.agentKey,
          agentName: session.agentName,
          markName: session.markName,
          sessionTitle: session.title,
          conversationId: session.conversationId,
          verb: file.verb,
          detail: shortFileName(file.path),
          filePath: file.path,
          outcome: file.outcome === 'requested' ? 'live' : file.outcome === 'returned' ? 'ok' : file.outcome,
          source: 'session',
        });
      }
    } else if (session.currentAction) {
      const id = `sa:${session.id}:${session.lastAt}`;
      if (!seen.has(id)) {
        seen.add(id);
        events.push({
          id,
          at: session.lastAt,
          agentKey: session.agentKey,
          agentName: session.agentName,
          markName: session.markName,
          sessionTitle: session.title,
          conversationId: session.conversationId,
          verb: session.needsInput ? uiText("Needs choice") : statusText(session.status),
          detail: session.currentAction,
          filePath: null,
          outcome: session.live ? 'live' : session.status === 'failed' ? 'rejected' : 'ok',
          source: 'session',
        });
      }
    }
  }

  events.sort((a, b) => b.at.localeCompare(a.at));
  return events.slice(0, 120);
}

export function AgentActivityHub({
  client,
  snapshot,
}: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
}) {
  const tools = useContext(StudioToolsContext);
  const projectId = snapshot.project.id;
  const [viewMode, setViewMode] = useState<'sessions' | 'feed'>('sessions');
  const [groupByAgent, setGroupByAgent] = useState(false);
  const [agentFilter, setAgentFilter] = useState<string>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'active' | 'needs-input' | 'external'>('all');
  const [query, setQuery] = useState('');
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [stopError, setStopError] = useState('');
  const [hostOpen, setHostOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    setAgentFilter('all');
    setStatusFilter('all');
    setQuery('');
    setStopError('');
  }, [projectId]);

  const allSessions = useMemo(
    () => buildUnifiedAgentSessions({
      projectId,
      conversations: snapshot.conversations ?? [],
      externalSessions: tools?.externalSessions ?? [],
      runningSessions: tools?.runningSessions ?? [],
      studioAgents: tools?.studioAgents ?? null,
      connectSummary: tools?.connectSummary ?? null,
      notesTitles: tools?.notesTitles,
      localBrowser: tools?.remote.localBrowser,
    }),
    [
      projectId,
      snapshot.conversations,
      tools?.externalSessions,
      tools?.runningSessions,
      tools?.studioAgents,
      tools?.connectSummary,
      tools?.notesTitles,
      tools?.remote.localBrowser,
    ],
  );

  const allFeed = useMemo(
    () => buildUnifiedFeed({
      sessions: allSessions,
      operations: tools?.connectSummary?.operations ?? [],
    }),
    [allSessions, tools?.connectSummary?.operations],
  );

  // Distinct Agent software list for filter chips (shows multi-session counts per Agent software).
  const agentFamilies = useMemo(() => {
    const map = new Map<string, { key: string; name: string; markName: string; total: number; live: number }>();
    for (const s of allSessions) {
      const existing = map.get(s.agentKey);
      if (existing) {
        existing.total++;
        if (s.live) existing.live++;
      } else {
        map.set(s.agentKey, { key: s.agentKey, name: s.agentName, markName: s.markName, total: 1, live: s.live ? 1 : 0 });
      }
    }
    return [...map.values()].sort((a, b) => b.live - a.live || b.total - a.total || a.name.localeCompare(b.name));
  }, [allSessions]);

  const activeCount = useMemo(() => allSessions.filter(s => s.status === 'running' || s.status === 'waiting-input').length, [allSessions]);
  const needsChoiceCount = useMemo(() => allSessions.filter(s => s.needsInput).length, [allSessions]);
  const externalCount = useMemo(() => allSessions.filter(s => s.source !== 'panel').length, [allSessions]);

  const words = query.trim().toLowerCase().split(/\s+/).filter(Boolean);

  const filteredSessions = useMemo(() => allSessions.filter(s => {
    if (agentFilter !== 'all' && s.agentKey !== agentFilter) return false;
    if (statusFilter === 'active' && !s.live) return false;
    if (statusFilter === 'needs-input' && !s.needsInput) return false;
    if (statusFilter === 'external' && s.source === 'panel') return false;
    if (words.length) {
      const hay = [s.title, s.agentName, s.sourceLabel, s.currentAction ?? '', s.waitingPrompt ?? '', ...s.files.map(f => f.path)].join(' ').toLowerCase();
      if (!words.every(w => hay.includes(w))) return false;
    }
    return true;
  }), [allSessions, agentFilter, statusFilter, words]);

  const filteredFeed = useMemo(() => allFeed.filter(ev => {
    if (agentFilter !== 'all' && ev.agentKey !== agentFilter) return false;
    if (statusFilter === 'active' && ev.outcome !== 'live') return false;
    if (words.length) {
      const hay = [ev.agentName, ev.sessionTitle, ev.verb, ev.detail, ev.filePath ?? ''].join(' ').toLowerCase();
      if (!words.every(w => hay.includes(w))) return false;
    }
    return true;
  }), [allFeed, agentFilter, statusFilter, words]);

  const groupedSessions = useMemo(() => {
    if (!groupByAgent) return null;
    const map = new Map<string, { key: string; name: string; markName: string; items: UnifiedAgentSession[] }>();
    for (const s of filteredSessions) {
      const existing = map.get(s.agentKey);
      if (existing) existing.items.push(s);
      else map.set(s.agentKey, { key: s.agentKey, name: s.agentName, markName: s.markName, items: [s] });
    }
    return [...map.values()];
  }, [groupByAgent, filteredSessions]);

  async function stopSession(session: UnifiedAgentSession) {
    if (!session.conversationId || !session.canStop || stoppingId) return;
    setStoppingId(session.id);
    setStopError('');
    try {
      const read = await client.call('conversation.read', { projectId, conversationId: session.conversationId, limit: 5 });
      const activeTurn = [...read.turns].reverse().find(t => t.state === 'running');
      if (activeTurn) {
        await client.call('conversation.stop', { projectId, conversationId: session.conversationId, turnId: activeTurn.id });
      }
    } catch (error) {
      setStopError(error instanceof Error ? error.message : uiText("Could not stop this Agent session."));
    } finally {
      setStoppingId(null);
    }
  }

  function renderSessionCard(session: UnifiedAgentSession) {
    return (
      <article key={session.id} className={'aah-card state-' + session.status + (session.live ? ' is-live' : '')} data-agent-key={session.agentKey}>
        <div className="aah-card-head">
          <span className="aah-card-mark" aria-hidden="true">
            <ProviderMark name={session.markName} size={18} />
          </span>
          <div className="aah-card-title-col">
            <div className="aah-card-title-row">
              <strong className="aah-card-title" title={session.title}>{session.title}</strong>
              {session.sessionNumber !== undefined && (
                <span className="aah-session-num" title={uiText("Session #{0} of {1}", session.sessionNumber, session.agentName)}>
                  #{session.sessionNumber}
                </span>
              )}
              {session.subagent && (
                <span className="aah-source-pill is-subagent">{session.agentRole || uiText("Subagent")}</span>
              )}
            </div>
            <div className="aah-card-sub">
              <span className="aah-agent-name">{session.agentName}</span>
              <span className="aah-dot-sep" aria-hidden="true">·</span>
              <span className={'aah-source-pill is-' + session.source}>{session.sourceLabel}</span>
              {session.lastAt && (
                <>
                  <span className="aah-dot-sep" aria-hidden="true">·</span>
                  <span className="aah-time" title={new Date(session.lastAt).toLocaleString(uiLocale())}>
                    {relativeTime(session.lastAt, nowMs)}
                  </span>
                </>
              )}
            </div>
          </div>
          <span className={'aah-status-pill state-' + session.status}>
            {session.status === 'running' && <span className="aah-pulse" aria-hidden="true" />}
            <span>{statusText(session.status, session.source === 'external-session' ? session.sourceLabel : undefined)}</span>
          </span>
        </div>

        {session.needsInput && session.waitingPrompt && (
          <div className="aah-waiting-bar" role="status">
            <Icon name="info" size={13} />
            <span>{session.waitingPrompt}</span>
            {session.conversationId && tools && (
              <button type="button" className="aah-mini-btn is-primary" onClick={() => tools.conversation(session.conversationId!)}>
                {uiText("Respond")}
              </button>
            )}
          </div>
        )}

        {!session.needsInput && session.currentAction && (
          <p className={'aah-action-line' + (session.live ? ' is-live' : '')} title={session.currentAction}>
            <Icon name={session.live ? 'spark' : 'tool'} size={12} />
            <span>{session.currentAction}</span>
          </p>
        )}

        {session.files.length > 0 && (
          <div className="aah-files" role="list" aria-label={uiText("Recent files")}>
            {session.files.slice(0, 4).map(file => (
              <button
                key={file.path}
                type="button"
                role="listitem"
                className={'aah-file-chip' + (file.live ? ' is-live' : '') + (file.outcome === 'rejected' || file.outcome === 'failed' ? ' is-rejected' : '')}
                title={`${file.verb}: ${file.path}`}
                onClick={() => tools?.open(file.path)}
              >
                <Icon name="file" size={11} />
                <span>{shortFileName(file.path)}</span>
              </button>
            ))}
          </div>
        )}

        <div className="aah-card-foot">
          <div className="aah-meta">
            {session.model && <span className="aah-meta-item" title={session.model}>{session.model.split('/').at(-1)}</span>}
            {typeof session.turns === 'number' && session.turns > 0 && (
              <span className="aah-meta-item">{uiText("{0} turns", session.turns)}</span>
            )}
            {session.usage && session.usage.size > 0 && (
              <span className="aah-meta-item">{tokens(session.usage.used)} / {tokens(session.usage.size)}</span>
            )}
            {session.costText && <span className="aah-meta-item">{session.costText}</span>}
            {session.windowCount && session.windowCount > 1 && (
              <span className="aah-meta-item">{uiText("{0} windows", session.windowCount)}</span>
            )}
          </div>
          <div className="aah-card-actions">
            {session.canStop && (
              <button
                type="button"
                className="aah-btn is-danger"
                disabled={stoppingId === session.id}
                onClick={() => void stopSession(session)}
              >
                {stoppingId === session.id ? uiText("Stopping…") : uiText("Stop")}
              </button>
            )}
            {session.studioConversationId && tools?.openConversationStudio && (
              <button
                type="button"
                className="aah-btn"
                onClick={() => tools.openConversationStudio!(session.studioConversationId!)}
              >
                {uiText("Studio")}
              </button>
            )}
            {session.conversationId && tools ? (
              <button
                type="button"
                className={'aah-btn' + (session.live ? ' is-primary' : '')}
                onClick={() => tools.conversation(session.conversationId!)}
              >
                {session.live ? uiText("Follow") : uiText("Open chat")}
              </button>
            ) : tools?.openAgentsPage ? (
              <button
                type="button"
                className="aah-btn"
                onClick={() => tools.openAgentsPage!('agents')}
              >
                {uiText("Inspect")}
              </button>
            ) : null}
          </div>
        </div>
      </article>
    );
  }

  return (
    <section className="aah-pane" aria-label={uiText("Agent Activity")}>
      <header className="aah-header">
        <div className="aah-kpis" role="region" aria-label={uiText("Agent activity summary")}>
          <button
            type="button"
            className={'aah-kpi' + (activeCount > 0 ? ' is-live' : '') + (statusFilter === 'active' ? ' is-selected' : '')}
            onClick={() => setStatusFilter(s => s === 'active' ? 'all' : 'active')}
          >
            <strong>{activeCount}</strong>
            <span>{uiText("Active")}</span>
          </button>
          <button
            type="button"
            className={'aah-kpi' + (needsChoiceCount > 0 ? ' is-warn' : '') + (statusFilter === 'needs-input' ? ' is-selected' : '')}
            onClick={() => setStatusFilter(s => s === 'needs-input' ? 'all' : 'needs-input')}
          >
            <strong>{needsChoiceCount}</strong>
            <span>{uiText("Needs choice")}</span>
          </button>
          <button
            type="button"
            className={'aah-kpi' + (statusFilter === 'all' && agentFilter === 'all' ? ' is-selected' : '')}
            onClick={() => { setStatusFilter('all'); setAgentFilter('all'); }}
          >
            <strong>{allSessions.length}</strong>
            <span>{uiText("Sessions")}</span>
          </button>
          <div className="aah-kpi is-static">
            <strong>{agentFamilies.length}</strong>
            <span>{uiText("Agents")}</span>
          </div>
        </div>

        <div className="aah-header-actions">
          {tools?.openAgentsPage && (
            <button type="button" className="aah-btn" onClick={() => tools.openAgentsPage!('agents')}>
              <Icon name="settings" size={13} />
              <span>{uiText("Manage Agents")}</span>
            </button>
          )}
          {tools?.newConversation && (
            <button type="button" className="aah-btn is-primary" onClick={() => tools.newConversation!()}>
              <Icon name="plus" size={13} stroke={2} />
              <span>{uiText("New session")}</span>
            </button>
          )}
        </div>
      </header>

      {stopError && <p className="aah-error" role="alert">{stopError}</p>}

      <div className="aah-controls">
        <label className="aah-search">
          <Icon name="search" size={13} />
          <input
            type="search"
            value={query}
            aria-label={uiText("Search Agent sessions and activity")}
            placeholder={uiText("Search sessions, Agents, files, or actions…")}
            onChange={e => setQuery(e.target.value)}
          />
        </label>

        <div className="aah-mode-tabs" role="tablist" aria-label={uiText("Activity view mode")}>
          <button type="button" role="tab" aria-selected={viewMode === 'sessions'} className={viewMode === 'sessions' ? 'is-active' : ''} onClick={() => setViewMode('sessions')}>
            {uiText("Sessions")}
            <span className="aah-count">{filteredSessions.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={viewMode === 'feed'} className={viewMode === 'feed' ? 'is-active' : ''} onClick={() => setViewMode('feed')}>
            {uiText("Live feed")}
            <span className="aah-count">{filteredFeed.length}</span>
          </button>
        </div>

        {viewMode === 'sessions' && agentFamilies.length > 0 && (
          <button
            type="button"
            className={'aah-group-toggle' + (groupByAgent ? ' is-active' : '')}
            aria-pressed={groupByAgent}
            title={uiText("Group sessions by Agent software")}
            onClick={() => setGroupByAgent(v => !v)}
          >
            <Icon name="layers" size={12} />
            <span>{uiText("Group by Agent")}</span>
          </button>
        )}
      </div>

      {/* Agent software filter bar + status pills */}
      <div className="aah-filter-row">
        <div className="aah-agent-pills" role="group" aria-label={uiText("Filter by Agent")}>
          <button
            type="button"
            className={'aah-pill' + (agentFilter === 'all' ? ' is-active' : '')}
            onClick={() => setAgentFilter('all')}
          >
            <span>{uiText("All Agents")}</span>
            <span className="aah-pill-count">{allSessions.length}</span>
          </button>
          {agentFamilies.map(fam => (
            <button
              key={fam.key}
              type="button"
              className={'aah-pill' + (agentFilter === fam.key ? ' is-active' : '') + (fam.live > 0 ? ' is-live' : '')}
              onClick={() => setAgentFilter(cur => cur === fam.key ? 'all' : fam.key)}
            >
              <ProviderMark name={fam.markName} size={13} />
              <span>{fam.name}</span>
              <span className="aah-pill-count">{fam.total}</span>
            </button>
          ))}
        </div>

        {externalCount > 0 && (
          <div className="aah-status-pills" role="group" aria-label={uiText("Filter by session state")}>
            {(['all', 'active', 'external'] as const).map(st => (
              <button
                key={st}
                type="button"
                className={'aah-status-chip' + (statusFilter === st ? ' is-active' : '')}
                onClick={() => setStatusFilter(st)}
              >
                {st === 'all' ? uiText("All") : st === 'active' ? uiText("Active") : uiText("External ({0})", externalCount)}
              </button>
            ))}
          </div>
        )}
      </div>

      {/* Main body */}
      <div className="aah-body">
        {allSessions.length === 0 ? (
          <div className="aah-empty">
            <span className="aah-empty-icon"><Icon name="spark" size={22} /></span>
            <h3>{uiText("No Agent sessions in this project yet")}</h3>
            <p>{uiText("Start a conversation in the Agent panel or connect Claude Code, Codex, Antigravity, WorkBuddy, or OpenCode via MCP / CLI — every active session and its live actions appear here together.")}</p>
            <div className="aah-empty-actions">
              {tools?.newConversation && (
                <button type="button" className="aah-btn is-primary" onClick={() => tools.newConversation!()}>
                  <Icon name="plus" size={13} /><span>{uiText("Start a session")}</span>
                </button>
              )}
              {tools?.openAgentsPage && (
                <button type="button" className="aah-btn" onClick={() => tools.openAgentsPage!('agents')}>
                  <span>{uiText("Connect an external Agent")}</span>
                </button>
              )}
            </div>
          </div>
        ) : viewMode === 'sessions' ? (
          filteredSessions.length === 0 ? (
            <div className="aah-empty compact">
              <p>{uiText("No sessions match the current filters.")}</p>
              <button type="button" className="aah-btn" onClick={() => { setAgentFilter('all'); setStatusFilter('all'); setQuery(''); }}>
                {uiText("Reset filters")}
              </button>
            </div>
          ) : groupedSessions ? (
            <div className="aah-groups">
              {groupedSessions.map(group => (
                <section key={group.key} className="aah-group" aria-label={group.name}>
                  <header className="aah-group-head">
                    <ProviderMark name={group.markName} size={15} />
                    <strong>{group.name}</strong>
                    <span className="aah-count">{group.items.length}</span>
                  </header>
                  <div className="aah-cards">
                    {group.items.map(renderSessionCard)}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="aah-cards">
              {filteredSessions.map(renderSessionCard)}
            </div>
          )
        ) : filteredFeed.length === 0 ? (
          <div className="aah-empty compact">
            <p>{uiText("No activity events recorded yet for this filter.")}</p>
          </div>
        ) : (
          <ol className="aah-feed" aria-label={uiText("Unified Agent live activity feed")}>
            {filteredFeed.map(ev => (
              <li key={ev.id} className={'aah-feed-row is-' + ev.outcome}>
                <span className="aah-feed-time" title={new Date(ev.at).toLocaleString(uiLocale())}>{clockTime(ev.at)}</span>
                <span className="aah-feed-agent" title={ev.sessionTitle}>
                  <ProviderMark name={ev.markName} size={13} />
                  <span>{ev.agentName}</span>
                </span>
                <span className="aah-feed-body">
                  <span className="aah-feed-verb">{ev.verb}</span>
                  {ev.filePath ? (
                    <button type="button" className="aah-feed-file" title={ev.filePath} onClick={() => tools?.open(ev.filePath!)}>
                      {ev.filePath}
                    </button>
                  ) : (
                    <span className="aah-feed-detail" title={ev.detail}>{ev.detail}</span>
                  )}
                </span>
                <span className={'aah-feed-outcome is-' + ev.outcome}>
                  {ev.outcome === 'live' ? uiText("Live") : ev.outcome === 'rejected' ? uiText("Unsuccessful")
                    : ev.outcome === 'failed' ? uiText("Failed") : ev.outcome === 'unknown' ? uiText("Unknown") : uiText("OK")}
                </span>
                {ev.conversationId && tools && (
                  <button type="button" className="aah-feed-open" title={ev.sessionTitle} onClick={() => tools.conversation(ev.conversationId!)}>
                    {uiText("Chat")}
                  </button>
                )}
              </li>
            ))}
          </ol>
        )}

        <details className="aah-host-details" open={hostOpen} onToggle={e => setHostOpen(e.currentTarget.open)}>
          <summary>{uiText("Core Host native transcript stream")}</summary>
          {hostOpen && (
            <div className="aah-host-body">
              <AgentActivity
                client={client}
                projectId={projectId}
                root={snapshot.project.root}
                onOpened={(compId, viewId) => tools?.openWorkspaceView?.(compId, viewId)}
              />
            </div>
          )}
        </details>
      </div>
    </section>
  );
}
