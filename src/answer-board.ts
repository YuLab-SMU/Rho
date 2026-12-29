import type { GraphEdge, GraphNode, WorkGraph } from './work-graph.js';
import { buildImpactTriage, type ImpactTriageInput, type ImpactTriageItem, type ImpactTriageReport } from './graph/triage.js';

export { buildImpactTriage, compactImpactTriage, describeClaimBadge } from './graph/triage.js';
export type {
  ClaimBadgeInfo, ClaimBadgeTone, CompactImpactTriage, CompactImpactTriagePointer,
  ImpactTriageBucket, ImpactTriageCounts, ImpactTriageInput, ImpactTriageItem, ImpactTriageReport,
} from './graph/triage.js';

// One answer laid out by what each file is to it, not by its kind or where a viewer last was:
// the result that answers it largest, the results beside it, the script and the commands that
// made them, and the data they started from. Roles come from the Graph's own links, so each
// keeps the basis it was drawn with: a result "changed while a command ran" is that, not a
// claim that the command produced it. A person or the Agent may later move an item to
// another role or hide it; what the record says stays the same.
export type BoardRole = 'primary' | 'supporting' | 'report' | 'method' | 'run' | 'input';
export type BoardRegister = 'figure' | 'table' | 'code' | 'qa';
export interface BoardItem { node: GraphNode; role: BoardRole; why: string; mentioned: boolean; curated?: boolean }
export interface AnswerBoard {
  turn: string; question: GraphNode; items: BoardItem[];
  // Commands of this message that changed no result: counted here, listed in the Console.
  otherCommands: number;
  omitted: Partial<Record<BoardRole, number>>;
}

// Classify a turn's real evidence shape so Overview matches the reading register instead of
// forcing one rigid template onto figures, wide tables, code edits, and pure Q&A.
export function boardRegister(board: AnswerBoard): BoardRegister {
  const primary = board.items.find(i => i.role === 'primary');
  if (primary) return primary.node.category === 'figures' ? 'figure' : 'table';
  const supporting = board.items.filter(i => i.role === 'supporting');
  if (supporting.length) return supporting.some(i => i.node.category === 'figures') ? 'figure' : 'table';
  if (board.items.length > 0 || board.otherCommands > 0) return 'code';
  return 'qa';
}

