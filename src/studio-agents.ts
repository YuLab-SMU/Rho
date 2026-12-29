import type {
  ActivityLocus,
  ActivityTarget,
  ConnectedExternalAgent,
  ConnectSummary,
  ExternalOperationItem,
} from './connection-activity.js';
import { shortFileName } from './connection-activity.js';

export interface LiveSubLocus {
  agentKey: string;
  agentName: string;
  markName: string;
  label: string;
  at: string;
  locus: ActivityLocus;
}

export type StudioAgentStatus =
  | 'waiting-input'
  | 'operating'
  | 'rejected'
  | 'open'
  | 'connected'
  | 'waiting';

export interface StudioAgentFileRef {
  path: string;
  documentId?: string;
  verb: string;
  live: boolean;
  outcome: 'returned' | 'rejected' | 'requested' | 'failed' | 'unknown';
  at: string | null;
}

/**
 * Snapshot of a currently running conversation (either Rho-owned or an external native
 * session such as Antigravity, Claude Code, Codex, or DeepSeek Harness).
 */
export interface RunningSessionNow {
  conversationId: string;
  title: string;
  agent: string;
  running: boolean;
  external?: boolean;
  lastAt?: string | null;
  waiting: string | null;
  latestAction: {
    verb: string;
    target: string | null;
    action: string;
    operation?: string | null;
    outcome: string;
  } | null;
  files: ReadonlyArray<{
    key: string;
    path: string;
    action: 'read' | 'edit' | 'write' | 'run';
    verb: string;
    outcome: string;
  }>;
}

export interface StudioAgentItem {
  /** Stable React/lookup key (unique even when two sessions of the same brand run simultaneously). */
  id: string;
  /** Normalized Agent family key (matches ConnectedExternalAgent.key when linked). */
  key: string;
  /** Human-readable Agent name (e.g. 'Antigravity', 'Claude Code', 'OpenCode'). */
  name: string;
  /** Brand token for ProviderMark. */
  markName: string;
  status: StudioAgentStatus;
  /** True when actively executing a turn or calling Rho now. */
  live: boolean;
  /** Concise phrase for the Studio pill chip (e.g. 'Read analyze.R', 'Opened analyze.R', 'Refused edit'). */
  action: string;
  /** Longer hover detail combining session title or method info. */
  detail: string;
  /** Latest ISO timestamp across session and Rho API calls. */
  lastAt: string | null;
  /** Linked conversation or external session id when this Agent has a Conversation Studio. */
  conversationId: string | null;
  /** Conversation / session title when linked. */
  conversationTitle: string | null;
  /** Waiting permission prompt when status === 'waiting-input'. */
  waitingPrompt: string | null;
  /** Latest structured target in Rho (file, notebook, terminal, graph, skills, workspace). */
  target: ActivityTarget | null;
  /** Project files recently touched by this Agent, newest first. */
  files: StudioAgentFileRef[];
  /** Raw latest Rho API method, when from MCP/CLI activity. */
  lastMethod: string | null;
  /** How Rho observes this Agent: native/Rho conversation session, MCP/CLI calls, or both. */
  source: 'session' | 'api' | 'both';
}

export interface StudioAgentsSummary {
  items: StudioAgentItem[];
  operatingItems: StudioAgentItem[];
  attentionItems: StudioAgentItem[];
  waitingItem: StudioAgentItem | null;
  operationsByAgent: Record<string, ExternalOperationItem[]>;
}

export interface ViewAgentPresence {
  viewId: string;
  agentKey: string;
  agentName: string;
  markName: string;
  verb: string;
  label: string;
  live: boolean;
  warn?: boolean;
}

const STATUS_RANK: Record<StudioAgentStatus, number> = {
  'waiting-input': 0,
  operating: 1,
  rejected: 2,
  open: 3,
  connected: 4,
  waiting: 5,
};

function stripProjectRoot(text: string, root?: string): string {
  if (!root) return text;
  const trimmed = root.replace(/\/+$/, '');
  return text.split(trimmed + '/').join('').split(trimmed).join('.');
}

