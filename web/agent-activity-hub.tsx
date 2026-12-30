import { useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { ConnectSummary, ExternalOperationItem } from '../src/connection-activity.js';
import { shortFileName } from '../src/connection-activity.js';
import { conversationAgentName, workAgent } from '../src/external-work.js';
import type { StudioAgentFileRef, StudioAgentsSummary } from '../src/studio-agents.js';
import type { AgentNow } from './agent-now.js';
import { money, tokens } from './agent-manage.js';
import { AgentActivity } from './agent-activity.js';
import { AgentStateDot, type AgentGlyphState } from './agent-state-dot.js';
import { agentDisplayName, brandOf, ProviderMark } from './brand-marks.js';
import { compositionName, customConversationTitle } from './canvas.js';
import { sessionAgent, sessionWhere, type ExternalSummary } from './external-conversations.js';
import { uiLocale, uiText } from './i18n/messages.js';
import { getLanguage } from './i18n/index.js';
import { Icon } from './icons.js';
import { StudioToolsContext } from './studio-tools-context.js';
import './agent-activity-hub.css';

export type UnifiedSessionStatus =
  | 'waiting-input'
  | 'running'
  | 'open'
  | 'idle'
  | 'connected'
  | 'authorized'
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
  participantKey?: string;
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
  activeWorkspaceId?: string | null;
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
  technical?: boolean;
}

const STATUS_PRIORITY: Record<UnifiedSessionStatus, number> = {
  'waiting-input': 0,
  running: 1,
  open: 2,
  idle: 3,
  connected: 4,
  failed: 5,
  unknown: 6,
  authorized: 7,
  completed: 8,
  stopped: 9,
  ended: 10,
};

function agentFamilyKey(raw: string): string {
  const canonical = workAgent(raw);
  const brand = brandOf(canonical) ?? brandOf(raw);
  return brand ?? ('name:' + canonical.toLowerCase());
}

function shortRelativeTime(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return '';
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  const diff = Math.max(0, nowMs - ts);
  if (diff < 30_000) return uiText("now");
  if (diff < 60_000) return `${Math.floor(diff / 1000)}s`;
  if (diff < 3_600_000) return `${Math.floor(diff / 60_000)}m`;
  if (diff < 86_400_000) return `${Math.floor(diff / 3_600_000)}h`;
  return new Date(iso).toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric' });
}

function clockTime(iso: string): string {
  const ts = Date.parse(iso);
  if (!Number.isFinite(ts)) return '';
  return new Date(ts).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
}

function statusText(status: UnifiedSessionStatus, sourceLabel?: string): string {
  if (status === 'waiting-input') return uiText("Needs choice");
  if (status === 'running') return uiText("Working");
  if (status === 'open') return sourceLabel ? uiText("Open in {0}", sourceLabel) : uiText("Open elsewhere");
  if (status === 'idle') return uiText("Idle");
  if (status === 'connected') return uiText("Connected");
  if (status === 'authorized') return uiText("Authorized");
  if (status === 'failed') return uiText("Failed");
  if (status === 'stopped') return uiText("Stopped");
  if (status === 'unknown') return uiText("Status unknown");
  if (status === 'ended') return uiText("Disconnected");
  return uiText("Completed");
}

function glyphStateOf(status: UnifiedSessionStatus): AgentGlyphState {
  if (status === 'waiting-input') return 'waiting';
  if (status === 'running') return 'working';
  if (status === 'open' || status === 'idle') return 'idle';
  if (status === 'connected') return 'connected';
  if (status === 'failed') return 'failed';
  if (status === 'unknown') return 'unknown';
  if (status === 'stopped') return 'stopped';
  if (status === 'ended' || status === 'authorized') return 'disconnected';
  return 'done';
}

function feedOutcomeGlyph(outcome: UnifiedFeedEvent['outcome']): AgentGlyphState {
  if (outcome === 'live') return 'working';
  if (outcome === 'rejected' || outcome === 'failed') return 'failed';
  if (outcome === 'unknown') return 'unknown';
  return 'done';
}

function cleanActionPreview(raw: string | null): string | null {
  if (!raw) return null;
  const trimmed = raw
    .replace(/^Used\s+/i, '')
    .replace(/\s*·\s*[a-z]+(?:\.[a-z0-9_-]+)+(?:\s*·\s*v\d+)?$/i, '')
    .trim();
  return trimmed || null;
}

