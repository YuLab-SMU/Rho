import { displayCommand, segments, toolActivity } from './conversation-presentation.js';
import type { RhoOutput } from './contracts/contract.generated.js';
import type { StudioMessage } from './studio-chapters.js';
import type { StudioFile, StudioVersion } from './studio-layout.js';
import type { EventMark } from './timeline-events.js';
import type { GraphNode, GraphTurn, WorkGraph } from './work-graph.js';

// A rejected call does not establish a graph dependency. Keep its receipt
// available for playback without making the requested resource a graph input.
export function rejectedMoments(turns: readonly GraphTurn[]) {
  return turns.flatMap(({ conversationId, turn }) => turn.steps.flatMap((step, index) => {
    if (step.kind !== 'tool' || step.outcome !== 'rejected') return [];
    const at = Date.parse(step.outcomeAt ?? step.at);
    const activity = toolActivity(step, null);
    if (!Number.isFinite(at) || activity.outcome !== 'rejected') return [];
    const file = activity.targetKind === 'path' ? activity.target?.split(/[\\/]/).at(-1) : undefined;
    return [{ key: 'rejected:' + JSON.stringify([conversationId, turn.id, step.seq ?? index]), at, file }];
  }));
}

type Cell = RhoOutput<'kernel.read'>['cells'][number];
export interface ReplayUse {
  key: string;
  at: number;
  kind: 'cell' | 'command';
  title: string;
  purpose?: string;
  number?: number;
  code?: string;
  output?: string;
  cut?: boolean;
  status?: string;
}
export interface ReplayPart {
  key: string;
  message?: StudioMessage;
  uses: ReplayUse[];
  files: { path: string; at: number; version?: StudioVersion }[];
  previousCell?: ReplayUse;
  previousCommand?: ReplayUse;
}

// Marks are already scoped to this conversation (and the person's work
// since it began). A cell ID is the only join to code and output. A tool
// start and a kernel receipt need not have the same timestamp.
function recordedUse(mark: EventMark, cell: Cell | undefined, at: number | null): ReplayUse {
  const kind = mark.source === 'kernel.events' ? 'cell' : 'command';
  const ended = at === null || (cell ? !!cell.endedAt && Date.parse(cell.endedAt) <= at : mark.end <= at);
  const use: ReplayUse = { key: mark.key, at: mark.at, kind,
    title: (mark.who === 'person' ? 'You · ' : '') + (cell?.purpose || mark.label),
    status: ended ? cell?.state ?? mark.outcome : 'running' };
  if (!cell) return use;
  use.number = cell.number;
  use.code = cell.code;
  // A saved cell contains its final output. Do not reveal any of it while
  // the playhead is between the recorded start and finish.
  if (ended && cell.endedAt) {
    use.output = [...cell.outputs.map(o => o.kind === 'plot' ? 'Plot ' + o.plot :
      (o.offset !== undefined && o.offset === cell.outputRange?.tailStart ? '[… omitted …]\n' : '') + (o.text ?? '')),
      ...(cell.problem ? [cell.problem] : [])].join('\n');
    use.cut = cell.cut;
  }
  return use;
}

// Live windows and Replay share the same activity labels. Only Replay
// needs the separate read of retained cell code and output.
export function studioUses(graph: WorkGraph, marks: EventMark[], cells: Cell[] = [], at: number | null = null) {
  const records = new Map(cells.map(cell => ['kernel.events:' + cell.cellId, cell]));
  const uses = marks.filter(m => (at === null || m.at <= at) && (m.source === 'kernel.events' || m.source === 'console.events'))
    .map(m => recordedUse(m, records.get(m.key), at));
  const notebook = marks.some(m => m.source === 'kernel.events' && m.who === 'conversation');
  for (const node of graph.nodes) {
    if (node.kind !== 'run' || (at !== null && node.at > at)) continue;
    // The graph also counts kernel invocations among the Agent's runs.
    // Use the plugin's record when available, without pairing by proximity.
    const kernel = node.operation === 'kernel.run';
    if (kernel && notebook && node.outcome !== 'rejected') continue;
    uses.push({ key: node.id, at: node.at, purpose: node.purpose, kind: kernel ? 'cell' : 'command',
      title: node.purpose || (node.command === 'a command' ? node.operation || node.tool || 'Command' : node.title),
      code: node.ran === 'a command' ? undefined : node.ran, output: node.output?.text, cut: node.output?.cut,
      status: node.outcome === 'requested' ? 'running' : node.end ?? node.outcome });
  }
  return uses.sort((a, b) => a.at - b.at);
}

