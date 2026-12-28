import { useMapNotes } from './graph-notes.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { type ProjectFiles, kindOf } from './sources.js';
import type { AgentNow } from './agent-now.js';
import { useGraphProjection, type ServerClaimSummary } from './use-graph-projection.js';
import { useContext, useMemo, useState, useEffect, useRef, useCallback, useLayoutEffect } from 'react';
import { ShellContext } from './shell-services.js';
import { canCapture } from './canvas.js';
import { observations, observed } from '../src/recorded-files.js';
import { staleTable } from './table-compare-link.js';
import { useTurns } from './work-turns.js';
import { useTerminalTurns } from './terminal-turns.js';
import { useNotebookTurns } from './kernel-turns.js';
import { withActiveTurn, graphUpdates } from '../src/graph-updates.js';
import { useEventMarks } from './timeline-events.js';
import { withoutGraphMarks } from '../src/timeline-events.js';
import { foldVersions, buildWorkGraph } from '../src/work-graph.js';
import { useMeaning } from './meaning.js';
import { buildWorkLayers, type Claim, type WorkNode, ancestors, lineFiles } from '../src/work-layers.js';
import { lineName, isPicture } from './graph-text.js';
import { layoutLayers, readingPositions } from '../src/layers-layout.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';

export function useGraphData(client: BrowserClient, snapshot: WorkspaceSnapshot, files: ProjectFiles, agentNow: AgentNow | null, notesText: string) {
  const shell = useContext(ShellContext);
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
  const mapNotes = useMapNotes(client, snapshot, files, layers, turns);
  const [smartFold, setSmartFold] = useState(true);
  const updates = useMemo(() => graphUpdates(layers), [layers]);
  const reviews = snapshot.annotations as unknown as RhoOutput<'annotation.list'>;
  const activeReview = Array.isArray(reviews) && snapshot.catalog.operations.some(op => op.method === 'annotation.read' && op.authorized && op.state === 'available')
    ? reviews.at(-1)
    : undefined;
  const historyFiles = useMemo(() => {
    const resourceGroups = observations(snapshot.resources);
    const byPath = new Map<string, {
      path: string;
      lineId: string;
      versionCount: number;
      latestAt: number;
      stepId?: string;
      stepTitle?: string;
      noteUpdated: boolean;
      serverClaim?: ServerClaimSummary;
      canCompare: boolean;
      claimCount: number;
    }>();
    const lineForPath = (path: string) => {
      const made = lines.find(l => lineFiles(layers, l.id).made.some(f => f.path === path));
      if (made) return made.id;
      const touched = lines.find(l => layers.touches.some(t => t.path === path && ancestors(layers, t.work).includes(l.id)));
      if (touched) return touched.id;
      const claimed = lines.find(l => layers.claims.some(c => c.line === l.id && c.paths.includes(path)));
      return claimed?.id ?? lines[0]?.id ?? '';
    };
    const candidatePaths = new Set<string>();
    for (const p of layers.artifacts.keys()) candidatePaths.add(p);
    for (const p of resourceGroups.keys()) candidatePaths.add(p);
    for (const c of layers.claims) for (const p of c.paths) candidatePaths.add(p);
    for (const p of candidatePaths) {
      if (!p || p === 'project-notes.md' || p.startsWith('.rho/')) continue;
      const artifact = layers.artifacts.get(p);
      const versions = new Set<string>();
      let latestAt = 0;
      for (const n of artifact?.nodes ?? []) {
        for (const v of n.versions ?? []) { versions.add(v.resource.version); latestAt = Math.max(latestAt, v.capturedAt ?? 0); }
        if (n.resource) { versions.add(n.resource.version); latestAt = Math.max(latestAt, n.capturedAt ?? 0); }
      }
      for (const entry of resourceGroups.get(p) ?? []) {
        versions.add(entry.version);
        latestAt = Math.max(latestAt, observed(entry));
      }
      const touches = layers.touches.filter(t => t.path === p);
      const writes = touches.filter(t => t.makes || t.verb === 'concurrent_changed').sort((a, b) => b.at - a.at);
      if (writes[0]) latestAt = Math.max(latestAt, writes[0].at);
      const linkedClaims = layers.claims.filter(c => c.paths.includes(p));
      const updatedClaim = linkedClaims.find(c => c.trace?.files.some(f => f.path === p && f.later));
      const traceFile = updatedClaim?.trace?.files.find(f => f.path === p && f.later);
      const srv = updatedClaim ? serverProj.claimsById.get(updatedClaim.id) : undefined;
      const tableDiff = srv ? staleTable(srv, snapshot) : null;
      const canCompare = !!(tableDiff && !tableDiff.problem && tableDiff.path === p && shell?.compareStaleClaim);
      const stepId = traceFile?.changedByStep?.stepId ?? writes[0]?.work;
      const stepTitle = traceFile?.changedByStep?.title ?? (writes[0] ? layers.nodes.get(writes[0].work)?.title : undefined);
      const lineId = lineForPath(p);
      if (!lineId) continue;
      if (versions.size > 1 || !!updatedClaim || writes.length > 0) {
        byPath.set(p, {
          path: p,
          lineId,
          versionCount: versions.size,
          latestAt,
          stepId,
          stepTitle,
          noteUpdated: !!updatedClaim,
          serverClaim: srv,
          canCompare,
          claimCount: linkedClaims.length,
        });
      }
    }
    return [...byPath.values()].sort((a, b) =>
      Number(b.versionCount > 1) - Number(a.versionCount > 1)
      || Number(b.noteUpdated) - Number(a.noteUpdated)
      || b.versionCount - a.versionCount
      || b.latestAt - a.latestAt
      || a.path.localeCompare(b.path));
  }, [layers, lines, snapshot, serverProj.claimsById, shell?.compareStaleClaim]);
  const openTodos = useMemo(() => {
    const out: Array<{ lineId: string; lineTitle: string; text: string }> = [];
    for (const l of lines) {
      for (const s of l.section?.statements ?? []) {
        if (s.kind === 'todo' && !s.done) out.push({ lineId: l.id, lineTitle: lineName(l), text: s.text });
      }
    }
    return out;
  }, [lines]);
  return {
    shell, serverProj, omitted, read, sessions, notebook, turns, loading, nbLoading, marks, graphProblem,
    issues, effectiveNotes, process, meaning, layers, lines, mapNotes, smartFold, setSmartFold, updates,
    activeReview, historyFiles, openTodos,
  };
}

