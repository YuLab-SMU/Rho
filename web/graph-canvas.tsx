import { getLanguage } from './i18n/index.js';
import { uiText } from './i18n/messages.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { GraphNode, FileKind } from '../src/work-graph.js';
import { useState, useEffect, type ReactNode, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { type Preview, readPreview } from './previews.js';
import { canCapture } from './canvas.js';
import { plural, stepName, fileAction, lineName, daysOf, took, askEnd, outcomes, levelLabel, workIcon, gist, fileLabel, fileIcon, type View } from './graph-text.js';
import type { Item, Wire, Scene } from '../src/layers-layout.js';
import type { InquiryNode } from '../src/graph/map-notes.js';
import type { LineInquirySummary } from '../src/graph/inquiry-binding.js';
import { type WorkLayers, type WorkNode, talksOf, lineFiles, lineCoordination, lineExploration, type Claim } from '../src/work-layers.js';
import { cleanSessionDisplayName } from '../src/graph/file-sessions.js';
import { brandOf, BrandMark } from './brand-marks.js';
import { Icon } from './icons.js';
import { clock } from './timeline-kinds.js';
import type { Holds } from '../src/file-describer.js';
import { plainText } from '../src/notes-meaning.js';

function CardPreview({ client, snapshot, node, shown }: { client: BrowserClient; snapshot: WorkspaceSnapshot; node: GraphNode; shown: boolean }) {
  // A file that changes again is previewed again; until then the card keeps what it read.
  const canReadDisk = !node.resource && Boolean(node.path) && canCapture(snapshot);
  const version = node.resource
    ? node.resource.id + '@' + node.resource.version
    : `${node.path ?? ''}@${node.bytes ?? 0}:${node.modifiedAt ?? ''}`;
  const [read, setRead] = useState<{ version: string; preview: Preview } | null>(null);
  const preview = read?.preview ?? null;
  useEffect(() => {
    if (!shown || (!node.resource && !canReadDisk) || read?.version === version) return;
    let live = true;
    readPreview(client, snapshot, {
      path: node.path!,
      bytes: node.bytes,
      modifiedAt: node.modifiedAt,
      resource: node.resource ? { ...node.resource, kind: snapshot.resources.find(r => r.id === node.resource!.id)?.kind ?? 'file' } : undefined,
    }).then(value => { if (live) setRead({ version, preview: value }); });
    return () => { live = false; };
  }, [shown, version, canReadDisk]);
  if (!preview) return <span className="graph-preview loading" aria-hidden="true" />;
  if (preview.kind === 'image') return <span className="graph-preview image"><img src={preview.url} alt="" /></span>;
  return <span className="graph-preview none">{preview.kind === 'table' ? plural(preview.total, 'row') + ' × ' + plural(preview.width, 'column') : preview.note}</span>;
}

export function GraphHead({ counts, modes, omitted = 0, reading, children }: { modes?: ReactNode; counts: { lines: number; talks: number; asks: number; steps: number; claims: number; stale?: number; typed: number } | null; omitted?: number; reading?: { read: number; of: number } | null; children?: ReactNode }) {
  void counts; void modes; void omitted; void reading;
  return <header className="graph-head">
    <h1 id="graph-title" className="visually-hidden">{uiText("Graph")}</h1>
    {children && <div className="graph-tools">{children}</div>}
  </header>;
}

export const place = (item: Item): CSSProperties => ({ left: item.x, top: item.y, width: item.width, height: item.height });
interface CardProps { item: Item; selected: boolean; dimmed: boolean; later: boolean; onSelect: () => void; onHover?: (on: boolean) => void }
const Flag = ({ text, waiting }: { text: string; waiting: boolean }) => <span className={'graph-flag' + (waiting ? ' waiting' : '')}><span className="pulse-dot" aria-hidden="true" />{waiting ? uiText("Needs your choice") : text}</span>;
// What a line of work comes to, in the few words its card and its frame both carry.
export function lineFacts(layers: WorkLayers, node: WorkNode) {
  const claims = layers.claims.filter(c => c.line === node.id), findings = claims.filter(c => c.kind === 'finding').length, choices = claims.length - findings;
  const lineAsks = talksOf(layers, node.id).flatMap(t => t.asks);
  const made = lineFiles(layers, node.id).made.length;
  const explore = lineExploration(layers, node.id);
  const asks = lineAsks.filter(ask => !ask.terminal && !ask.person).length;
  const showSteps = node.steps > 0 || (asks === 0 && made === 0 && findings === 0 && choices === 0);
  return [
    asks ? plural(asks, 'message') : '',
    showSteps ? plural(node.steps, 'step') : '',
    made ? uiText("{0} {1} made", made, made === 1 ? uiText("file") : uiText("files")) : '',
    findings ? plural(findings, 'finding') : '',
    choices ? plural(choices, 'choice') : '',
    explore.scratchPaths.length ? '⚑ ' + uiText("{0} scratch", explore.scratchPaths.length) : '',
    node.failed ? uiText("Step issues · {0}", node.failed) : '',
  ].filter(Boolean);
}

export const LINE_PALETTE = ['#3b82f6', '#f59e0b', '#8b5cf6', '#10b981', '#f43f5e', '#14b8a6'] as const;

export type ClaimVisualStatus = 'conflict' | 'unknown' | 'match' | 'note';
export function claimCheckStatus(claim: Claim): ClaimVisualStatus {
  const status = claim.consistency?.status;
  if (status === 'conflict' || status === 'unknown' || status === 'match') return status;
  return 'note';
}
export function claimCheckLabel(status: ClaimVisualStatus): string {
  if (status === 'conflict') return uiText("Conflicting evidence");
  if (status === 'unknown') return uiText("Check incomplete");
  if (status === 'match') return uiText("Numbers match file");
  return '';
}
export function claimCheckScopeTip(status: ClaimVisualStatus | null): string | undefined {
  if (status === 'match') {
    return uiText("Checked numbers match the referenced file only — upstream method, filtering, and causal interpretation are not verified.");
  }
  return undefined;
}
const knownWorkTitle = (title: string) =>
  title === 'Answered' || title === 'Asked' || title === 'Failed' || title === 'Stopped' || title === 'Ended'
    ? uiText(title)
    : title;

interface LineReplayBeat { caption: string; isFailed: boolean; action: string; touchedPath: string | null; lineDone: number; lineTotal: number; at: number }

export function LineCard({ item, node, layers, lineHue, lineInquiry, figure, client, snapshot, near, selected, dimmed, later, flag, waiting, hasIn, hasOut, replay, replaySoft, onSelect, onHover, onToggle, onSelectFile, onDrillSwimlane }: CardProps & { node: WorkNode; layers: WorkLayers; lineHue?: string; lineInquiry?: LineInquirySummary; figure?: GraphNode; client: BrowserClient; snapshot: WorkspaceSnapshot; near: boolean; flag: string | null; waiting: boolean;
  hasIn: boolean; hasOut: boolean; replay: LineReplayBeat | null; replaySoft: boolean; onToggle: () => void; onSelectFile?: (lineId: string, path: string) => void; onDrillSwimlane?: (path?: string) => void }) {
  const talks = talksOf(layers, node.id), brand = node.agents?.length === 1 ? brandOf(node.agents[0]!) : null;
  const claims = layers.claims.filter(c => c.line === node.id);
  const files = lineFiles(layers, node.id);
  const coord = lineCoordination(layers, node.id);
  const explore = lineExploration(layers, node.id);
  const contestedSet = new Set(coord.contestedPaths);
  const chipPaths = [...files.made.map(f => f.path), ...files.used.map(f => f.path)]
    .filter((p, idx, arr) => arr.indexOf(p) === idx);
  const visibleChips = chipPaths.slice(0, 3);
  const overflowChips = Math.max(0, chipPaths.length - visibleChips.length);
  const rawName = lineName(node);
  const name = cleanSessionDisplayName(rawName, node.agents?.[0]);
  const lead = !node.quiet && !item.brief ? lineInquiry?.lead ?? null : null;
  const rawFinding = !node.quiet && !item.brief
    ? (lineInquiry?.findings[0]?.title ?? plainText(claims.find(c => c.kind === 'finding')?.text ?? ''))
    : '';
  const leadFinding = rawFinding && rawFinding !== lead?.title ? rawFinding : '';
  const pivotCount = lineInquiry?.turningPoints.length ?? 0;
  const saidDupesTitle = Boolean(node.said && (
    node.said === rawName || rawName.startsWith(node.said.slice(0, 28)) || node.said.startsWith(rawName.slice(0, 28))
  ));
  const compactMeta = [
    daysOf(node.start, node.end),
    pivotCount > 0 ? uiText("{0} pivots", pivotCount) : (talks.length > 1 ? plural(talks.length, 'talk') : ''),
    claims.length ? plural(claims.length, 'claim') : '',
  ].filter(Boolean);
  const hasSpark = node.steps > 0 && !item.brief;
  const sparkTotal = Math.max(1, explore.readSteps + explore.runSteps + explore.editSteps + explore.failedSteps + coord.conflicts);
  const sparkTip = uiText("{0} reads · {1} runs · {2} writes · {3} failed", explore.readSteps, explore.runSteps, explore.editSteps + coord.writes, explore.failedSteps);
  const hasExploreSignal = !node.quiet && (explore.scratchPaths.length > 0 || (explore.failedSteps > 0 && explore.runSteps >= 2));
  const hasCoordRow = coord.conflicts > 0 || coord.blockedHandoffs > 0 || coord.takeovers > 0 || hasExploreSignal || (node.failed > 0 && !hasExploreSignal);
  const replayPct = replay ? Math.min(100, Math.round((replay.lineDone / replay.lineTotal) * 100)) : 0;
  const cardStyle = {
    left: item.x,
    top: item.y,
    width: item.width,
    ...(lineHue ? { '--line-hue': lineHue } : {}),
  } as CSSProperties;
  return <div className={'graph-node lg-line' + (node.quiet ? ' quiet' : '') + (item.brief ? ' brief' : '') + (node.failed > 0 || coord.conflicts > 0 ? ' has-failed' : '') + (coord.takeovers > 0 ? ' has-takeover' : '') + (replay ? ' replay-active' : '') + (replay?.isFailed ? ' replay-bad' : '') + (replaySoft ? ' replay-soft' : '')}
    data-node={item.id} data-kind="line" style={cardStyle} data-selected={selected || undefined} data-dimmed={dimmed || undefined} data-later={later || undefined} data-live={flag ? '' : undefined}
    onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}>
    {hasIn && <span className="lg-port in" aria-hidden="true" />}
    {hasOut && <span className="lg-port out" aria-hidden="true" />}
    <button className="lg-main" aria-pressed={selected} aria-label={`${node.quiet ? uiText("Conversation") : uiText("Line of work")}: ${name}. ${compactMeta.join(', ')}`} onClick={onSelect} onDoubleClick={onToggle}>
      <span className="lg-line-eyebrow">
        {brand ? <BrandMark brand={brand} size={12} /> : <Icon name={node.terminal ? 'monitor' : 'workflow'} size={12} />}
        <span>{node.terminal ? getLanguage().t.terminal : node.quiet ? uiText("Conversation") : (node.agents?.[0] ?? uiText("Line of work"))}</span>
        {node.steps > 0 && <small>{plural(node.steps, 'step')}</small>}
      </span>
      <span className="lg-line-head"><strong className="graph-node-title" title={rawName}>{name}</strong></span>
      {lead && <span className={'lg-lead-whisper kind-' + lead.kind} title={lead.summary}>
        <i className={'lg-milestone-dot kind-' + lead.kind} aria-hidden="true" />
        <span>{lead.title}</span>
      </span>}
      {leadFinding && <span className="lg-lead-whisper kind-finding" title={leadFinding}>
        <i className="lg-milestone-dot kind-finding" aria-hidden="true" />
        <span>{leadFinding}</span>
      </span>}
      {!lead && !figure && !node.quiet && !item.brief && node.said && !saidDupesTitle && <span className="lg-said">{node.said}</span>}
      {hasSpark && <span className="lg-spark" title={sparkTip} aria-hidden="true">
        {explore.readSteps > 0 && <i className="seg-read" style={{ flexGrow: explore.readSteps / sparkTotal }} />}
        {explore.runSteps > 0 && <i className="seg-run" style={{ flexGrow: explore.runSteps / sparkTotal }} />}
        {(explore.editSteps + coord.writes) > 0 && <i className="seg-edit" style={{ flexGrow: (explore.editSteps + coord.writes) / sparkTotal }} />}
        {(explore.failedSteps + coord.conflicts) > 0 && <i className="seg-bad" style={{ flexGrow: (explore.failedSteps + coord.conflicts) / sparkTotal }} />}
      </span>}
      {flag && <span className={'lg-live' + (waiting ? ' waiting' : '')}><span className="pulse-dot" aria-hidden="true" />{waiting ? uiText("Needs your choice") : flag}</span>}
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
    {!item.brief && visibleChips.length > 0 && <div className="lg-file-chips">
      {visibleChips.map(p => {
        const base = p.split('/').at(-1) ?? p;
        const isContested = contestedSet.has(p);
        const isMade = files.made.some(f => f.path === p);
        return <button key={p} type="button" className={'lg-file-chip' + (isMade ? ' made' : ' used') + (isContested ? ' contested' : '')}
          title={uiText("Inspect {0}", p)}
          onClick={e => { e.stopPropagation(); onSelectFile?.(item.id, p); }}>
          {isContested && <i className="lg-chip-dot" aria-hidden="true" />}
          <span>{base}</span>
        </button>;
      })}
      {overflowChips > 0 && <button type="button" className="lg-file-chip more" onClick={e => { e.stopPropagation(); onToggle(); }}>+{overflowChips}</button>}
    </div>}
    {!item.brief && hasCoordRow && <div className="lg-coord-row">
      {coord.conflicts > 0 && <button type="button" className="lg-coord-chip conflict" title={uiText("Click to inspect in Swimlane")}
        onClick={e => { e.stopPropagation(); onDrillSwimlane?.(coord.latestConflictPath ?? undefined); }}>
        <span>⊗ {coord.conflicts === 1 ? uiText("1 conflict") : uiText("{0} conflicts", coord.conflicts)}{coord.retried > 0 ? ` · ↻ ${uiText("{0} retried", coord.retried)}` : ''}</span>
      </button>}
      {coord.blockedHandoffs > 0 && <button type="button" className="lg-coord-chip blocked" title={uiText("Click to inspect in Swimlane")}
        onClick={e => { e.stopPropagation(); onDrillSwimlane?.(coord.latestHandoffPath ?? undefined); }}>
        <span>✕ {uiText("Held")}</span>
      </button>}
      {coord.takeovers > 0 && <button type="button" className="lg-coord-chip takeover" title={uiText("Click to inspect in Swimlane")}
        onClick={e => { e.stopPropagation(); onDrillSwimlane?.(coord.latestHandoffPath ?? undefined); }}>
        <span>↳ {uiText("Takeover")}</span>
      </button>}
      {hasExploreSignal && <button type="button" className="lg-coord-chip explore" title={uiText("Failed or unretained runs and scratch explorations remain visible here so final deliverables never hide negative branches.")}
        onClick={e => { e.stopPropagation(); onSelect(); }}>
        <span>⚑ {[explore.scratchPaths.length ? uiText("{0} scratch", explore.scratchPaths.length) : '', explore.failedSteps ? uiText("{0} failed", explore.failedSteps) : ''].filter(Boolean).join(' · ')}</span>
      </button>}
      {!hasExploreSignal && node.failed > 0 && <button type="button" className="lg-coord-chip conflict" onClick={e => { e.stopPropagation(); onSelect(); }}>
        <span>{uiText("Step issues · {0}", node.failed)}</span>
      </button>}
    </div>}
    <div className="lg-line-foot">
      <span className="lg-line-meta">{compactMeta.map(f => <span key={f}>{f}</span>)}</span>
      <span className="lg-line-actions">
        {onDrillSwimlane && (coord.writes > 0 || coord.conflicts > 0 || coord.blockedHandoffs > 0 || coord.takeovers > 0) && (
          <button type="button" className="lg-quick-btn" title={uiText("Open in Swimlane")}
            onClick={e => { e.stopPropagation(); onDrillSwimlane(coord.latestConflictPath ?? coord.latestHandoffPath ?? undefined); }}>
            {uiText("Swimlane")}
          </button>
        )}
        <button type="button" className="lg-quick-btn" aria-expanded={false} title={uiText("Expand line on canvas")}
          onClick={e => { e.stopPropagation(); onToggle(); }}>
          {uiText("Expand")}
        </button>
      </span>
    </div>
    <button className="lg-toggle" aria-expanded={false} aria-label={(uiText("Open") + " ") + name} title={uiText("Expand line on canvas")} onClick={onToggle}><Icon name="chevron" size={14} /></button>
  </div>;
}

