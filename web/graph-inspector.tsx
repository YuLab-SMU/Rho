import { adjacentToolCalls } from '../src/graph/file-sessions.js';
import { ConnectionsButton } from './graph-connections.js';
import { getLanguage } from './i18n/index.js';
import { uiLocale, uiText } from './i18n/messages.js';
import { type Target, stepName, fileIcon, lineName, levelLabel, fileLabel, workIcon, askEnd, took, plural, stepIcon, talkId, dayOf, daysOf, outcomes, atEnd, touchLabel, fileAction } from './graph-text.js';
import { type WorkLayers, ancestors, isNotes, type WorkNode, type Touch, lineFiles, lineCoordination, lineExploration, flows, talksOf, type Talk, type Claim, support } from '../src/work-layers.js';
import type { WorkGraph as Graph, GraphTurn, GraphNode } from '../src/work-graph.js';
import type { Holds } from '../src/file-describer.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { useCallback, useContext, useEffect, useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode, useMemo } from 'react';
import { ShellContext } from './shell-services.js';
import { MapNotes, NotePanel } from './graph-notes.js';
import { ClaimEvidence } from './graph-findings.js';
import { claimCheckStatus, claimCheckLabel } from './graph-canvas.js';
import { openInWorkspace } from './canvas.js';
import { kindOf, tablePath } from './sources.js';
import { type IconName, Icon } from './icons.js';
import { Choice } from './graph-filters.js';
import { AgentMarkdown } from './markdown.js';
import { clock } from './timeline-kinds.js';
import { durationText } from '../src/conversation-presentation.js';
import { TerminalOutput } from '@rho-workspace/plugin-console/ui';
import { Snapshot } from './snapshot.js';
import { VersionDiff } from './version-diff.js';
import { resolveQuoteLine } from '../src/graph/hash.js';
import { size } from './project.js';
import { observations, observed, type Entry } from '../src/recorded-files.js';
import { comparisonSource, requestTableCompare, staleTable } from './table-compare-link.js';
import type { ServerClaimSummary } from './use-graph-projection.js';
import {
  ClaimCognitiveInspector,
  buildColumnTrialGroup,
  evaluateColumnTrial,
  resolveClaimCognitiveVerdict,
  resolveInspectorWriteGate,
  type CognitiveInspectorBridge,
} from './graph-inspector-trial.js';

const inspectorWidthKey = 'rho.graph.inspectorWidth.v1';
const clampInspectorWidth = (w: number) => Math.max(360, Math.min(820, Math.round(w)));

