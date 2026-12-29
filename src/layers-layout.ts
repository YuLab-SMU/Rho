import type { Basis } from './work-graph.js';
import type { InquiryBinding } from './graph/inquiry-binding.js';
import { flows, lineCoordination, lineExploration, lineFiles, links, type FlowKind, type Link, type WorkLayers, type WorkNode } from './work-layers.js';

// Where the Graph draws the levels a person has opened (work-layers.ts). Closed, a line of work
// is one card and the workspace is its lines in the order they began, joined where one builds on another. Opened, a line
// is a frame read left to right: the files it used, the work, the files the work made, and what
// the notes conclude from them. The work is a column that opens in place, a message into its
// activities and an activity into its steps, and every line to a file moves to the deepest
// node on screen that stands for the step it was recorded on. Nothing is left out for size:
// what is drawn is what is open.

export type ItemKind = 'line' | 'frame' | 'talk' | 'ask' | 'activity' | 'step' | 'file' | 'bundle' | 'claim' | 'label';
export interface Item {
  id: string; kind: ItemKind; x: number; y: number; width: number; height: number;
  // The work node, the file's path, the claim or the label it draws, and the line it is drawn in.
  ref: string; line: string;
  open?: boolean; depth?: number; column?: 'used' | 'work' | 'made' | 'said';
  // A file: the line that made it earlier, whether it was there before this line changed it, and
  // whether the notes name it though no recorded step of this line touched it.
  from?: string | null; existing?: boolean; unrecorded?: boolean; figure?: boolean;
  // A closed line of work drawn as its name and counts alone (see sizes.roomy).
  brief?: boolean;
  // A group of incoming files from a line or outgoing files from a step.
  // Output groups retain a header while expanded, with each file independently addressable.
  paths?: string[];
}
export interface Wire {
  id: string;
  from: string;
  to: string;
  kind: 'uses' | 'makes' | 'rests' | 'flow';
  basis: Basis;
  label: string;
  n: number;
  paths?: string[];
  flowKind?: FlowKind;
  conflicts?: number;
  handoffId?: string;
}
export interface Scene { items: Item[]; wires: Wire[]; width: number; height: number }

// When the Agent panel leaves too little space for a single open line,
// frame the work with its outputs if they fit. Keep the other columns
// reachable even if their first card is much farther down the map.
export function readingPositions(scene: Scene, width: number) {
  const positions = new Map<string, { k: number; x: number; y: number }>();
  const available = width - 32, minScale = 0.82;
  const lines = scene.items.filter(i => i.kind === 'frame' || i.kind === 'line');
  if (available <= 0 || scene.width * minScale <= available || lines.length !== 1 || lines[0].kind !== 'frame') return positions;
  const columns = new Map<Item['column'], { left: number; right: number; top: number }>();
  for (const i of scene.items) {
    if (!i.column || i.line !== lines[0].id) continue;
    const c = columns.get(i.column) ?? { left: i.x, right: i.x + i.width, top: i.y };
    c.left = Math.min(c.left, i.x);
    c.right = Math.max(c.right, i.x + i.width);
    c.top = Math.min(c.top, i.y);
    columns.set(i.column, c);
  }
  if (!columns.has('work')) return positions;
  for (const [column, name] of [['used', 'Inputs'], ['work', 'Work'], ['made', 'Outputs'], ['said', 'Conclusions']] as const) {
    const c = columns.get(column);
    if (!c) continue;
    let { left, right } = c;
    const beside = column === 'work' ? columns.get('made') ?? columns.get('used')
      : column === 'said' ? columns.get('made') : columns.get('work');
    if (beside && (Math.max(right, beside.right) - Math.min(left, beside.left)) * minScale <= available) {
      left = Math.min(left, beside.left); right = Math.max(right, beside.right);
    }
    const k = Math.min(1, Math.max(minScale, available / (right - left)));
    const y = column === 'work' ? 32 - lines[0].y * k : Math.min(32, 88 - c.top * k);
    positions.set(name, { k, x: width / 2 - (left + right) / 2 * k, y });
  }
  return positions;
}
export const sizes = {
  // Compact graph-native node card: tight content-hugging height with step sparkbar, clickable file chips,
  // coordination badges, optional compact figure, and clean footer actions.
  line: {
    width: 300, height: 86, stale: 22, said: 34, lead: 22, finding: 22,
    titleWrap: 18, metaWrap: 0, live: 22, talks: 0, talk: 0, figure: 96,
    files: 28, coord: 26, spark: 10,
  },
  quiet: { width: 268, height: 74 },
  // The protected resource is one look at the whole project. Up to this many lines of work, a
  // closed line carries its question and newest figure; past it, every closed line is its name
  // and counts, so that all of them still read at once. Each opens the same way.
  roomy: 8, brief: { width: 284, height: 88 },
  // Topological rank column gap (room for clickable labeled flow edges) and vertical sibling gap.
  wrap: 1760, between: { x: 164, y: 42 }, quietGap: { x: 20, y: 24 },
  // The room above the first row for a line that builds on one further along, drawn over those between.
  arc: 56,
  head: 58, pad: 20, label: 24, gap: 10, column: 92, indent: 16,
  work: 392, talk: 48, talkOpen: 36, ask: 82, askOpen: 56, activity: 44, narrated: 70, milestone: 80, workStack: 32, step: 28, stepGap: 2,
  file: { width: 220, height: 48, figure: 148 }, claim: { width: 312, finding: 94, choice: 76, open: 72, warnExtra: 22 },
  // This many files from one other line of work are drawn as one card.
  bundle: 2, outputBundle: 3,
};
export interface LayoutOptions {
  // Keep annotation space outside the recorded cards and their edge endpoints.
  annotated?: ReadonlySet<string>;
  // Whether a file draws its picture on its card.
  figure?: (path: string) => boolean;
  // Optional row wrap width override for disconnected fallback graphs.
  wrap?: number;
  // Whether to include quiet (no-file) lines on the canvas. Defaults to true.
  quiet?: boolean;
  // Unified smart folding/stretching mode: stretches turning points & hero outputs while stacking routine steps & secondary files.
  smartFold?: boolean;
  inquiry?: InquiryBinding | null;
  focusedId?: string | null;
}
const S = sizes;
export const noteSpace = 38;
const wireLabel = (link: Link) => {
  const shown = link.verbs.length > 1 && link.verbs.some(v => v.verb !== 'named')
    ? link.verbs.filter(v => v.verb !== 'named')
    : link.verbs;
  return shown.map(v => v.verb + (v.n > 1 ? ' ' + v.n + '×' : '')).join(' · ');
};

