import type { Activity, ActivityOutcome, ConversationStep } from './conversation-presentation.js';
import { askedAbout, plainAsk } from './asking.js';
import { GraphAnalysis, projectPath, type Basis, type FileKind, type GraphFile, type GraphNode, type GraphTurn, type PathScope, type ScriptAstSummary, type WorkGraph } from './work-graph.js';
import type {
  CheckedAssertionRef,
  CheckedTargetRef,
  ChoiceAlternative,
  ChoiceLifecycleStatus,
  ClaimChoiceStatus,
  ClaimSelector,
  SessionMeaning,
  Statement,
  TextQuoteSelector,
  Trace,
} from './notes-meaning.js';
import { computeClaimId } from './graph/hash.js';
import type { CoordinationEvent } from './graph/coordination-store.js';

export type {
  CheckedAssertionRef,
  CheckedTargetRef,
  ChoiceAlternative,
  ChoiceLifecycleStatus,
  ClaimChoiceStatus,
  ClaimSelector,
  TextQuoteSelector,
};
import { projectNotesPath } from './project-notes.js';
import {
  buildConversationFootprints,
  clusterLooseConversations,
  disambiguateConcurrentTouches,
  matchConversationToSection,
  type TurnWindow,
} from './graph/clustering.js';

// The work in a project as one graph read at several levels. The lowest level is the record
// itself: every step an Agent took, as it was kept. Each level above stands for the nodes below
// it and can list them: an activity is a run of steps on one thing (looking around, a script
// written and run until it worked, the notes), an ask is one message and its answer, a line of
// work is the asks on one question, and the workspace is its lines of work. Nothing above a step
// is drawn that the steps under it do not carry: a link between two upper nodes is the links of
// their steps, counted, each with the basis the record gave it.
//
// What the notes say (findings, choices) is not a second graph. A statement names files; steps
// made those files; so a statement is tied to the steps that made what it rests on, and to the
// step that wrote it. A statement that names no file, or a file no recorded step made, says so.

export type Level = 'workspace' | 'line' | 'talk' | 'ask' | 'activity' | 'step';
export type ActivityKind = 'look' | 'cells' | 'build' | 'notes' | 'answer';
export type Verb = 'read' | 'edited' | 'wrote' | 'ran' | 'named' | 'changed' | 'concurrent_changed' | 'removed' | 'reported';

export interface WorkNode {
  id: string; level: Level; parent: string | null; children: string[];
  title: string;
  // Words the record has for it: the question a line asks, the Agent's sentence before an
  // activity, a command's stated purpose.
  said?: string;
  start: number; end: number; running: boolean;
  // The recorded steps it stands for, and how many of them were refused, failed or have no known outcome.
  steps: number; failed: number;
  // A line of work: its section of the notes when it has one, its conversations, and whether it
  // changed any project file or says anything.
  section?: SessionMeaning; conversations?: string[]; agents?: string[]; quiet?: boolean;
  // Work recorded from the person's own Notebook, rather than an Agent conversation.
  person?: boolean;
  // An ask that is commands typed in a terminal, not a message; a line of only such asks.
  terminal?: boolean;
  // Spawned subagent talk/ask kept collapsed inside its parent line for drill-down and provenance.
  subagent?: boolean;
  parentConversationId?: string;
  agentRole?: string;
  // An ask: the message as the Graph names it (conversation/message), and its answer.
  turn?: string; conversationId?: string; agent?: string; state?: string; text?: string; answer?: string;
  // An activity.
  kind?: ActivityKind; edits?: number; runs?: number; cells?: number; rounds?: number;
  // A step: its place in the record and the record itself.
  key?: string; action?: string; outcome?: ActivityOutcome | 'said' | 'error'; record?: ConversationStep; activity?: Activity;
  // The behaviour graph's node for a command, with its output.
  run?: GraphNode;
}
// One recorded relation between a step and a file. `work` is a step, or an ask when the record
// ties the file to the message but to no step of it (a change seen on disk while no command ran).
export interface Touch {
  work: string;
  path: string;
  verb: Verb;
  basis: Basis;
  at: number;
  makes: boolean;
  source?: 'kernel-runtime' | 'kernel-static' | 'script-ast';
}
export interface Artifact { path: string; title: string; category: FileKind; exists: boolean; nodes: GraphNode[] }
// Where a statement stands on the record: a recorded step made a file it names, it names files
// but none a recorded step made, or it names none.
export type Ground = 'made' | 'named' | 'none';
export interface ChoiceAlternativeRef {
  text: string;
  source: string;
  links: string[];
  citedPaths: string[];
}
export interface Claim {
  consistency?: import('./graph/finding-check.js').FindingCheck;
  id: string;
  line: string;
  kind: 'finding' | 'choice';
  text: string;
  statement: Statement;
  trace?: Trace;
  /** Backward-compatible cited paths of this claim (never includes section Files or Choice alternatives). */
  paths: string[];
  /** Enclosing section Data & method / Files background paths (work-line clustering only). */
  sectionContextPaths?: string[];
  /** Files explicitly cited inline in this claim's own text (drives version binding and stale). */
  citedPaths?: string[];
  /** Structured resources, row keys, and fields targeted by `[check ...]` assertions. */
  checkedTargets?: CheckedTargetRef[];
  /** Cross-process serializable claim selector & identity ambiguity state. */
  selector?: ClaimSelector;
  ambiguous?: boolean;
  /** Independent per-option links for Choice claims (zero cross-leakage). */
  alternatives?: ChoiceAlternativeRef[];
  /** Choice lifecycle & downstream supersession propagation state. */
  choiceStatus?: ClaimChoiceStatus;
  choiceSlot?: string;
  supersedes?: string[];
  supersededBy?: string;
  supersededChoiceId?: string;
  supersededByChoiceId?: string;
  written: string | null;
  ground: Ground;
  quote?: TextQuoteSelector;
  substantiveAt?: number;
}
export interface WorkLayers { root: string; nodes: Map<string, WorkNode>; touches: Touch[]; artifacts: Map<string, Artifact>; claims: Claim[];
  // What a message's record says happened to a file on disk while it ran, by ask and path.
  changes: Map<string, 'added' | 'modified' | 'removed'>;
  coordinationEvents?: CoordinationEvent[] }
export interface LayersInput {
  turns: GraphTurn[];
  analysis?: GraphAnalysis;
  // The behaviour graph of the same turns (work-graph.ts), folded or not.
  graph: WorkGraph; project: PathScope;
  projectId?: string;
  notesRevision?: string;
  meanings?: SessionMeaning[]; traces?: Map<Statement, Trace>;
  claimIds?: ReadonlyMap<Statement, string>;
  selectors?: ReadonlyMap<Statement, ClaimSelector>;
  scriptAst?: ReadonlyMap<string, ScriptAstSummary>;
  projectFiles?: readonly GraphFile[];
  coordinationEvents?: readonly CoordinationEvent[];
  now: number;
}

const time = (iso?: string | null) => { const value = iso ? Date.parse(iso) : NaN; return Number.isFinite(value) ? value : null; };
const firstLine = (text: string, max = 160) => { const line = text.trim().split('\n').find(l => l.trim())?.trim() ?? ''; return line.length > max ? line.slice(0, max - 1).trimEnd() + '…' : line; };
const sentence = (text: string, max = 150) => {
  const line = text.replace(/\s+/g, ' ').trim(), first = /^(.+?[.!?。！？])(\s|$)/.exec(line)?.[1] ?? line, clean = first.replace(/[:：]$/, '');
  return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
};
const names = (paths: string[]) => { const shown = [...new Set(paths.map(p => p.split('/').at(-1)!))]; return shown.length > 2 ? shown.slice(0, 2).join(', ') + ' and ' + (shown.length - 2) + ' more' : shown.join(' and '); };
const times = (n: number) => n === 1 ? 'once' : n === 2 ? 'twice' : n + ' times';
const makes = (verb: Verb) => verb !== 'read' && verb !== 'ran' && verb !== 'named';
export const isNotes = (path: string) => path === projectNotesPath;

// How many steps of looking around, with no words from the Agent, stand as an activity of their
// own between two pieces of work; after the Agent's words, the steps before them need fewer.
export const gapLimits = { own: 6, afterWords: 4 };
type Mode = 'notes' | 'build' | 'cells' | null;
interface Raw { id: string; key: string; at: number; from: number; tool: boolean; text?: string; error?: boolean; activity?: Activity; step: ConversationStep; path: string | null; mode: Mode; edit: boolean; script: string | null }