export function useInspectorLayout() {
  const [minimized, setMinimized] = useState(false);
  const [wide, setWide] = useState(false);
  const [customWidth, setCustomWidth] = useState<number | null>(() => {
    try {
      const raw = Number(localStorage.getItem(inspectorWidthKey));
      return Number.isFinite(raw) && raw >= 360 ? clampInspectorWidth(raw) : null;
    } catch { return null; }
  });
  const [resizing, setResizing] = useState(false);

  const onResizeStart = useCallback((event: ReactPointerEvent<HTMLDivElement>) => {
    const aside = event.currentTarget.closest('.graph-inspector') as HTMLElement | null;
    if (!aside) return;
    event.preventDefault();
    const startX = event.clientX;
    const startWidth = aside.getBoundingClientRect().width;
    setWide(false);
    setResizing(true);
    let latest = startWidth;
    const move = (e: PointerEvent) => {
      latest = clampInspectorWidth(startWidth + (startX - e.clientX));
      setCustomWidth(latest);
    };
    const up = () => {
      setResizing(false);
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
      window.removeEventListener('pointercancel', up);
      try { localStorage.setItem(inspectorWidthKey, String(latest)); } catch { /* ignore */ }
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', up);
  }, []);

  const resetWidth = useCallback(() => {
    setWide(false);
    setCustomWidth(null);
    try { localStorage.removeItem(inspectorWidthKey); } catch { /* ignore */ }
  }, []);

  const toggleWide = useCallback(() => {
    setMinimized(false);
    setWide(w => !w);
  }, []);

  const toggleMinimized = useCallback(() => {
    setMinimized(m => {
      if (!m) setWide(false);
      return !m;
    });
  }, []);

  const style = !minimized && !wide && customWidth ? ({ '--gi-width': `${customWidth}px` } as React.CSSProperties) : undefined;
  return { minimized, wide, resizing, style, onResizeStart, resetWidth, toggleWide, toggleMinimized };
}

export interface InspectorReplayBanner {
  label: string;
  time: string;
  counter: string;
  failed?: boolean;
  isLiveReplay?: boolean;
  onBack?: () => void;
}

// The person's own place to read what is chosen: a level of the work with what it holds, a step's
// record as it was kept, a file with its kept version, or a statement with what it rests on.
export function Inspector({ target, layers, open, process, turns, notesText, holds, newest, waiting, serverClaim, client, snapshot, principalId, workspace, cursor, agentOf, replayBanner, cognitive, onStudio, onAgent, onSelect, onToggleLine, onOpenAll, onDrillSwimlane, onFocusOrbit, onClose }: {
  target: Target; layers: WorkLayers; open: ReadonlySet<string>; process: Graph; turns: GraphTurn[]; notesText: string; holds: (path: string) => Holds | undefined; newest: (path: string) => GraphNode | undefined; waiting?: NonNullable<GraphNode['waiting']>; serverClaim?: ServerClaimSummary;
  client: BrowserClient; snapshot: WorkspaceSnapshot; principalId?: string; workspace: () => string; cursor: number | null; agentOf: (conversationId: string) => string | undefined; replayBanner?: InspectorReplayBanner | null; cognitive?: CognitiveInspectorBridge;
  onStudio: (compositionId: string, viewId?: string) => void; onAgent: (conversationId?: string) => void; onSelect: (id: string) => void; onToggleLine: (id: string, wanted?: boolean) => void; onOpenAll: (id: string) => void; onDrillSwimlane?: (path?: string) => void; onFocusOrbit?: () => void; onClose: () => void;
}) {
  const shell = useContext(ShellContext);
  const mapNotes = useContext(MapNotes);
  const [placing, setPlacing] = useState(false), [problem, setProblem] = useState('');
  const { minimized, wide, resizing, style, onResizeStart, resetWidth, toggleWide, toggleMinimized } = useInspectorLayout();
  const localBodyRef = useRef<HTMLDivElement | null>(null);
  const bodyRef = cognitive?.inspectorBodyRef ?? localBodyRef;
  const writeGate = cognitive?.writeGate ?? resolveInspectorWriteGate({ trialActive: false, replayActive: cursor !== null });
  useLayoutEffect(() => {
    const top = cognitive?.restoredScrollTop ?? 0;
    if (!minimized && top > 0 && bodyRef.current) bodyRef.current.scrollTop = top;
  }, [minimized, cognitive?.restoredScrollTop, bodyRef]);
  void principalId;
  async function openFile(path: string) {
    cognitive?.persistReturnState();
    setPlacing(true); setProblem('');
    try { const placed = await openInWorkspace(client, snapshot, workspace(), path); if (placed) onStudio(placed.compositionId, placed.viewId); else setProblem(uiText("Rho has no viewer for this kind of file yet.")); }
    catch (error) { setProblem(error instanceof Error ? error.message : uiText("Rho couldn't open this file in Studio — check Files or try again.")); }
    finally { setPlacing(false); }
  }
  const node = target.kind === 'work' ? target.node : null, claim = target.kind === 'claim' ? target.claim : null, talk = target.kind === 'talk' ? target.talk : null, openInq = target.kind === 'open-inquiry' ? target.inquiry : null;
  const noteId = node?.id ?? talk?.nodeId;
  const artifact = target.kind === 'file' ? layers.artifacts.get(target.path) : undefined;
  const category = target.kind === 'file' ? artifact?.category ?? kindOf(target.path) : null;
  const lineId = target.kind === 'file' ? target.line : target.kind === 'open-inquiry' ? target.line : claim ? claim.line : talk ? talk.line : node ? ancestors(layers, node.id).find(id => layers.nodes.get(id)!.level === 'line') : undefined;
  const line = lineId ? layers.nodes.get(lineId) : undefined;
  const work = (id: string) => layers.nodes.get(id);
  const link = (id: string, icon: IconName, text: string, note?: string) => <li key={id}><button className="graph-link" onClick={() => onSelect(id)}><Icon name={icon} size={14} /><span>{text}</span></button>{note && <small>{note}</small>}</li>;
  const fileLink = (path: string, note?: string) => link((lineId ?? '') + '|' + path, fileIcon(layers.artifacts.get(path)?.category ?? kindOf(path)), path, note);
  // Where a node sits: deduplicate identical parent titles so talk + ask with the same prompt appear once.
  const rawAbove = node ? ancestors(layers, node.id).slice(1).filter(id => id !== layers.root).reverse() : talk && line && (line.conversations?.length ?? 0) > 1 ? [line.id] : [];
  const seenAboveTitles = new Set<string>();
  const above = rawAbove.filter(id => {
    const label = lineName(work(id)!).trim();
    if (!label || seenAboveTitles.has(label)) return false;
    seenAboveTitles.add(label);
    return true;
  });

  const directMilestone = node?.level === 'activity' ? mapNotes?.inquiry.byActivity.get(node.id) : undefined;
  const claimInquiry = claim ? mapNotes?.inquiry.byClaim.get(claim.id) : undefined;

  const title = directMilestone
    ? directMilestone.title
    : openInq
      ? openInq.title
      : node
        ? (node.level === 'step' && node.run && !node.run.tool ? uiText("Ran a command") : node.level === 'ask' ? (node.terminal ? node.title : uiText("You asked")) : node.level === 'step' ? stepName(node) : lineName(node))
        : talk ? talk.title : claim ? (line ? lineName(line) : uiText("In the notes")) : target.kind === 'file' ? target.path.split('/').at(-1)! : '';
  const kind = directMilestone
    ? (directMilestone.kind === 'decision' ? uiText("Decision") : uiText("Discovery"))
    : openInq ? uiText("Open inquiry") : node ? (node.terminal ? (node.level === 'ask' ? uiText("Terminal") : uiText("Line of work · in a terminal")) : node.level === 'line' && node.quiet ? uiText("Conversation") : levelLabel[node.level]) : talk ? (talk.terminal ? uiText("Terminal") : uiText("Conversation")) : claim ? (claim.kind === 'finding' ? uiText("Finding") : uiText("Choice")) + (" " + uiText("· in the notes")) : fileLabel(category);
  const claimVerdict = claim ? resolveClaimCognitiveVerdict(claim, layers.claims, serverClaim) : null;
  const claimStatus = claim?.kind === 'finding' ? claimCheckStatus(claim) : null;
  const icon = openInq ? 'spark' : node ? workIcon(node) : talk ? (talk.terminal ? 'monitor' : 'chat') : claim ? (claim.kind === 'finding' ? (claimVerdict?.verdict === 'conflict' || claimVerdict?.verdict === 'affected' || claimVerdict?.verdict === 'incomplete' ? 'info' : claimStatus === 'match' ? 'check' : 'document') : 'updown') : fileIcon(category);
  const headIconTone = target.kind === 'file'
    ? (category ?? 'other')
    : node?.level === 'ask'
      ? 'question'
      : claimVerdict?.verdict === 'conflict'
        ? 'bad'
        : claimVerdict?.verdict === 'affected' || claimVerdict?.verdict === 'incomplete'
          ? 'warn'
          : claimVerdict?.verdict === 'checked-scoped'
            ? 'good'
            : 'run';

  return <aside
    className={'graph-inspector' + (minimized ? ' minimized' : '') + (wide ? ' wide' : '') + (resizing ? ' resizing' : '') + (replayBanner?.isLiveReplay ? ' replay-reader' : '')}
    style={style}
    aria-label={kind + ' ' + title}
  >
    {!minimized && !wide && (
      <div
        className="gi-resize-handle"
        role="separator"
        aria-orientation="vertical"
        aria-label={uiText("Resize details panel")}
        title={uiText("Drag to resize (double-click to reset)")}
        onPointerDown={onResizeStart}
        onDoubleClick={resetWidth}
      />
    )}
    {replayBanner && <div className={'gr-replay-strip' + (replayBanner.failed ? ' bad' : '')}>
      <span className="gr-replay-badge"><span>{replayBanner.label}</span></span>
      <time>{replayBanner.time}</time>
      <span className="gr-replay-count">{replayBanner.counter}</span>
      {replayBanner.onBack && <button type="button" className="gr-replay-back" onClick={replayBanner.onBack}>{uiText("Back to replay")}</button>}
    </div>}
    {cognitive?.trialActive && <div className="gr-replay-strip gi-trial-strip" role="status" data-trial-banner="active">
      <span className="gr-replay-badge"><span>{uiText("Read-only trial")}</span></span>
      <span>{uiText("Write actions disabled")}</span>
      <button type="button" className="gr-replay-back" onClick={() => cognitive.toggleTrial(false)}>{uiText("Exit trial (Esc)")}</button>
    </div>}
    <header className="graph-inspector-head">
      {directMilestone
        ? <span className={'gi-head-dot kind-' + directMilestone.kind} aria-hidden="true"><i /></span>
        : <span className={'graph-node-icon tone-' + headIconTone}><Icon name={icon} size={16} stroke={1.8} /></span>}
      <div>
        <small>{kind}{directMilestone && mapNotes?.web ? ` · ${mapNotes.web.agent}` : ''}</small>
        <h2 title={title}>{title}</h2>
        {target.kind === 'file' && <p>{target.path}</p>}
      </div>
      <div className="gi-head-actions">
        {!minimized && onFocusOrbit && (
          <button type="button" className="icon-button" aria-label={uiText("Impact orbit")} title={uiText("Open Impact Orbit for this node")} onClick={onFocusOrbit}>
            <Icon name="spark" size={14} />
          </button>
        )}
        {!minimized && (
          <button type="button" className="icon-button" aria-pressed={wide} aria-label={wide ? uiText("Normal width") : uiText("Wide view")} title={wide ? uiText("Normal width") : uiText("Wide view")} onClick={toggleWide}>
            <Icon name={wide ? 'collapse' : 'expand'} size={14} />
          </button>
        )}
        <button type="button" className="icon-button" aria-label={minimized ? uiText("Expand") : uiText("Collapse")} title={minimized ? uiText("Expand") : uiText("Collapse")} onClick={toggleMinimized}>
          <Icon name={minimized ? 'expand' : 'minus'} size={14} />
        </button>
        <button type="button" className="icon-button" aria-label={uiText("Close")} onClick={onClose}><Icon name="close" size={16} /></button>
      </div>
    </header>
    {!minimized && <div ref={bodyRef} className="graph-inspector-body">
      {above.length > 0 && <nav className="lg-above" aria-label={uiText("Where this is")}>{above.map(id => <button key={id} className="graph-link" onClick={() => onSelect(id)}><span>{lineName(work(id)!)}</span></button>)}</nav>}
      {!writeGate.disableWrites && noteId && node?.level !== 'line' && <NotePanel id={noteId} hideDirectMilestone={Boolean(directMilestone)} onAgent={onAgent} select={onSelect} />}
      {!writeGate.disableWrites && waiting && <Choice key={waiting.permission} waiting={waiting} client={client} projectId={snapshot.project.id} />}
      {talk && <TalkSaid talk={talk} layers={layers} onAgent={onAgent} link={link} fileLink={fileLink} />}
      {node?.level === 'line' && <LineSaid node={node} layers={layers} isOpen={open.has(node.id)} onToggle={() => onToggleLine(node.id)} onSelect={onSelect} onOpenAll={onOpenAll} onAgent={onAgent} onDrillSwimlane={onDrillSwimlane} link={link} notePanel={!writeGate.disableWrites && noteId ? <NotePanel id={noteId} hideDirectMilestone={Boolean(directMilestone)} onAgent={onAgent} select={onSelect} /> : null} />}
      {node?.level === 'ask' && <section className="graph-said"><p className="graph-question">{node.text}</p>
        <p className="graph-facts">{[node.agent, askEnd(node), took(node) && (uiText("took") + " ") + took(node), plural(node.steps, 'recorded step')].filter(Boolean).join(' · ')}</p>
        {node.answer && <div className="graph-answer"><AgentMarkdown text={node.answer} streaming={node.state === 'running'} /></div>}
        <div className="graph-actions">{!node.terminal && <button onClick={() => onAgent(node.conversationId)}><Icon name="prompt" size={15} />{uiText("Show the conversation")}</button>}{!node.terminal && node.conversationId && cognitive && <button type="button" data-open-original-answer={node.conversationId} onClick={() => cognitive.openOriginalAnswer(node.conversationId!)}><Icon name="overview" size={15} />{uiText("Open original answer")}</button>}{node.steps > 0 && <button onClick={() => onOpenAll(node.id)}><Icon name="list" size={15} />{uiText("Show every step")}</button>}</div>
        {node.children.length > 0 && <details className="gi-disclosure" open={node.children.length <= 5}><summary>{uiText("What it did")} ({node.children.length})</summary><div className="gi-disclosure-body"><ol className="graph-relations">{node.children.map(id => link(id, workIcon(work(id)!), work(id)!.title, plural(work(id)!.steps, 'step')))}</ol></div></details>}</section>}
      {node?.level === 'activity' && <section className="graph-said">
        {directMilestone ? <>
          <p className="gi-synth-summary">{directMilestone.summary}</p>
          {directMilestone.metrics && directMilestone.metrics.length > 0 && <p className="synth-metrics">{directMilestone.metrics.join('  ·  ')}</p>}
          {directMilestone.alternative && <div className="synth-alt">
            <b>{uiText("Alternative & trade-off")}</b>
            <span>{directMilestone.alternative}</span>
          </div>}
        </> : (node.said && <blockquote className="lg-quote">{node.said}<cite>{node.agent ?? uiText("The Agent")}{uiText(", before it began")}</cite></blockquote>)}
        <p className="graph-facts">{[plural(node.steps, 'recorded step'), node.edits ? plural(node.edits, 'edit') : '', node.runs ? plural(node.runs, 'run') : '', node.cells ? plural(node.cells, 'cell') : '', node.failed ? node.failed + (" " + uiText("refused, failed or unknown")) : '', took(node), clock(node.start, true)].filter(Boolean).join(' · ')}</p>
        <Touched layers={layers} under={node.id} fileLink={fileLink} collapsible={Boolean(directMilestone)} />
        <details className="gi-disclosure" open={!directMilestone}>
          <summary>{uiText("Its steps, as recorded")} ({node.children.length})</summary>
          <div className="gi-disclosure-body">
            {directMilestone && node.said && <blockquote className="lg-quote" style={{ marginBottom: 6 }}>{node.said}</blockquote>}
            <ol className="lg-steps">{node.children.map(id => { const s = work(id)!; return <li key={id} data-bad={s.failed > 0 || undefined}><time>{clock(s.end, true)}</time><button className="graph-link" onClick={() => onSelect(id)}><Icon name={stepIcon(s)} size={13} /><span>{stepName(s)}</span></button></li>; })}</ol>
          </div>
        </details>
      </section>}
      {node?.level === 'step' && <StepSaid onSelect={onSelect} node={node} turns={turns} layers={layers} client={client} snapshot={snapshot} cursor={cursor} fileLink={fileLink} />}
      {claim && <ClaimSaid claim={claim} claimInquiry={claimInquiry} serverClaim={serverClaim} notesText={notesText} layers={layers} client={client} snapshot={snapshot} agentOf={agentOf} cognitive={cognitive} writeGate={writeGate} onAgent={onAgent} onSelect={onSelect} fileLink={fileLink} openPath={path => { cognitive?.persistReturnState(); shell?.openPath?.(path); }} onCompareClaim={shell?.compareStaleClaim ? sc => { cognitive?.persistReturnState(); shell.compareStaleClaim!(sc); } : undefined} onOpenNotes={() => void openFile('project-notes.md')} />}
      {openInq && <section className="graph-said">
        <p className="gi-synth-summary">{openInq.summary}</p>
        {openInq.alternative && <div className="synth-alt"><b>{uiText("Alternative & trade-off")}</b><span>{openInq.alternative}</span></div>}
        {openInq.files.length > 0 && <details className="gi-disclosure" open><summary>{uiText("Grounded project files")} ({openInq.files.length})</summary><div className="gi-disclosure-body"><ul className="graph-relations lg-file-list">{openInq.files.map(p => fileLink(p))}</ul></div></details>}
        {openInq.sources.filter(s => layers.nodes.has(s)).length > 0 && <details className="gi-disclosure"><summary>{uiText("Raw execution records")} ({openInq.sources.filter(s => layers.nodes.has(s)).length})</summary><div className="gi-disclosure-body"><ol className="graph-relations">{openInq.sources.filter(s => layers.nodes.has(s)).map(s => link(s, stepIcon(layers.nodes.get(s)!), layers.nodes.get(s)!.title))}</ol></div></details>}
        {shell?.draftAgent && <div className="graph-actions"><button className="gi-ghost-action" disabled={writeGate.disableWrites} onClick={() => {
          if (writeGate.disableWrites) return;
          onAgent('new');
          const fileRef = openInq.files.length ? ` (${openInq.files.join(', ')})` : '';
          shell.draftAgent!(snapshot.project.id, `${openInq.title} — ${openInq.summary}${fileRef}`);
        }}><Icon name="prompt" size={13} /><span>{uiText("Explore further with Agent")}</span></button></div>}
      </section>}
      {target.kind === 'file' && <FileSaid path={target.path} line={line} layers={layers} process={process} node={newest(target.path)} holds={holds(target.path)} client={client} snapshot={snapshot} workspace={workspace} cursor={cursor} placing={placing} onOpen={() => void openFile(target.path)} onStudio={onStudio} onSelect={onSelect} onReview={id => { cognitive?.persistReturnState(); shell?.openReview?.(id); }} />}
      {!writeGate.disableWrites && noteId && <NotePanel id={noteId} footerOnly onAgent={onAgent} select={onSelect} />}
      {problem && <p className="canvas-note" role="alert">{problem}</p>}
    </div>}
  </aside>;
}

// Aggregate concrete file actions ("Wrote 1× · Read 2×") instead of vague "touches".
function summarizeTouches(touches: readonly Touch[]) {
  const counts = new Map<string, number>();
  for (const t of touches) {
    const label = fileAction(t.verb);
    counts.set(label, (counts.get(label) ?? 0) + 1);
  }
  return [...counts].map(([label, n]) => n > 1 ? `${label} ${n}×` : label).join(' · ');
}

function byteDeltaText(earlier?: number, later?: number): string {
  if (earlier === undefined || later === undefined || earlier === later) return '';
  const diff = later - earlier;
  return (diff > 0 ? '+' : '−') + size(Math.abs(diff));
}

// The files a piece of work used and made, each with what the record says was done to it.
function Touched({ layers, under, fileLink, collapsible = false }: { layers: WorkLayers; under: string; fileLink: (path: string, note?: string) => ReactNode; collapsible?: boolean }) {
  const byPath = new Map<string, Map<string, number>>();
  let hasWrites = false, hasReads = false;
  for (const t of layers.touches) if (!isNotes(t.path) && ancestors(layers, t.work).includes(under)) {
    const verbs = byPath.get(t.path) ?? new Map<string, number>();
    verbs.set(t.verb, (verbs.get(t.verb) ?? 0) + 1);
    byPath.set(t.path, verbs);
    if (t.makes) hasWrites = true; else hasReads = true;
  }
  if (!byPath.size) return null;
  const heading = hasWrites && hasReads ? uiText("Files changed & read") : hasWrites ? uiText("Files changed") : uiText("Files read");
  const list = <ul className="graph-relations">{[...byPath].map(([path, verbs]) => fileLink(path, [...verbs].map(([verb, n]) => (verb === 'concurrent_changed' ? uiText("changed on disk") : verb) + (n > 1 ? ' ' + n + '×' : '')).join(' · ')))}</ul>;
  if (collapsible) {
    return <details className="gi-disclosure"><summary>{heading} ({byPath.size})</summary><div className="gi-disclosure-body">{list}</div></details>;
  }
  return <><h3 className="caption">{heading}</h3>{list}</>;
}

function FactStrip({ items, label }: { items: Array<{ text: string; tone?: 'bad' | 'accent' }>; label: string }) {
  if (!items.length) return null;
  return <p className="gi-fact-strip" aria-label={label}>
    {items.map((it, idx) => <span key={idx} className={'gi-fact-item' + (it.tone ? ' ' + it.tone : '')}>{it.text}</span>)}
  </p>;
}

function LineSaid({ node, layers, isOpen, onToggle, onSelect, onOpenAll, onAgent, onDrillSwimlane, link, notePanel }: { node: WorkNode; layers: WorkLayers; isOpen: boolean; onToggle: () => void; onSelect: (id: string) => void; onOpenAll: (id: string) => void; onAgent: (conversationId?: string) => void; onDrillSwimlane?: (path?: string) => void; link: (id: string, icon: IconName, text: string, note?: string) => ReactNode; notePanel?: ReactNode }) {
  const claims = layers.claims.filter(c => c.line === node.id), files = lineFiles(layers, node.id), todos = node.section?.statements.filter(s => s.kind === 'todo') ?? [];
  const coord = lineCoordination(layers, node.id);
  const explore = lineExploration(layers, node.id);
  const into = flows(layers).filter(f => f.to === node.id), out = flows(layers).filter(f => f.from === node.id), talks = talksOf(layers, node.id);
  const facts: Array<{ text: string; tone?: 'bad' | 'accent' }> = [
    { text: plural(node.steps, 'step') },
  ];
  if (files.made.length > 0) facts.push({ text: uiText("{0} {1} made", files.made.length, files.made.length === 1 ? uiText("file") : uiText("files")) });
  if (claims.length > 0) facts.push({ text: plural(claims.length, 'claim') });
  if (coord.conflicts > 0) facts.push({ text: coord.conflicts === 1 ? uiText("1 conflict") : uiText("{0} conflicts", coord.conflicts), tone: 'bad' });
  if (coord.takeovers > 0) facts.push({ text: uiText("Takeover"), tone: 'accent' });
  if (node.failed > 0) facts.push({ text: uiText("{0} failed", node.failed), tone: 'bad' });
  else facts.push({ text: daysOf(node.start, node.end) });
  if (node.agents?.length) facts.push({ text: node.agents.join(', ') });
  const hasCoord = coord.writes > 0 || coord.conflicts > 0 || coord.blockedHandoffs > 0 || coord.takeovers > 0;
  const hasExplore = explore.runSteps > 0 || explore.failedSteps > 0 || explore.scratchPaths.length > 0 || explore.discardedOutputs.length > 0;
  void onSelect;
  return <section className="graph-said">
    <FactStrip items={facts} label={uiText("Line metrics")} />
    {todos.length > 0 && (
      <p className="graph-facts">{uiText("{0} of {1} to-dos done", todos.filter(t => t.done).length, todos.length)}</p>
    )}
    <div className="graph-actions">
      <button onClick={onToggle}><Icon name="layout" size={13} />{isOpen ? uiText("Collapse on canvas") : uiText("Expand on canvas")}</button>
      {hasCoord && onDrillSwimlane && <button onClick={() => onDrillSwimlane(coord.latestConflictPath ?? coord.latestHandoffPath ?? undefined)}><Icon name="clock" size={13} />{uiText("Inspect in Swimlane")}</button>}
      {node.steps > 0 && <button onClick={() => onOpenAll(node.id)}><Icon name="list" size={13} />{uiText("Show every step")}</button>}
      {node.conversations?.find(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:')) && <button onClick={() => onAgent(node.conversations!.find(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:')))}><Icon name="prompt" size={13} />{uiText("Conversation")}</button>}
    </div>
    {node.said && <p className="gi-synth-summary">{node.said}</p>}
    {hasExplore && <details className="gi-disclosure" open={explore.failedSteps > 0 || explore.scratchPaths.length > 0}>
      <summary>{uiText("Exploration & discarded attempts")}</summary>
      <div className="gi-disclosure-body">
        <p className="graph-facts">{uiText("Runs: {0} · Failed: {1} · Scratch/discarded files: {2}", explore.runSteps, explore.failedSteps, explore.discardedOutputs.length)}</p>
        <p className="muted" style={{ fontSize: 11.5, margin: 0 }}>{uiText("Failed or unretained runs and scratch explorations remain visible here so final deliverables never hide negative branches.")}</p>
        {explore.discardedOutputs.length > 0 && <ul className="graph-relations">{explore.discardedOutputs.map(p => <li key={p}><code>{p}</code></li>)}</ul>}
      </div>
    </details>}
    {hasCoord && <details className="gi-disclosure" open={coord.conflicts > 0 || coord.blockedHandoffs > 0 || coord.takeovers > 0}>
      <summary>{uiText("Coordination & handoffs")}</summary>
      <div className="gi-disclosure-body">
        <p className="graph-facts">{[
          coord.writes ? (coord.writes === 1 ? uiText("1 write") : uiText("{0} writes", coord.writes)) : '',
          coord.conflicts ? (coord.conflicts === 1 ? uiText("1 conflict") : uiText("{0} conflicts", coord.conflicts)) : '',
          coord.retried ? uiText("{0} retried", coord.retried) : '',
          coord.blockedHandoffs ? uiText("{0} blocked", coord.blockedHandoffs) : '',
          coord.takeovers ? uiText("Takeover") : '',
        ].filter(Boolean).join(' · ')}</p>
        {coord.contestedPaths.length > 0 && <ul className="graph-relations">{coord.contestedPaths.map(p => link(node.id + '|' + p, fileIcon(layers.artifacts.get(p)?.category ?? null), p, uiText("Contested file")))}</ul>}
      </div>
    </details>}
    {notePanel}
    {!node.section && !node.quiet && <p className="muted">{uiText("The notes have no section for this work, so nothing says what was concluded from it.")}</p>}
    {claims.length > 0 && <details className="gi-disclosure" open={claims.length <= 4}><summary>{uiText("Concluded in the notes")} ({claims.length})</summary><div className="gi-disclosure-body"><ul className="graph-relations lg-claims">{claims.map(c => {
      const updated = c.trace?.files.filter(f => f.later).length ?? 0;
      const historyHint = updated > 0 ? uiText("{0} {1} with later updates", updated, updated === 1 ? uiText("file") : uiText("files")) : '';
      const status = c.kind === 'finding' ? claimCheckStatus(c) : null;
      const statusLabel = status ? claimCheckLabel(status) : '';
      const iconName: IconName = c.kind !== 'finding' ? 'updown' : status === 'conflict' || status === 'unknown' ? 'info' : status === 'match' ? 'check' : 'document';
      return link(c.id, iconName, c.text, [statusLabel, historyHint].filter(Boolean).join(' · ') || undefined);
    })}</ul></div></details>}
    {files.made.length > 0 && <details className="gi-disclosure" open={files.made.length <= 5}><summary>{uiText("Made")} ({files.made.length})</summary><div className="gi-disclosure-body"><ul className="graph-relations">{files.made.map(f => link(node.id + '|' + f.path, fileIcon(layers.artifacts.get(f.path)?.category ?? null), f.path, f.existing ? uiText("was here before") : undefined))}</ul></div></details>}
    {(into.length > 0 || out.length > 0) && <details className="gi-disclosure"><summary>{into.length > 0 ? uiText("Builds on") : uiText("Built on by")} ({into.length + out.length})</summary><div className="gi-disclosure-body">
      {into.length > 0 && <ul className="graph-relations">{into.map(f => link(f.from, 'workflow', lineName(layers.nodes.get(f.from)!), plural(f.paths.length, 'file')))}</ul>}
      {out.length > 0 && <ul className="graph-relations">{out.map(f => link(f.to, 'workflow', lineName(layers.nodes.get(f.to)!), plural(f.paths.length, 'file')))}</ul>}
    </div></details>}
    {talks.length > 1 ? <details className="gi-disclosure" open={talks.length <= 4}><summary>{uiText("Conversations")} ({talks.length})</summary><div className="gi-disclosure-body"><ol className="graph-relations">{talks.map(t => link(talkId(t.id), t.terminal ? 'monitor' : 'chat', t.title, dayOf(t.start) + ' · ' + plural(t.asks.length, t.terminal ? "command" : "message")))}</ol></div></details>
      : node.children.length > 0 && <details className="gi-disclosure" open={node.children.length <= 5}><summary>{node.terminal ? uiText("Commands") : uiText("Conversation messages")} ({node.children.length})</summary><div className="gi-disclosure-body"><ol className="graph-relations">{node.children.map(id => { const ask = layers.nodes.get(id)!; return link(id, 'question', ask.terminal ? clock(ask.start, true) + ' · ' + ask.title : ask.title, [plural(ask.steps, 'step'), askEnd(ask)].filter(Boolean).join(' · ')); })}</ol></div></details>}
  </section>;
}

