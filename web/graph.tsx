import { useContext, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { ShellContext } from './shell-services.js';
import { Snapshot } from './snapshot.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { useTerminalTurns } from './terminal-turns.js';
import { withoutGraphMarks } from '../src/timeline-events.js';
import { useNotebookTurns } from './kernel-turns.js';
import { personPrincipal } from '../src/terminal-work.js';
import { buildWorkGraph, foldVersions, type FileKind, type GraphEvent, type GraphNode, type GraphTurn, type WorkGraph as Graph } from '../src/work-graph.js';
import { ancestors, buildWorkLayers, flows, isNotes, lineFiles, shownAs, support, talksOf, type Claim, type Talk, type WorkLayers, type WorkNode } from '../src/work-layers.js';
import { graphUpdates, withActiveTurn, type GraphUpdate } from '../src/graph-updates.js';
import { UpdateStrip } from './graph-updates.js';
import { layoutLayers, outputGroups, readingPositions, type Item, type Scene, type Wire } from '../src/layers-layout.js';
import { durationText } from '../src/conversation-presentation.js';
import type { AgentNow } from './agent-now.js';
import { openInWorkspace } from './canvas.js';
import { kindOf, type ProjectFiles } from './sources.js';
import { Icon, type IconName } from './icons.js';
import { isImeComposing, useImeGuard } from './platform.js';
import { BrandMark, brandOf } from './brand-marks.js';
import { size } from './project.js';
import { AgentMarkdown } from './markdown.js';
import { TerminalOutput } from '@rho-workspace/plugin-console/ui';
import { readPreview, type Preview } from './previews.js';
import { useTurns } from './work-turns.js';
import { clock, span } from './timeline-kinds.js';
import { Timeline, stepCaption, plainTitle, type TimelineChosen, type TimelinePick } from './timeline.js';
import { useEventMarks } from './timeline-events.js';
import { useMeaning } from './meaning.js';
import { ChoiceOptions } from './choices.js';
import type { Holds } from '../src/file-describer.js';
import { resolveQuoteLine } from '../src/graph/hash.js';
import {
  readGraphOverviewServer,
  searchGraphServer,
  useGraphProjection,
  type ServerClaimSummary,
  type ServerGraphOverviewSummary,
  type ServerGraphSearchHit,
} from './use-graph-projection.js';
import { AgentLensDrawer } from './agent-lens-drawer.js';
import './graph.css';
import { Findings } from './graph-findings.js';

// The project's work as one graph read at several levels (src/work-layers.ts). It opens on the
// lines of work: what was asked, what was made and what the notes conclude, each line after the
// lines it builds on. A line opens into its messages, a message into its activities, an activity
// into its recorded steps, and a step shows the record itself. Every level is made of the one
// below it, so a conclusion can be followed to the files it rests on and the steps that made
// them. Every session's whole record is read; what is drawn is what is open.

const excerptAround = (text: string, q: string, max = 96) => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  const idx = q ? clean.toLowerCase().indexOf(q.toLowerCase()) : -1;
  if (idx < 0 || clean.length <= max) return clean.length > max ? clean.slice(0, max - 1).trimEnd() + '…' : clean;
  const start = Math.max(0, idx - Math.floor(max * 0.35));
  const end = Math.min(clean.length, start + max);
  return (start > 0 ? '…' : '') + clean.slice(start, end).trim() + (end < clean.length ? '…' : '');
};
const plural = (n: number, one: string, many = one + 's') => n.toLocaleString() + ' ' + (n === 1 ? one : many);
const levelLabel: Record<WorkNode['level'], string> = { workspace: 'Workspace', line: 'Line of work', talk: 'Conversation', ask: 'Message', activity: 'Activity', step: 'Step' };
const activityIcon: Record<string, IconName> = { look: 'search', cells: 'braces', build: 'code', notes: 'document', answer: 'chat' };
const stepIcon = (node: WorkNode): IconName => node.action === 'say' ? 'chat' : node.action === 'error' ? 'info' : node.action === 'read' ? 'eye' : node.action === 'edit' || node.action === 'write' ? 'pencil'
  : node.action === 'execute' ? 'run' : node.action === 'search' ? 'search' : node.record?.operation === 'kernel.run' ? 'braces' : 'tool';
