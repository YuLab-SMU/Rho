import { useGraphData, useGraphScene } from './use-graph-data.js';
import { useGraphReplay } from './use-graph-replay.js';
import { useGraphViewport } from './use-graph-viewport.js';
import { uiText } from './i18n/messages.js';
import { useGraphSearch } from './use-graph-search.js';
import './graph.css';
import { ConnectionsButton, FileMapHost } from './graph-connections.js';
import { MapNotes, MapNotesMenu } from './graph-notes.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { type ProjectFiles } from './sources.js';
import type { AgentNow } from './agent-now.js';
import { type ServerGraphOverviewSummary, readGraphOverviewServer } from './use-graph-projection.js';
import { useMemo, useState, useEffect, useRef } from 'react';
import { support, ancestors, talksOf, lineFiles } from '../src/work-layers.js';
import { lineName, targetOf, excerptAround, talkId, searchKindLabel } from './graph-text.js';
import { type TimelineChosen, type TimelinePick, Timeline } from './timeline.js';
import { useImeGuard, isImeComposing } from './platform.js';
import { ObservationWarning, Inspector } from './graph-inspector.js';
import { GraphReanchorBanner, useCognitiveInspectorController } from './graph-inspector-trial.js';
import { GraphHead, claimCheckStatus, claimCheckLabel } from './graph-canvas.js';
import { Icon } from './icons.js';
import { claimHistoryNote } from './graph-findings.js';
import { ReplayUpdateInspector } from './graph-updates.js';
import { AgentLensDrawer } from './agent-lens-drawer.js';
import { GraphSwimlane } from './graph-swimlane.js';
import { GraphNetworkCanvas } from './graph-network-canvas.js';
import { GraphTopologyBar, useGraphTopologyState } from './graph-lens-bar.js';
import { compileAtomicGraph } from '../src/graph/grammar.js';
import { clock } from './timeline-kinds.js';
export { WorkStrip } from './graph-filters.js';