// One conversation of a line of work: its messages in order and the files it changed.
function TalkSaid({ talk, layers, onAgent, link, fileLink }: { talk: Talk; layers: WorkLayers; onAgent: (conversationId?: string) => void; link: (id: string, icon: IconName, text: string, note?: string) => ReactNode; fileLink: (path: string, note?: string) => ReactNode }) {
  const mine = new Set(talk.asks.map(a => a.id)), changed = new Map<string, number>();
  for (const t of layers.touches) if (t.makes && !isNotes(t.path) && ancestors(layers, t.work).some(id => mine.has(id))) changed.set(t.path, (changed.get(t.path) ?? 0) + 1);
  const facts: Array<{ text: string; tone?: 'bad' | 'accent' }> = [
    { text: `${talk.asks.length} ${talk.terminal ? getLanguage().t.commands : uiText("Messages")}` },
    { text: plural(talk.steps, 'step') },
  ];
  if (changed.size > 0) facts.push({ text: `${changed.size} ${uiText("Files changed")}` });
  if (talk.failed) facts.push({ text: uiText("{0} failed", talk.failed), tone: 'bad' });
  else facts.push({ text: daysOf(talk.start, talk.end) });
  return <section className="graph-said">
    <FactStrip items={facts} label={uiText("Conversation metrics")} />
    {(talk.agent || talk.running) && <p className="graph-facts">{[talk.agent, talk.running ? uiText("Working now") : ''].filter(Boolean).join(' · ')}</p>}
    {!talk.terminal && <div className="graph-actions"><button onClick={() => onAgent(talk.id)}><Icon name="prompt" size={13} />{uiText("Show the conversation")}</button></div>}
    {talk.asks.length > 0 && <details className="gi-disclosure" open={talk.asks.length <= 3}><summary>{talk.terminal ? uiText("Commands") : uiText("Conversation messages")} ({talk.asks.length})</summary><div className="gi-disclosure-body"><ol className="graph-relations lg-asks">{talk.asks.map(ask => link(ask.id, 'question', ask.title, [clock(ask.start), plural(ask.steps, 'step'), askEnd(ask)].filter(Boolean).join(' · ')))}</ol></div></details>}
    {changed.size > 0 && <details className="gi-disclosure"><summary>{uiText("Files it changed")} ({changed.size})</summary><div className="gi-disclosure-body"><ul className="graph-relations">{[...changed].map(([path, n]) => fileLink(path, n > 1 ? n + '×' : undefined))}</ul></div></details>}
  </section>;
}