// Stack siblings from one recorded step or, for unattributed disk changes, one message. The relation stays
// on each wire. Sharing an extension or a timestamp alone never implies a writer.
export function outputGroups(layers: WorkLayers, line: string, paths: string[]) {
  const source = new Map<string, string | null>();
  const wanted = new Set(paths);
  for (const t of layers.touches) {
    if (!t.makes || !wanted.has(t.path)) continue;
    let parent = layers.nodes.get(t.work);
    if (parent?.level !== 'step' && !(parent?.level === 'ask' && t.verb === 'changed')) continue;
    while (parent?.parent && parent.level !== 'line') parent = layers.nodes.get(parent.parent);
    if (parent?.id !== line) continue;
    const prior = source.get(t.path);
    source.set(t.path, prior === undefined || prior === t.work ? t.work : null);
  }
  const groups = new Map<string, string[]>();
  for (const path of paths) {
    const work = source.get(path), dot = path.lastIndexOf('.'), slash = path.lastIndexOf('/');
    if (!work || dot <= slash + 1 || dot === path.length - 1) continue;
    const id = line + '|outputs|' + JSON.stringify([work, path.slice(0, slash + 1), path.slice(dot).toLowerCase()]);
    const batch = groups.get(id) ?? [];
    batch.push(path);
    groups.set(id, batch);
  }
  for (const [id, batch] of groups) if (batch.length < S.outputBundle) groups.delete(id);
  return groups;
}

