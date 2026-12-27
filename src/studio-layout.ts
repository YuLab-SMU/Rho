import { answerBoard, boardLimits, preferredPathsForTurn } from './answer-board.js';
import { projectPath, type GraphNode, type GraphTurn, type PathScope, type WorkGraph } from './work-graph.js';
import { isIgnoredProjectPath } from './project-ignore.js';
import type { LayoutNode, LayoutTree } from './shell-layout.js';
import { projectNotesPath } from './project-notes.js';
import type { RhoOutput } from './contracts/contract.generated.js';

// Studio can show a conversation by first appearance or arrange it by role.
// The roles are the answer board's: the data it read, the
// scripts that were run, the results and reports they made. Each role has one place, in the
// order the work flows: inputs above the code, the commands that ran it below, results beside
// them, figures above the tables and reports. A file has one view, whichever version is shown; the structure changes only when a role
// first appears. The person's own arrangement, once saved, is kept: files that were already
// there when they arranged it are not put back, and later files join their role's place.
export type StudioRole = 'input' | 'code' | 'result' | 'report';
export interface StudioVersion { resource: { id: string; version: string }; at: number }
export interface StudioFile {
  path: string; title: string; role: StudioRole; category: string | null;
  access?: 'Read' | 'Written' | 'Edited';
  // Whether an answer led with it, when the work first had the file, and every version it
  // kept, oldest first.
  lead: boolean; first: number; versions: StudioVersion[];
}
// The protected resource is the screen: past these, a role's further files stay in the list of
// the step they belong to, and Files keeps them all.
export const studioLimits = { input: 3, code: 3, result: 6, report: 2 };
// Two columns of views need this much stage to stay readable (a script's lines, a table's columns);
// a narrower stage keeps two places, one above the other, each the stage's whole width.
export const studioWidths = { columnsPx: 1100 };
export const studioIds = { made: 'studio-made', work: 'studio-work', root: 'studio', left: 'studio-left', input: 'studio-input', code: 'studio-code', commands: 'studio-commands', right: 'studio-right', figures: 'studio-figures', result: 'studio-result', console: 'studio-console', session: 'studio-session' };
// Index the entire conversation already in memory. Only visible rows need live views.
const unlimited = { supporting: Infinity, method: Infinity, run: 0, input: Infinity, report: Infinity } satisfies typeof boardLimits;
const rank: Record<StudioRole, number> = { code: 0, result: 1, report: 2, input: 3 };

function versionsOf(nodes: GraphNode[]): StudioVersion[] {
  const seen = new Map<string, StudioVersion>();
  for (const node of nodes) {
    const all = node.versions?.length ? node.versions : node.resource ? [{ resource: node.resource, capturedAt: node.capturedAt ?? node.at }] : [];
    for (const v of all) {
      const key = v.resource.id + '@' + v.resource.version;
      if (!seen.has(key)) seen.set(key, { resource: { id: v.resource.id, version: v.resource.version }, at: v.capturedAt });
    }
  }
  return [...seen.values()].sort((a, b) => a.at - b.at);
}

// Roles come from the whole record: what each file turned out to be to the work. A replay then
// only decides when a file joins and which of its versions shows, so a result read back by the
// Agent mid-way is still a result, as the work went on to show. Within a role a result an answer
// led with comes first, then files in the order the work first had them, so views keep their
// places while the work goes on.
export function studioFiles(
  graph: WorkGraph,
  preferredPathsByConversation?: ReadonlyMap<string, readonly string[]>,
): StudioFile[] {
  const found = new Map<string, StudioFile>();
  const preferredRank = new Map<string, number>();
  if (preferredPathsByConversation) {
    for (const paths of preferredPathsByConversation.values()) {
      paths.forEach((p, idx) => {
        const prev = preferredRank.get(p);
        if (prev === undefined || idx < prev) preferredRank.set(p, idx);
      });
    }
  }
  const byPath = new Map<string, GraphNode[]>();
  for (const node of graph.nodes) if (node.kind === 'file' && node.path) {
    const list = byPath.get(node.path) ?? [];
    list.push(node);
    byPath.set(node.path, list);
  }
  const take = (node: GraphNode, role: StudioRole, lead: boolean) => {
    // The project's notes have their own panel beside every Studio, so they take no place here.
    if (!node.path || node.path === projectNotesPath) return;
    const known = found.get(node.path);
    if (known && rank[known.role] < rank[role]) return;
    if (known && known.role === role) { known.lead ||= lead; return; }
    const nodes = byPath.get(node.path) ?? [node];
    const first = nodes.reduce((t, n) => n.events.reduce((a, e) => Math.min(a, e.at), Math.min(t, n.at)), Infinity);
    found.set(node.path, { path: node.path, title: node.title, role, category: node.category ?? null, lead, first, versions: versionsOf(nodes) });
  };
  for (const turn of [...graph.turns].sort((a, b) => a.start - b.start)) {
    const board = answerBoard(graph, turn.id, unlimited, preferredPathsForTurn(preferredPathsByConversation, turn));
    for (const item of board?.items ?? []) {
      const role: StudioRole | null = item.role === 'method' ? 'code' : item.role === 'primary' || item.role === 'supporting' ? 'result' : item.role === 'report' ? 'report' : item.role === 'input' ? 'input' : null;
      if (role) take(item.node, role, item.role === 'primary');
    }
  }
  const notesOrder = (p: string) => preferredRank.get(p) ?? Infinity;
  return [...found.values()].sort((a, b) => rank[a.role] - rank[b.role] || (a.role === 'input' && b.role === 'input' ? Number(b.category === 'data') - Number(a.category === 'data') : 0) || Number(b.lead) - Number(a.lead) || notesOrder(a.path) - notesOrder(b.path) || a.first - b.first || a.path.localeCompare(b.path));
}

