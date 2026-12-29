import { useGraphData, useGraphScene } from './use-graph-data.js';
import { useGraphReplay } from './use-graph-replay.js';
import { useGraphViewport } from './use-graph-viewport.js';
import { uiText } from './i18n/messages.js';
import { useGraphSearch } from './use-graph-search.js';
import './graph.css';
import { ConnectionsButton, FileMapHost } from './graph-connections.js';
import { MapNotes, MapNotesMenu, NoteLabels } from './graph-notes.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { type ProjectFiles, kindOf } from './sources.js';
import type { AgentNow } from './agent-now.js';
import { type ServerGraphOverviewSummary, readGraphOverviewServer } from './use-graph-projection.js';
import { useMemo, useState, useEffect, useRef, type CSSProperties } from 'react';
import { type GraphNode } from '../src/work-graph.js';
import { support, ancestors, flows, shownAs, talksOf, lineFiles } from '../src/work-layers.js';
import { lineName, targetOf, excerptAround, talkId, searchKindLabel, levelLabel } from './graph-text.js';
import { type Wire } from '../src/layers-layout.js';
import { type TimelineChosen, type TimelinePick, Timeline } from './timeline.js';
import { useImeGuard, isImeComposing } from './platform.js';
import { ObservationWarning, Inspector } from './graph-inspector.js';
import { GraphReanchorBanner, useCognitiveInspectorController } from './graph-inspector-trial.js';
import { GraphHead, Wires, Frame, FileCard, place, ClaimCard, LineCard, LINE_PALETTE, WorkRow, MiniMap, claimCheckStatus, claimCheckLabel } from './graph-canvas.js';
import { Icon } from './icons.js';
import { claimHistoryNote } from './graph-findings.js';
import { ReplayUpdateInspector } from './graph-updates.js';
import { AgentLensDrawer } from './agent-lens-drawer.js';
import { GraphSwimlane } from './graph-swimlane.js';
import { GraphHotspots } from './graph-hotspots.js';
import { GraphLensBar, useGraphLensState } from './graph-lens-bar.js';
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
    followReplay, setFollowReplay, only, newest, canvas, canvasWidth, cursor, setPlaying, setCursor, playing,
    speed, setSpeed, selected, setSelected, activeSmartFold, hasFigurePreview, scene, positions, items,
    flowPorts, touched,
  } = model;
  const agentOf = (conversationId: string) => process.turns.find(t => t.conversationId === conversationId)?.agent;
  const [hovered, setHovered] = useState<string | null>(null);
  const { activeLens, isAuto, swimlanePath, chooseLens, drillSwimlane } = useGraphLensState(
    snapshot.project.id,
    serverProj.sceneSignals,
    Boolean(initialResource || initialPath),
  );
  const revealInFlow = (id: string) => {
    chooseLens('lineage');
    setQuery('');
    reveal(id);
  };

  const target = useMemo(() => targetOf(layers, selected, mapNotes.inquiry), [layers, selected, mapNotes.inquiry]);
  const focus = useMemo(() => {
    if (!target || (target.kind === 'work' && target.node.level === 'workspace')) return null;
    const on = new Set<string>(), paths = new Set<string>(), work = new Set<string>();
    if (target.kind === 'open-inquiry') {
      const oqId = target.line + '|open|' + target.inquiry.id;
      on.add(oqId);
      for (const p of target.inquiry.files) paths.add(p);
      for (const s of target.inquiry.sources) if (layers.nodes.has(s)) work.add(s);
    } else if (target.kind === 'claim') {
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
    for (const item of scene.items) {
      if (item.kind === 'file' && paths.has(item.ref)) on.add(item.id);
      else if (item.kind === 'bundle' && item.column !== 'work' && item.paths!.some(p => paths.has(p))) on.add(item.id);
      else if (item.kind === 'bundle' && item.column === 'work' && item.paths!.some(actId => on.has(actId) || [...work].some(w => ancestors(layers, w).includes(actId)))) on.add(item.id);
    }
    // A closed line stands for the statements and files inside it.
    for (const c of layers.claims) if (on.has(c.id) && !open.has(c.line)) on.add(c.line);
    return on;
  }, [target, layers, scene, open]);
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
    stepReplay, later, live, liveItem, waiting, waitingWork,
  } = replay;
  const {
    view, setView, gliding, viewNow, glide, fit, toggle, reveal, openAll, keyOpen, setKeyOpen, agentLensOpen,
    setAgentLensOpen, moves, pan, zoomBy, keys,
  } = useGraphViewport(data, model, replay, {
    initialResource, initialPath, initialPathSeq, following, agentNow, onStopFollowing,
  });
  const cognitive = useCognitiveInspectorController({
    projectId: snapshot.project.id, grantKey, layers, notesText: effectiveNotes, target, selected, setSelected,
    setOpen, cursor, inspectorOpen, loading, hasInitialNav: Boolean(initialResource || initialPath),
    viewNow, setView, touched, drawerOpen: Boolean(drawer), searchFocused,
    onCloseInspector: () => { setSelected(null); if (cursor !== null) setReplayReaderHidden(true); },
  });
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
  const dim = (id: string) => id !== selected && !!((focus && !focus.has(id)) || (found && !found.shown.has(id)));
  const counts = { lines: showQuiet ? lines.length : visibleLines.length, talks: new Set(lines.flatMap(l => l.conversations?.filter(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:')) ?? [])).size, asks: [...layers.nodes.values()].filter(n => n.level === 'ask' && !n.terminal && !n.person).length, steps: layers.nodes.get(layers.root)!.steps, claims: layers.claims.length,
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
  if (!loading && !nbLoading && !scene.items.length && !marks.length && !hasCoordination) return <section className="graph-page"><GraphHead counts={null} />{coverage}<div className="studio-empty"><span className="empty-symbol"><Icon name="graph" size={26} stroke={1.5} /></span><h2>{graphProblem ? uiText("Rho couldn't load work history") : issues.length ? uiText("Some history is unreadable") : uiText("Nothing recorded yet")}</h2>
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
        {cursor === null && <GraphLensBar activeLens={activeLens} isAuto={isAuto} signals={serverProj.sceneSignals} onSelect={chooseLens} />}
        {cursor === null && activeLens === 'lineage' && <ConnectionsButton layers={layers} />}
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
    <div className={'graph-body' + (inspectorOpen && activeLens === 'lineage' ? ' inspecting' : '')}>
      {activeLens === 'swimlane' && cursor === null ? (
        <GraphSwimlane
          layers={layers}
          sceneSignals={serverProj.sceneSignals}
          initialPath={swimlanePath}
          onRevealNode={revealInFlow}
          onSwitchLens={chooseLens}
        />
      ) : activeLens === 'hotspot' && cursor === null ? (
        <GraphHotspots
          layers={layers}
          sceneSignals={serverProj.sceneSignals}
          onDrillSwimlane={drillSwimlane}
          onRevealNode={revealInFlow}
        />
      ) : <>
      <div ref={canvas} className={'graph-canvas' + (focus ? ' focusing' : '') + (cursor !== null ? ' replaying' : '')} tabIndex={-1} onPointerDown={pan}
        onKeyDown={e => { if (e.key === 'Escape' && !isImeComposing(e) && cognitive.handleEscape()) { e.preventDefault(); return; } keys(e); }}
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
            <Wires layer="flow" muted={hasOpenFrames && !focus && cursor === null} scene={scene} items={items} on={wireOn} flowing={wireFlowing} focusing={!!focus} labels={near} dim={dim} later={w => { const a = items.get(w.from), b = items.get(w.to); return !!a && !!b && (later(a) || later(b)); }} live={liveItem}
              onClickWire={w => {
                if (w.flowKind === 'conflict' || w.flowKind === 'takeover' || w.flowKind === 'cowrite') {
                  drillSwimlane(w.paths?.[0]);
                  return;
                }
                if (w.paths?.[0]) {
                  touched.current = true;
                  setSelected(w.from + '|' + w.paths[0]);
                }
              }} />
            {/* Layer 2: Open line frames with airy translucent zone surface */}
            {scene.items.filter(i => i.kind === 'frame').map(item => <Frame key={item.id} item={item} viewport={positions.size ? { x: -view.x / view.k, width: canvasWidth / view.k } : undefined} node={layers.nodes.get(item.ref)!} layers={layers} headline={lines.length === 1 ? mapNotes.inquiry.headline : mapNotes.inquiry.byLine.get(item.ref)?.lead?.title} hasIn={flowPorts.ins.has(item.id)} hasOut={flowPorts.outs.has(item.id)} replayActive={replayInfo?.lineId === item.id} replaySoft={replayDim(item.id)} selected={selected === item.id} dimmed={!!found && !found.shown.has(item.id) && ![...found.shown].some(id => items.get(id)?.line === item.id)} flag={null}
              onSelect={() => setSelected(selected === item.id ? null : item.id)} onToggle={() => toggle(item.id)} />)}
            {/* Layer 3: Intra-frame file/work/claim wires */}
            <Wires layer="inner" muted={false} scene={scene} items={items} on={wireOn} flowing={wireFlowing} focusing={!!focus} labels={near} dim={dim} later={w => { const a = items.get(w.from), b = items.get(w.to); return !!a && !!b && (later(a) || later(b)); }} live={liveItem} />
            {cursor === null && <NoteLabels items={items} dim={dim} select={reveal} />}
            {/* Layer 4: Interactive cards */}
            {scene.items.filter(i => i.kind !== 'frame').map(item => {
              const common = { item, selected: selected === item.id, dimmed: dim(item.id), later: later(item), onSelect: () => setSelected(selected === item.id ? null : item.id), onHover: (on: boolean) => setHovered(on ? item.id : prev => prev === item.id ? null : prev) };
              if (item.kind === 'label') {
                const labelText = item.ref === 'Used' || item.ref === 'Work' || item.ref === 'Made' || item.ref === 'Concluded'
                  || item.ref === 'Asked' || item.ref === 'Asked without changing a file' || item.ref === 'Asked or typed' || item.ref === 'Asked or typed without changing a file'
                  ? uiText(item.ref)
                  : item.ref;
                return <span key={item.id} className="lg-label" style={{ left: item.x, top: item.y, width: item.width }}>{labelText}</span>;
              }
              if (item.kind === 'file') {
                const replayHit = !!replayInfo?.touchedPath && replayInfo.lineId === item.line && replayInfo.touchedPath === item.ref;
                const fileArtifact = newest(item.ref) ?? (item.figure ? ({ id: 'f:' + item.ref, kind: 'file' as const, title: item.ref, at: 0, path: item.ref, events: [] } as GraphNode) : undefined);
                return <FileCard key={item.id} {...common} replayHit={replayHit} artifact={fileArtifact} category={layers.artifacts.get(item.ref)?.category ?? kindOf(item.ref)} holds={holds(item.ref)} from={item.from ? lineName(layers.nodes.get(item.from)!) : undefined} lineSteps={layers.nodes.get(item.line)?.steps} client={client} snapshot={snapshot} near={near} />;
              }
              if (item.kind === 'bundle' && item.column === 'work') {
                const actIds = item.paths!;
                const stepTotal = actIds.reduce((sum, id) => sum + (layers.nodes.get(id)?.steps ?? 0), 0);
                const summaryLabel = stepTotal > 0
                  ? uiText("{0} routine steps", stepTotal)
                  : uiText("{0} routine stages", actIds.length);
                return <button key={item.id} type="button" className="graph-node lg-work-stack" data-node={item.id} data-kind="bundle" style={place(item)}
                  aria-expanded={!!item.open} title={actIds.map(id => layers.nodes.get(id)?.title ?? id).join('\n')}
                  data-dimmed={dim(item.id) || undefined} data-later={later(item) || undefined} onClick={() => toggle(item.id)}>
                  <Icon name="more-horizontal" size={14} />
                  <span>{summaryLabel}</span>
                  <Icon name="chevron" size={12} />
                </button>;
              }
              if (item.kind === 'bundle' && (item.column === 'made' || item.id.includes('|smart|inputs'))) {
                const paths = item.paths!, first = paths[0]!, ext = first.slice(first.lastIndexOf('.') + 1).toUpperCase();
                const dir = first.slice(0, first.lastIndexOf('/') + 1) || uiText("Project root");
                const isTables = item.id.endsWith('|smart|tables');
                const isAux = item.id.endsWith('|smart|aux');
                const isInputs = item.id.endsWith('|smart|inputs');
                const label = isTables
                  ? uiText("{0} result tables", paths.length)
                  : isAux
                    ? uiText("{0} auxiliary outputs", paths.length)
                    : isInputs
                      ? uiText("+{0} input files", paths.length)
                      : paths.length + ' ' + ext + ' files';
                const iconName = isTables ? 'table' : isInputs ? 'folder' : 'layers';
                return <button key={item.id} className="graph-node lg-file lg-bundle output" data-node={item.id} data-kind="bundle" style={place(item)}
                  aria-label={(item.open ? (uiText("Collapse") + " ") : (uiText("Expand") + " ")) + label + (" " + uiText("in") + " ") + dir + (uiText(", including") + " ") + first.split('/').at(-1)} title={paths.join('\n')} aria-expanded={!!item.open}
                  data-dimmed={dim(item.id) || undefined} data-later={later(item) || undefined} onClick={() => toggle(item.id)}>
                  <span className="graph-node-icon lg-file-badge"><Icon name={iconName} size={13} /></span>
                  <span className="lg-text"><strong className="lg-title">{label}</strong><span className="lg-note">{first.split('/').at(-1)}{paths.length > 1 ? ` +${paths.length - 1}` : ''}</span></span>
                  <Icon name="chevron" size={13} />
                </button>;
              }
              if (item.kind === 'bundle') return <button key={item.id} className="graph-node lg-file lg-bundle" data-node={item.id} data-kind="bundle" style={place(item)} aria-label={uiText("{0} files from {1}: {2}. Go there", item.paths!.length, layers.nodes.get(item.ref)?.title, item.paths!.join(', '))} title={item.paths!.join('\n')}
                data-dimmed={dim(item.id) || undefined} data-later={later(item) || undefined} onClick={() => setSelected(item.ref)}>
                <span className="graph-node-icon"><Icon name="workflow" size={14} stroke={1.8} /></span><span className="lg-text"><strong className="lg-title">{item.paths!.length} {uiText("files")}</strong><span className="lg-note">{uiText("From")} {lineName(layers.nodes.get(item.ref)!)}</span></span></button>;
              if (item.kind === 'claim') {
                if (item.ref.startsWith('open:')) {
                  const inqId = item.ref.slice(5);
                  const openInq = mapNotes.inquiry.byLine.get(item.line)?.openQuestions.find(q => q.id === inqId);
                  return <ClaimCard key={item.id} {...common} openInquiry={openInq} />;
                }
                const claimObj = layers.claims.find(c => c.id === item.ref);
                return <ClaimCard key={item.id} {...common} claim={claimObj} claimInquiry={claimObj ? mapNotes.inquiry.byClaim.get(claimObj.id) : undefined} historyHint={claimObj ? claimHistoryNote(claimObj) : ''} />;
              }
              const node = layers.nodes.get(item.ref)!;
              if (item.kind === 'line') {
                const heroFigPath = item.figure ? lineFiles(layers, node.id).made.map(f => f.path).reverse().find(p => hasFigurePreview(p)) : undefined;
                const heroFigNode = heroFigPath ? (newest(heroFigPath) ?? ({ id: 'f:' + heroFigPath, kind: 'file' as const, title: heroFigPath, at: 0, path: heroFigPath, events: [] } as GraphNode)) : undefined;
                const lineIdx = Math.max(0, lines.findIndex(l => l.id === node.id));
                const lineHue = LINE_PALETTE[lineIdx % LINE_PALETTE.length];
                return <LineCard key={item.id} {...common} node={node} layers={layers} lineHue={lineHue} lineInquiry={activeSmartFold ? mapNotes.inquiry.byLine.get(node.id) : undefined} hasIn={flowPorts.ins.has(item.id)} hasOut={flowPorts.outs.has(item.id)} replay={replayInfo?.lineId === item.id ? replayInfo : null} replaySoft={replayDim(item.id)} figure={heroFigNode} client={client} snapshot={snapshot} near={near} flag={flag(item.id)} waiting={!!waitingWork && liveItem === item.id} onToggle={() => toggle(item.id)} onSelectFile={(lid, p) => { touched.current = true; setSelected(lid + '|' + p); }} onDrillSwimlane={drillSwimlane} />;
              }
              const parentNode = node.parent ? layers.nodes.get(node.parent) : undefined;
              const repeatOfParent = node.level === 'step' && node.action === 'say' && parentNode?.level === 'activity' && !!parentNode.said;
              return <WorkRow key={item.id} {...common} node={node} milestone={activeSmartFold && node.level === 'activity' ? mapNotes.inquiry.byActivity.get(node.id) : undefined} current={!!replayInfo?.activeItemId && replayInfo.activeItemId === item.id} flag={flag(item.id)} waiting={!!waitingWork && shownAs(layers, waitingWork, open) === item.id} repeatOfParent={repeatOfParent} parentTitle={parentNode?.title} onToggle={() => toggle(item.id)} />;
            })}
          </div>
          {focus && target && <div className="graph-overlay"><span>{target.kind === 'open-inquiry' ? uiText("Open question and the files or steps that raised it") : target.kind === 'claim' ? uiText("What this statement rests on, and the work that made it") : target.kind === 'talk' ? uiText("What this conversation used and made") : target.kind === 'file' ? <>{uiText("The work that touched")} <strong>{target.path.split('/').at(-1)}</strong> {uiText("and what is concluded from it")}</> : target.node.level === 'step' ? uiText("The files in this step") : target.node.terminal ? uiText("What these commands used and made") : (uiText("What this") + " ") + levelLabel[target.node.level].toLowerCase() + (" " + uiText("used and made"))}</span><button className="small-button" onClick={() => setSelected(null)}>{uiText("Show everything")}</button></div>}
          {!target && cognitive.reanchorNotice && <GraphReanchorBanner notice={cognitive.reanchorNotice} onBrowseLine={lid => { cognitive.setReanchorNotice(null); reveal(lid); }} onDismiss={() => cognitive.setReanchorNotice(null)} />}
          <div className="graph-nav">
            <MiniMap scene={scene} view={view} canvas={canvas} dim={dim} live={replayInfo?.activeItemId ?? liveItem} moves={moves} onMove={setView} />
            {keyOpen && <div className="graph-key-list" role="dialog" aria-label={uiText("Edge legend")}>
              <span><i className="line flow" />{uiText("Shared file across lines")}</span>
              <span><i className="line conflict" />{uiText("Conflict or co-write across lines")}</span>
              <span><i className="line takeover" />{uiText("Handoff takeover across lines")}</span>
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
          onStudio={onStudio} onAgent={onAgent} onSelect={reveal} onToggleLine={toggle} onOpenAll={openAll} onDrillSwimlane={drillSwimlane}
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
    {activeLens === 'lineage' && (process.events.length > 0 || marks.length > 0) && <Timeline graph={process} marks={marks}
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