interface Frame { items: Item[]; wires: Wire[]; width: number; height: number }
function lineFrame(layers: WorkLayers, line: WorkNode, open: ReadonlySet<string>, options: LayoutOptions): Frame {
  const files = lineFiles(layers, line.id), claims = layers.claims.filter(c => c.line === line.id);
  const smart = !!options.smartFold;
  const lineInquiry = options.inquiry?.byLine.get(line.id);
  const openQuestions = smart ? (lineInquiry?.openQuestions.slice(0, 2) ?? []) : [];
  const heroes = smart ? options.inquiry?.heroFilesByLine.get(line.id) : undefined;
  const focusedPath = options.focusedId?.startsWith(line.id + '|') ? options.focusedId.slice(line.id.length + 1) : null;
  const touched = new Set([...files.used, ...files.made].map(f => f.path));
  // Files the notes rest a statement on that no recorded step of this line touched.
  const unrecorded = [...new Set(claims.flatMap(c => c.paths))].filter(p => !touched.has(p));
  const items: Item[] = [], wires: Wire[] = [], top = S.head + S.label + (options.annotated?.has(line.id) ? noteSpace : 0);
  const hasWork = line.children.length > 0;
  const colGap = smart ? 76 : S.column;
  const workWidth = smart ? 356 : S.work;
  const claimWidth = smart ? 292 : S.claim.width;
  const usedX = S.pad, workX = usedX + (files.used.length ? S.file.width + colGap : 0), madeX = workX + (hasWork ? workWidth + colGap : 0);
  const hasMade = files.made.length + unrecorded.length > 0, saidX = hasMade ? madeX + S.file.width + colGap : madeX;
  const hasSaid = claims.length + openQuestions.length > 0;

  // The work column: each message, opened into its activities, each opened into its steps.
  let y = top;
  const workBundled = new Map<string, string>();
  const row = (node: WorkNode, kind: ItemKind, depth: number, height: number, isOpen: boolean, gap = S.gap) => {
    items.push({ id: node.id, kind, ref: node.id, line: line.id, x: workX + depth * S.indent, y, width: workWidth - depth * S.indent, height, depth, open: isOpen, column: 'work' });
    y += height + gap + (options.annotated?.has(node.id) ? noteSpace : 0);
  };
  const renderActivity = (activity: WorkNode, actDepth: number) => {
    const activityOpen = open.has(activity.id);
    const hasMilestone = smart && Boolean(options.inquiry?.byActivity.has(activity.id));
    const actHeight = hasMilestone ? S.milestone : activity.said ? S.narrated : S.activity;
    row(activity, 'activity', actDepth, actHeight, activityOpen);
    if (activityOpen) {
      y -= S.gap - S.stepGap;
      activity.children.forEach((id, i) => row(layers.nodes.get(id)!, 'step', actDepth + 1, S.step, false, i === activity.children.length - 1 ? S.gap : S.stepGap));
    }
  };
  const renderAsk = (ask: WorkNode, baseDepth: number) => {
    const askOpen = open.has(ask.id) && ask.children.length > 0;
    row(ask, 'ask', baseDepth, askOpen ? S.askOpen : S.ask, askOpen);
    if (!askOpen) return;
    if (!smart || ask.children.length < 3) {
      for (const activityId of ask.children) renderActivity(layers.nodes.get(activityId)!, baseDepth + 1);
      return;
    }
    const activities = ask.children.map(id => layers.nodes.get(id)!);
    const isImportant = (act: WorkNode) =>
      Boolean(options.inquiry?.byActivity.has(act.id))
      || act.failed > 0
      || Boolean(act.running)
      || open.has(act.id)
      || options.focusedId === act.id
      || act.children.includes(options.focusedId ?? '');
    const pinned = new Set(activities.filter(isImportant).map(a => a.id));
    // Ensure at least one core activity stays visible even before background synthesis finishes.
    if (pinned.size === 0) {
      const heroWriter = activities.find(act =>
        heroes && layers.touches.some(t => t.makes && heroes.has(t.path) && (t.work === act.id || act.children.includes(t.work))),
      ) ?? activities.reduce((best, cur) => (cur.steps > best.steps ? cur : best), activities[0]!);
      pinned.add(heroWriter.id);
    }
    let idx = 0;
    while (idx < activities.length) {
      const act = activities[idx]!;
      if (pinned.has(act.id)) {
        renderActivity(act, baseDepth + 1);
        idx++;
        continue;
      }
      const batch: WorkNode[] = [];
      while (idx < activities.length && !pinned.has(activities[idx]!.id)) {
        batch.push(activities[idx]!);
        idx++;
      }
      if (batch.length === 1 && pinned.size < 2) {
        renderActivity(batch[0]!, baseDepth + 1);
        continue;
      }
      const stackId = ask.id + '|workstack|' + batch[0]!.id;
      const stackOpen = open.has(stackId);
      const stackDepth = baseDepth + 1;
      items.push({
        id: stackId,
        kind: 'bundle',
        ref: stackId,
        line: line.id,
        x: workX + stackDepth * S.indent,
        y,
        width: workWidth - stackDepth * S.indent,
        height: S.workStack,
        depth: stackDepth,
        open: stackOpen,
        column: 'work',
        paths: batch.map(b => b.id),
      });
      y += S.workStack + S.gap;
      if (stackOpen) {
        for (const b of batch) renderActivity(b, stackDepth);
      } else {
        for (const b of batch) {
          workBundled.set(b.id, stackId);
          for (const stepId of b.children) workBundled.set(stepId, stackId);
        }
      }
    }
  };
  for (const childId of line.children) {
    const child = layers.nodes.get(childId)!;
    if (child.level === 'talk') {
      const talkOpen = open.has(child.id) && child.children.length > 0;
      row(child, 'talk', 0, talkOpen ? S.talkOpen : S.talk, talkOpen);
      if (talkOpen) {
        for (const askId of child.children) renderAsk(layers.nodes.get(askId)!, 1);
      }
      continue;
    }
    renderAsk(child, 0);
  }
  let bottom = Math.max(y - S.gap, top);
  const rowAt = new Map(items.map(i => [i.id, i.y + i.height / 2]));
  const resolveWorkId = (id: string) => workBundled.get(id) ?? id;

  // Files beside the rows that touched them, in the order of those rows.
  const own = links(layers, open, line.id), byPath = new Map<string, Link[]>();
  for (const link of own) byPath.set(link.path, [...(byPath.get(link.path) ?? []), link]);
  const middle = (path: string) => { const ys = (byPath.get(path) ?? []).map(l => rowAt.get(resolveWorkId(l.work))).filter((v): v is number => v !== undefined); return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : Infinity; };
  const stack = (list: Array<Omit<Item, 'x' | 'y' | 'width' | 'height'> & { at: number; height: number; width: number }>, x: number) => {
    let free = top;
    for (const { at, ...entry } of [...list].sort((a, b) => a.at - b.at)) {
      const yAt = Math.max(free, Number.isFinite(at) ? at - entry.height / 2 : free);
      items.push({ ...entry, x, y: yAt });
      free = yAt + entry.height + S.gap; bottom = Math.max(bottom, yAt + entry.height);
    }
  };
  const fileId = (path: string) => line.id + '|' + path;
  const fileEntry = (path: string, column: 'used' | 'made', extra: Partial<Item>) => {
    const canShowFig = smart && column === 'made' && heroes ? heroes.has(path) : true;
    const figure = canShowFig && !!options.figure?.(path);
    return { id: fileId(path), kind: 'file' as const, ref: path, line: line.id, column, figure, width: S.file.width, height: figure ? S.file.figure : S.file.height, at: middle(path), ...extra };
  };
  // What this line took from another line of work is one card per line when it took several
  // files: the other line is where they are told apart.
  const taken = new Map<string, string[]>(), bundled = new Map<string, string>();
  for (const f of files.used) if (f.from) taken.set(f.from, [...(taken.get(f.from) ?? []), f.path]);
  for (const [from, paths] of taken) if (paths.length >= S.bundle) for (const path of paths) bundled.set(path, line.id + '|from|' + from);
  const bundleAt = (paths: string[]) => { const ys = paths.map(middle).filter(Number.isFinite); return ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : Infinity; };

  let unbundledInputs = files.used.filter(f => !bundled.has(f.path));
  const smartInputHeaders: Array<{ id: string; kind: 'bundle'; ref: string; line: string; column: 'used'; paths: string[]; open: boolean; width: number; height: number; at: number }> = [];
  if (smart && unbundledInputs.length > 3) {
    const keepInputs = new Set(unbundledInputs.slice(0, 2).map(f => f.path));
    if (focusedPath) keepInputs.add(focusedPath);
    const restInputs = unbundledInputs.filter(f => !keepInputs.has(f.path));
    if (restInputs.length >= 2) {
      const id = line.id + '|smart|inputs';
      const paths = restInputs.map(f => f.path);
      const expanded = open.has(id);
      if (!expanded) for (const p of paths) bundled.set(p, id);
      smartInputHeaders.push({ id, kind: 'bundle', ref: id, line: line.id, column: 'used', paths, open: expanded, width: S.file.width, height: S.file.height, at: bundleAt(paths) });
      unbundledInputs = unbundledInputs.filter(f => keepInputs.has(f.path) || expanded);
    }
  }
  stack([
    ...unbundledInputs.map(f => fileEntry(f.path, 'used', { from: f.from })),
    ...smartInputHeaders,
    ...[...taken].filter(([, paths]) => paths.length >= S.bundle).map(([from, paths]) => ({ id: line.id + '|from|' + from, kind: 'bundle' as const, ref: from, line: line.id, column: 'used' as const, paths, width: S.file.width, height: S.file.height, at: bundleAt(paths) })),
  ], usedX);

  const groups = outputGroups(layers, line.id, files.made.map(f => f.path));
  // Smart role-based stacking for secondary outputs when a line produces > 3 files.
  if (smart && files.made.length > 3) {
    const alreadyGrouped = new Set([...groups.values()].flat());
    const secondary = files.made
      .map(f => f.path)
      .filter(p => !alreadyGrouped.has(p) && !(heroes?.has(p)) && p !== focusedPath);
    if (secondary.length >= 2) {
      const isTable = (p: string) => /\.(?:csv|tsv|parquet|xlsx?|rds)$/i.test(p);
      const tablePaths = secondary.filter(isTable);
      const otherPaths = secondary.filter(p => !isTable(p));
      if (tablePaths.length >= 2 && otherPaths.length >= 2) {
        groups.set(line.id + '|smart|tables', tablePaths);
        groups.set(line.id + '|smart|aux', otherPaths);
      } else {
        groups.set(line.id + '|smart|aux', secondary);
      }
    }
  }

  const grouped = new Set<string>();
  const headers = [...groups].map(([id, paths]) => {
    const at = bundleAt(paths), expanded = open.has(id);
    for (const path of paths) {
      if (!expanded) bundled.set(path, id);
      grouped.add(path);
    }
    return { id, kind: 'bundle' as const, ref: id, line: line.id, column: 'made' as const, paths, open: expanded, width: S.file.width, height: S.file.height, at };
  });
  // Keep figures, reports and other single outputs visible before stacks on the same row.
  const singles = files.made.filter(f => !grouped.has(f.path)).map(f => fileEntry(f.path, 'made', { from: f.from, existing: f.existing }));
  const byName = new Map(files.made.map(f => [f.path, f]));
  stack([...singles, ...headers.flatMap(header => [header, ...(!header.open ? [] : header.paths.map(path => {
    const f = byName.get(path)!;
    return { ...fileEntry(path, 'made', { from: f.from, existing: f.existing }), at: header.at };
  }))]), ...unrecorded.map(path => fileEntry(path, 'made', { unrecorded: true }))], madeX);
  const fileAt = new Map(items.flatMap(i => i.kind === 'file' ? [[i.ref, i.y + i.height / 2] as [string, number]] : (i.kind === 'bundle' && i.column !== 'work') ? i.paths!.map(p => [p, i.y + i.height / 2] as [string, number]) : []));
  stack([
    ...claims.map(claim => {
      const ys = claim.paths.map(p => fileAt.get(p)).filter((v): v is number => v !== undefined);
      const hasWarn = claim.ground !== 'made' || !!claim.trace?.files.some(f => f.later);
      const baseHeight = claim.kind === 'finding' ? S.claim.finding : S.claim.choice;
      return { id: claim.id, kind: 'claim' as const, ref: claim.id, line: line.id, column: 'said' as const, width: claimWidth, height: baseHeight + (hasWarn ? S.claim.warnExtra : 0), at: ys.length ? ys.reduce((a, b) => a + b, 0) / ys.length : Infinity };
    }),
    ...openQuestions.map(oq => {
      const ys = oq.files.map(p => fileAt.get(p)).filter((v): v is number => v !== undefined);
      return { id: line.id + '|open|' + oq.id, kind: 'claim' as const, ref: 'open:' + oq.id, line: line.id, column: 'said' as const, width: claimWidth, height: S.claim.open, at: ys.length ? Math.max(...ys) + 40 : Infinity };
    }),
  ], saidX);

  const made = new Set(files.made.map(f => f.path));
  const wire = (id: string, next: Wire) => { const known = wires.find(w => w.id === id); if (known) { known.n += next.n; if (!known.label.includes(next.label)) known.label += ' · ' + next.label; } else wires.push(next); };
  for (const link of own) {
    const workId = resolveWorkId(link.work);
    const file = bundled.get(link.path) ?? fileId(link.path), into = made.has(link.path) && link.makes;
    // A file the work made: the line goes from the work to it, whatever else the work did with it.
    const id = workId + '>' + file + (into ? ':out' : ':in');
    wire(id, { id, from: into ? workId : file, to: into ? file : workId, kind: into ? 'makes' : 'uses', basis: (link.verbs.find(v => into ? v.verb !== 'read' && v.verb !== 'ran' && v.verb !== 'named' : true) ?? link.verbs[0]!).basis, label: wireLabel(link), n: link.n });
  }
  for (const claim of claims) for (const path of claim.paths) { const file = bundled.get(path) ?? fileId(path); wire(file + '>' + claim.id, { id: file + '>' + claim.id, from: file, to: claim.id, kind: 'rests', basis: 'declared', label: 'cited in notes', n: 1 }); }
  for (const oq of openQuestions) for (const path of oq.files) {
    if (!touched.has(path) && !unrecorded.includes(path)) continue;
    const file = bundled.get(path) ?? fileId(path);
    const oqId = line.id + '|open|' + oq.id;
    wire(file + '>' + oqId, { id: file + '>' + oqId, from: file, to: oqId, kind: 'rests', basis: 'declared', label: 'open check', n: 1 });
  }

  const columns: Array<[string, number, boolean]> = [['Used', usedX, files.used.length > 0], ['Work', workX, hasWork], ['Made', madeX, hasMade], ['Concluded', saidX, hasSaid]];
  for (const [text, x, shown] of columns) if (shown) items.push({ id: line.id + '|label|' + text, kind: 'label', ref: text, line: line.id, x, y: top - S.label, width: 160, height: S.label });
  const right = hasSaid ? saidX + claimWidth : hasMade ? madeX + S.file.width : workX + (hasWork ? workWidth : S.file.width);
  return { items, wires, width: right + S.pad, height: bottom + S.pad };
}