function isRawRpcName(text: string): boolean {
  return /^[a-z]+(?:\.[a-z0-9_-]+)+$/i.test(text.trim());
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
      files.push({ path: f.path, verb: f.verb, live: f.outcome === 'requested', outcome: f.outcome });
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
  }

  for (const ext of externalSessions) {
    if (ext.conversationId) continue;
    const rawAgent = sessionAgent(ext);
    const participant = connectSummary?.agents.find(a => a.sessionId === ext.id && a.principals.length);
    const agentName = participant?.name ?? agentDisplayName(rawAgent);
    const agentKey = participant?.familyKey ?? agentFamilyKey(rawAgent);
    const live = liveByConv.get(ext.id);
    const studioItem = studioByConv.get(ext.id);
    const running = participant?.operating ?? (ext.state === 'running' || Boolean(live?.running));
    const needsInput = Boolean(live?.waiting || studioItem?.status === 'waiting-input');
    const isOpen = participant?.online ?? Boolean(ext.open);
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
      files.push({ path: f.path, verb: f.verb, live: f.outcome === 'requested', outcome: f.outcome });
    }
    for (const f of studioItem?.files ?? []) {
      if (seenPaths.has(f.path)) continue;
      seenPaths.add(f.path);
      files.push({ path: f.path, verb: f.verb, live: f.live, outcome: f.outcome });
    }
    const rawTitle = customConversationTitle(projectId, ext.id) || notesTitles?.get(ext.id) || ext.title || where;
    sessions.push({
      id: 'ext:' + ext.id,
      participantKey: participant?.key,
      windowCount: participant?.windowCount,
      agentKey,
      agentName,
      markName: rawAgent,
      title: rawTitle.replace(/\s*\(MCP\)$/i, '').trim() || rawTitle,
      source: 'external-session',
      sourceLabel: where,
      status,
      live: running || needsInput || isOpen,
      needsInput,
      waitingPrompt: live?.waiting ?? studioItem?.waitingPrompt ?? null,
      currentAction: participant?.taskSummary ?? summarizeLiveSessionAction(live) ?? (running ? (studioItem?.action || uiText("Working in {0}…", where)) : isOpen ? uiText("Open in {0}", where) : null),
      files: files.slice(0, 6),
      lastAt: ext.lastAt,
      conversationId: ext.id,
      studioConversationId: ext.id,
      activeWorkspaceId: participant?.activeWorkspaceId ?? studioItem?.activeWorkspaceId ?? null,
      canStop: false,
      subagent: Boolean(ext.subagent),
      agentRole: ext.agentRole ?? null,
    });
  }

  for (const agent of connectSummary?.agents ?? []) {
    const hasMatchingNative = Boolean(agent.sessionId && sessions.some(s => s.conversationId === agent.sessionId));
    if (hasMatchingNative) continue;
    const status: UnifiedSessionStatus = agent.state === 'working'
      ? 'running'
      : agent.state === 'idle'
        ? (agent.where ? 'open' : 'idle')
        : agent.state === 'connected'
          ? 'connected'
          : agent.state === 'authorized'
            ? 'authorized'
            : agent.state === 'unknown'
              ? 'unknown'
              : 'ended';
    const viaLabel = agent.where
      ? agent.where
      : agent.transport === 'mcp-stdio'
        ? 'MCP'
        : agent.transport === 'cli-oneshot'
          ? 'CLI · rho tool'
          : uiText("MCP · CLI");
    const rawTitle = agent.taskSummary || agent.sessionTitle || agent.name;
    sessions.push({
      id: 'mcp:' + agent.key,
      participantKey: agent.key,
      agentKey: agent.familyKey,
      agentName: agent.name,
      markName: agent.markName,
      title: rawTitle.replace(/\s*\(MCP\)$/i, '').trim() || rawTitle,
      source: 'mcp-cli',
      sourceLabel: viaLabel,
      status,
      live: agent.online || agent.operating,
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
      activeWorkspaceId: agent.activeWorkspaceId,
      canStop: false,
      windowCount: agent.windowCount,
      methodCount: agent.methodCount,
    });
  }

  sessions.sort((a, b) => {
    const rankDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
    if (rankDiff !== 0) return rankDiff;
    return (b.lastAt ?? '').localeCompare(a.lastAt ?? '');
  });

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

  for (const op of operations) {
    const id = `op:${op.cursor}:${op.principal}:${op.method}`;
    if (seen.has(id)) continue;
    seen.add(id);
    const linked = sessions.find(s => s.participantKey === op.agentKey);
    events.push({
      id,
      at: op.at,
      agentKey: linked?.agentKey ?? op.familyKey,
      agentName: op.agentName,
      markName: op.markName,
      sessionTitle: linked?.title ?? op.agentName,
      conversationId: linked?.conversationId ?? null,
      verb: op.label,
      detail: op.target?.label && !op.label.includes(op.target.label) ? op.target.label : op.method,
      filePath: op.target?.path ?? null,
      outcome: op.outcome === 'rejected' ? 'rejected' : 'ok',
      source: 'api',
      technical: op.technical,
    });
  }

  const apiAgents = new Set(operations.map(op => op.agentKey));
  for (const session of sessions) {
    if (!session.lastAt) continue;
    if (session.participantKey && apiAgents.has(session.participantKey)) continue;
    if (session.files.length > 0) {
      for (const file of session.files.slice(0, 3)) {
        const dedup = `file:${session.id}:${file.path}:${session.lastAt.slice(0, 16)}`;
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
      const cleanedAction = cleanActionPreview(session.currentAction);
      if (!cleanedAction) continue;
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
          verb: session.needsInput ? uiText("Needs choice") : cleanedAction,
          detail: session.needsInput ? cleanedAction : '',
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

interface SessionThreadRowProps {
  session: UnifiedAgentSession;
  workspaceLabel: string | null;
  nowMs: number;
  stopping: boolean;
  onStop: () => void;
  onOpenPrimary: () => void;
  onOpenWorkspace?: () => void;
  onOpenStudio?: () => void;
  onOpenChat?: () => void;
  onOpenFile?: (path: string) => void;
}

function SessionThreadRow({
  session, workspaceLabel, nowMs, stopping, onStop,
  onOpenPrimary, onOpenWorkspace, onOpenStudio, onOpenChat, onOpenFile,
}: SessionThreadRowProps) {
  const glyph = glyphStateOf(session.status);
  const label = statusText(session.status, session.source === 'external-session' ? session.sourceLabel : undefined);
  const actionPreview = session.needsInput
    ? (session.waitingPrompt || uiText("Waiting for permission choice"))
    : cleanActionPreview(session.currentAction);
  const shortModel = session.model ? session.model.split('/').at(-1) : null;
  const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');
  const redundantAgent = norm(session.title).includes(norm(session.agentName));

  return (
    <article
      className={'aah-card state-' + session.status + (session.live ? ' is-live' : '')}
      data-agent-key={session.agentKey}
      onClick={onOpenPrimary}
    >
      <span className="aah-row-glyph">
        <AgentStateDot state={glyph} size="md" title={label} />
      </span>

      <div className="aah-row-body">
        <div className="aah-row-top">
          <button
            type="button"
            className="aah-row-title-btn"
            title={session.title}
            onClick={e => { e.stopPropagation(); onOpenPrimary(); }}
          >
            <strong className="aah-card-title">{session.title}</strong>
          </button>
          {session.sessionNumber !== undefined && (
            <span className="aah-session-num" title={uiText("Session #{0} of {1}", session.sessionNumber, session.agentName)}>
              #{session.sessionNumber}
            </span>
          )}
          {session.subagent && (
            <span className="aah-subagent-tag">{session.agentRole || uiText("Subagent")}</span>
          )}
          {session.lastAt && (
            <span className="aah-time" title={new Date(session.lastAt).toLocaleString(uiLocale())}>
              {shortRelativeTime(session.lastAt, nowMs)}
            </span>
          )}
        </div>

        {actionPreview && (
          <p className={'aah-row-preview' + (session.needsInput ? ' is-warn' : '')} title={actionPreview}>
            {actionPreview}
          </p>
        )}

        <div className="aah-row-meta">
          <span className="aah-row-identity">
            <span className="aah-row-mark" title={session.agentName}>
              <ProviderMark name={session.markName} size={13} />
            </span>
            {!redundantAgent && <span className="aah-row-agent">{session.agentName}</span>}
            {session.windowCount && session.windowCount > 1
              ? <span className="aah-row-via">{getLanguage().t.mcpConnections(session.windowCount)}</span> : null}
            {workspaceLabel && (
              <button
                type="button"
                className="aah-row-ws"
                title={workspaceLabel}
                onClick={e => { e.stopPropagation(); onOpenWorkspace?.(); }}
              >
                <Icon name="layout" size={11} />
                <span>{workspaceLabel}</span>
              </button>
            )}
            {!workspaceLabel && session.source !== 'panel' && (
              <span className="aah-row-via">{session.sourceLabel}</span>
            )}
            {shortModel && <span className="aah-row-via" title={session.model ?? undefined}>{shortModel}</span>}
            {session.usage && session.usage.size > 0 && (
              <span className="aah-row-via">{tokens(session.usage.used)}/{tokens(session.usage.size)}</span>
            )}
            {session.costText && <span className="aah-row-via">{session.costText}</span>}
          </span>

          <div className={'aah-row-actions' + (session.canStop || session.needsInput ? ' always-visible' : '')} onClick={e => e.stopPropagation()}>
            {session.needsInput && onOpenChat && (
              <button type="button" className="aah-action-chip is-warn" onClick={onOpenChat}>
                {uiText("Respond")}
              </button>
            )}
            {session.canStop && (
              <button type="button" className="aah-action-chip is-danger" disabled={stopping} onClick={onStop}>
                {stopping ? uiText("Stopping…") : uiText("Stop")}
              </button>
            )}
            {onOpenStudio && (
              <button type="button" className="aah-icon-action" title={uiText("Studio")} aria-label={uiText("Studio")} onClick={onOpenStudio}>
                <Icon name="layout" size={13} />
              </button>
            )}
            {onOpenChat && !session.needsInput && (
              <button type="button" className="aah-icon-action" title={session.live ? uiText("Follow") : uiText("Open chat")} aria-label={session.live ? uiText("Follow") : uiText("Open chat")} onClick={onOpenChat}>
                <Icon name={session.live ? 'arrow-up-right' : 'chat'} size={13} />
              </button>
            )}
          </div>
        </div>

        {session.files.length > 0 && (
          <div className="aah-row-files" onClick={e => e.stopPropagation()}>
            {session.files.slice(0, 3).map(file => (
              <button
                key={file.path}
                type="button"
                className={'aah-file-link' + (file.live ? ' is-live' : '') + (file.outcome === 'rejected' || file.outcome === 'failed' ? ' is-rejected' : '')}
                title={`${file.verb}: ${file.path}`}
                onClick={() => onOpenFile?.(file.path)}
              >
                <Icon name="file" size={11} />
                <span>{shortFileName(file.path)}</span>
              </button>
            ))}
          </div>
        )}
      </div>
    </article>
  );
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
  const [searchOpen, setSearchOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [showTechnicalFeed, setShowTechnicalFeed] = useState(false);
  const [stoppingId, setStoppingId] = useState<string | null>(null);
  const [stopError, setStopError] = useState('');
  const [hostOpen, setHostOpen] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const searchInputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 15_000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    setAgentFilter('all');
    setStatusFilter('all');
    setQuery('');
    setSearchOpen(false);
    setStopError('');
  }, [projectId]);

  const workspaceTitles = useMemo(() => {
    const map = new Map<string, string>();
    for (const c of snapshot.compositions ?? []) {
      map.set(c.compositionId, compositionName(c.compositionId, projectId, c.title));
    }
    return map;
  }, [snapshot.compositions, projectId]);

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

  const agentFamilies = useMemo(() => {
    const map = new Map<string, { key: string; name: string; markName: string; total: number; live: number }>();
    for (const s of allSessions) {
      const existing = map.get(s.agentKey);
      if (existing) {
        existing.total++;
        if (s.live) existing.live++;
      } else {
        map.set(s.agentKey, { key: s.agentKey, name: agentDisplayName(s.markName), markName: s.markName, total: 1, live: s.live ? 1 : 0 });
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

  const hasSubstantiveFeed = useMemo(() => allFeed.some(ev => !ev.technical), [allFeed]);
  const technicalFeedCount = useMemo(() => allFeed.filter(ev => ev.technical).length, [allFeed]);

  const filteredFeed = useMemo(() => allFeed.filter(ev => {
    if (!showTechnicalFeed && hasSubstantiveFeed && ev.technical) return false;
    if (agentFilter !== 'all' && ev.agentKey !== agentFilter) return false;
    if (statusFilter === 'active' && ev.outcome !== 'live') return false;
    if (words.length) {
      const hay = [ev.agentName, ev.sessionTitle, ev.verb, ev.detail, ev.filePath ?? ''].join(' ').toLowerCase();
      if (!words.every(w => hay.includes(w))) return false;
    }
    return true;
  }), [allFeed, showTechnicalFeed, hasSubstantiveFeed, agentFilter, statusFilter, words]);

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

  function toggleSearch() {
    setSearchOpen(open => {
      if (open) { setQuery(''); return false; }
      requestAnimationFrame(() => searchInputRef.current?.focus());
      return true;
    });
  }

  function openSessionPrimary(session: UnifiedAgentSession) {
    if (session.conversationId && tools) {
      tools.conversation(session.conversationId);
    } else if (session.activeWorkspaceId && tools?.openWorkspaceView) {
      tools.openWorkspaceView(session.activeWorkspaceId);
    } else if (tools?.openAgentsPage) {
      tools.openAgentsPage('agents');
    }
  }

  function renderSession(session: UnifiedAgentSession) {
    const wsLabel = session.activeWorkspaceId ? (workspaceTitles.get(session.activeWorkspaceId) ?? null) : null;
    return (
      <SessionThreadRow
        key={session.id}
        session={session}
        workspaceLabel={wsLabel}
        nowMs={nowMs}
        stopping={stoppingId === session.id}
        onStop={() => void stopSession(session)}
        onOpenPrimary={() => openSessionPrimary(session)}
        onOpenWorkspace={session.activeWorkspaceId && tools?.openWorkspaceView ? () => tools.openWorkspaceView!(session.activeWorkspaceId!) : undefined}
        onOpenStudio={session.studioConversationId && tools?.openConversationStudio ? () => tools.openConversationStudio!(session.studioConversationId!) : undefined}
        onOpenChat={session.conversationId && tools ? () => tools.conversation(session.conversationId!) : undefined}
        onOpenFile={tools?.open ? path => tools.open(path) : undefined}
      />
    );
  }

  const showFilterStrip = allSessions.length > 0 && (agentFamilies.length > 1 || statusFilter !== 'all' || agentFilter !== 'all' || externalCount > 0);

  return (
    <section
      className="aah-pane"
      aria-label={uiText("Agent Activity")}
      onKeyDown={e => {
        if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'f') {
          e.preventDefault();
          setSearchOpen(true);
          requestAnimationFrame(() => searchInputRef.current?.focus());
        }
      }}
    >
      {/* Single sleek Orca-style toolbar */}
      <header className="aah-toolbar">
        <div className="aah-mode-tabs" role="tablist" aria-label={uiText("Activity view mode")}>
          <button type="button" role="tab" aria-selected={viewMode === 'sessions'} className={viewMode === 'sessions' ? 'is-active' : ''} onClick={() => setViewMode('sessions')}>
            <span>{uiText("Sessions")}</span>
            <span className="aah-tab-count">{filteredSessions.length}</span>
          </button>
          <button type="button" role="tab" aria-selected={viewMode === 'feed'} className={viewMode === 'feed' ? 'is-active' : ''} onClick={() => setViewMode('feed')}>
            <span>{uiText("Live feed")}</span>
            <span className="aah-tab-count">{filteredFeed.length}</span>
          </button>
        </div>

        {(activeCount > 0 || needsChoiceCount > 0) && (
          <button
            type="button"
            className={'aah-live-badge' + (needsChoiceCount > 0 ? ' is-warn' : '') + (statusFilter === 'active' || statusFilter === 'needs-input' ? ' is-selected' : '')}
            onClick={() => setStatusFilter(cur => {
              const target = needsChoiceCount > 0 ? 'needs-input' : 'active';
              return cur === target ? 'all' : target;
            })}
          >
            <AgentStateDot state={needsChoiceCount > 0 ? 'waiting' : 'working'} size="sm" title={null} />
            <span>{needsChoiceCount > 0 ? `${needsChoiceCount} ${uiText("Needs choice")}` : `${activeCount} ${uiText("working")}`}</span>
          </button>
        )}

        <div className="aah-toolbar-actions">
          <button
            type="button"
            className={'aah-tool-icon' + (searchOpen || query ? ' is-active' : '')}
            aria-label={uiText("Search Agent sessions and activity")}
            aria-pressed={searchOpen}
            title={uiText("Search sessions, Agents, files, or actions…")}
            onClick={toggleSearch}
          >
            <Icon name="search" size={14} />
          </button>
          {viewMode === 'sessions' && agentFamilies.length > 0 && (
            <button
              type="button"
              className={'aah-tool-icon' + (groupByAgent ? ' is-active' : '')}
              aria-label={uiText("Group by Agent")}
              aria-pressed={groupByAgent}
              title={uiText("Group sessions by Agent software")}
              onClick={() => setGroupByAgent(v => !v)}
            >
              <Icon name="layers" size={14} />
            </button>
          )}
          {tools?.openAgentsPage && (
            <button
              type="button"
              className="aah-tool-icon"
              aria-label={uiText("Manage Agents")}
              title={uiText("Manage Agents")}
              onClick={() => tools.openAgentsPage!('agents')}
            >
              <Icon name="settings" size={14} />
            </button>
          )}
          {tools?.newConversation && (
            <button
              type="button"
              className="aah-tool-icon"
              aria-label={uiText("New session")}
              title={uiText("New session")}
              onClick={() => tools.newConversation!()}
            >
              <Icon name="plus" size={14} stroke={2} />
            </button>
          )}
        </div>
      </header>

      {searchOpen && (
        <div className="aah-search-bar">
          <Icon name="search" size={13} />
          <input
            ref={searchInputRef}
            type="search"
            value={query}
            aria-label={uiText("Search Agent sessions and activity")}
            placeholder={uiText("Search sessions, Agents, files, or actions…")}
            onChange={e => setQuery(e.target.value)}
            onKeyDown={e => { if (e.key === 'Escape') { setQuery(''); setSearchOpen(false); } }}
          />
          {query && (
            <button type="button" className="aah-tool-icon" aria-label={uiText("Clear")} onClick={() => setQuery('')}>
              <Icon name="close" size={12} />
            </button>
          )}
        </div>
      )}

      {showFilterStrip && (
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
                <ProviderMark name={fam.markName} size={12} />
                <span>{fam.name}</span>
                <span className="aah-pill-count">{fam.total}</span>
              </button>
            ))}
          </div>

          <div className="aah-status-pills" role="group" aria-label={uiText("Filter by session state")}>
            {viewMode === 'feed' && technicalFeedCount > 0 && hasSubstantiveFeed ? (
              <button
                type="button"
                className={'aah-status-chip' + (showTechnicalFeed ? ' is-active' : '')}
                aria-pressed={showTechnicalFeed}
                onClick={() => setShowTechnicalFeed(v => !v)}
              >
                {uiText("Technical calls ({0})", technicalFeedCount)}
              </button>
            ) : externalCount > 0 && externalCount < allSessions.length ? (
              <button
                type="button"
                className={'aah-status-chip' + (statusFilter === 'external' ? ' is-active' : '')}
                aria-pressed={statusFilter === 'external'}
                onClick={() => setStatusFilter(s => s === 'external' ? 'all' : 'external')}
              >
                {uiText("External ({0})", externalCount)}
              </button>
            ) : null}
          </div>
        </div>
      )}

      {stopError && <p className="aah-error" role="alert">{stopError}</p>}

      <div className="aah-body">
        {allSessions.length === 0 ? (
          <div className="aah-empty">
            <span className="aah-empty-icon"><Icon name="spark" size={20} /></span>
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
                    <ProviderMark name={group.markName} size={13} />
                    <strong>{group.name}</strong>
                    <span className="aah-tab-count">{group.items.length}</span>
                  </header>
                  <div className="aah-cards" role="list">
                    {group.items.map(renderSession)}
                  </div>
                </section>
              ))}
            </div>
          ) : (
            <div className="aah-cards" role="list">
              {filteredSessions.map(renderSession)}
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
                <AgentStateDot state={feedOutcomeGlyph(ev.outcome)} size="sm" title={null} />
                <span className="aah-feed-agent" title={ev.sessionTitle}>
                  <ProviderMark name={ev.markName} size={12} />
                </span>
                <span className="aah-feed-body">
                  <span className="aah-feed-verb">{ev.verb}</span>
                  {ev.filePath ? (
                    <button type="button" className="aah-feed-file" title={ev.filePath} onClick={() => tools?.open(ev.filePath!)}>
                      {shortFileName(ev.filePath)}
                    </button>
                  ) : ev.detail && !ev.verb.includes(ev.detail) && (showTechnicalFeed || !isRawRpcName(ev.detail)) ? (
                    <span className="aah-feed-detail" title={ev.detail}>{ev.detail}</span>
                  ) : null}
                </span>
                <span className="aah-feed-time" title={new Date(ev.at).toLocaleString(uiLocale())}>{clockTime(ev.at)}</span>
                {ev.conversationId && tools && (
                  <button type="button" className="aah-icon-action aah-feed-open" title={ev.sessionTitle} aria-label={uiText("Open chat")} onClick={() => tools.conversation(ev.conversationId!)}>
                    <Icon name="arrow-up-right" size={12} />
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
