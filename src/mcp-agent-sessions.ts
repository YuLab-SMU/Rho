import { printedParts } from './cell-output.js';
import { externalSessionId, externalSessionLimits, type ExternalResult, type ExternalSessionSummary, type ExternalTool, type ExternalTurn } from '@rho-workspace/plugin-agent/external-session';
import type { RhoOutput } from './contracts/contract.generated.js';
import { describeRhoOperation, isTechnicalRhoMethod, shortFileName } from './connection-activity.js';
import { MCP_SESSION_WHERE } from './external-work.js';
import { activeAssignments, latestParticipation, type WorkspaceParticipation, type AssignmentMap, type AssignmentNote } from './external-progress.js';
import type { Principal } from './state.js';

export { MCP_SESSION_WHERE };

type KernelCell = RhoOutput<'kernel.read'>['cells'][number];

export interface ObservedActivityEntry {
  cursor: number;
  principal: string;
  method: string;
  at: string;
  outcome: string;
  errorKind?: string;
  returnedVersion?: number;
  operationId?: string;
  documentId?: string;
  resource?: { id?: string; version?: string };
  compositionId?: string;
  annotationId?: string;
  contextId?: string;
}

export interface McpSessionWorkspaceRef extends WorkspaceParticipation {
  title?: string;
  purpose?: string;
}

export type McpSessionAnnotationRef = AssignmentNote;
export type McpSessionTaskMapRef = AssignmentMap;

const cut = (text: string, max: number) =>
  text.length <= max ? text : text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';

const GENERIC_CLIENTS = new Set(['rho-tool', 'rho tool', 'rho-mcp', 'mcp', 'cli', 'agent', 'rho']);
const PASSIVE_READ_PROBES = new Set([
  'document.read',
  'document.history',
  'resource.read',
  'resource.list',
  'project.entries',
  'project.paths',
  'project.runs',
  'kernel.read',
  'composition.read',
  'annotation.list',
  'annotation.read',
  'task.map.read',
  'skill.list',
  'skill.read',
  'skills.list',
  'skills.read',
  'console.list',
  'console.output',
  'console.terminal.read',
  'console.terminal.screen',
  'console.terminal.commands',
  'context.read',
  'action.observe',
  'action.output',
  'interaction.selection.read',
  'workspace.observe',
]);
const isSessionStartingCall = (method: string) =>
  !isTechnicalRhoMethod(method) && !PASSIVE_READ_PROBES.has(method);

export function normalizeMcpProducer(principal: Pick<Principal, 'label' | 'client'>): string {
  const clientName = typeof principal.client === 'string'
    ? principal.client
    : principal.client && typeof principal.client === 'object' && 'name' in principal.client
      ? String((principal.client as { name?: unknown }).name ?? '')
      : '';
  const cleanClient = clientName.trim().toLowerCase().replace(/\s+/g, '-');
  const cleanLabel = (principal.label || '').trim().toLowerCase();
  const raw = (cleanClient && !GENERIC_CLIENTS.has(cleanClient) ? cleanClient : '') || cleanLabel || cleanClient;
  if (!raw) return 'mcp';
  if (raw.includes('antigravity') || raw === 'agy') return 'antigravity';
  if (raw.includes('claude')) return 'claude-code';
  if (raw.includes('codex')) return 'codex';
  if (raw.includes('opencode')) return 'opencode';
  if (raw.includes('workbuddy') || raw.includes('codebuddy')) return 'workbuddy';
  if (raw === 'dsh' || raw.includes('deepseek')) return 'dsh';
  if (raw.includes('cursor')) return 'cursor';
  const slug = raw.replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);
  return slug || 'mcp';
}

export function mcpAgentSessionId(producer: string, principalId: string): string {
  return externalSessionId('mcp:' + producer, principalId);
}

export interface ParsedNotesSession {
  title: string;
  question: string;
  dataAndMethod: string;
  keyResults: string;
  choices: string;
  files: string;
  todo: string;
  linkedPaths: string[];
  resultPaths: string[];
}

