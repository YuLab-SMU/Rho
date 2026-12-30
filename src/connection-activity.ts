import type { RhoOutput } from './contracts/contract.generated.js';
import { workAgent } from './external-work.js';

export type SnapshotAgent = NonNullable<RhoOutput<'observation.snapshot'>['agents']>[number];
export type SnapshotActivityEntry = NonNullable<RhoOutput<'observation.snapshot'>['activity']>['entries'][number];
export type ExternalSessionItem = RhoOutput<'agent.sessions.list'>['sessions'][number];

// The 15-second window is strictly a recent-activity hint ("just called Rho"),
// never the sole determinant of whether a persistent MCP Agent is connected or working.
export const EXTERNAL_AGENT_ACTIVE_MS = 15_000;
// A refused call surfaces as an error indicator for this window without erasing connection state.
export const EXTERNAL_AGENT_REJECTED_MS = 120_000;

/**
 * Six distinct, honest external-Agent lifecycle states:
 * - working: confirmed execution, running session, active note claim, declared active task, or recent Rho call (<15s)
 * - idle: confirmed live persistent MCP connection or open external window, currently no active execution
 * - connected: confirmed live persistent MCP connection just initialized (no calls yet) or active observation evidence
 * - authorized: valid non-expired project grant exists, no connection or calls observed yet
 * - unknown: short-lived `rho tool` call past recent window, expired MCP heartbeat without clean close, or historical grant without live transport proof
 * - disconnected: explicit MCP disconnect, closed binding/window, or expired grant
 */
export type ExternalAgentState = 'working' | 'idle' | 'connected' | 'authorized' | 'unknown' | 'disconnected';
export type ExternalAgentTransport = 'mcp-stdio' | 'cli-oneshot' | 'native' | 'unknown';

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
  /** Annotation id when recorded in activity. */
  annotationId?: string;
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

export interface ExternalAgentError {
  method: string;
  label: string;
  errorKind: string | null;
  at: string;
}

export interface ConnectedExternalAgent {
  /** Per-instance unique key (e.g. 'principal:agent:abc...' or 'session:x-...'). Never collapses distinct windows/threads by brand alone. */
  key: string;
  /** Normalized Agent brand family key (e.g. 'codex', 'claude-code', 'antigravity') for icons and optional grouping. */
  familyKey: string;
  /** Human-readable display name (includes instance disambiguator when multiple instances share a brand). */
  name: string;
  /** Brand display name without instance suffix (e.g. 'Codex'). */
  brandName: string;
  /** Distinct session/grant label (e.g. 'codex-pca') when meaningful. */
  instanceLabel: string | null;
  /** Raw token passed to ProviderMark / brand lookup. */
  markName: string;
  /** Six-state honest lifecycle state. */
  state: ExternalAgentState;
  /** True when actively executing or calling Rho right now (`state === 'working'`). */
  operating: boolean;
  /** True when genuinely online right now (`working | idle | connected`). */
  online: boolean;
  /** True ONLY during the 15-second recent-activity pulse after a Rho API call. */
  recentActivity: boolean;
  /** Recent rejected Rho call (orthogonal to connection state). */
  recentError: ExternalAgentError | null;
  /** Observed transport mechanism separating persistent MCP from short-lived `rho tool` CLI calls. */
  transport: ExternalAgentTransport;
  /** Count of live confirmed persistent MCP connections for this identity right now. */
  activeConnections: number;
  /** Number of non-ended MCP/CLI connection grants represented by this entry. */
  windowCount: number;
  /** Number of active/open external native sessions represented by this entry. */
  sessionCount: number;
  /** Latest ISO timestamp observed across calls, presence, or external sessions. */
  lastAt: string | null;
  /** Task-oriented human summary when declared (task map / claimed sticky note / workspace title / notebook purpose). */
  taskSummary: string | null;
  /** Human-readable summary of the latest operation or session state. */
  detail: string;
  /** Raw Rho method name when the latest signal came from an API call. */
  lastMethod: string | null;
  /** Resolved target for the latest Rho API call, when known. */
  lastTarget: ActivityTarget | null;
  /** Latest Studio workspace composition created or modified by this Agent, when known. */
  activeWorkspaceId: string | null;
  /** Project files recently touched by this Agent's Rho calls, newest first. */
  recentFiles: TouchedFileRef[];
  /** Client product/version reported via MCP initialize, when non-generic. */
  clientVersion: string | null;
  /** Max authorized method count across grants for this identity. */
  methodCount: number;
  /** External session id to jump to in the Agent panel, when available. */
  sessionId: string | null;
  /** Session title or where label when linked to a native or MCP-projected session. */
  sessionTitle: string | null;
  where: string | null;
  /** Underlying external principal(s) for this entry. */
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
  familyKey: string;
  agentName: string;
  markName: string;
  method: string;
  label: string;
  /** True for low-level plumbing RPCs (capability.index / capability.resolve / graph.digest) that belong in expandable details. */
  technical: boolean;
  target: ActivityTarget | null;
  locus: ActivityLocus | null;
  at: string;
  outcome: 'returned' | 'rejected';
  errorKind: string | null;
  live: boolean;
}

