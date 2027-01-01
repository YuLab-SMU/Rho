import { printedParts } from './cell-output.js';
import type { RhoOutput } from './contracts/contract.generated.js';
import type { ConversationStep, ConversationTurn } from './conversation-presentation.js';
import { personPrincipal, terminalWorkLimits, type TerminalOwner } from './terminal-work.js';
import type { GraphTurn } from './work-graph.js';

// Notebook cells run by the person, operator, or external Agents working outside native
// Claude/Codex transcripts (e.g. `rho tool call`, WorkBuddy, Cursor, MCP) are kept by the
// kernel rather than in an Agent conversation. The Graph still needs one presentation record
// for any cell not already claimed by a conversation turn, without double-counting.
type Cell = RhoOutput<'kernel.read'>['cells'][number];

export interface NotebookWorkOptions {
  // Include unclaimed `operator` and `agent:*` cells alongside `browser:local` human cells.
  includeExternal?: boolean;
  existingTurns?: readonly GraphTurn[];
  owners?: readonly TerminalOwner[];
  principalName?: (principal: string) => string;
  gapMs?: number;
}

const timeMs = (iso?: string | null) => { const v = iso ? Date.parse(iso) : NaN; return Number.isFinite(v) ? v : null; };
const cellAt = (cell: Cell) => cell.endedAt ?? cell.startedAt ?? cell.queuedAt;
const cellStartAt = (cell: Cell) => cell.startedAt ?? cell.queuedAt;
const cellOutcome = (state: Cell['state']): NonNullable<ConversationStep['outcome']> => {
  if (state === 'done' || state === 'error' || state === 'interrupted') return 'returned';
  if (state === 'queued' || state === 'running') return 'requested';
  if (state === 'not-run') return 'rejected';
  return 'unknown';
};
const turnState = (cells: readonly Cell[]): ConversationTurn['state'] => {
  if (cells.some(c => c.state === 'queued' || c.state === 'running')) return 'running';
  if (cells.some(c => c.state === 'error')) return 'failed';
  if (cells.some(c => c.state === 'interrupted' || c.state === 'not-run')) return 'stopped';
  if (cells.some(c => c.state === 'unknown')) return 'unknown';
  return 'completed';
};
const outputOf = (cell: Cell) => {
  const text = [...printedParts(cell), ...(cell.problem ? [cell.problem] : [])].join('\n');
  if (!text) return undefined;
  return { text, lines: text.split('\n').length, bytes: new TextEncoder().encode(text).byteLength, cut: cell.cut };
};

function stepOf(cell: Cell): ConversationStep {
  const outcome = cellOutcome(cell.state), failed = cell.state === 'error' || cell.state === 'interrupted';
  return {
    kind: 'tool', id: cell.cellId, at: cellAt(cell), ...(cell.startedAt ? { startedAt: cell.startedAt } : {}),
    tool: 'run', operation: 'kernel.run', toolKind: 'execute', detail: cell.code,
    ...(cell.purpose ? { purpose: cell.purpose } : {}), outcome, ...(failed ? { failed: true } : {}),
    ...(outputOf(cell) ? { output: outputOf(cell) } : {}),
  };
}

function changedFiles(cells: readonly Cell[]) {
  const paths = new Map<string, { path: string; change: 'added' | 'modified' | 'removed'; modifiedAt: string | null; bytes: number | null }>();
  for (const cell of cells) {
    if (cell.placeId) continue;
    const at = cellAt(cell);
    const observed = (cell as { observedFiles?: Array<{ path: string; how: 'read' | 'wrote' }> }).observedFiles;
    for (const file of observed ?? cell.files ?? []) if (file.how === 'wrote') paths.set(file.path, { path: file.path, change: 'modified', modifiedAt: at, bytes: null });
    for (const file of cell.files ?? []) if (file.how === 'wrote') paths.set(file.path, { path: file.path, change: 'modified', modifiedAt: at, bytes: null });
    for (const file of cell.saved ?? []) paths.set(file.path, { path: file.path, change: 'modified', modifiedAt: at, bytes: file.bytes });
  }
  return [...paths.values()];
}

function isCellClaimedByTurns(
  cell: Cell,
  existingTurns: readonly GraphTurn[],
  claimedIds: ReadonlySet<string>,
  conversationsOf: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
  if (claimedIds.has(cell.cellId)) return true;
  if (!existingTurns.length) return false;
  const startMs = timeMs(cellStartAt(cell));
  if (startMs === null) return false;
  const ownedConvs = conversationsOf.get(cell.by);
  for (const gt of existingTurns) {
    // Check explicit cellId reference in any step output or detail (e.g. MCP/CLI tool return).
    for (const s of gt.turn.steps) {
      if (s.kind !== 'tool') continue;
      if (s.id === cell.cellId) return true;
      if (s.output?.text && s.output.text.includes(cell.cellId)) return true;
      if (s.detail && s.detail.includes(cell.cellId)) return true;
    }
    // If this principal owns the conversation (Rho ACP panel or matched session) and the cell ran
    // inside a turn that already invoked kernel.run / rho tool, do not double-count it.
    if (ownedConvs && ownedConvs.has(gt.conversationId)) {
      const tStart = timeMs(gt.turn.startedAt) ?? timeMs(gt.turn.sentAt) ?? Infinity;
      const tEnd = timeMs(gt.turn.endedAt) ?? (gt.turn.state === 'running' ? Date.now() : tStart);
      if (startMs >= tStart - terminalWorkLimits.slackMs && startMs <= tEnd + terminalWorkLimits.slackMs) {
        const hasKernelStep = gt.turn.steps.some(s =>
          s.kind === 'tool' && (s.operation === 'kernel.run' || /kernel\.run|rho_call|rho\s+tool\s+call/.test(s.detail ?? '')),
        );
        if (hasKernelStep) return true;
      }
    }
  }
  return false;
}