// A message's steps as the activities a person would tell it in. A step that edits the notes,
// edits another project file, runs a script or runs a cell says what is being worked on; the
// steps around it (reading, searching, a command that touches nothing) belong to that work.
// Looking before something new begins is part of it; looking after a run is still that run's.
// One or two steps of something else between two stretches on the same thing do not split it:
// a note written between two edits of a script is part of working on the script.
function activities(raws: Raw[]): Array<{ kind: ActivityKind; steps: Raw[] }> {
  const lastTool = raws.reduce((last, r, i) => r.tool ? i : last, -1);
  const body = raws.slice(0, lastTool + 1), tail = raws.slice(lastTool + 1);
  let strong = body.map((r, i) => ({ r, i })).filter(x => x.r.mode);
  // A lone cell between other work is a look at something, not a stretch of exploring.
  if (new Set(strong.map(x => x.r.mode)).size > 1) {
    const lone = strong.filter((x, n) => x.r.mode === 'cells' && strong[n - 1]?.r.mode !== 'cells' && strong[n + 1]?.r.mode !== 'cells');
    for (const x of lone) x.r.mode = null;
    strong = strong.filter(x => x.r.mode);
  }
  interface Seg { mode: Exclude<Mode, null>; first: number; last: number; n: number; files: Set<string>; ran: boolean }
  const segs: Seg[] = [];
  for (const { r, i } of strong) {
    const cur = segs.at(-1);
    // A script is one piece of work from its first edit through its runs and fixes; editing a
    // different file after a run begins the next piece.
    const joins = cur && cur.mode === r.mode && (r.mode !== 'build' || !r.edit || cur.files.has(r.path!) || !cur.ran);
    const seg = joins ? cur : { mode: r.mode!, first: i, last: i, n: 0, files: new Set<string>(), ran: false };
    if (!joins) segs.push(seg);
    seg.last = i; seg.n++;
    if (r.mode === 'build') { if (r.edit) seg.files.add(r.path!); else { seg.ran = true; if (r.script) seg.files.add(r.script); } }
  }
  for (let merged = true; merged;) {
    merged = false;
    // The shortest interruption first: a note between two edits of a script, before the edits
    // between two stretches of notes.
    const between = segs.map((b, k) => ({ b, k })).filter(({ b, k }) => {
      const a = segs[k - 1], c = segs[k + 1];
      return a && c && b.n <= 2 && a.mode === c.mode && (a.mode !== 'build' || [...c.files].some(f => a.files.has(f)));
    }).sort((x, y) => x.b.n - y.b.n || x.k - y.k)[0];
    if (!between) break;
    const a = segs[between.k - 1]!, c = segs[between.k + 1]!;
    a.last = c.last; a.n += between.b.n + c.n; a.ran ||= c.ran; for (const f of c.files) a.files.add(f);
    segs.splice(between.k, 2); merged = true;
  }
  const out: Array<{ kind: ActivityKind; steps: Raw[] }> = [];
  if (!segs.length) { if (body.length) out.push({ kind: 'look', steps: body }); }
  else {
    // The steps between two pieces of work. When the Agent says something there, its words open
    // what comes next and the steps before them close what came before. Without words, a short
    // look belongs to what follows, except before the notes, where it is still looking at what
    // was just made. A long look is an activity of its own.
    let held: Raw[] = [];
    const look = (steps: Raw[]) => { if (steps.length) out.push({ kind: 'look', steps }); };
    segs.forEach((seg, k) => {
      const gap = body.slice(k ? segs[k - 1]!.last + 1 : 0, seg.first), said = gap.findIndex(r => !r.tool && !r.error && r.text?.trim());
      const before = said >= 0 ? gap.slice(0, said) : seg.mode === 'notes' ? gap : gap.length >= gapLimits.own ? gap : [];
      const lead = gap.slice(before.length), last = out.at(-1);
      if (!k) look(before);
      else if (before.length >= (said >= 0 ? gapLimits.afterWords : gapLimits.own) && (said >= 0 || seg.mode !== 'notes')) look(before);
      else if (last) last.steps.push(...before);
      held = [...lead, ...body.slice(seg.first, seg.last + 1)];
      out.push({ kind: seg.mode, steps: held });
    });
    held.push(...body.slice(segs.at(-1)!.last + 1));
  }
  if (tail.some(r => r.text?.trim())) out.push({ kind: 'answer', steps: tail });
  else if (tail.length && out.length) out.at(-1)!.steps.push(...tail);
  else if (tail.length) out.push({ kind: 'look', steps: tail });
  return out;
}

function activityTitle(kind: ActivityKind, steps: Raw[], first: boolean) {
  const edited = steps.filter(s => s.mode === 'build' && s.edit), runs = steps.filter(s => s.mode === 'build' && !s.edit), cells = steps.filter(s => s.step.operation === 'kernel.run').length;
  if (kind === 'answer') return 'Answered';
  if (kind === 'notes') return first ? 'Began the project notes' : 'Updated the project notes';
  if (kind === 'cells') return cells === 1 ? 'Ran a cell in the live session' : 'Ran ' + cells + ' cells in the live session';
  if (kind === 'build') {
    const wrote = edited.some(s => s.activity?.action === 'write') ? 'Wrote ' : 'Edited ';
    if (!edited.length) return 'Ran ' + names(runs.flatMap(s => s.script ? [s.script] : [])) + (runs.length > 1 ? ' ' + times(runs.length) : '');
    return wrote + names(edited.map(s => s.path!)) + (runs.length ? ' and ran it ' + times(runs.length) : '');
  }
  const read = steps.filter(s => s.activity?.action === 'read' && s.path).map(s => s.path!), commands = steps.filter(s => s.activity?.action === 'execute' && s.activity.outcome !== 'rejected').length;
  // Looking things up through Rho: its operations, a live session's cells and values.
  const lookups = steps.filter(s => s.activity?.action === 'project').length;
  const more = [commands ? commands + (commands === 1 ? ' command' : ' commands') : '', lookups ? lookups + (lookups === 1 ? ' lookup in Rho' : ' lookups in Rho') : ''].filter(Boolean).join(' and ');
  if (read.length) return 'Read ' + names(read) + (more ? ', with ' + more : '');
  if (more) return 'Looked around with ' + more;
  return steps.some(s => s.tool) ? 'Looked at the project' : 'Said something';
}

const people = (all: string[]) => all.length > 1 ? all.slice(0, -1).join(', ') + ' and ' + all.at(-1) : all[0] ?? 'someone';