const workIcon = (node: WorkNode): IconName => node.level === 'line' ? 'workflow' : node.level === 'talk' ? (node.person ? 'code' : node.terminal ? 'monitor' : 'chat') : node.level === 'ask' ? (node.person ? 'code' : node.terminal ? 'monitor' : 'question') : node.level === 'activity' ? activityIcon[node.kind ?? ''] ?? 'tool' : stepIcon(node);
const fileIcon = (category: FileKind): IconName => category === 'figures' ? 'image' : category === 'code' ? 'code' : category === 'notes' ? 'document' : category ? 'table' : 'file';
const fileLabel = (category: FileKind) => ({ data: 'Data', code: 'Script', results: 'Result', figures: 'Figure', notes: 'Note' } as Record<string, string>)[category ?? ''] ?? 'File';
const isPicture = (path: string) => /\.(png|jpe?g|svg)$/i.test(path);
const ended: Record<string, string> = { completed: 'Answered', failed: 'Failed', stopped: 'Stopped', running: 'Working', unknown: 'Outcome unknown' };
// How an ask ended; commands typed in a terminal were not answered.
const askEnd = (node: WorkNode) => node.person ? '' : node.terminal ? (node.state === 'running' ? 'Running' : '') : ended[node.state ?? ''] ?? node.state;
const outcomes: Record<string, string> = { returned: 'Returned', requested: 'Running', failed: 'Failed', rejected: 'Refused', unknown: 'Outcome unknown' };
const grounds: Record<Claim['ground'], string> = { made: '', named: 'No recorded step made the files it names', none: 'Names no file' };
const touchBasisNote = (t: { verb: string; basis: string; source?: string }) => {
  if (t.verb === 'concurrent_changed') return 'changed concurrently in another session';
  if (t.source === 'kernel-runtime') return 'observed in live session';
  if (t.source === 'script-ast') return 'named in script AST';
  if (t.source === 'kernel-static') return 'named in notebook code';
  if (t.basis === 'observed') return 'seen on disk';
  if (t.basis === 'named') return 'named in command';
  return '';
};
// A command's output opens at its end, where its result or error is.
const atEnd = (element: HTMLElement | null) => { if (element) element.scrollTop = element.scrollHeight; };
// The Agent's answer in a sentence or two, as plain text.
const gist = (markdown?: string) => markdown ? markdown.replace(/```[\s\S]*?```/g, ' ').replace(/[#>*_`|]+/g, ' ').replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim().slice(0, 220) : '';
const took = (node: WorkNode) => node.end > node.start ? span(node.end - node.start) : '';
const dayOf = (at: number) => new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
const daysOf = (start: number, end: number) => !start ? '' : dayOf(start) === dayOf(end) ? dayOf(start) : dayOf(start) + ' – ' + (new Date(start).getMonth() === new Date(end).getMonth() && new Date(start).getFullYear() === new Date(end).getFullYear() ? new Date(end).getDate() : dayOf(end));
// A line of work by name. One the notes do not name, held in several conversations, is named
// after the first of them and says how many more there are.
const lineName = (node: WorkNode) => node.level === 'line' && !node.section && (node.conversations?.length ?? 0) > 1 ? `${node.title} and ${node.conversations!.length - 1} more` : node.title;

// What is chosen: a piece of work at any level, one conversation of a line of work, a file as one
// line of work stands to it, or a statement of the notes.
type Target = { kind: 'work'; node: WorkNode } | { kind: 'talk'; talk: Talk } | { kind: 'claim'; claim: Claim } | { kind: 'file'; path: string; line: string };
const talkId = (conversationId: string) => 't:' + conversationId;
function targetOf(layers: WorkLayers, id: string | null): Target | null {
  if (!id) return null;
  const node = layers.nodes.get(id);
  if (node && node.level !== 'talk') return { kind: 'work', node };
  if (id.startsWith('t:')) {
    for (const line of layers.nodes.get(layers.root)!.children) {
      const talk = talksOf(layers, line).find(t => (t.nodeId ?? talkId(t.id)) === id || talkId(t.id) === id);
      if (talk) return { kind: 'talk', talk };
    }
    return node ? { kind: 'work', node } : null;
  }
  const claim = layers.claims.find(c => c.id === id);
  if (claim) return { kind: 'claim', claim };
  const cut = id.indexOf('|');
  return cut > 0 && layers.nodes.has(id.slice(0, cut)) ? { kind: 'file', line: id.slice(0, cut), path: id.slice(cut + 1) } : null;
}

function CardPreview({ client, snapshot, node, shown }: { client: BrowserClient; snapshot: WorkspaceSnapshot; node: GraphNode; shown: boolean }) {
  // A file that changes again is previewed again; until then the card keeps what it read.
  const version = node.resource?.id + '@' + node.resource?.version;
  const [read, setRead] = useState<{ version: string; preview: Preview } | null>(null);
  const preview = read?.preview ?? null;
  useEffect(() => {
    if (!shown || !node.resource || read?.version === version) return;
    let live = true;
    readPreview(client, snapshot, { path: node.path!, bytes: node.bytes, modifiedAt: node.modifiedAt, resource: node.resource ? { ...node.resource, kind: snapshot.resources.find(r => r.id === node.resource!.id)?.kind ?? 'file' } : undefined }).then(value => { if (live) setRead({ version, preview: value }); });
    return () => { live = false; };
  }, [shown, version]);
  if (!preview) return <span className="graph-preview loading" aria-hidden="true" />;
  if (preview.kind === 'image') return <span className="graph-preview image"><img src={preview.url} alt="" /></span>;
  return <span className="graph-preview none">{preview.kind === 'table' ? plural(preview.total, 'row') + ' × ' + plural(preview.width, 'column') : preview.note}</span>;
}

interface View { x: number; y: number; k: number }
const zoomLimits = { min: 0.2, max: 2 };
// Below this zoom a card's text is too small to read; the graph opens no smaller than this.
const readable = 0.76;
// An open line frame spans 4 columns; allow fitting it horizontally down to this readable scale.
const frameReadable = 0.54;
// A graph too tall for one screen opens across the page from its top down to this zoom.
const pageAt = 0.66;
// The whole graph is shown at once down to this zoom, where a card is still its name.
const wholeAt = 0.3;

interface SearchMatch {
  id: string;
  revealId: string;
  kind: 'line' | 'talk' | 'ask' | 'activity' | 'step' | 'file' | 'claim';
  title: string;
  snippet: string;
  lineTitle?: string;
}

const searchKindLabel: Record<SearchMatch['kind'], string> = {
  line: 'Line',
  talk: 'Talk',
  ask: 'Message',
  activity: 'Activity',
  step: 'Step',
  file: 'File',
  claim: 'Claim',
};

export function WorkGraph({ initialResource, onReview, client, snapshot, files, agentNow, following, principalId, notesText = '', onFollow, onStopFollowing, onStudio, workspace, onAgent }: {
  initialResource?: {id:string;version:string}|null; client: BrowserClient; snapshot: WorkspaceSnapshot; files: ProjectFiles; agentNow: AgentNow | null; following: boolean; principalId?: string;
  onReview?: (id: string) => void;
  // The project notes as they stand: what each line of work concludes.
  notesText?: string;
  onFollow: () => void; onStopFollowing: () => void; onStudio: (compositionId: string, viewId?: string) => void; workspace: () => string;
  onAbout: (pluginId: string) => void; onAgent: (conversationId?: string) => void;
}) {
  const serverProj = useGraphProjection(client, snapshot, !!agentNow?.running);
  const useFallback = !serverProj.supported;
  const fallbackSnapshot = useMemo(() => (useFallback ? snapshot : { ...snapshot, conversations: [] }), [useFallback, snapshot]);
  const { turns: messages, sessions, read, problem, loading: fallbackLoading, omitted } = useTurns(client, fallbackSnapshot, undefined, useFallback);
  // With what was typed in the project's terminals (fallback path for narrowed paired links without project.graph.read).
  const terminalTurns = useTerminalTurns(client, fallbackSnapshot, messages);
  const notebook = useNotebookTurns(client, fallbackSnapshot, terminalTurns);
  const recorded = serverProj.supported ? serverProj.turns : notebook.turns;
  const turns = useMemo(() => withActiveTurn(recorded, agentNow?.activeTurn), [recorded, agentNow?.activeTurn]);
  const loading = serverProj.supported ? serverProj.loading : fallbackLoading;
  const nbLoading = serverProj.supported ? false : notebook.loading;
  const { marks: allMarks } = useEventMarks(client, snapshot, turns);
  const marks = useMemo(() => withoutGraphMarks(allMarks, turns), [allMarks, turns]);
  const graphProblem = serverProj.supported ? serverProj.problem : (problem || notebook.problem);
  const issues = serverProj.observationIssues;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => { if (!agentNow?.running) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [agentNow?.running]);
  const graphFiles = useMemo(() => (serverProj.supported && serverProj.files.length ? serverProj.files : files.files.map(f => ({ path: f.path, bytes: f.bytes, modifiedAt: f.modifiedAt, category: f.category }))), [serverProj.supported, serverProj.files, files.files]);
  const effectiveNotes = serverProj.supported && serverProj.revision ? serverProj.notesText : (notesText || serverProj.notesText);
  // The behaviour graph: every recorded action and file version. The levels are built on it.
  const process = useMemo(() => foldVersions(buildWorkGraph({
    turns,
    files: graphFiles,
    project: snapshot.project,
    kindOf,
    ...(serverProj.supported ? { cells: serverProj.cells, scriptAst: serverProj.scriptAst } : {}),
    now: agentNow?.running ? now : Date.now(),
  })), [turns, graphFiles, snapshot.project, serverProj.supported, serverProj.revision, agentNow?.running ? now : 0]);
  const meaning = useMeaning(client, snapshot, process, graphFiles, effectiveNotes, turns, !serverProj.supported);
  const layers = useMemo(() => {
    const built = buildWorkLayers({
      turns,
      graph: process,
      project: snapshot.project,
      meanings: meaning.meanings,
      traces: meaning.traces,
      projectFiles: graphFiles,
      ...(serverProj.supported ? { scriptAst: serverProj.scriptAst } : {}),
      now: agentNow?.running ? now : Date.now(),
    });
    // Overlay persistent server claim ledger IDs, resolved paths, substantive timestamps,
    // staleness, and changedByStep attribution so browser & Agent observe the exact same claim state.
    if (serverProj.supported && serverProj.claims.length > 0) {
      const usedServer = new Set<string>();
      const matchServer = (c: Claim): ServerClaimSummary | undefined => {
        const direct = serverProj.claimsById.get(c.id);
        if (direct && !usedServer.has(direct.id)) { usedServer.add(direct.id); return direct; }
        const fuzzy = serverProj.claims.find(s =>
          !usedServer.has(s.id)
          && s.lineId === c.line
          && s.kind === c.kind
          && ((c.quote?.exact && s.quote?.exact && s.quote.exact === c.quote.exact) || s.text === c.text),
        );
        if (fuzzy) usedServer.add(fuzzy.id);
        return fuzzy;
      };
      for (const c of built.claims) {
        const srv = matchServer(c);
        if (!srv) continue;
        c.id = srv.id;
        c.ground = srv.ground;
        c.consistency = srv.consistency;
        if (Array.isArray(srv.paths) && srv.paths.length > 0) c.paths = [...srv.paths];
        if (srv.writtenStepId && !c.written) c.written = srv.writtenStepId;
        const subMs = srv.substantiveAt ? Date.parse(srv.substantiveAt) : NaN;
        if (Number.isFinite(subMs)) c.substantiveAt = subMs;
        const knownPaths = [...c.paths, ...(srv.consistency?.inputs ?? [])];
        if (!c.trace) {
          c.trace = {
            written: null,
            ...(Number.isFinite(subMs) ? { substantiveAt: subMs } : {}),
            files: knownPaths.map(p => ({ path: p, kept: null, later: false })),
          };
        } else {
          if (Number.isFinite(subMs)) c.trace.substantiveAt = subMs;
          for (const p of knownPaths) {
            if (!c.trace.files.some(x => x.path === p)) c.trace.files.push({ path: p, kept: null, later: false });
          }
        }
        // Reset stale flags to server ledger truth, then apply exact staleFiles & changedByStep
        for (const tf of c.trace.files) {
          tf.later = false;
          const versions = srv.fileVersions?.find(f => f.path === tf.path);
          tf.boundSha256 = versions?.boundSha256 ?? null;
          tf.currentSha256 = versions?.currentSha256 ?? null;
          delete tf.changedByStep;
        }
        for (const sf of srv.staleFiles ?? []) {
          let tf = c.trace.files.find(x => x.path === sf.path);
          if (!tf) {
            tf = { path: sf.path, kept: null, later: sf.reason };
            c.trace.files.push(tf);
          }
          tf.later = sf.reason;
          if (sf.changedByStep) tf.changedByStep = sf.changedByStep;
        }
      }
    }
    return built;
  }, [turns, process, graphFiles, meaning.meanings, meaning.traces, serverProj.supported, serverProj.revision, serverProj.claims, serverProj.claimsById]);
  const lines = layers.nodes.get(layers.root)!.children.map(id => layers.nodes.get(id)!);
  const [showMap, setShowMap] = useState(!!initialResource || following || !!agentNow?.running);
  const updates = useMemo(() => graphUpdates(layers), [layers]);
  const [readLine, setReadLine] = useState('');
  const [readClaim, setReadClaim] = useState('');
  const hasFindings = layers.claims.some(c => layers.nodes.get(c.line)?.parent === layers.root);
  // A first note arriving must not replace the map the person is watching.
  const reading = hasFindings && !showMap;
  useEffect(() => { if (!hasFindings && agentNow?.running) setShowMap(true); }, [hasFindings, agentNow?.running]);
  const staleClaims = useMemo(() => layers.claims.filter(c => !!c.trace?.files.some(f => f.later)), [layers]);
  const openTodos = useMemo(() => {
    const out: Array<{ lineId: string; lineTitle: string; text: string }> = [];
    for (const l of lines) {
      for (const s of l.section?.statements ?? []) {
        if (s.kind === 'todo' && !s.done) out.push({ lineId: l.id, lineTitle: lineName(l), text: s.text });
      }
    }
    return out;
  }, [lines]);

  // What is open. A project with one line of work opens on it; otherwise on the lines.
  const storeKey = 'rho.graph.open.v1.' + snapshot.project.id;
  const stored = useRef(false);
  const [open, setOpen] = useState<Set<string>>(() => { try { const kept = sessionStorage.getItem(storeKey); if (kept) { stored.current = true; return new Set(JSON.parse(kept) as string[]); } } catch { /* this page only */ } return new Set(); });
  useEffect(() => { if (stored.current) try { sessionStorage.setItem(storeKey, JSON.stringify([...open])); } catch { /* this page only */ } }, [open]);
  const quietLines = useMemo(() => lines.filter(l => l.quiet && !l.running), [lines]);
  const visibleLines = lines.filter(l => !l.quiet || l.running);
  const [includeQuiet, setShowQuiet] = useState(false);
  const showQuiet = includeQuiet || visibleLines.length === 0;
  const tlStoreKey = 'rho.graph.timeline.v1.' + snapshot.project.id;
  const [timelineOpen, setTimelineOpen] = useState<boolean>(() => {
    try { return sessionStorage.getItem(tlStoreKey) === 'open'; } catch { return false; }
  });
  const toggleTimeline = () => setTimelineOpen(prev => {
    const next = !prev;
    try { sessionStorage.setItem(tlStoreKey, next ? 'open' : 'closed'); } catch { /* ignore */ }
    return next;
  });
  const [followReplay, setFollowReplay] = useState(true);
  const only = visibleLines.length === 1 && lines.length <= 3 ? visibleLines[0].id : lines.length === 1 ? lines[0]!.id : null;
  useEffect(() => {
    if (!only || stored.current || loading || nbLoading) return;
    const opened = new Set([only]);
    const asks: WorkNode[] = [];
    for (const id of layers.nodes.get(only)?.children ?? []) {
      const child = layers.nodes.get(id)!;
      if (child.level === 'talk') { opened.add(id); asks.push(...child.children.map(a => layers.nodes.get(a)!)); }
      else asks.push(child);
    }
    if (asks.length === 1 && !asks[0].person && !asks[0].terminal) opened.add(asks[0].id);
    setOpen(opened);
  }, [only, loading, nbLoading]);

  const newest = useCallback((path: string) => [...(layers.artifacts.get(path)?.nodes ?? [])].reverse().find(n => n.resource) ?? layers.artifacts.get(path)?.nodes.at(-1), [layers]);
  const canvas = useRef<HTMLDivElement>(null);
  const [canvasWidth, setCanvasWidth] = useState(1040);
  useLayoutEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const measure = () => { if (el.clientWidth > 0) setCanvasWidth(el.clientWidth); };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, [loading, reading]);
  const wrapWidth = Math.max(760, Math.min(1260, Math.round(canvasWidth * 1.12)));
  const scene = useMemo(() => layoutLayers(layers, open, { figure: path => isPicture(path) && !!newest(path)?.resource, wrap: wrapWidth, quiet: showQuiet }), [layers, open, newest, wrapWidth, showQuiet]);
  const positions = useMemo(() => readingPositions(scene, canvasWidth), [scene, canvasWidth]);
  const items = useMemo(() => new Map(scene.items.map(i => [i.id, i])), [scene]);
  const flowPorts = useMemo(() => {
    const ins = new Set<string>(), outs = new Set<string>();
    for (const w of scene.wires) if (w.kind === 'flow') { outs.add(w.from); ins.add(w.to); }
    return { ins, outs };
  }, [scene]);
  const agentOf = (conversationId: string) => process.turns.find(t => t.conversationId === conversationId)?.agent;
  const [hovered, setHovered] = useState<string | null>(null);

  // Choosing something shows what it stands on and what stands on it; everything else steps back.
  const [selected, setSelected] = useState<string | null>(null);
  const target = useMemo(() => targetOf(layers, selected), [layers, selected]);
  const focus = useMemo(() => {
    if (!target || (target.kind === 'work' && target.node.level === 'workspace')) return null;
    const on = new Set<string>(), paths = new Set<string>(), work = new Set<string>();
    if (target.kind === 'claim') {
      const behind = support(layers, target.claim.paths);
      on.add(target.claim.id); for (const p of behind.paths) paths.add(p); for (const w of behind.work) work.add(w);
      if (target.claim.written) work.add(target.claim.written);
    } else if (target.kind === 'talk') {
      on.add(target.talk.line);
      if (target.talk.nodeId) on.add(target.talk.nodeId);
      for (const ask of target.talk.asks) { work.add(ask.id); for (const t of layers.touches) if (ancestors(layers, t.work).includes(ask.id)) paths.add(t.path); }
    } else if (target.kind === 'file') {
      paths.add(target.path);
      for (const t of layers.touches) if (t.path === target.path) work.add(t.work);
      for (const c of layers.claims) if (c.paths.includes(target.path)) on.add(c.id);
    } else {
      const id = target.node.id;
      for (const item of scene.items) if (items.has(item.ref) && ancestors(layers, item.ref).includes(id)) on.add(item.id);
      for (const t of layers.touches) if (ancestors(layers, t.work).includes(id)) paths.add(t.path);
      on.add(id);
      for (const flow of flows(layers)) if (flow.from === id || flow.to === id) { on.add(flow.from); on.add(flow.to); }
    }
    for (const w of work) on.add(shownAs(layers, w, open));
    for (const item of scene.items) if ((item.kind === 'file' && paths.has(item.ref)) || (item.kind === 'bundle' && item.paths!.some(p => paths.has(p)))) on.add(item.id);
    // A closed line stands for the statements and files inside it.
    for (const c of layers.claims) if (on.has(c.id) && !open.has(c.line)) on.add(c.line);
    return on;
  }, [target, layers, scene, open]);
  // The same choice on the timeline: the messages it stands for, and when, for an activity or a step.
  const chosen = useMemo((): TimelineChosen | null => {
    if (!target) return null;
    const turns = new Set<string>(), add = (work: string) => { const ask = ancestors(layers, work).map(id => layers.nodes.get(id)!).find(n => n.level === 'ask'); if (ask?.turn) turns.add(ask.turn); };
    if (target.kind === 'talk') for (const ask of target.talk.asks) add(ask.id);
    else if (target.kind === 'file') { for (const t of layers.touches) if (t.path === target.path) add(t.work); }
    else if (target.kind === 'claim') { for (const w of support(layers, target.claim.paths).work) add(w); if (target.claim.written) add(target.claim.written); }
    else if (target.node.level === 'line') for (const t of talksOf(layers, target.node.id)) for (const a of t.asks) add(a.id);
    else if (target.node.level !== 'workspace') add(target.node.id);
    const node = target.kind === 'work' ? target.node : null;
    return { turns, span: node && (node.level === 'activity' || node.level === 'step') ? { start: node.start, end: node.end } : null };
  }, [target, layers]);
  const [query, setQuery] = useState('');
  const [searchFocused, setSearchFocused] = useState(false);
  const [searchCursor, setSearchCursor] = useState(0);
  const [serverHits, setServerHits] = useState<{ query: string; hits: ServerGraphSearchHit[] } | null>(null);
  const searchWrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const q = query.trim();
    setSearchCursor(0);
    if (!q || !serverProj.graphReadSupported) { setServerHits(null); return; }
    let alive = true;
    const timer = setTimeout(() => {
      searchGraphServer(client, snapshot.project.id, q, 30)
        .then(res => { if (alive) setServerHits({ query: q, hits: res.hits }); })
        .catch(() => { if (alive) setServerHits(null); });
    }, 110);
    return () => { alive = false; clearTimeout(timer); };
  }, [query, client, snapshot.project.id, serverProj.graphReadSupported, serverProj.revision]);

  useEffect(() => {
    if (!searchFocused) return;
    const onDown = (e: MouseEvent) => {
      if (searchWrapRef.current && !searchWrapRef.current.contains(e.target as Node)) setSearchFocused(false);
    };
    document.addEventListener('pointerdown', onDown);
    return () => document.removeEventListener('pointerdown', onDown);
  }, [searchFocused]);

  const found = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return null;
    const has = (...texts: Array<string | undefined | null>) => texts.some(t => t?.toLowerCase().includes(q));
    const shown = new Set<string>();
    const matches: SearchMatch[] = [];
    const seenReveal = new Set<string>();
    const lineTitleOf = (id?: string | null) => {
      if (!id) return undefined;
      const anc = ancestors(layers, id).find(a => layers.nodes.get(a)?.level === 'line');
      return anc ? lineName(layers.nodes.get(anc)!) : undefined;
    };
    const fileRevealOf = (filePath: string) => {
      const owner = lines.find(l => {
        const lf = lineFiles(layers, l.id);
        return lf.made.some(f => f.path === filePath) || lf.used.some(f => f.path === filePath);
      }) ?? lines.find(l => layers.claims.some(c => c.line === l.id && c.paths.includes(filePath)));
      return owner ? owner.id + '|' + filePath : null;
    };
    const pushMatch = (m: SearchMatch) => {
      if (seenReveal.has(m.revealId)) return;
      seenReveal.add(m.revealId);
      matches.push(m);
    };

    // 1. Prefer server MiniSearch + FTS5 ranked hits (CJK bigrams, code tokens, command output!)
    if (serverHits && serverHits.query.toLowerCase() === q) {
      for (const h of serverHits.hits) {
        if (h.kind === 'file') {
          const revealId = fileRevealOf(h.path ?? h.id);
          if (!revealId) continue;
          const lid = revealId.slice(0, revealId.indexOf('|'));
          shown.add(open.has(lid) ? revealId : lid);
          pushMatch({ id: h.id, revealId, kind: 'file', title: h.path ?? h.title, snippet: h.snippet, lineTitle: lineName(layers.nodes.get(lid)!) });
        } else if (h.kind === 'claim') {
          const claim = layers.claims.find(c => c.id === h.id);
          if (!claim) continue;
          shown.add(open.has(claim.line) ? claim.id : claim.line);
          pushMatch({ id: claim.id, revealId: claim.id, kind: 'claim', title: claim.text, snippet: claim.paths.join(', '), lineTitle: lineName(layers.nodes.get(claim.line)!) });
        } else if (layers.nodes.has(h.id)) {
          const node = layers.nodes.get(h.id)!;
          shown.add(shownAs(layers, node.id, open));
          pushMatch({ id: node.id, revealId: node.id, kind: h.kind, title: node.level === 'line' ? lineName(node) : node.title, snippet: excerptAround(h.snippet, q, 92), lineTitle: node.level === 'line' ? undefined : lineTitleOf(node.id) });
        }
      }
    }

    // 2. Instant local fallback / supplement across all claims, nodes, command outputs, and files
    for (const c of layers.claims) {
      if (has(c.text, ...c.paths)) {
        shown.add(open.has(c.line) ? c.id : c.line);
        pushMatch({ id: c.id, revealId: c.id, kind: 'claim', title: c.text, snippet: c.paths.join(', '), lineTitle: lineName(layers.nodes.get(c.line)!) });
      }
    }
    for (const node of layers.nodes.values()) {
      if (node.level === 'workspace') continue;
      if (has(node.title, node.said, node.text, node.answer, node.record?.detail, node.record?.text, node.run?.command, node.run?.output?.text, node.record?.output?.text)) {
        shown.add(shownAs(layers, node.id, open));
        const snipSource = node.run?.output?.text && node.run.output.text.toLowerCase().includes(q)
          ? node.run.output.text
          : node.record?.output?.text && node.record.output.text.toLowerCase().includes(q)
            ? node.record.output.text
            : node.said || node.record?.detail || node.run?.command || '';
        pushMatch({ id: node.id, revealId: node.id, kind: node.level, title: node.level === 'line' ? lineName(node) : node.title, snippet: excerptAround(snipSource, q, 92), lineTitle: node.level === 'line' ? undefined : lineTitleOf(node.id) });
      }
    }
    for (const item of scene.items) {
      if (item.kind === 'file' && has(item.ref)) {
        shown.add(item.id);
        pushMatch({ id: item.ref, revealId: item.id, kind: 'file', title: item.ref, snippet: fileLabel(layers.artifacts.get(item.ref)?.category ?? kindOf(item.ref)), lineTitle: lineName(layers.nodes.get(item.line)!) });
      } else if (item.kind === 'bundle' && has(...item.paths!)) {
        shown.add(item.id);
      }
    }
    for (const t of layers.touches) if (has(t.path)) {
      shown.add(shownAs(layers, t.work, open));
      const revealId = fileRevealOf(t.path);
      if (revealId) {
        const lid = revealId.slice(0, revealId.indexOf('|'));
        shown.add(open.has(lid) ? revealId : lid);
        pushMatch({ id: t.path, revealId, kind: 'file', title: t.path, snippet: t.verb, lineTitle: lineName(layers.nodes.get(lid)!) });
      }
    }
    return { shown, raw: matches.map(m => m.revealId), matches };
  }, [query, serverHits, layers, lines, scene, open]);

  // Toolbar popovers: Stale claims, Open to-dos, and symmetric Agent view (server topology).
  const searchIme = useImeGuard();
  const [drawer, setDrawer] = useState<'stale' | 'todos' | 'agent' | null>(null);
  const [agentOverview, setAgentOverview] = useState<ServerGraphOverviewSummary | null>(null);
  const [copiedTopo, setCopiedTopo] = useState(false);
  const toolsPopoverRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!drawer) return;
    const onDown = (e: MouseEvent) => {
      if (toolsPopoverRef.current && !toolsPopoverRef.current.contains(e.target as Node)) setDrawer(null);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape' && !isImeComposing(e)) setDrawer(null); };
    document.addEventListener('pointerdown', onDown);
    document.addEventListener('keydown', onKey);
    return () => { document.removeEventListener('pointerdown', onDown); document.removeEventListener('keydown', onKey); };
  }, [drawer]);
  useEffect(() => {
    if (drawer !== 'agent' || !serverProj.graphReadSupported) return;
    let alive = true;
    readGraphOverviewServer(client, snapshot.project.id)
      .then(res => { if (alive) setAgentOverview(res); })
      .catch(() => {});
    return () => { alive = false; };
  }, [drawer, client, snapshot.project.id, serverProj.graphReadSupported, serverProj.revision]);

  // Replay: the graph as it stood at a moment of the work. Null is now.
  const [cursor, setCursor] = useState<number | null>(null), [playing, setPlaying] = useState(false), [speed, setSpeed] = useState(1);
  const preReplayOpenRef = useRef<Set<string> | null>(null);
  const lastReplayLineRef = useRef<string | null>(null);
  const [detail, setDetail] = useState<boolean | null>(null);
  const [jumpId, setJumpId] = useState<string | null>(null);
  const useUpdates = updates.length > 0 && (detail === null
    ? updates.some(u => u.kind !== 'Question' && u.kind !== 'Reply') : !detail);
  const stops = useUpdates ? updates : process.events;
  const exact = cursor === null ? -1 : updates.findIndex(u => u.id === jumpId && u.at === cursor);
  const liveIndex = agentNow?.running ? updates.findLastIndex(u => layers.nodes.get(u.id)?.conversationId === agentNow.conversationId) : -1;
  const updateIndex = cursor === null ? (liveIndex >= 0 ? liveIndex : updates.length - 1) : exact >= 0 ? exact : updates.findLastIndex(u => u.at <= cursor);
  const update = updates[updateIndex];
  const stop = update && update.at === cursor && (useUpdates || exact >= 0) ? update : null;
  function jumpTo(u: GraphUpdate | null) {
    setPlaying(false); setSelected(null); setJumpId(u?.id ?? null); setCursor(u?.at ?? null);
    if (u && layers.nodes.get(u.line)?.quiet) setShowQuiet(true);
    touched.current = !!u;
  }
  const processNodes = useMemo(() => new Map(process.nodes.map(n => [n.id, n])), [process]);
  const eventWork = useCallback((e: GraphEvent) => { const id = 's:' + e.turn + ':' + e.key; return layers.nodes.has(id) ? id : layers.nodes.has('a:' + e.turn) ? 'a:' + e.turn : null; }, [layers]);
  const current = cursor === null ? null : [...process.events].reverse().find(e => e.at <= cursor) ?? null;

  // Map every event to its owning line so Replay can show live progress inside collapsed nodes too.
  const eventsByLine = useMemo(() => {
    const map = new Map<string, number[]>();
    for (const ev of process.events) {
      const w = eventWork(ev);
      if (!w) continue;
      const lid = ancestors(layers, w).find(id => layers.nodes.get(id)?.level === 'line');
      if (!lid) continue;
      const arr = map.get(lid);
      if (arr) arr.push(ev.at);
      else map.set(lid, [ev.at]);
    }
    return map;
  }, [process.events, eventWork, layers]);

  const replayInfo = useMemo(() => {
    if ((!current && !stop) || cursor === null) return null;
    const workId = stop?.id ?? eventWork(current!);
    const lineId = workId ? ancestors(layers, workId).find(id => layers.nodes.get(id)?.level === 'line') ?? null : null;
    const activeItemId = workId ? shownAs(layers, workId, open) : lineId;
    const touchedPath = stop ? null : processNodes.get(current!.node)?.path ?? null;
    const isFailed = stop ? !!layers.nodes.get(stop.id)?.failed && stop.kind !== 'Question' : ['failed','rejected','unknown'].includes(current!.outcome ?? '');
    const caption = stop ? stop.kind + ' · ' + stop.text.slice(0, 140) : stepCaption(current!, processNodes);
    const lineTimes = lineId ? eventsByLine.get(lineId) ?? [] : [];
    const lineDone = lineTimes.filter(t => t <= cursor).length;
    return {
      workId, lineId, activeItemId, touchedPath, isFailed, caption,
      action: stop?.kind ?? current!.action,
      at: stop?.at ?? current!.at,
      lineDone, lineTotal: Math.max(1, lineTimes.length),
    };
  }, [current, cursor, eventWork, layers, open, processNodes, eventsByLine, stop]);

  // A new stream snapshot should not keep postponing the playback timer.
  // Several messages can share a clock tick. Keep the record's order within it.
  const nextUpdate = useUpdates ? updates[cursor === null ? 0 : updateIndex + 1] : undefined;
  const nextAt = useUpdates ? nextUpdate?.at : cursor === null ? stops[0]?.at : stops.find(e => e.at > cursor)?.at;
  const delay = useUpdates ? Math.min(7200, 2100 + (stop?.text.length ?? 0) * 20)
    : Math.min(820, Math.max(260, 15000 / Math.max(1, stops.length)));
  useEffect(() => {
    if (!playing) return;
    if (nextAt === undefined) { setPlaying(false); if (!useUpdates) setCursor(null); return; }
    const timer = setTimeout(() => { setJumpId(nextUpdate?.id ?? null); setCursor(nextAt); }, cursor === null ? 0 : (delay + (replayInfo?.isFailed ? 520 : 0)) / speed);
    return () => clearTimeout(timer);
  }, [playing, cursor, nextAt, nextUpdate?.id, delay, useUpdates, speed, replayInfo?.isFailed]);

  // Save pre-replay open state on enter; cleanly restore it when exiting Replay back to Now.
  useEffect(() => {
    if (cursor !== null) {
      if (preReplayOpenRef.current === null) preReplayOpenRef.current = new Set(open);
    } else if (preReplayOpenRef.current !== null) {
      const restore = preReplayOpenRef.current;
      preReplayOpenRef.current = null;
      lastReplayLineRef.current = null;
      setOpen(restore);
    }
  }, [cursor !== null]);

  // When Follow Steps is ON during Replay, auto-open the active Line/Activity so the person watches
  // each real step & edge fire in place instead of staring at frozen collapsed cards.
  useEffect(() => {
    if (cursor === null || !followReplay || !replayInfo?.workId || !replayInfo.lineId) return;
    const lineNode = layers.nodes.get(replayInfo.lineId);
    if (lineNode?.quiet && !lineNode.running && !showQuiet) setShowQuiet(true);
    const needed = ancestors(layers, replayInfo.workId).filter(id => {
      const lv = layers.nodes.get(id)?.level;
      return lv === 'line' || lv === 'talk' || lv === 'ask' || lv === 'activity';
    });
    const nextKey = needed.join('|');
    const curKey = [...open].filter(id => needed.includes(id)).join('|');
    const otherOpen = [...open].some(id => layers.nodes.get(id)?.level === 'line' && id !== replayInfo.lineId);
    if (nextKey !== curKey || otherOpen) {
      anchor.current = null;
      setOpen(new Set(needed));
    }
  }, [cursor, followReplay, replayInfo?.workId, replayInfo?.lineId, showQuiet, layers]);

  const stepReplay = (dir: -1 | 1) => {
    if (useUpdates) {
      if (cursor === null && dir === 1) return;
      const prev = update && cursor !== null && update.at < cursor ? updateIndex : updateIndex - 1;
      const index = cursor === null ? updates.length - 1 : dir === 1 ? updateIndex + 1 : prev;
      if (index >= 0) jumpTo(updates[index] ?? null);
      return;
    }
    setPlaying(false);
    setSelected(null); setJumpId(null);
    const events = stops;
    if (!events.length) return;
    if (dir === -1) {
      touched.current = true;
      if (cursor === null) { setCursor(events[events.length - 1]!.at); return; }
      const prev = [...events].reverse().find(e => e.at < cursor);
      if (prev) setCursor(prev.at);
    } else {
      if (cursor === null) return;
      const next = events.find(e => e.at > cursor);
      if (!next) touched.current = false;
      setCursor(next ? next.at : null);
    }
  };

  const firstTouch = useMemo(() => { const at = new Map<string, number>(); for (const t of layers.touches) at.set(t.path, Math.min(at.get(t.path) ?? Infinity, t.at)); return at; }, [layers]);
  const later = (item: Item) => {
    if (cursor === null) return false;
    if (replayInfo?.activeItemId === item.id || replayInfo?.lineId === item.id) return false;
    if (replayInfo?.workId && ancestors(layers, replayInfo.workId).includes(item.ref)) return false;
    if (replayInfo?.touchedPath && replayInfo.lineId === item.line && (item.ref === replayInfo.touchedPath || item.paths?.includes(replayInfo.touchedPath))) return false;
    return item.kind === 'bundle' ? Math.min(...item.paths!.map(p => firstTouch.get(p) ?? 0)) > cursor : item.kind === 'file' ? (firstTouch.get(item.ref) ?? 0) > cursor : item.kind === 'claim' ? (layers.claims.find(c => c.id === item.ref)?.trace?.written?.at ?? 0) > cursor : (layers.nodes.get(item.ref)?.start ?? 0) > cursor;
  };

  // Where the Agent is: the step of the record it is on, drawn on the deepest node open for it.
  const workOf = (node: GraphNode | undefined, turn?: string) => {
    if (!node) return null;
    if (node.kind === 'question') return 'a:' + node.turn;
    const mine = [...node.events].reverse().filter(e => !turn || e.turn === turn);
    const event = mine.find(e => e.action === 'read' || e.action === 'edit' || e.action === 'write' || e.action === 'run') ?? mine[0] ?? node.events.at(-1);
    return event ? eventWork(event) : null;
  };
  const liveTurn = process.turns.find(t => t.running)?.id;
  const live = cursor === null && agentNow?.running && process.live ? { ...process.live, work: workOf(processNodes.get(process.live.node), liveTurn) } : null;
  const liveItem = live?.work ? shownAs(layers, live.work, open) : null;
  const waiting = process.nodes.find(n => n.waiting);
  const waitingWork = waiting ? workOf(waiting, liveTurn) : null;

  // Pan and zoom: dragging the background or scrolling moves; pinching or ⌘/Ctrl-scrolling zooms.
  const [view, setView] = useState<View>({ x: 40, y: 40, k: 1 }), [gliding, setGliding] = useState(false);
  const viewNow = useRef(view); viewNow.current = view;
  const touched = useRef(false);
  const glide = (next: View) => { setGliding(true); setView(next); setTimeout(() => setGliding(false), 380); };
  const fit = useCallback((animate = true) => {
    const box = canvas.current?.getBoundingClientRect();
    if (!box || !scene.width) return;
    // Leave generous top clearance (56px for focus/replay pills) and bottom clearance (80px for Zoom/Legend).
    const padX = 56, padTop = 56, padBottom = 80;
    const whole = Math.max(zoomLimits.min, Math.min(1, (box.width - padX) / scene.width, (box.height - padTop - padBottom) / scene.height));
    const across = Math.max(zoomLimits.min, Math.min(1, (box.width - padX) / scene.width));
    const next = whole < 0.48 && across >= pageAt
      ? { k: across, x: Math.max(28, (box.width - scene.width * across) / 2), y: padTop }
      : { k: whole, x: Math.max(28, (box.width - scene.width * whole) / 2), y: Math.max(padTop, padTop + (box.height - padTop - padBottom - scene.height * whole) / 2) };
    if (animate) glide(next); else setView(next);
  }, [scene]);
  // One thing brought into view: whole when it fits at a readable size, else from its top left.
  const bring = (id: string, animate = true) => {
    const p = items.get(id), box = canvas.current?.getBoundingClientRect();
    if (!p || !box) return;
    const isFrame = p.kind === 'frame';
    const minK = isFrame ? frameReadable : readable;
    const padX = isFrame ? 48 : 80, padTop = 56, padBottom = 84;
    const fitW = (box.width - padX) / p.width, fitH = (box.height - padTop - padBottom) / p.height;
    const k = isFrame
      ? Math.max(minK, Math.min(1, fitW, fitH))
      : Math.max(minK, Math.min(1, viewNow.current.k, fitW, fitH));
    const wide = p.width * k <= box.width - 36, tall = p.height * k <= box.height - padTop - padBottom;
    const next = {
      k,
      x: wide ? (box.width - p.width * k) / 2 - p.x * k : 24 - p.x * k,
      y: tall ? padTop + (box.height - padTop - padBottom - p.height * k) / 2 - p.y * k : padTop - p.y * k,
    };
    if (animate) glide(next); else setView(next);
  };
  // The page opens on the whole graph when that leaves it readable. A graph that is too tall for
  // that but fits across the page, or nearly, opens across it from the top instead, like a page:
  // its names can be read, and the rest is a scroll away. Only one too wide for that as well opens
  // small, as names. Until the person moves, opens or chooses something, sessions that are read
  // later bring it into view again.
  const shape = scene.items.filter(i => i.kind === 'line' || i.kind === 'frame').map(i => `${i.id}:${i.kind}`).join('|') + `@${Math.round(scene.width)}x${Math.round(scene.height)}`;
  useLayoutEffect(() => {
    if (touched.current || cursor !== null || !scene.items.length || loading) return;
    const box = canvas.current?.getBoundingClientRect();
    if (!box) return;
    const readingPosition = positions.get('Work');
    if (readingPosition) { setView(readingPosition); return; }
    const padX = 56, padTop = 56, padBottom = 80;
    const whole = Math.min(1, (box.width - padX) / scene.width, (box.height - padTop - padBottom) / scene.height);
    const across = Math.min(1, (box.width - padX) / scene.width);
    if (whole < 0.85 && across >= pageAt) { setView({ k: across, x: Math.max(28, (box.width - scene.width * across) / 2), y: padTop }); return; }
    if (whole >= wholeAt) fit(false); else { const k = Math.max(wholeAt, Math.min(1, (box.width - padX) / scene.width)); setView({ k, x: Math.max(28, (box.width - scene.width * k) / 2), y: padTop }); }
  }, [shape, loading, canvasWidth, reading]);
  // What is chosen stays on screen when its details open beside the canvas and narrow it.
  useEffect(() => {
    if (!selected) return;
    touched.current = true;
    const p = items.get(selected), box = canvas.current?.getBoundingClientRect(), v = viewNow.current;
    if (!p || !box || seeking) return;
    const left = p.x * v.k + v.x, top = p.y * v.k + v.y, w = p.width * v.k, h = p.height * v.k;
    const dx = w > box.width - 48 || left < 24 ? 24 - left : left + w > box.width - 24 ? box.width - 24 - left - w : 0;
    const dy = h > box.height - 96 || top < 64 ? 64 - top : top + h > box.height - 32 ? box.height - 32 - top - h : 0;
    if ((dx || dy) && (p.kind !== 'frame' || left > box.width - 80 || top > box.height - 80)) glide({ ...v, x: v.x + dx, y: v.y + dy });
  }, [selected]);
  // Opening or closing a node keeps it where it was on screen; a line just opened comes into view.
  const anchor = useRef<{ id: string; x: number; y: number; bring: boolean } | null>(null);
  useLayoutEffect(() => {
    const kept = anchor.current, p = kept && items.get(kept.id);
    anchor.current = null;
    if (!kept || !p) return;
    if (kept.bring) { bring(kept.id); return; }
    const v = viewNow.current;
    setView({ ...v, x: kept.x - p.x * v.k, y: kept.y - p.y * v.k });
  }, [scene]);
  function toggle(id: string, wanted?: boolean) {
    const p = items.get(id), v = viewNow.current, opening = wanted ?? !open.has(id);
    if (opening === open.has(id)) return;
    stored.current = true; touched.current = true;
    const node = layers.nodes.get(id);
    if (p) anchor.current = { id, x: p.x * v.k + v.x, y: p.y * v.k + v.y, bring: opening && node?.level === 'line' };
    setOpen(prev => {
      const next = new Set(prev);
      if (opening) {
        next.add(id);
        // Opening a multi-conversation line with up to 4 talks expands its talk headers immediately so messages are visible in one click.
        if (node?.level === 'line' && node.children.length <= 4) {
          for (const cid of node.children) if (layers.nodes.get(cid)?.level === 'talk') next.add(cid);
        }
      } else {
        next.delete(id);
      }
      return next;
    });
  }
  // Shows a node however deep it is: everything above it opens, and it is chosen and brought into view.
  const [seeking, setSeeking] = useState<string | null>(null);
  function reveal(id: string) {
    if (id.startsWith('t:') && !layers.nodes.has(id)) { touched.current = true; setSelected(id); return; }
    const claim = layers.claims.find(c => c.id === id), cut = id.indexOf('|');
    const above = claim ? [claim.line] : layers.nodes.has(id) ? ancestors(layers, id).slice(1).filter(a => a !== layers.root) : cut > 0 ? [id.slice(0, cut)] : [];
    const targetLineId = above.find(a => layers.nodes.get(a)?.level === 'line') ?? (layers.nodes.get(id)?.level === 'line' ? id : undefined);
    if (targetLineId && layers.nodes.get(targetLineId)?.quiet) setShowQuiet(true);
    if (cut > 0 && targetLineId && !claim && !layers.nodes.has(id)) {
      const path = id.slice(cut + 1);
      const groups = outputGroups(layers, targetLineId, lineFiles(layers, targetLineId).made.map(f => f.path));
      for (const [group, paths] of groups) if (paths.includes(path)) above.push(group);
    }
    stored.current = true; touched.current = true;
    setOpen(prev => new Set([...prev, ...above]));
    setSelected(id); setSeeking(id);
  }
  useEffect(() => { if (seeking && items.has(seeking)) { const p = items.get(seeking)!, box = canvas.current?.getBoundingClientRect(), v = viewNow.current; if (box) glide({ k: Math.max(v.k, readable), x: box.width / 2 - (p.x + p.width / 2) * Math.max(v.k, readable), y: box.height / 2 - (p.y + p.height / 2) * Math.max(v.k, readable) }); setSeeking(null); } }, [seeking, items]);

  // Spotlight Replay camera: smoothly track the executing line or step so the person never loses visual focus.
  useEffect(() => {
    if (cursor === null || !replayInfo) return;
    const focusId = (followReplay && replayInfo.activeItemId && items.has(replayInfo.activeItemId))
      ? replayInfo.activeItemId
      : (replayInfo.lineId && items.has(replayInfo.lineId) ? replayInfo.lineId : null);
    if (!focusId) return;
    const p = items.get(focusId), lineItem = replayInfo.lineId ? items.get(replayInfo.lineId) : undefined;
    const box = canvas.current?.getBoundingClientRect();
    if (!p || !box) return;
    // Wait until auto-open promotes the line into a frame before locking lastReplayLineRef so bring() frames all 4 columns cleanly.
    const lineNode = replayInfo.lineId ? layers.nodes.get(replayInfo.lineId) : undefined;
    if (followReplay && lineNode && (!lineNode.quiet || lineNode.running || showQuiet) && lineItem?.kind !== 'frame') return;
    const lineChanged = lastReplayLineRef.current !== replayInfo.lineId;
    lastReplayLineRef.current = replayInfo.lineId;
    if (followReplay && !stop && lineChanged && lineItem?.kind === 'frame') {
      bring(lineItem.id, true);
      return;
    }
    const v = viewNow.current;
    // A previous file fan-out may have fitted dozens of rows into the
    // viewport. Keep the current message readable when it folds back up.
    const targetK = followReplay ? Math.max(v.k, stop ? 0.9 : frameReadable) : Math.max(v.k, 0.72);
    const left = p.x * v.k + v.x, top = p.y * v.k + v.y, w = p.width * v.k, h = p.height * v.k;
    const padX = Math.min(96, box.width * 0.16), padY = Math.min(84, box.height * 0.18);
    if (targetK > v.k || lineChanged || left < padX || top < padY || left + w > box.width - padX || top + h > box.height - padY) {
      glide({
        k: targetK,
        x: box.width / 2 - (p.x + p.width / 2) * targetK,
        y: box.height / 2 - (p.y + p.height / 2) * targetK,
      });
    }
  }, [cursor, followReplay, replayInfo?.activeItemId, replayInfo?.lineId, showQuiet, scene, stop?.id]);
  // Every node under one opens: its complete record, step by step.
  function openAll(id: string) {
    const all: string[] = [];
    const walk = (node?: WorkNode) => { if (!node || node.level === 'step') return; all.push(node.id); node.children.forEach(child => walk(layers.nodes.get(child))); };
    walk(layers.nodes.get(id));
    stored.current = true; anchor.current = null;
    setOpen(prev => new Set([...prev, ...ancestors(layers, id).filter(a => a !== layers.root), ...all]));
  }
  useEffect(() => { if (initialResource) { const hit = [...layers.artifacts.values()].find(a => a.nodes.some(n => (n.versions ?? (n.resource ? [{ resource: n.resource }] : [])).some(v => v.resource.id === initialResource.id && v.resource.version === initialResource.version))); const line = hit && lines.find(l => lineFiles(layers, l.id).made.some(f => f.path === hit.path)); if (hit && line) reveal(line.id + '|' + hit.path); } }, [initialResource?.id, initialResource?.version, layers.artifacts.size]);
  // Following keeps the Agent in view: its line and message open, and the node it is on stays on screen.
  useEffect(() => {
    if (!following || !live?.work || cursor !== null) return;
    const above = ancestors(layers, live.work).filter(id => { const level = layers.nodes.get(id)!.level; return level === 'line' || level === 'talk' || level === 'ask'; });
    if (above.some(id => !open.has(id))) { setOpen(prev => new Set([...prev, ...above])); return; }
    const p = liveItem && items.get(liveItem), box = canvas.current?.getBoundingClientRect(), v = viewNow.current;
    if (!p || !box) return;
    const left = p.x * v.k + v.x, top = p.y * v.k + v.y;
    if (left < 24 || top < 64 || left + p.width * v.k > box.width - 24 || top + p.height * v.k > box.height - 24) glide({ ...v, x: box.width / 2 - (p.x + p.width / 2) * v.k, y: box.height / 2 - (p.y + p.height / 2) * v.k });
  }, [following, live?.work, liveItem, scene]);
  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    function wheel(event: WheelEvent) {
      event.preventDefault(); touched.current = true; moved();
      const v = viewNow.current;
      if (event.ctrlKey || event.metaKey) {
        const box = element!.getBoundingClientRect(), px = event.clientX - box.left, py = event.clientY - box.top;
        const k = Math.min(zoomLimits.max, Math.max(zoomLimits.min, v.k * Math.exp(-event.deltaY * 0.01)));
        setView({ k, x: px - (px - v.x) * k / v.k, y: py - (py - v.y) * k / v.k });
      } else setView({ ...v, x: v.x - event.deltaX, y: v.y - event.deltaY });
      if (following) onStopFollowing();
    }
    element.addEventListener('wheel', wheel, { passive: false });
    return () => element.removeEventListener('wheel', wheel);
  }, [following, reading]);
  const [keyOpen, setKeyOpen] = useState(false);
  const [agentLensOpen, setAgentLensOpen] = useState(false);
  // Each move the person makes; the map comes up for those, not for moves the page makes itself.
  const [moves, setMoves] = useState(0), moved = () => setMoves(n => n + 1);
  const dragged = useRef(false);
  function pan(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.button !== 0 || (event.target as HTMLElement).closest('.graph-node, .lg-frame-head, .graph-nav, .graph-overlay, .graph-legend')) return;
    const start = { x: event.clientX, y: event.clientY, view: viewNow.current }, element = event.currentTarget; touched.current = true;
    element.setPointerCapture(event.pointerId); dragged.current = false;
    const move = (e: PointerEvent) => {
      if (Math.abs(e.clientX - start.x) + Math.abs(e.clientY - start.y) > 3) { dragged.current = true; element.dataset.panning = ''; moved(); }
      setView({ ...start.view, x: start.view.x + e.clientX - start.x, y: start.view.y + e.clientY - start.y });
    };
    const stop = () => {
      element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', stop); element.removeEventListener('pointercancel', stop); delete element.dataset.panning;
      if (!dragged.current) setSelected(null); else if (following) onStopFollowing();
    };
    element.addEventListener('pointermove', move); element.addEventListener('pointerup', stop); element.addEventListener('pointercancel', stop);
  }
  const zoomBy = (factor: number) => {
    touched.current = true; moved();
    const box = canvas.current?.getBoundingClientRect(), v = viewNow.current;
    if (!box) return;
    const k = Math.min(zoomLimits.max, Math.max(zoomLimits.min, v.k * factor)), px = box.width / 2, py = box.height / 2;
    glide({ k, x: px - (px - v.x) * k / v.k, y: py - (py - v.y) * k / v.k });
  };
  // Keys: right opens the node in focus and left closes it, or goes to what holds it; up and down
  // move along its column.
  function keys(event: ReactKeyboardEvent<HTMLDivElement>) {
    if ((event.target as HTMLElement).closest('input, textarea, select')) return;
    const from = (document.activeElement as HTMLElement | null)?.closest<HTMLElement>('[data-node]')?.dataset.node;
    if (event.key === 'Escape') { if (selected) { event.preventDefault(); setSelected(null); } return; }
    if (event.key === '+' || event.key === '=') { event.preventDefault(); zoomBy(1.2); return; }
    if (event.key === '-') { event.preventDefault(); zoomBy(1 / 1.2); return; }
    if (event.key === '0') { event.preventDefault(); fit(); return; }
    const here = from ? items.get(from) : undefined;
    if (!here || !['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
    event.preventDefault();
    const node = layers.nodes.get(here.ref), focusOn = (id?: string) => { if (id) canvas.current?.querySelector<HTMLElement>(`[data-node="${CSS.escape(id)}"] button, button[data-node="${CSS.escape(id)}"]`)?.focus(); };
    if (event.key === 'ArrowRight' && node?.children.length && node.level !== 'activity' ? !open.has(node.id) : event.key === 'ArrowRight' && node?.level === 'activity' && !open.has(node.id)) { toggle(here.id, true); return; }
    if (event.key === 'ArrowLeft' && node) { if (open.has(node.id)) toggle(here.id, false); else focusOn(node.parent && items.has(node.parent) ? node.parent : undefined); return; }
    const column = scene.items.filter(i => i.kind !== 'label' && i.kind !== 'frame' && Math.abs(i.x - here.x) < 40 && i.line === here.line).sort((a, b) => a.y - b.y);
    focusOn(column[column.indexOf(here) + (event.key === 'ArrowDown' ? 1 : -1)]?.id);
  }

  const near = view.k >= 0.48;
  const replayDim = (id: string) => {
    if (cursor === null || !replayInfo?.lineId) return false;
    const item = items.get(id);
    if (!item) return false;
    if (item.kind === 'line' || item.kind === 'frame') return item.id !== replayInfo.lineId;
    if (item.line !== replayInfo.lineId) return true;
    if (item.id === replayInfo.activeItemId) return false;
    if (replayInfo.touchedPath && (item.ref === replayInfo.touchedPath || item.paths?.includes(replayInfo.touchedPath))) return false;
    return false;
  };
  const dim = (id: string) => !!((focus && !focus.has(id)) || (found && !found.shown.has(id)));
  const counts = { lines: showQuiet ? lines.length : visibleLines.length, talks: new Set(lines.flatMap(l => l.conversations?.filter(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:')) ?? [])).size, asks: [...layers.nodes.values()].filter(n => n.level === 'ask' && !n.terminal && !n.person).length, steps: layers.nodes.get(layers.root)!.steps, claims: layers.claims.length, stale: staleClaims.length,
    typed: [...layers.nodes.values()].filter(n => n.level === 'step' && n.record?.terminal).length };
  const wireFlowing = (w: Wire) => {
    if (hovered && w.kind === 'flow' && (w.from === hovered || w.to === hovered)) return true;
    if (cursor === null || !replayInfo) return false;
    if (w.kind === 'flow') {
      if (w.to === replayInfo.lineId && (!replayInfo.touchedPath || w.paths?.includes(replayInfo.touchedPath))) return true;
      if (w.from === replayInfo.lineId && replayInfo.touchedPath && w.paths?.includes(replayInfo.touchedPath)) return true;
      return false;
    }
    const active = replayInfo.activeItemId;
    if (!active) return false;
    const hitsWork = w.from === active || w.to === active;
    if (!hitsWork) return false;
    if (!replayInfo.touchedPath) return true;
    const other = items.get(w.from === active ? w.to : w.from);
    return !other || other.ref === replayInfo.touchedPath || !!other.paths?.includes(replayInfo.touchedPath);
  };
  const wireOn = (w: Wire) => {
    if (wireFlowing(w)) return true;
    if (hovered && (w.from === hovered || w.to === hovered)) return true;
    return !!focus && focus.has(w.from) && focus.has(w.to) && (target?.kind !== 'file' || w.from === selected || w.to === selected || items.get(w.from)?.ref === target.path || items.get(w.to)?.ref === target.path);
  };
  const hasOpenFrames = scene.items.some(i => i.kind === 'frame');
  const flag = (id: string) => liveItem === id && live && (live.label !== 'Working' || !update) ? (agentNow?.agent ?? 'Agent') + ' · ' + live.label : null;
  // A message or a conversation pressed on the timeline is chosen here as it stands: its line of
  // work lights up and its details open, and nothing on the canvas opens or moves.
  const pick = (picked: TimelinePick) => {
    const id = picked.turn && layers.nodes.has('a:' + picked.turn) ? 'a:' + picked.turn : picked.conversation ? talkId(picked.conversation) : null;
    if (id && targetOf(layers, id)) { touched.current = true; setSelected(selected === id ? null : id); }
  };
  const holds = (path: string) => meaning.holds(path);

  const pickSearchMatch = (index: number, closeList = false) => {
    const list = found?.matches ?? [];
    if (!list.length) return;
    const bounded = ((index % list.length) + list.length) % list.length;
    setSearchCursor(bounded);
    reveal(list[bounded]!.revealId);
    if (closeList) setSearchFocused(false);
  };

  const partialFolders = serverProj.supported && serverProj.partialFolders;
  const coverage = <><ObservationWarning issues={issues} />{partialFolders && <div className="graph-coverage">
    {partialFolders.length > 1 ? <details>
      <summary>Graph may omit files. See folders to check.</summary>
      {partialFolders.map(dir => <div key={dir}>{dir === '.' ? 'Project folder' : dir}</div>)}
    </details> : <>Graph may omit files. Check <strong>{partialFolders[0] && partialFolders[0] !== '.' ? partialFolders[0] : 'the project folder'}</strong> directly.</>}
  </div>}</>;
  if (!loading && !nbLoading && !scene.items.length && !marks.length) return <section className="graph-page"><GraphHead counts={null} />{coverage}<div className="studio-empty"><span className="empty-symbol"><Icon name="graph" size={26} stroke={1.5} /></span><h2>{graphProblem ? 'Work could not be read' : issues.length ? 'Some history could not be read' : 'Nothing to draw yet'}</h2>
    <p>{graphProblem ? 'Earlier records are kept. This page will retry.' : issues.length ? 'Check the original records before repeating any work.' : 'Work recorded in this project appears here, including sessions observed from your Agent’s own window.'}</p>
    {graphProblem && <p className="inline-error" role="alert">{graphProblem}</p>}
    <div className="empty-actions"><button className="primary" onClick={() => onAgent()}><Icon name="prompt" size={17} stroke={1.6} /><span>Ask Agent</span></button></div></div></section>;
  const modes = hasFindings && <div className="graph-modes" role="group" aria-label="Graph view">
    <button aria-pressed={reading} onClick={() => {
      setPlaying(false);
      setDrawer(null);
      setShowMap(false);
    }}>Findings</button>
    <button aria-pressed={!reading} onClick={() => setShowMap(true)}>Activity map</button>
  </div>;
  if (reading) return <section className="graph-page" aria-labelledby="graph-title">
    <h1 id="graph-title" className="visually-hidden">Graph</h1>
    {coverage}
    {graphProblem && <p className="inline-error graph-problem" role="alert">{graphProblem}</p>}
    <Findings modes={modes} client={client} snapshot={snapshot} layers={layers} lines={lines}
      lineId={readLine} claimId={readClaim} onLine={id => { setReadLine(id); setReadClaim(''); }}
      onClaim={setReadClaim} onReview={onReview}
      onTrace={id => { setCursor(null); setQuery(''); setShowMap(true); reveal(id); }} />
  </section>;
  return <section className="graph-page" aria-labelledby="graph-title">
    <GraphHead modes={modes} counts={counts} omitted={serverProj.supported ? 0 : omitted + notebook.omitted} reading={!serverProj.supported && read < sessions.length ? { read, of: sessions.length } : null}>
      <div ref={toolsPopoverRef} className="graph-tool-pills">
        {staleClaims.length > 0 && <div className="graph-pop-wrap">
          <button type="button" className={'graph-alert-pill stale' + (drawer === 'stale' ? ' open' : '')} aria-expanded={drawer === 'stale'} onClick={() => setDrawer(drawer === 'stale' ? null : 'stale')}>
            <Icon name="info" size={13} stroke={2} /><span>{staleClaims.length} stale</span>
          </button>
          {drawer === 'stale' && <div className="graph-popover stale-popover" role="dialog" aria-label="Stale claims">
            <div className="graph-popover-head"><strong>Stale claims</strong><span>{staleClaims.length} need review</span></div>
            <ul className="graph-popover-list">{staleClaims.map(c => {
              const sf = c.trace?.files.find(f => f.later);
              const ownerLine = layers.nodes.get(c.line);
              return <li key={c.id} className="stale-row">
                <button type="button" className="stale-claim-btn" onClick={() => { setDrawer(null); reveal(c.id); }}>
                  <span className="stale-claim-title">{c.text}</span>
                  <small>{ownerLine ? lineName(ownerLine) : 'Notes'} · {sf?.path ?? c.paths[0]}</small>
                </button>
                {sf?.changedByStep && <button type="button" className="stale-step-btn" onClick={() => { setDrawer(null); reveal(sf.changedByStep!.stepId); }}>
                  <Icon name="run" size={12} /><span>Changed by: {sf.changedByStep.title}</span><Icon name="chevron" size={11} />
                </button>}
              </li>;
            })}</ul>
          </div>}
        </div>}
        {openTodos.length > 0 && <div className="graph-pop-wrap">
          <button type="button" className={'graph-alert-pill todos' + (drawer === 'todos' ? ' open' : '')} aria-expanded={drawer === 'todos'} onClick={() => setDrawer(drawer === 'todos' ? null : 'todos')}>
            <Icon name="list" size={13} /><span>{openTodos.length} {openTodos.length === 1 ? 'to-do' : 'to-dos'}</span>
          </button>
          {drawer === 'todos' && <div className="graph-popover todos-popover" role="dialog" aria-label="Open to-dos">
            <div className="graph-popover-head"><strong>Open to-dos in notes</strong><span>{openTodos.length}</span></div>
            <ul className="graph-popover-list">{openTodos.map((t, idx) => <li key={t.lineId + ':' + idx}>
              <button type="button" className="graph-pop-row" onClick={() => { setDrawer(null); reveal(t.lineId); }}>
                <span>{t.text}</span><small>{t.lineTitle}</small>
              </button>
            </li>)}</ul>
          </div>}
        </div>}
        {quietLines.length > 0 && visibleLines.length > 0 && <button type="button" className={'small-button graph-quiet-btn' + (showQuiet ? ' open' : '')} aria-pressed={showQuiet} title={showQuiet ? 'Hide read-only Q&A and terminal threads' : 'Show read-only threads that changed no project files'} onClick={() => { touched.current = false; setShowQuiet(s => !s); }}>
          <span>{quietLines.length} read-only</span>
        </button>}
        {serverProj.graphReadSupported && <div className="graph-pop-wrap">
          <button type="button" className={'small-button graph-agent-view-btn' + (drawer === 'agent' ? ' open' : '')} aria-expanded={drawer === 'agent'} title="See the exact compact graph overview that Agents read via graph.read" onClick={() => { setAgentLensOpen(false); setDrawer(drawer === 'agent' ? null : 'agent'); }}>
            <Icon name="spark" size={13} /><span>Agent view</span>
          </button>
        </div>}
      </div>
      {open.size > 0 && <button className="small-button" onClick={() => { stored.current = true; touched.current = false; setSelected(null); setOpen(new Set()); }}>Collapse all</button>}
      <div ref={searchWrapRef} className="graph-search-wrap">
        <label className="graph-search"><Icon name="search" size={14} /><input type="search" placeholder="Search graph…" aria-label="Find in all the work" value={query}
          onFocus={() => setSearchFocused(true)}
          onChange={e => { setQuery(e.target.value); setSearchFocused(true); }}
          {...searchIme.bind}
          onKeyDown={e => {
            if (searchIme.isBlocked(e)) { if (e.key === 'Escape') e.stopPropagation(); return; }
            const list = found?.matches ?? [];
            if (e.key === 'ArrowDown' && list.length) { e.preventDefault(); setSearchFocused(true); setSearchCursor(c => (c + 1) % list.length); return; }
            if (e.key === 'ArrowUp' && list.length) { e.preventDefault(); setSearchFocused(true); setSearchCursor(c => (c - 1 + list.length) % list.length); return; }
            if (e.key === 'Enter' && list.length) {
              e.preventDefault();
              const idx = e.shiftKey ? (searchCursor - 1 + list.length) % list.length : searchCursor;
              pickSearchMatch(idx);
              setSearchCursor((idx + (e.shiftKey ? -1 : 1) + list.length) % list.length);
              return;
            }
            if (searchIme.isEscape(e)) {
              e.preventDefault();
              if (searchFocused) setSearchFocused(false);
              else if (query) setQuery('');
            }
          }} />{found && <small>{found.matches.length}</small>}</label>
        {searchFocused && found && <div className="graph-search-pop" role="listbox" aria-label="Search results">
          <div className="graph-search-pop-head">
            <span>{found.matches.length ? `${Math.min(searchCursor + 1, found.matches.length)} of ${found.matches.length}` : 'No matches'}</span>
            {found.matches.length > 1 && <span className="graph-search-steppers">
              <button type="button" className="icon-button" aria-label="Previous match" title="Previous (↑)" onClick={() => pickSearchMatch(searchCursor - 1)}><Icon name="back" size={12} /></button>
              <button type="button" className="icon-button" aria-label="Next match" title="Next (↓)" onClick={() => pickSearchMatch(searchCursor + 1)}><Icon name="chevron" size={12} /></button>
            </span>}
          </div>
          {found.matches.length > 0 ? <ul className="graph-search-list">{found.matches.slice(0, 24).map((m, idx) => <li key={m.revealId + ':' + idx}>
            <button type="button" role="option" aria-selected={idx === searchCursor} className={'graph-search-item' + (idx === searchCursor ? ' active' : '')}
              onClick={() => pickSearchMatch(idx, true)}>
              <span className={'search-kind kind-' + m.kind}>{searchKindLabel[m.kind]}</span>
              <span className="search-item-body">
                <strong>{m.title}</strong>
                {(m.snippet || m.lineTitle) && <small>{[m.snippet && m.snippet !== m.title ? excerptAround(m.snippet, query, 54) : '', m.lineTitle].filter(Boolean).join(' · ')}</small>}
              </span>
            </button>
          </li>)}</ul> : <p className="graph-search-empty">Try a file name, function, error text, or keyword from the notes.</p>}
        </div>}
      </div>
      {waitingWork && <button className="graph-waiting" onClick={() => reveal(waitingWork)}><span className="pulse-dot" aria-hidden="true" />Needs your choice</button>}
      <button
        type="button"
        className={'small-button' + (agentLensOpen ? ' active' : '')}
        aria-pressed={agentLensOpen}
        title="Inspect the exact digest, Δ/K boundary, and high-density scan projection visible to the Agent"
        onClick={() => { setDrawer(null); setAgentLensOpen(open => !open); }}
      >
        <Icon name="eye" size={14} /> Agent Lens
      </button>
      {agentNow?.running && <button className={'follow-toggle' + (following ? ' on' : '')} aria-pressed={following} title={following ? 'The graph keeps the Agent in view as it works.' : 'Keep the Agent in view as it works.'} onClick={following ? onStopFollowing : onFollow}>
        {following ? <><span className="pulse-dot" aria-hidden="true" />Following {agentNow.agent}</> : <><Icon name="follow" size={15} />Follow {agentNow.agent}</>}</button>}
    </GraphHead>
    {coverage}
    {graphProblem && <p className="inline-error graph-problem" role="alert">{graphProblem}</p>}
    <UpdateStrip updates={updates} index={updateIndex} live={cursor === null && !!update && !!layers.nodes.get('a:' + update.turn)?.running}
      allActions={!useUpdates} onActions={all => { setPlaying(false); setDetail(all); }} onJump={jumpTo}
      onReveal={id => { setPlaying(false); reveal(id); }} />
    <div className={'graph-body' + (target ? ' inspecting' : '')}>
      <div ref={canvas} className={'graph-canvas' + (focus ? ' focusing' : '') + (cursor !== null ? ' replaying' : '')} tabIndex={-1} onPointerDown={pan} onKeyDown={keys}
        onScroll={e => { const el = e.currentTarget, dx = el.scrollLeft, dy = el.scrollTop; if (!dx && !dy) return; el.scrollLeft = 0; el.scrollTop = 0; const v = viewNow.current; setView({ ...v, x: v.x - dx, y: v.y - dy }); }}>
        {drawer === 'agent' && <div className="graph-popover agent-popover" style={{ top: 12, right: 12, zIndex: 35 }} role="dialog" aria-label="Agent graph overview" onPointerDown={e => e.stopPropagation()}>
          <div className="graph-popover-head">
            <strong>Symmetric Agent view</strong>
            <span className="agent-rev">{serverProj.revision ? `rev ${serverProj.revision}` : 'graph.read'}</span>
            {agentOverview?.topology && <button type="button" className="text-button" onClick={() => { void navigator.clipboard?.writeText(agentOverview.topology).then(() => { setCopiedTopo(true); setTimeout(() => setCopiedTopo(false), 1600); }); }}>
              <Icon name="copy" size={13} /><span>{copiedTopo ? 'Copied' : 'Copy'}</span>
            </button>}
            <button type="button" className="icon-button" aria-label="Close Agent view" onClick={() => setDrawer(null)}>
              <Icon name="close" size={14} />
            </button>
          </div>
          <p className="graph-popover-note">Agents query this same server-owned graph via <code>rho_graph_read</code> and <code>rho graph digest</code> without waking any session.</p>
          <pre className="agent-topology">{agentOverview?.topology ?? 'Reading server graph topology…'}</pre>
        </div>}
        {agentLensOpen && (
          <div onPointerDown={e => e.stopPropagation()}>
            <AgentLensDrawer
              client={client}
              projectId={snapshot.project.id}
              perspective={serverProj.perspective}
              agentDigest={serverProj.agentDigest}
              onClose={() => setAgentLensOpen(false)}
            />
          </div>
        )}
        {loading ? <div className="loading-state" role="status"><span className="loading-dot" /><span>Reading what was done…</span></div> : <>
          <div className={'graph-world' + (gliding ? ' gliding' : '')} data-zoom={near ? 'near' : 'far'} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, width: scene.width, height: scene.height, '--k': view.k } as CSSProperties}>
            {/* Layer 1: Inter-line flow wires sit BEHIND open frames so they never slice across open steps */}
            <Wires layer="flow" muted={hasOpenFrames && !focus && cursor === null} scene={scene} items={items} on={wireOn} flowing={wireFlowing} focusing={!!focus} labels={near} dim={dim} later={w => { const a = items.get(w.from), b = items.get(w.to); return !!a && !!b && (later(a) || later(b)); }} live={liveItem} />
            {/* Layer 2: Open line frames with solid subtle canvas card surface */}
            {scene.items.filter(i => i.kind === 'frame').map(item => <Frame key={item.id} item={item} viewport={positions.size ? { x: -view.x / view.k, width: canvasWidth / view.k } : undefined} node={layers.nodes.get(item.ref)!} layers={layers} hasIn={flowPorts.ins.has(item.id)} hasOut={flowPorts.outs.has(item.id)} replayActive={replayInfo?.lineId === item.id} replaySoft={replayDim(item.id)} selected={selected === item.id} dimmed={!!found && !found.shown.has(item.id) && ![...found.shown].some(id => items.get(id)?.line === item.id)} flag={null}
              onSelect={() => setSelected(selected === item.id ? null : item.id)} onToggle={() => toggle(item.id)} />)}
            {/* Layer 3: Intra-frame file/work/claim wires */}
            <Wires layer="inner" muted={false} scene={scene} items={items} on={wireOn} flowing={wireFlowing} focusing={!!focus} labels={near} dim={dim} later={w => { const a = items.get(w.from), b = items.get(w.to); return !!a && !!b && (later(a) || later(b)); }} live={liveItem} />
            {/* Layer 4: Interactive cards */}
            {scene.items.filter(i => i.kind !== 'frame').map(item => {
              const common = { item, selected: selected === item.id, dimmed: dim(item.id), later: later(item), onSelect: () => setSelected(selected === item.id ? null : item.id), onHover: (on: boolean) => setHovered(on ? item.id : prev => prev === item.id ? null : prev) };
              if (item.kind === 'label') return <span key={item.id} className="lg-label" style={{ left: item.x, top: item.y, width: item.width }}>{item.ref}</span>;
              if (item.kind === 'file') {
                const replayHit = !!replayInfo?.touchedPath && replayInfo.lineId === item.line && replayInfo.touchedPath === item.ref;
                return <FileCard key={item.id} {...common} replayHit={replayHit} artifact={newest(item.ref)} category={layers.artifacts.get(item.ref)?.category ?? kindOf(item.ref)} holds={holds(item.ref)} from={item.from ? lineName(layers.nodes.get(item.from)!) : undefined} client={client} snapshot={snapshot} near={near} />;
              }
              if (item.kind === 'bundle' && item.column === 'made') {
                const paths = item.paths!, first = paths[0], ext = first.slice(first.lastIndexOf('.') + 1).toUpperCase();
                const dir = first.slice(0, first.lastIndexOf('/') + 1) || 'Project root';
                const label = paths.length + ' ' + ext + ' files';
                return <button key={item.id} className="graph-node lg-file lg-bundle output" data-node={item.id} data-kind="bundle" style={place(item)}
                  aria-label={(item.open ? 'Collapse ' : 'Expand ') + label + ' in ' + dir + ', including ' + first.split('/').at(-1)} title={paths.join('\n')} aria-expanded={!!item.open}
                  data-dimmed={dim(item.id) || undefined} data-later={later(item) || undefined} onClick={() => toggle(item.id)}>
                  <span className="graph-node-icon"><Icon name="folder" size={15} /></span>
                  <span className="lg-text"><strong className="lg-title">{label}</strong><span className="lg-note">{first.split('/').at(-1)} +{paths.length - 1}</span></span>
                  <Icon name="chevron" size={13} />
                </button>;
              }
              if (item.kind === 'bundle') return <button key={item.id} className="graph-node lg-file lg-bundle" data-node={item.id} data-kind="bundle" style={place(item)} aria-label={`${item.paths!.length} files from ${layers.nodes.get(item.ref)?.title}: ${item.paths!.join(', ')}. Go there`} title={item.paths!.join('\n')}
                data-dimmed={dim(item.id) || undefined} data-later={later(item) || undefined} onClick={() => setSelected(item.ref)}>
                <span className="graph-node-icon"><Icon name="workflow" size={14} stroke={1.8} /></span><span className="lg-text"><strong className="lg-title">{item.paths!.length} files</strong><span className="lg-note">From {lineName(layers.nodes.get(item.ref)!)}</span></span></button>;
              if (item.kind === 'claim') return <ClaimCard key={item.id} {...common} claim={layers.claims.find(c => c.id === item.ref)!} />;
              const node = layers.nodes.get(item.ref)!;
              if (item.kind === 'line') return <LineCard key={item.id} {...common} node={node} layers={layers} hasIn={flowPorts.ins.has(item.id)} hasOut={flowPorts.outs.has(item.id)} replay={replayInfo?.lineId === item.id ? replayInfo : null} replaySoft={replayDim(item.id)} figure={item.figure ? newest(lineFiles(layers, node.id).made.map(f => f.path).reverse().find(p => isPicture(p) && newest(p)?.resource) ?? '') : undefined} client={client} snapshot={snapshot} near={near} flag={flag(item.id)} waiting={!!waitingWork && liveItem === item.id} onToggle={() => toggle(item.id)} />;
              return <WorkRow key={item.id} {...common} node={node} current={!!replayInfo?.activeItemId && replayInfo.activeItemId === item.id} flag={flag(item.id)} waiting={!!waitingWork && shownAs(layers, waitingWork, open) === item.id} onToggle={() => toggle(item.id)} />;
            })}
          </div>
          {focus && target && <div className="graph-overlay"><span>{target.kind === 'claim' ? 'What this statement rests on, and the work that made it' : target.kind === 'talk' ? 'What this conversation used and made' : target.kind === 'file' ? <>The work that touched <strong>{target.path.split('/').at(-1)}</strong> and what is concluded from it</> : target.node.level === 'step' ? 'The files in this step' : target.node.terminal ? 'What these commands used and made' : 'What this ' + levelLabel[target.node.level].toLowerCase() + ' used and made'}</span><button className="small-button" onClick={() => setSelected(null)}>Show everything</button></div>}
          <div className="graph-nav">
            <MiniMap scene={scene} view={view} canvas={canvas} dim={dim} live={replayInfo?.activeItemId ?? liveItem} moves={moves} onMove={setView} />
            {keyOpen && <div className="graph-key-list" role="dialog" aria-label="Edge legend">
              <span><i className="line flow" />Shared file across lines</span>
              <span><i className="line reported" />Reported by Agent</span>
              <span><i className="line named" />Named in command / script AST</span>
              <span><i className="line observed" />Observed at runtime or on disk</span>
              {layers.claims.length > 0 && <span><i className="line declared" />Written in project notes</span>}
            </div>}
            <div className="graph-zoom" role="group" aria-label="Zoom and legend">
              {positions.size > 1 && <select aria-label="Go to column" value="" onChange={event => {
                const next = positions.get(event.target.value);
                if (!next) return;
                touched.current = true; setPlaying(false); if (following) onStopFollowing();
                glide(next);
              }}>
                <option disabled value="">Go to…</option>
                {[...positions.keys()].map(name => <option key={name}>{name}</option>)}
              </select>}
              <button className="icon-button" aria-label="Fit the graph" title="Fit (0)" onClick={() => fit()}><Icon name="fit" size={15} /></button>
              <button className="icon-button" aria-label="Zoom out" title="Zoom out (−)" onClick={() => zoomBy(1 / 1.2)}><Icon name="minus" size={15} /></button>
              <span className="graph-zoom-value" aria-live="polite">{Math.round(view.k * 100)}%</span>
              <button className="icon-button" aria-label="Zoom in" title="Zoom in (+)" onClick={() => zoomBy(1.2)}><Icon name="plus" size={15} /></button>
              <span className="graph-zoom-sep" aria-hidden="true" />
              <button className={'icon-button graph-key-btn' + (keyOpen ? ' active' : '')} aria-expanded={keyOpen} aria-label="What the lines mean" title="Edge legend" onClick={() => setKeyOpen(k => !k)}><Icon name="info" size={14} /></button>
            </div>
          </div>
        </>}
      </div>
      {target && <Inspector key={selected} target={target} layers={layers} open={open} process={process} turns={turns} notesText={effectiveNotes} holds={holds} newest={newest} waiting={waiting && waitingWork === selected ? waiting.waiting! : undefined} client={client} snapshot={snapshot} principalId={principalId} workspace={workspace}
        cursor={cursor} agentOf={agentOf} onStudio={onStudio} onAgent={onAgent} onSelect={reveal} onToggleLine={toggle} onOpenAll={openAll} onClose={() => setSelected(null)} />}
    </div>
    {(process.events.length > 0 || marks.length > 0) && <Timeline graph={process} marks={marks} cursor={cursor} playing={playing} running={!!agentNow?.running} speed={speed} onSpeed={setSpeed}
      collapsed={!timelineOpen} onToggleCollapsed={toggleTimeline}
      followSteps={followReplay} onToggleFollowSteps={() => setFollowReplay(f => !f)}
      onStep={stepReplay} currentCaption={replayInfo?.caption} currentFailed={!!replayInfo?.isFailed}
      chosen={chosen} onPick={pick} onCursor={at => { setPlaying(false); setSelected(null); setJumpId(null); setCursor(at); if (at === null) { touched.current = false; } else { touched.current = true; } }} onPlay={() => { if (playing) setPlaying(false); else { setSelected(null); touched.current = true; if (cursor !== null && nextAt === undefined) setCursor(null); setPlaying(true); } }} />}
  </section>;
}

function GraphHead({ counts, modes, omitted = 0, reading, children }: { modes?: ReactNode; counts: { lines: number; talks: number; asks: number; steps: number; claims: number; stale?: number; typed: number } | null; omitted?: number; reading?: { read: number; of: number } | null; children?: ReactNode }) {
  return <header className="graph-head">
    <div className="graph-heading">
      <h1 id="graph-title" className={modes ? 'visually-hidden' : undefined}>Graph</h1>{modes}
      <p>{counts ? [plural(counts.lines, 'line'), counts.talks > 0 ? plural(counts.talks, 'conversation') : '', plural(counts.steps, 'step'), counts.claims > 0 ? plural(counts.claims, 'claim') : ''].filter(Boolean).join(' · ') : 'Work graph across lines, files and claims'}
        {reading ? ` · Reading ${reading.read + 1}/${reading.of}…` : ''}{omitted > 0 ? ` · ${omitted} omitted` : ''}</p>
    </div>
    {children && <div className="graph-tools">{children}</div>}
  </header>;
}

const place = (item: Item): CSSProperties => ({ left: item.x, top: item.y, width: item.width, height: item.height });
interface CardProps { item: Item; selected: boolean; dimmed: boolean; later: boolean; onSelect: () => void; onHover?: (on: boolean) => void }
const Flag = ({ text, waiting }: { text: string; waiting: boolean }) => <span className={'graph-flag' + (waiting ? ' waiting' : '')}><span className="pulse-dot" aria-hidden="true" />{waiting ? 'Needs your choice' : text}</span>;
// What a line of work comes to, in the few words its card and its frame both carry.
function lineFacts(layers: WorkLayers, node: WorkNode) {
  const claims = layers.claims.filter(c => c.line === node.id), findings = claims.filter(c => c.kind === 'finding').length, choices = claims.length - findings;
  const stale = claims.filter(c => c.trace?.files.some(f => f.later)).length;
  const lineAsks = talksOf(layers, node.id).flatMap(t => t.asks);
  const made = lineFiles(layers, node.id).made.length;
  const asks = lineAsks.filter(ask => !ask.terminal && !ask.person).length;
  return [asks ? plural(asks, 'message') : '', plural(node.steps, 'step'), made ? plural(made, 'file') + ' made' : '', findings ? plural(findings, 'finding') : '', choices ? plural(choices, 'choice') : '', stale ? stale + ' stale' : '', node.failed ? node.failed + ' failed' : ''].filter(Boolean);
}

interface LineReplayBeat { caption: string; isFailed: boolean; action: string; touchedPath: string | null; lineDone: number; lineTotal: number; at: number }

function LineCard({ item, node, layers, figure, client, snapshot, near, selected, dimmed, later, flag, waiting, hasIn, hasOut, replay, replaySoft, onSelect, onHover, onToggle }: CardProps & { node: WorkNode; layers: WorkLayers; figure?: GraphNode; client: BrowserClient; snapshot: WorkspaceSnapshot; near: boolean; flag: string | null; waiting: boolean;
  hasIn: boolean; hasOut: boolean; replay: LineReplayBeat | null; replaySoft: boolean; onToggle: () => void }) {
  const talks = talksOf(layers, node.id), brand = node.agents?.length === 1 ? brandOf(node.agents[0]!) : null;
  const claims = layers.claims.filter(c => c.line === node.id);
  const staleCount = claims.filter(c => c.trace?.files.some(f => f.later)).length;
  const madeCount = lineFiles(layers, node.id).made.length;
  const name = lineName(node);
  const compactMeta = [
    daysOf(node.start, node.end),
    talks.length > 1 ? plural(talks.length, 'talk') : '',
    madeCount ? plural(madeCount, 'file') : '',
    claims.length ? plural(claims.length, 'claim') : '',
    node.failed ? node.failed + ' failed' : '',
  ].filter(Boolean);
  const replayPct = replay ? Math.min(100, Math.round((replay.lineDone / replay.lineTotal) * 100)) : 0;
  return <div className={'graph-node lg-line' + (node.quiet ? ' quiet' : '') + (item.brief ? ' brief' : '') + (staleCount > 0 ? ' has-stale' : '') + (node.failed > 0 ? ' has-failed' : '') + (replay ? ' replay-active' : '') + (replay?.isFailed ? ' replay-bad' : '') + (replaySoft ? ' replay-soft' : '')}
    data-node={item.id} data-kind="line" style={{ left: item.x, top: item.y, width: item.width, minHeight: item.height }} data-selected={selected || undefined} data-dimmed={dimmed || undefined} data-later={later || undefined} data-live={flag ? '' : undefined}
    onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}>
    {hasIn && <span className="lg-port in" aria-hidden="true" />}
    {hasOut && <span className="lg-port out" aria-hidden="true" />}
    <button className="lg-main" aria-pressed={selected} aria-label={`${node.quiet ? 'Conversation' : 'Line of work'}: ${name}. ${compactMeta.join(', ')}`} onClick={onSelect} onDoubleClick={onToggle}>
      <span className="lg-line-head">{brand && <BrandMark brand={brand} size={13} />}<strong className="graph-node-title" title={name}>{name}</strong></span>
      <span className="lg-line-meta">{compactMeta.map(f => <span key={f} className={/failed/.test(f) ? 'bad' : ''}>{f}</span>)}</span>
      {staleCount > 0 && <span className="lg-stale-strip"><Icon name="info" size={11} stroke={2} />{plural(staleCount, 'stale claim')} · file updated</span>}
      {flag && <span className={'lg-live' + (waiting ? ' waiting' : '')}><span className="pulse-dot" aria-hidden="true" />{waiting ? 'Needs your choice' : flag}</span>}
      {!figure && !node.quiet && !item.brief && node.said && node.said !== node.title && <span className="lg-said">{node.said}</span>}
      {figure && <CardPreview client={client} snapshot={snapshot} node={figure} shown={near && !later} />}
      {replay && <span className={'lg-replay-ticker' + (replay.isFailed ? ' bad' : '')}>
        <span className="lg-replay-row">
          <span className="pulse-dot" aria-hidden="true" />
          <span className="lg-replay-text" title={replay.caption}>{replay.caption}</span>
          <small>{replay.lineDone}/{replay.lineTotal}</small>
        </span>
        <span className="lg-replay-bar"><i style={{ width: replayPct + '%' }} /></span>
      </span>}
    </button>
    <button className="lg-toggle" aria-expanded={false} aria-label={'Open ' + name} title="Expand line on canvas" onClick={onToggle}><Icon name="chevron" size={14} /></button>
  </div>;
}

function Frame({ item, viewport, node, layers, hasIn, hasOut, replayActive, replaySoft, selected, dimmed, onSelect, onToggle }: { item: Item; viewport?: { x: number; width: number }; node: WorkNode; layers: WorkLayers; hasIn: boolean; hasOut: boolean; replayActive: boolean; replaySoft: boolean; selected: boolean; dimmed: boolean; flag: string | null; onSelect: () => void; onToggle: () => void }) {
  const start = viewport ? Math.max(0, viewport.x - item.x) : 0;
  const end = viewport ? Math.min(item.width, viewport.x + viewport.width - item.x) : item.width;
  const header = viewport && end > start ? { marginLeft: start, width: end - start } : undefined;
  return <div className={'lg-frame' + (replayActive ? ' replay-active' : '') + (replaySoft ? ' replay-soft' : '')} data-node={item.id} data-kind="frame" style={place(item)} data-selected={selected || undefined} data-dimmed={dimmed || undefined}>
    {hasIn && <span className="lg-port in" aria-hidden="true" />}
    {hasOut && <span className="lg-port out" aria-hidden="true" />}
    <div className="lg-frame-head" style={header} data-compact={header && header.width < 840 || undefined}>
      <button className="lg-toggle open" aria-expanded aria-label={'Close ' + lineName(node)} title="Collapse line" onClick={onToggle}><Icon name="chevron" size={14} /></button>
      <button className="lg-main" aria-pressed={selected} aria-label={`Line of work: ${lineName(node)}`} onClick={onSelect} onDoubleClick={onToggle}>
        <strong title={lineName(node)}>{lineName(node)}</strong><span className="lg-facts">{lineFacts(layers, node).map(f => <span key={f} className={/failed|stale/.test(f) ? 'bad' : ''}>{f}</span>)}</span>
      </button>
    </div>
  </div>;
}

// A message, an activity or a step in the work column. A message and an activity open in place.
function WorkRow({ item, node, selected, dimmed, later, current, flag, waiting, onSelect, onHover, onToggle }: CardProps & { node: WorkNode; current: boolean; flag: string | null; waiting: boolean; onToggle: () => void }) {
  const can = node.level !== 'step' && node.children.length > 0;
  const bad = node.level === 'step' ? node.failed > 0 : node.level === 'ask' && node.state === 'failed';
  const meta = node.level === 'talk' ? [node.agent, plural(node.children.length, node.terminal ? 'command' : 'message'), plural(node.steps, 'step')].filter(Boolean).join(' · ')
    : node.level === 'ask' ? [node.agent, plural(node.steps, 'step'), took(node), askEnd(node)].filter(Boolean).join(' · ')
    : node.level === 'activity' ? [plural(node.steps, 'step'), node.rounds && node.rounds > 1 ? node.rounds + ' rounds' : '', node.failed ? node.failed + ' failed' : ''].filter(Boolean).join(' · ')
    : [node.outcome && node.outcome !== 'returned' && node.outcome !== 'said' ? (outcomes[node.outcome] ?? node.outcome) : '', clock(node.end, true)].filter(Boolean).join(' · ');
  return <div className={'graph-node lg-row level-' + node.level + (item.open ? ' open' : '') + (node.level === 'activity' && node.said ? ' narrated' : '') + (node.kind ? ' kind-' + node.kind : '') + (node.action ? ' action-' + node.action : '')} data-node={item.id} data-kind={node.level} style={place(item)}
    data-selected={selected || undefined} data-dimmed={dimmed || undefined} data-later={later || undefined} data-current={current || undefined} data-bad={bad || undefined} data-live={flag ? '' : undefined}
    onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}>
    {flag && <Flag text={flag} waiting={waiting} />}
    {can && <button className={'lg-toggle' + (item.open ? ' open' : '')} aria-expanded={!!item.open} aria-label={(item.open ? 'Close ' : 'Open ') + node.title} title={item.open ? 'Close' : node.level === 'talk' ? 'Show its messages' : node.level === 'ask' ? 'Show its activities' : 'Show its steps'} onClick={onToggle}><Icon name="chevron" size={13} /></button>}
    <button className="lg-main" aria-pressed={selected} aria-label={`${node.person ? 'Notebook work' : levelLabel[node.level]}: ${node.title}. ${meta}`} onClick={onSelect} onDoubleClick={can ? onToggle : undefined}>
      <span className="graph-node-icon"><Icon name={workIcon(node)} size={node.level === 'step' ? 12 : 14} stroke={1.8} /></span>
      <span className="lg-text"><strong className="lg-title" title={node.level === 'ask' ? node.text : node.said ?? node.record?.detail ?? node.title}>{node.level === 'activity' && node.said ? node.said : node.title}</strong>
        {node.level === 'activity' && node.said && <span className="lg-note">{clock(node.start, true)} · {node.title}</span>}
        {node.level === 'ask' && !item.open && node.answer && <span className="lg-answer">{gist(node.answer)}</span>}</span>
      <span className="lg-meta">{meta}</span>
    </button>
  </div>;
}

