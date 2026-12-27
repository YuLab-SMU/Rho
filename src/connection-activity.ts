import type { RhoOutput } from './contracts/contract.generated.js';
import { workAgent } from './external-work.js';

export type SnapshotAgent = NonNullable<RhoOutput<'observation.snapshot'>['agents']>[number];
export type SnapshotActivityEntry = NonNullable<RhoOutput<'observation.snapshot'>['activity']>['entries'][number];
export type ExternalSessionItem = RhoOutput<'agent.sessions.list'>['sessions'][number];

// An external Agent whose last Rho call happened within this window is considered actively operating Rho.
export const EXTERNAL_AGENT_ACTIVE_MS = 15_000;
// A refused call surfaces as an amber warning for this window before settling back to connected history.
export const EXTERNAL_AGENT_REJECTED_MS = 120_000;

export type ExternalAgentState = 'operating' | 'rejected' | 'open' | 'connected' | 'waiting' | 'ended';

export type ActivityTargetKind = 'document' | 'resource' | 'notebook' | 'console' | 'graph' | 'skills' | 'workspace' | 'review';

export interface ActivityTarget {
  kind: ActivityTargetKind;
  /** Project-relative file path when known (e.g. 'scripts/analyze.R'). */
  path?: string;
  /** Live document id when recorded in activity. */
  documentId?: string;
  /** Resource identity when recorded in activity. */
  resource?: { id: string; version: string };
  /** Composition id when recorded in activity. */
  compositionId?: string;
  /** Short display label (basename for files, or surface name like 'Notebook'). */
  label: string;
}

export interface TouchedFileRef {
  path: string;
  documentId?: string;
  verb: string;
  at: string;
  live: boolean;
  outcome: 'returned' | 'rejected';
}

export interface ConnectedExternalAgent {
  /** Stable deduplication key for this Agent family (e.g. 'claude-code', 'antigravity', 'name:promo-agent'). */
  key: string;
  /** Human-readable display name (e.g. 'Claude Code', 'Antigravity', 'promo-agent'). */
  name: string;
  /** Raw token passed to ProviderMark / brand lookup. */
  markName: string;
  state: ExternalAgentState;
  /** True when actively calling Rho now or running a live external session. */
  operating: boolean;
  /** Number of non-ended MCP/CLI connection grants in this group. */
  windowCount: number;
  /** Number of active/open external native sessions in this group. */
  sessionCount: number;
  /** Latest ISO timestamp observed across calls or external sessions. */
  lastAt: string | null;
  /** Human-readable summary of the latest operation or session state. */
  detail: string;
  /** Raw Rho method name when the latest signal came from an API call. */
  lastMethod: string | null;
  /** Resolved target for the latest Rho API call, when known. */
  lastTarget: ActivityTarget | null;
  /** Project files recently touched by this Agent's Rho calls, newest first. */
  recentFiles: TouchedFileRef[];
  /** Client product/version reported via MCP initialize, when non-generic. */
  clientVersion: string | null;
  /** Max authorized method count across active grants for this Agent. */
  methodCount: number;
  /** External session id to jump to in the Agent panel, when available. */
  sessionId: string | null;
  /** Session title or where label when linked to a live native session. */
  sessionTitle: string | null;
  where: string | null;
  /** Underlying external principals included in this group. */
  principals: string[];
}

export interface ActivityLocus {
  kind: 'document' | 'table' | 'figure' | 'media';
  documentId?: string;
  path?: string;
  action?: 'read' | 'edit';
  lines?: [number, number];
  resource?: { id: string; version: string };
  columns?: string[];
  filter?: { column: string; op: string; value?: unknown };
  sort?: { column: string; direction: 'asc' | 'desc' };
  rowRange?: [number, number];
  matchedRows?: number;
  totalRows?: number;
  entities?: string[];
  totalEntities?: number;
  sha256?: string;
  cellId?: string;
  plot?: number;
  marks?: string[];
  count?: number;
  note?: string;
  region?: { x: number; y: number; width: number; height: number };
}