export function buildWorkLayers(input: LayersInput, coordinationEvents?: readonly CoordinationEvent[]): WorkLayers {
  const { graph, project } = input, meanings = input.meanings ?? [], traces = input.traces ?? new Map<Statement, Trace>();
  const nodes = new Map<string, WorkNode>(), touches: Touch[] = [], artifacts = new Map<string, Artifact>();
  const root: WorkNode = { id: 'w', level: 'workspace', parent: null, children: [], title: 'Workspace', start: Infinity, end: 0, running: false, steps: 0, failed: 0 };
  nodes.set(root.id, root);
  const stepId = (turn: string, key: string) => 's:' + turn + ':' + key, askId = (turn: string) => 'a:' + turn;

  // The files of the behaviour graph, and each recorded relation between a step and a file.
  const byId = new Map(graph.nodes.map(n => [n.id, n]));
  const runs = new Map<string, GraphNode>(), runStep = new Map<string, string>();
  for (const node of graph.nodes) if (node.kind === 'run') for (const run of node.commands ?? [node]) {
    const event = run.events[0];
    if (!event) continue;
    runs.set(stepId(event.turn, event.key), run); runStep.set(run.id, stepId(event.turn, event.key));
    if (node.commands) runStep.set(node.id, runStep.get(node.id) ?? stepId(event.turn, event.key));
  }
  for (const node of graph.nodes) {
    if (node.kind !== 'file' || !node.path) continue;
    const known = artifacts.get(node.path);
    if (known) { known.nodes.push(node); known.exists ||= !!node.exists; }
    else artifacts.set(node.path, { path: node.path, title: node.title, category: node.category ?? null, exists: !!node.exists, nodes: [node] });
    for (const e of node.events) if (e.action === 'read' || e.action === 'edit' || e.action === 'write')
      touches.push({ work: stepId(e.turn, e.key), path: node.path, verb: e.action === 'read' ? 'read' : e.action === 'edit' ? 'edited' : 'wrote', basis: 'reported', at: e.at, makes: e.action !== 'read' });
  }
  for (const e of graph.edges) {
    const from = byId.get(e.from), to = byId.get(e.to);
    if (!from || !to) continue;
    const src = e.source ? { source: e.source } : {};
    if (from.kind === 'run' && to.kind === 'file' && to.path && e.label === 'changed while it ran' && runStep.has(from.id)) touches.push({ work: runStep.get(from.id)!, path: to.path, verb: e.source === 'kernel-runtime' ? 'wrote' : 'changed', basis: e.basis, at: e.at, makes: true, ...src });
    else if (from.kind === 'file' && to.kind === 'run' && from.path && (e.label === 'runs' || e.label === 'named' || e.label === 'read') && runStep.has(to.id)) touches.push({ work: runStep.get(to.id)!, path: from.path, verb: e.label === 'runs' ? 'ran' : e.label === 'read' ? 'read' : 'named', basis: e.basis, at: e.at, makes: false, ...src });
    else if (from.kind === 'question' && to.kind === 'file' && to.path && (e.label === 'changed meanwhile' || e.label === 'removed meanwhile' || e.label === 'reported result' || (e.label === 'wrote' && (e.source === 'kernel-runtime' || e.source === 'kernel-static'))))
      touches.push({ work: askId(e.turn), path: to.path, verb: e.label === 'changed meanwhile' ? 'changed' : e.label === 'removed meanwhile' ? 'removed' : e.label === 'wrote' ? 'wrote' : 'reported', basis: e.basis, at: e.at, makes: true, ...src });
    else if (from.kind === 'file' && to.kind === 'question' && from.path && e.label === 'read' && (e.source === 'kernel-runtime' || e.source === 'kernel-static'))
      touches.push({ work: askId(e.turn), path: from.path, verb: e.basis === 'observed' ? 'read' : 'named', basis: e.basis, at: e.at, makes: false, ...src });
  }
  for (const a of artifacts.values()) a.nodes.sort((x, y) => (x.capturedAt ?? x.at) - (y.capturedAt ?? y.at));
  touches.sort((a, b) => a.at - b.at);
  const ranBy = new Map<string, string>();
  for (const t of touches) if (t.verb === 'ran') ranBy.set(t.work, t.path);

  // Each message: its steps, in the order and with the keys the behaviour graph gave them, then its activities.
  const ordered = [...input.turns].sort((a, b) => (time(a.turn.sentAt) ?? 0) - (time(b.turn.sentAt) ?? 0));
  const asks: WorkNode[] = [], toolStep = new Map<string, string>(), notesSteps = new Map<string, Array<{ id: string; at: number }>>();
  // The conversations that have written in the notes, and what each message's record says happened to a file on disk.
  const begun = new Set<string>(), changes = new Map<string, 'added' | 'modified' | 'removed'>();
  const analysis = input.analysis ?? new GraphAnalysis();
  for (const record of ordered) {
    const { conversationId, conversationTitle, agent, turn: message, terminal, person, subagent, parentConversationId, agentRole } = record;
    const turn = conversationId + '/' + message.id, question = byId.get('q:' + turn);
    const sent = time(message.sentAt) ?? input.now, start = time(message.startedAt) ?? sent, running = message.state === 'running';
    const end = time(message.endedAt) ?? (running ? input.now : start);
    const ask: WorkNode = { id: askId(turn), level: 'ask', parent: null, children: [], title: firstLine(plainAsk(askedAbout(message.text).question)) || 'A message', said: firstLine(plainAsk(conversationTitle)) || conversationTitle,
      start: sent, end: Math.max(end, sent), running, steps: 0, failed: 0, turn, conversationId, agent, state: message.state, text: message.text, ...(question?.answer ? { answer: question.answer } : {}), ...(terminal ? { terminal: true } : {}), ...(person ? { person: true } : {}), ...(subagent ? { subagent: true } : {}), ...(parentConversationId ? { parentConversationId } : {}), ...(agentRole ? { agentRole } : {}) };
    nodes.set(ask.id, ask); asks.push(ask);
    for (const file of message.files?.changed ?? []) changes.set(ask.id + '\n' + file.path, file.change);
    const raws: Raw[] = [];
    for (const block of analysis.blocks(record, project.root)) {
      if (block.kind !== 'activity') { raws.push({ id: stepId(turn, block.key), key: block.key, at: time(block.step.at) ?? start, from: time(block.step.at) ?? start, tool: false, text: block.step.text ?? '', error: block.kind === 'error', step: block.step, path: null, mode: null, edit: false, script: null }); continue; }
      for (const activity of block.activities) {
        const id = stepId(turn, activity.key), step = activity.step, at = time(step.at) ?? start;
        const onFile = activity.action === 'read' || activity.action === 'edit' || activity.action === 'write' || activity.action === 'delete' || activity.action === 'move';
        const path = onFile ? projectPath(activity.location ?? step.detail ?? '', project) : null;
        const changes = onFile && activity.action !== 'read' && !!path, script = ranBy.get(id) ?? null, refused = activity.outcome === 'rejected';
        const mode: Mode = refused ? null : changes ? (isNotes(path!) ? 'notes' : 'build') : step.operation === 'kernel.run' ? 'cells' : script ? 'build' : null;
        raws.push({ id, key: activity.key, at, from: time(step.startedAt) ?? at, tool: true, activity, step, path, mode, edit: changes, script });
        if (step.id) toolStep.set(turn + '\n' + step.id, id);
        if (mode === 'notes') notesSteps.set(turn, [...(notesSteps.get(turn) ?? []), { id, at }]);
      }
    }
    // A spoken update between actions is a real boundary even when the same
    // script keeps running. Keep every step and its key; no inferred intention.
    const sections: Raw[][] = [];
    for (const step of raws) {
      if (!sections.length || (!step.tool && !step.error && step.text?.trim() && sections.at(-1)!.some(s => s.tool))) sections.push([]);
      sections.at(-1)!.push(step);
    }
    sections.flatMap(activities).forEach(({ kind, steps }) => {
      const lead = steps.find(s => s.mode) ?? steps[0]!, words = steps.find(s => !s.tool && !s.error && s.text?.trim());
      const edits = steps.filter(s => s.edit).length, ran = steps.filter(s => s.mode === 'build' && !s.edit).length;
      let rounds = 0, edited = false;
      for (const s of steps) { if (s.edit && s.mode === 'build') edited = true; else if (s.mode === 'build' && edited) { rounds++; edited = false; } }
      const activity: WorkNode = { id: 'v:' + turn + ':' + lead.key, level: 'activity', parent: ask.id, children: [], title: kind === 'answer' && running ? 'Progress update' : activityTitle(kind, steps, kind === 'notes' && !begun.has(conversationId)),
        ...(words ? { said: sentence(words.text!) } : {}), start: Math.min(...steps.map(s => s.from)), end: Math.max(...steps.map(s => s.at)), running: false, steps: 0, failed: 0,
        kind, edits, runs: ran, cells: steps.filter(s => s.step.operation === 'kernel.run').length, rounds, turn, conversationId, agent };
      if (steps.some(s => s.mode === 'notes')) begun.add(conversationId);
      nodes.set(activity.id, activity); ask.children.push(activity.id);
      for (const s of steps) {
        const a = s.activity, cell = s.step.operation === 'kernel.run';
        const title = !s.tool ? (s.error ? 'Error: ' : '') + sentence(s.text ?? '', 200) : cell ? (a!.outcome === 'requested' ? 'Running a cell' : 'Ran a cell') : [a!.verb, a!.target].filter(Boolean).join(' ');
        const failed = s.tool ? a!.outcome !== 'returned' && a!.outcome !== 'requested' : !!s.error;
        const step: WorkNode = { id: s.id, level: 'step', parent: activity.id, children: [], title: title || 'A step', ...(s.step.purpose ? { said: s.step.purpose } : s.step.terminal ? { said: 'In the terminal · typed by ' + people(s.step.terminal.by) } : {}), start: s.from, end: s.at, running: false, steps: 1, failed: failed ? 1 : 0,
          key: s.key, action: s.tool ? a!.action : s.error ? 'error' : 'say', outcome: s.tool ? a!.outcome : s.error ? 'error' : 'said', record: s.step, ...(a ? { activity: a } : {}), ...(runs.has(s.id) ? { run: runs.get(s.id)! } : {}), turn, conversationId, agent };
        nodes.set(step.id, step); activity.children.push(step.id);
      }
    });
    if (running && ask.children.length) nodes.get(ask.children.at(-1)!)!.running = true;
  }

  // Lines of work (G1 3-Gate Clustering + First-Class `talk` `t:<convId>` level):
  // 1. Gate 1 disambiguates concurrent disk-window touches across overlapping conversations.
  // 2. Conversations explicitly bound via `<!-- rho:session <id> -->` belong to their section.
  // 3. Unbound conversations attach to a notes section or merge into multi-conversation work lines
  //    only when passing Gate 2 (weighted primary-write overlap >= 0.45, non-utility bridge guard)
  //    and Gate 3 (business-context Jaccard >= 0.25 or focused non-utility follow-up containment).
  const askOf = (work: string) => { let n = nodes.get(work); while (n && n.level !== 'ask') n = n.parent ? nodes.get(n.parent) : undefined; return n; };
  const turnWindows: TurnWindow[] = asks.map(a => ({ conversationId: a.conversationId ?? a.id, start: a.start, end: a.end }));
  const clusteringTouches = touches.map(t => ({
    work: t.work,
    conversationId: askOf(t.work)?.conversationId ?? '',
    path: t.path,
    verb: t.verb,
    basis: t.basis,
    at: t.at,
    makes: t.makes,
    runtimeHooked: t.source === 'kernel-runtime',
  }));
  const downgradedIdx = disambiguateConcurrentTouches(clusteringTouches, turnWindows, input.scriptAst);
  for (const idx of downgradedIdx) {
    touches[idx]!.verb = 'concurrent_changed';
    touches[idx]!.makes = false;
    clusteringTouches[idx]!.verb = 'concurrent_changed';
    clusteringTouches[idx]!.makes = false;
  }

  const sectionOf = new Map<string, SessionMeaning>(), lineOfSection = new Map<SessionMeaning, string>();
  const madeBy = new Map<string, Set<string>>();
  for (const t of touches) if (t.makes && !isNotes(t.path)) { const ask = askOf(t.work); if (ask) madeBy.set(ask.id, (madeBy.get(ask.id) ?? new Set()).add(t.path)); }
  const lines = new Map<string, WorkNode>();
  const line = (id: string, title: string, extra: Partial<WorkNode> = {}) => {
    let node = lines.get(id);
    if (!node) { node = { id, level: 'line', parent: root.id, children: [], title, start: Infinity, end: 0, running: false, steps: 0, failed: 0, conversations: [], agents: [], ...extra }; lines.set(id, node); }
    return node;
  };
  for (const section of meanings) {
    if (!section.statements.length && !section.conversationId) continue;
    const id = 'l:' + (section.conversationId ?? 'notes:' + section.title);
    const asked = section.statements.find(s => s.kind === 'question');
    line(id, section.title, { section, ...(asked ? { said: asked.text } : {}) });
    lineOfSection.set(section, id);
    if (section.conversationId) sectionOf.set(section.conversationId, section);
  }
  const sectionTargets = [...lineOfSection].map(([section, lineId]) => ({
    lineId,
    paths: new Set(section.statements.flatMap(s => [
      ...(s.citedPaths ?? s.links),
      ...(s.sectionContextPaths ?? []),
      ...(s.alternatives ?? []).flatMap(o => o.citedPaths ?? o.links),
    ]).filter(p => !isNotes(p))),
  }));

  const allConvIds = [...new Set(asks.map(a => a.conversationId!))];
  const allConvSet = new Set(allConvIds);
  const sessionIdOfConv = new Map<string, string>();
  for (const gt of input.turns) {
    if (gt.sessionId && !sessionIdOfConv.has(gt.conversationId)) sessionIdOfConv.set(gt.conversationId, gt.sessionId);
  }
  const parentOfConv = new Map<string, string>();
  const subagentConvs = new Set<string>();
  const firstAtByConv = new Map<string, number>();
  for (const ask of asks) {
    const cid = ask.conversationId!;
    firstAtByConv.set(cid, Math.min(firstAtByConv.get(cid) ?? Infinity, ask.start));
    if (ask.subagent) {
      subagentConvs.add(cid);
      if (ask.parentConversationId && !parentOfConv.has(cid)) parentOfConv.set(cid, ask.parentConversationId);
    }
  }
  const rootParentOf = (cid: string): string | null => {
    let cur = parentOfConv.get(cid);
    const seen = new Set<string>([cid]);
    let lastKnown: string | null = null;
    for (let depth = 0; depth < 16 && cur && !seen.has(cur); depth++) {
      seen.add(cur);
      if (allConvSet.has(cur)) lastKnown = cur;
      cur = parentOfConv.get(cur);
    }
    return lastKnown;
  };
  const footprints = buildConversationFootprints(allConvIds, firstAtByConv, clusteringTouches, input.scriptAst);

  const convToLine = new Map<string, string>();
  const looseConvIds: string[] = [];
  const attachedSubagents: string[] = [];
  for (const cid of allConvIds) {
    if (subagentConvs.has(cid) && rootParentOf(cid)) {
      attachedSubagents.push(cid);
      continue;
    }
    const sid = sessionIdOfConv.get(cid);
    const own = sectionOf.get(cid) ?? (sid ? sectionOf.get(sid) : undefined);
    if (own) {
      convToLine.set(cid, lineOfSection.get(own)!);
      continue;
    }
    const fp = footprints.get(cid);
    const matchedSection = fp ? matchConversationToSection(fp, sectionTargets) : null;
    if (matchedSection) {
      convToLine.set(cid, matchedSection);
    } else {
      looseConvIds.push(cid);
    }
  }

  const looseFootprints = new Map(looseConvIds.map(cid => [cid, footprints.get(cid)!]));
  const clusteredLoose = clusterLooseConversations(looseFootprints);
  for (const cid of looseConvIds) {
    convToLine.set(cid, 'l:' + (clusteredLoose.get(cid) ?? cid));
  }
  for (const cid of attachedSubagents) {
    const ancestor = rootParentOf(cid);
    convToLine.set(cid, (ancestor && convToLine.get(ancestor)) || ('l:' + cid));
  }

  const lineAsks = new Map<string, WorkNode[]>();
  // Visit non-subagent asks first so a spawned subagent never overrides its parent line's title.
  const orderedForLine = [...asks.filter(a => !a.subagent), ...asks.filter(a => a.subagent)];
  for (const ask of orderedForLine) {
    const id = convToLine.get(ask.conversationId!) ?? ('l:' + ask.conversationId!);
    const node = line(id, ask.said || ask.title);
    if (ask.person) node.person = true;
    if (!node.said) node.said = firstLine(plainAsk(askedAbout(ask.text ?? '').question), 400);
    if (!node.conversations!.includes(ask.conversationId!)) node.conversations!.push(ask.conversationId!);
    if (ask.agent && !node.agents!.includes(ask.agent)) node.agents!.push(ask.agent);
    lineAsks.set(id, [...(lineAsks.get(id) ?? []), ask]);
  }

  // Promote `talk` (`t:<convId>`) to a first-class WorkNode whenever a line spans >= 2 conversations;
  // single-conversation lines place asks directly under the line with zero extra wrapper depth.
  for (const [lineId, groupedAsks] of lineAsks) {
    const lineNode = lines.get(lineId)!;
    if ((lineNode.conversations?.length ?? 0) > 1) {
      const talksByConv = new Map<string, WorkNode>();
      for (const ask of groupedAsks) {
        const cid = ask.conversationId!;
        let talkNode = talksByConv.get(cid);
        if (!talkNode) {
          const talkId = nodes.has('t:' + cid) ? `t:${lineId}:${cid}` : 't:' + cid;
          talkNode = {
            id: talkId,
            level: 'talk',
            parent: lineNode.id,
            children: [],
            title: ask.said || ask.title,
            said: firstLine(plainAsk(askedAbout(ask.text ?? '').question), 240),
            start: Infinity,
            end: 0,
            running: false,
            steps: 0,
            failed: 0,
            conversationId: cid,
            ...(ask.agent ? { agent: ask.agent } : {}),
            ...(ask.terminal ? { terminal: true } : {}),
            ...(ask.person ? { person: true } : {}),
            ...(ask.subagent ? { subagent: true } : {}),
            ...(ask.parentConversationId ? { parentConversationId: ask.parentConversationId } : {}),
            ...(ask.agentRole ? { agentRole: ask.agentRole } : {}),
          };
          talksByConv.set(cid, talkNode);
          nodes.set(talkNode.id, talkNode);
          lineNode.children.push(talkNode.id);
        }
        ask.parent = talkNode.id;
        talkNode.children.push(ask.id);
      }
    } else {
      for (const ask of groupedAsks) {
        ask.parent = lineNode.id;
        lineNode.children.push(ask.id);
      }
    }
  }

  // Register all existing non-notes project files on disk in `artifacts` so `graph.read({ path })`
  // and `MiniSearch` accurately report external/staged inputs (`exists: true, unrecordedInputs: [...]`)
  // even before a recorded step or notes link touches them.
  for (const disk of input.projectFiles ?? []) {
    if (isNotes(disk.path)) continue;
    const known = artifacts.get(disk.path);
    if (known) {
      known.exists = true;
      if (!known.category && disk.category) known.category = disk.category;
    } else {
      artifacts.set(disk.path, {
        path: disk.path,
        title: disk.path.split('/').pop() ?? disk.path,
        category: disk.category ?? null,
        exists: true,
        nodes: [],
      });
    }
  }

  // What the notes conclude, tied to the files each statement names and the step that wrote it.
  const claims: Claim[] = [], made = new Set(touches.filter(t => t.makes).map(t => t.path));
  const evidence = new Map(input.turns.map(t => [t.conversationId + '/' + t.turn.id, t.turn.evidence]));
  for (const [section, id] of lineOfSection) for (const statement of section.statements) {
    if (statement.kind !== 'finding' && statement.kind !== 'choice') continue;
    const trace = traces.get(statement);
    // Keep Claim.paths strictly scoped to this statement's own citedPaths (never merge
    // Choice alternatives or section Files background context onto Claim.paths).
    const citedPaths = [...new Set(statement.citedPaths ?? statement.links)].filter(p => !isNotes(p));
    const sectionContextPaths = [...new Set(statement.sectionContextPaths ?? [])].filter(p => !isNotes(p));
    const checkedTargets = statement.checkedTargets ? [...statement.checkedTargets] : [];
    let written: string | null = null;
    if (trace?.written) {
      const turn = trace.written.turn, kept = evidence.get(turn)?.records.find(r => isNotes(r.path) && r.snapshots.some(s => time(s.observedAt) === trace.written!.at));
      const tool = /^(?:tool|command):([^:]+)/.exec(kept?.phase ?? '')?.[1];
      written = (tool && toolStep.get(turn + '\n' + tool)) ?? [...(notesSteps.get(turn) ?? [])].reverse().find(s => s.at <= trace.written!.at + 1000)?.id ?? null;
    }
    const anchorOrLine = statement.anchorHash ?? String(statement.line);
    const stableClaimId = input.claimIds?.get(statement) ?? computeClaimId(id, anchorOrLine, input.projectId);
    const rawSelector = input.selectors?.get(statement) ?? statement.selector;
    const selector: ClaimSelector | undefined = rawSelector
      ? {
          ...rawSelector,
          ...(input.projectId && !rawSelector.projectId ? { projectId: input.projectId } : {}),
          ...(input.notesRevision && !rawSelector.notesRevision ? { notesRevision: input.notesRevision } : {}),
        }
      : undefined;
    const ambiguous = selector?.ambiguous || statement.ambiguous ? true : undefined;
    const alternatives: ChoiceAlternativeRef[] | undefined = statement.kind === 'choice'
      ? (statement.alternatives ?? []).map(o => {
          const optLinks = [...new Set(o.citedPaths ?? o.links)].filter(p => !isNotes(p));
          return { text: o.text, source: o.source, links: optLinks, citedPaths: [...optLinks] };
        })
      : undefined;
    claims.push({
      id: stableClaimId,
      line: id,
      kind: statement.kind,
      text: statement.text,
      statement,
      ...(trace ? { trace } : {}),
      paths: citedPaths,
      sectionContextPaths,
      citedPaths,
      checkedTargets,
      ...(selector ? { selector } : {}),
      ...(ambiguous ? { ambiguous } : {}),
      ...(alternatives ? { alternatives } : {}),
      ...(statement.kind === 'choice' ? { choiceStatus: statement.choiceStatus ?? 'active' } : {}),
      ...(statement.choiceSlot ? { choiceSlot: statement.choiceSlot } : {}),
      written,
      ground: citedPaths.some(p => made.has(p)) ? 'made' : citedPaths.length ? 'named' : 'none',
      ...(statement.quote ? { quote: statement.quote } : {}),
      ...(trace?.substantiveAt !== undefined ? { substantiveAt: trace.substantiveAt } : trace?.written ? { substantiveAt: trace.written.at } : {}),
    });
  }
  resolveChoiceSupersession(claims);

  // Each node's size and span, from the steps under it.
  const claimed = new Set(claims.map(c => c.line));
  for (const node of lines.values()) nodes.set(node.id, node);
  const sum = (node: WorkNode) => {
    if (node.level === 'step') return;
    for (const id of node.children) { const child = nodes.get(id)!; sum(child); node.steps += child.steps; node.failed += child.failed; node.start = Math.min(node.start, child.start); node.end = Math.max(node.end, child.end); node.running ||= child.running; }
  };
  root.children = [...lines.values()].sort((a, b) => first(a) - first(b)).map(l => l.id);
  function first(node: WorkNode): number {
    return Math.min(...node.children.map(id => {
      const ch = nodes.get(id)!;
      return Number.isFinite(ch.start) ? ch.start : first(ch);
    }), Infinity);
  }
  sum(root);
  const asksUnderLine = (node: WorkNode): WorkNode[] =>
    node.children.flatMap(id => {
      const ch = nodes.get(id)!;
      return ch.level === 'talk' ? ch.children.map(aid => nodes.get(aid)!) : [ch];
    });
  const resolvedCoordination = coordinationEvents ?? input.coordinationEvents ?? [];
  const coordSessionIds = new Set<string>();
  const coordTimes: number[] = [];
  for (const ev of resolvedCoordination) {
    const t = Date.parse(ev.at);
    if (Number.isFinite(t)) coordTimes.push(t);
    if (ev.kind === 'handoff') {
      if (ev.targetSessionId) coordSessionIds.add(ev.targetSessionId);
      if (ev.targetConversationId) coordSessionIds.add(ev.targetConversationId);
      if (ev.reroutedToSessionId) coordSessionIds.add(ev.reroutedToSessionId);
      if (ev.reroutedToConversationId) coordSessionIds.add(ev.reroutedToConversationId);
    } else if (ev.sessionId) {
      coordSessionIds.add(ev.sessionId);
    }
  }
  const hasCoordinatedWork = (node: WorkNode, lineAsks: WorkNode[]): boolean => {
    if (!resolvedCoordination.length) return false;
    if (node.conversations?.some(c => coordSessionIds.has(c))) return true;
    return lineAsks.some(a =>
      (a.conversationId && coordSessionIds.has(a.conversationId)) ||
      (Number.isFinite(a.start) && Number.isFinite(a.end) && coordTimes.some(t => t >= a.start - 1500 && t <= a.end + 2500)),
    );
  };
  for (const node of lines.values()) {
    const lineAskNodes = asksUnderLine(node);
    node.quiet = !claimed.has(node.id) && !lineAskNodes.some(a => madeBy.get(a.id)?.size) && !hasCoordinatedWork(node, lineAskNodes);
    if (lineAskNodes.length && lineAskNodes.every(a => a?.terminal)) node.terminal = true;
    if (!Number.isFinite(node.start)) { const at = claims.filter(c => c.line === node.id).map(c => c.trace?.written?.at ?? 0).filter(Boolean); node.start = at.length ? Math.min(...at) : 0; node.end = at.length ? Math.max(...at) : 0; }
  }
  if (!Number.isFinite(root.start)) root.start = 0;
  const layers: WorkLayers = { root: root.id, nodes, touches, artifacts, claims, changes, coordinationEvents: [...resolvedCoordination] };
  projectScopeByLayers.set(layers, project);
  return layers;
}