// One chapter per actual utterance. Group visits *within* that chapter.
// Never move the previous chapter's entry or mount a second live editor.
// graph and messages must be from the cut at the playhead.
export function replayParts(messages: StudioMessage[], graph: WorkGraph, files: StudioFile[],
  marks: EventMark[], cells: Cell[], at: number | null): ReplayPart[] {
  const parts: ReplayPart[] = [{ key: 'start', uses: [], files: [] }, ...messages.map(message =>
    ({ key: message.key, message, uses: [], files: [] }))];
  const byNode = new Map(graph.nodes.map(n => [n.id, n]));
  const partAt = (time: number, run?: GraphNode) => parts.findLast(({ message }) => {
    if (!message || message.at < time) return true;
    if (message.at > time) return false;
    // A command and the words after it can share a millisecond. Only
    // steps from the same turn have an order we can use to break the tie.
    return !run?.turn || message.turn !== run.turn || message.stepIndex === undefined ||
      run.stepIndex === undefined || message.stepIndex < run.stepIndex;
  })!;
  for (const use of studioUses(graph, marks, cells, at)) partAt(use.at, byNode.get(use.key)).uses.push(use);
  const visible = new Map(files.map(f => [f.path, f]));
  const visits = new Map<string, ReplayPart['files'][number]>();
  const visit = (path: string, time: number) => {
    if (!visible.has(path) || (at !== null && time > at)) return;
    const part = partAt(time), key = part.key + '\n' + path;
    const previous = visits.get(key);
    if (previous) previous.at = Math.min(previous.at, time);
    else {
      const file = { path, at: time };
      visits.set(key, file);
      part.files.push(file);
    }
  };
  for (const file of files) visit(file.path, file.first);
  for (const event of graph.events) {
    const path = byNode.get(event.node)?.path;
    if (path && event.action !== 'capture') visit(path, event.at);
  }
  let cell: ReplayUse | undefined, command: ReplayUse | undefined;
  for (const [i, part] of parts.entries()) {
    part.previousCell = cell;
    part.previousCommand = command;
    part.files.sort((a, b) => a.at - b.at);
    // The most recent capture available by the end of this step, never a
    // later step's revision or the current working copy.
    const next = parts[i + 1]?.message?.at ?? Infinity;
    for (const file of part.files) {
      file.version = visible.get(file.path)!.versions.findLast(v => v.at < next && (at === null || v.at <= at));
    }
    for (const use of part.uses) {
      if (use.kind === 'cell') cell = use;
      else command = use;
    }
  }
  return parts.filter(part => part.message || part.uses.length || part.files.length);
}

export function recordedOutcome(use: ReplayUse) {
  switch (use.status) {
    case 'running': return 'running';
    case 'done': case 'returned': case 'Exit 0': case 'Finished': case 'completed': return 'finished';
    case 'failed': case 'Failed': return 'failed';
    case 'Refused': case 'rejected': return 'refused';
    case 'stopped': case 'cancelled': return 'stopped';
    default: return /^Exit -?\d+$/.test(use.status ?? '') ? 'failed' : 'unknown';
  }
}