export function Frame({ item, viewport, node, layers, headline, hasIn, hasOut, replayActive, replaySoft, selected, dimmed, onSelect, onToggle }: { item: Item; viewport?: { x: number; width: number }; node: WorkNode; layers: WorkLayers; headline?: string | null; hasIn: boolean; hasOut: boolean; replayActive: boolean; replaySoft: boolean; selected: boolean; dimmed: boolean; flag: string | null; onSelect: () => void; onToggle: () => void }) {
  const start = viewport ? Math.max(0, viewport.x - item.x) : 0;
  const end = viewport ? Math.min(item.width, viewport.x + viewport.width - item.x) : item.width;
  const header = viewport && end > start ? { marginLeft: start, width: end - start } : undefined;
  const rawName = lineName(node);
  const displayName = cleanSessionDisplayName(rawName, node.agents?.[0]);
  return <div className={'lg-frame' + (replayActive ? ' replay-active' : '') + (replaySoft ? ' replay-soft' : '')} data-node={item.id} data-kind="frame" style={place(item)} data-selected={selected || undefined} data-dimmed={dimmed || undefined}>
    {hasIn && <span className="lg-port in" aria-hidden="true" />}
    {hasOut && <span className="lg-port out" aria-hidden="true" />}
    <div className="lg-frame-head" style={header} data-compact={header && header.width < 840 || undefined}>
      <button className="lg-toggle open" aria-expanded aria-label={(uiText("Close") + " ") + displayName} title={uiText("Collapse line")} onClick={onToggle}><Icon name="chevron" size={14} /></button>
      <button className="lg-main" aria-pressed={selected} aria-label={uiText("Line of work: {0}", displayName)} onClick={onSelect} onDoubleClick={onToggle}>
        <strong title={rawName}>{displayName}</strong>
        {headline ? <span className="lg-frame-headline" title={headline}>{headline}</span> : null}
        <span className="lg-facts">{lineFacts(layers, node).map(f => <span key={f} className={node.failed && f === uiText("Step issues · {0}", node.failed) ? 'bad' : f.startsWith('⚑ ') ? 'warn' : ''}>{f}</span>)}</span>
      </button>
    </div>
  </div>;
}