// One step as the record kept it: what the Agent called, with what, how it ended and what it printed.
function StepSaid({ node, turns, layers, client, snapshot, cursor, fileLink, onSelect }: { onSelect: (id: string) => void; node: WorkNode; turns: GraphTurn[]; layers: WorkLayers; client: BrowserClient; snapshot: WorkspaceSnapshot; cursor: number | null; fileLink: (path: string, note?: string) => ReactNode }) {
  const step = node.record!, run = node.run, touched = layers.touches.filter(t => t.work === node.id);
  // The version of a file kept right after this step, when the record kept one.
  const evidence = turns.find(t => t.conversationId + '/' + t.turn.id === node.turn)?.turn.evidence;
  const kept = step.id ? evidence?.records.filter(r => r.phase.split(':')[1] === step.id).flatMap(r => r.snapshots.map(s => ({ path: r.path, ...s }))).filter(s => cursor === null || Date.parse(s.observedAt) <= cursor) ?? [] : [];
  const output = run?.output ?? (step.output ? { text: step.output.text, lines: step.output.lines, cut: step.output.cut } : undefined);
  const terminal = step.terminal;
  const tool = step.tool?.startsWith('mcp.');
  const calls = tool && cursor === null ? adjacentToolCalls(layers, node) : {};
  const outcome = node.outcome && node.outcome !== 'said' ? outcomes[node.outcome] ?? node.outcome : '';
  const facts = [node.action === 'say' ? node.agent ?? uiText("The Agent") : terminal ? uiText("Terminal") : step.tool,
    terminal ? (terminal.cwd ? 'in ' + terminal.cwd + '/' : uiText("in the project folder")) : '', step.operation,
    tool && run?.tool ? outcome : run?.end ?? outcome,
    run?.durationMs ? uiText("took {0}", durationText(run.durationMs)) : '', clock(node.end, true)].filter(Boolean).join(' · ');
  const otherCall = (other: WorkNode, label: string) => <button className="graph-link gi-tool-call" onClick={() => onSelect(other.id)}>
    {label} · {outcomes[other.outcome ?? ''] ?? uiText("Outcome unknown")} · {clock(other.end, true)}
  </button>;
  return <section className="graph-said">
    {node.said && <p className="lg-purpose">{node.said}</p>}
    {node.action === 'say' || node.action === 'error' ? <div className="graph-answer full"><AgentMarkdown text={step.text ?? ''} streaming={false} /></div>
      : run && !run.tool ? <pre className="graph-command" title={run.ran}>{run.command}</pre>
      : step.detail ? <pre className="graph-command">{step.detail}</pre> : null}
    <p className="graph-facts">{facts}</p>
    {calls.previous && otherCall(calls.previous, uiText("Previous call to this tool"))}
    {calls.next && otherCall(calls.next, uiText("Next call to this tool"))}
    {run?.ran && run.ran !== run.command && <p className="graph-facts">{uiText("As run:")} <code>{run.ran}</code></p>}
    {terminal ? <><h3 className="caption">{uiText("Printed")}</h3><div className="graph-terminal-output"><TerminalOutput client={client} projectId={snapshot.project.id}
        command={{ commandId: terminal.commandId, output: step.output?.text ?? '', outputBytes: step.output?.bytes ?? 0, stored: terminal.stored, screens: terminal.screens, state: node.outcome === 'requested' ? 'running' : 'exited', problem: terminal.problem }} /></div></>
      : output && <><h3 className="caption">{output.text ? output.cut ? uiText("Printed · last {0} of {1} lines", output.text.split('\n').length, output.lines) : uiText("Printed") : uiText("Printed nothing")}</h3>{output.text && <pre className="graph-output" ref={atEnd}>{output.text}</pre>}</>}
    {touched.length > 0 && <details className="gi-disclosure" open={touched.length <= 2}><summary>{uiText("Files in this step")} ({new Set(touched.map(t => t.path)).size})</summary><div className="gi-disclosure-body"><ul className="graph-relations lg-file-list">{[...new Set(touched.map(t => t.path))].map(path => {
      const notes = touched.filter(t => t.path === path).map(touchLabel);
      return fileLink(path, [...new Set(notes)].join(', '));
    })}</ul></div></details>}
    {kept.map(s => <div key={s.path + s.resource.version} className="lg-kept"><h3 className="caption">{s.path} {uiText("as kept after this step")}</h3><Snapshot client={client} projectId={snapshot.project.id} resource={s.resource} path={s.path} /></div>)}
    {node.action !== 'say' && node.action !== 'error' && !run && !step.detail && !output && !kept.length && <p className="muted">{uiText("The record keeps no more of this step than that it happened and how it ended.")}</p>}
  </section>;
}