// Group by the recorded operation, not its arguments' apparent intent. In
// particular, repeated tool names don't imply the same inputs or results.
function operationTitle(use: ReplayUse) {
  if (use.number != null) return '[' + use.number + '] ' + use.title;
  if (use.purpose || use.kind === 'cell') return use.title;
  // A short, complete diagnostic can be read without unfolding the log.
  // Do not guess a cause from one line of a longer or truncated output.
  const output = use.output?.trim();
  if (recordedOutcome(use) === 'failed' && !use.cut && output && output.length <= 140 && !/[\r\n]/.test(output))
    return 'Output · ' + output;
  // Only name literal file operands of a simple read. Keep the actual
  // command in the disclosure, including any later shell segments.
  if (use.code) {
    const source = displayCommand(use.code)
      .replace(/^(?:\/[\w.-]+\/)?(?:zsh|bash|sh)\s+-[il]*c\s+['"]/, '')
      .replace(/^(?:export\s+\w+=[^\n]*\n)+/, '');
    const parts = segments(source);
    const first = parts.find(s => !/^(cd|pwd)(\s|$)/.test(s));
    if (first && /^(read|cat|head|tail)\s/.test(first)) {
      const names = first.split(/\s+/).slice(1).filter(s => /^[\w./-]+\.\w+$/.test(s)).map(s => s.split('/').at(-1));
      if (names.length) return 'Read ' + names.slice(0, 3).join(', ') + (names.length > 3 || parts.at(-1) !== first ? '…' : '');
    }
    if (first && /^ls(\s|$)/.test(first)) {
      const dir = first.split(/\s+/).slice(1).find(s => /^[.\w/][\w./-]*$/.test(s));
      return 'List files' + (dir ? ' in ' + dir : '') + (parts.at(-1) !== first ? '…' : '');
    }
    // The shell wrapper and temporary directory can fill the whole line.
    // Name the first invocation without attributing the script's exit to it.
    if (first && (source.includes('\n') || use.title.endsWith('…'))) {
      const [program, ...args] = first.split(/\s+/);
      const names = args.filter(s => /^[\w./-]+\.\w+$/.test(s) && !s.startsWith('-')).map(s => s.split('/').at(-1));
      if (program && /^[\w./-]+$/.test(program) && names.length)
        return program.split('/').at(-1) + ' · ' + names.slice(0, 3).join(', ') + ' …';
    }
    return use.title;
  }
  const tool = /^mcp(?:__|\.)(.+?)(?:__|\.)([\w-]+)$/.exec(use.title);
  if (tool) {
    const service = tool[1]!, name = tool[2]!.replace(/^rho_/, '').replace(/[-_]+/g, ' ').replace(/\bid\b/gi, 'ID');
    if (name) return service.charAt(0).toUpperCase() + service.slice(1) + ' · ' + name.charAt(0).toUpperCase() + name.slice(1);
  }
  return use.title;
}

export function visitSummary(uses: ReplayUse[]) {
  const totals = { failed: 0, refused: 0, stopped: 0, unknown: 0, running: 0, finished: 0 };
  const groups: { use: ReplayUse; count: number; title: string; outcome: keyof typeof totals }[] = [];
  for (const use of uses) {
    const outcome = recordedOutcome(use);
    totals[outcome]++;
    const last = groups.at(-1);
    const same = last && use.kind === 'command' && use.title === last.use.title && use.code === last.use.code &&
      (outcome !== 'failed' || (use.output === last.use.output && use.cut === last.use.cut));
    if (same && (last.outcome === outcome ||
        (['finished', 'running'].includes(outcome) && ['finished', 'running'].includes(last.outcome)))) {
      last.count++;
      if (outcome === 'running' || last.outcome !== 'running') {
        last.outcome = outcome;
        last.use = use;
      }
    } else groups.push({ use, count: 1, title: operationTitle(use), outcome });
  }
  // Keep a failure or an unresolved action visible even after a later success.
  const running = groups.findLast(g => g.outcome === 'running');
  const problem = groups.findLast(g => g.outcome !== 'finished' && g.outcome !== 'running');
  const focus = running ?? groups.at(-1);
  const other = problem && problem !== focus ? problem :
    groups.findLast(g => g !== focus && g.title !== focus?.title);
  return { totals, lines: groups.filter(g => g === focus || g === other) };
}