// The files as they stood at a moment: those the work had by then, each with the versions kept
// by then. Null is now.
export function studioAt(files: StudioFile[], at: number | null): StudioFile[] {
  if (at === null) return files;
  return files.filter(f => f.first <= at).map(f => ({ ...f, versions: f.versions.filter(v => v.at <= at) }));
}

export interface StudioPlot {
  cellId: string; plot: number; notebook: string | null; label: string; width?: number; height?: number;
}
export type StudioCell = RhoOutput<'kernel.read'>['cells'][number];
export interface StudioRow { key: string; first: number; files: StudioFile[]; suffix: string; plot?: StudioPlot; cell?: StudioCell }

// The paths a tool actually addressed and the files the interpreter observed
// are separate from filenames mentioned in prose, shell text or source code.
// A path already on the board keeps its versions and has just one window.
export function studioMaterials(files: StudioFile[], turns: GraphTurn[], cells: StudioCell[], project: PathScope): StudioFile[] {
  const found = new Map(files.map(file => [file.path, file]));
  function add(raw: string, at: string, access: NonNullable<StudioFile['access']>) {
    const path = projectPath(raw, project), first = Date.parse(at);
    if (!path || isIgnoredProjectPath(path) || path.split('/').some(part => part.startsWith('.')) || !Number.isFinite(first)) return;
    const table = /\.(csv|tsv|tab)$/i.test(path);
    if (!table && !/\.(r|py|rmd|qmd|sql|sh|js|mjs|ts)$/i.test(path)) return;
    const old = found.get(path);
    const action = old?.access === 'Written' ? 'Written' : access === 'Read' ? old?.access ?? access : access;
    const output = action !== 'Read' || old?.role === 'result';
    found.set(path, {
      title: path.split('/').at(-1)!, lead: false, versions: [], category: table ? output ? 'results' : 'data' : 'code',
      ...old, path, role: table ? output ? 'result' : 'input' : 'code', access: action,
      first: Math.min(first, old?.first ?? Infinity),
    });
  }
  for (const { turn, external } of turns) {
    if (!external || turn.by !== 'workbuddy') continue;
    for (const step of turn.steps ?? []) {
      if (step.kind !== 'tool' || step.outcome !== 'returned' || step.failed || !step.detail) continue;
      if (step.tool === 'Read') add(step.detail, step.at, 'Read');
      if (step.tool === 'Write') add(step.detail, step.at, 'Written');
      if (step.tool === 'Edit') add(step.detail, step.at, 'Edited');
    }
  }
  for (const cell of cells) {
    if (cell.placeId) continue;
    const start = cell.startedAt ?? cell.queuedAt, end = cell.endedAt ?? start;
    for (const file of cell.observedFiles ?? []) {
      if (file.how === 'read') add(file.path, start, 'Read');
      if (file.how === 'wrote') add(file.path, end, 'Written');
    }
  }
  return [...found.values()];
}

export function studioCodeRows(cells: StudioCell[]): StudioRow[] {
  return cells.flatMap(cell => {
    const first = Date.parse(cell.startedAt ?? cell.queuedAt);
    if (!Number.isFinite(first) || !cell.code.trim()) return [];
    return [{ key: 'code:' + cell.cellId, first, files: [], suffix: '', cell }];
  });
}