// A message, an activity or a step in the work column. A message and an activity open in place.
export function WorkRow({ item, node, milestone, selected, dimmed, later, current, flag, waiting, repeatOfParent = false, parentTitle, onSelect, onHover, onToggle }: CardProps & { node: WorkNode; milestone?: InquiryNode; current: boolean; flag: string | null; waiting: boolean; repeatOfParent?: boolean; parentTitle?: string; onToggle: () => void }) {
  const can = node.level !== 'step' && node.children.length > 0;
  const bad = node.level === 'step' ? node.failed > 0 : node.level === 'ask' && node.state === 'failed';
  const meta = node.level === 'talk' ? [node.agent, plural(node.children.length, node.terminal ? 'command' : 'message'), plural(node.steps, 'step')].filter(Boolean).join(' · ')
    : node.level === 'ask' ? [node.agent, plural(node.steps, 'step'), took(node), askEnd(node)].filter(Boolean).join(' · ')
    : node.level === 'activity' ? [plural(node.steps, 'step'), node.rounds && node.rounds > 1 ? node.rounds + ' rounds' : '', node.failed ? uiText("Step issues · {0}", node.failed) : ''].filter(Boolean).join(' · ')
    : [node.outcome && (node.outcome !== 'returned' || node.record?.tool?.startsWith('mcp.')) && node.outcome !== 'said' ? (outcomes[node.outcome] ?? node.outcome) : '', clock(node.end, true)].filter(Boolean).join(' · ');
  const cleanTitle = milestone
    ? milestone.title
    : node.level === 'activity' && node.said
      ? plainText(node.said)
      : repeatOfParent
        ? (parentTitle === 'Answered' ? uiText("Final reply") : uiText("Progress update"))
        : node.level === 'step' && node.action === 'say'
          ? plainText(node.title)
          : stepName(node);
  const fullTip = milestone
    ? `${milestone.title}\n${milestone.summary}`
    : node.level === 'ask'
      ? node.text
      : node.level === 'activity' && node.said
        ? plainText(node.said)
        : node.level === 'step' && node.action === 'say'
          ? plainText(node.record?.text ?? node.title)
          : node.said ?? node.record?.detail ?? stepName(node);
  const milestoneWhisper = milestone
    ? (milestone.metrics && milestone.metrics.length
        ? milestone.metrics.slice(0, 2).join(' · ')
        : milestone.alternative
          ? `⇄ ${milestone.alternative}`
          : milestone.summary)
    : '';
  return <div className={'graph-node lg-row level-' + node.level + (item.open ? ' open' : '') + (milestone ? ' milestone milestone-' + milestone.kind : (node.level === 'activity' && node.said ? ' narrated' : '')) + (node.kind ? ' kind-' + node.kind : '') + (node.action ? ' action-' + node.action : '')} data-node={item.id} data-kind={node.level} style={place(item)}
    data-selected={selected || undefined} data-dimmed={dimmed || undefined} data-later={later || undefined} data-current={current || undefined} data-bad={bad || undefined} data-live={flag ? '' : undefined}
    onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}>
    {flag && <Flag text={flag} waiting={waiting} />}
    {can && <button className={'lg-toggle' + (item.open ? ' open' : '')} aria-expanded={!!item.open} aria-label={(item.open ? (uiText("Close") + " ") : (uiText("Open") + " ")) + cleanTitle} title={item.open ? uiText("Close") : node.level === 'talk' ? uiText("Show its messages") : node.level === 'ask' ? uiText("Show its activities") : uiText("Show its steps")} onClick={onToggle}><Icon name="chevron" size={13} /></button>}
    <button className="lg-main" aria-pressed={selected} aria-label={`${node.person ? uiText("Notebook work") : levelLabel[node.level]}: ${cleanTitle}. ${meta}`} onClick={onSelect} onDoubleClick={can ? onToggle : undefined}>
      {milestone
        ? <span className={'lg-milestone-dot kind-' + milestone.kind} aria-hidden="true" />
        : <span className="graph-node-icon"><Icon name={workIcon(node)} size={node.level === 'step' ? 12 : 14} stroke={1.8} /></span>}
      <span className="lg-text">
        {milestone && <span className={'lg-milestone-tag kind-' + milestone.kind}>
          <span>{milestone.kind === 'decision' ? uiText("Decision") : uiText("Discovery")}</span>
          <small>{meta}</small>
        </span>}
        <strong className="lg-title" title={fullTip}>{cleanTitle}</strong>
        {milestone && milestoneWhisper && <span className="lg-milestone-whisper">{milestoneWhisper}</span>}
        {!milestone && node.level === 'activity' && node.said && <span className="lg-note">{clock(node.start, true)} · {knownWorkTitle(node.title)}</span>}
        {node.level === 'ask' && !item.open && node.answer && <span className="lg-answer">{gist(node.answer)}</span>}
      </span>
      {!milestone && <span className="lg-meta">{meta}</span>}
    </button>
  </div>;
}