function FileCard({ item, artifact, category, holds, from, client, snapshot, near, selected, dimmed, later, replayHit, onSelect, onHover }: CardProps & { artifact?: GraphNode; category: FileKind; holds?: Holds; from?: string; client: BrowserClient; snapshot: WorkspaceSnapshot; near: boolean; replayHit?: boolean }) {
  const name = item.ref.split('/').at(-1)!, folder = item.ref.includes('/') ? item.ref.split('/').slice(0, -1).join('/') : '';
  const note = item.unrecorded ? 'No recorded step of this line touched it' : from ? 'From ' + from : item.existing ? 'Was here before; changed' : holds?.text ?? folder;
  return <button className={'graph-node lg-file tone-' + (category ?? 'other') + (item.figure ? ' figure' : '') + (replayHit ? ' replay-hit' : '')} data-node={item.id} data-kind="file" style={place(item)} aria-pressed={selected} aria-label={`${fileLabel(category)}: ${item.ref}. ${note}`}
    data-dimmed={dimmed || undefined} data-later={later || undefined} data-missing={item.unrecorded || (artifact && !artifact.exists) || undefined} onClick={onSelect}
    onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}>
    <span className="graph-node-icon"><Icon name={fileIcon(category)} size={14} stroke={1.8} /></span>
    <span className="lg-text"><strong className="lg-title" title={item.ref}>{name}</strong><span className="lg-note" title={holds?.text}>{note}</span></span>
    {item.figure && artifact && <CardPreview client={client} snapshot={snapshot} node={artifact} shown={near && !later} />}
  </button>;
}