// A node and everything above it, nearest first.
export function ancestors(layers: WorkLayers, id: string) {
  const out: string[] = [];
  for (let node = layers.nodes.get(id); node; node = node.parent ? layers.nodes.get(node.parent) : undefined) out.push(node.id);
  return out;
}
// The node drawn for a piece of work when only the opened nodes show their parts: the deepest
// node on its path whose every ancestor is open.
export function shownAs(layers: WorkLayers, id: string, open: ReadonlySet<string>) {
  const path = ancestors(layers, id).reverse();
  let shown = path[1] ?? path[0] ?? id;
  for (let i = 1; i < path.length; i++) { shown = path[i]!; if (!open.has(shown)) break; }
  return shown;
}
// Every recorded step under a node, in the order they happened: its complete trajectory.
export function trajectory(layers: WorkLayers, id: string): WorkNode[] {
  const out: WorkNode[] = [];
  const walk = (node?: WorkNode) => { if (!node) return; if (node.level === 'step') out.push(node); else for (const child of node.children) walk(layers.nodes.get(child)); };
  walk(layers.nodes.get(id));
  return out.sort((a, b) => a.start - b.start);
}
// The conversations of a line of work, in the order they began: a level between the line and its
// messages, made of the messages of one conversation. A line that is one conversation has one.
export interface Talk { id: string; nodeId?: string; line: string; title: string; agent?: string; asks: WorkNode[]; start: number; end: number; steps: number; failed: number; running: boolean; terminal: boolean }
export function talksOf(layers: WorkLayers, line: string): Talk[] {
  const out = new Map<string, Talk>();
  for (const id of layers.nodes.get(line)?.children ?? []) {
    const child = layers.nodes.get(id)!;
    if (child.level === 'talk') {
      const asks = child.children.map(aid => layers.nodes.get(aid)!).filter(Boolean);
      const key = child.conversationId ?? child.id;
      out.set(key, {
        id: key,
        nodeId: child.id,
        line,
        title: child.title,
        ...(child.agent ? { agent: child.agent } : {}),
        asks,
        start: child.start,
        end: child.end,
        steps: child.steps,
        failed: child.failed,
        running: child.running,
        terminal: !!child.terminal,
      });
      continue;
    }
    const ask = child, key = ask.conversationId ?? id;
    const talk = out.get(key) ?? { id: key, line, title: ask.said || ask.title, ...(ask.agent ? { agent: ask.agent } : {}), asks: [], start: ask.start, end: ask.end, steps: 0, failed: 0, running: false, terminal: !!ask.terminal };
    talk.asks.push(ask); talk.start = Math.min(talk.start, ask.start); talk.end = Math.max(talk.end, ask.end); talk.steps += ask.steps; talk.failed += ask.failed; talk.running ||= ask.running;
    out.set(key, talk);
  }
  return [...out.values()].sort((a, b) => a.start - b.start);
}
const lineOf = (layers: WorkLayers, work: string) => ancestors(layers, work).find(id => layers.nodes.get(id)!.level === 'line') ?? null;