const fillerClauseRe = /^(?:(?:great|good)\s+question[!.,:;—–-]*|sure[!.,:;—–-]*|certainly[!.,:;—–-]*|absolutely[!.,:;—–-]*|of\s+course[!.,:;—–-]*|no\s+problem[!.,:;—–-]*|happy\s+to\s+help[!.,:;—–-]*|i['’]d\s+be\s+happy\s+to\s+help(?:\s+with\s+that)?[!.,:;—–-]*|let['’]s\s+(?:dive\s+(?:right\s+)?in(?:to)?|get\s+started|take\s+a\s+look)(?:[^.!?\n]{0,60})?[!.,:;—–-]*|here(?:'s|’s|\s+is)\s+(?:a\s+)?(?:quick\s+)?(?:summary|overview|breakdown)(?:\s+of[^:：.!?\n]{0,60})?[:：.!?\n]*|(?:好的|没问题|当然|明白|收到)[！!，,。：:\s]*(?:我来帮你[^。！!\n]{0,50}|我们(?:现在)?开始[^。！!\n]{0,40}|下面为你[^。！!\n]{0,50})?[！!。：:]*)\s*/iu;

const inlineOpenerRe = /^(?:(?:great|good)\s+question[!.,:;—–-]+\s+|(?:sure|certainly|absolutely|of\s+course|no\s+problem|happy\s+to\s+help)[!.,:;—–-]+\s+|i['’]d\s+be\s+happy\s+to\s+help[!.,:;—–-]+\s+|let['’]s\s+(?:dive\s+(?:right\s+)?in(?:to)?|get\s+started)[!.,:;—–-]+\s+|here(?:'s|’s|\s+is)\s+(?:a\s+)?(?:quick\s+)?(?:summary|overview|breakdown)(?:\s+of[^:：.!?\n]{0,48})?[:：.!?]\s+|(?:好的|没问题|当然|明白|收到)[！!，,]\s*(?:我们开始[^。！!\n]{0,24}[！!。]\s*)?)/iu;

function isPureFillerParagraph(paragraph: string): boolean {
  if (!paragraph || paragraph.length > 180) return false;
  if (/[`#|]|\](?:\(|\[)|^\s*(?:[-*+]|\d+\.)\s/m.test(paragraph)) return false;
  let rest = paragraph.trim();
  for (let i = 0; i < 3 && rest; i++) {
    const next = rest.replace(fillerClauseRe, '').trim();
    if (next === rest) return false;
    rest = next;
  }
  return rest.length === 0;
}

// Skip routine chatbot opener paragraphs or greeting clauses in collapsed previews when real
// substantive content follows. Never alters code blocks, numbers, links, or expanded full text.
export function leadAnswerExcerpt(markdown: string): { excerpt: string; skippedLead: boolean } {
  const raw = markdown.trim();
  if (!raw || raw.startsWith('```')) return { excerpt: markdown, skippedLead: false };
  const splitIdx = raw.search(/\r?\n[ \t]*\r?\n/);
  if (splitIdx > 0) {
    const first = raw.slice(0, splitIdx).trim();
    const rest = raw.slice(splitIdx).replace(/^\s+/, '');
    if (isPureFillerParagraph(first) && rest.replace(/\s+/g, '').length >= 24) {
      return { excerpt: rest, skippedLead: true };
    }
  }
  let trimmed = raw;
  for (let i = 0; i < 2; i++) {
    const next = trimmed.replace(inlineOpenerRe, '').trimStart();
    if (!next || next === trimmed) break;
    trimmed = next;
  }
  if (trimmed !== raw && trimmed.replace(/\s+/g, '').length >= 24) {
    return { excerpt: trimmed, skippedLead: true };
  }
  return { excerpt: markdown, skippedLead: false };
}

// Extract ordered project-relative paths highlighted by each session's project-notes.md section:
// Key results / figures first, then explicitly named deliverable files. Used only as a ranking
// preference over real observed WorkGraph outputs—never to fabricate unproduced files.
export function keyResultPaths(
  meanings: ReadonlyArray<{ conversationId: string | null; statements: ReadonlyArray<{ kind: string; links: readonly string[] }> }>,
): Map<string, string[]> {
  const byConv = new Map<string, string[]>();
  for (const section of meanings) {
    if (!section.conversationId) continue;
    const seen = new Set<string>();
    const ordered: string[] = [];
    const push = (links: readonly string[]) => {
      for (const path of links) {
        if (!path || seen.has(path)) continue;
        seen.add(path);
        ordered.push(path);
      }
    };
    for (const s of section.statements) if (s.kind === 'finding' || s.kind === 'figure') push(s.links);
    for (const s of section.statements) if (s.kind === 'file') push(s.links);
    if (ordered.length) byConv.set(section.conversationId, ordered);
  }
  return byConv;
}
// The protected resource is the page a person reads: past these, a role says how many more
// it has rather than growing.
export const boardLimits = { supporting: 4, method: 2, run: 2, input: 4, report: 2 };

// A command as a person names it: its first step, without where its output was sent.
// `python3 analysis.py > /tmp/out.txt 2>&1; echo done` is `python3 analysis.py`.
// Moving into a folder or setting a variable first is not the step; a script given inline is named so.
export function commandGist(command: string) {
  const steps = command.replace(/\s+/g, ' ').trim().split(/\s*(?:;|&&|\|\||\|)\s*/).filter(Boolean);
  const first = steps.find(step => !/^(?:cd|export|source|set|\.)\s/.test(step)) ?? steps[0] ?? '';
  const inline = /<<-?\s*['"]?\w+/.test(first);
  const bare = first.replace(/\s*\d?>>?\s*&?\S+/g, '').replace(/\s*<<-?\s*['"]?\w+['"]?.*$/, '').replace(/\s+-$/, '').trim();
  return (inline ? bare + ' (inline script)' : bare) || command.trim();
}
const quote = (text: string, max = 48) => { const t = commandGist(text); return '`' + (t.length > max ? t.slice(0, max - 1).trimEnd() + '…' : t) + '`'; };
const firstCodeLine = (text: string, max = 48) => {
  const line = text.split('\n').map(l => l.trim()).find(l => l && !/^#/.test(l)) ?? text.trim().split('\n')[0]?.trim() ?? '';
  return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line;
};
const runLabel = (node: GraphNode) => {
  if (node.operation === 'kernel.run') {
    const label = node.purpose?.trim() || firstCodeLine(node.ran ?? node.command ?? node.title);
    return '`' + (label.length > 48 ? label.slice(0, 47).trimEnd() + '…' : label) + '`';
  }
  return quote(node.command ?? node.title);
};
export function preferredPathsForTurn(
  preferred: ReadonlyMap<string, readonly string[]> | undefined,
  turn: { conversationId: string; sessionId?: string },
): readonly string[] | undefined {
  if (!preferred) return undefined;
  return preferred.get(turn.conversationId) ?? (turn.sessionId ? preferred.get(turn.sessionId) : undefined);
}
const isResult = (node: GraphNode) => node.category === 'figures' || node.category === 'results' || node.category === 'data';

export function answerBoard(
  graph: WorkGraph,
  turn: string,
  limits: typeof boardLimits = boardLimits,
  preferredPaths?: readonly string[],
): AnswerBoard | null {
  const question = graph.nodes.find(n => n.id === 'q:' + turn);
  if (!question) return null;
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const own = graph.edges.filter(e => e.turn === turn);
  const answer = (question.answer ?? '').toLowerCase();
  const mentioned = (node: GraphNode) => !!node.path && answer.includes((node.path.split('/').at(-1) ?? '').toLowerCase());
  const preferredOrder = new Map<string, number>();
  preferredPaths?.forEach((p, idx) => { if (!preferredOrder.has(p)) preferredOrder.set(p, idx); });
  const notesRank = (node: GraphNode) => (node.path !== undefined ? preferredOrder.get(node.path) : undefined) ?? Infinity;
  const runs = new Map<string, GraphNode>();
  const outputs = new Map<string, { node: GraphNode; edge: GraphEdge }>();
  for (const e of own) {
    const from = byId.get(e.from), to = byId.get(e.to);
    if (!from || !to || to.kind !== 'file') continue;
    const made = (from.kind === 'question' && (e.label === 'wrote' || e.label === 'edited' || e.label === 'changed meanwhile' || e.label === 'reported result')) || (from.kind === 'run' && e.label === 'changed while it ran');
    // A file of no kind the project shows — an Agent's own settings, a cache — is no output of the work.
    if (!made || !to.category || (to.path && /(?:^|\/)\.(?:claude|rho|codex|cursor|git|vscode)\//i.test(to.path))) continue;
    // A command's or runtime Notebook observation says more about where a file came from than a generic report.
    const known = outputs.get(to.id);
    const stronger = !known
      || (from.kind === 'run' && known.edge.from === question.id)
      || (e.source === 'kernel-runtime' && known.edge.label === 'reported result');
    if (stronger) outputs.set(to.id, { node: to, edge: e });
    if (from.kind === 'run') runs.set(from.id, from);
  }
  const items: BoardItem[] = [], omitted: AnswerBoard['omitted'] = {};
  const add = (role: BoardRole, list: Array<{ node: GraphNode; why: string }>) => {
    const limit = role === 'primary' ? 1 : limits[role];
    for (const { node, why } of list.slice(0, limit)) {
      const curated = notesRank(node) < Infinity;
      items.push({ node, role, why, mentioned: mentioned(node), ...(curated ? { curated: true } : {}) });
    }
    if (list.length > limit && role !== 'primary') omitted[role] = list.length - limit;
  };
  const madeBy = (o: { node: GraphNode; edge: GraphEdge }) => {
    const from = byId.get(o.edge.from)!;
    if (from.kind === 'run') return 'Changed while ' + runLabel(from) + ' ran';
    if (o.edge.label === 'wrote' && (o.edge.source === 'kernel-runtime' || o.edge.source === 'kernel-static')) return 'Written in Notebook';
    return o.edge.label === 'reported result' ? 'Reported in the Agent’s answer' : o.edge.label === 'changed meanwhile' ? 'Changed on disk during this message' : o.edge.label === 'edited' ? 'Edited by the Agent' : 'Written by the Agent';
  };
  // Observed outputs cited in project-notes.md Key results lead in exact order; otherwise
  // results named in the answer lead, then figures, then the newest.
  const results = [...outputs.values()].filter(o => isResult(o.node))
    .sort((a, b) => notesRank(a.node) - notesRank(b.node) || Number(mentioned(b.node)) - Number(mentioned(a.node)) || Number(b.node.category === 'figures') - Number(a.node.category === 'figures') || b.node.at - a.node.at);
  const lead = results.find(o => notesRank(o.node) < Infinity)
    ?? results.find(o => o.node.category === 'figures' && mentioned(o.node))
    ?? results.find(o => mentioned(o.node))
    ?? results.find(o => o.node.category === 'figures')
    ?? results[0];
  if (lead) add('primary', [{ node: lead.node, why: madeBy(lead) }]);
  add('supporting', results.filter(o => o !== lead).sort((a, b) => notesRank(a.node) - notesRank(b.node) || Number(mentioned(b.node)) - Number(mentioned(a.node)) || a.node.at - b.node.at).map(o => ({ node: o.node, why: madeBy(o) })));
  add('report', [...outputs.values()].filter(o => o.node.category === 'notes').sort((a, b) => notesRank(a.node) - notesRank(b.node) || a.node.at - b.node.at).map(o => ({ node: o.node, why: madeBy(o) })));
  // The method: a script a producing command ran, then scripts this message wrote or edited.
  const ranBy = (code: GraphNode) => own.filter(e => e.from === code.id && e.label === 'runs').map(e => byId.get(e.to)).filter((r): r is GraphNode => !!r && runs.has(r.id));
  const scripts = graph.nodes.filter(n => n.kind === 'file' && n.category === 'code' && (ranBy(n).length > 0 || outputs.has(n.id)))
    .sort((a, b) => ranBy(b).length - ranBy(a).length || a.at - b.at);
  add('method', scripts.map(code => {
    const run = ranBy(code)[0], edits = code.events.filter(e => e.turn === turn && (e.action === 'edit' || e.action === 'write')).length;
    const versions = code.versions?.length ?? 0;
    const parts = [run ? 'Run by ' + runLabel(run) : '', edits ? (edits === 1 ? 'Written in this message' : 'Written and edited ' + edits + ' times in this message') : '', versions > 1 ? versions + ' versions kept' : ''].filter(Boolean);
    if (!parts.length && outputs.has(code.id)) parts.push(madeBy(outputs.get(code.id)!));
    return { node: code, why: parts.join(' · ') };
  }));
  const producing = [...runs.values()].sort((a, b) => a.at - b.at);
  add('run', producing.map(run => {
    const made = own.filter(e => e.from === run.id && e.label === 'changed while it ran').length;
    return { node: run, why: made + (made === 1 ? ' file changed while it ran' : ' files changed while it ran') };
  }));
  // What it started from: data the message read, or a file a producing command read or named.
  const inputs = new Map<string, { node: GraphNode; why: string }>();
  for (const e of own) {
    const from = byId.get(e.from);
    if (!from || from.kind !== 'file' || outputs.has(from.id) || from.category === 'code') continue;
    const targetRun = byId.get(e.to);
    if (e.to === question.id && e.label === 'read') inputs.set(from.id, { node: from, why: e.source === 'kernel-runtime' || e.source === 'kernel-static' ? 'Read in Notebook' : 'Read by the Agent' });
    else if (e.label === 'read' && targetRun?.kind === 'run' && (runs.has(e.to) || own.some(link => link.label === 'reported result'))) inputs.set(from.id, { node: from, why: 'Read by ' + runLabel(targetRun) });
    else if (e.label === 'named' && targetRun?.kind === 'run' && (runs.has(e.to) || own.some(link => link.label === 'reported result')) && !inputs.has(from.id)) inputs.set(from.id, { node: from, why: 'Named by ' + runLabel(targetRun) });
  }
  add('input', [...inputs.values()].sort((a, b) => Number(b.node.category === 'data') - Number(a.node.category === 'data') || a.node.at - b.node.at));
  const commands = graph.nodes.filter(n => n.kind === 'run' && n.turn === turn && !runs.has(n.id));
  const otherCommands = commands.reduce((sum, n) => sum + (n.commands?.length ?? 1), 0);
  return { turn, question, items, otherCommands, omitted };
}

// Which message the board shows, and what was asked about it since. A message that made results
// holds the board; later messages in its conversation that made none are questions about it and
// follow it, until the next message that made results.
export function boardThreads(
  graph: WorkGraph,
  preferredPathsByConversation?: ReadonlyMap<string, readonly string[]>,
) {
  const asked = [...graph.turns].sort((a, b) => b.start - a.start);
  const boards = new Map(asked.map(t => [t.id, answerBoard(graph, t.id, boardLimits, preferredPathsForTurn(preferredPathsByConversation, t))]));
  const made = (id: string) => !!boards.get(id)?.items.some(i => i.role === 'primary' || i.role === 'supporting');
  const holders = asked.filter(t => made(t.id));
  const threads = (holders.length ? holders : asked).map(turn => {
    const later = asked.filter(t => t.conversationId === turn.conversationId && t.start > turn.start).sort((a, b) => a.start - b.start);
    const next = later.findIndex(t => made(t.id));
    return { turn, board: boards.get(turn.id)!, followUps: holders.length ? (next < 0 ? later : later.slice(0, next)) : [] };
  });
  return threads.filter(t => t.board);
}

/**
 * Pure four-column impact triage projection for Overview UI — shares the exact deterministic
 * classifier used by `perspective.ts` and `rho_graph_read(mode: 'overview')` with zero top-level
 * side effects so `leadAnswerExcerpt` remains cleanly tree-shakeable in the initial web bundle.
 */
export function overviewImpactTriage(input: ImpactTriageInput): ImpactTriageReport {
  return buildImpactTriage(input);
}

/** Filter a project-wide four-column triage report onto one AnswerBoard turn or path scope. */
export function boardTriageForTurn(
  triage: ImpactTriageReport,
  options: { lineId?: string | null; paths?: readonly string[] } = {},
): ImpactTriageReport {
  const lineId = options.lineId ?? null;
  const pathSet = options.paths?.length
    ? new Set(options.paths.map(p => p.replace(/\\/g, '/').replace(/^\.?\//, '').trim()).filter(Boolean))
    : null;
  if (!lineId && !pathSet) return triage;
  const matches = (item: ImpactTriageItem): boolean => {
    if (lineId && item.lineId === lineId) return true;
    if (pathSet && item.paths.some(p => pathSet.has(p))) return true;
    return false;
  };
  const conflicts = triage.conflicts.filter(matches);
  const affected = triage.affected.filter(matches);
  const incomplete = triage.incomplete.filter(matches);
  const intact = triage.intact.filter(matches);
  return {
    counts: {
      conflicts: conflicts.length,
      affected: affected.length,
      incomplete: incomplete.length,
      intact: intact.length,
    },
    conflicts,
    affected,
    incomplete,
    intact,
  };
}