function ClaimCard({ item, claim, selected, dimmed, later, onSelect, onHover }: CardProps & { claim: Claim }) {
  const staleFile = claim.trace?.files.find(f => f.later);
  const staleBy = staleFile?.changedByStep;
  const stale = staleBy ? 'Stale · changed by ' + staleBy.title : staleFile?.later === 'unverified' ? 'Evidence unavailable · verify source' : staleFile?.later === 'kept' ? 'Stale · newer file version kept' : staleFile?.later === 'written' ? 'Stale · file changed since' : '';
  const note = stale || grounds[claim.ground];
  return <button className={'graph-node lg-claim kind-' + claim.kind + (stale ? ' stale' : '') + (note ? ' has-note' : '')} data-node={item.id} data-kind={claim.kind} style={place(item)} aria-pressed={selected} aria-label={`${claim.kind === 'finding' ? 'Finding' : 'Choice'}: ${claim.text}${note ? '. ' + note : ''}`}
    data-dimmed={dimmed || undefined} data-later={later || undefined} data-ground={claim.ground} onClick={onSelect}
    onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}>
    <span className="graph-node-icon"><Icon name={stale ? 'info' : claim.kind === 'finding' ? 'check' : 'updown'} size={13} stroke={1.9} /></span>
    <span className="lg-text"><span className="lg-claim-text" title={claim.text}>{claim.text}</span>{note && <span className="lg-note warn" title={note}>{note}</span>}</span>
  </button>;
}