export interface ExternalOperationItem {
  cursor: number;
  principal: string;
  agentKey: string;
  agentName: string;
  markName: string;
  method: string;
  label: string;
  target: ActivityTarget | null;
  locus: ActivityLocus | null;
  at: string;
  outcome: 'returned' | 'rejected';
  errorKind: string | null;
  live: boolean;
}

export interface ConnectSummary {
  /** External Agents eligible to appear in the collapsed Connect icon stack (active/connected/open/rejected). */
  badgeAgents: ConnectedExternalAgent[];
  /** All external Agents known to this project (including ended grants, sorted by priority then recency). */
  agents: ConnectedExternalAgent[];
  /** Recent Rho API operations performed by external Agents, newest first. */
  operations: ExternalOperationItem[];
  /** Total external Agents currently operating Rho or running a live external session. */
  operatingCount: number;
  /** Total external Agents with an active connection or open session. */
  activeCount: number;
  /** Total external Agents whose latest call was rejected. */
  rejectedCount: number;
  /** Most recent live operation or running session for quick glance display. */
  headline: {
    agentName: string;
    markName: string;
    text: string;
    at: string;
    outcome: 'operating' | 'rejected' | 'returned';
    sessionId: string | null;
  } | null;
  /** Next timestamp (ms) when a currently active 'operating' call will age into 'connected', for timer scheduling. */
  nextDecayAt: number | null;
}

const METHOD_LABELS: Record<string, string> = {
  'kernel.run': 'Ran notebook cell',
  'kernel.read': 'Read notebook state',
  'kernel.inspect': 'Inspected notebook variable',
  'kernel.complete': 'Completed code',
  'kernel.plot': 'Read notebook plot',
  'kernel.start': 'Started notebook session',
  'kernel.stop': 'Stopped notebook session',
  'kernel.interrupt': 'Interrupted notebook cell',
  'kernel.checkpoint': 'Saved notebook checkpoint',
  'object.read': 'Inspected data object',
  'figure.read': 'Inspected figure',
  'figure.select': 'Selected figure marks',
  'document.open': 'Opened document',
  'document.read': 'Read document',
  'document.edit': 'Edited document',
  'document.save': 'Saved document',
  'document.undo': 'Undid document edit',
  'document.undoOwn': 'Undid own document edit',
  'document.revert': 'Reverted document',
  'document.history': 'Read document history',
  'graph.read': 'Read work graph',
  'graph.digest': 'Read work digest',
  'project.graph.read': 'Read work graph',
  'project.graph.synthesize': 'Synthesized inquiry graph',
  'notes.append': 'Updated shared notes',
  'notes.propose': 'Proposed a notes branch',
  'notes.branches': 'Compared notes branches',
  'notes.merge': 'Reviewed notes branches',
  'visual.read': 'Inspected page visual',
  'data.page': 'Inspected table',
  'data.compare': 'Compared tables',
  'data.plot': 'Plotted table data',
  'resource.list': 'Listed project files',
  'resource.read': 'Read project file',
  'resource.register': 'Registered result file',
  'resource.capture': 'Captured file snapshot',
  'composition.read': 'Read Studio layout',
  'composition.put': 'Updated Studio layout',
  'composition.apply': 'Updated Studio layout',
  'composition.delete': 'Closed Studio workspace',
  'composition.undo': 'Undid layout change',
  'layout.template.list': 'Listed layout templates',
  'layout.template.manage': 'Updated layout template',
  'layout.template.market': 'Updated layout gallery',
  'workspace.observe': 'Observed workspace',
  'workspace.enhance': 'Enhanced workspace',
  'workspace.save': 'Saved workspace',
  'workspace.restore': 'Restored workspace',
  'workspace.preview.set': 'Declared Studio preview',
  'workspace.preview.clear': 'Cleared Studio preview',
  'console.run': 'Ran shell command',
  'console.list': 'Listed commands',
  'console.output': 'Read command output',
  'console.stop': 'Stopped command',
  'console.terminal.open': 'Opened terminal',
  'console.terminal.write': 'Typed in terminal',
  'console.terminal.screen': 'Read terminal screen',
  'console.terminal.read': 'Read terminal',
  'console.terminal.commands': 'Read terminal history',
  'annotation.list': 'Read feedback',
  'annotation.read': 'Read feedback thread',
  'annotation.create': 'Added feedback',
  'annotation.reply': 'Replied to sticky note',
  'annotation.update': 'Updated sticky note',
  'annotation.delete': 'Removed sticky note',
  'annotation.decide': 'Resolved feedback',
  'skill.list': 'Listed Rho skills',
  'skill.read': 'Read Rho skill',
  'agent.skills.list': 'Listed installed Agent skills',
  'agent.skills.read': 'Read installed Agent skill',
  'skills.list': 'Listed project skills',
  'skills.read': 'Read project skill',
  'skills.change': 'Updated project skill',
  'skills.review': 'Reviewed project skill',
  'task.map.read': 'Read task map',
  'task.map.declare': 'Updated task map',
  'task.map.present': 'Presented task map',
  'task.map.respond': 'Responded to task map',
  'project.entries': 'Listed project files',
  'project.paths': 'Read project paths',
  'project.runs': 'Read project runs',
  'capability.index': 'Looked up Rho tools',
  'capability.list': 'Listed capabilities',
  'capability.resolve': 'Read tool contract',
  'context.create': 'Prepared context',
  'context.read': 'Read prepared context',
  'action.submit': 'Submitted managed run',
  'action.observe': 'Observed managed run',
  'action.output': 'Read run output',
  'action.cancel': 'Cancelled managed run',
  'binding.open': 'Opened session binding',
  'binding.close': 'Closed session binding',
  'interaction.selection.read': 'Read selection',
  'interaction.selection.set': 'Updated selection',
};