// A statement of the notes with the record behind it: the files it names as the versions kept
// then, the steps that made them, and the step that wrote the statement.
function ClaimSaid({ claim, claimInquiry, serverClaim, notesText, layers, client, snapshot, agentOf, cognitive, writeGate, onAgent, onSelect, fileLink, openPath, onCompareClaim, onOpenNotes }: { claim: Claim; claimInquiry?: import('../src/graph/map-notes.js').InquiryNode; serverClaim?: ServerClaimSummary; notesText: string; layers: WorkLayers; client: BrowserClient; snapshot: WorkspaceSnapshot; agentOf: (conversationId: string) => string | undefined; cognitive?: CognitiveInspectorBridge; writeGate: ReturnType<typeof resolveInspectorWriteGate>;
  onAgent: (conversationId?: string) => void; onSelect: (id: string) => void; fileLink: (path: string, note?: string) => ReactNode; openPath: (path: string) => void; onCompareClaim?: (claim: ServerClaimSummary) => void; onOpenNotes: () => void }) {
  const birthCutoff = claim.substantiveAt ?? claim.trace?.written?.at ?? Infinity;
  // Trace provenance up to the claim's substantive birth time so later overwrites don't masquerade
  // as the work that originally produced this claim; later changes are offered under File history.
  const behind = useMemo(() => support(layers, claim.paths, birthCutoff), [layers, claim, birthCutoff]);
  const steps = [...behind.work].map(id => layers.nodes.get(id)).filter((n): n is WorkNode => !!n).sort((a, b) => a.start - b.start);
  const parts = [...new Set(steps.map(s => s.level === 'step' ? s.parent! : s.id))].map(id => layers.nodes.get(id)!);
  const written = claim.trace?.written, line = layers.nodes.get(claim.line);
  const updatedFiles = claim.trace?.files.filter(f => f.later) ?? [];
  const tableDiff = useMemo(() => (serverClaim && onCompareClaim ? staleTable(serverClaim, snapshot) : null), [serverClaim, onCompareClaim, snapshot]);
  const resolvedLine = useMemo(() => claim.quote && notesText ? resolveQuoteLine(notesText, claim.quote, claim.statement.line) + 1 : claim.statement.line + 1, [claim, notesText]);
  const conversationId = written?.conversationId
    ?? line?.section?.conversationId
    ?? line?.conversations?.find(c => !c.startsWith('terminal:') && !c.startsWith('console:') && !c.startsWith('notebook:'))
    ?? null;
  const fallbackGroup = useMemo(() => cognitive?.trialGroup ?? buildColumnTrialGroup({ projectId: snapshot.project.id, claim, allClaims: layers.claims }), [cognitive?.trialGroup, snapshot.project.id, claim, layers.claims]);
  const fallbackEval = useMemo(() => cognitive?.trialEvaluation ?? evaluateColumnTrial(fallbackGroup, []), [cognitive?.trialEvaluation, fallbackGroup]);
  const extraChildren = <>
    {claimInquiry?.metrics && claimInquiry.metrics.length > 0 && <p className="synth-metrics">{claimInquiry.metrics.join('  ·  ')}</p>}
    {claimInquiry?.alternative && <div className="synth-alt"><b>{uiText("Alternative & trade-off")}</b><span>{claimInquiry.alternative}</span></div>}
    {updatedFiles.length > 0 && <div className="claim-history-box">
      <div className="claim-history-head"><Icon name="restore" size={14} /><strong>{uiText("File versions & history")}</strong></div>
      <ul className="claim-history-list">{updatedFiles.map(sf => {
        const canCompareTable = !!tableDiff && !tableDiff.problem && tableDiff.path === sf.path && !!serverClaim && !!onCompareClaim;
        const verDetail = sf.boundSha256 && sf.currentSha256 && sf.boundSha256 !== sf.currentSha256
          ? `${sf.boundSha256.slice(0, 8)} → ${sf.currentSha256.slice(0, 8)}`
          : sf.later === 'unverified'
            ? uiText("file unavailable")
            : sf.later === 'kept'
              ? uiText("newer version recorded")
              : uiText("updated later");
        return <li key={sf.path}>
          <span className="claim-history-file"><code>{sf.path}</code><span>{verDetail}</span></span>
          <div className="claim-history-actions">
            {canCompareTable && <button type="button" className="claim-history-btn" onClick={() => onCompareClaim!(serverClaim!)}>
              <Icon name="table" size={12} /><span>{uiText("Compare versions")}</span>
            </button>}
            <button type="button" className="claim-history-btn" onClick={() => onSelect(claim.line + '|' + sf.path)}>
              <Icon name="restore" size={12} /><span>{uiText("View file history")}</span>
            </button>
            {sf.changedByStep && <button type="button" className="claim-history-btn" onClick={() => onSelect(sf.changedByStep!.stepId)}>
              <Icon name="run" size={12} /><span>{sf.changedByStep.title}</span><Icon name="chevron" size={11} />
            </button>}
          </div>
        </li>;
      })}</ul>
    </div>}
    {claim.consistency ? (
      <details className="gi-disclosure" open={claim.consistency.status !== 'match'}>
        <summary>{uiText("Recorded snapshots & run history")}</summary>
        <div className="gi-disclosure-body"><ClaimEvidence client={client} snapshot={snapshot} claim={claim} /></div>
      </details>
    ) : <ClaimEvidence client={client} snapshot={snapshot} claim={claim} />}
    {claim.paths.length > 0 ? <details className="gi-disclosure">
      <summary>{uiText("Rests on")} ({claim.paths.length})</summary>
      <div className="gi-disclosure-body">
        <ul className="graph-relations lg-file-list">{claim.paths.map(path => {
          const f = claim.trace?.files.find(x => x.path === path);
          const versionNote = f
            ? [
                f.kept ? (uiText("Traced version ·") + " ") + clock(f.kept.at) : '',
                f.changedByStep ? (uiText("Modified by") + " ") + f.changedByStep.title : f.later === 'unverified' ? uiText("unavailable") : f.later ? uiText("later version recorded") : '',
              ].filter(Boolean).join(' · ') || undefined
            : undefined;
          return fileLink(path, versionNote);
        })}</ul>
      </div>
    </details> : <p className="graph-facts">{uiText("It names no file, so nothing in the record can be tied to it.")}</p>}
    <details className="gi-disclosure">
      <summary>{uiText("The recorded work behind it")}{parts.length > 0 ? ` (${parts.length})` : ''}</summary>
      <div className="gi-disclosure-body">
        {claim.paths.length > 0 && (steps.length ? <ol className="graph-relations">{parts.map(p => <li key={p.id}><button className="graph-link" onClick={() => onSelect(p.id)}><Icon name={workIcon(p)} size={14} /><span>{p.title}</span></button><small>{plural(steps.filter(s => s.parent === p.id || s.id === p.id).length, 'step')}</small></li>)}</ol>
          : <p className="graph-facts">{uiText("No recorded step made")} {claim.paths.length === 1 ? uiText("this file") : uiText("these files")}.</p>)}
        <p className="graph-facts">{written ? <>{uiText("Written by")} {agentOf(written.conversationId) ?? uiText("the Agent")} {uiText("at")} {clock(written.at, true)} (line {resolvedLine}).</>
          : <>{uiText("In project-notes.md (line")} {resolvedLine}).</>}</p>
        {claim.written && <div className="graph-actions"><button onClick={() => onSelect(claim.written!)}><Icon name="graph" size={14} />{uiText("Show the step that wrote it")}</button></div>}
      </div>
    </details>
  </>;
  return <section className="graph-said meaning-said">
    <ClaimCognitiveInspector
      claim={claim}
      allClaims={layers.claims}
      serverClaim={serverClaim}
      notesText={notesText}
      conversationId={conversationId}
      client={client}
      snapshot={snapshot}
      trialGroup={fallbackGroup}
      trialEvaluation={fallbackEval}
      trialActive={Boolean(cognitive?.trialActive)}
      excludedColumns={cognitive?.excludedColumns ?? []}
      writeGate={writeGate}
      onToggleTrial={next => cognitive?.toggleTrial(next)}
      onToggleTrialColumn={col => cognitive?.toggleTrialColumn(col)}
      onClearTrial={() => cognitive?.clearTrial()}
      onPath={openPath}
      onSelectClaim={onSelect}
      onOpenOriginalAnswer={cognitive?.openOriginalAnswer}
      onOpenNotes={onOpenNotes}
      onAgent={onAgent}
      resolvedLine={resolvedLine}
      extraChildren={extraChildren}
    />
  </section>;
}

