import { getLanguage } from './i18n/index.js';
import { viewTitle } from './i18n/view-title.js';
import { uiText } from './i18n/messages.js';
import { lazy, Suspense, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent as ReactKeyboardEvent, type PointerEvent as ReactPointerEvent } from 'react';
import type { BrowserClient, CompositionSummary, WorkspaceSnapshot } from '../src/browser.js';
import { buildWorkGraph, consoleRun, type GraphEvent, type GraphTurn } from '../src/work-graph.js';
import { withActiveTurn } from '../src/graph-updates.js';
import { turnsAt } from '../src/replay.js';
import { chapters, studioMessages, type Chapter } from '../src/studio-chapters.js';
import { fileStacks } from '../src/shell-layout.js';
import { studioAt, studioFiles, studioRows, studioCodeRows, studioMaterials, studioPlotRows, studioIds, studioMerge, studioTree, studioWidths, studioLimits, type StudioCell, type StudioFile, type StudioPlot } from '../src/studio-layout.js';
import { addInto, dockView, type LayoutNode, type LayoutTree } from '../src/shell-layout.js';
import { askedAbout } from '../src/asking.js';
import { capturable, tablePath, kindOf, type ProjectFiles } from './sources.js';
import type { AgentNow } from './agent-now.js';
import { isStudioPanel } from './studio-panel.js';
import { FlowMessage, useFlowRows, type Flow } from './studio-flow.js';
import { ProcessContext, studioViewId as viewId, type Process } from './process-context.js';
import { compositionName, fileKey, processConversation } from './canvas.js';
import { TimeControls, useTimeWindow } from './studio-time.js';
import { useRegisterStudioToolbar, type StudioReplayGroup, type StudioToolbarState, type StudioWindowGroup } from './studio-toolbar.js';
import { resolveWorkspacePresences, type StudioAgentItem } from '../src/studio-agents.js';
import { clock, failed, kindOfAction, span, stretchSizes } from './timeline-kinds.js';
import { conversationMarks, markCaption, type EventMark } from '../src/timeline-events.js';
import { useEventMarks } from './timeline-events.js';
import { useNotebookRecords } from './kernel-turns.js';
import { rejectedMoments, replayParts, studioUses } from '../src/studio-replay.js';
import { MaterialPreview } from './studio-material.js';
import { StudioReplay } from './studio-replay.js';
import { useTurns } from './work-turns.js';
import { processComposition } from './canvas.js';
import { Icon } from './icons.js';
import { Workspace } from './shell/workspace.js';
import './studio.css';
import { fileDescriptions, notesMeaning } from '../src/notes-meaning.js';
import { keyResultPaths } from '../src/answer-board.js';
import { describedFiles, holdsOf } from '../src/file-describer.js';

const PlotPreview = lazy(() => import('@rho-workspace/plugin-kernel/ui').then(ui => ({ default: ui.PlotPreview })));

// The protected resources are the service and this tab: one conversation's newest messages, read
// again at most this often while it changes, and replayed at most this fast.
export const processLimits = { turns: 8, readMs: 700, stepMs: 600, minStepMs: 120, messageMs: 2600 };
const textual = (path: string) => isStudioPanel(path) || /\.(r|rmd|qmd|py|md|markdown|txt|json|sh|sql|js|mjs|ts|ya?ml|toml|tex|log)$/i.test(path);

// One conversation's messages, read again when its recorded version moves, no more often than
// readMs, so a fast stream still lands on screen.
function useConversation(client: BrowserClient, snapshot: WorkspaceSnapshot, conversationId: string) {
  const [expanded, setExpanded] = useState(false);
  const read = useTurns(client, snapshot, conversationId, expanded);
  return { ...read, summary: read.sessions[0], expanded, expand: () => setExpanded(true) };
}