const sessionMarkerRe = /^\s*<!--\s*rho(?::session|-session:)\s+([A-Za-z0-9_.:-]+)\s*-->\s*$/;
const plainHeading = (h: string) => h.replace(/\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/[*_`~]/g, '').replace(/\s+#+\s*$/, '').trim();

/** Parse the `## <Title>` + `<!-- rho-session: <id> -->` section from `project-notes.md`. */
export function parseNotesSessionBody(notesText: string | null | undefined, sessionId: string): ParsedNotesSession | null {
  if (!notesText || !sessionId) return null;
  const lines = notesText.split(/\r?\n/);
  let startHeading = -1;
  let title = '';
  let endLine = lines.length;
  let fence: string | null = null;
  let currentHeadingIdx = -1;
  let currentHeadingTitle = '';
  let looking = false;

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!;
    const f = /^\s*(`{3,}|~{3,})/.exec(line);
    if (f) {
      fence = fence === null ? f[1]![0]! : fence === f[1]![0] ? null : fence;
      looking = false;
      continue;
    }
    if (fence !== null) continue;
    const h2 = /^##\s+(.+?)\s*$/.exec(line);
    if (h2) {
      if (startHeading >= 0) { endLine = i; break; }
      currentHeadingIdx = i;
      currentHeadingTitle = plainHeading(h2[1]!);
      looking = true;
      continue;
    }
    if (/^#\s/.test(line)) {
      if (startHeading >= 0) { endLine = i; break; }
      currentHeadingIdx = -1;
      looking = false;
      continue;
    }
    if (looking && currentHeadingIdx >= 0) {
      const m = sessionMarkerRe.exec(line);
      if (m) {
        if (m[1] === sessionId) {
          startHeading = currentHeadingIdx;
          title = currentHeadingTitle;
        }
        looking = false;
      } else if (line.trim()) {
        looking = false;
      }
    }
  }
  if (startHeading < 0) return null;

  const sectionLines = lines.slice(startHeading + 1, endLine).filter(l => !sessionMarkerRe.test(l));
  const buckets: Record<string, string[]> = {
    question: [],
    dataAndMethod: [],
    keyResults: [],
    choices: [],
    files: [],
    todo: [],
    other: [],
  };
  let active = 'other';
  const classifySubheading = (raw: string): string | null => {
    const s = raw.toLowerCase().replace(/[^a-z0-9& ]+/g, ' ').replace(/\s+/g, ' ').trim();
    if (s === 'question' || s === 'goal') return 'question';
    if (s.includes('data') && s.includes('method')) return 'dataAndMethod';
    if (s === 'method' || s === 'methods') return 'dataAndMethod';
    if (s.includes('key result') || s === 'results' || s === 'findings') return 'keyResults';
    if (s === 'choices' || s === 'decisions') return 'choices';
    if (s === 'files' || s === 'outputs' || s === 'artifacts') return 'files';
    if (s === 'to do' || s === 'todo' || s === 'next steps' || s === 'open questions') return 'todo';
    return null;
  };

  for (const line of sectionLines) {
    const h3 = /^###\s+(.+?)\s*$/.exec(line);
    if (h3) {
      const key = classifySubheading(h3[1]!);
      if (key) { active = key; continue; }
    }
    const boldLabel = /^\*\*([^*]{2,36})\*\*\s*[:：]?\s*(.*)$/.exec(line.trim());
    if (boldLabel) {
      const key = classifySubheading(boldLabel[1]!);
      if (key) {
        active = key;
        if (boldLabel[2]?.trim()) buckets[active]!.push(boldLabel[2].trim());
        continue;
      }
    }
    buckets[active]!.push(line);
  }

  const cleanBlock = (arr: string[]) => arr.join('\n').trim();
  const extractLinks = (text: string) => {
    const out = new Set<string>();
    for (const m of text.matchAll(/!?\[[^\]\n]*\]\((?:<([^>]+)>|([^\s)]+))\)/g)) {
      const p = (m[1] ?? m[2] ?? '').trim();
      if (p && !/^[a-z][a-z0-9+.-]*:/i.test(p) && !p.startsWith('#') && !p.startsWith('/')) {
        out.add(p.replace(/^\.\//, ''));
      }
    }
    return [...out];
  };
  const keyResults = cleanBlock(buckets.keyResults!);
  const files = cleanBlock(buckets.files!);
  const linkedPaths = extractLinks(sectionLines.join('\n'));
  const resultPaths = extractLinks([keyResults, files].filter(Boolean).join('\n'));

  return {
    title,
    question: cleanBlock(buckets.question!),
    dataAndMethod: cleanBlock(buckets.dataAndMethod!),
    keyResults,
    choices: cleanBlock(buckets.choices!),
    files,
    todo: cleanBlock(buckets.todo!),
    linkedPaths,
    resultPaths,
  };
}

function cellTimestamp(cell: KernelCell): string {
  return cell.endedAt ?? cell.startedAt ?? cell.queuedAt;
}

function cellOutputText(cell: KernelCell): string {
  const parts = [
    ...printedParts(cell),
    ...(cell.problem ? [cell.problem] : []),
  ];
  return cut(parts.join('\n').trim(), externalSessionLimits.maxDetailChars);
}

function cellFiles(cell: KernelCell): string[] {
  const seen = new Set<string>();
  const observed = (cell as { observedFiles?: Array<{ path: string; how: 'read' | 'wrote' }> }).observedFiles;
  for (const f of observed ?? cell.files ?? []) seen.add(f.path);
  for (const f of cell.files ?? []) seen.add(f.path);
  for (const s of cell.saved ?? []) seen.add(s.path);
  return [...seen].slice(0, 32);
}

function cellReadFiles(cell: KernelCell): string[] {
  const seen = new Set<string>();
  const observed = (cell as { observedFiles?: Array<{ path: string; how: 'read' | 'wrote' }> }).observedFiles;
  for (const f of observed ?? cell.files ?? []) if (f.how === 'read') seen.add(f.path);
  for (const f of cell.files ?? []) if (f.how === 'read') seen.add(f.path);
  return [...seen];
}

function cellWrittenFiles(cell: KernelCell): string[] {
  const seen = new Set<string>();
  const observed = (cell as { observedFiles?: Array<{ path: string; how: 'read' | 'wrote' }> }).observedFiles;
  for (const f of observed ?? cell.files ?? []) if (f.how === 'wrote') seen.add(f.path);
  for (const f of cell.files ?? []) if (f.how === 'wrote') seen.add(f.path);
  for (const s of cell.saved ?? []) seen.add(s.path);
  return [...seen];
}

export interface McpSessionProjectionInput {
  projectId: string;
  principals: readonly Principal[];
  activityEntries: readonly ObservedActivityEntry[];
  kernelCells: readonly KernelCell[];
  notesText?: string | null;
  existingSessions: readonly Pick<ExternalSessionSummary, 'id' | 'producer' | 'sessionId'>[];
  ownedConversationPrincipals?: ReadonlySet<string>;
  documents?: ReadonlyArray<{ id: string; path: string }>;
  resources?: ReadonlyArray<{ id: string; version?: string; path?: string | null }>;
  compositions?: ReadonlyArray<McpSessionWorkspaceRef>;
  annotations?: ReadonlyArray<McpSessionAnnotationRef>;
  taskMap?: McpSessionTaskMapRef | null;
  /** Principals currently holding a confirmed live persistent MCP stdio connection. */
  activeConnectionPrincipals?: ReadonlySet<string>;
  /** Principals whose observed transport is short-lived `rho tool` CLI calls. */
  oneshotPrincipals?: ReadonlySet<string>;
  /** Existing relative file paths currently on disk in the project workspace. */
  existingProjectFiles?: ReadonlySet<string>;
  /** Workspace relative paths added or modified since each principal's session.grant baseline. */
  grantChangedFiles?: ReadonlyMap<string, readonly string[]>;
  nowMs?: number;
}

function resolveThreadAnchorPath(
  thread: McpSessionAnnotationRef | undefined,
  docsById: ReadonlyMap<string, string>,
  resourcesByRef: ReadonlyMap<string, string>,
  resourcesById: ReadonlyMap<string, string>,
): string | null {
  if (!thread) return null;
  const direct = thread.anchor?.path || thread.source?.path || thread.source?.metadata?.path;
  if (direct && !direct.startsWith('.rho/')) return direct.replace(/^\.\//, '');
  const res = thread.anchor?.resource ?? thread.source?.resource;
  if (res?.id) {
    const p = (res.version ? resourcesByRef.get(`${res.id}@${res.version}`) : undefined) ?? resourcesById.get(res.id);
    if (p && !p.startsWith('.rho/')) return p.replace(/^\.\//, '');
  }
  if (thread.anchor?.documentId) {
    const p = docsById.get(thread.anchor.documentId);
    if (p && !p.startsWith('.rho/')) return p.replace(/^\.\//, '');
  }
  return null;
}

function extractVerifiedReplyFiles(
  replyText: string,
  existingFiles: ReadonlySet<string> | undefined,
  excludedInputs: ReadonlySet<string>,
): string[] {
  if (!replyText || !existingFiles || existingFiles.size === 0) return [];
  const found: string[] = [];
  const seen = new Set<string>();
  const unchangedClauses = [...replyText.matchAll(/(?:原|旧|original|unchanged|untouched)[^。；;\n]{0,64}(?:保留|未改|未动|不变|intact|unchanged|kept)/gi)]
    .map(m => m[0]);
  const tokenRe = /(?:`([^`\r\n]+\.[A-Za-z0-9]{1,10})`|(?<![A-Za-z0-9_./-])([\p{L}\p{N}_./-]+\.(?:csv|tsv|md|txt|py|R|r|json|png|svg|pdf|html))(?![A-Za-z0-9_./-]))/gu;
  for (const m of replyText.matchAll(tokenRe)) {
    const raw = (m[1] ?? m[2] ?? '').trim().replace(/^\.\//, '');
    if (!raw || seen.has(raw) || excludedInputs.has(raw) || raw === 'project-notes.md' || raw === '交接索引.md' || raw === 'REVIEW-INDEX.md') continue;
    if (!existingFiles.has(raw)) continue;
    if (unchangedClauses.some(c => c.includes(raw))) continue;
    seen.add(raw);
    found.push(raw);
  }
  return found;
}

function resolveEntryPath(
  entry: ObservedActivityEntry,
  docsById: ReadonlyMap<string, string>,
  resourcesByRef: ReadonlyMap<string, string>,
  resourcesById: ReadonlyMap<string, string>,
  annotationsById?: ReadonlyMap<string, McpSessionAnnotationRef>,
): string | null {
  if (entry.annotationId && annotationsById) {
    const p = resolveThreadAnchorPath(annotationsById.get(entry.annotationId), docsById, resourcesByRef, resourcesById);
    if (p) return p;
  }
  if (entry.documentId) {
    const p = docsById.get(entry.documentId);
    if (p) return p;
  }
  if (entry.resource?.id) {
    const p = (entry.resource.version ? resourcesByRef.get(`${entry.resource.id}@${entry.resource.version}`) : undefined)
      ?? resourcesById.get(entry.resource.id);
    if (p) return p;
  }
  if (entry.method === 'notes.append' || entry.method === 'notes.propose') return 'project-notes.md';
  return null;
}

/**
 * Project honest ExternalSessionSummary entries for external Agents that connected via
 * Rho CLI / MCP (`rho tool` / `rho connect`) and performed real work in this project.
 *
 * Key guarantees (P0-4):
 * - Never suppresses an external MCP principal merely because an older native session shares its brand (`producer`).
 * - Captures all non-plumbing work operations (reads, inspections, figures, workspaces, sticky notes, tasks, code), not a narrow 15-method allowlist.
 * - Never prematurely marks a live connected or mid-task Agent as `completed` solely because no Notebook cell is running.
 * - Preserves honest `unknown` status when a one-shot CLI tool or disconnected Agent leaves work without a recorded conclusion.
 */
export function listMcpAgentSessions(input: McpSessionProjectionInput): ExternalSessionSummary[] {
  const nowMs = input.nowMs ?? Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const coveredPrincipals = new Set<string>(input.ownedConversationPrincipals ?? []);
  const existingIds = new Set(input.existingSessions.map(s => s.id));
  for (const s of input.existingSessions) {
    // Only skip a principal if an existing session explicitly owns THAT exact principal identity,
    // never because another session happens to share the same brand (e.g. another Codex window).
    if (s.sessionId) coveredPrincipals.add(s.sessionId);
  }

  const docsById = new Map<string, string>();
  for (const d of input.documents ?? []) if (d.id && d.path) docsById.set(d.id, d.path);
  const resourcesByRef = new Map<string, string>();
  const resourcesById = new Map<string, string>();
  for (const r of input.resources ?? []) {
    const orig = (r as { provenance?: { originalPath?: string } }).provenance?.originalPath;
    const p = (typeof orig === 'string' && orig) || r.path;
    if (!r.id || !p) continue;
    if (r.version) resourcesByRef.set(`${r.id}@${r.version}`, p);
    if (!resourcesById.has(r.id)) resourcesById.set(r.id, p);
  }

  const annotationsById = new Map<string, McpSessionAnnotationRef>();
  for (const a of input.annotations ?? []) if (a.annotationId) annotationsById.set(a.annotationId, a);
  const participation = latestParticipation(input.compositions ?? []);
  const assignments = activeAssignments(input.annotations ?? [], input.taskMap, nowMs);
  const out: ExternalSessionSummary[] = [];
  for (const principal of input.principals) {
    if (principal.projectId !== input.projectId) continue;
    if (principal.kind === 'browser' || principal.id === 'operator' || principal.conversationId) continue;
    if (coveredPrincipals.has(principal.id)) continue;

    const producer = normalizeMcpProducer(principal);
    const id = mcpAgentSessionId(producer, principal.id);
    if (existingIds.has(id)) continue;

    const cells = input.kernelCells.filter(c => c.by === principal.id);
    const allPrincipalCalls = input.activityEntries.filter(e => e.principal === principal.id);
    const sessionCalls = allPrincipalCalls.filter(e => isSessionStartingCall(e.method));
    const notes = parseNotesSessionBody(input.notesText, principal.id);
    const lastParticipation = participation.get(principal.id);
    const activeClaim = assignments.claims.get(principal.id);
    const agentReplies = (input.annotations ?? []).flatMap(t =>
      (t.messages ?? []).filter(m => m.author === principal.id).map(m => ({ thread: t, message: m })),
    );
    const grantDiffs = input.grantChangedFiles?.get(principal.id) ?? [];
    const substantiveReadAndDiskWork = allPrincipalCalls.length > 0 && grantDiffs.length > 0;
    const activeTask = assignments.declared.get(principal.id);
    const ended = Boolean(principal.expiresAt && Date.parse(principal.expiresAt) <= nowMs);
    const isConnectedLive = !ended && Boolean(input.activeConnectionPrincipals?.has(principal.id));
    const isOneshot = Boolean(input.oneshotPrincipals?.has(principal.id));

    if (
      cells.length === 0
      && sessionCalls.length === 0
      && !notes
      && !lastParticipation
      && !activeClaim
      && agentReplies.length === 0
      && !activeTask
      && !substantiveReadAndDiskWork
    ) {
      continue;
    }

    const addedAt = typeof principal.added === 'string'
      ? principal.added
      : principal.added && typeof principal.added === 'object' && 'at' in principal.added && typeof (principal.added as { at?: unknown }).at === 'string'
        ? (principal.added as { at: string }).at
        : null;
    const timestamps: string[] = [
      ...cells.map(cellTimestamp),
      ...sessionCalls.map(e => e.at),
      ...(substantiveReadAndDiskWork && sessionCalls.length === 0 ? allPrincipalCalls.map(e => e.at) : []),
      lastParticipation?.at ?? '',
      ...agentReplies.map(r => r.message.at ?? ''),
      ...(addedAt ? [addedAt] : []),
    ].filter(Boolean).sort();
    const lastAt = timestamps.at(-1) ?? nowIso;
    // Passive probes must neither reopen a settled turn nor extend its elapsed time.
    const activeCell = cells.find(c => c.state === 'running') ?? cells.find(c => c.state === 'queued');
    const finished = Boolean(
      notes?.keyResults
      || agentReplies.length
      || (cells.length && cells.every(c => c.state === 'done'))
      || (!isConnectedLive && (substantiveReadAndDiskWork || sessionCalls.some(e => e.method === 'annotation.update' && e.outcome === 'returned'))),
    );
    const state: ExternalSessionSummary['state'] = activeCell || activeClaim || activeTask ? 'running'
      : cells.at(-1)?.state === 'error' && !finished ? 'failed'
      : finished ? 'completed' : 'unknown';

    const maxCursor = (sessionCalls.length ? sessionCalls : (substantiveReadAndDiskWork ? allPrincipalCalls : []))
      .reduce((m, e) => Math.max(m, e.cursor), 0);
    const primaryWorkspace = lastParticipation?.workspace;
    const claimTitle = activeClaim
      ? (activeClaim.intent?.trim() || String(activeClaim.messages?.[0]?.draft?.text ?? '').replace(/\s+/g, ' ').trim())
      : '';
    const openHumanThreads = (input.annotations ?? []).filter(t => t.status !== 'resolved');
    const reviewThread = agentReplies.at(-1)?.thread
      ?? (substantiveReadAndDiskWork && openHumanThreads.length === 1 ? openHumanThreads[0] : null);
    const reviewAnchorPath = reviewThread
      ? resolveThreadAnchorPath(reviewThread, docsById, resourcesByRef, resourcesById)
      : undefined;
    const reviewPrompt = reviewThread
      ? (reviewThread.intent?.trim() || String(reviewThread.messages?.[0]?.draft?.text ?? '').replace(/\s+/g, ' ').trim())
      : '';
    const reviewTitle = reviewPrompt
      ? cut(reviewAnchorPath ? `[${shortFileName(reviewAnchorPath)}] ${reviewPrompt}` : reviewPrompt, 76)
      : '';
    const firstTouchedPath = sessionCalls
      .map(e => resolveEntryPath(e, docsById, resourcesByRef, resourcesById, annotationsById))
      .find((p): p is string => Boolean(p))
      ?? grantDiffs[0];
    const fallbackTitle = activeCell?.purpose?.trim()
      || (claimTitle ? `Sticky note: ${claimTitle}` : '')
      || activeTask
      || notes?.title
      || primaryWorkspace?.title?.trim()
      || primaryWorkspace?.purpose?.trim()
      || cells.at(-1)?.purpose?.trim()
      || reviewTitle
      || (firstTouchedPath ? `${principal.label || producer} · ${shortFileName(firstTouchedPath)}` : '')
      || `${principal.label || producer} (${isOneshot ? 'CLI' : 'MCP'})`;
    const title = cut(fallbackTitle, 160);

    out.push({
      id,
      producer,
      sessionId: principal.id,
      title,
      lastAt,
      observedAt: nowIso,
      state,
      turns: 1,
      sourceCursor: maxCursor || cells.length,
      omittedTurns: 0,
      inputOwner: 'external',
      where: MCP_SESSION_WHERE,
      open: isConnectedLive ? { where: 'MCP' } : null,
      resume: '',
      continueWith: null,
    });
  }

  return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/**
 * Reconstruct an honest ExternalTurn record for a connected MCP/CLI external Agent
 * from Rho's actual retained observations (live Notebook cells, recorded activity calls,
 * workspaces, sticky note replies, and the Agent's own `project-notes.md` session section).
 */
export function readMcpAgentSession(
  input: McpSessionProjectionInput & { session: string },
): { session: ExternalSessionSummary; first: number; turns: ExternalTurn[] } | null {
  const summaries = listMcpAgentSessions(input);
  const summary = summaries.find(s => s.id === input.session || s.sessionId === input.session);
  if (!summary) return null;

  const principalId = summary.sessionId;
  const docsById = new Map<string, string>();
  for (const d of input.documents ?? []) if (d.id && d.path) docsById.set(d.id, d.path);
  const resourcesByRef = new Map<string, string>();
  const resourcesById = new Map<string, string>();
  for (const r of input.resources ?? []) {
    const orig = (r as { provenance?: { originalPath?: string } }).provenance?.originalPath;
    const p = (typeof orig === 'string' && orig) || r.path;
    if (!r.id || !p) continue;
    if (r.version) resourcesByRef.set(`${r.id}@${r.version}`, p);
    if (!resourcesById.has(r.id)) resourcesById.set(r.id, p);
  }
  const compTitleById = new Map<string, string>();
  for (const c of input.compositions ?? []) {
    if (c.compositionId && c.title) compTitleById.set(c.compositionId, c.title);
  }

  const annotationsById = new Map<string, McpSessionAnnotationRef>();
  for (const a of input.annotations ?? []) if (a.annotationId) annotationsById.set(a.annotationId, a);
  const allPrincipalCalls = input.activityEntries
    .filter(e => e.principal === principalId)
    .sort((a, b) => a.at.localeCompare(b.at));
  const cells = input.kernelCells
    .filter(c => c.by === principalId)
    .sort((a, b) => cellTimestamp(a).localeCompare(cellTimestamp(b)));
  const workCalls = allPrincipalCalls.filter(e => isSessionStartingCall(e.method));
  const notes = parseNotesSessionBody(input.notesText, principalId);
  const primaryWorkspace = latestParticipation(input.compositions ?? []).get(principalId)?.workspace;
  const agentReplies = (input.annotations ?? []).flatMap(t =>
    (t.messages ?? []).filter(m => m.author === principalId).map(m => ({ thread: t, message: m })),
  );
  const grantDiffs = input.grantChangedFiles?.get(principalId) ?? [];
  const participatedThreads = (input.annotations ?? []).filter(t =>
    (t.messages ?? []).some(m => m.author === principalId)
    || (t.reads ?? []).some(r => r.principal === principalId)
    || (t.receipts ?? []).some(r => r.author === principalId)
    || allPrincipalCalls.some(e => e.annotationId && e.annotationId === t.annotationId),
  );
  const fallbackOpenThread = !participatedThreads.length && grantDiffs.length > 0 && allPrincipalCalls.some(e => e.method === 'graph.read')
    ? (input.annotations ?? []).find(t => t.status !== 'resolved')
    : undefined;
  const primaryThread = agentReplies.at(-1)?.thread ?? participatedThreads[0] ?? fallbackOpenThread;
  const primaryAnchorPath = resolveThreadAnchorPath(primaryThread, docsById, resourcesByRef, resourcesById);

  const tools: ExternalTool[] = [];
  const resultsMap = new Map<string, ExternalResult>();

  // 1. Add retained live Notebook cells with real code, output, and observed file paths.
  for (const cell of cells) {
    if (tools.length >= externalSessionLimits.maxTools) break;
    const at = cell.startedAt ?? cell.queuedAt;
    const outcome: ExternalTool['outcome'] =
      cell.state === 'error' || cell.state === 'interrupted' ? 'failed'
        : cell.state === 'queued' || cell.state === 'running' ? 'requested'
        : cell.state === 'unknown' ? 'unknown'
        : 'returned';
    const detailText = cut(cell.purpose ? `${cell.purpose}\n${cell.code}` : cell.code, externalSessionLimits.maxDetailChars);
    tools.push({
      id: cell.cellId,
      at,
      name: 'kernel.run',
      detail: detailText,
      output: cellOutputText(cell),
      outcome,
      paths: cellFiles(cell),
    });
    for (const p of cellWrittenFiles(cell)) {
      if (!resultsMap.has(p)) resultsMap.set(p, { path: p, toolId: cell.cellId });
    }
  }

  // 2. Add non-kernel, non-plumbing Rho tool calls with resolved human descriptions and file paths.
  const touchedPaths = new Set<string>();
  if (primaryAnchorPath && (primaryThread && (workCalls.length > 0 || grantDiffs.length > 0))) {
    touchedPaths.add(primaryAnchorPath);
    const readCall = allPrincipalCalls.find(e => e.method === 'annotation.read' || e.method === 'graph.read');
    if (readCall && tools.length < externalSessionLimits.maxTools) {
      tools.push({
        id: `anchor-read-${readCall.cursor}`,
        at: readCall.at,
        name: 'read',
        detail: primaryAnchorPath,
        output: '',
        outcome: 'returned',
        paths: [primaryAnchorPath],
      });
    }
  }
  for (const entry of workCalls) {
    if (entry.method === 'kernel.run') continue;
    if (tools.length >= externalSessionLimits.maxTools) break;
    const resolvedPath = resolveEntryPath(entry, docsById, resourcesByRef, resourcesById, annotationsById);
    if (resolvedPath) touchedPaths.add(resolvedPath);
    const target = resolvedPath
      ? { kind: 'document' as const, path: resolvedPath, label: shortFileName(resolvedPath) }
      : entry.compositionId
        ? { kind: 'workspace' as const, compositionId: entry.compositionId, label: compTitleById.get(entry.compositionId) ?? entry.compositionId }
        : null;
    const humanLabel = describeRhoOperation(entry.method, target);
    const detailParts = [humanLabel, entry.method];
    if (entry.returnedVersion !== undefined) detailParts.push(`v${entry.returnedVersion}`);
    tools.push({
      id: `act-${entry.cursor}`,
      at: entry.at,
      name: entry.method,
      detail: detailParts.join(' · '),
      output: entry.outcome === 'rejected' ? (entry.errorKind ?? 'rejected') : '',
      outcome: entry.outcome === 'rejected' ? 'failed' : 'returned',
      paths: resolvedPath ? [resolvedPath] : [],
    });
  }

  tools.sort((a, b) => a.at.localeCompare(b.at));

  // 3. Include deliverable result files cited in Key results / Files of the Agent's project notes,
  // excluding files that kernel cells only read as inputs and never wrote.
  const writtenByCells = new Set(cells.flatMap(cellWrittenFiles));
  const readOnlyCellPaths = new Set(cells.flatMap(cellReadFiles).filter(p => !writtenByCells.has(p)));
  const noteToolId = tools.find(t => t.name === 'notes.append')?.id ?? tools.at(-1)?.id ?? 'notes';
  const noteDeliverables = notes?.resultPaths?.length ? notes.resultPaths : (notes?.linkedPaths ?? []);
  for (const p of noteDeliverables) {
    if (p === 'project-notes.md' || readOnlyCellPaths.has(p) || resultsMap.size >= 64) continue;
    if (!resultsMap.has(p)) resultsMap.set(p, { path: p, toolId: noteToolId });
  }
  for (const p of grantDiffs) {
    if (p === 'project-notes.md' || readOnlyCellPaths.has(p) || resultsMap.size >= 64) continue;
    touchedPaths.add(p);
    if (!resultsMap.has(p)) resultsMap.set(p, { path: p, toolId: noteToolId });
  }

  const firstAt = tools[0]?.at ?? allPrincipalCalls[0]?.at ?? summary.lastAt;
  const endedAt = summary.lastAt;

  // 4. Surface recorded analytical method & trade-offs as intermediate messages along the turn.
  const messages: Array<{ at: string; text: string }> = [];
  if (notes?.dataAndMethod) {
    messages.push({ at: firstAt, text: `**Data & method**\n${notes.dataAndMethod}` });
  }
  if (notes?.choices) {
    const midAt = tools[Math.floor(tools.length / 2)]?.at ?? firstAt;
    messages.push({ at: midAt, text: `**Choices & checks**\n${notes.choices}` });
  }

  const replyParts: string[] = [];
  if (notes?.keyResults) replyParts.push(notes.keyResults);
  if (notes?.files) replyParts.push(`**Files**\n${notes.files}`);
  if (notes?.todo) replyParts.push(`**Open next steps**\n${notes.todo}`);
  if (!replyParts.length && agentReplies.length > 0) {
    const latestReply = agentReplies.at(-1)!;
    const text = String(latestReply.message.draft?.text ?? '').trim();
    if (text) replyParts.push(text);
  }
  if (!replyParts.length && primaryThread?.intent && (primaryThread.receipts ?? []).some(r => r.author === principalId)) {
    replyParts.push(primaryThread.intent.trim());
  }
  const excludedReplyInputs = new Set<string>([
    ...readOnlyCellPaths,
    ...(primaryAnchorPath && !grantDiffs.includes(primaryAnchorPath) ? [primaryAnchorPath] : []),
  ]);
  if (replyParts.length > 0) {
    for (const p of extractVerifiedReplyFiles(replyParts.join('\n'), input.existingProjectFiles, excludedReplyInputs)) {
      if (resultsMap.size >= 64) break;
      touchedPaths.add(p);
      if (!resultsMap.has(p)) resultsMap.set(p, { path: p, toolId: noteToolId });
    }
  }
  const wsName = primaryWorkspace?.title || primaryWorkspace?.compositionId;
  const filesList = [...(grantDiffs.length ? grantDiffs : touchedPaths)].slice(0, 4).map(shortFileName).join(', ');
  const location = wsName ? ` in workspace “${wsName}”` : '';
  const files = filesList ? ` (${filesList})` : '';
  const fallbackReply = summary.state === 'running'
    ? `Working${location}${files}. Native tool steps outside Rho remain unobserved.`
    : summary.state === 'unknown'
      ? `Observed external work${location}${files}. No task outcome has been recorded.`
      : summary.state === 'failed'
        ? `The notebook cell failed${location}${files}. See its recorded output for details.`
        : grantDiffs.length > 0
          ? `Completed external MCP work${location} · modified on disk: ${grantDiffs.slice(0, 6).join(', ')}.`
          : `Completed observed work${location}${cells.length ? ` (${cells.length} Notebook cell${cells.length === 1 ? '' : 's'})` : ''}${filesList ? ` · ${filesList}` : ''}.`;
  const reply = cut(replyParts.length ? replyParts.join('\n\n') : fallbackReply, externalSessionLimits.maxTextChars);
  const originalReviewQuestion = primaryThread?.messages?.[0]?.draft?.text?.replace(/\s+/g, ' ').trim() ?? '';
  const reviewPromptWithAnchor = originalReviewQuestion
    ? (primaryAnchorPath ? `[${primaryAnchorPath}] ${originalReviewQuestion}` : originalReviewQuestion)
    : '';
  const cleanPrompt = (
    notes?.question
    || primaryWorkspace?.purpose
    || reviewPromptWithAnchor
    || `External session: ${summary.title}`
  ).replace(/\[([^\]\n]+)\]\((?:[^)\n]+)\)/g, '$1');
  const prompt = cut(cleanPrompt, externalSessionLimits.maxTextChars);

  const turn: ExternalTurn = {
    id: `mcp-${principalId}`,
    at: firstAt,
    endedAt,
    state: summary.state,
    prompt,
    reply,
    messages,
    tools,
    results: [...resultsMap.values()].slice(0, 64),
    omittedTools: Math.max(0, cells.length + workCalls.filter(e => e.method !== 'kernel.run').length - tools.length),
    omittedChars: 0,
    where: MCP_SESSION_WHERE,
  };

  return { session: summary, first: 0, turns: [turn] };
}