function visualCharWidth(text: string): number {
  let total = 0;
  for (let i = 0; i < text.length; i++) total += text.charCodeAt(i) > 0x2e80 ? 1.85 : 1;
  return total;
}

function estimateLineCardSize(
  layers: WorkLayers,
  line: WorkNode,
  frame: Frame | undefined,
  brief: boolean,
  hasFigure: boolean,
  options: LayoutOptions,
): { width: number; height: number } {
  if (frame) return { width: frame.width, height: frame.height };
  if (line.quiet && !line.running) return { ...S.quiet };
  const claims = layers.claims.filter(c => c.line === line.id);
  const hasStale = claims.some(c => !!c.trace?.files.some(f => f.later));
  if (brief) {
    return {
      width: S.brief.width,
      height: S.brief.height + (hasStale ? S.line.stale : 0) + (line.running ? S.line.live : 0),
    };
  }
  const lineInquiry = options.smartFold ? options.inquiry?.byLine.get(line.id) : undefined;
  const lead = lineInquiry?.lead ?? null;
  const rawFinding = lineInquiry?.findings[0]?.title ?? claims.find(c => c.kind === 'finding')?.text ?? '';
  const hasLeadFinding = Boolean(rawFinding && rawFinding !== lead?.title);
  const hasSaid = !lead && !hasFigure && Boolean(line.said && line.said !== line.title && !line.title.startsWith(line.said.slice(0, 24)));
  const wrapsTitle = visualCharWidth(line.title) > 28;
  const files = lineFiles(layers, line.id);
  const hasFiles = files.made.length > 0 || files.used.length > 0;
  const coord = lineCoordination(layers, line.id);
  const explore = lineExploration(layers, line.id);
  const hasCoordOrExplore = coord.conflicts > 0 || coord.blockedHandoffs > 0 || coord.takeovers > 0
    || explore.scratchPaths.length > 0 || (explore.failedSteps > 0 && explore.runSteps >= 2);
  let height = S.line.height;
  if (wrapsTitle) height += S.line.titleWrap;
  if (lead) height += S.line.lead;
  if (hasLeadFinding) height += S.line.finding;
  if (hasSaid) height += S.line.said;
  if (line.steps > 0) height += S.line.spark;
  if (hasFiles) height += S.line.files;
  if (hasCoordOrExplore) height += S.line.coord;
  if (line.running) height += S.line.live;
  if (hasFigure) height += S.line.figure;
  if (hasStale) height += S.line.stale;
  return { width: S.line.width, height };
}