function sessionVerb(action: 'read' | 'edit' | 'write' | 'run', live: boolean): string {
  if (action === 'read') return live ? 'Reading' : 'Read';
  if (action === 'edit') return live ? 'Editing' : 'Edited';
  if (action === 'run') return live ? 'Running' : 'Ran';
  return live ? 'Writing' : 'Wrote';
}

function conciseSessionAction(session: RunningSessionNow, root?: string): string {
  if (session.waiting) return session.waiting;
  const latestFile = session.files.at(-1);
  if (latestFile) {
    const live = latestFile.outcome === 'requested';
    return `${sessionVerb(latestFile.action, live)} ${shortFileName(latestFile.path)}`;
  }
  if (session.latestAction) {
    const rawTarget = session.latestAction.target ? stripProjectRoot(session.latestAction.target, root) : '';
    const joined = [session.latestAction.verb, rawTarget].filter(Boolean).join(' ');
    if (joined) return joined;
  }
  return 'Working';
}

function sessionTarget(session: RunningSessionNow): ActivityTarget | null {
  const op = session.latestAction?.operation ?? '';
  if (op.startsWith('kernel.') || op.startsWith('object.')) return { kind: 'notebook', label: 'Notebook' };
  if (session.latestAction?.action === 'execute' || op.startsWith('console.')) return { kind: 'console', label: 'Terminal' };
  const latestFile = session.files.at(-1);
  if (latestFile) {
    return { kind: 'document', path: latestFile.path, label: shortFileName(latestFile.path) };
  }
  return null;
}

function sessionFiles(session: RunningSessionNow): StudioAgentFileRef[] {
  const out: StudioAgentFileRef[] = [];
  const seen = new Set<string>();
  const latestKey = session.files.at(-1)?.key;
  const hasRequested = session.files.some(f => f.outcome === 'requested');
  for (let i = session.files.length - 1; i >= 0; i--) {
    const f = session.files[i]!;
    if (seen.has(f.path)) continue;
    seen.add(f.path);
    // While the turn is running, only the actively in-flight file (or the single newest file if
    // the Agent is now thinking after reading/editing it) counts as live on a workspace tab.
    const isLatest = f.key === latestKey;
    const outcome = f.outcome === 'denied' ? 'rejected'
      : f.outcome === 'failed' || f.outcome === 'rejected' || f.outcome === 'requested' || f.outcome === 'returned' ? f.outcome : 'unknown';
    const inFlight = session.running && outcome === 'requested';
    const isActiveFile = inFlight || (session.running && !session.waiting && !hasRequested && isLatest && outcome === 'returned');
    out.push({
      path: f.path,
      verb: sessionVerb(f.action, inFlight),
      live: isActiveFile,
      outcome,
      at: session.lastAt ?? null,
    });
    if (out.length >= 6) break;
  }
  return out;
}

function mergeFileLists(primary: StudioAgentFileRef[], secondary: StudioAgentFileRef[]): StudioAgentFileRef[] {
  const out: StudioAgentFileRef[] = [];
  const seen = new Set<string>();
  for (const item of [...primary, ...secondary]) {
    if (seen.has(item.path)) continue;
    seen.add(item.path);
    out.push(item);
    if (out.length >= 6) break;
  }
  return out;
}

function normalizeAgentKey(name: string, resolveBrand?: (name: string) => string | null): string {
  const brand = resolveBrand?.(name);
  if (brand) return brand;
  const lower = name.trim().toLowerCase();
  if (/claude/.test(lower)) return 'claude-code';
  if (/codex/.test(lower)) return 'codex';
  if (/antigravity|\bagy\b/.test(lower)) return 'antigravity';
  if (/\bdsh\b|deepseek.?harness/.test(lower)) return 'deepseek-harness';
  if (/hermes/.test(lower)) return 'hermes';
  if (/opencode|open-code/.test(lower)) return 'opencode';
  if (/workbuddy|work-buddy/.test(lower)) return 'workbuddy';
  return 'name:' + (lower || 'agent');
}

function statusFromExternal(agent: ConnectedExternalAgent): StudioAgentStatus {
  if (agent.state === 'operating') return 'operating';
  if (agent.state === 'rejected') return 'rejected';
  if (agent.state === 'open') return 'open';
  if (agent.state === 'connected') return 'connected';
  return 'waiting';
}