export function FileCard({ item, artifact, category, holds, from, lineSteps, client, snapshot, near, selected, dimmed, later, replayHit, onSelect, onHover }: CardProps & { artifact?: GraphNode; category: FileKind; holds?: Holds; from?: string; lineSteps?: number; client: BrowserClient; snapshot: WorkspaceSnapshot; near: boolean; replayHit?: boolean }) {
  const name = item.ref.split('/').at(-1)!, folder = item.ref.includes('/') ? item.ref.split('/').slice(0, -1).join('/') : '';
  const note = item.unrecorded
    ? (lineSteps === 0 ? uiText("Cited in notes · no run recorded") : uiText("No recorded step of this line touched it"))
    : from ? (uiText("From") + " ") + from : item.existing ? uiText("Was here before; changed") : holds?.text ?? folder;
  const verCount = artifact?.versions?.length ?? 0;
  return <button className={'graph-node lg-file tone-' + (category ?? 'other') + (item.figure ? ' figure' : '') + (replayHit ? ' replay-hit' : '')} data-node={item.id} data-kind="file" style={place(item)} aria-pressed={selected} aria-label={`${fileLabel(category)}: ${item.ref}. ${note}`}
    data-dimmed={dimmed || undefined} data-later={later || undefined} data-missing={item.unrecorded || (artifact && !artifact.exists) || undefined} onClick={onSelect}
    onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}>
    <span className={'graph-node-icon lg-file-badge tone-' + (category ?? 'other')}><Icon name={fileIcon(category)} size={13} stroke={1.8} /></span>
    <span className="lg-text">
      <span className="lg-file-title-row">
        <strong className="lg-title" title={item.ref}>{name}</strong>
        {verCount > 1 && <small className="lg-file-ver">v{verCount}</small>}
      </span>
      <span className="lg-note" title={holds?.text}>{note}</span>
    </span>
    {item.figure && artifact && <CardPreview client={client} snapshot={snapshot} node={artifact} shown={near && !later} />}
  </button>;
}