function cleanCheckpointTitle(text: string): string {
  const plain = text
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/(\*\*|__)(.*?)\1/g, '$2')
    .replace(/^\s*#{1,6}\s+/, '')
    .replace(/`+/g, '')
    .replace(/\*\*+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > 76 ? plain.slice(0, 75).trimEnd() + '…' : plain;
}

function buildReplayGroups(
  turns: readonly GraphTurn[],
  root: string,
  at: number | null,
  onJump: (target: number | null) => void,
): StudioReplayGroup[] {
  const rawParts = turns.map(t => {
    const raw = chapters(t.turn, t.turn.id, root);
    const merged: Chapter[] = [];
    for (const c of raw) {
      const prev = merged.at(-1);
      // Avoid listing a redundant "Replied" row immediately after an already-summarized reply text step with no visible tool edits/runs.
      if (c.kind === 'answer' && prev && prev.said && prev.edits === 0 && prev.runs === 0 && !prev.notes.length) {
        merged[merged.length - 1] = { ...prev, kind: 'answer', end: Number.isFinite(c.end) ? c.end : prev.end };
      } else {
        merged.push(c);
      }
    }
    return {
      id: t.turn.id,
      prompt: cleanCheckpointTitle(askedAbout(t.turn.text).question.split('\n')[0] ?? ''),
      chapters: merged,
    };
  }).filter(p => p.chapters.length > 0);

  const all = rawParts.flatMap(p => p.chapters);
  const reached = all.filter(c => at === null || c.start <= at);
  const currentChapter = reached.at(-1) ?? null;
  const lastChapter = all.at(-1) ?? null;
  const metaOf = (c: Chapter, title: string) => [
    c.rounds.length ? c.rounds.length + ' rounds' : '',
    c.edits ? c.edits + (c.edits === 1 ? ' edit' : ' edits') : '',
    c.runs && !/\bcommands?\b/i.test(title) ? c.runs + (c.runs === 1 ? ' command' : ' commands') : '',
    ...c.notes,
  ].filter(Boolean).join(' · ');

  return rawParts.map(part => ({
    id: part.id,
    prompt: part.prompt,
    steps: part.chapters.map(c => {
      const stepTitle = c.kind === 'answer' && c.title === 'Answered' ? uiText("Replied") : cleanCheckpointTitle(c.title);
      return {
        id: c.id,
        time: clock(c.start),
        title: stepTitle,
        meta: metaOf(c, stepTitle) || undefined,
        kind: c.kind,
        current: c === currentChapter,
        later: at !== null && c.start > at,
        jump: () => onJump(c === lastChapter && at !== null && c.kind === 'answer' ? null : c.start),
      };
    }),
  }));
}

// Time runs down the side, beside the conversation: each step a mark in its kind's colour, the
// person's cells and commands among the Agent's steps, long pauses folded to a short gap that says
// how long they were. Pressing or dragging moves the moment shown; Play steps through it; Now
// returns to the work as it is.
type Point = { key: string; at: number; kind: ReturnType<typeof kindOfAction>; failed: boolean; label: string };
function SideTimeline({ steps, marks, spans, at, playing, speed, running, onAt, onPlay, onSpeed }: {
  steps: GraphEvent[]; marks: EventMark[]; spans: Array<{ start: number; end: number }>; at: number | null; playing: boolean; speed: number; running: boolean;
  onAt: (at: number | null) => void; onPlay: () => void; onSpeed: () => void;
}) {
  const track = useRef<HTMLDivElement>(null), [height, setHeight] = useState(400);
  const [hover, setHover] = useState<{ event: Point; y: number } | null>(null);
  const events = useMemo((): Point[] => [...steps.map(e => ({ key: e.key, at: e.at, kind: kindOfAction(e.action), failed: failed(e), label: e.label })),
    ...marks.map(m => ({ key: m.key, at: m.at, kind: kindOfAction(m.action), failed: m.failed, label: markCaption(m) }))].sort((a, b) => a.at - b.at), [steps, marks]);
  useLayoutEffect(() => {
    const element = track.current; if (!element) return;
    const observer = new ResizeObserver(() => setHeight(element.clientHeight)); observer.observe(element); setHeight(element.clientHeight);
    return () => observer.disconnect();
  }, []);
  const stretches = useMemo(() => {
    const out: Array<{ start: number; end: number }> = [];
    for (const s of [...spans].sort((a, b) => a.start - b.start)) { const last = out.at(-1); if (last && s.start <= last.end + 30000) last.end = Math.max(last.end, s.end); else out.push({ start: s.start, end: Math.max(s.end, s.start + 1000) }); }
    return out;
  }, [spans]);
  const gap = 26, pad = 20, usable = Math.max(60, height - pad * 2 - gap * Math.max(0, stretches.length - 1));
  const sizes = stretchSizes(stretches, events, usable, 8, 96);
  const offsets: number[] = []; let y = pad;
  stretches.forEach((_, i) => { offsets.push(y); y += sizes[i] + gap; });
  const size = (i: number) => sizes[i];
  const toY = (t: number) => { const found = stretches.findIndex(s => t <= s.end), i = found < 0 ? stretches.length - 1 : found, s = stretches[i]; return s ? offsets[i] + Math.min(size(i), Math.max(0, (t - s.start) / (s.end - s.start) * size(i))) : pad; };
  const fromY = (py: number) => { for (let i = stretches.length - 1; i >= 0; i--) if (py >= offsets[i]) { const s = stretches[i]; return s.start + Math.min(1, Math.max(0, (py - offsets[i]) / size(i))) * (s.end - s.start); } return stretches[0]?.start ?? 0; };
  const nearest = (py: number) => events.reduce<Point | null>((best, e) => !best || Math.abs(toY(e.at) - py) < Math.abs(toY(best.at) - py) ? e : best, null);
  function scrub(event: ReactPointerEvent<HTMLDivElement>) {
    const element = event.currentTarget, box = element.getBoundingClientRect();
    element.setPointerCapture(event.pointerId); setHover(null);
    const set = (clientY: number) => { const py = clientY - box.top, near = nearest(py); onAt(near && Math.abs(toY(near.at) - py) < 8 ? near.at : fromY(py)); };
    set(event.clientY);
    const move = (e: PointerEvent) => set(e.clientY), stop = () => { element.removeEventListener('pointermove', move); element.removeEventListener('pointerup', stop); element.removeEventListener('pointercancel', stop); };
    element.addEventListener('pointermove', move); element.addEventListener('pointerup', stop); element.addEventListener('pointercancel', stop);
  }
  function point(event: ReactPointerEvent<HTMLDivElement>) {
    if (event.buttons) return;
    const py = event.clientY - event.currentTarget.getBoundingClientRect().top, near = nearest(py);
    setHover(near && Math.abs(toY(near.at) - py) < 7 ? { event: near, y: toY(near.at) } : null);
  }
  // A moment holds its whole second, so the step before it is the last one in an earlier second.
  const now = at ?? events.at(-1)?.at ?? 0, second = Math.floor(now / 1000) * 1000;
  const earlier = () => [...events].reverse().find(e => e.at < second)?.at ?? events[0]?.at;
  const later = () => events.find(e => e.at > now)?.at ?? null;
  function keys(event: ReactKeyboardEvent<HTMLDivElement>) {
    const next = event.key === 'ArrowDown' ? later() : event.key === 'ArrowUp' ? earlier() : event.key === 'Home' ? events[0]?.at : event.key === 'End' ? null : undefined;
    if (next === undefined) return;
    event.preventDefault(); onAt(next);
  }
  const issues = events.filter(e => e.failed);
  const nextIssue = at === null ? issues[0] : issues.find(e => e.at > at) ?? issues[0];
  // Studio seeks to the end of a whole second. Keep all receipts in that
  // second visible even when another call returned just afterwards.
  const currentIssues = at === null ? [] : issues.filter(e => e.at >= second && e.at <= at);
  const selectedIssue = currentIssues[0];
  const head = at === null ? null : toY(at);
  const pauses = stretches.slice(1).map((s, i) => ({ y: offsets[i + 1] - gap, length: s.start - stretches[i].end, start: s.start }));
  return <aside className="side-timeline" aria-label={uiText("Replay timeline")}>
    <span className="side-tl-title" aria-hidden="true">{playing ? uiText("Playing") : at === null ? uiText("Replay") : uiText("Paused")}</span>
    <div className="side-tl-controls">
      <button className="icon-button" aria-label={playing ? uiText("Pause") : at === null ? uiText("Play from the start") : uiText("Play from here")} onClick={onPlay}><Icon name={playing ? 'pause' : 'run'} size={15} /></button>
      <button className="side-tl-speed" aria-label={(uiText("Speed") + " ") + speed + '×'} onClick={onSpeed}>{speed}×</button>
      {nextIssue && <button type="button" className="side-tl-issue"
        aria-label={uiText("Next unsuccessful or unknown action · {0} recorded", issues.length)}
        title={uiText("Jump to {0} at {1}", nextIssue.label, clock(nextIssue.at, true))}
        onClick={() => { setHover(null); onAt(nextIssue.at); }}>! {issues.length}</button>}
      {/* Without room for the track, the moment is named and moved a step at a time. */}
      <span className="side-tl-step">
        <button className="icon-button" aria-label={uiText("Earlier step")} disabled={!events.length || (at !== null && at < (events[0]?.at ?? 0) + 1000)} onClick={() => { const t = earlier(); if (t !== undefined) onAt(t); }}><span className="flip"><Icon name="chevron" size={14} /></span></button>
        <span className="side-tl-at" aria-live="polite">{at === null ? uiText("Now") : clock(at, true)}</span>
        <button className="icon-button" aria-label={uiText("Later step")} disabled={at === null} onClick={() => onAt(later())}><Icon name="chevron" size={14} /></button>
      </span>
    </div>
    <div ref={track} className="side-tl-track" role="slider" tabIndex={0} aria-orientation="vertical" aria-label={uiText("Moment shown")} aria-valuemin={events[0]?.at ?? 0} aria-valuemax={events.at(-1)?.at ?? 0} aria-valuenow={at ?? events.at(-1)?.at ?? 0} aria-valuetext={at === null ? uiText("Now") : clock(at, true)}
      onPointerDown={scrub} onPointerMove={point} onPointerLeave={() => setHover(null)} onKeyDown={keys}>
      {/* One time per stretch: the first above the track, each later one in the pause before it. */}
      {stretches.map((s, i) => <span key={i} className="side-tl-stretch" style={{ top: offsets[i], height: size(i) }} aria-hidden="true">{i === 0 && <small>{clock(s.start)}</small>}</span>)}
      {pauses.map((p, i) => <span key={i} className="side-tl-fold" style={{ top: p.y, height: gap }} title={(uiText("A pause of") + " ") + span(p.length)} aria-hidden="true"><small>{clock(p.start)}</small></span>)}
      {events.map(e => <i key={e.key} className={'side-tl-mark ' + e.kind + (e.failed ? ' failed' : '') + (at !== null && e.at > at ? ' later' : '')} style={{ top: toY(e.at) }} aria-hidden="true" />)}
      {head !== null && <span className="side-tl-head" style={{ top: head }} aria-hidden="true"><small>{clock(at!, true)}</small></span>}
      {selectedIssue && !hover && <span role="status" className="side-tl-hover" style={{ top: toY(selectedIssue.at) }}>{selectedIssue.label}{currentIssues.length > 1 ? ' +' + (currentIssues.length - 1) : ''} · {clock(selectedIssue.at, true)}</span>}
      {hover && <span className="side-tl-hover" style={{ top: hover.y }}>{hover.event.label} · {clock(hover.event.at, true)}</span>}
    </div>
    <button className={'side-tl-now' + (at === null ? ' on' : '')} disabled={at === null} onClick={() => onAt(null)}>{at === null && running ? <><span className="pulse-dot" aria-hidden="true" />{uiText("Live")}</> : uiText("Now")}</button>
  </aside>;
}

type WorkspaceProps = Omit<ComponentProps<typeof Workspace>, 'composition' | 'snapshot' | 'client' | 'openView' | 'presence' | 'presences' | 'arrange' | 'following'>;
// One conversation's Studio: windows by time or role, commands in their own view, the
// parts of the work in a chip above, and its time down the side beside the conversation. What it
// shows is derived from the conversation's record at the moment chosen; once the person moves
// something, the arrangement is theirs and is saved.
export function ProcessStudio({ client, snapshot, files, conversationId, initialView, onWorkspaceView, onPlot, onCell, notesText = '', showTimeline = false, onToggleReplay, at, playing, speed, onAt, onPlaying, onSpeed, agentNow, studioAgents = [], following, workspace }: {
  onWorkspaceView: (workspaceId: string, viewId: string) => void;
  onPlot: (plot: StudioPlot) => void;
  onCell: (cell: StudioCell) => void;
  client: BrowserClient; snapshot: WorkspaceSnapshot; files: ProjectFiles; conversationId: string; initialView?: string; notesText?: string; showTimeline?: boolean; onToggleReplay?: () => void;
  at: number | null; playing: boolean; speed: number; onAt: (at: number | null) => void; onPlaying: (playing: boolean) => void; onSpeed: (speed: number) => void;
  agentNow: AgentNow | null; studioAgents?: readonly StudioAgentItem[]; following: boolean; workspace: WorkspaceProps;
}) {
  const projectId = snapshot.project.id, compositionId = processComposition(conversationId);
  const { turns: recorded, problem, loading, summary, earlier, expanded, expand, omitted } = useConversation(client, snapshot, conversationId);
  const active = agentNow?.conversationId === conversationId ? agentNow.activeTurn : undefined;
  const turns = useMemo(() => withActiveTurn(recorded, active), [recorded, active]);
  const walk = useMemo(() => files.files.map(f => ({ path: f.path, bytes: f.bytes, modifiedAt: f.modifiedAt, category: f.category })), [files.files]);
  const whole = useMemo(() => buildWorkGraph({ turns, files: walk, project: snapshot.project, kindOf, now: Date.now() }), [turns, walk, snapshot.project]);
  const shownTurns = useMemo(() => turnsAt(turns, at), [turns, at]);
  const graph = useMemo(() => at === null ? whole : buildWorkGraph({ turns: shownTurns, files: walk, project: snapshot.project, kindOf, now: at }), [whole, shownTurns, at]);
  const running = !!active || summary?.state === 'running';
  const [chosen, setChosen] = useState<string | null>(null);
  const saved = snapshot.compositions.find(c => c.compositionId === compositionId) as CompositionSummary | undefined;
  // Retained files from older sessions can have the right extension but no
  // table declaration. Never feed their opaque file ID to the table owner.
  const untyped = useMemo(() => new Set(turns.flatMap(t => (t.turn.evidence?.records ?? []).flatMap(r =>
    tablePath(r.path) ? r.snapshots.filter(s => s.kind !== 'table').map(s => s.resource.id) : []))), [turns]);
  const kept = useCallback((file: StudioFile) => {
    const resource = file.versions.at(-1)?.resource;
    return resource && !untyped.has(resource.id) ? resource : null;
  }, [untyped]);
  const current = useMemo(() => new Map(files.files.map(file => [file.path, file])), [files.files]);
  const captureKey = useCallback((f: StudioFile) => {
    const entry = f.access && !f.versions.length ? current.get(f.path) : undefined;
    return f.path + '\n' + (entry ? entry.modifiedAt + ':' + entry.bytes : f.versions.at(-1)?.resource.version ?? '');
  }, [current]);
  const [choice, setMode] = useState<'time' | 'split'>();
  const mode = saved?.rootId && choice !== 'time' ? 'split' : choice ?? 'time';
  const byTime = mode === 'time';
  const history = byTime && (at !== null || (showTimeline && !running));
  const narration = useMemo(() => studioMessages(turns), [turns]);
  const messages = useMemo(() => byTime ? at === null ? narration : studioMessages(shownTurns) : [], [byTime, at, narration, shownTurns]);
  const firstRun = graph.nodes.filter(consoleRun).reduce((min, n) => Math.min(min, n.at), Infinity);
  const firstEver = whole.nodes.filter(consoleRun).reduce((min, n) => Math.min(min, n.at), Infinity);
  // When the Agent first ran code in a live session, from its own calls.
  const firstCell = (list: typeof turns) => list.flatMap(t => t.turn.steps ?? []).filter(s => s.kind === 'tool' && s.operation?.startsWith('kernel.run')).reduce((min, s) => Math.min(min, Date.parse(s.startedAt ?? s.at)), Infinity);
  const firstCellShown = useMemo(() => firstCell(shownTurns), [shownTurns]), firstCellEver = useMemo(() => firstCell(turns), [turns]);
  // What the plugins say this conversation's Agent did, and the person since it began.
  const { marks: everyMark, problem: eventsProblem } = useEventMarks(client, snapshot, turns);
  const since = whole.turns.length ? Math.min(...whole.turns.map(t => t.start)) : null;
  const marks = useMemo(() => since === null ? [] : conversationMarks(everyMark, conversationId, since), [everyMark, conversationId, since]);
  const cellIds = useMemo(() => {
    const ids = new Set(turns.flatMap(t => t.kernelCells ?? []));
    for (const mark of marks) if (mark.source === 'kernel.events' && mark.lane === conversationId)
      ids.add(mark.key.slice('kernel.events:'.length));
    return ids;
  }, [turns, marks, conversationId]);
  const readCells = !history && at === null && cellIds.size > 0;
  const notebook = useNotebookRecords(client, snapshot, history || readCells);
  const linkedCells = useMemo(() => readCells ? notebook.cells.filter(cell => cellIds.has(cell.cellId)) : [],
    [readCells, notebook.cells, cellIds]);
  const preferredByConv = useMemo(() => keyResultPaths(notesMeaning(notesText)), [notesText]);
  // Keep these files in the same Studio when switching from the timeline
  // to the full table or editor. Replay only uses its retained evidence.
  const every = useMemo(() => {
    const files = studioFiles(whole, preferredByConv);
    return history || at !== null ? files : studioMaterials(files, turns, linkedCells, snapshot.project);
  }, [whole, preferredByConv, history, at, turns, linkedCells, snapshot.project]);
  const shown = useMemo(() => studioAt(every, at), [every, at]);
  const canPlot = snapshot.catalog.operations.some(o => o.method === 'kernel.plot' && o.state === 'available' && o.authorized);
  const outputsByCell = useMemo(() => byTime ? [
    ...studioCodeRows(linkedCells),
    ...(canPlot ? studioPlotRows(linkedCells, cellIds) : []),
  ] : [], [byTime, linkedCells, canPlot, cellIds]);
  // Agent updates and cell finishes can occur between graph marks. Include both
  // in the slider as well as the play sequence, even when no file was written.
  const events = useMemo(() => {
    const events = whole.events.filter(e => Number.isFinite(e.at));
    for (const { key, at, file } of rejectedMoments(turns)) {
      events.push({ key, at, label: file ? uiText("Unsuccessful · {0}", file) : uiText("Unsuccessful"),
        action: 'report', node: '', turn: '', outcome: 'rejected' });
    }
    if (byTime) {
      const add = (key: string, at: number, label: string) =>
        events.push({ key, at, label, action: 'report', node: '', turn: '' });
      for (const m of narration) if (!m.prompt) add('speech:' + m.key, m.at, m.text.slice(0, 140));
      // A run can end between two graph events, including parallel calls
      // that finish at different times. A receipt is a real playback stop.
      for (const run of whole.nodes) if (run.finishedAt != null && run.operation !== 'kernel.run') {
        add('finish:' + run.id, run.finishedAt, (run.end ?? uiText("Result")) + ' · ' + (run.tool || run.title));
      }
      for (const mark of marks) if (mark.end > mark.at && mark.outcome !== 'running')
        add('finish:' + mark.key, mark.end, mark.label);
    }
    return events.sort((a, b) => a.at - b.at);
  }, [whole, turns, narration, marks, byTime]);
  const moments = useMemo(() => [...events.map(e => e.at), ...marks.map(m => m.at)].sort((a, b) => a - b), [events, marks]);

  const live = agentNow?.running && agentNow.conversationId === conversationId && at === null ? agentNow : null;
  // The step at the moment shown. A moment holds its second; when the Agent wrote a file and
  // started a command in the same second, the file comes forward, since Commands keeps its own place.
  const latest = at === null ? null : [...events].reverse().find(e => e.at <= at && e.action !== 'capture');
  const step = latest && ([...events].reverse().find(e => e.at <= at! && e.at >= Math.floor(latest.at / 1000) * 1000 && (e.action === 'write' || e.action === 'edit')) ?? latest);
  const stepNode = step ? graph.nodes.find(n => n.id === step.node) : null;
  // A cell or command at the moment shown, no earlier than that step, brings its own view forward.
  const markThen = at === null ? null : [...marks].reverse().find(m => m.at <= at) ?? null;
  const markView = markThen && (!latest || markThen.at >= latest.at) ? (markThen.source.startsWith('kernel.') ? studioIds.session : studioIds.console) : undefined;
  const [jump, setJump] = useState<{ id: string; part?: string; layoutVersion?: number }>();
  // Inspecting a file outside the saved panes is temporary. A subsequent
  // close or arrangement supersedes the request, even for the same file.
  const inspect = at === null && jump?.layoutVersion === saved?.version ? jump?.id : undefined;
  const allRows = useMemo(() => {
    if (!byTime || history) return [];
    // Keep the same closed windows out of both live projections.
    const ids = new Set(saved?.views.map(v => v.id));
    const arranged = Date.parse(saved?.acknowledgedAt ?? '');
    const open = (id: string, first: number) => !saved?.rootId || ids.has(id) || id === inspect || first > arranged;
    const rows = studioRows(shown.filter(f => (capturable(f.path) || textual(f.path)) && open(viewId(f.path), f.first)), graph,
      open(studioIds.console, firstRun) ? firstRun : Infinity, open(studioIds.session, firstCellShown) ? firstCellShown : Infinity);
    return outputsByCell.length ? [...rows, ...outputsByCell].sort((a, b) => a.first - b.first) : rows;
  }, [byTime, history, shown, graph, firstRun, firstCellShown, saved, inspect, outputsByCell]);
  const pause = useCallback(() => {
    if (following) workspace.onPersonMoved?.();
    if (playing) onPlaying(false);
  }, [following, playing, workspace.onPersonMoved, onPlaying]);
  const runTimes = useMemo(() => graph.nodes.filter(consoleRun).map(node => node.at), [graph]);
  const times = useMemo(() => [...messages.map(m => m.at), ...allRows.flatMap(row =>
    row.files.length ? row.files.map(f => f.first) : row.key === studioIds.console ? runTimes : [row.first])],
    [messages, allRows, runTimes]);
  const time = useTimeWindow(times, pause);
  const { from, to, newest } = time;
  const rows = useMemo(() => {
    const inside = (ms: number) => ms >= from && ms <= to;
    return allRows.flatMap(row => {
      const files = row.files.filter(f => inside(f.first));
      const stamps = row.files.length ? files.map(f => f.first)
        : row.key === studioIds.console ? runTimes.filter(inside) : inside(row.first) ? [row.first] : [];
      if (!stamps.length) return [];
      const first = stamps.reduce((a, b) => newest ? Math.max(a, b) : Math.min(a, b));
      return [{ ...row, first, files }];
    });
  }, [allRows, from, to, newest, runTimes]);
  const visibleMessages = useMemo(() => messages.filter(m => from <= m.at && m.at <= to), [messages, from, to]);
  const pick = useCallback((id: string, part?: string) => {
    pause();
    setChosen(id);
    setJump({ id, part, layoutVersion: saved?.version });
  }, [pause, saved?.version]);
  const openInStudio = (id: string) => {
    const item = outputsByCell.find(row => row.key === id);
    if (item?.plot) { pause(); onPlot(item.plot); return; }
    if (item?.cell) { pause(); onCell(item.cell); return; }
    pick(id);
    setMode('split');
  };
  const lastPath = live?.files.at(-1)?.path;
  const followId = live
    ? live.latest?.step.operation?.startsWith('kernel.') && Number.isFinite(firstCellShown) ? studioIds.session
      : live.latest?.action === 'execute' ? studioIds.console : lastPath && viewId(lastPath)
    : markView ?? (stepNode?.kind === 'run' ? studioIds.console : stepNode?.path && viewId(stepNode.path));
  const autoJump = useMemo(() => followId ? { id: followId } : undefined, [followId]);
  const flow = useFlowRows(rows, jump ?? (following ? autoJump : undefined));
  const keepPreviousOutput = !byTime && at === null && !saved?.rootId;
  // Keep the previous output in its slot while its replacement is opening.
  // Only paths still in this conversation qualify, with their current binding.
  const [shownOutputs, setShownOutputs] = useState<string[]>([]);
  const requested = chosen ? shown.find(f => viewId(f.path) === chosen) : undefined;
  // Moving to Commands or Notebook doesn't replace the selected file tab.
  const keepOutput = keepPreviousOutput && !!chosen && !requested;
  const missing = keepOutput && chosen !== studioIds.console && chosen !== studioIds.session;
  const candidates = useMemo(() => {
    if (byTime) return flow.rows.flatMap(r => r.file && r.near && !r.folded ? [r.file] : []);
    const preferred = (f: StudioFile) => viewId(f.path) === chosen ? 2 : shownOutputs.includes(f.path) ? 1 : 0;
    const roles = ['result','report','code','input'] as const;
    const priority = (f: StudioFile) => f.lead ? 0 : f.category === 'figures' ? 1 : tablePath(f.path) || /\.(md|markdown)$/i.test(f.path) ? 2 : 3;
    return roles.flatMap(role => shown.filter(f => f.role === role && (capturable(f.path) || textual(f.path)))
      .sort((a, b) => preferred(b) - preferred(a)
        || (role === 'result' || role === 'report' ? priority(a) - priority(b) : 0))
      .slice(0, keepPreviousOutput && (role === 'result' || role === 'report') ? 1 : studioLimits[role]));
  }, [shown, chosen, keepPreviousOutput, shownOutputs, byTime, flow.rows]);
  // Text files open in the one shared buffer their editor owns; a table or figure with no kept
  // version is captured as it is now, only while the work is shown as it is now.
  const [docs, setDocs] = useState<Record<string, string | null>>({}), asked = useRef(new Set<string>());
  const [captured, setCaptured] = useState<Record<string, { id: string; version: string } | null>>({});
  useEffect(() => {
    for (const file of candidates) {
      const key = textual(file.path) ? file.path : captureKey(file);
      if (asked.current.has(key)) continue;
      if (textual(file.path)) {
        asked.current.add(file.path);
        client.call('document.open', { projectId, path: file.path }).then(d => setDocs(m => ({ ...m, [file.path]: d.id })), () => setDocs(m => ({ ...m, [file.path]: null })));
      } else if (capturable(file.path) && !kept(file) && at === null) {
        asked.current.add(key);
        const expectedDigest = file.versions.at(-1)?.resource.version;
        client.call('agent.activity.capture', { projectId, path: file.path, ...(expectedDigest ? { expectedDigest } : {}) })
          .then(r => setCaptured(m => ({ ...m, [key]: { id: r.id, version: r.version } })), () => setCaptured(m => ({ ...m, [key]: null })));
      }
    }
  }, [candidates, at, client, projectId, kept, captureKey]);

  const component = (id: string) => snapshot.catalog.components.find(c => c.id === id);
  // The stage's own width decides whether the work's views have room for two columns.
  const stage = useRef<HTMLDivElement>(null), [form, setForm] = useState<'columns' | 'rows'>('columns');
  useLayoutEffect(() => {
    const element = stage.current; if (!element) return;
    const fit = () => {
      const width = element.clientWidth, height = element.clientHeight;
      if (width) setForm(width < studioWidths.columnsPx || (height > 0 && height < 700) ? 'rows' : 'columns');
    };
    const observer = new ResizeObserver(fit); observer.observe(element); fit();
    return () => observer.disconnect();
  }, []);
  // The arrangement the work's roles call for at the moment shown.
  const derived = useMemo((): LayoutTree | null => {
    const node = (file: StudioFile): LayoutNode | null => {
      const props = { title: file.title };
      if (capturable(file.path)) {
        const ref = kept(file) ?? (at === null ? captured[captureKey(file)] : null);
        const owner = component(tablePath(file.path) ? 'rho.table' : 'rho.media');
        if (!ref || !owner) return null;
        return { id: viewId(file.path), kind: 'view', component: owner.id, version: owner.version, props, bindings: { [Object.keys(owner.bindings)[0] ?? 'data']: { id: ref.id, version: ref.version } } };
      }
      const document = docs[file.path];
      const editor = (isStudioPanel(file.path) ? component('html.reader') : /\.(md|markdown)$/i.test(file.path) ? component('markdown.reader') : undefined) ?? component('rho.editor');
      if (!document || !editor) return null;
      return { id: viewId(file.path), kind: 'view', component: editor.id, version: editor.version, props, bindings: { document: { kind: 'live-document', documentId: document } } };
    };
    const commands: LayoutNode | null = Number.isFinite(firstRun) ? { id: studioIds.console, kind: 'view', component: 'rho.console', version: '1', props: { title: uiText("Commands") }, bindings: {} } : null;
    const session: LayoutNode | null = Number.isFinite(firstCellShown) ? { id: studioIds.session, kind: 'view', component: 'rho.notebook', version: '1', props: { title: uiText("Notebook") }, bindings: {} } : null;
    if (byTime) {
      if (!allRows.length) return null;
      // One logical group reuses the workspace's existing editor, undo and
      // resource owners. The time projection is never saved as an arrangement.
      const members = flow.rows.flatMap(row => row.file && !row.file.access ? node(row.file) ?? [] : []);
      // Filtering only hides these panes. Keep the input owners and their unsent drafts.
      if (commands && allRows.some(row => row.key === commands.id)) members.push(commands);
      if (session && allRows.some(row => row.key === session.id)) members.push(session);
      const rootId = studioIds.work;
      return { rootId, nodes: [{ id: rootId, kind: 'group', children: members.map(m => m.id) }, ...members] };
    }
    const views = candidates.flatMap(file => {
      let n = node(file);
      if (!n && keepPreviousOutput && (file.role === 'result' || file.role === 'report')) {
        const previous = shown.find(f => f.role === file.role && shownOutputs.includes(f.path));
        if (previous) n = node(previous);
      }
      return n ? [{ role: file.role, node: n, figure: n.component === 'rho.media' }] : [];
    });
    return studioTree(views, commands, session, form);
  }, [byTime, allRows, flow.rows, candidates, docs, captured, at, firstRun, firstCellShown, snapshot.catalog, form, kept, captureKey, shown, shownOutputs, keepPreviousOutput]);
  useLayoutEffect(() => {
    const paths = keepPreviousOutput ? shown.filter(f => (f.role === 'result' || f.role === 'report') &&
      derived?.nodes.some(n => n.id === viewId(f.path))).map(f => f.path) : [];
    if (paths.length !== shownOutputs.length || paths.some((p, i) => p !== shownOutputs[i])) setShownOutputs(paths);
  }, [derived, shown, keepPreviousOutput, shownOutputs]);
  const tree = useMemo((): LayoutTree | null => {
    if (byTime || !saved?.rootId || !saved.nodes?.length) return derived;
    const savedTree: LayoutTree = { rootId: saved.rootId, nodes: saved.nodes as unknown as LayoutNode[] };
    // A replay shows what the work had at that moment, also the views the person has closed since;
    // with none of theirs left, it shows the work as the roles lay it out.
    if (at !== null) return savedTree.nodes.some(n => n.kind === 'view') ? studioMerge(savedTree, derived ?? { rootId: '', nodes: [] }, () => false) : derived;
    // Previously closed windows stay closed unless explicitly inspected.
    const arranged = Date.parse(saved.acknowledgedAt ?? '');
    const first = (id: string) => id === studioIds.console ? firstEver : id === studioIds.session ? firstCellEver : every.find(f => viewId(f.path) === id)?.first ?? Infinity;
    return studioMerge(savedTree, derived ?? { rootId: '', nodes: [] }, id => id !== inspect && (!Number.isFinite(arranged) || first(id) <= arranged), true);
  }, [byTime, derived, every, at, firstEver, firstCellEver, saved, inspect]);
  const signature = JSON.stringify(tree) + ':' + (saved?.version ?? 0);
  const composition = useMemo((): CompositionSummary | null => tree ? { ...(saved ?? {}), compositionId, version: saved?.version ?? 0, rootId: tree.rootId, nodes: tree.nodes as never, views: tree.nodes.filter(n => n.kind === 'view') as never } : null, [signature]);

  // The marker and the timer follow the same cursor, including the last stop.
  const nextMoment = playing ? (at === null ? moments[0] : moments.find(t => t > at)) : undefined;
  useEffect(() => {
    if (!playing) return;
    if (nextMoment === undefined) { onPlaying(false); onAt(null); return; }
    const said = at !== null && narration.some(m => m.at <= at && at - m.at < 1000);
    const pace = (byTime ? said ? processLimits.messageMs : processLimits.stepMs
      : Math.min(processLimits.stepMs, Math.max(processLimits.minStepMs, 12000 / Math.max(1, moments.length)))) / speed;
    const timer = setTimeout(() => onAt(nextMoment), at === null ? 0 : pace);
    return () => clearTimeout(timer);
  }, [playing, at, moments.length, nextMoment, speed, byTime, narration]);

  // What comes forward: a file the person asked for here, else the one the work was on at the
  // moment shown: the Agent's newest file while following now, or the step at the replay moment.
  const views = useMemo(() => new Set(composition?.views.map(v => v.id) ?? []), [composition]);
  const working = followId && views.has(followId) ? followId : undefined;
  const openView = (chosen && views.has(chosen) ? chosen : undefined) ?? ((following || at !== null) ? working : undefined);
  // An explicit selection in Overview belongs to the current work, never
  // to a past step. A subsequent timeline seek clears the jump.
  const entry = useRef(initialView);
  useLayoutEffect(() => {
    const id = at === null ? entry.current : null;
    entry.current = undefined;
    setChosen(id || null);
    setJump(id ? { id, layoutVersion: saved?.version } : undefined);
  }, [at, conversationId]);
  useEffect(() => { if (following) { setChosen(null); setJump(undefined); } }, [following]);
  const presences = useMemo(() => {
    if (at !== null || !composition || !studioAgents.length) return [];
    return resolveWorkspacePresences({
      agents: studioAgents,
      views: composition.views,
      documents: snapshot.documents,
      resources: snapshot.resources,
      viewKeysForPath: p => [viewId(p), fileKey(p)],
    });
  }, [at, composition, studioAgents, snapshot.documents, snapshot.resources]);
  const coveredLive = live && working && presences.some(p => p.viewId === working && p.agentName === live.agent);
  const presence = live && working && views.has(working) && !coveredLive
    ? { viewId: working, label: `${live.agent} · ${live.title}`, agentName: live.agent, markName: live.agent, verb: working === studioIds.console ? uiText("Running") : live.files.at(-1)?.verb ?? uiText("Working"), live: live.latest?.outcome === 'requested' }
    : null;

  // Bringing the work's views back after the person closed them: all of them, laid out by role
  // as from nothing, or one into the group they choose. Each is one conditional write of this
  // Studio's saved layout, which Undo in Arrange views reverses.
  const [restoring, setRestoring] = useState(''), [restoreProblem, setRestoreProblem] = useState('');
  const arrangeable = at === null && snapshot.catalog.operations.some(o => o.method === 'composition.apply' && o.authorized && o.state === 'available');
  const closedViews = at === null && derived ? derived.nodes.filter(n => n.kind === 'view' && !views.has(n.id)) : [];
  async function writeStudio(next: LayoutTree, change: string) {
    setRestoring(change); setRestoreProblem('');
    try { await client.call('composition.apply', { projectId, compositionId, expectedVersion: saved?.version ?? 0, changeId: 'studio-' + change + '-' + crypto.randomUUID(), operations: [{ op: 'replace', rootId: next.rootId, nodes: next.nodes }] } as never); }
    catch (error) { setRestoreProblem(error instanceof Error ? error.message : uiText("Rho couldn't save this Studio layout — try again.")); }
    finally { setRestoring(''); }
  }
  const reopen = (node: LayoutNode, into: string) => {
    const next = tree && addInto(tree, node as never, into, kind => `${kind}-${crypto.randomUUID().slice(0, 8)}`);
    if (next) { setChosen(node.id); void writeStudio(next, 'reopen'); }
  };
  const emptied = arrangeable && derived ? <div className="studio-empty">
    <span className="empty-symbol"><Icon name="layout" size={26} stroke={1.5} /></span>
    <h2>{uiText("Every view of this work is closed")}</h2>
    <p>{uiText("Its files, commands and versions are all kept. Lay them out again by what each is to the work, or choose a moment on the timeline to see the work as it was then.")}</p>
    <button className="primary" disabled={!!restoring} onClick={() => void writeStudio(derived, 'relayout')}>{restoring ? uiText("Laying out…") : uiText("Lay out the work again")}</button>
  </div> : undefined;
  const reopenMenu = arrangeable && closedViews.length ? (into: string) => <div className="page-add"><section className="page-add-kind" aria-label={uiText("Closed views of this work")}>
    <h3>{uiText("Closed views of this work")}</h3>
    {closedViews.map(n => <button key={n.id} onClick={() => reopen(n, into)}><Icon name={n.component === 'rho.console' ? 'prompt' : n.component === 'rho.notebook' ? 'code' : n.component === 'rho.media' ? 'image' : n.component === 'rho.table' ? 'table' : 'file'} size={15} stroke={1.7} /><span>{String((n.props as { title?: string } | undefined)?.title ?? n.id)}</span></button>)}
  </section></div> : undefined;
  const said = useMemo(() => fileDescriptions(notesMeaning(notesText)), [notesText]), described = useMemo(() => describedFiles(turns), [turns]);
  const kernelCells = useMemo(() => turns.some(t => t.external) ? [...new Set(turns.flatMap(t => t.kernelCells ?? []))] : undefined, [turns]);
  const holdView = useCallback((id: string) => {
    if (at === null && (id === studioIds.console || id === studioIds.session || shown.some(f => viewId(f.path) === id))) {
      setChosen(id);
      if (following) workspace.onPersonMoved?.();
    }
  }, [at, shown, following, workspace.onPersonMoved]);
  const replay = useMemo(() => history && !loading && turns.length
    ? replayParts(messages, graph, shown, marks, notebook.cells, at) : null,
    [history, loading, turns, messages, graph, shown, marks, notebook.cells, at]);
  const incomplete = useMemo(() => {
    if (!history) return false;
    const calls = whole.nodes.filter(n => n.operation === 'kernel.run' && n.outcome === 'returned');
    const receipts = marks.filter(m => m.source === 'kernel.events' && m.who === 'conversation');
    return calls.length > receipts.length;
  }, [history, whole, marks]);
  const activity = useMemo(() => {
    const uses = byTime && !history ? studioUses(graph, marks).filter(use => from <= use.at && use.at <= to) : [];
    return { cell: uses.filter(u => u.kind === 'cell'), command: uses.filter(u => u.kind === 'command') };
  }, [byTime, history, graph, marks, from, to]);
  const opening = (file: StudioFile) => textual(file.path) ? !(file.path in docs)
    : at === null && !kept(file) && !(captureKey(file) in captured);
  const workingNow = !!live && !live.waiting;
  const targeted = live?.latest?.action === 'execute' || live?.files.at(-1)?.key === live?.latest?.key;
  const timeFlow: Flow | undefined = byTime ? {
    activity, opening, working: workingNow,
    busy: workingNow && targeted && live?.latest?.outcome === 'requested' ? followId : undefined,
    ...flow, messages: visibleMessages, following: following || at !== null, available: views, pick, pause,
    openInStudio, newest, from, to,
    previewFile: file => <MaterialPreview key={file.path} client={client} snapshot={snapshot} file={file}
      documentId={docs[file.path]} resource={kept(file) ?? captured[captureKey(file)]} loading={opening(file)}/>,
    previewPlot: plot => <Suspense fallback={<span>{uiText("Reading the plot…")}</span>}>
      <PlotPreview client={client} projectId={projectId} cellId={plot.cellId} plot={plot.plot} label={plot.label}/>
    </Suspense>,
    status: file => {
      return opening(file) ? uiText("Opening…") : at === null ? uiText("Rho couldn't open this file here — check Files.") : uiText("Rho did not capture a snapshot at this point in replay.");
    },
  } : undefined;
  const stacks = useMemo(() => {
    if (byTime || saved?.rootId) return;
    const result = new Map<string, StudioFile[]>();
    const eligible = shown.filter(f => capturable(f.path) || textual(f.path));
    for (const { items } of fileStacks(eligible, f => f.role + '/' + f.path)) {
      if (items.length > 1) for (const f of items) result.set(viewId(f.path), items);
    }
    return result;
  }, [byTime, saved?.rootId, shown]);
  const process: Process = useMemo(() => ({ conversationId, answerFiles: { client, snapshot, current }, flow: timeFlow, stacks, kernelCells, graph, whole, at, files: shown, every, setAt: onAt, holdView, showPath: path => pick(viewId(path)), holds: path => holdsOf(path, said, described, at) }), [described, conversationId, client, snapshot, current, kernelCells, graph, whole, at, shown, every, said, holdView, onAt, timeFlow, stacks, pick]);
  const docsPending = candidates.some(f => textual(f.path) && !(f.path in docs));
  const capturesPending = at === null && candidates.some(f => capturable(f.path) && !kept(f) && !(captureKey(f) in captured));
  const outputs = shown.filter(f => (f.role === 'result' || f.role === 'report') && (capturable(f.path) || textual(f.path)));
  const unavailable = !byTime && requested && !views.has(chosen!) && !capturesPending && !docsPending;
  const outputIds = new Set(outputs.map(file => viewId(file.path)));
  const windowOptions = new Map<string, string>();
  if (Number.isFinite(firstRun)) windowOptions.set(studioIds.console, uiText("Commands"));
  if (Number.isFinite(firstCellShown)) windowOptions.set(studioIds.session, uiText("Notebook"));
  for (const file of shown) {
    if ((capturable(file.path) || textual(file.path)) && !outputIds.has(viewId(file.path))) {
      windowOptions.set(viewId(file.path), file.path);
    }
  }
  for (const view of saved?.views ?? []) if (!windowOptions.has(view.id) && !outputIds.has(view.id)) windowOptions.set(view.id, viewTitle(view));

  const toolbarGroups: StudioWindowGroup[] = [];
  if (outputs.length) {
    toolbarGroups.push({
      label: uiText("Outputs"),
      items: outputs.map(file => ({
        id: 'output:' + file.path,
        label: file.path,
        open: () => { time.reset(); pick(viewId(file.path)); },
      })),
    });
  }
  if (!history && at === null) {
    if (windowOptions.size) {
      toolbarGroups.push({
        label: uiText("This conversation"),
        items: [...windowOptions].map(([id, label]) => ({ id, label, open: () => openInStudio(id) })),
      });
    }
    for (const page of snapshot.compositions as CompositionSummary[]) {
      if (!processConversation(page.compositionId) && page.views.length) {
        toolbarGroups.push({
          label: compositionName(page.compositionId, projectId, page.title),
          items: page.views.map(v => ({
            id: v.id,
            label: viewTitle(v),
            open: () => { pause(); onWorkspaceView(page.compositionId, v.id); },
          })),
        });
      }
    }
  }
  const [dismissedArrival, setDismissedArrival] = useState<string | null>(null);
  const arrivalFile = at === null && !byTime && !history && (!following || !!chosen) && working && working !== openView && views.has(working) && dismissedArrival !== working
    ? outputs.find(f => viewId(f.path) === working) ?? null
    : null;
  useEffect(() => {
    if (dismissedArrival && working && working !== dismissedArrival) setDismissedArrival(null);
  }, [working, dismissedArrival]);
  function splitArrivalBeside() {
    if (!arrivalFile || !tree || !working || !openView) return;
    const targetGroup = tree.nodes.find(n => n.kind === 'group' && n.children?.includes(openView))?.id ?? openView;
    const next = dockView(tree, working, targetGroup, 'right', kind => `${kind}-${crypto.randomUUID().slice(0, 8)}`);
    if (next) {
      setChosen(working);
      setDismissedArrival(working);
      void writeStudio(next, 'compare');
    } else {
      pick(working);
    }
  }
  const hasWindows = toolbarGroups.some(group => group.items.length > 0);
  const hasHeaderControls = !!outputs.length || !!replay || !!composition || !!saved?.rootId || hasWindows;
  const replayGroups = useMemo(
    () => buildReplayGroups(turns, snapshot.project.root, at, next => { onPlaying(false); onAt(next); }),
    [turns, snapshot.project.root, at, onPlaying, onAt],
  );
  const toolbarState: StudioToolbarState = {
    mode,
    canSwitchLayout: hasHeaderControls,
    onChangeMode: value => {
      pause();
      setMode(value);
      if (value === 'time' && chosen) setJump(prev => prev?.id === chosen ? prev : { id: chosen });
    },
    windowGroups: toolbarGroups,
    replay: onToggleReplay
      ? {
          active: showTimeline || at !== null || playing,
          atLabel: at !== null ? clock(at) : null,
          toggle: onToggleReplay,
          groups: replayGroups,
        }
      : undefined,
  };
  useRegisterStudioToolbar(toolbarState);

  const earlierControl = earlier ? <button className="text-button" disabled={expanded}
    onClick={() => { pause(); time.reset(); expand(); }}>{expanded ? uiText("Loading earlier…") : uiText("Load earlier")}</button>
    : omitted > 0 && <small>{uiText("Earlier records unavailable")}</small>;

  return <ProcessContext.Provider value={process}>
    <div className="process-studio" data-rho-view-state={loading || docsPending || capturesPending ? 'loading' : 'ready'}>
      <div ref={stage} className="process-stage">
        {byTime && !history && <TimeControls time={time} earlier={earlierControl} />}
        {readCells && notebook.problem && <p className="inline-error" role="status">{notebook.problem}</p>}
        {readCells && notebook.omitted > 0 && [...cellIds].some(id => !notebook.cells.some(c => c.cellId === id)) &&
          <p className="inline-error" role="status">{uiText("Earlier code, files or plots may be missing. Only the latest")} {notebook.cells.length} {uiText("Notebook cells were read.")}</p>}
        {missing && !loading && <p role="status" className="inline-error">{uiText("The requested file is no longer listed in this conversation. Choose another output or check Files.")}</p>}
        {unavailable && <p role="status" className="inline-error">{requested.title} {at === null ? uiText("is unavailable in this layout. Check Files or reopen a closed view.") : uiText("has no available view at this point in the replay.")}</p>}
        {problem && <p className="inline-error" role="alert">{problem}</p>}
        {restoreProblem && <p className="inline-error" role="alert">{restoreProblem}</p>}
        {arrivalFile && <div className="studio-arrival-pill" role="status">
          <span className="studio-arrival-dot" aria-hidden="true" />
          <span className="studio-arrival-text">{uiText("New output:")} <strong>{arrivalFile.title}</strong></span>
          <button type="button" className="studio-arrival-btn" onClick={() => { setDismissedArrival(working ?? null); pick(viewId(arrivalFile.path)); }}>{uiText("Show")}</button>
          {arrangeable && tree && openView && <button type="button" className="studio-arrival-btn" onClick={splitArrivalBeside}>{uiText("Split beside")}</button>}
          <button type="button" className="icon-button" aria-label={getLanguage().t.dismiss} onClick={() => setDismissedArrival(working ?? null)}><Icon name="close" size={12} /></button>
        </div>}
        {replay ? <StudioReplay client={client} projectId={projectId} at={at} nextMoment={nextMoment} parts={replay}
          problem={eventsProblem || notebook.problem || (notebook.omitted || incomplete ? uiText("Some Notebook records are unavailable.") : '')}
          pause={pause} pick={pick} jump={jump} close={() => { setChosen(null); setJump(undefined); }} />
        : composition ? <Workspace key={projectId + compositionId} {...workspace} composition={composition} snapshot={snapshot} client={client} openView={openView} presence={presence} presences={presences} arrange={at === null && !byTime} following={following || at !== null} empty={emptied} addView={reopenMenu} />
          : visibleMessages.length ? <div className="studio-flow" key={String(newest)} role="region" aria-label={uiText("Conversation progress")}>
            {(newest ? [...visibleMessages].reverse() : visibleMessages).map(message => <FlowMessage key={message.key} message={message} working={workingNow && message === messages.at(-1)} />)}
          </div> : <div className="studio-empty"><span className="empty-symbol">{running ? <span className="pulse-dot large" aria-hidden="true" /> : <Icon name="layout" size={26} stroke={1.5} />}</span>
            <h2>{problem ? uiText("Rho couldn't load this conversation's work") : loading ? uiText("Reading the conversation…") : running ? (summary?.agent ?? uiText("The Agent")) + (" " + uiText("is starting")) : uiText("Nothing recorded yet")}</h2>
            <p>{problem ? uiText("Earlier records stay on disk; Rho will retry.") : running ? uiText("Files, commands, and outputs appear here as the Agent works.") : uiText("This conversation has not read or modified any project files.")}</p></div>}
      </div>
      {showTimeline && moments.length > 0 && <SideTimeline steps={events} marks={marks} spans={[...whole.turns, ...marks.map(m => ({ start: m.at, end: m.end }))]} at={at} playing={playing} speed={speed} running={running}
        onAt={next => { onPlaying(false); onAt(next); }} onPlay={() => onPlaying(!playing)} onSpeed={() => onSpeed(speed === 4 ? 1 : speed * 2)} />}
    </div>
  </ProcessContext.Provider>;
}