// Only a cell explicitly linked to this conversation can supply a plot.
// An unrelated cell can have the same author, title and time.
export function studioPlotRows(cells: RhoOutput<'kernel.read'>['cells'], ids: ReadonlySet<string>): StudioRow[] {
  return cells.flatMap(cell => {
    if (!ids.has(cell.cellId)) return [];
    const first = Date.parse(cell.endedAt ?? cell.startedAt ?? cell.queuedAt);
    if (!Number.isFinite(first)) return [];
    const outputs = cell.outputs.filter(o => o.kind === 'plot' && o.plot != null && o.plot > 0);
    return outputs.map(o => {
      const label = (cell.purpose || (cell.language === 'python' ? 'Python' : 'R') + ' cell ' + cell.number)
        + (outputs.length > 1 ? ' · Plot ' + o.plot : '');
      return { key: 'plot:' + cell.cellId + ':' + o.plot, first, files: [], suffix: '',
        plot: { cellId: cell.cellId, plot: o.plot!, notebook: cell.notebook ?? null, label, width: o.width, height: o.height } };
    });
  });
}

// A window enters once. Later versions and reads stay in its original place.
// Adjacency is for display only. A common observation does not establish authorship.
export function studioRows(files: StudioFile[], graph: WorkGraph, firstRun: number, firstCell: number): StudioRow[] {
  const paths = new Map(graph.nodes.filter(n => n.path).map(n => [n.id, n.path!]));
  const batch = new Map<string, { at: number; turn: string; run: string }>();
  for (const edge of graph.edges) {
    const path = paths.get(edge.to) ?? paths.get(edge.from);
    if (!path) continue;
    const prev = batch.get(path);
    const run = edge.label === 'changed while it ran' ? edge.from : '';
    if (!prev || edge.at < prev.at || (edge.at === prev.at && run)) {
      batch.set(path, { at: edge.at, turn: edge.turn, run });
    }
  }
  const rows: StudioRow[] = files.map(file => ({
    key: file.path, first: file.first, files: [file], suffix: /\.([^.\/]+)$/.exec(file.path)?.[1]?.toLowerCase() ?? '',
  }));
  const order = new Intl.Collator('en', { numeric: true });
  const byTime = (a: StudioRow, b: StudioRow) => a.first - b.first || a.files.length - b.files.length || order.compare(a.key, b.key);
  const result: StudioRow[] = [];
  // A command notification can arrive inside a burst of disk writes,
  // and another folder can sort between two files with the same timestamp.
  // Treat these as simultaneous only for display. Keep distinct runs apart.
  const concurrentMs = 100;
  const stacks = new Map<string, { row: StudioRow; run: string }>();
  for (const row of rows.sort(byTime)) {
    const file = row.files[0]!, source = batch.get(row.key);
    const folder = file.path.slice(0, file.path.lastIndexOf('/') + 1);
    const key = JSON.stringify([source?.turn, folder, file.role, row.suffix]);
    const last = stacks.get(key), run = source?.run ?? '';
    if (row.suffix && !/\.rho\.html$/i.test(row.key) && last && !(run && last.run && run !== last.run)) {
      const previous = last.row.files.at(-1)!.first;
      const nearby = row.first - previous <= concurrentMs;
      const consecutive = last.row === result.at(-1) && run === last.run &&
        ![firstRun, firstCell].some(t => previous < t && t <= row.first);
      if (nearby || consecutive) {
        last.row.files.push(file);
        last.run ||= run;
        continue;
      }
    }
    result.push(row);
    stacks.set(key, { row, run });
  }
  for (const [key, first] of [[studioIds.console, firstRun], [studioIds.session, firstCell]] as const) {
    if (Number.isFinite(first)) result.push({ key, first, files: [], suffix: '' });
  }
  result.sort(byTime);
  return result;
}

const group = (id: string, children: string[]): LayoutNode => ({ id, kind: 'group', children });
const split = (id: string, axis: 'horizontal' | 'vertical', parts: Array<{ id: string; weight: number }>): LayoutNode =>
  ({ id, kind: 'group', children: parts.map(p => p.id), presentation: { mode: 'split', axis, weights: parts.map(p => p.weight) } });