export function ClaimCard({ item, claim, claimInquiry, historyHint, openInquiry, selected, dimmed, later, onSelect, onHover }: CardProps & { claim?: Claim; claimInquiry?: InquiryNode; historyHint?: string; openInquiry?: InquiryNode }) {
  if (openInquiry) {
    return <button className="graph-node lg-claim kind-open" data-node={item.id} data-kind="open" style={place(item)} aria-pressed={selected} aria-label={`${uiText("Open inquiry")}: ${openInquiry.title}`}
      data-dimmed={dimmed || undefined} data-later={later || undefined} onClick={onSelect}
      onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}>
      <span className="lg-milestone-dot kind-open" aria-hidden="true" />
      <span className="lg-text">
        <span className="lg-milestone-tag kind-open"><span>{uiText("Open inquiry")}</span></span>
        <span className="lg-claim-text" title={openInquiry.summary}>{openInquiry.title}</span>
      </span>
    </button>;
  }
  if (!claim) return null;
  const checkStatus = claim.kind === 'finding' ? claimCheckStatus(claim) : null;
  const whisper = historyHint
    || (claimInquiry?.metrics?.length ? claimInquiry.metrics.slice(0, 2).join(' · ') : '')
    || (claim.paths.length ? claim.paths.slice(0, 2).map(p => p.split('/').at(-1)).join(' · ') : '');
  const statusLabel = checkStatus ? claimCheckLabel(checkStatus) : '';
  const rightMeta = statusLabel || (claim.paths.length > 0 ? plural(claim.paths.length, 'file') : '');
  const dotClass = checkStatus ? 'check-' + checkStatus : 'kind-decision';
  const tagClass = checkStatus ? 'check-' + checkStatus : 'kind-decision';
  const scopeTip = claimCheckScopeTip(checkStatus);
  return <button className={'graph-node lg-claim kind-' + claim.kind} data-node={item.id} data-kind={claim.kind} data-check={checkStatus ?? undefined} style={place(item)} aria-pressed={selected} aria-label={`${claim.kind === 'finding' ? uiText("Finding") : uiText("Choice")}${statusLabel ? ` (${statusLabel})` : ''}: ${claim.text}`}
    title={scopeTip}
    data-dimmed={dimmed || undefined} data-later={later || undefined} data-ground={claim.ground} onClick={onSelect}
    onPointerEnter={() => onHover?.(true)} onPointerLeave={() => onHover?.(false)}>
    <span className={'lg-milestone-dot ' + dotClass} aria-hidden="true" />
    <span className="lg-text">
      <span className={'lg-milestone-tag ' + tagClass}>
        <span>{claim.kind === 'finding' ? uiText("Finding") : uiText("Choice")}</span>
        {rightMeta && <small title={scopeTip}>{rightMeta}</small>}
      </span>
      <span className="lg-claim-text" title={claim.text}>{claim.text}</span>
      {whisper && <span className="lg-claim-whisper">{whisper}</span>}
    </span>
  </button>;
}