// Format inter-line flow badge with the real shared artifact filename, sized to fit cleanly inside its span.
function flowPillLabel(w: Wire, maxChars: number): string {
  if (w.kind !== 'flow' || !w.paths?.length) return w.label;
  const base = (p: string) => p.split('/').at(-1) ?? p;
  const first = base(w.paths[0]!);
  const suffix = w.paths.length > 1 ? ` +${w.paths.length - 1}` : '';
  const avail = Math.max(8, maxChars - suffix.length);
  const clipped = first.length > avail ? first.slice(0, avail - 1) + '…' : first;
  return clipped + suffix;
}

// Evaluate a point on a cubic Bezier curve at parameter t in [0, 1].
function cubicAt(t: number, p0: number, p1: number, p2: number, p3: number): number {
  const m = 1 - t;
  return m * m * m * p0 + 3 * m * m * t * p1 + 3 * m * t * t * p2 + t * t * t * p3;
}

// The lines between what is on screen: inter-line flows (rendered behind frames) and intra-frame
// file/work/claim connections (rendered inside frames).
function Wires({ layer, muted, scene, items, on, flowing, focusing, labels, dim, later, live }: { layer: 'flow' | 'inner'; muted: boolean; scene: Scene; items: Map<string, Item>; on: (w: Wire) => boolean; flowing: (w: Wire) => boolean; focusing: boolean; labels: boolean; dim: (id: string) => boolean; later: (w: Wire) => boolean; live: string | null }) {
  const subset = scene.wires.filter(w => layer === 'flow' ? w.kind === 'flow' : w.kind !== 'flow');
  if (!subset.length) return null;
  const few = subset.length <= 14;
  const arrowId = 'graph-arrow-' + layer, arrowOnId = 'graph-arrow-on-' + layer;
  return <svg className={'graph-edges layer-' + layer + (muted ? ' muted' : '')} width={scene.width} height={scene.height} aria-hidden="true" style={{ overflow: 'visible' }}>
    <defs>
      <marker id={arrowId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 9 5 0 9z" className="arrow" /></marker>
      <marker id={arrowOnId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 9 5 0 9z" className="arrow on" /></marker>
    </defs>
    {subset.map((w, idx) => {
      const a = items.get(w.from), b = items.get(w.to);
      if (!a || !b || later(w)) return null;
      const below = w.kind === 'flow' && b.y >= a.y + a.height;
      const forward = !below && a.x + a.width <= b.x, back = !below && b.x + b.width <= a.x;
      const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
      const over = w.kind === 'flow' && (forward || back) && scene.items.some(i => (i.kind === 'line' || i.kind === 'frame') && i !== a && i !== b && i.x > left && i.x < right && i.y < Math.max(a.y + a.height, b.y + b.height) && i.y + i.height > Math.min(a.y, b.y));
      const lit = on(w), activeFlow = flowing(w), off = (focusing && !lit) || dim(w.from) || dim(w.to);
      const pillText = flowPillLabel(w, over ? 26 : 16);
      const pillTitle = w.paths?.join('\n') ?? w.label;
      if (over) {
        const top = Math.min(a.y, b.y), lift = forward ? 48 : 72;
        const xa = forward ? a.x + a.width - 42 : a.x + 64, xb = forward ? b.x + 42 : b.x + b.width - 64;
        const mx = cubicAt(0.5, xa, xa, xb, xb), my = cubicAt(0.5, a.y, top - lift, top - lift, b.y - 2);
        const pillW = Math.max(64, pillText.length * 6.4 + 16);
        return <g key={w.id} data-label={w.label} data-kind={w.kind} className={'graph-edge ' + w.basis + ' wire-' + w.kind + (lit ? ' on' : '') + (activeFlow ? ' flowing' : '') + (off ? ' off' : '')}>
          <path d={`M${xa} ${a.y} C${xa} ${top - lift} ${xb} ${top - lift} ${xb} ${b.y - 2}`} markerEnd={lit ? `url(#${arrowOnId})` : `url(#${arrowId})`} />
          {labels && !off && (!muted || lit) && <g className="edge-pill" transform={`translate(${mx}, ${my})`}>
            <title>{pillTitle}</title>
            <rect x={-pillW / 2} y={-10} width={pillW} height={20} rx={10} />
            <text x={0} y={3.5} textAnchor="middle">{pillText}</text>
          </g>}
        </g>;
      }
      const level = (i: Item) => w.kind === 'flow' ? i.y + Math.min(i.height / 2, back ? 52 : 34) : i.y + i.height / 2;
      const x1 = forward ? a.x + a.width : back ? a.x : a.x + a.width / 2, y1 = forward || back ? level(a) : a.y + a.height;
      const x2 = forward ? b.x : back ? b.x + b.width : b.x + b.width / 2, y2 = forward || back ? level(b) : b.y;
      const bend = Math.max(36, Math.abs(x2 - x1) * 0.45) * (back ? -1 : 1);
      const cx1 = forward || back ? x1 + bend : x1, cy1 = forward || back ? y1 : y1 + Math.min(60, (y2 - y1) * 0.8);
      const cx2 = forward || back ? x2 - bend : x2, cy2 = forward || back ? y2 : y2 - Math.min(60, (y2 - y1) * 0.8);
      const ex = forward ? x2 - 2 : back ? x2 + 2 : x2, ey = forward || back ? y2 : y2 - 2;
      const d = `M${x1} ${y1} C${cx1} ${cy1} ${cx2} ${cy2} ${ex} ${ey}`;
      const show = labels && !off && ((w.kind === 'flow' && (!muted || lit)) || lit || (few && !focusing && w.kind !== 'rests'));
      const tPos = w.kind === 'flow' ? 0.5 : (idx % 2 === 0 ? 0.44 : 0.56);
      const mx = cubicAt(tPos, x1, cx1, cx2, ex), my = cubicAt(tPos, y1, cy1, cy2, ey);
      const pillW = Math.min(126, Math.max(54, pillText.length * 6.3 + 16));
      return <g key={w.id} data-label={w.label} data-kind={w.kind} className={'graph-edge ' + w.basis + ' wire-' + w.kind + (lit ? ' on' : '') + (activeFlow ? ' flowing' : '') + (off ? ' off' : '') + (live && (w.to === live || w.from === live) ? ' live' : '')}>
        <path d={d} markerEnd={lit ? `url(#${arrowOnId})` : `url(#${arrowId})`} />
        {show && (w.kind === 'flow'
          ? <g className="edge-pill" transform={`translate(${mx}, ${my})`}>
              <title>{pillTitle}</title>
              <rect x={-pillW / 2} y={-10} width={pillW} height={20} rx={10} />
              <text x={0} y={3.5} textAnchor="middle">{pillText}</text>
            </g>
          : <text x={mx} y={my - 5} textAnchor="middle">{w.label}</text>)}
      </g>;
    })}
  </svg>;
}

// The whole graph in small, with the part on screen outlined. Appears briefly only while panning/zooming an oversized canvas.
function MiniMap({ scene, view, canvas, dim, live, moves, onMove }: { scene: Scene; view: View; canvas: { current: HTMLDivElement | null }; dim: (id: string) => boolean; live: string | null; moves: number; onMove: (view: View) => void }) {
  const [awake, setAwake] = useState(false);
  useEffect(() => { if (!moves) return; setAwake(true); const timer = setTimeout(() => setAwake(false), 1200); return () => clearTimeout(timer); }, [moves]);
  const box = canvas.current?.getBoundingClientRect();
  if (!awake || !box || !scene.width) return null;
  const inside = view.x >= 0 && view.y >= 0 && view.x + scene.width * view.k <= box.width && view.y + scene.height * view.k <= box.height;
  if (inside) return null;
  const width = 188, height = Math.max(64, Math.min(120, width * scene.height / scene.width)), scale = Math.min((width - 12) / scene.width, (height - 12) / scene.height);
  const ox = (width - scene.width * scale) / 2, oy = (height - scene.height * scale) / 2;
  const frame = { x: ox + -view.x / view.k * scale, y: oy + -view.y / view.k * scale, w: box.width / view.k * scale, h: box.height / view.k * scale };
  function move(event: ReactPointerEvent<SVGSVGElement>) {
    const element = event.currentTarget, rect = element.getBoundingClientRect();
    element.setPointerCapture(event.pointerId);
    const go = (clientX: number, clientY: number) => { const gx = (clientX - rect.left - ox) / scale, gy = (clientY - rect.top - oy) / scale; onMove({ ...view, x: box!.width / 2 - gx * view.k, y: box!.height / 2 - gy * view.k }); };
    go(event.clientX, event.clientY);
    const drag = (e: PointerEvent) => go(e.clientX, e.clientY);
    const stop = () => { element.removeEventListener('pointermove', drag); element.removeEventListener('pointerup', stop); };
    element.addEventListener('pointermove', drag); element.addEventListener('pointerup', stop);
  }
  return <div className={'graph-map' + (awake ? ' awake' : '')} aria-hidden="true">
    <svg width={width} height={height} onPointerDown={move}>
      {scene.items.filter(i => i.kind !== 'label').map(i => <rect key={i.id} className={'map-' + i.kind + (dim(i.id) ? ' off' : '') + (live === i.id ? ' live' : '')} x={ox + i.x * scale} y={oy + i.y * scale} width={Math.max(2, i.width * scale)} height={Math.max(1.5, i.height * scale)} rx={1.5} />)}
      <rect className="graph-map-frame" x={frame.x} y={frame.y} width={frame.w} height={frame.h} rx={3} />
    </svg>
  </div>;
}

// The person's own place to read what is chosen: a level of the work with what it holds, a step's
// record as it was kept, a file with its kept version, or a statement with what it rests on.
function Inspector({ target, layers, open, process, turns, notesText, holds, newest, waiting, client, snapshot, principalId, workspace, cursor, agentOf, onStudio, onAgent, onSelect, onToggleLine, onOpenAll, onClose }: {
  target: Target; layers: WorkLayers; open: ReadonlySet<string>; process: Graph; turns: GraphTurn[]; notesText: string; holds: (path: string) => Holds | undefined; newest: (path: string) => GraphNode | undefined; waiting?: NonNullable<GraphNode['waiting']>;
  client: BrowserClient; snapshot: WorkspaceSnapshot; principalId?: string; workspace: () => string; cursor: number | null; agentOf: (conversationId: string) => string | undefined;
  onStudio: (compositionId: string, viewId?: string) => void; onAgent: (conversationId?: string) => void; onSelect: (id: string) => void; onToggleLine: (id: string, wanted?: boolean) => void; onOpenAll: (id: string) => void; onClose: () => void;
}) {
  const shell = useContext(ShellContext);
  const [placing, setPlacing] = useState(false), [problem, setProblem] = useState('');
  void principalId;
  async function openFile(path: string) {
    setPlacing(true); setProblem('');
    try { const placed = await openInWorkspace(client, snapshot, workspace(), path); if (placed) onStudio(placed.compositionId, placed.viewId); else setProblem('Rho has no viewer for this kind of file yet.'); }
    catch (error) { setProblem(error instanceof Error ? error.message : 'It could not be opened in the workspace.'); }
    finally { setPlacing(false); }
  }
  const node = target.kind === 'work' ? target.node : null, claim = target.kind === 'claim' ? target.claim : null, talk = target.kind === 'talk' ? target.talk : null;
  const artifact = target.kind === 'file' ? layers.artifacts.get(target.path) : undefined;
  const category = target.kind === 'file' ? artifact?.category ?? kindOf(target.path) : null;
  const lineId = target.kind === 'file' ? target.line : claim ? claim.line : talk ? talk.line : node ? ancestors(layers, node.id).find(id => layers.nodes.get(id)!.level === 'line') : undefined;
  const line = lineId ? layers.nodes.get(lineId) : undefined;
  const work = (id: string) => layers.nodes.get(id);
  const link = (id: string, icon: IconName, text: string, note?: string) => <li key={id}><button className="graph-link" onClick={() => onSelect(id)}><Icon name={icon} size={14} /><span>{text}</span></button>{note && <small>{note}</small>}</li>;
  const fileLink = (path: string, note?: string) => link((lineId ?? '') + '|' + path, fileIcon(layers.artifacts.get(path)?.category ?? kindOf(path)), path, note);
  // Where a node sits: the line, message and activity above it.
  const above = node ? ancestors(layers, node.id).slice(1).filter(id => id !== layers.root).reverse() : talk && line && (line.conversations?.length ?? 0) > 1 ? [line.id] : [];
  const title = node ? (node.level === 'step' && node.run ? 'Ran a command' : node.level === 'ask' ? (node.terminal ? node.title : 'You asked') : lineName(node)) : talk ? talk.title : claim ? (line ? lineName(line) : 'In the notes') : target.kind === 'file' ? target.path.split('/').at(-1)! : '';
  const kind = node ? (node.terminal ? (node.level === 'ask' ? 'Terminal' : 'Line of work · in a terminal') : node.level === 'line' && node.quiet ? 'Conversation' : levelLabel[node.level]) : talk ? (talk.terminal ? 'Terminal' : 'Conversation') : claim ? (claim.kind === 'finding' ? 'Finding' : 'Choice') + ' · in the notes' : fileLabel(category);
  const icon = node ? workIcon(node) : talk ? (talk.terminal ? 'monitor' : 'chat') : claim ? (claim.kind === 'finding' ? 'check' : 'updown') : fileIcon(category);

  return <aside className="graph-inspector" aria-label={kind + ' ' + title}>
    <header className="graph-inspector-head">
      <span className={'graph-node-icon tone-' + (target.kind === 'file' ? category ?? 'other' : node?.level === 'ask' ? 'question' : 'run')}><Icon name={icon} size={16} stroke={1.8} /></span>
      <div><small>{kind}</small><h2 title={title}>{title}</h2>{target.kind === 'file' && <p>{target.path}</p>}</div>
      <button className="icon-button" aria-label="Close" onClick={onClose}><Icon name="close" size={17} /></button>
    </header>
    <div className="graph-inspector-body">
      {above.length > 0 && <nav className="lg-above" aria-label="Where this is">{above.map(id => <button key={id} className="graph-link" onClick={() => onSelect(id)}><span>{lineName(work(id)!)}</span></button>)}</nav>}
      {waiting && <Choice key={waiting.permission} waiting={waiting} client={client} projectId={snapshot.project.id} />}
      {talk && <TalkSaid talk={talk} layers={layers} onAgent={onAgent} link={link} fileLink={fileLink} />}
      {node?.level === 'line' && <LineSaid node={node} layers={layers} isOpen={open.has(node.id)} onToggle={() => onToggleLine(node.id)} onSelect={onSelect} onOpenAll={onOpenAll} onAgent={onAgent} link={link} />}
      {node?.level === 'ask' && <section className="graph-said"><p className="graph-question">{node.text}</p>
        <p className="graph-facts">{[node.agent, askEnd(node), took(node) && 'took ' + took(node), plural(node.steps, 'recorded step')].filter(Boolean).join(' · ')}</p>
        {node.answer && <div className="graph-answer"><AgentMarkdown text={node.answer} streaming={node.state === 'running'} /></div>}
        <div className="graph-actions">{!node.terminal && <button onClick={() => onAgent(node.conversationId)}><Icon name="prompt" size={15} />Show the conversation</button>}{node.steps > 0 && <button onClick={() => onOpenAll(node.id)}><Icon name="list" size={15} />Show every step</button>}</div>
        {node.children.length > 0 && <><h3 className="caption">What it did</h3><ol className="graph-relations">{node.children.map(id => link(id, workIcon(work(id)!), work(id)!.title, plural(work(id)!.steps, 'step')))}</ol></>}</section>}
      {node?.level === 'activity' && <section className="graph-said">
        {node.said && <blockquote className="lg-quote">{node.said}<cite>{node.agent ?? 'The Agent'}, before it began</cite></blockquote>}
        <p className="graph-facts">{[plural(node.steps, 'recorded step'), node.edits ? plural(node.edits, 'edit') : '', node.runs ? plural(node.runs, 'run') : '', node.cells ? plural(node.cells, 'cell') : '', node.failed ? node.failed + ' refused, failed or unknown' : '', took(node), clock(node.start, true)].filter(Boolean).join(' · ')}</p>
        <Touched layers={layers} under={node.id} fileLink={fileLink} />
        <h3 className="caption">Its steps, as recorded</h3><ol className="lg-steps">{node.children.map(id => { const s = work(id)!; return <li key={id} data-bad={s.failed > 0 || undefined}><time>{clock(s.end, true)}</time><button className="graph-link" onClick={() => onSelect(id)}><Icon name={stepIcon(s)} size={13} /><span>{s.title}</span></button></li>; })}</ol></section>}
      {node?.level === 'step' && <StepSaid node={node} turns={turns} layers={layers} client={client} snapshot={snapshot} cursor={cursor} fileLink={fileLink} />}
      {claim && <ClaimSaid claim={claim} notesText={notesText} layers={layers} client={client} snapshot={snapshot} agentOf={agentOf} onAgent={onAgent} onSelect={onSelect} fileLink={fileLink} openPath={path => shell?.openPath?.(path)} onOpenNotes={() => void openFile('project-notes.md')} />}
      {target.kind === 'file' && <FileSaid path={target.path} line={line} layers={layers} process={process} node={newest(target.path)} holds={holds(target.path)} client={client} snapshot={snapshot} cursor={cursor} placing={placing} onOpen={() => void openFile(target.path)} onSelect={onSelect} onReview={id => shell?.openReview?.(id)} />}
      {problem && <p className="canvas-note" role="alert">{problem}</p>}
    </div>
  </aside>;
}

// The files a piece of work used and made, each with what the record says was done to it.
function Touched({ layers, under, fileLink }: { layers: WorkLayers; under: string; fileLink: (path: string, note?: string) => ReactNode }) {
  const byPath = new Map<string, Map<string, number>>();
  for (const t of layers.touches) if (!isNotes(t.path) && ancestors(layers, t.work).includes(under)) { const verbs = byPath.get(t.path) ?? new Map<string, number>(); verbs.set(t.verb, (verbs.get(t.verb) ?? 0) + 1); byPath.set(t.path, verbs); }
  if (!byPath.size) return null;
  return <><h3 className="caption">Files it touched</h3><ul className="graph-relations">{[...byPath].map(([path, verbs]) => fileLink(path, [...verbs].map(([verb, n]) => verb + (n > 1 ? ' ' + n + '×' : '')).join(' · ')))}</ul></>;
}

function LineSaid({ node, layers, isOpen, onToggle, onSelect, onOpenAll, onAgent, link }: { node: WorkNode; layers: WorkLayers; isOpen: boolean; onToggle: () => void; onSelect: (id: string) => void; onOpenAll: (id: string) => void; onAgent: (conversationId?: string) => void; link: (id: string, icon: IconName, text: string, note?: string) => ReactNode }) {
  const claims = layers.claims.filter(c => c.line === node.id), files = lineFiles(layers, node.id), todos = node.section?.statements.filter(s => s.kind === 'todo') ?? [];
  const into = flows(layers).filter(f => f.to === node.id), out = flows(layers).filter(f => f.from === node.id), talks = talksOf(layers, node.id);
  void onSelect;
  return <section className="graph-said">
    {node.said && <p className="graph-question">{node.said}</p>}
    <p className="graph-facts">{[...lineFacts(layers, node), node.agents?.join(', '), todos.length ? `${todos.filter(t => t.done).length} of ${todos.length} to-dos done` : ''].filter(Boolean).join(' · ')}</p>
    <div className="graph-actions">
      <button onClick={onToggle}><Icon name="layout" size={15} />{isOpen ? 'Collapse on canvas' : 'Expand on canvas'}</button>
      {node.steps > 0 && <button onClick={() => onOpenAll(node.id)}><Icon name="list" size={15} />Show every step</button>}
      {node.conversations?.find(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:')) && <button onClick={() => onAgent(node.conversations!.find(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:')))}><Icon name="prompt" size={15} />Show the conversation</button>}
    </div>
    {!node.section && !node.quiet && <p className="muted">The notes have no section for this work, so nothing says what was concluded from it.</p>}
    {claims.length > 0 && <><h3 className="caption">Concluded in the notes</h3><ul className="graph-relations lg-claims">{claims.map(c => {
      const sf = c.trace?.files.find(f => f.later);
      const staleNote = sf?.changedByStep ? 'Stale · changed by ' + sf.changedByStep.title : sf?.later === 'unverified' ? 'Evidence unavailable · verify source' : sf ? 'Stale · underlying file changed' : '';
      return link(c.id, sf ? 'info' : c.kind === 'finding' ? 'check' : 'updown', c.text, staleNote || grounds[c.ground] || undefined);
    })}</ul></>}
    {files.made.length > 0 && <><h3 className="caption">Made</h3><ul className="graph-relations">{files.made.map(f => link(node.id + '|' + f.path, fileIcon(layers.artifacts.get(f.path)?.category ?? null), f.path, f.existing ? 'was here before' : undefined))}</ul></>}
    {into.length > 0 && <><h3 className="caption">Builds on</h3><ul className="graph-relations">{into.map(f => link(f.from, 'workflow', lineName(layers.nodes.get(f.from)!), plural(f.paths.length, 'file')))}</ul></>}
    {out.length > 0 && <><h3 className="caption">Built on by</h3><ul className="graph-relations">{out.map(f => link(f.to, 'workflow', lineName(layers.nodes.get(f.to)!), plural(f.paths.length, 'file')))}</ul></>}
    {talks.length > 1 ? <><h3 className="caption">Conversations</h3><ol className="graph-relations">{talks.map(t => link(talkId(t.id), t.terminal ? 'monitor' : 'chat', t.title, dayOf(t.start) + ' · ' + plural(t.asks.length, t.terminal ? 'command' : 'message')))}</ol></>
      : <><h3 className="caption">{node.terminal ? 'Commands' : 'Messages'}</h3><ol className="graph-relations">{node.children.map(id => { const ask = layers.nodes.get(id)!; return link(id, 'question', ask.terminal ? clock(ask.start, true) + ' · ' + ask.title : ask.title, [plural(ask.steps, 'step'), askEnd(ask)].filter(Boolean).join(' · ')); })}</ol></>}
  </section>;
}