function layoutDagPositions(
  main: WorkNode[],
  mainFlows: Array<{ from: string; to: string }>,
  sizeOf: (line: WorkNode) => { width: number; height: number },
): Map<string, { x: number; y: number }> {
  const parents = new Map<string, string[]>(main.map(l => [l.id, []]));
  const children = new Map<string, string[]>(main.map(l => [l.id, []]));
  for (const f of mainFlows) {
    parents.get(f.to)!.push(f.from);
    children.get(f.from)!.push(f.to);
  }
  const rank = new Map<string, number>();
  const visiting = new Set<string>();
  const depthOf = (id: string): number => {
    if (rank.has(id)) return rank.get(id)!;
    if (visiting.has(id)) return 0;
    visiting.add(id);
    const ps = parents.get(id) ?? [];
    const r = ps.length ? Math.max(...ps.map(p => depthOf(p) + 1)) : 0;
    visiting.delete(id);
    rank.set(id, r);
    return r;
  };
  for (const l of main) depthOf(l.id);

  const maxRank = Math.max(0, ...rank.values());
  const cols: WorkNode[][] = Array.from({ length: maxRank + 1 }, () => []);
  for (const l of main) cols[rank.get(l.id) ?? 0]!.push(l);
  const connected = (id: string) => (parents.get(id)?.length ?? 0) + (children.get(id)?.length ?? 0) > 0;
  for (const col of cols) {
    col.sort((a, b) => Number(connected(b.id)) - Number(connected(a.id)) || a.start - b.start);
  }

  const pos = new Map<string, { x: number; y: number }>();
  const centerY = new Map<string, number>();
  let x = 0;
  for (let r = 0; r < cols.length; r++) {
    const col = cols[r]!;
    if (!col.length) continue;
    const colWidth = Math.max(...col.map(l => sizeOf(l).width));
    const entries = col.map((line, idx) => {
      const ps = (parents.get(line.id) ?? []).map(p => centerY.get(p)).filter((v): v is number => v !== undefined);
      const box = sizeOf(line);
      const ideal = ps.length ? ps.reduce((a, b) => a + b, 0) / ps.length - box.height / 2 : -1;
      return { line, box, ideal, idx };
    });
    if (r > 0) entries.sort((a, b) => (a.ideal < 0 ? 1e9 : a.ideal) - (b.ideal < 0 ? 1e9 : b.ideal) || a.idx - b.idx);
    let freeY = 0;
    for (const e of entries) {
      const yAt = Math.max(freeY, e.ideal >= 0 ? Math.round(e.ideal) : freeY);
      pos.set(e.line.id, { x, y: yAt });
      centerY.set(e.line.id, yAt + e.box.height / 2);
      freeY = yAt + e.box.height + S.between.y;
    }
    x += colWidth + S.between.x;
  }
  return pos;
}