function conciseExternalAction(agent: ConnectedExternalAgent): string {
  if (agent.detail) return agent.detail;
  if (agent.state === 'operating') return 'Operating';
  if (agent.state === 'rejected') return 'Call refused';
  if (agent.state === 'open') return agent.where ? `Open in ${agent.where}` : 'Open';
  if (agent.state === 'waiting') return 'Waiting';
  return 'Connected';
}

export interface BuildStudioAgentsOptions {
  connectSummary: ConnectSummary;
  runningSessions?: readonly RunningSessionNow[];
  projectRoot?: string;
  resolveBrand?: (name: string) => string | null;
}

/**
 * Unifies all concurrent Agents visible to Studio: running in-Rho conversations, live external
 * native sessions, and connected/operating external MCP/CLI Agents.
 */
export function buildStudioAgents(options: BuildStudioAgentsOptions): StudioAgentsSummary {
  const { connectSummary, runningSessions = [], projectRoot, resolveBrand } = options;

  const operationsByAgent: Record<string, ExternalOperationItem[]> = {};
  for (const op of connectSummary.operations) {
    const list = operationsByAgent[op.agentKey] ?? (operationsByAgent[op.agentKey] = []);
    if (list.length < 8) list.push(op);
  }

  const items: StudioAgentItem[] = connectSummary.badgeAgents.map(ext => {
    const files: StudioAgentFileRef[] = ext.recentFiles.map(f => ({
      path: f.path,
      ...(f.documentId ? { documentId: f.documentId } : {}),
      verb: f.verb,
      live: f.live,
      outcome: f.outcome,
      at: f.at,
    }));
    const action = conciseExternalAction(ext);
    return {
      id: `ext:${ext.key}`,
      key: ext.key,
      name: ext.name,
      markName: ext.markName,
      status: statusFromExternal(ext),
      live: ext.operating,
      action,
      detail: ext.lastMethod ? `${action} · ${ext.lastMethod}` : action,
      lastAt: ext.lastAt,
      conversationId: ext.sessionId,
      conversationTitle: ext.sessionTitle,
      waitingPrompt: null,
      target: ext.lastTarget ?? (files[0] ? { kind: 'document', path: files[0].path, ...(files[0].documentId ? { documentId: files[0].documentId } : {}), label: shortFileName(files[0].path) } : null),
      files,
      lastMethod: ext.lastMethod,
      source: ext.windowCount > 0 && ext.sessionCount > 0 ? 'both' : ext.windowCount > 0 ? 'api' : 'session',
    };
  });

  const claimedExtIndices = new Set<number>();

  for (const session of runningSessions) {
    if (!session.running) continue;
    const key = normalizeAgentKey(session.agent, resolveBrand);
    const sFiles = sessionFiles(session);
    const sAction = conciseSessionAction(session, projectRoot);
    const sTarget = sessionTarget(session);

    // Match an existing external Agent row by exact sessionId first, else unclaimed external row of the same family.
    let matchIndex = items.findIndex((item, idx) => !claimedExtIndices.has(idx) && item.conversationId === session.conversationId);
    if (matchIndex < 0 && session.external) {
      matchIndex = items.findIndex((item, idx) => !claimedExtIndices.has(idx) && item.key === key && item.source !== 'api');
    }

    if (matchIndex >= 0) {
      claimedExtIndices.add(matchIndex);
      const existing = items[matchIndex]!;
      const nextStatus: StudioAgentStatus = session.waiting ? 'waiting-input' : 'operating';
      const mergedFiles = mergeFileLists(sFiles, existing.files);
      const preferSessionAction = !existing.lastMethod || !!session.waiting || sFiles.length > 0;
      const action = preferSessionAction ? sAction : existing.action;
      items[matchIndex] = {
        ...existing,
        id: `session:${session.conversationId}`,
        status: nextStatus,
        live: true,
        action,
        detail: session.title ? `${session.title} · ${action}` : action,
        lastAt: session.lastAt && (!existing.lastAt || session.lastAt > existing.lastAt) ? session.lastAt : existing.lastAt,
        conversationId: session.conversationId,
        conversationTitle: session.title,
        waitingPrompt: session.waiting,
        target: sTarget ?? existing.target,
        files: mergedFiles,
        source: existing.source === 'api' || existing.source === 'both' ? 'both' : 'session',
      };
    } else {
      items.push({
        id: `session:${session.conversationId}`,
        key,
        name: session.agent,
        markName: session.agent,
        status: session.waiting ? 'waiting-input' : 'operating',
        live: true,
        action: sAction,
        detail: session.title ? `${session.title} · ${sAction}` : sAction,
        lastAt: session.lastAt ?? null,
        conversationId: session.conversationId,
        conversationTitle: session.title,
        waitingPrompt: session.waiting,
        target: sTarget,
        files: sFiles,
        lastMethod: null,
        source: 'session',
      });
    }
  }

  items.sort((a, b) => {
    const rankDiff = STATUS_RANK[a.status] - STATUS_RANK[b.status];
    if (rankDiff !== 0) return rankDiff;
    const atA = a.lastAt ? Date.parse(a.lastAt) : -Infinity;
    const atB = b.lastAt ? Date.parse(b.lastAt) : -Infinity;
    if (atA !== atB) return atB - atA;
    return a.name.localeCompare(b.name);
  });

  const operatingItems = items.filter(i => i.status === 'waiting-input' || i.status === 'operating');
  const attentionItems = items.filter(i => i.status === 'waiting-input' || i.status === 'operating' || i.status === 'rejected');
  const waitingItem = items.find(i => i.status === 'waiting-input') ?? null;

  return {
    items,
    operatingItems,
    attentionItems,
    waitingItem,
    operationsByAgent,
  };
}

