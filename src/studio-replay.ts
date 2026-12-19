import type { RhoOutput } from './contracts/contract.generated.js';
import type { StudioMessage } from './studio-chapters.js';
import type { StudioFile, StudioVersion } from './studio-layout.js';
import type { EventMark } from './timeline-events.js';
import type { WorkGraph } from './work-graph.js';

type Cell = RhoOutput<'kernel.read'>['cells'][number];
export interface ReplayUse {
  key: string;
  at: number;
  kind: 'cell' | 'command';
  title: string;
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
    use.output = [...cell.outputs.map(o => o.kind === 'plot' ? 'Plot ' + o.plot : o.text),
      ...(cell.problem ? [cell.problem] : [])].join('\n');
    use.cut = cell.cut;
  }
  return use;
}

// One chapter per actual utterance. Group visits *within* that chapter.
// Never move the previous chapter's entry or mount a second live editor.
// graph and messages must be from the cut at the playhead.
export function replayParts(messages: StudioMessage[], graph: WorkGraph, files: StudioFile[],
  marks: EventMark[], cells: Cell[], at: number | null): ReplayPart[] {
  const parts: ReplayPart[] = [{ key: 'start', uses: [], files: [] }, ...messages.map(message =>
    ({ key: message.key, message, uses: [], files: [] }))];
  const partAt = (time: number) => parts.findLast(part => !part.message || part.message.at <= time)!;
  const records = new Map(cells.map(cell => ['kernel.events:' + cell.cellId, cell]));
  const uses = marks.filter(m => (at === null || m.at <= at) && (m.source === 'kernel.events' || m.source === 'console.events'))
    .map(m => recordedUse(m, records.get(m.key), at));
  const notebook = marks.some(m => m.source === 'kernel.events' && m.who === 'conversation');
  const byNode = new Map<string, string>();
  for (const node of graph.nodes) {
    if (node.path) byNode.set(node.id, node.path);
    if (node.kind !== 'run' || (at !== null && node.at > at)) continue;
    // The graph also counts kernel invocations among the Agent's runs.
    // Use the plugin's record when available, without pairing by proximity.
    const kernel = node.operation === 'kernel.run';
    if (kernel && notebook && node.outcome !== 'rejected') continue;
    uses.push({ key: node.id, at: node.at, kind: kernel ? 'cell' : 'command',
      title: node.purpose || (node.command === 'a command' ? node.operation || node.tool || 'Command' : node.title),
      code: node.ran === 'a command' ? undefined : node.ran, output: node.output?.text, cut: node.output?.cut,
      status: node.outcome === 'requested' ? 'running' : node.end ?? node.outcome });
  }
  for (const use of uses.sort((a, b) => a.at - b.at)) partAt(use.at).uses.push(use);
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
    const path = byNode.get(event.node);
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