// The arrangement the roles call for, from nothing. A figure is drawn at its own size, so the
// figures have their own place above the tables and reports that scroll.
// The cells the Agent ran in a live session share the commands' place, as another way it ran code.
// In rows, for a stage without room for two columns, what the work made is one place (figures
// first) above how it was made (the script, then the cells, commands and data), each as tabs.
export function studioTree(views: Array<{ role: StudioRole; node: LayoutNode; figure?: boolean }>, commands: LayoutNode | null, session: LayoutNode | null = null, form: 'columns' | 'rows' | 'tabs' = 'columns'): LayoutTree | null {
  const nodes: LayoutNode[] = [];
  const region = (id: string, members: LayoutNode[]) => { if (!members.length) return null; nodes.push(group(id, members.map(m => m.id)), ...members); return id; };
  const of = (role: StudioRole) => views.filter(v => v.role === role).slice(0, studioLimits[role]);
  if (form === 'tabs') {
    // Keep the live working surface in one group. Incoming views become tabs
    // without subdividing the person's editor or commands pane.
    const members = [...of('code').map(v => v.node), session, commands, ...of('result').map(v => v.node),
      ...of('report').map(v => v.node), ...of('input').map(v => v.node)].filter((n): n is LayoutNode => !!n);
    const rootId = region(studioIds.work, members);
    return rootId ? { rootId, nodes } : null;
  }
  if (form === 'rows') {
    const results = [...of('result'), ...of('report')];
    const made = region(studioIds.made, [...results.filter(v => v.figure), ...results.filter(v => !v.figure)].map(v => v.node));
    const work = region(studioIds.work, [...of('code').map(v => v.node), session, commands, ...of('input').map(v => v.node)].filter((n): n is LayoutNode => !!n));
    if (made && work) { nodes.push(split(studioIds.root, 'vertical', [{ id: made, weight: 1.15 }, { id: work, weight: 1 }])); return { rootId: studioIds.root, nodes }; }
    const one = made ?? work;
    return one ? { rootId: one, nodes } : null;
  }
  const column = (id: string, parts: Array<{ id: string; weight: number } | null>) => {
    const present = parts.filter((p): p is { id: string; weight: number } => !!p);
    if (present.length < 2) return present[0]?.id ?? null;
    nodes.push(split(id, 'vertical', present)); return id;
  };
  const input = region(studioIds.input, of('input').map(v => v.node)), code = region(studioIds.code, of('code').map(v => v.node));
  const run = region(studioIds.commands, [session, commands].filter((n): n is LayoutNode => !!n));
  const made = [...of('result'), ...of('report')];
  const figures = region(studioIds.figures, made.filter(v => v.figure).map(v => v.node)), result = region(studioIds.result, made.filter(v => !v.figure).map(v => v.node));
  const leftId = column(studioIds.left, [input ? { id: input, weight: 1.4 } : null, code ? { id: code, weight: 1.2 } : null, run ? { id: run, weight: 1.4 } : null]);
  const rightId = column(studioIds.right, [figures ? { id: figures, weight: 1.25 } : null, result ? { id: result, weight: 1 } : null]);
  if (leftId && rightId) { nodes.push(split(studioIds.root, 'horizontal', [{ id: leftId, weight: 1 }, { id: rightId, weight: 1.3 }])); return { rootId: studioIds.root, nodes }; }
  const only = leftId ?? rightId;
  return only ? { rootId: only, nodes } : null;
}

// The person's saved arrangement with the work's later files added by role, and every view of
// a file showing the version derived for it now. `known` says which views the person had seen
// placed when they arranged it; those they closed stay closed.
export function studioMerge(saved: LayoutTree, derived: LayoutTree, known: (viewId: string) => boolean, keepPanes = false): LayoutTree {
  const nodes = structuredClone(saved.nodes) as LayoutNode[];
  let rootId = saved.rootId;
  const byId = (id: string) => nodes.find(n => n.id === id);
  const fresh = new Map(derived.nodes.filter(n => n.kind === 'view').map(n => [n.id, n]));
  // A view the work also derives shows what the work has now.
  for (const node of nodes) { const now = node.kind === 'view' ? fresh.get(node.id) : undefined; if (now) { node.bindings = now.bindings; node.props = now.props; } }
  for (const [id, view] of fresh) {
    if (byId(id) || known(id)) continue;
    const home = derived.nodes.find(n => n.kind === 'group' && n.children?.includes(id))!;
    let target = byId(home.id);
    if (keepPanes && (!target || target.kind !== 'group' || target.presentation?.mode === 'split')) {
      // A new role should not split a manually arranged workspace. Prefer
      // other views from that role or component, then any existing tab group.
      const tabs = nodes.filter(n => n.kind === 'group' && n.presentation?.mode !== 'split');
      target = tabs.find(n => n.children?.some(c => home.children?.includes(c)))
        ?? tabs.find(n => n.children?.some(c => byId(c)?.component === view.component)) ?? tabs[0];
    }
    if (!target || target.kind !== 'group' || target.presentation?.mode === 'split') {
      // The role's place was closed: it opens again beside what the person kept.
      target = group(home.id, []); nodes.push(target);
      const root = byId(rootId)!;
      if (root.presentation?.mode === 'split' && root.presentation.axis === 'horizontal') { root.children = [...root.children!, target.id]; root.presentation = { ...root.presentation, weights: [...(root.presentation.weights ?? root.children.slice(1).map(() => 1)), 1] }; }
      else { let wrap = 'studio-wrap', n = 1; while (byId(wrap)) wrap = 'studio-wrap-' + ++n; nodes.push(split(wrap, 'horizontal', [{ id: rootId, weight: 1 }, { id: target.id, weight: 1 }])); rootId = wrap; }
    }
    target.children = [...target.children!, id];
    nodes.push(view);
  }
  return { rootId, nodes };
}