export interface PresenceViewLike {
  id: string;
  component: string;
  bindings?: Record<string, unknown>;
}

export interface ResolvePresencesOptions {
  agents: readonly StudioAgentItem[];
  views: readonly PresenceViewLike[];
  documents?: ReadonlyArray<{ id: string; path: string }>;
  resources?: ReadonlyArray<{ id: string; version?: string; path?: string | null }>;
  /** Optional prefixes / exact view ids for a file path (e.g. fileKey(path), studioViewId(path)). */
  viewKeysForPath?: (filePath: string) => readonly string[];
}

function findViewForFile(
  filePath: string,
  documentId: string | undefined,
  views: readonly PresenceViewLike[],
  docIdsByPath: ReadonlyMap<string, Set<string>>,
  resIdsByPath: ReadonlyMap<string, Set<string>>,
  viewKeysForPath?: (filePath: string) => readonly string[],
): PresenceViewLike | undefined {
  const keys = viewKeysForPath?.(filePath) ?? [];
  const docIds = docIdsByPath.get(filePath);
  const resIds = resIdsByPath.get(filePath);
  return views.find(v => {
    if (keys.some(k => v.id === k || v.id.startsWith(k))) return true;
    const bindings = Object.values(v.bindings ?? {});
    for (const b of bindings) {
      if (!b || typeof b !== 'object') continue;
      const obj = b as { documentId?: unknown; id?: unknown };
      if (typeof obj.documentId === 'string') {
        if (obj.documentId === documentId || docIds?.has(obj.documentId)) return true;
      }
      if (typeof obj.id === 'string' && resIds?.has(obj.id)) return true;
    }
    return false;
  });
}

/**
 * Resolves multi-Agent presence badges onto open Workspace views, supporting multiple concurrent
 * Agents on different tabs as well as multiple Agents touching the same tab simultaneously.
 */