export interface ConnectSummary {
  /** External Agents visible in active status surfaces (excluding purely disconnected historical grants). */
  badgeAgents: ConnectedExternalAgent[];
  /** All external Agents known to this project (including disconnected/expired grants, sorted by priority then recency). */
  agents: ConnectedExternalAgent[];
  /** Recent Rho API operations performed by external Agents, newest first. */
  operations: ExternalOperationItem[];
  /** Total external Agents currently working. */
  operatingCount: number;
  /** Total external Agents confirmed online (working, idle, or connected). */
  onlineCount: number;
  /** Total non-disconnected external Agents tracked on this project. */
  activeCount: number;
  /** Total external Agents with a recent rejected call. */
  rejectedCount: number;
  /** Most recent live operation or running/connected Agent for quick glance display. */
  headline: {
    agentKey: string;
    agentName: string;
    markName: string;
    text: string;
    at: string;
    outcome: 'operating' | 'rejected' | 'returned';
    sessionId: string | null;
  } | null;
  /** Next timestamp (ms) when a recent-activity or recent-error pulse will settle, for timer scheduling. */
  nextDecayAt: number | null;
}

const TECHNICAL_METHODS = new Set([
  'capability.index',
  'capability.list',
  'capability.resolve',
  'graph.digest',
  'graph.read',
  'project.graph.read',
  'protocol.describe',
  'protocol.validate',
  'observation.snapshot',
  'binding.list',
  'binding.activity',
]);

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
  'data.diff': 'Diffed table files',
  'data.plot': 'Plotted table data',
  'resource.list': 'Listed project files',
  'resource.read': 'Read project file',
  'resource.register': 'Registered result file',
  'resource.capture': 'Captured file snapshot',
  'resource.write': 'Conditionally wrote project file',
  'media.describe': 'Inspected image',
  'table.describe': 'Inspected table',
  'figure.describe': 'Inspected figure',
  'composition.read': 'Read Studio layout',
  'composition.put': 'Updated Studio layout',
  'composition.apply': 'Updated Studio workspace',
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
  'annotation.list': 'Listed sticky notes',
  'annotation.read': 'Read sticky note',
  'annotation.create': 'Added sticky note',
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
  'task.map.declare': 'Updated task progress',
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

export function isTechnicalRhoMethod(method: string): boolean {
  return TECHNICAL_METHODS.has(method);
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
  'data.diff': 'Diffed',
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
  'data.diff': 'Diffed',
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
  if (target?.kind === 'workspace' && target.label && target.label !== 'Workspace' && method === 'composition.apply') {
    return `Updated workspace ${target.label}`;
  }
  return describeRhoMethod(method);
}

type DocLookup = ReadonlyArray<{ id: string; path: string }>;
type ResourceLookup = ReadonlyArray<{ id: string; version?: string; path?: string | null; label?: string | null; provenance?: unknown }>;
type CompositionLookup = ReadonlyArray<{ compositionId: string; title?: string | null; author?: string; createdBy?: string | null; updatedAt?: string; acknowledgedAt?: string }>;
type AnnotationLookup = ReadonlyArray<{
  annotationId?: string;
  status?: string;
  intent?: string;
  claim?: { principal?: string; label?: string; expiresAt?: string; claimedAt?: string } | null;
  messages?: ReadonlyArray<{ draft?: { text?: string } }>;
}>;
type TaskMapLookup = {
  items?: ReadonlyArray<{ id?: string; title?: string; label?: string; state?: string; status?: string; author?: string; updatedBy?: string }>;
  goal?: string;
} | null;