// Deterministic final collision-resolution pass guaranteeing that every pair of top-level
// line/frame items sharing horizontal span satisfies b.top >= a.y + a.height + minGap.
function resolveTopLevelCollisions(
  items: Item[],
  targetIds: ReadonlySet<string>,
  annotated: ReadonlySet<string> | undefined,
  minGap: number,
): { width: number; bottom: number } {
  const subset = items.filter(i => (i.kind === 'line' || i.kind === 'frame') && targetIds.has(i.id));
  if (!subset.length) return { width: 0, bottom: 0 };
  const childrenByFrame = new Map<string, Item[]>();
  for (const item of items) {
    if (item.id === item.line || !targetIds.has(item.line)) continue;
    const list = childrenByFrame.get(item.line) ?? [];
    list.push(item);
    childrenByFrame.set(item.line, list);
  }
  const topOf = (item: Item) => (item.kind === 'line' && annotated?.has(item.id) ? item.y - noteSpace : item.y);
  const ordered = [...subset];
  for (let pass = 0; pass <= ordered.length; pass++) {
    ordered.sort((a, b) => topOf(a) - topOf(b) || a.x - b.x || a.id.localeCompare(b.id));
    let moved = false;
    for (let i = 0; i < ordered.length; i++) {
      const b = ordered[i]!;
      let requiredTop = topOf(b);
      for (let j = 0; j < i; j++) {
        const a = ordered[j]!;
        if (a.x >= b.x + b.width || b.x >= a.x + a.width) continue;
        requiredTop = Math.max(requiredTop, a.y + a.height + minGap);
      }
      const dy = requiredTop - topOf(b);
      if (dy > 0) {
        b.y += dy;
        if (b.kind === 'frame') {
          for (const child of childrenByFrame.get(b.id) ?? []) child.y += dy;
        }
        moved = true;
      }
    }
    if (!moved) break;
  }
  let width = 0, bottom = 0;
  for (const item of subset) {
    width = Math.max(width, item.x + item.width);
    bottom = Math.max(bottom, item.y + item.height);
  }
  return { width, bottom };
}