// One conversation of a line of work: its messages in order and the files it changed.
function TalkSaid({ talk, layers, onAgent, link, fileLink }: { talk: Talk; layers: WorkLayers; onAgent: (conversationId?: string) => void; link: (id: string, icon: IconName, text: string, note?: string) => ReactNode; fileLink: (path: string, note?: string) => ReactNode }) {
  const mine = new Set(talk.asks.map(a => a.id)), changed = new Map<string, number>();
  for (const t of layers.touches) if (t.makes && !isNotes(t.path) && ancestors(layers, t.work).some(id => mine.has(id))) changed.set(t.path, (changed.get(t.path) ?? 0) + 1);
  return <section className="graph-said">
    <p className="graph-facts">{[talk.agent, daysOf(talk.start, talk.end), plural(talk.asks.length, talk.terminal ? 'command' : 'message'), plural(talk.steps, 'recorded step'), talk.failed ? talk.failed + ' refused, failed or unknown' : '', changed.size ? plural(changed.size, 'file') + ' changed' : '', talk.running ? 'working now' : ''].filter(Boolean).join(' · ')}</p>
    {!talk.terminal && <div className="graph-actions"><button onClick={() => onAgent(talk.id)}><Icon name="prompt" size={15} />Show the conversation</button></div>}
    <h3 className="caption">{talk.terminal ? 'Commands' : 'Messages'}</h3><ol className="graph-relations lg-asks">{talk.asks.map(ask => link(ask.id, 'question', ask.title, [clock(ask.start), plural(ask.steps, 'step'), askEnd(ask)].filter(Boolean).join(' · ')))}</ol>
    {changed.size > 0 && <><h3 className="caption">Files it changed</h3><ul className="graph-relations">{[...changed].map(([path, n]) => fileLink(path, n > 1 ? n + '×' : undefined))}</ul></>}
  </section>;
}