// The links between the nodes on screen and the files: every step's relation to a file, carried
// up to the node drawn for that step, counted by what it was and on what basis.
export interface Link { work: string; path: string; makes: boolean; uses: boolean; at: number; n: number; verbs: Array<{ verb: Verb; basis: Basis; n: number }> }
export function links(layers: WorkLayers, open: ReadonlySet<string>, within?: string): Link[] {
  const out = new Map<string, Link>();
  for (const t of layers.touches) {
    if (isNotes(t.path) || (within && !ancestors(layers, t.work).includes(within))) continue;
    const work = shownAs(layers, t.work, open), key = work + '\n' + t.path;
    const link = out.get(key) ?? { work, path: t.path, makes: false, uses: false, at: t.at, n: 0, verbs: [] };
    link.n++; link.at = Math.min(link.at, t.at); if (t.makes) link.makes = true; else link.uses = true;
    const verb = link.verbs.find(v => v.verb === t.verb && v.basis === t.basis);
    if (verb) verb.n++; else link.verbs.push({ verb: t.verb, basis: t.basis, n: 1 });
    out.set(key, link);
  }
  return [...out.values()];
}

// What a line of work used and what it made. A file it only used is an input, named with the
// line that made it earlier when one did; a file it changed is something it made, marked when
// the line first used it as it found it.
export interface LineFiles { used: Array<{ path: string; from: string | null; at: number }>; made: Array<{ path: string; existing: boolean; from: string | null; at: number }> }

export interface LineCoordinationStats {
  writes: number;
  conflicts: number;
  retried: number;
  blockedHandoffs: number;
  takeovers: number;
  contestedPaths: string[];
  latestConflictPath: string | null;
  latestHandoffPath: string | null;
}

export interface LineExplorationStats {
  totalSteps: number;
  readSteps: number;
  editSteps: number;
  runSteps: number;
  failedSteps: number;
  scratchPaths: string[];
  discardedOutputs: string[];
  unretainedRuns: number;
}

export type FlowKind = 'artifact' | 'cowrite' | 'conflict' | 'takeover';
export interface Flow {
  from: string;
  to: string;
  paths: string[];
  kind?: FlowKind;
  conflicts?: number;
  writes?: number;
  handoffId?: string;
  reason?: string | null;
}

interface LineCoordIndex {
  acceptedByLine: Map<string, Array<{ path: string; at: number }>>;
  statsByLine: Map<string, LineCoordinationStats>;
  coordFlows: Flow[];
}

const coordIndexCache = new WeakMap<WorkLayers, LineCoordIndex>();
const explorationCache = new WeakMap<WorkLayers, Map<string, LineExplorationStats>>();

function normalizeCoordPath(raw?: string | null): string | null {
  if (!raw || typeof raw !== 'string') return null;
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  return cleaned || null;
}

function emptyCoordStats(): LineCoordinationStats {
  return { writes: 0, conflicts: 0, retried: 0, blockedHandoffs: 0, takeovers: 0, contestedPaths: [], latestConflictPath: null, latestHandoffPath: null };
}

function isBlockedCoordHandoff(status: string): boolean {
  return status === 'busy_held' || status === 'offline' || status === 'claim_expired' || status === 'failed';
}

