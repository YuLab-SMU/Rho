import { uiText } from './i18n/messages.js';
import { useGraphSearch } from './use-graph-search.js';
import './graph.css';
import { MapNotes, MapNotesMenu, NoteLabels, useMapNotes } from './graph-notes.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { type ProjectFiles, kindOf } from './sources.js';
import type { AgentNow } from './agent-now.js';
import { useGraphProjection, type ServerClaimSummary, type ServerGraphOverviewSummary, readGraphOverviewServer } from './use-graph-projection.js';
import { useMemo, useState, useEffect, useRef, useCallback, useLayoutEffect, type PointerEvent as ReactPointerEvent, type KeyboardEvent as ReactKeyboardEvent, type CSSProperties } from 'react';
import { useTurns } from './work-turns.js';
import { useTerminalTurns } from './terminal-turns.js';
import { useNotebookTurns } from './kernel-turns.js';
import { withActiveTurn, graphUpdates, type GraphUpdate } from '../src/graph-updates.js';
import { useEventMarks } from './timeline-events.js';
import { withoutGraphMarks } from '../src/timeline-events.js';
import { foldVersions, buildWorkGraph, type GraphEvent, type GraphNode } from '../src/work-graph.js';
import { useMeaning } from './meaning.js';
import { buildWorkLayers, type Claim, type WorkNode, support, ancestors, flows, shownAs, talksOf, lineFiles } from '../src/work-layers.js';
import { lineName, isPicture, targetOf, excerptAround, type View, zoomLimits, pageAt, frameReadable, readable, wholeAt, talkId, searchKindLabel, levelLabel } from './graph-text.js';
import { layoutLayers, readingPositions, type Item, outputGroups, type Wire } from '../src/layers-layout.js';
import { type TimelineChosen, stepCaption, type TimelinePick, Timeline } from './timeline.js';
import { useImeGuard, isImeComposing } from './platform.js';
import { ObservationWarning, Inspector } from './graph-inspector.js';
import { GraphHead, Wires, Frame, FileCard, place, ClaimCard, LineCard, WorkRow, MiniMap } from './graph-canvas.js';
import { Icon } from './icons.js';
import { Findings } from './graph-findings.js';
import { ReplayUpdateInspector } from './graph-updates.js';
import { AgentLensDrawer } from './agent-lens-drawer.js';
import { clock } from './timeline-kinds.js';
export { WorkStrip } from './graph-filters.js';