export function resolveWorkspacePresences(options: ResolvePresencesOptions): ViewAgentPresence[] {
  const { agents, views, documents = [], resources = [], viewKeysForPath } = options;
  if (!agents.length || !views.length) return [];

  const docIdsByPath = new Map<string, Set<string>>();
  for (const d of documents) {
    if (!d.id || !d.path) continue;
    let set = docIdsByPath.get(d.path);
    if (!set) { set = new Set(); docIdsByPath.set(d.path, set); }
    set.add(d.id);
  }
  const resIdsByPath = new Map<string, Set<string>>();
  for (const r of resources) {
    if (!r.id || !r.path) continue;
    let set = resIdsByPath.get(r.path);
    if (!set) { set = new Set(); resIdsByPath.set(r.path, set); }
    set.add(r.id);
  }

  const out: ViewAgentPresence[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: ViewAgentPresence) => {
    const dedupKey = `${item.viewId}::${item.agentKey}`;
    if (seen.has(dedupKey)) return;
    seen.add(dedupKey);
    out.push(item);
  };

  for (const agent of agents) {
    // Only show tab presence badges for Agents actively touching that view RIGHT NOW
    // (or whose recent refused edit on that file is still within the active window).
    if (!agent.live && agent.status !== 'rejected') continue;
    let matchedAny = false;

    for (const file of agent.files) {
      if (!file.live) continue;
      const view = findViewForFile(file.path, file.documentId, views, docIdsByPath, resIdsByPath, viewKeysForPath);
      if (!view) continue;
      matchedAny = true;
      pushUnique({
        viewId: view.id,
        agentKey: agent.key,
        agentName: agent.name,
        markName: agent.markName,
        verb: file.verb,
        label: `${agent.name} · ${file.verb} ${file.path}`,
        live: true,
        warn: file.outcome === 'rejected',
      });
    }

    if (!matchedAny && agent.live && agent.target) {
      if (agent.target.kind === 'notebook') {
        const view = views.find(v => v.component === 'rho.notebook')
          ?? views.find(v => v.component === 'rho.variables' || v.component === 'rho.plots');
        if (view) {
          pushUnique({
            viewId: view.id,
            agentKey: agent.key,
            agentName: agent.name,
            markName: agent.markName,
            verb: agent.status === 'rejected' ? 'Refused' : 'Running',
            label: `${agent.name} · ${agent.action}`,
            live: agent.live,
            warn: agent.status === 'rejected',
          });
        }
      } else if (agent.target.kind === 'console') {
        const view = views.find(v => v.component === 'rho.console');
        if (view) {
          pushUnique({
            viewId: view.id,
            agentKey: agent.key,
            agentName: agent.name,
            markName: agent.markName,
            verb: agent.status === 'rejected' ? 'Refused' : 'Running',
            label: `${agent.name} · ${agent.action}`,
            live: agent.live,
            warn: agent.status === 'rejected',
          });
        }
      }
    }
  }

  return out;
}

/**
 * Extracts currently live (within activeMs) sub-resource loci (exact document line ranges,
 * table column filters/sorts/slices, figure mark selections, media regions) across all
 * external MCP/CLI operations and running native sessions.
 */
export function collectLiveSubLoci(
  connectSummary: ConnectSummary,
  runningSessions: readonly RunningSessionNow[] = [],
): LiveSubLocus[] {
  const out: LiveSubLocus[] = [];
  const seen = new Set<string>();

  for (const op of connectSummary.operations) {
    if (!op.live || !op.locus || op.outcome !== 'returned') continue;
    const path = op.locus.path ?? op.target?.path;
    const dedup = `${op.agentKey}::${op.locus.kind}::${op.locus.documentId ?? op.locus.resource?.id ?? path ?? op.locus.sha256 ?? op.locus.cellId ?? ''}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    out.push({
      agentKey: op.agentKey,
      agentName: op.agentName,
      markName: op.markName,
      label: op.label,
      at: op.at,
      locus: { ...op.locus, ...(path ? { path } : {}) },
    });
  }

  for (const session of runningSessions) {
    if (!session.running) continue;
    const activeFile = session.files.at(-1);
    if (!activeFile) continue;
    const key = normalizeAgentKey(session.agent);
    const dedup = `${key}::document::${activeFile.path}`;
    if (seen.has(dedup)) continue;
    seen.add(dedup);
    const live = activeFile.outcome === 'requested';
    const verb = sessionVerb(activeFile.action, live);
    out.push({
      agentKey: key,
      agentName: session.agent,
      markName: session.agent,
      label: `${verb} ${shortFileName(activeFile.path)}`,
      at: session.lastAt ?? new Date().toISOString(),
      locus: {
        kind: 'document',
        path: activeFile.path,
        action: activeFile.action === 'edit' || activeFile.action === 'write' ? 'edit' : 'read',
        ...((activeFile as { lines?: [number, number] }).lines ? { lines: (activeFile as { lines?: [number, number] }).lines } : {}),
      },
    });
  }

  return out;
}