// Add Notebook turns for cells not already represented by a conversation turn. The source
// records remain the cells themselves; this is only the read-side shape the Graph consumes.
export function notebookWork(
  cells: readonly Cell[],
  names: Readonly<Record<string, string>> = {},
  options: NotebookWorkOptions = {},
): GraphTurn[] {
  const includeExternal = !!options.includeExternal;
  const existingTurns = options.existingTurns ?? [];
  const gapMs = options.gapMs ?? terminalWorkLimits.gapMs;
  const claimedIds = new Set<string>();
  for (const gt of existingTurns) {
    for (const cid of gt.kernelCells ?? []) claimedIds.add(cid);
  }
  const conversationsOf = new Map<string, Set<string>>();
  for (const o of options.owners ?? []) {
    if (o.principal) conversationsOf.set(o.principal, (conversationsOf.get(o.principal) ?? new Set()).add(o.conversationId));
  }

  const byBucket = new Map<string, Cell[]>();
  for (const cell of cells) {
    if (!includeExternal && cell.by !== personPrincipal) continue;
    if (includeExternal && isCellClaimedByTurns(cell, existingTurns, claimedIds, conversationsOf)) continue;
    const key = cell.by + '\0' + cell.sessionId + '\0' + (cell.notebook ?? '');
    byBucket.set(key, [...(byBucket.get(key) ?? []), cell]);
  }

  const out: GraphTurn[] = [];
  for (const list of byBucket.values()) {
    const ordered = [...list].sort((a, b) => cellAt(a).localeCompare(cellAt(b)));
    // Split long idle gaps when external/operator cells span separate work sessions.
    const chunks: Cell[][] = [];
    for (const c of ordered) {
      const prev = chunks.at(-1);
      if (!prev || !includeExternal) {
        if (!prev) chunks.push([c]);
        else prev.push(c);
        continue;
      }
      const prevEnd = timeMs(cellAt(prev.at(-1)!));
      const curStart = timeMs(cellStartAt(c));
      if (prevEnd !== null && curStart !== null && curStart - prevEnd > gapMs) {
        chunks.push([c]);
      } else {
        prev.push(c);
      }
    }

    chunks.forEach((chunk, chunkIndex) => {
      const first = chunk[0]!, last = chunk.at(-1)!;
      const isHumanBrowser = first.by === personPrincipal;
      const isOperator = first.by === 'operator';
      const isPerson = isHumanBrowser || isOperator;
      const notebook = first.notebook ? (names[first.notebook] ?? 'Notebook · ' + first.notebook) : 'Notebook';
      const nbTitle = first.placeId ? '[' + first.placeId + '] ' + (first.language === 'r' ? 'R' : 'Python') + ' · ' + notebook : notebook;
      const actor = isHumanBrowser
        ? 'You'
        : isOperator
          ? 'Operator'
          : (options.principalName?.(first.by) ?? first.by.replace(/^agent:/, 'Agent '));
      const baseConvId = isHumanBrowser
        ? 'notebook:' + first.sessionId + (first.notebook ? ':' + first.notebook : '')
        : 'notebook:' + first.by + ':' + first.sessionId + (first.notebook ? ':' + first.notebook : '');
      const conversationId = chunkIndex === 0 ? baseConvId : `${baseConvId}:g${chunkIndex}`;
      const conversationTitle = isPerson ? nbTitle : `${actor} · ${nbTitle}`;
      const startedAt = first.startedAt ?? first.queuedAt;
      const endedAt = chunk.some(c => !c.endedAt) ? null : last.endedAt;
      const turn: ConversationTurn = {
        id: 'cells-' + first.cellId,
        by: first.by,
        text: nbTitle,
        sentAt: first.queuedAt,
        startedAt,
        endedAt,
        state: turnState(chunk),
        model: null,
        stop: null,
        retry: null,
        result: null,
        problem: null,
        steps: chunk.map(stepOf),
        omitted: 0,
        files: { changed: changedFiles(chunk), omitted: 0, partial: false },
      };
      out.push({
        conversationId,
        conversationTitle,
        agent: actor,
        turn,
        ...(isPerson ? { person: true } : {}),
        kernelCells: chunk.map(c => c.cellId),
      });
    });
  }
  return out.sort((a, b) => a.turn.sentAt.localeCompare(b.turn.sentAt));
}