// One step as the record kept it: what the Agent called, with what, how it ended and what it printed.
function StepSaid({ node, turns, layers, client, snapshot, cursor, fileLink }: { node: WorkNode; turns: GraphTurn[]; layers: WorkLayers; client: BrowserClient; snapshot: WorkspaceSnapshot; cursor: number | null; fileLink: (path: string, note?: string) => ReactNode }) {
  const step = node.record!, run = node.run, touched = layers.touches.filter(t => t.work === node.id);
  // The version of a file kept right after this step, when the record kept one.
  const evidence = turns.find(t => t.conversationId + '/' + t.turn.id === node.turn)?.turn.evidence;
  const kept = step.id ? evidence?.records.filter(r => r.phase.split(':')[1] === step.id).flatMap(r => r.snapshots.map(s => ({ path: r.path, ...s }))).filter(s => cursor === null || Date.parse(s.observedAt) <= cursor) ?? [] : [];
  const output = run?.output ?? (step.output ? { text: step.output.text, lines: step.output.lines, cut: step.output.cut } : undefined);
  const terminal = step.terminal;
  const facts = [node.action === 'say' ? node.agent ?? 'The Agent' : terminal ? 'Terminal' : step.tool, terminal ? (terminal.cwd ? 'in ' + terminal.cwd + '/' : 'in the project folder') : '', step.operation, node.outcome && node.outcome !== 'said' ? (run?.end ?? outcomes[node.outcome] ?? node.outcome) : '', run?.durationMs ? 'took ' + durationText(run.durationMs) : '', clock(node.end, true)].filter(Boolean).join(' · ');
  return <section className="graph-said">
    {node.said && <p className="lg-purpose">{node.said}</p>}
    {node.action === 'say' || node.action === 'error' ? <div className="graph-answer"><AgentMarkdown text={step.text ?? ''} streaming={false} /></div>
      : run ? <pre className="graph-command" title={run.ran}>{run.command}</pre>
      : step.detail ? <pre className="graph-command">{step.detail}</pre> : null}
    <p className="graph-facts">{facts}</p>
    {run?.ran && run.ran !== run.command && <p className="graph-facts">As run: <code>{run.ran}</code></p>}
    {terminal ? <><h3 className="caption">Printed</h3><div className="graph-terminal-output"><TerminalOutput client={client} projectId={snapshot.project.id}
        command={{ commandId: terminal.commandId, output: step.output?.text ?? '', outputBytes: step.output?.bytes ?? 0, stored: terminal.stored, screens: terminal.screens, state: node.outcome === 'requested' ? 'running' : 'exited', problem: terminal.problem }} /></div></>
      : output && <><h3 className="caption">{output.text ? output.cut ? `Printed · last ${output.text.split('\n').length} of ${output.lines} lines` : 'Printed' : 'Printed nothing'}</h3>{output.text && <pre className="graph-output" ref={atEnd}>{output.text}</pre>}</>}
    {touched.length > 0 && <><h3 className="caption">Files in this step</h3><ul className="graph-relations lg-file-list">{[...new Set(touched.map(t => t.path))].map(path => {
      const notes = touched.filter(t => t.path === path).map(t => {
        const b = touchBasisNote(t);
        return t.verb === 'concurrent_changed' ? 'concurrent change' : t.verb + (b ? ' · ' + b : '');
      });
      return fileLink(path, [...new Set(notes)].join(', '));
    })}</ul></>}
    {kept.map(s => <div key={s.path + s.resource.version} className="lg-kept"><h3 className="caption">{s.path} as kept after this step</h3><Snapshot client={client} projectId={snapshot.project.id} resource={s.resource} path={s.path} /></div>)}
    {node.action !== 'say' && node.action !== 'error' && !run && !step.detail && !output && !kept.length && <p className="muted">The record keeps no more of this step than that it happened and how it ended.</p>}
  </section>;
}