export function WorkGraph({ initialResource, initialPath, onReview, client, snapshot, files, agentNow, following, principalId, notesText = '', onFollow, onStopFollowing, onStudio, workspace, onAgent }: {
  initialResource?: {id:string;version:string}|null; initialPath?: string | null; client: BrowserClient; snapshot: WorkspaceSnapshot; files: ProjectFiles; agentNow: AgentNow | null; following: boolean; principalId?: string;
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
  const [showMap, setShowMap] = useState(!!initialResource || !!initialPath || following || !!agentNow?.running);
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
  const [cursor, setCursor] = useState<number | null>(null), [playing, setPlaying] = useState(false), [speed, setSpeed] = useState(1);
  const mapNotes = useMapNotes(client, snapshot, files, layers, turns);
  const annotated = cursor === null ? mapNotes.marked : undefined;
  const scene = useMemo(() => layoutLayers(layers, open, { annotated, figure: path => isPicture(path) && !!newest(path)?.resource, wrap: wrapWidth, quiet: showQuiet }), [layers, open, newest, wrapWidth, showQuiet, annotated]);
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
  const { query, setQuery, searchFocused, setSearchFocused, searchCursor, setSearchCursor, searchWrapRef, found } =
    useGraphSearch(client, snapshot.project.id, serverProj, layers, lines, scene, open);

  // Toolbar popovers: Stale claims, Open to-dos, and symmetric Agent view (server topology).
  const searchIme = useImeGuard();
  const [drawer, setDrawer] = useState<'stale' | 'todos' | 'agent' | 'notes' | null>(null);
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
  const [replayReaderHidden, setReplayReaderHidden] = useState(false);
  const [liveReaderHidden, setLiveReaderHidden] = useState(false);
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
  const updateTimes = useMemo(() => updates.map(u => u.at), [updates]);
  function jumpTo(u: GraphUpdate | null) {
    setPlaying(false); setSelected(null); setJumpId(u?.id ?? null); setCursor(u?.at ?? null);
    if (u) setReplayReaderHidden(false);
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
      setReplayReaderHidden(false);
      if (preReplayOpenRef.current === null) preReplayOpenRef.current = new Set(open);
    } else if (preReplayOpenRef.current !== null) {
      const restore = preReplayOpenRef.current;
      preReplayOpenRef.current = null;
      lastReplayLineRef.current = null;
      setReplayReaderHidden(false);
      setOpen(restore);
    }
  }, [cursor !== null]);
  useEffect(() => { setLiveReaderHidden(false); }, [!!agentNow?.running]);

  const replayTarget = useMemo(
    () => (cursor !== null && !stop && replayInfo?.workId ? targetOf(layers, replayInfo.workId) : null),
    [cursor, stop, replayInfo?.workId, layers],
  );
  const liveUpdate = cursor === null && !!agentNow?.running && !!update && !!layers.nodes.get('a:' + update.turn)?.running ? update : null;
  const showReplayUpdate = !target && cursor !== null && !!stop && !replayReaderHidden;
  const showReplayStep = !target && cursor !== null && !stop && !!replayTarget && !replayReaderHidden;
  const showLiveUpdate = !target && cursor === null && !!liveUpdate && !liveReaderHidden;
  const inspectorOpen = !!target || showReplayUpdate || showReplayStep || showLiveUpdate;
  const actionKindLabel = (action: string | undefined): string | null => {
    if (!action) return null;
    if (action === 'ask') return uiText("Question");
    if (action === 'answer' || action === 'say') return uiText("Reply");
    if (action === 'read') return uiText("Read");
    if (action === 'edit') return uiText("Edit");
    if (action === 'write') return uiText("Write");
    if (action === 'run' || action === 'execute') return uiText("Run");
    if (action === 'changed') return uiText("File changed");
    if (action === 'capture') return uiText("Snapshot");
    return action.charAt(0).toUpperCase() + action.slice(1);
  };
  const allTimelineTimes = useMemo(() => [...process.events.map(e => e.at), ...marks.map(m => m.at)], [process.events, marks]);
  const replayKindLabel = stop?.kind ?? actionKindLabel(current?.action);
  const replayCounterLabel = cursor === null ? ''
    : stop && useUpdates ? `${updateIndex + 1} / ${updates.length}`
    : `${allTimelineTimes.filter(at => at <= cursor).length} / ${allTimelineTimes.length}`;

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
      const index = cursor === null ? (liveUpdate ? updateIndex - 1 : updates.length - 1) : dir === 1 ? updateIndex + 1 : prev;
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
    const readingPosition = positions.get(uiText("Work"));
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
  useEffect(() => {
    if (!seeking || !items.has(seeking)) return;
    const p = items.get(seeking)!, box = canvas.current?.getBoundingClientRect();
    if (box) {
      // On narrow layouts the Inspector floats over the map. Center a cited node
      // in the part that remains visible next to its explanation.
      const inspector = canvas.current?.parentElement?.querySelector('.graph-inspector')?.getBoundingClientRect();
      const free = inspector && inspector.left > box.left ? Math.min(box.width, inspector.left - box.left) : box.width;
      const k = Math.max(viewNow.current.k, readable);
      glide({ k, x: free / 2 - (p.x + p.width / 2) * k, y: box.height / 2 - (p.y + p.height / 2) * k });
    }
    setSeeking(null);
  }, [seeking, items]);

  // Apple HIG Inspectors: when opening the right-hand inspector on a canvas node (especially in
  // the right-hand Made / Concluded columns), pan smoothly if the node sits behind or near the
  // inspector edge so the inspected object stays visible beside its details.
  useEffect(() => {
    if (!selected || seeking) return;
    const id = selected;
    const raf = requestAnimationFrame(() => {
      const p = items.get(id), box = canvas.current?.getBoundingClientRect();
      if (!p || !box || box.width < 200) return;
      const v = viewNow.current;
      const left = p.x * v.k + v.x, right = (p.x + p.width) * v.k + v.x;
      const top = p.y * v.k + v.y, bottom = (p.y + p.height) * v.k + v.y;
      const pad = 28;
      if (right > box.width - pad || left < pad || bottom > box.height - pad || top < pad) {
        const nextX = right > box.width - pad
          ? box.width / 2 - (p.x + p.width / 2) * v.k
          : left < pad ? pad - p.x * v.k : v.x;
        const nextY = (bottom > box.height - pad || top < pad)
          ? box.height / 2 - (p.y + p.height / 2) * v.k
          : v.y;
        glide({ k: v.k, x: nextX, y: nextY });
      }
    });
    return () => cancelAnimationFrame(raf);
  }, [selected]);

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
  }, [cursor, followReplay, replayInfo?.activeItemId, replayInfo?.lineId, showQuiet, scene, stop?.id, inspectorOpen]);
  // Every node under one opens: its complete record, step by step.
  function openAll(id: string) {
    const all: string[] = [];
    const walk = (node?: WorkNode) => { if (!node || node.level === 'step') return; all.push(node.id); node.children.forEach(child => walk(layers.nodes.get(child))); };
    walk(layers.nodes.get(id));
    stored.current = true; anchor.current = null;
    setOpen(prev => new Set([...prev, ...ancestors(layers, id).filter(a => a !== layers.root), ...all]));
  }
  useEffect(() => { if (initialResource) { const hit = [...layers.artifacts.values()].find(a => a.nodes.some(n => (n.versions ?? (n.resource ? [{ resource: n.resource }] : [])).some(v => v.resource.id === initialResource.id && v.resource.version === initialResource.version))); const line = hit && lines.find(l => lineFiles(layers, l.id).made.some(f => f.path === hit.path)); if (hit && line) reveal(line.id + '|' + hit.path); } }, [initialResource?.id, initialResource?.version, layers.artifacts.size]);
  useEffect(() => {
    if (!initialPath || !lines.length) return;
    const madeLine = lines.find(l => lineFiles(layers, l.id).made.some(f => f.path === initialPath));
    const touchedLine = !madeLine ? lines.find(l => layers.touches.some(t => t.path === initialPath && ancestors(layers, t.work).includes(l.id))) : undefined;
    const targetLine = madeLine ?? touchedLine ?? lines[0];
    if (targetLine) {
      setShowMap(true);
      reveal(targetLine.id + '|' + initialPath);
    }
  }, [initialPath, lines.length, layers.artifacts.size]);
  // Following keeps the Agent in view: its line and message open, and the node it is on stays on screen.
  useEffect(() => {
    // A note is about the selected work. Keep its anchor in sight while the side Agent answers.
    if (!following || !live?.work || cursor !== null) return;
    if (selected && agentNow?.conversationId && mapNotes.entries.get(selected)?.draft?.conversation === agentNow.conversationId) return;
    const above = ancestors(layers, live.work).filter(id => { const level = layers.nodes.get(id)!.level; return level === 'line' || level === 'talk' || level === 'ask'; });
    if (above.some(id => !open.has(id))) { setOpen(prev => new Set([...prev, ...above])); return; }
    const p = liveItem && items.get(liveItem), box = canvas.current?.getBoundingClientRect(), v = viewNow.current;
    if (!p || !box) return;
    const left = p.x * v.k + v.x, top = p.y * v.k + v.y;
    if (left < 24 || top < 64 || left + p.width * v.k > box.width - 24 || top + p.height * v.k > box.height - 24) glide({ ...v, x: box.width / 2 - (p.x + p.width / 2) * v.k, y: box.height / 2 - (p.y + p.height / 2) * v.k });
  }, [following, live?.work, liveItem, scene, selected, mapNotes.entries, agentNow?.conversationId]);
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
    if (event.button !== 0 || (event.target as HTMLElement).closest('.graph-node, .graph-note-label, .lg-frame-head, .graph-nav, .graph-overlay, .graph-legend')) return;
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
      <summary>{uiText("Graph may omit files. See folders to check.")}</summary>
      {partialFolders.map(dir => <div key={dir}>{dir === '.' ? uiText("Project folder") : dir}</div>)}
    </details> : <>{uiText("Graph may omit files. Check")} <strong>{partialFolders[0] && partialFolders[0] !== '.' ? partialFolders[0] : uiText("the project folder")}</strong> {uiText("directly.")}</>}
  </div>}</>;
  if (!loading && !nbLoading && !scene.items.length && !marks.length) return <section className="graph-page"><GraphHead counts={null} />{coverage}<div className="studio-empty"><span className="empty-symbol"><Icon name="graph" size={26} stroke={1.5} /></span><h2>{graphProblem ? uiText("Rho couldn't load work history") : issues.length ? uiText("Some history is unreadable") : uiText("Nothing recorded yet")}</h2>
    <p>{graphProblem ? uiText("Earlier records stay on disk; Rho will retry.") : issues.length ? uiText("Check the original records before repeating any work.") : uiText("Recorded sessions and file changes appear here once work starts.")}</p>
    {graphProblem && <p className="inline-error" role="alert">{graphProblem}</p>}
    <div className="empty-actions"><button className="primary" onClick={() => onAgent()}><Icon name="prompt" size={17} stroke={1.6} /><span>{uiText("Ask Agent")}</span></button></div></div></section>;
  const modes = hasFindings && <div className="graph-modes" role="group" aria-label={uiText("Graph view")}>
    <button aria-pressed={reading} onClick={() => {
      setPlaying(false);
      setDrawer(null);
      setShowMap(false);
    }}>{uiText("Findings")}</button>
    <button aria-pressed={!reading} onClick={() => setShowMap(true)}>{uiText("Activity map")}</button>
  </div>;
  if (reading) return <section className="graph-page" aria-labelledby="graph-title">
    <h1 id="graph-title" className="visually-hidden">{uiText("Graph")}</h1>
    {coverage}
    {graphProblem && <p className="inline-error graph-problem" role="alert">{graphProblem}</p>}
    <Findings modes={modes} client={client} snapshot={snapshot} layers={layers} lines={lines}
      lineId={readLine} claimId={readClaim} onLine={id => { setReadLine(id); setReadClaim(''); }}
      onClaim={setReadClaim} onReview={onReview}
      onTrace={id => { setCursor(null); setQuery(''); setShowMap(true); reveal(id); }} />
  </section>;
  return <MapNotes.Provider value={mapNotes}><section className="graph-page" aria-labelledby="graph-title">
    <GraphHead modes={modes} counts={counts} omitted={serverProj.supported ? 0 : omitted + notebook.omitted} reading={!serverProj.supported && read < sessions.length ? { read, of: sessions.length } : null}>
      <div ref={toolsPopoverRef} className="graph-tool-pills">
        {cursor === null && <MapNotesMenu open={drawer === 'notes'} toggle={() => setDrawer(drawer === 'notes' ? null : 'notes')} select={reveal} />}
        {staleClaims.length > 0 && <div className="graph-pop-wrap">
          <button type="button" className={'graph-alert-pill stale' + (drawer === 'stale' ? ' open' : '')} aria-expanded={drawer === 'stale'} onClick={() => setDrawer(drawer === 'stale' ? null : 'stale')}>
            <Icon name="info" size={13} stroke={2} /><span>{staleClaims.length} {uiText("stale")}</span>
          </button>
          {drawer === 'stale' && <div className="graph-popover stale-popover" role="dialog" aria-label={uiText("Stale claims")}>
            <div className="graph-popover-head"><strong>{uiText("Stale claims")}</strong><span>{staleClaims.length} {uiText("need review")}</span></div>
            <ul className="graph-popover-list">{staleClaims.map(c => {
              const sf = c.trace?.files.find(f => f.later);
              const ownerLine = layers.nodes.get(c.line);
              return <li key={c.id} className="stale-row">
                <button type="button" className="stale-claim-btn" onClick={() => { setDrawer(null); reveal(c.id); }}>
                  <span className="stale-claim-title">{c.text}</span>
                  <small>{ownerLine ? lineName(ownerLine) : uiText("Notes")} · {sf?.path ?? c.paths[0]}</small>
                </button>
                {sf?.changedByStep && <button type="button" className="stale-step-btn" onClick={() => { setDrawer(null); reveal(sf.changedByStep!.stepId); }}>
                  <Icon name="run" size={12} /><span>{uiText("Changed by:")} {sf.changedByStep.title}</span><Icon name="chevron" size={11} />
                </button>}
              </li>;
            })}</ul>
          </div>}
        </div>}
        {openTodos.length > 0 && <div className="graph-pop-wrap">
          <button type="button" className={'graph-alert-pill todos' + (drawer === 'todos' ? ' open' : '')} aria-expanded={drawer === 'todos'} onClick={() => setDrawer(drawer === 'todos' ? null : 'todos')}>
            <Icon name="list" size={13} /><span>{openTodos.length} {openTodos.length === 1 ? uiText("to-do") : uiText("to-dos")}</span>
          </button>
          {drawer === 'todos' && <div className="graph-popover todos-popover" role="dialog" aria-label={uiText("Open to-dos")}>
            <div className="graph-popover-head"><strong>{uiText("Open to-dos in notes")}</strong><span>{openTodos.length}</span></div>
            <ul className="graph-popover-list">{openTodos.map((t, idx) => <li key={t.lineId + ':' + idx}>
              <button type="button" className="graph-pop-row" onClick={() => { setDrawer(null); reveal(t.lineId); }}>
                <span>{t.text}</span><small>{t.lineTitle}</small>
              </button>
            </li>)}</ul>
          </div>}
        </div>}
        {quietLines.length > 0 && visibleLines.length > 0 && <button type="button" className={'small-button graph-quiet-btn' + (showQuiet ? ' open' : '')} aria-pressed={showQuiet} title={showQuiet ? uiText("Hide read-only Q&A and terminal threads") : uiText("Show read-only threads that changed no project files")} onClick={() => { touched.current = false; setShowQuiet(s => !s); }}>
          <span>{quietLines.length} {uiText("read-only")}</span>
        </button>}
        {serverProj.graphReadSupported && <div className="graph-pop-wrap">
          <button type="button" className={'small-button graph-agent-view-btn' + (drawer === 'agent' ? ' open' : '')} aria-expanded={drawer === 'agent'} title={uiText("See the exact compact graph overview that Agents read via graph.read")} onClick={() => { setAgentLensOpen(false); setDrawer(drawer === 'agent' ? null : 'agent'); }}>
            <Icon name="spark" size={13} /><span>{uiText("Agent view")}</span>
          </button>
        </div>}
      </div>
      {open.size > 0 && <button className="small-button" onClick={() => { stored.current = true; touched.current = false; setSelected(null); setOpen(new Set()); }}>{uiText("Collapse all")}</button>}
      <div ref={searchWrapRef} className="graph-search-wrap">
        <label className="graph-search"><Icon name="search" size={14} /><input type="search" placeholder={uiText("Search graph…")} aria-label={uiText("Find in all the work")} value={query}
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
        {searchFocused && found && <div className="graph-search-pop" role="listbox" aria-label={uiText("Search results")}>
          <div className="graph-search-pop-head">
            <span>{found.matches.length ? uiText("{0} of {1}", Math.min(searchCursor + 1, found.matches.length), found.matches.length) : uiText("No matches")}</span>
            {found.matches.length > 1 && <span className="graph-search-steppers">
              <button type="button" className="icon-button" aria-label={uiText("Previous match")} title={uiText("Previous (↑)")} onClick={() => pickSearchMatch(searchCursor - 1)}><Icon name="back" size={12} /></button>
              <button type="button" className="icon-button" aria-label={uiText("Next match")} title={uiText("Next (↓)")} onClick={() => pickSearchMatch(searchCursor + 1)}><Icon name="chevron" size={12} /></button>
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
          </li>)}</ul> : <p className="graph-search-empty">{uiText("Try a file name, function, error text, or keyword from the notes.")}</p>}
        </div>}
      </div>
      {waitingWork && <button className="graph-waiting" onClick={() => reveal(waitingWork)}><span className="pulse-dot" aria-hidden="true" />{uiText("Needs your choice")}</button>}
      <button
        type="button"
        className={'small-button' + (agentLensOpen ? ' active' : '')}
        aria-pressed={agentLensOpen}
        title={uiText("Inspect the exact digest, Δ/K boundary, and high-density scan projection visible to the Agent")}
        onClick={() => { setDrawer(null); setAgentLensOpen(open => !open); }}
      >
        <Icon name="eye" size={14} /> {uiText("Agent Lens")}
      </button>
      {agentNow?.running && <button className={'follow-toggle' + (following ? ' on' : '')} aria-pressed={following} title={following ? uiText("The graph keeps the Agent in view as it works.") : uiText("Keep the Agent in view as it works.")} onClick={following ? onStopFollowing : onFollow}>
        {following ? <><span className="pulse-dot" aria-hidden="true" />{uiText("Following")} {agentNow.agent}</> : <><Icon name="follow" size={15} />{uiText("Follow")} {agentNow.agent}</>}</button>}
    </GraphHead>
    {coverage}
    {graphProblem && <p className="inline-error graph-problem" role="alert">{graphProblem}</p>}
    <div className={'graph-body' + (inspectorOpen ? ' inspecting' : '')}>
      <div ref={canvas} className={'graph-canvas' + (focus ? ' focusing' : '') + (cursor !== null ? ' replaying' : '')} tabIndex={-1} onPointerDown={pan} onKeyDown={keys}
        onScroll={e => { const el = e.currentTarget, dx = el.scrollLeft, dy = el.scrollTop; if (!dx && !dy) return; el.scrollLeft = 0; el.scrollTop = 0; const v = viewNow.current; setView({ ...v, x: v.x - dx, y: v.y - dy }); }}>
        {drawer === 'agent' && <div className="graph-popover agent-popover" style={{ top: 12, right: 12, zIndex: 35 }} role="dialog" aria-label={uiText("Agent graph overview")} onPointerDown={e => e.stopPropagation()}>
          <div className="graph-popover-head">
            <strong>{uiText("Symmetric Agent view")}</strong>
            <span className="agent-rev">{serverProj.revision ? uiText("rev {0}", serverProj.revision) : 'graph.read'}</span>
            {agentOverview?.topology && <button type="button" className="text-button" onClick={() => { void navigator.clipboard?.writeText(agentOverview.topology).then(() => { setCopiedTopo(true); setTimeout(() => setCopiedTopo(false), 1600); }); }}>
              <Icon name="copy" size={13} /><span>{copiedTopo ? uiText("Copied") : uiText("Copy")}</span>
            </button>}
            <button type="button" className="icon-button" aria-label={uiText("Close Agent view")} onClick={() => setDrawer(null)}>
              <Icon name="close" size={14} />
            </button>
          </div>
          <p className="graph-popover-note">{uiText("Agents query this same server-owned graph via")} <code>rho_graph_read</code> {uiText("and")} <code>rho graph digest</code> {uiText("without waking any session.")}</p>
          <pre className="agent-topology">{agentOverview?.topology ?? uiText("Reading server graph topology…")}</pre>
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
        {loading ? <div className="loading-state" role="status"><span className="loading-dot" /><span>{uiText("Reading what was done…")}</span></div> : <>
          <div className={'graph-world' + (gliding ? ' gliding' : '')} data-zoom={near ? 'near' : 'far'} style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`, width: scene.width, height: scene.height, '--k': view.k } as CSSProperties}>
            {/* Layer 1: Inter-line flow wires sit BEHIND open frames so they never slice across open steps */}
            <Wires layer="flow" muted={hasOpenFrames && !focus && cursor === null} scene={scene} items={items} on={wireOn} flowing={wireFlowing} focusing={!!focus} labels={near} dim={dim} later={w => { const a = items.get(w.from), b = items.get(w.to); return !!a && !!b && (later(a) || later(b)); }} live={liveItem} />
            {/* Layer 2: Open line frames with solid subtle canvas card surface */}
            {scene.items.filter(i => i.kind === 'frame').map(item => <Frame key={item.id} item={item} viewport={positions.size ? { x: -view.x / view.k, width: canvasWidth / view.k } : undefined} node={layers.nodes.get(item.ref)!} layers={layers} hasIn={flowPorts.ins.has(item.id)} hasOut={flowPorts.outs.has(item.id)} replayActive={replayInfo?.lineId === item.id} replaySoft={replayDim(item.id)} selected={selected === item.id} dimmed={!!found && !found.shown.has(item.id) && ![...found.shown].some(id => items.get(id)?.line === item.id)} flag={null}
              onSelect={() => setSelected(selected === item.id ? null : item.id)} onToggle={() => toggle(item.id)} />)}
            {/* Layer 3: Intra-frame file/work/claim wires */}
            <Wires layer="inner" muted={false} scene={scene} items={items} on={wireOn} flowing={wireFlowing} focusing={!!focus} labels={near} dim={dim} later={w => { const a = items.get(w.from), b = items.get(w.to); return !!a && !!b && (later(a) || later(b)); }} live={liveItem} />
            {cursor === null && <NoteLabels items={items} dim={dim} select={reveal} />}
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
                const dir = first.slice(0, first.lastIndexOf('/') + 1) || uiText("Project root");
                const label = paths.length + ' ' + ext + ' files';
                return <button key={item.id} className="graph-node lg-file lg-bundle output" data-node={item.id} data-kind="bundle" style={place(item)}
                  aria-label={(item.open ? (uiText("Collapse") + " ") : (uiText("Expand") + " ")) + label + (" " + uiText("in") + " ") + dir + (uiText(", including") + " ") + first.split('/').at(-1)} title={paths.join('\n')} aria-expanded={!!item.open}
                  data-dimmed={dim(item.id) || undefined} data-later={later(item) || undefined} onClick={() => toggle(item.id)}>
                  <span className="graph-node-icon"><Icon name="folder" size={15} /></span>
                  <span className="lg-text"><strong className="lg-title">{label}</strong><span className="lg-note">{first.split('/').at(-1)} +{paths.length - 1}</span></span>
                  <Icon name="chevron" size={13} />
                </button>;
              }
              if (item.kind === 'bundle') return <button key={item.id} className="graph-node lg-file lg-bundle" data-node={item.id} data-kind="bundle" style={place(item)} aria-label={uiText("{0} files from {1}: {2}. Go there", item.paths!.length, layers.nodes.get(item.ref)?.title, item.paths!.join(', '))} title={item.paths!.join('\n')}
                data-dimmed={dim(item.id) || undefined} data-later={later(item) || undefined} onClick={() => setSelected(item.ref)}>
                <span className="graph-node-icon"><Icon name="workflow" size={14} stroke={1.8} /></span><span className="lg-text"><strong className="lg-title">{item.paths!.length} {uiText("files")}</strong><span className="lg-note">{uiText("From")} {lineName(layers.nodes.get(item.ref)!)}</span></span></button>;
              if (item.kind === 'claim') return <ClaimCard key={item.id} {...common} claim={layers.claims.find(c => c.id === item.ref)!} />;
              const node = layers.nodes.get(item.ref)!;
              if (item.kind === 'line') return <LineCard key={item.id} {...common} node={node} layers={layers} hasIn={flowPorts.ins.has(item.id)} hasOut={flowPorts.outs.has(item.id)} replay={replayInfo?.lineId === item.id ? replayInfo : null} replaySoft={replayDim(item.id)} figure={item.figure ? newest(lineFiles(layers, node.id).made.map(f => f.path).reverse().find(p => isPicture(p) && newest(p)?.resource) ?? '') : undefined} client={client} snapshot={snapshot} near={near} flag={flag(item.id)} waiting={!!waitingWork && liveItem === item.id} onToggle={() => toggle(item.id)} />;
              const parentNode = node.parent ? layers.nodes.get(node.parent) : undefined;
              const repeatOfParent = node.level === 'step' && node.action === 'say' && parentNode?.level === 'activity' && !!parentNode.said;
              return <WorkRow key={item.id} {...common} node={node} current={!!replayInfo?.activeItemId && replayInfo.activeItemId === item.id} flag={flag(item.id)} waiting={!!waitingWork && shownAs(layers, waitingWork, open) === item.id} repeatOfParent={repeatOfParent} parentTitle={parentNode?.title} onToggle={() => toggle(item.id)} />;
            })}
          </div>
          {focus && target && <div className="graph-overlay"><span>{target.kind === 'claim' ? uiText("What this statement rests on, and the work that made it") : target.kind === 'talk' ? uiText("What this conversation used and made") : target.kind === 'file' ? <>{uiText("The work that touched")} <strong>{target.path.split('/').at(-1)}</strong> {uiText("and what is concluded from it")}</> : target.node.level === 'step' ? uiText("The files in this step") : target.node.terminal ? uiText("What these commands used and made") : (uiText("What this") + " ") + levelLabel[target.node.level].toLowerCase() + (" " + uiText("used and made"))}</span><button className="small-button" onClick={() => setSelected(null)}>{uiText("Show everything")}</button></div>}
          <div className="graph-nav">
            <MiniMap scene={scene} view={view} canvas={canvas} dim={dim} live={replayInfo?.activeItemId ?? liveItem} moves={moves} onMove={setView} />
            {keyOpen && <div className="graph-key-list" role="dialog" aria-label={uiText("Edge legend")}>
              <span><i className="line flow" />{uiText("Shared file across lines")}</span>
              <span><i className="line reported" />{uiText("Reported by Agent")}</span>
              <span title={uiText("Statically referenced in a shell command or parsed script AST")}><i className="line named" />{uiText("Referenced in code or command")}</span>
              <span title={uiText("Observed via runtime file I/O hooks or filesystem changes")}><i className="line observed" />{uiText("Read or written during run")}</span>
              {layers.claims.length > 0 && <span><i className="line declared" />{uiText("Written in project notes")}</span>}
            </div>}
            <div className="graph-zoom" role="group" aria-label={uiText("Zoom and legend")}>
              {positions.size > 1 && <select aria-label={uiText("Go to column")} value="" onChange={event => {
                const next = positions.get(event.target.value);
                if (!next) return;
                touched.current = true; setPlaying(false); if (following) onStopFollowing();
                glide(next);
              }}>
                <option disabled value="">{uiText("Go to…")}</option>
                {[...positions.keys()].map(name => <option key={name}>{name}</option>)}
              </select>}
              <button className="icon-button" aria-label={uiText("Fit the graph")} title={uiText("Fit (0)")} onClick={() => fit()}><Icon name="fit" size={15} /></button>
              <button className="icon-button" aria-label={uiText("Zoom out")} title={uiText("Zoom out (−)")} onClick={() => zoomBy(1 / 1.2)}><Icon name="minus" size={15} /></button>
              <span className="graph-zoom-value" aria-live="polite">{Math.round(view.k * 100)}%</span>
              <button className="icon-button" aria-label={uiText("Zoom in")} title={uiText("Zoom in (+)")} onClick={() => zoomBy(1.2)}><Icon name="plus" size={15} /></button>
              <span className="graph-zoom-sep" aria-hidden="true" />
              <button className={'icon-button graph-key-btn' + (keyOpen ? ' active' : '')} aria-expanded={keyOpen} aria-label={uiText("What the lines mean")} title={uiText("Edge legend")} onClick={() => setKeyOpen(k => !k)}><Icon name="info" size={14} /></button>
            </div>
          </div>
        </>}
      </div>
      {target ? (
        <Inspector key={selected} target={target} layers={layers} open={open} process={process} turns={turns} notesText={effectiveNotes} holds={holds} newest={newest} waiting={waiting && waitingWork === selected ? waiting.waiting! : undefined} client={client} snapshot={snapshot} principalId={principalId} workspace={workspace}
          cursor={cursor} agentOf={agentOf}
          replayBanner={cursor !== null ? {
            label: uiText("Replay"),
            time: clock(cursor, true),
            counter: replayCounterLabel.replace(/\s+/g, ''),
            failed: !!replayInfo?.isFailed,
            isLiveReplay: false,
            onBack: () => { setSelected(null); setReplayReaderHidden(false); },
          } : null}
          onStudio={onStudio} onAgent={onAgent} onSelect={reveal} onToggleLine={toggle} onOpenAll={openAll}
          onClose={() => { setSelected(null); if (cursor !== null) setReplayReaderHidden(true); }} />
      ) : (showReplayUpdate || showLiveUpdate) ? (
        <ReplayUpdateInspector
          updates={updates}
          index={updateIndex}
          live={showLiveUpdate}
          layers={layers}
          onJump={jumpTo}
          onReveal={id => { setPlaying(false); reveal(id); }}
          onAgent={onAgent}
          onClose={() => { if (showLiveUpdate) setLiveReaderHidden(true); else setReplayReaderHidden(true); }}
        />
      ) : showReplayStep && replayTarget ? (
        <Inspector key={'replay:' + (replayInfo?.workId ?? cursor)} target={replayTarget} layers={layers} open={open} process={process} turns={turns} notesText={effectiveNotes} holds={holds} newest={newest} client={client} snapshot={snapshot} principalId={principalId} workspace={workspace}
          cursor={cursor} agentOf={agentOf}
          replayBanner={{
            label: replayKindLabel ? uiText("Replay · {0}", replayKindLabel) : uiText("Replay"),
            time: clock(cursor!, true),
            counter: replayCounterLabel,
            failed: !!replayInfo?.isFailed,
            isLiveReplay: true,
          }}
          onStudio={onStudio} onAgent={onAgent} onSelect={reveal} onToggleLine={toggle} onOpenAll={openAll}
          onClose={() => setReplayReaderHidden(true)} />
      ) : null}
    </div>
    {(process.events.length > 0 || marks.length > 0) && <Timeline graph={process} marks={marks} cursor={cursor} playing={playing} running={!!agentNow?.running} speed={speed} onSpeed={setSpeed}
      collapsed={!timelineOpen} onToggleCollapsed={toggleTimeline}
      followSteps={followReplay} onToggleFollowSteps={() => setFollowReplay(f => !f)}
      onStep={stepReplay} currentCaption={replayInfo?.caption} currentKind={replayKindLabel} currentFailed={!!replayInfo?.isFailed}
      replayMode={updates.length > 0 ? {
        mode: useUpdates ? 'updates' : 'actions',
        onMode: m => { setPlaying(false); setDetail(m === 'actions'); },
        updateIndex: Math.max(0, updateIndex),
        updateCount: updates.length,
        updateTimes,
        onUpdateStop: !!stop,
        onJumpUpdate: i => jumpTo(updates[i] ?? null),
      } : undefined}
      readerOpen={inspectorOpen}
      onToggleReader={() => {
        if (target) { setSelected(null); setReplayReaderHidden(false); }
        else setReplayReaderHidden(h => !h);
      }}
      liveReader={liveUpdate ? {
        open: showLiveUpdate,
        onToggle: () => {
          if (target) { setSelected(null); setLiveReaderHidden(false); }
          else setLiveReaderHidden(h => !h);
        },
      } : null}
      chosen={chosen} onPick={pick} onCursor={at => { setPlaying(false); setSelected(null); setJumpId(null); setCursor(at); if (at === null) { touched.current = false; } else { touched.current = true; } }} onPlay={() => { if (playing) setPlaying(false); else { setSelected(null); setReplayReaderHidden(false); touched.current = true; if (cursor !== null && nextAt === undefined) setCursor(null); setPlaying(true); } }} />}
  </section></MapNotes.Provider>;
}