export function describeRhoMethod(method: string): string {
  return METHOD_LABELS[method] ?? method;
}

const FILE_VERBS: Record<string, string> = {
  'document.open': 'Opened',
  'document.read': 'Read',
  'document.edit': 'Edited',
  'document.save': 'Saved',
  'document.undo': 'Undid edit in',
  'document.undoOwn': 'Undid edit in',
  'document.revert': 'Reverted',
  'document.history': 'Read history of',
  'resource.read': 'Read',
  'resource.register': 'Registered',
  'resource.capture': 'Captured',
  'data.page': 'Inspected',
  'data.compare': 'Compared',
  'data.plot': 'Plotted',
  'figure.read': 'Inspected',
  'figure.select': 'Selected in',
};

const TAB_VERBS: Record<string, string> = {
  'document.open': 'Opened',
  'document.read': 'Read',
  'document.edit': 'Edited',
  'document.save': 'Saved',
  'document.undo': 'Undid',
  'document.undoOwn': 'Undid',
  'document.revert': 'Reverted',
  'document.history': 'History',
  'resource.read': 'Read',
  'resource.register': 'Saved',
  'resource.capture': 'Captured',
  'data.page': 'Inspected',
  'data.compare': 'Compared',
  'data.plot': 'Plotted',
  'figure.read': 'Inspected',
  'figure.select': 'Selected',
  'kernel.run': 'Ran',
  'kernel.read': 'Read',
  'kernel.inspect': 'Inspected',
  'console.run': 'Ran',
  'console.terminal.write': 'Typed',
};

export function shortFileName(filePath: string): string {
  const parts = filePath.split('/').filter(Boolean);
  return parts.at(-1) ?? filePath;
}

export function operationVerb(method: string, outcome: 'returned' | 'rejected' = 'returned'): string {
  if (outcome === 'rejected') return 'Refused';
  return TAB_VERBS[method] ?? 'Active';
}

export function describeRhoOperation(method: string, target: ActivityTarget | null): string {
  if (target?.path && FILE_VERBS[method]) {
    return `${FILE_VERBS[method]} ${target.label}`;
  }
  return describeRhoMethod(method);
}