// Format inter-line flow badge with real coordination or artifact context, sized cleanly inside its span.
function flowPillLabel(w: Wire, maxChars: number): string {
  if (w.kind !== 'flow') return w.label;
  if (w.flowKind === 'takeover') return '↳ ' + uiText("Takeover");
  const base = (p: string) => p.split('/').at(-1) ?? p;
  if (w.flowKind === 'conflict') {
    const file = w.paths?.[0] ? base(w.paths[0]) : '';
    const count = w.conflicts ?? 1;
    const suffix = ` · ⊗ ${count}`;
    if (!file) return `⊗ ${count === 1 ? uiText("1 conflict") : uiText("{0} conflicts", count)}`;
    const avail = Math.max(8, maxChars - suffix.length);
    return (file.length > avail ? file.slice(0, avail - 1) + '…' : file) + suffix;
  }
  if (!w.paths?.length) return w.label;
  const first = base(w.paths[0]!);
  const extra = w.flowKind === 'cowrite' ? ` · ${uiText("co-write")}` : (w.paths.length > 1 ? ` +${w.paths.length - 1}` : '');
  const avail = Math.max(8, maxChars - extra.length);
  const clipped = first.length > avail ? first.slice(0, avail - 1) + '…' : first;
  return clipped + extra;
}

