import { externalSessionId, externalSessionLimits, type ExternalResult, type ExternalSessionSummary, type ExternalTool, type ExternalTurn } from '@rho-workspace/plugin-agent/external-session';
import type { RhoOutput } from './contracts/contract.generated.js';
import { MCP_SESSION_WHERE } from './external-work.js';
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
  contextId?: string;
}

const SUBSTANTIVE_METHODS = new Set([
  'kernel.run',
  'notes.append',
  'notes.propose',
  'skills.change',
  'skills.undo',
  'document.write',
  'document.edit',
  'document.save',
  'r.run',
  'console.run',
  'composition.apply',
  'resource.capture',
  'annotation.create',
  'annotation.reply',
  'task.map.declare',
]);

const cut = (text: string, max: number) =>
  text.length <= max ? text : text.slice(0, max - 1).replace(/[\uD800-\uDBFF]$/, '') + '…';

const GENERIC_CLIENTS = new Set(['rho-tool', 'rho-mcp', 'mcp', 'cli', 'agent', 'rho']);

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
    ...cell.outputs.flatMap(o => (o.text ? [o.text] : [])),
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
}

/**
 * Project honest ExternalSessionSummary entries for external Agents that connected via
 * Rho CLI / MCP (`rho tool` / `rho connect`) and performed real work in this project
 * without a native cwd-matched transcript or Rho-owned conversation.
 */
export function listMcpAgentSessions(input: McpSessionProjectionInput): ExternalSessionSummary[] {
  const nowIso = new Date().toISOString();
  const coveredPrincipals = new Set<string>(input.ownedConversationPrincipals ?? []);
  const coveredProducers = new Set<string>();
  const existingIds = new Set(input.existingSessions.map(s => s.id));
  for (const s of input.existingSessions) {
    if (s.sessionId) coveredPrincipals.add(s.sessionId);
    if (s.producer) coveredProducers.add(s.producer.toLowerCase());
  }

  const out: ExternalSessionSummary[] = [];
  for (const principal of input.principals) {
    if (principal.projectId !== input.projectId) continue;
    if (principal.kind === 'browser' || principal.id === 'operator' || principal.conversationId) continue;
    if (coveredPrincipals.has(principal.id)) continue;

    const producer = normalizeMcpProducer(principal);
    if (coveredProducers.has(producer.toLowerCase())) continue;
    const id = mcpAgentSessionId(producer, principal.id);
    if (existingIds.has(id)) continue;

    const cells = input.kernelCells.filter(c => c.by === principal.id);
    const substantive = input.activityEntries.filter(
      e => e.principal === principal.id && SUBSTANTIVE_METHODS.has(e.method),
    );
    const notes = parseNotesSessionBody(input.notesText, principal.id);

    if (cells.length === 0 && substantive.length === 0 && !notes) continue;

    const addedAt = typeof principal.added === 'string'
      ? principal.added
      : principal.added && typeof principal.added === 'object' && 'at' in principal.added && typeof (principal.added as { at?: unknown }).at === 'string'
        ? (principal.added as { at: string }).at
        : null;
    const timestamps: string[] = [
      ...cells.map(cellTimestamp),
      ...substantive.map(e => e.at),
      ...(addedAt ? [addedAt] : []),
    ].filter(Boolean).sort();
    const lastAt = timestamps.at(-1) ?? nowIso;
    const running = cells.some(c => c.state === 'queued' || c.state === 'running');
    const maxCursor = substantive.reduce((m, e) => Math.max(m, e.cursor), 0);
    const fallbackTitle = cells[0]?.purpose?.trim()
      || `${principal.label || producer} workspace session`;
    const title = cut(notes?.title || fallbackTitle, 160);

    out.push({
      id,
      producer,
      sessionId: principal.id,
      title,
      lastAt,
      observedAt: nowIso,
      state: running ? 'running' : 'completed',
      turns: 1,
      sourceCursor: maxCursor || cells.length,
      omittedTurns: 0,
      inputOwner: 'external',
      where: MCP_SESSION_WHERE,
      open: null,
      resume: '',
      continueWith: null,
    });
  }

  return out.sort((a, b) => b.lastAt.localeCompare(a.lastAt));
}

/**
 * Reconstruct an honest ExternalTurn record for a connected MCP/CLI external Agent
 * from Rho's actual retained observations (live Notebook cells, recorded activity calls,
 * and the Agent's own `project-notes.md` session section).
 */
export function readMcpAgentSession(
  input: McpSessionProjectionInput & { session: string },
): { session: ExternalSessionSummary; first: number; turns: ExternalTurn[] } | null {
  const summaries = listMcpAgentSessions(input);
  const summary = summaries.find(s => s.id === input.session || s.sessionId === input.session);
  if (!summary) return null;

  const principalId = summary.sessionId;
  const cells = input.kernelCells
    .filter(c => c.by === principalId)
    .sort((a, b) => cellTimestamp(a).localeCompare(cellTimestamp(b)));
  const substantive = input.activityEntries
    .filter(e => e.principal === principalId && SUBSTANTIVE_METHODS.has(e.method))
    .sort((a, b) => a.at.localeCompare(b.at));
  const notes = parseNotesSessionBody(input.notesText, principalId);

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

  // 2. Add non-kernel substantive Rho tool calls (notes.append, skills.change, document edits, etc.).
  for (const entry of substantive) {
    if (entry.method === 'kernel.run') continue;
    if (tools.length >= externalSessionLimits.maxTools) break;
    const detailParts = [entry.method];
    if (entry.method === 'notes.append' || entry.method === 'notes.propose') {
      detailParts.push(`project-notes.md${entry.returnedVersion ? ` (v${entry.returnedVersion})` : ''}`);
    } else if (entry.returnedVersion !== undefined) {
      detailParts.push(`v${entry.returnedVersion}`);
    }
    tools.push({
      id: `act-${entry.cursor}`,
      at: entry.at,
      name: entry.method,
      detail: detailParts.join(' · '),
      output: entry.outcome === 'rejected' ? (entry.errorKind ?? 'rejected') : '',
      outcome: entry.outcome === 'rejected' ? 'failed' : 'returned',
      paths: entry.method === 'notes.append' || entry.method === 'notes.propose' ? ['project-notes.md'] : [],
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

  const firstAt = tools[0]?.at ?? summary.lastAt;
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
  const fallbackReply = `Observed ${cells.length} Notebook cell${cells.length === 1 ? '' : 's'} and ${substantive.length} Rho tool call${substantive.length === 1 ? '' : 's'} from ${summary.producer} via ${MCP_SESSION_WHERE}.`;
  const reply = cut(replyParts.length ? replyParts.join('\n\n') : fallbackReply, externalSessionLimits.maxTextChars);
  const cleanPrompt = (notes?.question || `Work performed by ${summary.producer} via ${MCP_SESSION_WHERE}`)
    .replace(/\[([^\]\n]+)\]\((?:[^)\n]+)\)/g, '$1');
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
    omittedTools: Math.max(0, cells.length + substantive.filter(e => e.method !== 'kernel.run').length - tools.length),
    omittedChars: 0,
    where: MCP_SESSION_WHERE,
  };

  return { session: summary, first: 0, turns: [turn] };
}