export function layoutLayers(layers: WorkLayers, open: ReadonlySet<string>, options: LayoutOptions = {}): Scene {
  const root = layers.nodes.get(layers.root)!, all = root.children.map(id => layers.nodes.get(id)!);
  // Read-only is a property of the record, not a reason to hide work in progress.
  const main = all.filter(l => !l.quiet || l.running);
  const quiet = options.quiet === false && main.length ? [] : all.filter(l => l.quiet && !l.running);
  const frames = new Map<string, Frame>();
  for (const line of all) if (open.has(line.id)) frames.set(line.id, lineFrame(layers, line, open, options));
  // A closed line shows the newest figure it made.
  const figureOf = (line: WorkNode) => lineFiles(layers, line.id).made.map(f => f.path).reverse().find(p => options.figure?.(p)) ?? null;
  const brief = main.length > S.roomy;
  const wrapWidth = options.wrap ?? S.wrap;
  const cardSize = (line: WorkNode) => estimateLineCardSize(layers, line, frames.get(line.id), brief, !!figureOf(line), options);
  const items: Item[] = [], wires: Wire[] = [];
  const size = (line: WorkNode) => {
    const box = cardSize(line);
    return !frames.has(line.id) && options.annotated?.has(line.id) ? { ...box, height: box.height + noteSpace } : box;
  };
  const place = (line: WorkNode, x: number, y: number) => {
    const frame = frames.get(line.id), box = cardSize(line);
    // A closed line can grow with wrapped text. Its annotation sits above it.
    if (!frame && options.annotated?.has(line.id)) y += noteSpace;
    items.push({ id: line.id, kind: frame ? 'frame' : 'line', ref: line.id, line: line.id, x, y, ...box, open: !!frame, figure: !frame && !brief && !!figureOf(line), brief: !frame && brief && !line.quiet });
    if (frame) { for (const item of frame.items) items.push({ ...item, x: item.x + x, y: item.y + y }); wires.push(...frame.wires); }
  };
  const row = (list: WorkNode[], top: number, gap: number, between: number) => {
    let x = 0, y = top, tall = 0;
    for (const line of list) {
      const box = size(line);
      if (x > 0 && x + box.width > wrapWidth) { x = 0; y += tall + between; tall = 0; }
      place(line, x, y);
      x += box.width + gap; tall = Math.max(tall, box.height);
    }
  };

  const mainIds = new Set(main.map(l => l.id));
  const mainFlows = flows(layers).filter(f => mainIds.has(f.from) && mainIds.has(f.to) && f.from !== f.to);

  if (mainFlows.length > 0 && main.length > 1) {
    const pos = layoutDagPositions(main, mainFlows, size);
    // Emit in original `main` order so callers and tests observe stable node ordering.
    for (const line of main) {
      const p = pos.get(line.id) ?? { x: 0, y: 0 };
      place(line, p.x, p.y);
    }
  } else {
    row(main, 0, S.between.x, S.between.y);
  }
  const work = resolveTopLevelCollisions(items, mainIds, options.annotated, S.between.y);

  for (const flow of mainFlows) {
    const label = flow.kind === 'takeover'
      ? 'Takeover'
      : flow.kind === 'conflict'
        ? `${flow.conflicts ?? 1} ${(flow.conflicts ?? 1) === 1 ? 'conflict' : 'conflicts'}`
        : flow.kind === 'cowrite'
          ? (flow.paths.length === 1 ? 'co-wrote 1 file' : 'co-wrote ' + flow.paths.length + ' files')
          : (flow.paths.length === 1 ? 'builds on 1 file' : 'builds on ' + flow.paths.length + ' files');
    wires.push({
      id: flow.from + '>' + flow.to,
      from: flow.from,
      to: flow.to,
      kind: 'flow',
      basis: 'reported',
      label,
      n: Math.max(1, flow.paths.length),
      paths: flow.paths,
      ...(flow.kind ? { flowKind: flow.kind } : {}),
      ...(flow.conflicts ? { conflicts: flow.conflicts } : {}),
      ...(flow.handoffId ? { handoffId: flow.handoffId } : {}),
    });
  }
  // A line that builds on one further along its row is drawn over the lines between; leave top room for that arc.
  const cards = items.filter(i => i.kind === 'line' || i.kind === 'frame'), card = (id: string) => cards.find(i => i.id === id);
  const over = wires.some(w => {
    const a = w.kind === 'flow' ? card(w.from) : undefined, b = a && card(w.to);
    return !!a && !!b && Math.min(a.y, b.y) < S.arc && cards.some(i => i !== a && i !== b && i.x > Math.min(a.x, b.x) && i.x < Math.max(a.x, b.x) && i.y < Math.max(a.y + a.height, b.y + b.height) && i.y + i.height > Math.min(a.y, b.y));
  });
  if (over) { for (const item of items) item.y += S.arc; work.bottom += S.arc; }
  let width = work.width, height = work.bottom;
  if (quiet.length) {
    // Conversations that changed no project file stand below the work, each still opening the same way.
    const top = height + (main.length ? 48 : 0);
    const typed = quiet.every(l => l.terminal), noneTyped = quiet.every(l => !l.terminal);
    const commands = quiet.some(l => l.conversations?.some(id => id.startsWith('console:'))) ? 'Commands' : 'Typed in a terminal';
    items.push({ id: 'label|quiet', kind: 'label', ref: (typed ? commands : noneTyped ? 'Asked' : 'Asked or typed') + (main.length ? ' without changing a file' : ''), line: '', x: 0, y: top, width: 320, height: S.label });
    row(quiet, top + S.label + 6, S.quietGap.x, S.quietGap.y);
    const quietIds = new Set(quiet.map(l => l.id));
    const asked = resolveTopLevelCollisions(items, quietIds, options.annotated, S.quietGap.y);
    width = Math.max(width, asked.width); height = Math.max(height, asked.bottom);
  }
  return { items, wires, width, height };
}