// A statement of the notes with the record behind it: the files it names as the versions kept
// then, the steps that made them, and the step that wrote the statement.
function ClaimSaid({ claim, notesText, layers, client, snapshot, agentOf, onAgent, onSelect, fileLink, openPath, onOpenNotes }: { claim: Claim; notesText: string; layers: WorkLayers; client: BrowserClient; snapshot: WorkspaceSnapshot; agentOf: (conversationId: string) => string | undefined;
  onAgent: (conversationId?: string) => void; onSelect: (id: string) => void; fileLink: (path: string, note?: string) => ReactNode; openPath: (path: string) => void; onOpenNotes: () => void }) {
  const birthCutoff = claim.substantiveAt ?? claim.trace?.written?.at ?? Infinity;
  // Trace provenance up to the claim's substantive birth time so later overwrites don't masquerade
  // as the work that originally produced this claim; later overwrites appear under "Changed since".
  const behind = useMemo(() => support(layers, claim.paths, birthCutoff), [layers, claim, birthCutoff]);
  const steps = [...behind.work].map(id => layers.nodes.get(id)).filter((n): n is WorkNode => !!n).sort((a, b) => a.start - b.start);
  const parts = [...new Set(steps.map(s => s.level === 'step' ? s.parent! : s.id))].map(id => layers.nodes.get(id)!);
  const written = claim.trace?.written, line = layers.nodes.get(claim.line);
  const staleFiles = claim.trace?.files.filter(f => f.later) ?? [];
  const resolvedLine = useMemo(() => claim.quote && notesText ? resolveQuoteLine(notesText, claim.quote, claim.statement.line) + 1 : claim.statement.line + 1, [claim, notesText]);
  return <section className="graph-said meaning-said">
    {claim.kind === 'choice' ? <ChoiceOptions statement={claim.statement} trace={claim.trace} conversationId={line?.section?.conversationId ?? null} client={client} projectId={snapshot.project.id} onPath={openPath} onSent={id => onAgent(id)} />
      : <p className="meaning-statement">{claim.text}</p>}
    {staleFiles.length > 0 && <div className="claim-stale-box" role="status">
      <div className="claim-stale-head"><Icon name="info" size={14} stroke={2} /><strong>{staleFiles.some(f => f.later === 'unverified') ? 'Underlying evidence needs verification' : 'Underlying files changed since this was written'}</strong></div>
      <ul className="claim-stale-list">{staleFiles.map(sf => <li key={sf.path}>
        <span className="claim-stale-file"><code>{sf.path}</code><span>{sf.later === 'unverified' ? 'missing or unverified' : sf.later === 'kept' ? 'newer snapshot kept' : 'modified on disk'}</span></span>
        {sf.changedByStep && <button type="button" className="claim-stale-jump" onClick={() => onSelect(sf.changedByStep!.stepId)}>
          <Icon name="run" size={13} /><span>Changed by: {sf.changedByStep.title}</span><Icon name="chevron" size={12} />
        </button>}
      </li>)}</ul>
    </div>}
    <div className="meaning-trace meaning-rests">
      <h3 className="caption">Rests on</h3>
      {claim.paths.length ? <ul className="graph-relations lg-file-list">{claim.paths.map(path => { const f = claim.trace?.files.find(x => x.path === path); return fileLink(path, f ? (f.kept ? 'Traced version · ' + clock(f.kept.at) : 'No version traced to this note') + (f.changedByStep ? ' · changed since by ' + f.changedByStep.title : f.later === 'unverified' ? ' · missing or unverified' : f.later === 'kept' ? ' · newer version kept since' : f.later === 'written' ? ' · written again since' : '') : undefined); })}</ul>
        : <p className="graph-facts">It names no file, so nothing in the record can be tied to it.</p>}
    </div>
    {claim.paths.length > 0 && <div className="meaning-trace">
      <h3 className="caption">The recorded work behind it</h3>
      {steps.length ? <><p className="graph-facts">{plural(steps.length, 'recorded step')} in {plural(parts.length, 'activity', 'activities')} made {behind.paths.size === 1 ? 'this file' : 'these files and what they were made from'}. The record says these steps made the files, not that the statement follows from them.</p>
        <ol className="graph-relations">{parts.map(p => <li key={p.id}><button className="graph-link" onClick={() => onSelect(p.id)}><Icon name={workIcon(p)} size={14} /><span>{p.title}</span></button><small>{plural(steps.filter(s => s.parent === p.id || s.id === p.id).length, 'step')}</small></li>)}</ol></>
        : <p className="graph-facts">No recorded step made {claim.paths.length === 1 ? 'this file' : 'these files'}.</p>}
      {behind.open.filter(p => !claim.paths.includes(p) || steps.length > 0).length > 0 && <p className="graph-facts">Upstream source files (not created in this record): {behind.open.map(p => p.split('/').at(-1)).join(', ')}.</p>}
    </div>}
    <div className="meaning-trace">
      <h3 className="caption">Where the statement comes from</h3>
      <p className="graph-facts">{written ? <>Written by {agentOf(written.conversationId) ?? 'the Agent'} at {clock(written.at, true)}, first in version {written.version} of {written.of} of the notes that the Agent's record kept (line {resolvedLine}).</>
        : claim.substantiveAt ? <>Anchored in project-notes.md (line {resolvedLine}), substantive content tracked since {dayOf(claim.substantiveAt)} {clock(claim.substantiveAt)}.</>
        : <>In project-notes.md (line {resolvedLine}). No version of the notes that the Agent's record kept holds this.</>}</p>
      <div className="graph-actions"><button onClick={onOpenNotes}><Icon name="document" size={15} />Open project notes (line {resolvedLine})</button>{claim.written && <button onClick={() => onSelect(claim.written!)}><Icon name="graph" size={15} />Show the step that wrote it</button>}
        {!claim.written && line?.section?.conversationId && <button onClick={() => onAgent(line.section!.conversationId!)}><Icon name="prompt" size={15} />Show the conversation</button>}</div>
    </div>
  </section>;
}

// A file: what it holds, the version kept, what happened to it step by step, and what rests on it.
function FileSaid({ path, line, layers, process, node, holds, client, snapshot, cursor, placing, onOpen, onSelect, onReview }: { path: string; line?: WorkNode; layers: WorkLayers; process: Graph; node?: GraphNode; holds?: Holds; client: BrowserClient; snapshot: WorkspaceSnapshot; cursor: number | null; placing: boolean;
  onOpen: () => void; onSelect: (id: string) => void; onReview: (id: string) => void }) {
  void process;
  const shown = node && cursor !== null && (node.capturedAt ?? 0) > cursor ? undefined : node;
  // A review is bound to one kept version of the file; every kept version's reviews are listed.
  const keptVersions = shown?.versions?.map(v => v.resource) ?? (shown?.resource ? [shown.resource] : []), isKept = (r: any) => !!r && keptVersions.some(v => v.id === r.id && v.version === r.version);
  const related = snapshot.annotations.filter((t: any) => isKept(t.anchor?.resource) || t.messages?.some((m: any) => m.resources?.some(isKept)));
  const touches = layers.touches.filter(t => t.path === path), claims = layers.claims.filter(c => c.paths.includes(path));
  const lineOf = (work: string) => ancestors(layers, work).find(id => layers.nodes.get(id)!.level === 'line');
  return <>
    {holds?.text && <p className="meaning-statement">{holds.text}</p>}
    <p className="graph-facts">{shown?.resource ? (shown.versions ? `Newest of ${shown.versions.length} versions kept, ` : 'Version kept ') + new Date(shown.capturedAt!).toLocaleString('en-US', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) + (shown.bytes !== undefined ? ' · ' + size(shown.bytes) : '') : node ? node.gap ?? 'No version of this file was kept.' : 'No recorded step touched this file; the notes name it.'}</p>
    {shown?.resource && <Snapshot client={client} projectId={snapshot.project.id} resource={shown.resource} path={path} />}
    <div className="graph-actions">{node?.exists && <button className="primary" disabled={placing} onClick={onOpen}><Icon name="layout" size={15} />{placing ? 'Opening…' : 'Open current file in workspace'}</button>}</div>
    {related.map((t: any) => <button key={t.annotationId} onClick={() => onReview(t.annotationId)}>Review: {t.messages[0].draft.text.slice(0, 70)}</button>)}
    {node && !node.exists && <p className="muted">This file was not in the project folders when they were last read. It may have been moved or removed.</p>}
    {claims.length > 0 && <section><h3 className="caption">Concluded from it</h3><ul className="graph-relations lg-claims">{claims.map(c => <li key={c.id}><button className="graph-link" onClick={() => onSelect(c.id)}><Icon name={c.kind === 'finding' ? 'check' : 'updown'} size={14} /><span>{c.text}</span></button></li>)}</ul></section>}
    {touches.length > 0 && <section><h3 className="caption">What happened to it</h3><ol className="graph-history">{touches.map((t, i) => { const w = layers.nodes.get(t.work), other = lineOf(t.work), basisNote = touchBasisNote(t); return <li key={i} className={t.verb === 'concurrent_changed' ? 'concurrent' : undefined}><time>{clock(t.at)}</time><span>{t.verb === 'concurrent_changed' ? 'concurrent change' : t.verb}{basisNote ? ' · ' + basisNote : ''}{other && line && other !== line.id ? ' · in ' + layers.nodes.get(other)!.title : ''}</span>{w && <button className="graph-link" onClick={() => onSelect(w.id)}>{w.title}</button>}</li>; })}</ol></section>}
  </>;
}

// A native permission the Agent waits on, answered where the step it asks about is drawn. The
// same choice as the Agent panel's; the answer goes to the Agent's own permission request.
function Choice({ waiting, client, projectId }: { waiting: NonNullable<GraphNode['waiting']>; client: BrowserClient; projectId: string }) {
  const [sending, setSending] = useState(''), [problem, setProblem] = useState('');
  function choose(optionId: string) {
    setSending(optionId); setProblem('');
    client.call('conversation.permission', { projectId, conversationId: waiting.conversationId, turnId: waiting.turn, permissionId: waiting.permission, optionId })
      .catch(error => { setSending(''); setProblem(error instanceof Error ? error.message : 'The choice could not be sent.'); });
  }
  return <section className="turn-permission graph-choice" role="group" aria-label="Agent permission">
    <p className="permission-caption"><span aria-hidden="true" />Needs your choice</p>
    <p className="permission-title">{waiting.title}</p>
    <div>{waiting.options.map(option => <button key={option.id} className="small-button" disabled={!!sending} onClick={() => choose(option.id)}>{option.name}</button>)}</div>
    {problem && <p className="inline-error" role="alert">{problem}</p>}
  </section>;
}

// The Overview's glance at the same record: the timeline without its controls, and the way to
// the Graph. It reads the conversations as the Graph does, and shows nothing until they are read.
export function WorkStrip({ client, snapshot, files, onOpen, onConversations }: { initialResource?: {id:string;version:string}|null; client: BrowserClient; snapshot: WorkspaceSnapshot; files: ProjectFiles; onOpen: () => void; onConversations: () => void }) {
  const serverProj = useGraphProjection(client, snapshot, false);
  const useFallback = !serverProj.supported;
  const fallbackSnapshot = useMemo(() => (useFallback ? snapshot : { ...snapshot, conversations: [] }), [useFallback, snapshot]);
  const { turns: messages, loading: fallbackLoading } = useTurns(client, fallbackSnapshot);
  const terminalTurns = useTerminalTurns(client, fallbackSnapshot, messages);
  const notebook = useNotebookTurns(client, fallbackSnapshot, terminalTurns);
  const turns = serverProj.supported ? serverProj.turns : notebook.turns;
  const loading = serverProj.supported ? serverProj.loading : (fallbackLoading || notebook.loading);
  const { marks: allMarks } = useEventMarks(client, snapshot, turns);
  const marks = useMemo(() => withoutGraphMarks(allMarks, turns), [allMarks, turns]);
  const stripFiles = useMemo(() => (serverProj.supported && serverProj.files.length ? serverProj.files : files.files.map(f => ({ path: f.path, bytes: f.bytes, modifiedAt: f.modifiedAt, category: f.category }))), [serverProj.supported, serverProj.files, files.files]);
  const graph = useMemo(() => buildWorkGraph({
    turns,
    files: stripFiles,
    project: snapshot.project,
    kindOf,
    ...(serverProj.supported ? { cells: serverProj.cells, scriptAst: serverProj.scriptAst } : {}),
    now: Date.now(),
  }), [turns, stripFiles, snapshot.project, serverProj.supported, serverProj.revision]);
  if (loading) return null;
  if (!graph.events.length && !marks.length) return null;
  const files_ = graph.nodes.filter(n => n.kind === 'file' && n.events.some(e => e.action === 'edit' || e.action === 'write' || e.action === 'changed')).length;
  const last = Math.max(graph.events.at(-1)?.at ?? 0, marks.at(-1)?.at ?? 0), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(last).setHours(0, 0, 0, 0)) / 864e5);
  const lastWords = (days === 0 ? 'today' : days === 1 ? 'yesterday' : new Date(last).toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(new Date(last).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })) + ' at ' + clock(last);
  const conversations = new Set(turns.filter(t => !t.terminal && !t.person).map(t => t.conversationId)).size, yours = marks.some(m => m.who === 'person') || turns.some(t => t.person || (t.terminal && t.turn.by === personPrincipal));
  const staleCount = serverProj.claims.filter(c => c.stale).length;
  const title = !graph.events.length ? 'What you did' : yours ? 'What you and the Agent did' : 'What the Agent did';
  return <section className="project-section work-strip" aria-labelledby="work-strip-title">
    {/* Questions and commands are counted by the kinds under the heading; the line keeps the rest. */}
    <div className="section-heading"><div><h2 id="work-strip-title">{title}</h2>
      <p className="work-strip-line">{conversations > 0 && <><button className="text-button" onClick={onConversations}>{conversations} {conversations === 1 ? 'conversation' : 'conversations'}</button> · {files_} {files_ === 1 ? 'file' : 'files'} changed · </>}{staleCount > 0 && <><button className="text-button work-strip-stale" onClick={onOpen}>{plural(staleCount, 'stale claim')}</button> · </>}last {lastWords}</p></div>
      {graph.events.length > 0 && <button className="text-button" onClick={onOpen}>Open the Graph <Icon name="chevron" size={12} /></button>}</div>
    <Timeline graph={graph} marks={marks} cursor={null} playing={false} running={false} speed={1} onSpeed={() => undefined} onCursor={() => undefined} onPlay={() => undefined} compact />
  </section>;
}

function ObservationWarning({ issues }: { issues: string[] }) {
  if (!issues.length) return null;
  const messages = [...new Set(issues)];
  return <div className="graph-coverage" role="status">
    <strong>Partial work history. </strong>{messages[0]}
    {messages.length > 1 && <details><summary>Other observation limits</summary>
      {messages.slice(1).map(text => <div key={text}>{text}</div>)}</details>}
  </div>;
}