interface RecordedVersion {
  id: string;
  version: string;
  at: number;
  bytes?: number;
  entry?: Entry;
  number: number;
}

// A file: what it holds, its recorded versions with on-demand comparison, what happened to it step by step, and what rests on it.
function FileSaid({ path, line, layers, process, node, holds, client, snapshot, workspace, cursor, placing, onOpen, onStudio, onSelect, onReview }: { path: string; line?: WorkNode; layers: WorkLayers; process: Graph; node?: GraphNode; holds?: Holds; client: BrowserClient; snapshot: WorkspaceSnapshot; workspace: () => string; cursor: number | null; placing: boolean;
  onOpen: () => void; onStudio: (compositionId: string, viewId?: string) => void; onSelect: (id: string) => void; onReview: (id: string) => void }) {
  void process;
  const shown = node && cursor !== null && (node.capturedAt ?? 0) > cursor ? undefined : node;
  // Collect all distinct recorded versions from both graph artifact snapshots and project resource observations.
  const versions = useMemo<RecordedVersion[]>(() => {
    const bySha = new Map<string, Omit<RecordedVersion, 'number'>>();
    for (const v of shown?.versions ?? []) {
      const at = v.capturedAt ?? shown?.capturedAt ?? 0;
      if (cursor !== null && at > cursor) continue;
      bySha.set(v.resource.version, { id: v.resource.id, version: v.resource.version, at, bytes: v.bytes });
    }
    if (shown?.resource && !bySha.has(shown.resource.version)) {
      const at = shown.capturedAt ?? 0;
      if (cursor === null || at <= cursor) {
        bySha.set(shown.resource.version, { id: shown.resource.id, version: shown.resource.version, at, bytes: shown.bytes });
      }
    }
    for (const entry of observations(snapshot.resources).get(path) ?? []) {
      const at = observed(entry);
      if (cursor !== null && at > cursor) continue;
      const existing = bySha.get(entry.version);
      if (!existing || !existing.entry) {
        bySha.set(entry.version, {
          id: entry.id,
          version: entry.version,
          at: existing ? Math.max(existing.at, at) : at,
          bytes: entry.bytes ?? existing?.bytes,
          entry,
        });
      }
    }
    const asc = [...bySha.values()].sort((a, b) => a.at - b.at);
    return asc.map((v, idx) => ({ ...v, number: idx + 1 })).reverse();
  }, [shown, snapshot.resources, path, cursor]);

  const [selectedSha, setSelectedSha] = useState<string>('');
  const [comparing, setComparing] = useState(false);
  const [compareFromSha, setCompareFromSha] = useState<string>('');
  const [compareToSha, setCompareToSha] = useState<string>('');
  const [comparingStudio, setComparingStudio] = useState(false);
  const [compareProblem, setCompareProblem] = useState('');

  useEffect(() => {
    setSelectedSha(versions[0]?.version ?? '');
    setCompareToSha(versions[0]?.version ?? '');
    setCompareFromSha(versions[1]?.version ?? '');
    setComparing(false);
    setCompareProblem('');
  }, [path, versions[0]?.version, versions.length]);

  const activeVersion = versions.find(v => v.version === selectedSha) ?? versions[0];
  const diffLater = versions.find(v => v.version === compareToSha) ?? versions[0];
  const diffEarlier = versions.find(v => v.version === compareFromSha && v.version !== diffLater?.version)
    ?? versions.find(v => v.version !== diffLater?.version);

  const isTable = tablePath(path);
  const canCompareTableInStudio = isTable && !!diffEarlier && !!diffLater && diffEarlier.version !== diffLater.version;

  async function compareTableInStudio() {
    if (!diffEarlier || !diffLater || comparingStudio) return;
    setComparingStudio(true);
    setCompareProblem('');
    try {
      const projectId = snapshot.project.id;
      const toSource = async (ver: RecordedVersion) => {
        if (ver.entry) return comparisonSource(client, projectId, ver.entry, ver.version);
        return client.call('project.tableSnapshot', { projectId, resource: { id: ver.id, version: ver.version } });
      };
      const [left, right] = await Promise.all([toSource(diffEarlier), toSource(diffLater)]);
      const placed = await openInWorkspace(client, snapshot, workspace(), { id: right.id, version: right.version, kind: right.kind, path });
      if (!placed) {
        setCompareProblem(uiText("Could not open table comparison in Studio."));
        return;
      }
      requestTableCompare({
        projectId,
        targetPath: path,
        rightRef: { id: right.id, version: right.version },
        leftRef: { id: left.id, version: left.version },
        leftLabel: `${path.split('/').at(-1)} · v${diffEarlier.number} (${diffEarlier.version.slice(0, 8)})`,
      });
      onStudio(placed.compositionId, placed.viewId);
    } catch (error) {
      setCompareProblem(error instanceof Error ? error.message : uiText("Could not compare these table versions in Studio."));
    } finally {
      setComparingStudio(false);
    }
  }

  // A review is bound to one kept version of the file; every kept version's reviews are listed.
  const isKept = (r: any) => !!r && versions.some(v => v.id === r.id && v.version === r.version);
  const related = snapshot.annotations.filter((t: any) => isKept(t.anchor?.resource) || t.messages?.some((m: any) => m.resources?.some(isKept)));
  const touches = layers.touches.filter(t => t.path === path), claims = layers.claims.filter(c => c.paths.includes(path));
  const lineOf = (work: string) => ancestors(layers, work).find(id => layers.nodes.get(id)!.level === 'line');
  const versionCount = versions.length;
  const bytes = activeVersion?.bytes !== undefined ? activeVersion.bytes : (shown?.bytes !== undefined ? shown.bytes : node?.bytes);
  const firstBytes = versions.length > 1 ? versions.at(-1)?.bytes : undefined;
  const lastBytes = versions.length > 1 ? versions[0]?.bytes : undefined;
  const sizeDelta = byteDeltaText(firstBytes, lastBytes);
  const actionSummary = touches.length > 0 ? summarizeTouches(touches) : '';
  const fileFacts: Array<{ text: string; tone?: 'bad' | 'accent' }> = [];
  if (versionCount > 0) fileFacts.push({ text: versionCount > 1 ? `v${versionCount} (${versionCount})` : 'v1', tone: versionCount > 1 ? 'accent' : undefined });
  if (bytes !== undefined) fileFacts.push({ text: sizeDelta ? `${size(bytes)} (${sizeDelta})` : size(bytes) });
  if (actionSummary) fileFacts.push({ text: actionSummary });
  if (claims.length > 0) fileFacts.push({ text: plural(claims.length, 'claim') });
  const fmtTime = (ms: number) => ms > 0
    ? new Date(ms).toLocaleString(uiLocale(), { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
    : '';
  return <>
    {holds?.text && <p className="gi-synth-summary">{holds.text}</p>}
    <FactStrip items={fileFacts} label={uiText("File metrics")} />
    {cursor === null && touches.length > 0 && <ConnectionsButton layers={layers} path={path} />}
    {versions.length > 1 && (
      <div className="gi-ver-bar" aria-label={uiText("Recorded versions")}>
        <select
          className="gi-ver-select"
          aria-label={uiText("Version history")}
          value={activeVersion?.version ?? ''}
          onChange={e => { setComparing(false); setSelectedSha(e.target.value); }}
        >
          {versions.map((v, idx) => (
            <option key={v.version} value={v.version}>
              v{v.number}{idx === 0 ? ` · ${uiText("Latest")}` : ''} · {fmtTime(v.at) || v.version.slice(0, 8)}
            </option>
          ))}
        </select>
        <div className="gi-versions-tools">
          {canCompareTableInStudio && (
            <button type="button" className="small-button" disabled={comparingStudio} onClick={() => void compareTableInStudio()}>
              {comparingStudio ? uiText("Opening diff…") : uiText("Compare table")}
            </button>
          )}
          <button type="button" className="small-button" aria-pressed={comparing} onClick={() => setComparing(v => !v)}>
            {comparing ? uiText("View version") : uiText("Compare")}
          </button>
        </div>
      </div>
    )}
    {comparing && diffEarlier && diffLater ? (
      <div className="gi-preview-card gi-diff-card">
        {versions.length > 2 && (
          <div className="gi-diff-pickers">
            <label>
              <span>{uiText("From")}</span>
              <select value={diffEarlier.version} onChange={e => setCompareFromSha(e.target.value)}>
                {versions.filter(v => v.version !== diffLater.version).map(v => (
                  <option key={v.version} value={v.version}>v{v.number} · {v.version.slice(0, 8)}</option>
                ))}
              </select>
            </label>
            <label>
              <span>{uiText("To")}</span>
              <select value={diffLater.version} onChange={e => setCompareToSha(e.target.value)}>
                {versions.filter(v => v.version !== diffEarlier.version).map(v => (
                  <option key={v.version} value={v.version}>v{v.number} · {v.version.slice(0, 8)}</option>
                ))}
              </select>
            </label>
          </div>
        )}
        <VersionDiff
          client={client}
          projectId={snapshot.project.id}
          path={path}
          earlier={{ id: diffEarlier.id, version: diffEarlier.version, label: `v${diffEarlier.number}` }}
          later={{ id: diffLater.id, version: diffLater.version, label: `v${diffLater.number}` }}
        />
      </div>
    ) : (
      <>
        {!activeVersion && <p className="graph-facts">{node ? node.gap ?? uiText("Rho did not capture a snapshot of this file.") : uiText("Named in project-notes.md; no recorded step read or modified it.")}</p>}
        {activeVersion && <div className="gi-preview-card gi-compact-snap"><Snapshot client={client} projectId={snapshot.project.id} resource={{ id: activeVersion.id, version: activeVersion.version }} path={path} /></div>}
      </>
    )}
    {compareProblem && <p className="canvas-note" role="alert">{compareProblem}</p>}
    <div className="graph-actions">
      {node?.exists && <button className="gi-ghost-action" disabled={placing} onClick={onOpen}><Icon name="layout" size={13} />{placing ? uiText("Opening…") : uiText("Open current file in workspace")}</button>}
      {related.length > 0 && <button className="gi-ghost-action" onClick={() => onReview(String(related[0].annotationId))}><Icon name="sticky" size={13} />{uiText("Review (")}{related.length})</button>}
    </div>
    {related.slice(1).map((t: any) => <button key={t.annotationId} onClick={() => onReview(t.annotationId)}>{uiText("Review:")} {t.messages[0].draft.text.slice(0, 70)}</button>)}
    {node && !node.exists && <p className="muted">{uiText("This file was not in the project folders when they were last read. It may have been moved or removed.")}</p>}
    {claims.length > 0 && <details className="gi-disclosure"><summary>{uiText("Concluded from it")} ({claims.length})</summary><div className="gi-disclosure-body"><ul className="graph-relations lg-claims">{claims.map(c => {
      const status = c.kind === 'finding' ? claimCheckStatus(c) : null;
      const iconName: IconName = c.kind !== 'finding' ? 'updown' : status === 'conflict' || status === 'unknown' ? 'info' : status === 'match' ? 'check' : 'document';
      return <li key={c.id}><button className="graph-link" onClick={() => onSelect(c.id)}><Icon name={iconName} size={14} /><span>{c.text}</span></button></li>;
    })}</ul></div></details>}
    {touches.length > 0 && <details className="gi-disclosure"><summary>{uiText("What happened to it")} ({touches.length})</summary><div className="gi-disclosure-body"><ol className="graph-history">{touches.map((t, i) => { const w = layers.nodes.get(t.work), other = lineOf(t.work); return <li key={i} className={t.verb === 'concurrent_changed' ? 'concurrent' : undefined}><time>{clock(t.at,true)}</time><span>{touchLabel(t)}{other && line && other !== line.id ? (" " + uiText("· in") + " ") + layers.nodes.get(other)!.title : ''}</span>{w && <button className="graph-link" onClick={() => onSelect(w.id)}>{w.title}</button>}</li>; })}</ol></div></details>}
  </>;
}

export function ObservationWarning({ issues }: { issues: string[] }) {
  if (!issues.length) return null;
  const messages = [...new Set(issues)];
  return <div className="graph-coverage" role="status">
    <strong>{uiText("Partial work history.")} </strong>{messages[0]}
    {messages.length > 1 && <details><summary>{uiText("Other observation limits")}</summary>
      {messages.slice(1).map(text => <div key={text}>{text}</div>)}</details>}
  </div>;
}