export type GraphData = ReturnType<typeof useGraphData>;

export function useGraphScene(snapshot: WorkspaceSnapshot, files: ProjectFiles, data: GraphData) {
  const { loading, nbLoading, layers, lines, mapNotes, smartFold } = data;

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
  }, [loading]);
  const wrapWidth = Math.max(760, Math.min(1260, Math.round(canvasWidth * 1.12)));
  const [cursor, setCursor] = useState<number | null>(null), [playing, setPlaying] = useState(false), [speed, setSpeed] = useState(1);
  // Choosing something shows what it stands on and what stands on it; everything else steps back.
  const [selected, setSelected] = useState<string | null>(null);
  const annotated = cursor === null ? mapNotes.marked : undefined;
  const activeSmartFold = smartFold && cursor === null;
  const canPreviewDisk = canCapture(snapshot);
  const diskPaths = useMemo(() => new Set(files.files.map(f => f.path)), [files.files]);
  const hasFigurePreview = useCallback(
    (path: string) => isPicture(path) && !!(newest(path)?.resource || (canPreviewDisk && diskPaths.has(path) && newest(path)?.exists !== false)),
    [newest, canPreviewDisk, diskPaths],
  );
  const scene = useMemo(
    () => layoutLayers(layers, open, {
      annotated,
      figure: hasFigurePreview,
      wrap: wrapWidth,
      quiet: showQuiet,
      smartFold: activeSmartFold,
      inquiry: mapNotes.inquiry,
      focusedId: selected,
    }),
    [layers, open, hasFigurePreview, wrapWidth, showQuiet, annotated, activeSmartFold, mapNotes.inquiry, selected],
  );
  const positions = useMemo(() => readingPositions(scene, canvasWidth), [scene, canvasWidth]);
  const items = useMemo(() => new Map(scene.items.map(i => [i.id, i])), [scene]);
  const flowPorts = useMemo(() => {
    const ins = new Set<string>(), outs = new Set<string>();
    for (const w of scene.wires) if (w.kind === 'flow') { outs.add(w.from); ins.add(w.to); }
    return { ins, outs };
  }, [scene]);
  const touched = useRef(false);
  const anchor = useRef<{ id: string; x: number; y: number; bring: boolean } | null>(null);
  return {
    stored, open, setOpen, quietLines, visibleLines, setShowQuiet, showQuiet, timelineOpen, toggleTimeline,
    followReplay, setFollowReplay, only, newest, canvas, canvasWidth, cursor, setPlaying, setCursor, playing,
    speed, setSpeed, selected, setSelected, activeSmartFold, hasFigurePreview, scene, positions, items,
    flowPorts, touched, anchor,
  };
}

export type GraphScene = ReturnType<typeof useGraphScene>;