export function WorkGraph({ initialResource, initialPath, initialPathSeq = 0, onReview, client, snapshot, files, agentNow, following, principalId, notesText = '', onFollow, onStopFollowing, onStudio, workspace, onAgent }: {
  initialResource?: {id:string;version:string}|null; initialPath?: string | null; initialPathSeq?: number; client: BrowserClient; snapshot: WorkspaceSnapshot; files: ProjectFiles; agentNow: AgentNow | null; following: boolean; principalId?: string;
  onReview?: (id: string) => void;
  // The project notes as they stand: what each line of work concludes.
  notesText?: string;
  onFollow: () => void; onStopFollowing: () => void; onStudio: (compositionId: string, viewId?: string) => void; workspace: () => string;
  onAbout: (pluginId: string) => void; onAgent: (conversationId?: string) => void;
}) {
  const data = useGraphData(client, snapshot, files, agentNow, notesText);
  const {
    shell, serverProj, omitted, read, sessions, notebook, turns, loading, nbLoading, marks, graphProblem,
    issues, effectiveNotes, process, meaning, layers, lines, mapNotes, smartFold, setSmartFold, updates,
    activeReview, historyFiles, openTodos, grantKey,
  } = data;
  const model = useGraphScene(snapshot, files, data);
  const {
    stored, open, setOpen, quietLines, visibleLines, setShowQuiet, showQuiet, timelineOpen, toggleTimeline,
    followReplay, setFollowReplay, only, newest, cursor, setPlaying, setCursor, playing,
    speed, setSpeed, selected, setSelected, hasFigurePreview, scene, touched,
  } = model;
  const agentOf = (conversationId: string) => process.turns.find(t => t.conversationId === conversationId)?.agent;
  const [hovered, setHovered] = useState<string | null>(null);
  const [expandedBundles, setExpandedBundles] = useState<Set<string>>(() => new Set());
  const toggleBundle = (bundleKey: string) => {
    setExpandedBundles(prev => {
      const next = new Set(prev);
      if (next.has(bundleKey)) next.delete(bundleKey);
      else next.add(bundleKey);
      return next;
    });
  };
  const focusedPath = useMemo(() => {
    if (!selected) return null;
    const cut = selected.indexOf('|');
    if (cut <= 0) return null;
    const tail = selected.slice(cut + 1);
    return tail.startsWith('open|') ? null : tail;
  }, [selected]);
  const atomicGraph = useMemo(
    () => compileAtomicGraph(layers, {
      sceneSignals: serverProj.sceneSignals,
      scriptAst: serverProj.supported ? serverProj.scriptAst : null,
      showQuiet,
      smartFold,
      expandedBundles,
      focusedPath,
      hasFigurePreview,
    }),
    [layers, serverProj.sceneSignals, serverProj.supported, serverProj.scriptAst, showQuiet, smartFold, expandedBundles, focusedPath, hasFigurePreview],
  );
  const {
    activeTopology, isAuto, focalId, arcsPath,
    chooseTopology, chooseLens, focusOrbit, exitOrbit, drillArcs,
  } = useGraphTopologyState(
    snapshot.project.id,
    atomicGraph.profile,
    Boolean(initialResource || initialPath),
  );
  const revealInFlow = (id: string) => {
    if (activeTopology === 'arcs') chooseTopology('catchment');
    setQuery('');
    reveal(id);
  };

  const target = useMemo(() => targetOf(layers, selected, mapNotes.inquiry), [layers, selected, mapNotes.inquiry]);
  // The same choice on the timeline: the messages it stands for, and when, for an activity or a step.
  const chosen = useMemo((): TimelineChosen | null => {
    if (!target) return null;
    const turns = new Set<string>(), add = (work: string) => { const ask = ancestors(layers, work).map(id => layers.nodes.get(id)!).find(n => n.level === 'ask'); if (ask?.turn) turns.add(ask.turn); };
    if (target.kind === 'open-inquiry') { for (const s of target.inquiry.sources) if (layers.nodes.has(s)) add(s); }
    else if (target.kind === 'talk') for (const ask of target.talk.asks) add(ask.id);
    else if (target.kind === 'file') { for (const t of layers.touches) if (t.path === target.path) add(t.work); }
    else if (target.kind === 'claim') { for (const w of support(layers, target.claim.paths).work) add(w); if (target.claim.written) add(target.claim.written); }
    else if (target.node.level === 'line') for (const t of talksOf(layers, target.node.id)) for (const a of t.asks) add(a.id);
    else if (target.node.level !== 'workspace') add(target.node.id);
    const node = target.kind === 'work' ? target.node : null;
    return { turns, span: node && (node.level === 'activity' || node.level === 'step') ? { start: node.start, end: node.end } : null };
  }, [target, layers]);
  const { query, setQuery, searchFocused, setSearchFocused, searchCursor, setSearchCursor, searchWrapRef, found } =
    useGraphSearch(client, snapshot.project.id, serverProj, layers, lines, scene, open);

  // Toolbar popovers: File history, Open to-dos, and symmetric Agent view (server topology).
  const searchIme = useImeGuard();
  const [drawer, setDrawer] = useState<'history' | 'todos' | 'findings' | 'agent' | 'notes' | null>(null);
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

  const replay = useGraphReplay(data, model, agentNow, target);
  const {
    setReplayReaderHidden, setLiveReaderHidden, setReplayChoice, setJumpId,
    setJumpMilestoneId, timelineMilestones, effectiveReplayMode, pivotReplayIdx, activePivotStop, updateIndex,
    update, stop, updateTimes, jumpTo, jumpToMilestone, replayInfo, nextAt, replayTarget, liveUpdate,
    showReplayUpdate, showReplayStep, showLiveUpdate, inspectorOpen, replayKindLabel, replayCounterLabel,
    stepReplay, waiting, waitingWork,
  } = replay;
  const {
    setView, viewNow, toggle, reveal, openAll, agentLensOpen, setAgentLensOpen,
  } = useGraphViewport(data, model, replay, {
    initialResource, initialPath, initialPathSeq, following, agentNow, onStopFollowing,
  });
  const cognitive = useCognitiveInspectorController({
    projectId: snapshot.project.id, grantKey, layers, notesText: effectiveNotes, target, selected, setSelected,
    setOpen, cursor, inspectorOpen, loading, hasInitialNav: Boolean(initialResource || initialPath),
    viewNow, setView, touched, drawerOpen: Boolean(drawer), searchFocused,
    onCloseInspector: () => { setSelected(null); if (cursor !== null) setReplayReaderHidden(true); },
  });
  const counts = { lines: showQuiet ? lines.length : visibleLines.length, talks: new Set(lines.flatMap(l => l.conversations?.filter(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:')) ?? [])).size, asks: [...layers.nodes.values()].filter(n => n.level === 'ask' && !n.terminal && !n.person).length, steps: layers.nodes.get(layers.root)!.steps, claims: layers.claims.length,
    typed: [...layers.nodes.values()].filter(n => n.level === 'step' && n.record?.terminal).length };
  const searchMatchedIds = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q && !found) return null;
    const matched = new Set<string>();
    for (const atom of atomicGraph.nodes) {
      const hitLegacy = Boolean(found && (
        found.shown.has(atom.id)
        || found.shown.has(atom.selectId)
        || (atom.path && [...found.shown].some(s => s.endsWith('|' + atom.path)))
      ));
      const hitAtom = Boolean(q && (
        atom.title.toLowerCase().includes(q)
        || atom.fullTitle.toLowerCase().includes(q)
        || (atom.path && atom.path.toLowerCase().includes(q))
      ));
      if (hitLegacy || hitAtom) matched.add(atom.id);
    }
    return matched;
  }, [found, query, atomicGraph]);
  const selectedAtomicId = useMemo(() => {
    if (!selected) return null;
    if (atomicGraph.nodeById.has(selected)) return selected;
    const match = atomicGraph.nodes.find(n => n.selectId === selected || (n.path && selected.endsWith('|' + n.path)));
    return match?.id ?? null;
  }, [selected, atomicGraph]);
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

  const hasFoldableItems = useMemo(
    () => lines.some(l => lineFiles(layers, l.id).made.length > 3 || lineFiles(layers, l.id).used.length > 3)
      || [...layers.nodes.values()].some(n => n.level === 'ask' && n.children.length >= 3),
    [lines, layers],
  );
  const partialFolders = serverProj.supported && serverProj.partialFolders;
  function folderCoverage(dir: string) {
    const folder = dir === '.' ? uiText("Project folder") : dir;
    const detail = serverProj.truncationDetails?.find(d => d.path === dir);
    if (detail?.reason === 'directory') return uiText("{0} exceeds the graph limit of {1} files per folder.", folder, detail.limit);
    if (detail?.reason === 'project') return uiText("The graph reached its project limit of {0} files before finishing {1}.", detail.limit, folder);
    if (detail?.reason === 'depth') return uiText("{0} is beyond the graph depth limit of {1} folders.", folder, detail.limit);
    if (detail?.reason === 'unreadable') return uiText("The graph could not read all entries in {0}.", folder);
    return uiText("The graph may omit files in {0}.", folder);
  }
  const coverage = <><ObservationWarning issues={issues} />{partialFolders && <div className="graph-coverage">
    {partialFolders.length > 1 ? <details>
      <summary>{uiText("Graph may omit files. See folders to check.")}</summary>
      {partialFolders.map(dir => <div key={dir}>{folderCoverage(dir)}</div>)}
      {uiText("Check the folders in Files.")}
    </details> : <>{folderCoverage(partialFolders[0] ?? '.')} {uiText("Check the folders in Files.")}</>}
  </div>}</>;
  const hasCoordination = (serverProj.coordinationEvents?.length ?? 0) > 0;
  if (!loading && !nbLoading && !atomicGraph.nodes.length && !scene.items.length && !marks.length && !hasCoordination) return <section className="graph-page"><GraphHead counts={null} />{coverage}<div className="studio-empty"><span className="empty-symbol"><Icon name="graph" size={26} stroke={1.5} /></span><h2>{graphProblem ? uiText("Rho couldn't load work history") : issues.length ? uiText("Some history is unreadable") : uiText("Nothing recorded yet")}</h2>
    <p>{graphProblem ? uiText("Earlier records stay on disk; Rho will retry.") : issues.length ? uiText("Check the original records before repeating any work.") : uiText("Recorded sessions and file changes appear here once work starts.")}</p>
    {graphProblem && <p className="inline-error" role="alert">{graphProblem}</p>}
    <div className="empty-actions"><button className="primary" onClick={() => onAgent()}><Icon name="prompt" size={17} stroke={1.6} /><span>{uiText("Ask Agent")}</span></button></div></div></section>;
  const pivots = mapNotes.inquiry.pivots;
  const activePivotIdx = selected ? pivots.findIndex(p => p.targetId === selected || p.lineId === selected) : -1;
  const stepPivot = (dir: 1 | -1) => {
    if (!pivots.length) return;
    const nextIdx = activePivotIdx < 0
      ? (dir === 1 ? 0 : pivots.length - 1)
      : (activePivotIdx + dir + pivots.length) % pivots.length;
    reveal(pivots[nextIdx]!.targetId);
  };

  return <MapNotes.Provider value={mapNotes}><section className="graph-page" aria-labelledby="graph-title">
    <FileMapHost key={grantKey} layers={layers} onReveal={id => { setQuery(''); reveal(id); }}>
    <GraphHead counts={counts} omitted={serverProj.supported ? 0 : omitted + notebook.omitted} reading={!serverProj.supported && read < sessions.length ? { read, of: sessions.length } : null}>
      <div ref={toolsPopoverRef} className="graph-tool-pills">
        {cursor === null && <GraphTopologyBar activeTopology={activeTopology} isAuto={isAuto} profile={atomicGraph.profile} onSelect={chooseTopology} />}
        {cursor === null && activeTopology !== 'arcs' && <ConnectionsButton layers={layers} />}
        {cursor === null && pivots.length > 0 && <div className="graph-pivot-stepper" role="group" aria-label={uiText("Step through turning points")}>
          <button type="button" aria-label={uiText("Previous turning point")} onClick={() => stepPivot(-1)}><Icon name="back" size={12} /></button>
          <button type="button" className="graph-pivot-label" onClick={() => stepPivot(1)}>
            <Icon name="spark" size={12} />
            <span>{activePivotIdx >= 0 ? uiText("Pivot {0}/{1}", activePivotIdx + 1, pivots.length) : uiText("{0} pivots", pivots.length)}</span>
          </button>
          <button type="button" aria-label={uiText("Next turning point")} onClick={() => stepPivot(1)}><Icon name="chevron" size={12} /></button>
        </div>}
        {cursor === null && hasFoldableItems && <button
          type="button"
          className={'small-button graph-fold-btn' + (smartFold ? ' on' : '')}
          aria-pressed={smartFold}
          title={smartFold ? uiText("Secondary files and routine steps are stacked — click to expand every raw item") : uiText("Showing every raw file and step — click to smart-stack")}
          onClick={() => { touched.current = false; setSmartFold(f => !f); }}
        >
          <Icon name="layers" size={13} />
          <span>{smartFold ? uiText("Smart fold") : uiText("Unfolded")}</span>
        </button>}
        {!cognitive.writeGate.disableWrites && <MapNotesMenu open={drawer === 'notes'} toggle={() => setDrawer(drawer === 'notes' ? null : 'notes')} select={reveal} />}
        {cursor === null && layers.claims.length > 0 && (() => {
          const conflictCount = layers.claims.filter(c => c.consistency?.status === 'conflict').length;
          const unknownCount = layers.claims.filter(c => c.consistency?.status === 'unknown').length;
          const matchCount = layers.claims.filter(c => c.consistency?.status === 'match').length;
          const summaryBits = [
            conflictCount > 0 ? uiText("{0} conflicts", conflictCount) : '',
            unknownCount > 0 ? uiText("{0} incomplete", unknownCount) : '',
            matchCount > 0 ? uiText("{0} aligned", matchCount) : '',
          ].filter(Boolean);
          return <div className="graph-pop-wrap">
          <button type="button" className={'graph-alert-pill findings' + (conflictCount > 0 ? ' has-conflict' : unknownCount > 0 ? ' has-unknown' : '') + (drawer === 'findings' ? ' open' : '')} aria-expanded={drawer === 'findings'} onClick={() => setDrawer(drawer === 'findings' ? null : 'findings')}>
            <Icon name={conflictCount > 0 || unknownCount > 0 ? 'info' : 'check'} size={13} />
            <span>{uiText("Findings · {0}", layers.claims.length)}</span>
            {conflictCount > 0 && <b className="findings-pill-badge conflict">{uiText("{0} conflicts", conflictCount)}</b>}
          </button>
          {drawer === 'findings' && <div className="graph-popover findings-popover" role="dialog" aria-label={uiText("Findings & choices")}>
            <div className="graph-popover-head">
              <strong>{uiText("Findings & choices")}</strong>
              <span>{summaryBits.length ? summaryBits.join(' · ') : layers.claims.length}</span>
              {activeReview && onReview && <button type="button" className="text-button" onClick={() => { setDrawer(null); onReview(activeReview.annotationId); }}>{uiText("Project review")}</button>}
            </div>
            <ul className="graph-popover-list">{layers.claims.map(c => {
              const ownerLine = layers.nodes.get(c.line);
              const hint = claimHistoryNote(c);
              const status = c.kind === 'finding' ? claimCheckStatus(c) : null;
              const statusText = status ? claimCheckLabel(status) : '';
              return <li key={c.id}>
                <button type="button" className={'graph-pop-row' + (selected === c.id ? ' active' : '')} data-check={status ?? undefined} onClick={() => { setDrawer(null); reveal(c.id); }}>
                  <span className="findings-pop-row-head">
                    <i className={'tl-chapter-dot ' + (status ? 'check-' + status : 'kind-decision')} aria-hidden="true" />
                    <span>{c.text}</span>
                  </span>
                  <small className="findings-pop-row-meta">
                    {statusText && <span className={'findings-pop-status check-' + status}>{statusText}</span>}
                    {[ownerLine ? lineName(ownerLine) : '', hint].filter(Boolean).join(' · ')}
                  </small>
                </button>
              </li>;
            })}</ul>
          </div>}
        </div>;
        })()}
        {historyFiles.length > 0 && <div className="graph-pop-wrap">
          <button type="button" className={'graph-alert-pill history' + (drawer === 'history' ? ' open' : '')} aria-expanded={drawer === 'history'} onClick={() => setDrawer(drawer === 'history' ? null : 'history')}>
            <Icon name="restore" size={13} /><span>{uiText("File history")} · {historyFiles.length}</span>
          </button>
          {drawer === 'history' && <div className="graph-popover history-popover" role="dialog" aria-label={uiText("File history")}>
            <div className="graph-popover-head"><strong>{uiText("File history")}</strong><span>{historyFiles.length} {historyFiles.length === 1 ? uiText("file") : uiText("files")}</span></div>
            <ul className="graph-popover-list">{historyFiles.map(item => {
              const name = item.path.split('/').at(-1) || item.path;
              const ownerLine = layers.nodes.get(item.lineId);
              return <li key={item.path} className="history-row">
                <button type="button" className="history-file-btn" onClick={() => { setDrawer(null); reveal(item.lineId + '|' + item.path); }}>
                  <span className="history-file-head">
                    <code title={item.path}>{name}</code>
                    {item.versionCount > 1 && <span className="history-ver-pill">v{item.versionCount}</span>}
                  </span>
                  <small>{[ownerLine ? lineName(ownerLine) : '', item.latestAt ? clock(item.latestAt) : ''].filter(Boolean).join(' · ')}</small>
                </button>
                <div className="history-row-actions">
                  <button type="button" className="history-action-btn" onClick={() => { setDrawer(null); reveal(item.lineId + '|' + item.path); }}>
                    <Icon name="restore" size={12} /><span>{uiText("View history")}</span>
                  </button>
                  {item.canCompare && item.serverClaim && shell?.compareStaleClaim && <button type="button" className="history-action-btn" onClick={() => { setDrawer(null); shell.compareStaleClaim!(item.serverClaim!); }}>
                    <Icon name="table" size={12} /><span>{uiText("Compare")}</span>
                  </button>}
                  {item.stepId && item.stepTitle && <button type="button" className="history-action-btn" title={item.stepTitle} onClick={() => { setDrawer(null); reveal(item.stepId!); }}>
                    <Icon name="run" size={12} /><span>{item.stepTitle}</span>
                  </button>}
                </div>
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
      </div>
      <div className="graph-tool-right">
        {open.size > (only ? 2 : 0) && <button className="small-button" onClick={() => { stored.current = true; touched.current = false; setSelected(null); setOpen(new Set()); }}>{uiText("Collapse all")}</button>}
        <div ref={searchWrapRef} className="graph-search-wrap">
          <label className="graph-search"><Icon name="search" size={14} /><input type="search" placeholder={uiText("Search graph…")} aria-label={uiText("Find in all the work")} value={query}
            onFocus={() => setSearchFocused(true)} onClick={() => setSearchFocused(true)}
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
                pickSearchMatch(idx, true);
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
      </div>
    </GraphHead>
    {coverage}
    {graphProblem && <p className="inline-error graph-problem" role="alert">{graphProblem}</p>}
    <div className={'graph-body' + (inspectorOpen && activeTopology !== 'arcs' ? ' inspecting' : '')}>
      {activeTopology === 'arcs' && cursor === null ? (
        <GraphSwimlane
          layers={layers}
          sceneSignals={serverProj.sceneSignals}
          initialPath={arcsPath}
          onRevealNode={revealInFlow}
          onSwitchLens={chooseLens}
        />
      ) : <>
      <GraphNetworkCanvas
        graph={atomicGraph}
        topology={activeTopology === 'arcs' ? 'catchment' : activeTopology}
        focalId={focalId}
        selected={selected}
        hovered={hovered}
        searchMatchedIds={searchMatchedIds}
        inspectorOpen={inspectorOpen}
        liveLineId={replayInfo?.lineId ?? null}
        liveFilePath={replayInfo?.touchedPath ?? null}
        client={client}
        snapshot={snapshot}
        newestFileNode={newest}
        onSelect={id => { touched.current = true; setSelected(id); }}
        onHover={setHovered}
        onToggleBundle={toggleBundle}
        onFocusOrbit={focusOrbit}
        onExitOrbit={exitOrbit}
        onDrillArcs={drillArcs}
        topOverlay={<>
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
          {loading && <div className="loading-state" role="status"><span className="loading-dot" /><span>{uiText("Reading what was done…")}</span></div>}
          {!target && cognitive.reanchorNotice && <GraphReanchorBanner notice={cognitive.reanchorNotice} onBrowseLine={lid => { cognitive.setReanchorNotice(null); reveal(lid); }} onDismiss={() => cognitive.setReanchorNotice(null)} />}
        </>}
      />
      {target ? (
        <Inspector key={selected} target={target} layers={layers} open={open} process={process} turns={turns} notesText={effectiveNotes} holds={holds} newest={newest} waiting={waiting && waitingWork === selected ? waiting.waiting! : undefined} serverClaim={target.kind === 'claim' ? serverProj.claimsById.get(target.claim.id) : undefined} client={client} snapshot={snapshot} principalId={principalId} workspace={workspace}
          cursor={cursor} agentOf={agentOf} cognitive={cognitive}
          replayBanner={cursor !== null ? {
            label: uiText("Replay"),
            time: clock(cursor, true),
            counter: replayCounterLabel.replace(/\s+/g, ''),
            failed: !!replayInfo?.isFailed,
            isLiveReplay: false,
            onBack: () => { setSelected(null); setReplayReaderHidden(false); },
          } : null}
          onStudio={onStudio} onAgent={onAgent} onSelect={reveal} onToggleLine={toggle} onOpenAll={openAll} onDrillSwimlane={drillArcs}
          onFocusOrbit={selectedAtomicId ? () => focusOrbit(selectedAtomicId) : undefined}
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
      </>}
    </div>
    {activeTopology !== 'arcs' && (process.events.length > 0 || marks.length > 0) && <Timeline graph={process} marks={marks}
      milestones={timelineMilestones}
      selectedMilestoneId={selected}
      onSelectMilestone={m => { setCursor(null); reveal(m.targetId); }}
      headline={mapNotes.inquiry.headline}
      cursor={cursor} playing={playing} running={!!agentNow?.running} speed={speed} onSpeed={setSpeed}
      collapsed={!timelineOpen} onToggleCollapsed={toggleTimeline}
      followSteps={followReplay} onToggleFollowSteps={() => setFollowReplay(f => !f)}
      onStep={stepReplay} currentCaption={replayInfo?.caption} currentKind={replayKindLabel} currentFailed={!!replayInfo?.isFailed}
      replayMode={(timelineMilestones.length > 0 || updates.length > 0) ? {
        mode: effectiveReplayMode,
        onMode: m => { setPlaying(false); setReplayChoice(m); },
        hasPivots: timelineMilestones.length > 0,
        hasUpdates: updates.length > 0,
        pivotIndex: Math.max(0, pivotReplayIdx),
        pivotCount: timelineMilestones.length,
        onPivotStop: !!activePivotStop,
        onJumpPivot: i => jumpToMilestone(timelineMilestones[i] ?? null),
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
      chosen={chosen} onPick={pick} onCursor={at => { setPlaying(false); setSelected(null); setJumpId(null); setJumpMilestoneId(null); setCursor(at); if (at === null) { touched.current = false; } else { touched.current = true; } }} onPlay={() => { if (playing) setPlaying(false); else { setSelected(null); setReplayReaderHidden(false); touched.current = true; if (cursor !== null && nextAt === undefined) setCursor(null); setPlaying(true); } }} />}
    </FileMapHost>
  </section></MapNotes.Provider>;
}