type DocLookup = ReadonlyArray<{ id: string; path: string }>;
type ResourceLookup = ReadonlyArray<{ id: string; version?: string; path?: string | null; label?: string | null }>;

function resolveActivityTarget(
  entry: SnapshotActivityEntry,
  docsById: ReadonlyMap<string, string>,
  resourcesByRef: ReadonlyMap<string, string>,
  resourcesById: ReadonlyMap<string, string>,
): ActivityTarget | null {
  const raw = entry as {
    documentId?: unknown;
    resource?: { id?: unknown; version?: unknown };
    compositionId?: unknown;
  };
  if (typeof raw.documentId === 'string') {
    const docPath = docsById.get(raw.documentId);
    if (docPath) {
      return { kind: 'document', path: docPath, documentId: raw.documentId, label: shortFileName(docPath) };
    }
  }
  if (raw.resource && typeof raw.resource.id === 'string') {
    const version = typeof raw.resource.version === 'string' ? raw.resource.version : '';
    const resPath = (version ? resourcesByRef.get(`${raw.resource.id}@${version}`) : undefined)
      ?? resourcesById.get(raw.resource.id);
    if (resPath) {
      return {
        kind: 'resource',
        path: resPath,
        ...(version ? { resource: { id: raw.resource.id, version } } : {}),
        label: shortFileName(resPath),
      };
    }
  }
  const method = entry.method;
  if (method.startsWith('kernel.') || method.startsWith('object.')) return { kind: 'notebook', label: 'Notebook' };
  if (method.startsWith('console.')) return { kind: 'console', label: 'Terminal' };
  if (method === 'graph.read' || method === 'project.graph.read') return { kind: 'graph', label: 'Graph' };
  if (method.startsWith('skill.') || method.startsWith('skills.')) return { kind: 'skills', label: 'Skills' };
  if (method.startsWith('annotation.')) return { kind: 'review', label: 'Review' };
  if (method.startsWith('composition.') || method.startsWith('workspace.')) {
    return {
      kind: 'workspace',
      ...(typeof raw.compositionId === 'string' ? { compositionId: raw.compositionId } : {}),
      label: 'Workspace',
    };
  }
  return null;
}

const STATE_RANK: Record<ExternalAgentState, number> = {
  operating: 0,
  rejected: 1,
  open: 2,
  connected: 3,
  waiting: 4,
  ended: 5,
};

const ownClient = (agent: SnapshotAgent) =>
  agent.client && !/^mcp$/i.test(agent.client.name) ? agent.client : null;

const normalizeKey = (raw: string, resolveBrand?: (name: string) => string | null): string => {
  const brand = resolveBrand?.(raw);
  if (brand) return brand;
  const lower = raw.trim().toLowerCase();
  if (/claude/.test(lower)) return 'claude-code';
  if (/codex/.test(lower)) return 'codex';
  if (/antigravity|\bagy\b/.test(lower)) return 'antigravity';
  if (/\bdsh\b|deepseek.?harness/.test(lower)) return 'deepseek-harness';
  if (/hermes/.test(lower)) return 'hermes';
  if (/opencode|open-code/.test(lower)) return 'opencode';
  if (/workbuddy|work-buddy/.test(lower)) return 'workbuddy';
  return 'name:' + (lower || 'external-agent');
};

const displayFor = (raw: string, resolveName?: (name: string) => string): string => {
  const mapped = workAgent(raw);
  if (mapped !== raw) return mapped;
  return resolveName ? resolveName(raw) : raw;
};

export interface ConnectSummaryOptions {
  agents?: readonly SnapshotAgent[] | null;
  activity?: readonly SnapshotActivityEntry[] | null;
  externalSessions?: readonly ExternalSessionItem[] | null;
  documents?: DocLookup | null;
  resources?: ResourceLookup | null;
  now?: number;
  activeMs?: number;
  rejectedMs?: number;
  resolveBrand?: (name: string) => string | null;
  resolveName?: (name: string) => string;
}