// Evaluate a point on a cubic Bezier curve at parameter t in [0, 1].
function cubicAt(t: number, p0: number, p1: number, p2: number, p3: number): number {
  const m = 1 - t;
  return m * m * m * p0 + 3 * m * m * t * p1 + 3 * m * t * t * p2 + t * t * t * p3;
}

// The lines between what is on screen: inter-line flows (rendered behind frames) and intra-frame
// file/work/claim connections (rendered inside frames).
function wireLabel(label: string) {
  if (label === 'cited in notes' || label === 'open check') return uiText(label);
  if (getLanguage().locale !== 'zh-CN') return label;
  return label.replace(/\b(named|changed|read|edited|removed|wrote|concurrent_changed|ran|reported)\b/g,
    verb => fileAction(verb as Parameters<typeof fileAction>[0]));
}

export function Wires({ layer, muted, scene, items, on, flowing, focusing, labels, dim, later, live, onClickWire }: { layer: 'flow' | 'inner'; muted: boolean; scene: Scene; items: Map<string, Item>; on: (w: Wire) => boolean; flowing: (w: Wire) => boolean; focusing: boolean; labels: boolean; dim: (id: string) => boolean; later: (w: Wire) => boolean; live: string | null; onClickWire?: (w: Wire) => void }) {
  const subset = scene.wires.filter(w => layer === 'flow' ? w.kind === 'flow' : w.kind !== 'flow');
  if (!subset.length) return null;
  const few = subset.length <= 14;
  const arrowId = 'graph-arrow-' + layer, arrowOnId = 'graph-arrow-on-' + layer;
  const arrowConflictId = 'graph-arrow-conflict-' + layer, arrowTakeoverId = 'graph-arrow-takeover-' + layer;
  const placedText: Array<{ x: number; y: number }> = [];
  const markerFor = (w: Wire, lit: boolean) => {
    if (w.flowKind === 'conflict') return `url(#${arrowConflictId})`;
    if (w.flowKind === 'takeover') return `url(#${arrowTakeoverId})`;
    return lit ? `url(#${arrowOnId})` : `url(#${arrowId})`;
  };
  return <svg className={'graph-edges layer-' + layer + (muted ? ' muted' : '')} width={scene.width} height={scene.height} aria-hidden="true" style={{ overflow: 'visible' }}>
    <defs>
      <marker id={arrowId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 9 5 0 9z" className="arrow" /></marker>
      <marker id={arrowOnId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 9 5 0 9z" className="arrow on" /></marker>
      <marker id={arrowConflictId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 9 5 0 9z" className="arrow conflict" /></marker>
      <marker id={arrowTakeoverId} viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M0 1 9 5 0 9z" className="arrow takeover" /></marker>
    </defs>
    {subset.map((w, idx) => {
      const a = items.get(w.from), b = items.get(w.to);
      if (!a || !b || later(w)) return null;
      const below = w.kind === 'flow' && b.y >= a.y + a.height;
      const forward = !below && a.x + a.width <= b.x, back = !below && b.x + b.width <= a.x;
      const left = Math.min(a.x, b.x), right = Math.max(a.x, b.x);
      const over = w.kind === 'flow' && (forward || back) && scene.items.some(i => (i.kind === 'line' || i.kind === 'frame') && i !== a && i !== b && i.x > left && i.x < right && i.y < Math.max(a.y + a.height, b.y + b.height) && i.y + i.height > Math.min(a.y, b.y));
      const lit = on(w), activeFlow = flowing(w), off = (focusing && !lit) || dim(w.from) || dim(w.to);
      const flowClass = w.flowKind ? ' flow-' + w.flowKind : '';
      const pillText = flowPillLabel(w, over ? 28 : 24);
      const pillHint = w.flowKind === 'conflict' || w.flowKind === 'takeover' || w.flowKind === 'cowrite'
        ? uiText("Click to inspect in Swimlane")
        : uiText("Click to inspect shared file");
      const pillTitle = `${w.paths?.join('\n') || w.label}\n${pillHint}`;
      const clickable = w.kind === 'flow' && Boolean(onClickWire);
      if (over) {
        const betweenCards = scene.items.filter(i => (i.kind === 'line' || i.kind === 'frame') && i !== a && i !== b && i.x > left && i.x < right && i.y < Math.max(a.y + a.height, b.y + b.height) && i.y + i.height > Math.min(a.y, b.y));
        const minMidY = betweenCards.length ? Math.min(...betweenCards.map(c => c.y)) : Math.min(a.y, b.y);
        const maxMidBottom = betweenCards.length ? Math.max(...betweenCards.map(c => c.y + c.height)) : Math.max(a.y + a.height, b.y + b.height);
        // Route underneath when source card sits below the intervening row (e.g. Plot-Builder -> Synthesis-Takeover)
        // so its arc & pill never collide with top-row horizontal conflict wires!
        const routeUnder = a.y > minMidY + 24;
        const xa = forward ? a.x + a.width - 36 : a.x + 56, xb = forward ? b.x + 36 : b.x + b.width - 56;
        const startY = routeUnder ? a.y + a.height : a.y;
        const endY = routeUnder ? b.y + b.height + 2 : b.y - 2;
        const ctrlY = routeUnder
          ? Math.max(a.y + a.height, b.y + b.height, maxMidBottom) + 58
          : Math.min(a.y, b.y, minMidY) - (forward ? 52 : 74);
        const mx = cubicAt(0.5, xa, xa, xb, xb), my = cubicAt(0.5, startY, ctrlY, ctrlY, endY);
        const pillW = Math.min(168, Math.max(72, pillText.length * 6.5 + 18));
        return <g key={w.id} data-label={w.label} data-kind={w.kind} data-flow-kind={w.flowKind} className={'graph-edge ' + w.basis + ' wire-' + w.kind + flowClass + (lit ? ' on' : '') + (activeFlow ? ' flowing' : '') + (off ? ' off' : '')}>
          <path d={`M${xa} ${startY} C${xa} ${ctrlY} ${xb} ${ctrlY} ${xb} ${endY}`} markerEnd={markerFor(w, lit)} />
          {labels && !off && (!muted || lit) && <g className={'edge-pill' + (clickable ? ' clickable' : '')} transform={`translate(${mx}, ${my})`}
            onPointerDown={clickable ? e => e.stopPropagation() : undefined}
            onClick={clickable ? e => { e.stopPropagation(); onClickWire!(w); } : undefined}>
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
      const showRaw = labels && !off && ((w.kind === 'flow' && (!muted || lit)) || lit || (few && !focusing && w.kind !== 'rests'));
      const tPos = w.kind === 'flow' ? (idx % 2 === 0 ? 0.48 : 0.52) : (idx % 2 === 0 ? 0.44 : 0.56);
      const mx = cubicAt(tPos, x1, cx1, cx2, ex), my = cubicAt(tPos, y1, cy1, cy2, ey);
      const collides = w.kind !== 'flow' && placedText.some(p => Math.abs(p.x - mx) < 58 && Math.abs(p.y - my) < 18);
      const show = showRaw && !collides;
      if (show && w.kind !== 'flow') placedText.push({ x: mx, y: my });
      const pillW = Math.min(168, Math.max(64, pillText.length * 6.5 + 18));
      return <g key={w.id} data-label={w.label} data-kind={w.kind} data-flow-kind={w.flowKind} className={'graph-edge ' + w.basis + ' wire-' + w.kind + flowClass + (lit ? ' on' : '') + (activeFlow ? ' flowing' : '') + (off ? ' off' : '') + (live && (w.to === live || w.from === live) ? ' live' : '')}>
        <path d={d} markerEnd={markerFor(w, lit)} />
        {show && (w.kind === 'flow'
          ? <g className={'edge-pill' + (clickable ? ' clickable' : '')} transform={`translate(${mx}, ${my})`}
              onPointerDown={clickable ? e => e.stopPropagation() : undefined}
              onClick={clickable ? e => { e.stopPropagation(); onClickWire!(w); } : undefined}>
              <title>{pillTitle}</title>
              <rect x={-pillW / 2} y={-10} width={pillW} height={20} rx={10} />
              <text x={0} y={3.5} textAnchor="middle">{pillText}</text>
            </g>
          : <text x={mx} y={my - 5} textAnchor="middle">{wireLabel(w.label)}</text>)}
      </g>;
    })}
  </svg>;
}

// The whole graph in small, with the part on screen outlined. Appears briefly only while panning/zooming an oversized canvas.
export function MiniMap({ scene, view, canvas, dim, live, moves, onMove }: { scene: Scene; view: View; canvas: { current: HTMLDivElement | null }; dim: (id: string) => boolean; live: string | null; moves: number; onMove: (view: View) => void }) {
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