function resolveActivityTarget(
  entry: SnapshotActivityEntry,
  docsById: ReadonlyMap<string, string>,
  resourcesByRef: ReadonlyMap<string, string>,
  resourcesById: ReadonlyMap<string, string>,
  compositionTitleById: ReadonlyMap<string, string>,
): ActivityTarget | null {
  const raw = entry as {
    documentId?: unknown;
    resource?: { id?: unknown; version?: unknown };
    compositionId?: unknown;
    annotationId?: unknown;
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
  if (method.startsWith('annotation.')) {
    return {
      kind: 'review',
      ...(typeof raw.annotationId === 'string' ? { annotationId: raw.annotationId } : {}),
      label: typeof raw.annotationId === 'string' ? `Sticky note ${raw.annotationId}` : 'Sticky note',
    };
  }
  if (method.startsWith('composition.') || method.startsWith('workspace.')) {
    const cid = typeof raw.compositionId === 'string' ? raw.compositionId : undefined;
    return {
      kind: 'workspace',
      ...(cid ? { compositionId: cid } : {}),
      label: (cid ? compositionTitleById.get(cid) ?? cid : null) ?? 'Workspace',
    };
  }
  return null;
}

const STATE_RANK: Record<ExternalAgentState, number> = {
  working: 0,
  idle: 1,
  connected: 2,
  unknown: 3,
  authorized: 4,
  disconnected: 5,
};

const ownClient = (agent: SnapshotAgent) =>
  agent.client && !/^(?:mcp|rho tool|rho-tool|rho-mcp)$/i.test(agent.client.name) ? agent.client : null;

const normalizeFamilyKey = (raw: string, resolveBrand?: (name: string) => string | null): string => {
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
  if (/cursor/.test(lower)) return 'cursor';
  return 'name:' + (lower || 'external-agent');
};

const displayFor = (raw: string, resolveName?: (name: string) => string): string => {
  const mapped = workAgent(raw);
  if (mapped !== raw) return mapped;
  return resolveName ? resolveName(raw) : raw;
};

const isGenericInstanceLabel = (label: string | null | undefined, brandName: string, familyKey: string): boolean => {
  if (!label) return true;
  const clean = label.trim().toLowerCase().replace(/[\s_]+/g, '-');
  if (!clean) return true;
  const brandClean = brandName.trim().toLowerCase().replace(/[\s_]+/g, '-');
  return clean === brandClean || clean === familyKey || clean === 'mcp' || clean === 'agent' || clean === 'external-agent';
};

export interface ConnectSummaryOptions {
  agents?: readonly SnapshotAgent[] | null;
  activity?: readonly SnapshotActivityEntry[] | null;
  externalSessions?: readonly ExternalSessionItem[] | null;
  documents?: DocLookup | null;
  resources?: ResourceLookup | null;
  compositions?: CompositionLookup | null;
  annotations?: AnnotationLookup | null;
  taskMap?: TaskMapLookup;
  activeKernelPrincipals?: ReadonlySet<string> | null;
  now?: number;
  activeMs?: number;
  rejectedMs?: number;
  resolveBrand?: (name: string) => string | null;
  resolveName?: (name: string) => string;
}

const ACTIVE_TASK_STATE_RE = /^(?:in[-_\s]?progress|running|active|working|doing|current)$/i;

/**
 * Aggregates external Agent grants, live persistent MCP connections, short-lived CLI calls,
 * live/open native sessions, active note claims, and recent Rho API operations into one honest
 * per-instance model (never collapsing separate Codex/Claude windows purely by brand name).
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
    const origPath = (res.provenance as { originalPath?: string } | undefined)?.originalPath;
    const resPath = (typeof origPath === 'string' && origPath ? origPath : null)
      ?? (typeof res.path === 'string' && res.path ? res.path : null);
    if (!res.id || !resPath) continue;
    if (res.version) resourcesByRef.set(`${res.id}@${res.version}`, resPath);
    if (!resourcesById.has(res.id)) resourcesById.set(res.id, resPath);
  }
  const compositionTitleById = new Map<string, string>();
  const latestWorkspaceByPrincipal = new Map<string, string>();
  for (const comp of options.compositions ?? []) {
    if (!comp?.compositionId) continue;
    if (typeof comp.title === 'string' && comp.title.trim()) {
      compositionTitleById.set(comp.compositionId, comp.title.trim());
    }
    const owner = comp.author || comp.createdBy;
    if (typeof owner === 'string' && owner.startsWith('agent:')) {
      latestWorkspaceByPrincipal.set(owner, comp.compositionId);
    }
  }

  // Active unexpired sticky-note claims by external principal -> concrete work evidence!
  const activeClaimByPrincipal = new Map<string, { annotationId: string; summary: string; expiresAtMs: number }>();
  for (const thread of options.annotations ?? []) {
    if (!thread || thread.status === 'resolved' || !thread.claim?.principal) continue;
    const expMs = thread.claim.expiresAt ? Date.parse(thread.claim.expiresAt) : 0;
    if (!Number.isFinite(expMs) || expMs <= now) continue;
    const rawIntent = typeof thread.intent === 'string' && thread.intent.trim()
      ? thread.intent.trim()
      : String(thread.messages?.[0]?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
    const summary = rawIntent
      ? `Handling note: ${rawIntent.slice(0, 64)}${rawIntent.length > 64 ? '…' : ''}`
      : `Handling sticky note ${thread.annotationId ?? ''}`.trim();
    activeClaimByPrincipal.set(thread.claim.principal, {
      annotationId: thread.annotationId ?? '',
      summary,
      expiresAtMs: expMs,
    });
  }

  // Active in-progress declared task items by author principal -> concrete work evidence!
  const activeTaskByPrincipal = new Map<string, string>();
  for (const item of options.taskMap?.items ?? []) {
    const state = String(item?.state ?? item?.status ?? '');
    if (!ACTIVE_TASK_STATE_RE.test(state)) continue;
    const who = item?.updatedBy ?? item?.author;
    const text = String(item?.title ?? item?.label ?? '').trim();
    if (who && who.startsWith('agent:') && text) {
      activeTaskByPrincipal.set(who, text.slice(0, 80));
    }
  }

  type Acc = {
    key: string;
    familyKey: string;
    name: string;
    brandName: string;
    instanceLabel: string | null;
    markName: string;
    state: ExternalAgentState;
    operating: boolean;
    online: boolean;
    recentActivity: boolean;
    recentError: ExternalAgentError | null;
    transport: ExternalAgentTransport;
    activeConnections: number;
    windowCount: number;
    sessionCount: number;
    lastAtMs: number;
    lastAt: string | null;
    taskSummary: string | null;
    detail: string;
    lastMethod: string | null;
    lastTarget: ActivityTarget | null;
    activeWorkspaceId: string | null;
    recentFiles: TouchedFileRef[];
    clientVersion: string | null;
    methodCount: number;
    sessionId: string | null;
    sessionTitle: string | null;
    where: string | null;
    principals: string[];
  };

  const entries = new Map<string, Acc>();
  const principalToKey = new Map<string, string>();
  let nextDecayAt: number | null = null;
  const noteDecay = (atMs: number, windowMs = activeMs) => {
    const expires = atMs + windowMs;
    if (expires > now && (nextDecayAt === null || expires < nextDecayAt)) nextDecayAt = expires;
  };

  // Map MCP-projected sessions (`where === 'Rho CLI / MCP'` where `sessionId === principal`) so
  // each principal gets its exact projected session link without collapsing across other principals.
  const mcpSessionByPrincipal = new Map<string, ExternalSessionItem>();
  for (const s of externalSessions) {
    if (s.sessionId && s.sessionId.startsWith('agent:')) {
      mcpSessionByPrincipal.set(s.sessionId, s);
    }
  }

  for (const grant of externalGrants) {
    const client = ownClient(grant);
    const rawBrandSource = (client?.name && options.resolveBrand?.(client.name) ? client.name : null)
      ?? (grant.label && options.resolveBrand?.(grant.label) ? grant.label : null)
      ?? client?.name
      ?? grant.label
      ?? 'External Agent';
    const familyKey = normalizeFamilyKey(rawBrandSource, options.resolveBrand);
    const brandName = displayFor(rawBrandSource, options.resolveName);
    const rawInstanceLabel = grant.label && !isGenericInstanceLabel(grant.label, brandName, familyKey)
      ? grant.label.trim()
      : null;

    const grantAny = grant as SnapshotAgent & {
      transport?: ExternalAgentTransport;
      activeConnections?: number;
      connections?: Array<{
        connectionId: string;
        transport: 'mcp-stdio' | 'cli-oneshot';
        status: 'connected' | 'stale' | 'disconnected' | 'oneshot';
        connectedAt: string;
        lastSeenAt: string;
        lastCallAt?: string | null;
        disconnectedAt?: string | null;
      }>;
    };
    const connections = Array.isArray(grantAny.connections) ? grantAny.connections : [];
    const activeConnections = typeof grantAny.activeConnections === 'number'
      ? grantAny.activeConnections
      : connections.filter(c => c.status === 'connected').length;
    const transport: ExternalAgentTransport = grantAny.transport === 'mcp-stdio' || grantAny.transport === 'cli-oneshot'
      ? grantAny.transport
      : grant.client?.name?.toLowerCase() === 'rho tool'
        ? 'cli-oneshot'
        : connections[0]?.transport ?? 'unknown';

    const lastCallMs = grant.last ? Date.parse(grant.last.at) : NaN;
    const latestConnMs = connections[0]?.lastSeenAt ? Date.parse(connections[0].lastSeenAt) : NaN;
    const latestTsMs = Math.max(
      Number.isFinite(lastCallMs) ? lastCallMs : -Infinity,
      Number.isFinite(latestConnMs) ? latestConnMs : -Infinity,
    );
    const recentCall = !grant.ended && grant.last?.outcome !== 'rejected' && Number.isFinite(lastCallMs) && now - lastCallMs < activeMs;
    const recentRejected = !grant.ended && grant.last?.outcome === 'rejected' && Number.isFinite(lastCallMs) && now - lastCallMs < rejectedMs;
    if (recentCall) noteDecay(lastCallMs, activeMs);
    if (recentRejected) noteDecay(lastCallMs, rejectedMs);

    const activeClaim = activeClaimByPrincipal.get(grant.principal) ?? null;
    if (activeClaim) noteDecay(activeClaim.expiresAtMs, 0);
    const activeTask = activeTaskByPrincipal.get(grant.principal) ?? null;
    const hasKernelWork = Boolean(options.activeKernelPrincipals?.has(grant.principal));
    const linkedMcpSession = mcpSessionByPrincipal.get(grant.principal) ?? null;
    const sessionRunning = !recentRejected && linkedMcpSession?.state === 'running';
    const hasExplicitDisconnect = connections.length > 0
      && activeConnections === 0
      && connections.every(c => c.status === 'disconnected');
    const hasStaleHeartbeat = connections.length > 0
      && activeConnections === 0
      && connections.some(c => c.status === 'stale');

    let state: ExternalAgentState;
    if (grant.ended) {
      state = 'disconnected';
    } else if (recentCall || hasKernelWork || activeClaim || activeTask || sessionRunning) {
      state = 'working';
    } else if (activeConnections > 0) {
      state = grant.last ? 'idle' : 'connected';
    } else if (hasExplicitDisconnect) {
      state = 'disconnected';
    } else if (transport === 'cli-oneshot' && grant.last) {
      state = 'unknown';
    } else if (hasStaleHeartbeat || grant.last) {
      state = 'unknown';
    } else {
      state = 'authorized';
    }

    const recentError: ExternalAgentError | null = recentRejected && grant.last
      ? {
          method: grant.last.method,
          label: describeRhoMethod(grant.last.method),
          errorKind: (lastByPrincipal.get(grant.principal) as { errorKind?: string } | undefined)?.errorKind ?? null,
          at: grant.last.at,
        }
      : null;

    const taskSummary = recentError
      ? null
      : (activeClaim?.summary
        ?? activeTask
        ?? (linkedMcpSession?.title && !linkedMcpSession.title.endsWith('workspace session') ? linkedMcpSession.title : null)
        ?? null);

    let detail = '';
    if (taskSummary) {
      detail = taskSummary;
    } else if (recentError) {
      detail = `Refused · ${recentError.label}`;
    } else if (grant.last) {
      detail = describeRhoMethod(grant.last.method);
    } else if (state === 'disconnected') {
      detail = grant.ended ? 'Access ended' : 'Disconnected';
    } else if (state === 'connected') {
      detail = 'Connected via MCP · ready';
    } else if (state === 'idle') {
      detail = 'Connected via MCP · idle';
    } else if (state === 'unknown') {
      detail = transport === 'cli-oneshot'
        ? 'Called via CLI tool · current status unknown'
        : 'Connection unconfirmed · status unknown';
    } else {
      detail = 'Authorized · waiting to connect';
    }

    const key = `principal:${grant.principal}`;
    const latest = lastByPrincipal.get(grant.principal);
    if (grant.last && latest && latest.at === grant.last.at && latest.method === grant.last.method && latest.outcome === grant.last.outcome) {
      latestCall.set(key, latest);
    }

    const activeWorkspaceId = latestWorkspaceByPrincipal.get(grant.principal) ?? null;
    const acc: Acc = {
      key,
      familyKey,
      name: brandName,
      brandName,
      instanceLabel: rawInstanceLabel,
      markName: brandName,
      state,
      operating: state === 'working',
      online: state === 'working' || state === 'idle' || state === 'connected',
      recentActivity: recentCall,
      recentError,
      transport,
      activeConnections,
      windowCount: grant.ended ? 0 : Math.max(1, activeConnections),
      sessionCount: linkedMcpSession ? 1 : 0,
      lastAtMs: latestTsMs,
      lastAt: Number.isFinite(latestTsMs) ? new Date(latestTsMs).toISOString() : null,
      taskSummary,
      detail,
      lastMethod: grant.last?.method ?? null,
      lastTarget: null,
      activeWorkspaceId,
      recentFiles: [],
      clientVersion: client ? (client.version ? `${client.name} ${client.version}` : client.name) : null,
      methodCount: grant.ended ? 0 : grant.methods.length,
      sessionId: linkedMcpSession?.id ?? null,
      sessionTitle: linkedMcpSession?.title ?? null,
      where: transport === 'mcp-stdio' ? 'MCP' : transport === 'cli-oneshot' ? 'CLI · rho tool' : (linkedMcpSession?.where ?? null),
      principals: [grant.principal],
    };
    entries.set(key, acc);
    principalToKey.set(grant.principal, key);
  }

  // Native external sessions (each distinct window/thread keeps its own identity — never merged by brand).
  for (const session of externalSessions) {
    if (session.sessionId && principalToKey.has(session.sessionId)) continue;
    const isRunning = session.state === 'running';
    const isOpen = Boolean(session.open);
    if (!isRunning && !isOpen) continue;
    const rawName = workAgent(session.producer);
    const familyKey = normalizeFamilyKey(rawName, options.resolveBrand);
    const brandName = displayFor(rawName, options.resolveName);
    const where = session.open?.where ?? session.where ?? brandName;
    const sessionMs = Date.parse(session.lastAt);
    const state: ExternalAgentState = isRunning ? 'working' : 'idle';
    const key = `session:${session.id}`;
    entries.set(key, {
      key,
      familyKey,
      name: brandName,
      brandName,
      instanceLabel: session.title && session.title !== brandName ? session.title.slice(0, 32) : (where !== brandName ? where : null),
      markName: brandName,
      state,
      operating: isRunning,
      online: true,
      recentActivity: isRunning,
      recentError: null,
      transport: 'native',
      activeConnections: 1,
      windowCount: 0,
      sessionCount: 1,
      lastAtMs: Number.isFinite(sessionMs) ? sessionMs : -Infinity,
      lastAt: Number.isFinite(sessionMs) ? session.lastAt : null,
      taskSummary: session.title || null,
      detail: isRunning
        ? (session.title ? `${session.title} · Working in ${where}` : `Working in ${where}`)
        : (session.title ? `${session.title} · Idle in ${where}` : `Open in ${where}`),
      lastMethod: null,
      lastTarget: null,
      activeWorkspaceId: null,
      recentFiles: [],
      clientVersion: null,
      methodCount: 0,
      sessionId: session.id,
      sessionTitle: session.title,
      where,
      principals: [],
    });
  }

  // Disambiguate display names when multiple entries share the same Agent brand (e.g. two Codex windows).
  const countByFamily = new Map<string, number>();
  for (const acc of entries.values()) {
    countByFamily.set(acc.familyKey, (countByFamily.get(acc.familyKey) ?? 0) + 1);
  }
  const indexByFamily = new Map<string, number>();
  for (const acc of entries.values()) {
    if ((countByFamily.get(acc.familyKey) ?? 0) > 1) {
      const idx = (indexByFamily.get(acc.familyKey) ?? 0) + 1;
      indexByFamily.set(acc.familyKey, idx);
      acc.name = acc.instanceLabel ? `${acc.brandName} · ${acc.instanceLabel}` : `${acc.brandName} #${idx}`;
    } else if (acc.instanceLabel && acc.transport !== 'native') {
      acc.name = `${acc.brandName} · ${acc.instanceLabel}`;
    }
  }

  // Recent Rho API operations performed by external Agents, newest first.
  const operations: ExternalOperationItem[] = [];
  const seenFilesByAgent = new Map<string, Set<string>>();
  for (let i = activityEntries.length - 1; i >= 0; i--) {
    const entry = activityEntries[i]!;
    const agentKey = principalToKey.get(entry.principal);
    if (!agentKey) continue;
    const acc = entries.get(agentKey);
    if (!acc) continue;
    const atMs = Date.parse(entry.at);
    const live = Number.isFinite(atMs) && now - atMs < activeMs;
    if (live) noteDecay(atMs);
    const rawError = (entry as { errorKind?: unknown }).errorKind;
    const rawLocus = (entry as { locus?: unknown }).locus;
    const locus: ActivityLocus | null = rawLocus && typeof rawLocus === 'object' ? (rawLocus as ActivityLocus) : null;
    const target = resolveActivityTarget(entry, docsById, resourcesByRef, resourcesById, compositionTitleById);
    let label = describeRhoOperation(entry.method, target);
    if (locus?.kind === 'table' && locus.filter) {
      const opSym = locus.filter.op === 'lt' ? '<' : locus.filter.op === 'gt' ? '>' : locus.filter.op === 'eq' ? '=' : locus.filter.op === 'neq' ? '≠' : locus.filter.op;
      label = `Filtered ${locus.filter.column} ${opSym} ${locus.filter.value ?? ''}`.trim();
    } else if (locus?.kind === 'document' && locus.lines && target?.label) {
      const lr = locus.lines[0] === locus.lines[1] ? `L${locus.lines[0]}` : `L${locus.lines[0]}–${locus.lines[1]}`;
      label = `${locus.action === 'edit' ? 'Edited' : 'Read'} ${target.label} (${lr})`;
    }
    // Track latest touched workspace per Agent identity.
    if (!acc.activeWorkspaceId && target?.kind === 'workspace' && target.compositionId && entry.outcome === 'returned') {
      acc.activeWorkspaceId = target.compositionId;
    }
    // A failed call may have no recorded target. Never substitute an earlier call to the same method.
    if (latestCall.get(agentKey) === entry && target) {
      acc.lastTarget = target;
      if (!acc.taskSummary) {
        acc.detail = entry.outcome === 'rejected' ? `Refused · ${label}` : label;
      }
      if (acc.recentError && entry.outcome === 'rejected') {
        acc.recentError = {
          method: entry.method,
          label,
          errorKind: typeof rawError === 'string' ? rawError : null,
          at: entry.at,
        };
      }
    }
    if (target?.path) {
      let seen = seenFilesByAgent.get(agentKey);
      if (!seen) { seen = new Set(); seenFilesByAgent.set(agentKey, seen); }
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
    if (operations.length < 40) {
      operations.push({
        cursor: entry.cursor,
        principal: entry.principal,
        agentKey,
        familyKey: acc.familyKey,
        agentName: acc.name,
        markName: acc.markName,
        method: entry.method,
        label,
        technical: isTechnicalRhoMethod(entry.method),
        target,
        locus,
        at: entry.at,
        outcome: entry.outcome,
        errorKind: typeof rawError === 'string' ? rawError : null,
        live,
      });
    }
  }

  const agents: ConnectedExternalAgent[] = [...entries.values()]
    .sort((a, b) => STATE_RANK[a.state] - STATE_RANK[b.state] || b.lastAtMs - a.lastAtMs || a.name.localeCompare(b.name))
    .map(({ lastAtMs: _ignore, ...rest }) => rest);

  // Active status surfaces include all non-disconnected external Agents.
  const badgeAgents = agents.filter(a => a.state !== 'disconnected');
  const operatingCount = badgeAgents.filter(a => a.operating).length;
  const onlineCount = badgeAgents.filter(a => a.online).length;
  const activeCount = badgeAgents.length;
  const rejectedCount = badgeAgents.filter(a => a.recentError !== null).length;

  // Headline: prefer task-oriented working Agent, else newest substantive live op, else any live op, else online/error Agent.
  let headline: ConnectSummary['headline'] = null;
  const workingAgent = badgeAgents.find(a => a.state === 'working');
  const liveSubstantiveOp = operations.find(op => op.live && !op.technical);
  const liveOp = liveSubstantiveOp ?? operations.find(op => op.live);
  if (workingAgent && workingAgent.taskSummary && workingAgent.lastAt) {
    headline = {
      agentKey: workingAgent.key,
      agentName: workingAgent.name,
      markName: workingAgent.markName,
      text: workingAgent.taskSummary,
      at: workingAgent.lastAt,
      outcome: 'operating',
      sessionId: workingAgent.sessionId,
    };
  } else if (liveOp) {
    const linked = agents.find(a => a.key === liveOp.agentKey);
    headline = {
      agentKey: liveOp.agentKey,
      agentName: liveOp.agentName,
      markName: liveOp.markName,
      text: liveOp.outcome === 'rejected' ? `Refused · ${liveOp.label}` : liveOp.label,
      at: liveOp.at,
      outcome: liveOp.outcome === 'rejected' ? 'rejected' : 'operating',
      sessionId: linked?.sessionId ?? null,
    };
  } else if (workingAgent && workingAgent.lastAt) {
    headline = {
      agentKey: workingAgent.key,
      agentName: workingAgent.name,
      markName: workingAgent.markName,
      text: workingAgent.detail || 'Working now',
      at: workingAgent.lastAt,
      outcome: 'operating',
      sessionId: workingAgent.sessionId,
    };
  } else {
    const onlineAgent = badgeAgents.find(a => a.online);
    if (onlineAgent && onlineAgent.lastAt) {
      headline = {
        agentKey: onlineAgent.key,
        agentName: onlineAgent.name,
        markName: onlineAgent.markName,
        text: onlineAgent.taskSummary || onlineAgent.detail || 'Connected',
        at: onlineAgent.lastAt,
        outcome: onlineAgent.recentError ? 'rejected' : 'returned',
        sessionId: onlineAgent.sessionId,
      };
    } else {
      const errorAgent = badgeAgents.find(a => a.recentError !== null);
      if (errorAgent && errorAgent.recentError) {
        headline = {
          agentKey: errorAgent.key,
          agentName: errorAgent.name,
          markName: errorAgent.markName,
          text: `Refused · ${errorAgent.recentError.label}`,
          at: errorAgent.recentError.at,
          outcome: 'rejected',
          sessionId: errorAgent.sessionId,
        };
      }
    }
  }

  return {
    badgeAgents,
    agents,
    operations,
    operatingCount,
    onlineCount,
    activeCount,
    rejectedCount,
    headline,
    nextDecayAt,
  };
}