/**
 * Aggregates external Agent grants, live/open native sessions (Claude Code, Codex,
 * DeepSeek Harness, Antigravity), and recent Rho API operations into one glanceable model
 * for both the collapsed Connect icon stack and the expanded Connection & access drawer.
 */
export function buildConnectSummary(options: ConnectSummaryOptions): ConnectSummary {
  const now = options.now ?? Date.now();
  const activeMs = options.activeMs ?? EXTERNAL_AGENT_ACTIVE_MS;
  const rejectedMs = options.rejectedMs ?? EXTERNAL_AGENT_REJECTED_MS;
  const externalGrants = (options.agents ?? []).filter(a => !a.conversationId);
  const externalSessions = (options.externalSessions ?? []).filter(s => !s.conversationId);
  const activityEntries = options.activity ?? [];
  const lastByPrincipal = new Map(activityEntries.map(entry => [entry.principal, entry]));
  const latestCall = new Map<string, SnapshotActivityEntry>();

  const docsById = new Map<string, string>();
  for (const doc of options.documents ?? []) {
    if (doc.id && doc.path) docsById.set(doc.id, doc.path);
  }
  const resourcesByRef = new Map<string, string>();
  const resourcesById = new Map<string, string>();
  for (const res of options.resources ?? []) {
    const resPath = typeof res.path === 'string' && res.path ? res.path : null;
    if (!res.id || !resPath) continue;
    if (res.version) resourcesByRef.set(`${res.id}@${res.version}`, resPath);
    if (!resourcesById.has(res.id)) resourcesById.set(res.id, resPath);
  }

  type Acc = {
    key: string;
    name: string;
    markName: string;
    state: ExternalAgentState;
    operating: boolean;
    windowCount: number;
    sessionCount: number;
    lastAtMs: number;
    lastAt: string | null;
    detail: string;
    lastMethod: string | null;
    lastTarget: ActivityTarget | null;
    recentFiles: TouchedFileRef[];
    clientVersion: string | null;
    methodCount: number;
    sessionId: string | null;
    sessionTitle: string | null;
    where: string | null;
    principals: string[];
  };

  const groups = new Map<string, Acc>();
  const principalMeta = new Map<string, { key: string; name: string; markName: string }>();
  let nextDecayAt: number | null = null;
  const noteDecay = (atMs: number, windowMs = activeMs) => {
    const expires = atMs + windowMs;
    if (expires > now && (nextDecayAt === null || expires < nextDecayAt)) nextDecayAt = expires;
  };

  const ensureGroup = (rawName: string): Acc => {
    const key = normalizeKey(rawName, options.resolveBrand);
    let acc = groups.get(key);
    if (!acc) {
      const name = displayFor(rawName, options.resolveName);
      acc = {
        key,
        name,
        markName: name,
        state: 'ended',
        operating: false,
        windowCount: 0,
        sessionCount: 0,
        lastAtMs: -Infinity,
        lastAt: null,
        detail: '',
        lastMethod: null,
        lastTarget: null,
        recentFiles: [],
        clientVersion: null,
        methodCount: 0,
        sessionId: null,
        sessionTitle: null,
        where: null,
        principals: [],
      };
      groups.set(key, acc);
    }
    return acc;
  };

  const promoteState = (acc: Acc, candidate: ExternalAgentState) => {
    if (STATE_RANK[candidate] < STATE_RANK[acc.state]) acc.state = candidate;
  };

  for (const grant of externalGrants) {
    const client = ownClient(grant);
    const rawName = (client?.name && options.resolveBrand?.(client.name) ? client.name : null)
      ?? grant.label
      ?? client?.name
      ?? 'External Agent';
    const acc = ensureGroup(rawName);
    acc.principals.push(grant.principal);
    principalMeta.set(grant.principal, { key: acc.key, name: acc.name, markName: acc.markName });

    if (!grant.ended) {
      acc.windowCount++;
      acc.methodCount = Math.max(acc.methodCount, grant.methods.length);
    }
    if (client && !acc.clientVersion) {
      acc.clientVersion = client.version ? `${client.name} ${client.version}` : client.name;
    }

    const lastMs = grant.last ? Date.parse(grant.last.at) : NaN;
    const recentCall = !grant.ended && Number.isFinite(lastMs) && now - lastMs < activeMs;
    const recentRejected = !grant.ended && grant.last?.outcome === 'rejected' && Number.isFinite(lastMs) && now - lastMs < rejectedMs;
    if (recentCall) noteDecay(lastMs, activeMs);
    if (recentRejected) noteDecay(lastMs, rejectedMs);

    const state: ExternalAgentState = grant.ended
      ? 'ended'
      : recentRejected
        ? 'rejected'
        : recentCall
          ? 'operating'
          : grant.last
            ? 'connected'
            : 'waiting';
    promoteState(acc, state);
    if (state === 'operating') acc.operating = true;

    if (grant.last && Number.isFinite(lastMs) && lastMs >= acc.lastAtMs) {
      acc.lastAtMs = lastMs;
      acc.lastAt = grant.last.at;
      acc.lastMethod = grant.last.method;
      const latest = lastByPrincipal.get(grant.principal);
      latestCall.delete(acc.key);
      if (latest && latest.at === grant.last.at && latest.method === grant.last.method && latest.outcome === grant.last.outcome) {
        latestCall.set(acc.key, latest);
      }
      acc.detail = grant.last.outcome === 'rejected'
        ? `Refused · ${describeRhoMethod(grant.last.method)}`
        : describeRhoMethod(grant.last.method);
    } else if (!acc.detail) {
      acc.detail = grant.ended ? 'Access ended' : 'Waiting for first call';
    }
  }

  for (const session of externalSessions) {
    const isRunning = session.state === 'running';
    const isOpen = !!session.open;
    if (!isRunning && !isOpen) continue;
    const rawName = workAgent(session.producer);
    const acc = ensureGroup(rawName);
    acc.sessionCount++;
    const sessionMs = Date.parse(session.lastAt);
    const where = session.open?.where ?? session.where ?? rawName;
    if (!acc.sessionId || (isRunning && !acc.operating)) {
      acc.sessionId = session.id;
      acc.sessionTitle = session.title;
      acc.where = where;
    }
    promoteState(acc, isRunning ? 'operating' : 'open');
    if (isRunning) acc.operating = true;
    if (Number.isFinite(sessionMs) && sessionMs > acc.lastAtMs) {
      acc.lastAtMs = sessionMs;
      acc.lastAt = session.lastAt;
      if (!acc.lastMethod || isRunning) {
        acc.detail = isRunning ? `Working in ${where}` : `Open in ${where}`;
      }
    } else if (!acc.detail) {
      acc.detail = isRunning ? `Working in ${where}` : `Open in ${where}`;
    }
  }

  // Recent Rho API operations performed by external Agents, newest first.
  const operations: ExternalOperationItem[] = [];
  const seenFilesByAgent = new Map<string, Set<string>>();
  for (let i = activityEntries.length - 1; i >= 0; i--) {
    const entry = activityEntries[i]!;
    const meta = principalMeta.get(entry.principal);
    if (!meta) continue;
    const atMs = Date.parse(entry.at);
    const live = Number.isFinite(atMs) && now - atMs < activeMs;
    if (live) noteDecay(atMs);
    const rawError = (entry as { errorKind?: unknown }).errorKind;
    const rawLocus = (entry as { locus?: unknown }).locus;
    const locus: ActivityLocus | null = rawLocus && typeof rawLocus === 'object' ? (rawLocus as ActivityLocus) : null;
    const target = resolveActivityTarget(entry, docsById, resourcesByRef, resourcesById);
    let label = describeRhoOperation(entry.method, target);
    if (locus?.kind === 'table' && locus.filter) {
      const opSym = locus.filter.op === 'lt' ? '<' : locus.filter.op === 'gt' ? '>' : locus.filter.op === 'eq' ? '=' : locus.filter.op === 'neq' ? '≠' : locus.filter.op;
      label = `Filtered ${locus.filter.column} ${opSym} ${locus.filter.value ?? ''}`.trim();
    } else if (locus?.kind === 'document' && locus.lines && target?.label) {
      const lr = locus.lines[0] === locus.lines[1] ? `L${locus.lines[0]}` : `L${locus.lines[0]}–${locus.lines[1]}`;
      label = `${locus.action === 'edit' ? 'Edited' : 'Read'} ${target.label} (${lr})`;
    }
    const acc = groups.get(meta.key);
    if (acc) {
      // A failed call may have no recorded target. Never substitute an
      // earlier call to the same method, even within the same millisecond.
      if (latestCall.get(meta.key) === entry && target) {
        acc.lastTarget = target;
        acc.detail = entry.outcome === 'rejected' ? `Refused · ${label}` : label;
      }
      if (target?.path) {
        let seen = seenFilesByAgent.get(meta.key);
        if (!seen) { seen = new Set(); seenFilesByAgent.set(meta.key, seen); }
        if (!seen.has(target.path) && acc.recentFiles.length < 6) {
          seen.add(target.path);
          acc.recentFiles.push({
            path: target.path,
            ...(target.documentId ? { documentId: target.documentId } : {}),
            verb: operationVerb(entry.method, entry.outcome),
            at: entry.at,
            live,
            outcome: entry.outcome,
          });
        }
      }
    }
    if (operations.length < 40) {
      operations.push({
        cursor: entry.cursor,
        principal: entry.principal,
        agentKey: meta.key,
        agentName: meta.name,
        markName: meta.markName,
        method: entry.method,
        label,
        target,
        locus,
        at: entry.at,
        outcome: entry.outcome,
        errorKind: typeof rawError === 'string' ? rawError : null,
        live,
      });
    }
  }

  const agents: ConnectedExternalAgent[] = [...groups.values()]
    .sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || b.lastAtMs - a.lastAtMs || a.name.localeCompare(b.name))
    .map(({ lastAtMs: _ignore, ...rest }) => rest);

  // Collapsed icon stack shows only non-ended connected/open/operating/rejected external Agents.
  const badgeAgents = agents.filter(a => a.state !== 'ended');
  const operatingCount = badgeAgents.filter(a => a.operating).length;
  const activeCount = badgeAgents.length;
  const rejectedCount = badgeAgents.filter(a => a.state === 'rejected').length;

  // Headline: prefer the newest live Rho call (< activeMs), else a currently running external session,
  // else a recent rejected call so the person sees issues immediately.
  let headline: ConnectSummary['headline'] = null;
  const liveOp = operations.find(op => op.live);
  if (liveOp) {
    const linked = agents.find(a => a.key === liveOp.agentKey);
    headline = {
      agentName: liveOp.agentName,
      markName: liveOp.markName,
      text: liveOp.outcome === 'rejected' ? `Refused · ${liveOp.label}` : liveOp.label,
      at: liveOp.at,
      outcome: liveOp.outcome === 'rejected' ? 'rejected' : 'operating',
      sessionId: linked?.sessionId ?? null,
    };
  } else {
    const runningAgent = badgeAgents.find(a => a.operating);
    if (runningAgent && runningAgent.lastAt) {
      headline = {
        agentName: runningAgent.name,
        markName: runningAgent.markName,
        text: runningAgent.detail || 'Working now',
        at: runningAgent.lastAt,
        outcome: 'operating',
        sessionId: runningAgent.sessionId,
      };
    } else {
      const rejectedAgent = badgeAgents.find(a => a.state === 'rejected');
      if (rejectedAgent && rejectedAgent.lastAt) {
        headline = {
          agentName: rejectedAgent.name,
          markName: rejectedAgent.markName,
          text: rejectedAgent.detail || 'Last call refused',
          at: rejectedAgent.lastAt,
          outcome: 'rejected',
          sessionId: rejectedAgent.sessionId,
        };
      }
    }
  }

  return {
    badgeAgents,
    agents,
    operations,
    operatingCount,
    activeCount,
    rejectedCount,
    headline,
    nextDecayAt,
  };
}