function buildLineCoordIndex(layers: WorkLayers): LineCoordIndex {
  const cached = coordIndexCache.get(layers);
  if (cached) return cached;
  const acceptedByLine = new Map<string, Array<{ path: string; at: number }>>();
  const statsByLine = new Map<string, LineCoordinationStats>();
  const coordFlows: Flow[] = [];
  const events = layers.coordinationEvents ?? [];
  if (!events.length) {
    const empty: LineCoordIndex = { acceptedByLine, statsByLine, coordFlows };
    coordIndexCache.set(layers, empty);
    return empty;
  }

  const bySession = new Map<string, string>();
  const byToken = new Map<string, string[]>();
  const lineWindows: Array<{ lineId: string; start: number; end: number; paths: Set<string>; textBlob: string }> = [];
  const root = layers.nodes.get(layers.root);
  const normToken = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  const addToken = (raw: string | undefined | null, lineId: string) => {
    if (!raw) return;
    const t = normToken(raw);
    if (t.length < 4) return;
    const list = byToken.get(t) ?? [];
    if (!list.includes(lineId)) list.push(lineId);
    byToken.set(t, list);
  };
  const registerKey = (raw: string | undefined | null, lineId: string) => {
    if (!raw) return;
    bySession.set(raw, lineId);
    const colon = raw.lastIndexOf(':');
    if (colon > 0) bySession.set(raw.slice(colon + 1), lineId);
  };
  for (const lid of root?.children ?? []) {
    const line = layers.nodes.get(lid);
    if (!line) continue;
    for (const c of line.conversations ?? []) registerKey(c, lid);
    const paths = new Set<string>();
    for (const t of layers.touches) if (lineOf(layers, t.work) === lid) paths.add(t.path);
    // Extract explicit --session-id / --agent slugs from recorded steps and parenthesized role tags from titles.
    const steps = trajectory(layers, lid);
    const textParts: string[] = [line.title, line.said ?? ''];
    for (const s of steps) {
      const cmd = s.record?.detail ?? s.run?.command ?? '';
      if (!cmd) continue;
      textParts.push(cmd);
      const sm = /--session(?:-id)?\s+["']?([A-Za-z0-9._:-]+)["']?/.exec(cmd);
      if (sm?.[1]) registerKey(sm[1], lid);
    }
    const paren = /\(([^()]{3,40})\)/.exec(line.title);
    if (paren?.[1]) addToken(paren[1], lid);
    addToken(line.title, lid);
    const textBlob = textParts.join('\n').toLowerCase();
    for (const talk of talksOf(layers, lid)) {
      registerKey(talk.id, lid);
      for (const ask of talk.asks) {
        registerKey(ask.conversationId, lid);
        if (Number.isFinite(ask.start) && Number.isFinite(ask.end)) {
          lineWindows.push({ lineId: lid, start: ask.start, end: ask.end, paths, textBlob });
        }
      }
    }
  }
  const resolveSession = (id?: string | null, convId?: string | null, agentLabel?: string | null): string | null => {
    for (const raw of [convId, id]) {
      if (!raw) continue;
      const direct = bySession.get(raw);
      if (direct) return direct;
      const colon = raw.lastIndexOf(':');
      if (colon > 0) {
        const tail = bySession.get(raw.slice(colon + 1));
        if (tail) return tail;
      }
    }
    // Match role suffix after "·" (e.g. "Codex · Monthly-Stats" -> "monthly stats") or distinct session slug
    const candidates: string[] = [];
    if (agentLabel) {
      const dot = agentLabel.lastIndexOf('·');
      if (dot >= 0) candidates.push(agentLabel.slice(dot + 1));
      candidates.push(agentLabel);
    }
    if (id && !/^[0-9a-f-]{20,}$/i.test(id)) candidates.push(id);
    for (const cand of candidates) {
      const t = normToken(cand);
      if (t.length < 4 || t === 'codex' || t === 'claude' || t === 'claude code' || t === 'agent') continue;
      const exact = byToken.get(t);
      if (exact?.length === 1) return exact[0]!;
      // Substring match against token map (e.g. "plot builder held" matching "plot builder")
      const matches = new Set<string>();
      for (const [tok, lids] of byToken) {
        if (tok.length >= 5 && (t.includes(tok) || tok.includes(t))) for (const l of lids) matches.add(l);
      }
      if (matches.size === 1) return [...matches][0]!;
      // Match slug directly in recorded step commands/prompt text
      const blobMatches = new Set<string>();
      for (const w of lineWindows) if (w.textBlob.includes(cand.toLowerCase())) blobMatches.add(w.lineId);
      if (blobMatches.size === 1) return [...blobMatches][0]!;
    }
    return null;
  };
  const resolveByTime = (atMs: number, relPath: string | null): string | null => {
    if (!Number.isFinite(atMs)) return null;
    const hits = lineWindows.filter(w => atMs >= w.start - 1500 && atMs <= w.end + 2500);
    if (!hits.length) return null;
    if (relPath) {
      const pathHit = hits.find(h => h.paths.has(relPath));
      if (pathHit) return pathHit.lineId;
    }
    hits.sort((a, b) => Math.abs((a.start + a.end) / 2 - atMs) - Math.abs((b.start + b.end) / 2 - atMs));
    return hits[0]!.lineId;
  };
  const statsFor = (lineId: string): LineCoordinationStats => {
    let s = statsByLine.get(lineId);
    if (!s) { s = emptyCoordStats(); statsByLine.set(lineId, s); }
    return s;
  };

  const writesByPath = new Map<string, Array<{ lineId: string; kind: 'write-accepted' | 'write-conflict'; at: number; path: string }>>();
  const conflictTimesByLinePath = new Map<string, number[]>();
  const flowPriority: Record<FlowKind, number> = { cowrite: 1, artifact: 2, conflict: 3, takeover: 4 };
  const flowMap = new Map<string, Flow>();
  const addCoordFlow = (from: string, to: string, kind: FlowKind, relPath: string | null, extra?: { conflicts?: number; writes?: number; handoffId?: string; reason?: string | null }) => {
    if (from === to) return;
    const key = from + '>' + to;
    const existing = flowMap.get(key);
    if (!existing) {
      flowMap.set(key, {
        from,
        to,
        paths: relPath ? [relPath] : [],
        kind,
        ...(extra?.conflicts ? { conflicts: extra.conflicts } : {}),
        ...(extra?.writes ? { writes: extra.writes } : {}),
        ...(extra?.handoffId ? { handoffId: extra.handoffId } : {}),
        ...(extra?.reason !== undefined ? { reason: extra.reason } : {}),
      });
      return;
    }
    if (relPath && !existing.paths.includes(relPath)) existing.paths.push(relPath);
    if (flowPriority[kind] > flowPriority[existing.kind ?? 'artifact']) existing.kind = kind;
    if (extra?.conflicts) existing.conflicts = (existing.conflicts ?? 0) + extra.conflicts;
    if (extra?.writes) existing.writes = (existing.writes ?? 0) + extra.writes;
    if (extra?.handoffId && !existing.handoffId) existing.handoffId = extra.handoffId;
    if (extra?.reason && !existing.reason) existing.reason = extra.reason;
  };

  const sorted = [...events].sort((a, b) => Date.parse(a.at) - Date.parse(b.at));
  const blockedBySourceRef = new Map<string, { targetLine: string; path: string | null; id: string }>();
  for (const ev of sorted) {
    const atMs = Date.parse(ev.at);
    if (ev.kind === 'handoff') {
      const relPath = normalizeCoordPath(ev.path);
      const targetLine = resolveSession(ev.targetSessionId, ev.targetConversationId, ev.targetAgent);
      const reroutedLine = resolveSession(ev.reroutedToSessionId, ev.reroutedToConversationId, ev.reroutedToAgent);
      if (isBlockedCoordHandoff(ev.status)) {
        if (targetLine) {
          const st = statsFor(targetLine);
          st.blockedHandoffs++;
          if (relPath) st.latestHandoffPath = relPath;
          if (ev.sourceRef) blockedBySourceRef.set(ev.sourceRef, { targetLine, path: relPath, id: ev.id });
        }
        if (reroutedLine) {
          const st = statsFor(reroutedLine);
          st.takeovers++;
          if (relPath) st.latestHandoffPath = relPath;
        }
        if (targetLine && reroutedLine && targetLine !== reroutedLine) {
          addCoordFlow(targetLine, reroutedLine, 'takeover', relPath, { handoffId: ev.id, reason: ev.reason ?? ev.status });
        }
      } else if (ev.status === 'accepted' && (ev.reroutedToSessionId || ev.reroutedToConversationId || ev.reroutedToAgent)) {
        const prior = ev.sourceRef ? blockedBySourceRef.get(ev.sourceRef) : undefined;
        const fromLine = targetLine ?? prior?.targetLine ?? null;
        if (reroutedLine) {
          const st = statsFor(reroutedLine);
          st.takeovers++;
          if (relPath ?? prior?.path) st.latestHandoffPath = relPath ?? prior?.path ?? null;
        }
        if (fromLine && reroutedLine && fromLine !== reroutedLine) {
          addCoordFlow(fromLine, reroutedLine, 'takeover', relPath ?? prior?.path ?? null, { handoffId: ev.id, reason: ev.reason ?? 'takeover' });
        }
      }
      continue;
    }
    const relPath = normalizeCoordPath(ev.path);
    if (!relPath) continue;
    const lineId = resolveSession(ev.sessionId, null, ev.agent) ?? resolveSession(ev.principalId, null, ev.agent) ?? resolveByTime(atMs, relPath);
    if (!lineId) continue;
    const st = statsFor(lineId);
    const lpKey = lineId + '\n' + relPath;
    if (ev.kind === 'write-conflict') {
      st.conflicts++;
      if (!st.contestedPaths.includes(relPath)) st.contestedPaths.push(relPath);
      st.latestConflictPath = relPath;
      const list = conflictTimesByLinePath.get(lpKey) ?? [];
      list.push(atMs);
      conflictTimesByLinePath.set(lpKey, list);
    } else {
      st.writes++;
      if (!isNotes(relPath)) {
        const list = acceptedByLine.get(lineId) ?? [];
        list.push({ path: relPath, at: atMs });
        acceptedByLine.set(lineId, list);
      }
      const priorConflicts = conflictTimesByLinePath.get(lpKey);
      if (priorConflicts?.some(t => atMs > t && atMs - t <= 20_000)) {
        st.retried++;
        conflictTimesByLinePath.set(lpKey, priorConflicts.filter(t => !(atMs > t && atMs - t <= 20_000)));
      }
    }
    if (!isNotes(relPath)) {
      const bucket = writesByPath.get(relPath) ?? [];
      bucket.push({ lineId, kind: ev.kind, at: atMs, path: relPath });
      writesByPath.set(relPath, bucket);
    }
  }

  // Link writers across shared/contested files chronologically without creating cycles.
  for (const [relPath, seq] of writesByPath) {
    seq.sort((a, b) => a.at - b.at);
    const distinctWriters = new Set(seq.map(s => s.lineId));
    if (distinctWriters.size < 2) continue;
    let lastAcceptedLine: string | null = null;
    for (const entry of seq) {
      if (entry.kind === 'write-conflict') {
        if (lastAcceptedLine && lastAcceptedLine !== entry.lineId) {
          addCoordFlow(lastAcceptedLine, entry.lineId, 'conflict', relPath, { conflicts: 1 });
          const prevStats = statsFor(lastAcceptedLine);
          if (!prevStats.contestedPaths.includes(relPath)) prevStats.contestedPaths.push(relPath);
          if (!prevStats.latestConflictPath) prevStats.latestConflictPath = relPath;
        }
      } else {
        if (lastAcceptedLine && lastAcceptedLine !== entry.lineId) {
          addCoordFlow(lastAcceptedLine, entry.lineId, 'cowrite', relPath, { writes: 1 });
        }
        lastAcceptedLine = entry.lineId;
      }
    }
  }

  const result: LineCoordIndex = { acceptedByLine, statsByLine, coordFlows: [...flowMap.values()] };
  coordIndexCache.set(layers, result);
  return result;
}

export function lineCoordination(layers: WorkLayers, lineId: string): LineCoordinationStats {
  return buildLineCoordIndex(layers).statsByLine.get(lineId) ?? emptyCoordStats();
}

const projectScopeByLayers = new WeakMap<WorkLayers, PathScope>();
const SCRATCH_PATH_RE = /(?:^|\/)(?:\.rho\/scratch|scratch|tmp)\//i;
const DETAIL_PATH_TOKEN_RE = /(?:^|[\s"'=(<>|;&])((?:[A-Za-z]:[\\/]|\/|\.\.?[\\/]|[A-Za-z0-9._-]+[\\/])[A-Za-z0-9._\\/-]+)/g;
const WINDOWS_DRIVE_RE = /^[A-Za-z]:\//;

function projectRootAliases(root: string): string[] {
  const norm = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const out = [norm + '/'];
  if (norm.startsWith('/private/tmp/') || norm === '/private/tmp') out.push(norm.slice('/private'.length) + '/');
  else if (norm.startsWith('/tmp/') || norm === '/tmp') out.push('/private' + norm + '/');
  else if (norm.startsWith('/private/var/') || norm === '/private/var') out.push(norm.slice('/private'.length) + '/');
  else if (norm.startsWith('/var/') || norm === '/var') out.push('/private' + norm + '/');
  return out;
}

function relativizeScratchToken(rawPath: string, project?: PathScope): string | null {
  const value = rawPath.trim().replace(/\\/g, '/');
  if (!value || value.includes('://')) return null;
  const isAbs = value.startsWith('/') || WINDOWS_DRIVE_RE.test(value);
  let rel: string | null = null;
  if (!isAbs) {
    rel = value.replace(/^(?:\.\/)+/, '');
  } else if (project?.root) {
    for (const base of projectRootAliases(project.root)) {
      if (!WINDOWS_DRIVE_RE.test(base)) {
        if (value.startsWith(base)) { rel = value.slice(base.length); break; }
      } else {
        const win = /^\/[A-Za-z]\//.test(value) ? value[1] + ':' + value.slice(2) : value;
        if (win.toLowerCase().startsWith(base.toLowerCase())) { rel = win.slice(base.length); break; }
      }
    }
  }
  if (!rel || rel.endsWith('/')) return null;
  const parts = rel.split('/');
  if (parts.some(part => part === '..' || part === '' || part === '.git')) return null;
  return rel;
}

function extractScratchPaths(detail: string, project?: PathScope): string[] {
  const found: string[] = [];
  for (const match of detail.matchAll(DETAIL_PATH_TOKEN_RE)) {
    const raw = (match[1] ?? '').replace(/[,;)'"`]+$/, '');
    if (!raw) continue;
    const rel = relativizeScratchToken(raw, project);
    if (rel && SCRATCH_PATH_RE.test(rel)) found.push(rel);
  }
  return found;
}

export function lineExploration(layers: WorkLayers, lineId: string): LineExplorationStats {
  let cache = explorationCache.get(layers);
  if (!cache) { cache = new Map(); explorationCache.set(layers, cache); }
  const hit = cache.get(lineId);
  if (hit) return hit;

  const project = projectScopeByLayers.get(layers);
  const steps = trajectory(layers, lineId);
  let readSteps = 0, editSteps = 0, runSteps = 0, failedSteps = 0, unretainedRuns = 0;
  const scratchSet = new Set<string>();
  const madeSet = new Set<string>();

  for (const s of steps) {
    if (s.failed > 0) failedSteps++;
    const act = s.action ?? '';
    if (act === 'read' || act === 'search' || act === 'inspect' || act === 'list') readSteps++;
    else if (act === 'edit' || act === 'write' || act === 'create' || act === 'notes') editSteps++;
    else if (act === 'execute' || act === 'run' || act === 'kernel' || s.run) {
      runSteps++;
      if (s.failed > 0) unretainedRuns++;
    }
    const detail = s.record?.detail ?? s.run?.command ?? '';
    if (detail) {
      for (const p of extractScratchPaths(detail, project)) scratchSet.add(p);
    }
  }
  for (const [path, touches] of lineFileIndex(layers).byLine.get(lineId) ?? []) {
    if (SCRATCH_PATH_RE.test(path)) scratchSet.add(path);
    if (touches.some(t => t.makes)) madeSet.add(path);
  }
  const discardedOutputs: string[] = [];
  for (const p of madeSet) {
    const art = layers.artifacts.get(p);
    if (SCRATCH_PATH_RE.test(p) || (art && !art.exists)) discardedOutputs.push(p);
  }
  for (const p of scratchSet) {
    if (!discardedOutputs.includes(p)) discardedOutputs.push(p);
  }

  const stats: LineExplorationStats = {
    totalSteps: steps.length,
    readSteps,
    editSteps,
    runSteps,
    failedSteps,
    scratchPaths: [...scratchSet].sort(),
    discardedOutputs: discardedOutputs.sort(),
    unretainedRuns,
  };
  cache.set(lineId, stats);
  return stats;
}

// WorkLayers is a snapshot. Layout, history and inspectors all read the same
// touches, often once for every line on screen. Keep their order within a path.
interface LineFileIndex {
  byLine: Map<string, Map<string, Touch[]>>;
  makers: Map<string, Array<{ at: number; line: string }>>;
  latestWrite: Map<string, Touch>;
}
const lineFileIndexes = new WeakMap<WorkLayers, LineFileIndex>();

function lineFileIndex(layers: WorkLayers): LineFileIndex {
  const cached = lineFileIndexes.get(layers);
  if (cached) return cached;
  const index: LineFileIndex = { byLine: new Map(), makers: new Map(), latestWrite: new Map() };
  function addMaker(path: string, at: number, line: string) {
    const list = index.makers.get(path);
    if (list) list.push({ at, line });
    else index.makers.set(path, [{ at, line }]);
  }
  for (const t of layers.touches) {
    if (isNotes(t.path)) continue;
    if (t.makes || t.verb === 'concurrent_changed') {
      const latest = index.latestWrite.get(t.path);
      if (!latest || latest.at < t.at) index.latestWrite.set(t.path, t);
    }
    const home = lineOf(layers, t.work);
    if (!home) continue;
    if (t.makes) addMaker(t.path, t.at, home);
    let files = index.byLine.get(home);
    if (!files) index.byLine.set(home, files = new Map());
    const list = files.get(t.path);
    if (list) list.push(t);
    else files.set(t.path, [t]);
  }
  for (const [lid, writes] of buildLineCoordIndex(layers).acceptedByLine) {
    for (const w of writes) addMaker(w.path, w.at, lid);
  }
  lineFileIndexes.set(layers, index);
  return index;
}

export function lineFiles(layers: WorkLayers, line: string): LineFiles {
  const { byLine, makers } = lineFileIndex(layers);
  const coordIndex = buildLineCoordIndex(layers);
  const used: LineFiles['used'] = [], made: LineFiles['made'] = [];
  const seenMade = new Set<string>(), seenUsed = new Set<string>();
  for (const [path, list] of byLine.get(line) ?? []) {
    const firstAt = list[0]!.at, from = makers.get(path)?.findLast(m => m.line !== line && m.at <= firstAt)?.line ?? null;
    const maker = list.find(t => t.makes);
    if (maker) {
      // It was there before: another line made it, the message's record says it was modified, or
      // a step read it before the first step that edited it. A change seen on disk is placed at
      // the file's last change, so its time says nothing about what came first.
      const recorded = layers.changes.get(ancestors(layers, maker.work).find(id => layers.nodes.get(id)!.level === 'ask') + '\n' + path);
      const readFirst = !recorded && maker.basis === 'reported' && list[0]!.verb === 'read' && list[0]!.at < maker.at;
      made.push({ path, existing: !!from || recorded === 'modified' || readFirst, from, at: maker.at });
      seenMade.add(path);
    }
    else {
      used.push({ path, from, at: firstAt });
      seenUsed.add(path);
    }
  }
  // Include files confirmed written via coordination receipts (`rho file write` / `resource.write`)
  // even when the Agent's shell command did not emit a separate editor touch.
  for (const w of coordIndex.acceptedByLine.get(line) ?? []) {
    if (seenMade.has(w.path)) continue;
    const from = makers.get(w.path)?.findLast(m => m.line !== line && m.at <= w.at)?.line ?? null;
    made.push({ path: w.path, existing: Boolean(from || seenUsed.has(w.path)), from, at: w.at });
    seenMade.add(w.path);
    if (seenUsed.has(w.path)) {
      const idx = used.findIndex(u => u.path === w.path);
      if (idx >= 0) used.splice(idx, 1);
    }
  }
  return { used: used.sort((a, b) => a.at - b.at), made: made.sort((a, b) => a.at - b.at) };
}

// History opens the first line in display order that made the file, then
// one that touched it, then one that cited it. The latest edit can be elsewhere.
export function fileHistoryIndex(layers: WorkLayers) {
  const lines = layers.nodes.get(layers.root)!.children;
  const made = new Map<string, string>(), touched = new Map<string, string>();
  for (const line of lines) {
    const files = lineFiles(layers, line);
    for (const f of files.made) if (!made.has(f.path)) made.set(f.path, line);
    for (const f of files.used) if (!touched.has(f.path)) touched.set(f.path, line);
  }
  const claims = new Map<string, Claim[]>(), cited = new Map<string, string>();
  const rank = new Map(lines.map((line, i) => [line, i]));
  for (const claim of layers.claims) {
    for (const path of new Set(claim.paths)) {
      const list = claims.get(path);
      if (list) list.push(claim);
      else claims.set(path, [claim]);
      const prior = cited.get(path);
      if (rank.has(claim.line) && (!prior || rank.get(claim.line)! < rank.get(prior)!)) cited.set(path, claim.line);
    }
  }
  const { latestWrite } = lineFileIndex(layers);
  return {
    lineForPath: (path: string) => made.get(path) ?? touched.get(path) ?? cited.get(path) ?? lines[0] ?? '',
    claims, latestWrite,
  };
}
// One line of work building on another: artifact lineage, shared-file co-writes, CAS conflicts, and handoff takeovers.
export function flows(layers: WorkLayers): Flow[] {
  const out = new Map<string, Flow>();
  const adjacency = new Map<string, Set<string>>();
  const reaches = (src: string, dst: string): boolean => {
    if (src === dst) return true;
    const visited = new Set<string>([src]);
    const queue = [src];
    while (queue.length) {
      const cur = queue.shift()!;
      for (const nxt of adjacency.get(cur) ?? []) {
        if (nxt === dst) return true;
        if (!visited.has(nxt)) { visited.add(nxt); queue.push(nxt); }
      }
    }
    return false;
  };
  const priority: Record<FlowKind, number> = { cowrite: 1, artifact: 2, conflict: 3, takeover: 4 };
  const addEdge = (from: string, to: string, kind: FlowKind, paths: string[], extra?: { conflicts?: number; writes?: number; handoffId?: string; reason?: string | null }) => {
    if (from === to) return;
    const key = from + '>' + to;
    const existing = out.get(key);
    if (existing) {
      for (const p of paths) if (!existing.paths.includes(p)) existing.paths.push(p);
      if (priority[kind] > priority[existing.kind ?? 'artifact']) existing.kind = kind;
      if (extra?.conflicts) existing.conflicts = (existing.conflicts ?? 0) + extra.conflicts;
      if (extra?.writes) existing.writes = (existing.writes ?? 0) + extra.writes;
      if (extra?.handoffId && !existing.handoffId) existing.handoffId = extra.handoffId;
      if (extra?.reason && !existing.reason) existing.reason = extra.reason;
      return;
    }
    // Avoid creating cycles in the topological flow DAG; merge onto reverse edge if one already exists.
    if (reaches(to, from)) {
      const rev = out.get(to + '>' + from);
      if (rev) {
        for (const p of paths) if (!rev.paths.includes(p)) rev.paths.push(p);
        if (priority[kind] > priority[rev.kind ?? 'artifact']) rev.kind = kind;
        if (extra?.conflicts) rev.conflicts = (rev.conflicts ?? 0) + extra.conflicts;
        if (extra?.writes) rev.writes = (rev.writes ?? 0) + extra.writes;
      }
      return;
    }
    out.set(key, {
      from,
      to,
      paths: [...new Set(paths)],
      kind,
      ...(extra?.conflicts ? { conflicts: extra.conflicts } : {}),
      ...(extra?.writes ? { writes: extra.writes } : {}),
      ...(extra?.handoffId ? { handoffId: extra.handoffId } : {}),
      ...(extra?.reason !== undefined ? { reason: extra.reason } : {}),
    });
    let nexts = adjacency.get(from);
    if (!nexts) { nexts = new Set(); adjacency.set(from, nexts); }
    nexts.add(to);
  };

  // 1. High-signal takeovers & conflicts first so they own DAG direction cleanly.
  const coordFlows = buildLineCoordIndex(layers).coordFlows;
  for (const cf of coordFlows) {
    if (cf.kind === 'takeover' || cf.kind === 'conflict') {
      addEdge(cf.from, cf.to, cf.kind, cf.paths, cf);
    }
  }
  // 2. Artifact lineage: files made by an earlier line and used/updated by a later line.
  for (const to of layers.nodes.get(layers.root)!.children) {
    const files = lineFiles(layers, to);
    for (const f of [...files.used, ...files.made]) {
      if (f.from) addEdge(f.from, to, 'artifact', [f.path]);
    }
  }
  // 3. Remaining chronological co-writes on shared files.
  for (const cf of coordFlows) {
    if (cf.kind === 'cowrite') {
      addEdge(cf.from, cf.to, 'cowrite', cf.paths, cf);
    }
  }
  return [...out.values()];
}

// The recorded work behind a statement: the steps that made the files it names, the scripts
// those steps ran and the steps that wrote them, and so on back. A file reached with no step
// that made it ends the path there: the record does not say where it came from.
export interface Support { paths: Set<string>; work: Set<string>; open: string[] }
export function support(layers: WorkLayers, paths: string[], before = Infinity): Support {
  const seen = new Set<string>(), work = new Set<string>(), open: string[] = [], queue = paths.filter(p => !isNotes(p));
  const byWork = new Map<string, Touch[]>();
  for (const t of layers.touches) byWork.set(t.work, [...(byWork.get(t.work) ?? []), t]);
  while (queue.length) {
    const path = queue.shift()!;
    if (seen.has(path)) continue;
    seen.add(path);
    const makers = layers.touches.filter(t => t.path === path && t.makes && t.at <= before);
    if (!makers.length) { open.push(path); continue; }
    for (const m of makers) {
      work.add(m.work);
      // What that step ran or named is what the file was made from.
      for (const t of byWork.get(m.work) ?? []) if (!t.makes && !isNotes(t.path)) queue.push(t.path);
    }
  }
  return { paths: seen, work, open };
}

function pathMatchesRef(candidatePath: string, ref: string): boolean {
  const cp = candidatePath.toLowerCase();
  const r = ref.toLowerCase();
  if (cp === r) return true;
  if (!r.includes('/') && (cp.split('/').at(-1) ?? cp) === r) return true;
  return false;
}

function matchesExplicitChoiceTarget(target: string, candidate: Claim): boolean {
  const t = target.trim().toLowerCase();
  if (!t) return false;
  if (candidate.id.toLowerCase() === t) return true;
  if (candidate.statement.anchorHash && candidate.statement.anchorHash.toLowerCase() === t) return true;
  if (candidate.choiceSlot && candidate.choiceSlot.toLowerCase() === t) return true;
  const lineLabel = candidate.line.replace(/^l:(?:notes:)?/, '').toLowerCase();
  if (candidate.line.toLowerCase() === t || (lineLabel && lineLabel === t)) return true;
  const cited = candidate.citedPaths ?? candidate.paths;
  if (cited.some(p => pathMatchesRef(p, t))) return true;
  if (t.length >= 6 && candidate.text.toLowerCase().includes(t)) return true;
  if (candidate.choiceSlot && candidate.choiceSlot.length >= 4 && t.includes(candidate.choiceSlot.toLowerCase())) return true;
  return false;
}

// Resolve explicit and structured Choice supersession edges (`active` / `superseded` / `deferred`)
// and propagate `choice-superseded` onto downstream Findings that relied on a superseded Choice
// (including save-as-new-table pivots where old table bytes never changed).
export function resolveChoiceSupersession(claims: Claim[]): void {
  const choices = claims.filter(c => c.kind === 'choice');
  if (!choices.length) return;
  const findings = claims.filter(c => c.kind === 'finding');
  const order = new Map<Claim, number>(claims.map((c, i) => [c, i]));

  for (const ch of choices) {
    ch.choiceStatus = ch.statement.choiceStatus === 'deferred' ? 'deferred' : 'active';
  }

  const isNewer = (later: Claim, earlier: Claim): boolean => {
    const lt = later.substantiveAt;
    const et = earlier.substantiveAt;
    if (lt !== undefined && et !== undefined && lt !== et) return lt > et;
    return (order.get(later) ?? 0) > (order.get(earlier) ?? 0);
  };

  const supersededByMap = new Map<Claim, Claim>();
  const supersedesMap = new Map<Claim, Set<Claim>>();
  const explicitSupersededPathsByChoice = new Map<Claim, Set<string>>();

  const wouldCycle = (newer: Claim, older: Claim): boolean => {
    let cur: Claim | undefined = newer;
    const seen = new Set<Claim>([older]);
    while (cur) {
      if (seen.has(cur)) return true;
      seen.add(cur);
      cur = supersededByMap.get(cur);
    }
    return false;
  };

  const linkSupersession = (newer: Claim, older: Claim) => {
    if (newer === older || wouldCycle(newer, older)) return;
    const existingSup = supersededByMap.get(older);
    if (!existingSup || isNewer(newer, existingSup)) {
      supersededByMap.set(older, newer);
    }
    const set = supersedesMap.get(newer) ?? new Set<Claim>();
    set.add(older);
    supersedesMap.set(newer, set);
  };

  for (const newer of choices) {
    if (newer.choiceStatus === 'deferred') continue;
    const newerCited = new Set(newer.citedPaths ?? newer.paths);
    const newerAltPaths = new Set((newer.alternatives ?? []).flatMap(a => a.citedPaths));
    const newerSupPaths = new Set((newer.statement.supersededPaths ?? []).filter(p => !newerCited.has(p)));
    const newerTargets = newer.statement.supersedesTargets ?? [];

    if (newerSupPaths.size > 0) {
      explicitSupersededPathsByChoice.set(newer, newerSupPaths);
    }

    for (const older of choices) {
      if (older === newer || older.choiceStatus === 'deferred') continue;
      const olderCited = older.citedPaths ?? older.paths;
      const explicitTargetHit = newerTargets.some(t => matchesExplicitChoiceTarget(t, older));
      const explicitPathHit = olderCited.some(p =>
        [...newerSupPaths].some(sp => pathMatchesRef(p, sp)) && !newerCited.has(p),
      );
      if (explicitTargetHit || explicitPathHit) {
        linkSupersession(newer, older);
        continue;
      }
      if (!isNewer(newer, older)) continue;
      // Alternative-flip: newer active choice selects a different primary path while listing
      // the older choice's primary output as a rejected/superseded alternative.
      const altFlipHit = newerCited.size > 0 && olderCited.some(p => newerAltPaths.has(p) && !newerCited.has(p));
      if (altFlipHit) {
        linkSupersession(newer, older);
        continue;
      }
      // Structured topic/slot replacement: same non-generic choiceSlot with updated decision.
      if (newer.choiceSlot && older.choiceSlot && newer.choiceSlot === older.choiceSlot
          && (newer.text !== older.text || JSON.stringify([...newerCited].sort()) !== JSON.stringify([...olderCited].sort()))) {
        linkSupersession(newer, older);
      }
    }
  }

  for (const [newer, oldSet] of supersedesMap) {
    newer.supersedes = [...oldSet].map(o => o.id);
  }
  for (const [older, newer] of supersededByMap) {
    older.choiceStatus = 'superseded';
    older.supersededBy = newer.id;
    older.statement.choiceStatus = 'superseded';
  }

  // Propagate `choice-superseded` to downstream Findings that relied on a superseded Choice.
  for (const [older, newer] of supersededByMap) {
    const newerCited = new Set(newer.citedPaths ?? newer.paths);
    const supersededPaths = new Set([
      ...(older.citedPaths ?? older.paths),
      ...(newer.statement.supersededPaths ?? []),
    ].filter(p => !newerCited.has(p)));

    for (const finding of findings) {
      if (finding.choiceStatus === 'choice-superseded') continue;
      const fCited = finding.citedPaths ?? finding.paths;
      const citesSupersededPath = fCited.some(p => [...supersededPaths].some(sp => pathMatchesRef(p, sp)));
      const belongsToNewerOutput = finding.line === newer.line && fCited.some(p => newerCited.has(p));
      if (citesSupersededPath && !belongsToNewerOutput) {
        finding.choiceStatus = 'choice-superseded';
        finding.supersededChoiceId = older.id;
        finding.supersededByChoiceId = newer.id;
        continue;
      }
      if (finding.line === older.line && finding.line !== newer.line) {
        if (fCited.length === 0 || (supersededPaths.size === 0 && !fCited.some(p => newerCited.has(p)))) {
          finding.choiceStatus = 'choice-superseded';
          finding.supersededChoiceId = older.id;
          finding.supersededByChoiceId = newer.id;
        }
      }
    }
  }

  // Also propagate explicit `[supersedes: path]` / prose `superseding path` onto Findings
  // even when Round 1 recorded Findings without an explicit earlier Choice bullet.
  for (const [newer, supPaths] of explicitSupersededPathsByChoice) {
    const newerCited = new Set(newer.citedPaths ?? newer.paths);
    for (const finding of findings) {
      if (finding.choiceStatus === 'choice-superseded') continue;
      const fCited = finding.citedPaths ?? finding.paths;
      if (fCited.some(p => [...supPaths].some(sp => pathMatchesRef(p, sp)))
          && !(finding.line === newer.line && fCited.some(p => newerCited.has(p)))) {
        finding.choiceStatus = 'choice-superseded';
        finding.supersededByChoiceId = newer.id;
      }
    }
  }
}
