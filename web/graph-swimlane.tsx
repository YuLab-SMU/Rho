import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type JSX, type RefObject } from 'react';
import type { WorkLayers } from '../src/work-layers.js';
import type { HandoffStatus, SceneSignals, WriteReceipt } from '../src/graph/coordination-store.js';
import {
  cleanSessionDisplayName,
  projectCoordinationLanes,
  type CoordinationLane,
  type CoordinationSwimlaneModel,
  type FileHandoffArc,
  type SessionEvent,
} from '../src/graph/file-sessions.js';
import { agentDisplayName, BrandMark, brandOf } from './brand-marks.js';
import { Icon } from './icons.js';
import { uiText } from './i18n/messages.js';
import { useLanguage } from './i18n/index.js';
import { clock } from './timeline-kinds.js';
import './graph-swimlane.css';

type UiMessage = Parameters<typeof uiText>[0];

export interface GraphSwimlaneProps {
  layers: WorkLayers;
  sceneSignals: SceneSignals | null;
  initialPath?: string | null;
  onRevealNode: (nodeId: string) => void;
  onOpenFile?: (path: string) => void;
  onSwitchLens?: (lens: 'swimlane' | 'lineage' | 'hotspot') => void;
}

type SwimlaneSelection =
  | { kind: 'event'; event: SessionEvent; lane: CoordinationLane }
  | { kind: 'handoff'; arc: FileHandoffArc }
  | { kind: 'lane'; lane: CoordinationLane };

interface FileFilterOption { path: string; label: string; conflicts: number; blocked: number; writes: number; sessions: number; }
interface RetryLink { id: string; conflict: SessionEvent; write: SessionEvent; }
interface HeldInterval { arc: FileHandoffArc; startMs: number; endMs: number; }
interface TrackGeom { trackWidth: number; domainStart: number; domainEnd: number; effectiveSpan: number; toX: (ms: number) => number; }
interface TelemetrySummary { sessions: number; overlapMs: number; writes: number; conflicts: number; blocked: number; takeovers: number; }
interface AxisTick { f: number; ms: number; x: number; rel: string; abs: string; }

const LANE_HEIGHT = 60;
const PAD_L = 20;
const PAD_R = 104;
const RETRY_WINDOW_MS = 15_000;
const PLAYBACK_DURATION_MS = 8000;

function isBlockedStatus(status?: HandoffStatus): boolean {
  return status === 'busy_held' || status === 'offline' || status === 'claim_expired' || status === 'failed';
}

function shortDigest(digest: string | null | undefined, slot: 'expected' | 'actual', reason?: string | null): string {
  if (digest) return digest.length > 12 ? digest.slice(0, 12) : digest;
  if (slot === 'expected') return uiText("none (new file)" as UiMessage);
  return reason === 'lock_timeout' ? uiText("Unavailable") : uiText("missing");
}

function baseName(filePath: string): string {
  const idx = filePath.lastIndexOf('/');
  return idx >= 0 ? filePath.slice(idx + 1) : filePath;
}

function formatDuration(ms: number): string {
  if (ms <= 0) return '0s';
  if (ms < 1000) return `${Math.max(1, Math.round(ms))}ms`;
  const secs = ms / 1000;
  if (secs < 60) return `${secs < 10 ? secs.toFixed(1).replace(/\.0$/, '') : Math.round(secs)}s`;
  const mins = Math.floor(secs / 60);
  const rem = Math.round(secs % 60);
  if (mins < 60) return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  return remM > 0 ? `${hrs}h ${remM}m` : `${hrs}h`;
}

function formatCount(n: number, singular: UiMessage, pluralKey: UiMessage): string {
  return uiText(n === 1 ? singular : pluralKey, n);
}

function computeOverlapMs(lanes: readonly CoordinationLane[]): number {
  const pts: Array<{ t: number; d: number }> = [];
  for (const lane of lanes) {
    if (lane.startMs <= 0 || lane.endMs < lane.startMs) continue;
    pts.push({ t: lane.startMs, d: 1 }, { t: Math.max(lane.startMs + 1, lane.endMs), d: -1 });
  }
  pts.sort((a, b) => a.t - b.t || a.d - b.d);
  let active = 0, lastT = 0, overlap = 0;
  for (const p of pts) {
    if (active >= 2 && p.t > lastT) overlap += p.t - lastT;
    active += p.d;
    lastT = p.t;
  }
  return overlap;
}

function buildFileFilterOptions(
  baseModel: CoordinationSwimlaneModel,
  sceneSignals: SceneSignals | null,
  filterPath: string | null,
): FileFilterOption[] {
  const stats = new Map<string, { conflicts: number; blocked: number; writes: number; sessions: Set<string> }>();
  const ensure = (p: string) => {
    let row = stats.get(p);
    if (!row) { row = { conflicts: 0, blocked: 0, writes: 0, sessions: new Set() }; stats.set(p, row); }
    return row;
  };
  for (const p of baseModel.contestedPaths) ensure(p);
  for (const ev of baseModel.events) {
    if (!ev.path) continue;
    const row = ensure(ev.path);
    row.sessions.add(ev.sessionId);
    if (ev.kind === 'conflict') row.conflicts++;
    else if (ev.kind === 'edit' || ev.kind === 'note') row.writes++;
  }
  for (const arc of baseModel.handoffs) {
    if (!arc.path) continue;
    const row = ensure(arc.path);
    row.sessions.add(arc.toSessionId);
    if (arc.reroutedToSessionId) row.sessions.add(arc.reroutedToSessionId);
    if (isBlockedStatus(arc.status)) row.blocked++;
  }
  for (const cf of sceneSignals?.contestedFiles ?? []) {
    const row = ensure(cf.path);
    row.conflicts = Math.max(row.conflicts, cf.conflicts);
    row.writes = Math.max(row.writes, cf.writes);
  }
  const sorted = [...stats.entries()]
    .map(([path, s]) => ({ path, label: baseName(path), conflicts: s.conflicts, blocked: s.blocked, writes: s.writes, sessions: s.sessions.size }))
    .sort((a, b) => (b.conflicts - a.conflicts) || (b.blocked - a.blocked) || (b.sessions - a.sessions) || (b.writes - a.writes) || a.path.localeCompare(b.path));
  const top = sorted.slice(0, 10);
  if (filterPath && !top.some(f => f.path === filterPath)) {
    const match = sorted.find(f => f.path === filterPath);
    if (match) top.push(match);
  }
  return top;
}

function buildTelemetry(model: CoordinationSwimlaneModel, sceneSignals: SceneSignals | null, filterPath: string | null): TelemetrySummary {
  const writes = model.lanes.reduce((sum, l) => sum + l.writes, 0);
  const conflicts = model.lanes.reduce((sum, l) => sum + l.conflicts, 0);
  const blocked = model.handoffs.filter(h => isBlockedStatus(h.status)).length;
  const takeovers = model.handoffs.filter(h => Boolean(h.reroutedToSessionId)).length;
  const computedOverlap = computeOverlapMs(model.lanes);
  const overlapMs = !filterPath && sceneSignals ? Math.max(computedOverlap, sceneSignals.concurrentOverlapMs) : computedOverlap;
  return { sessions: model.lanes.length, overlapMs, writes, conflicts, blocked, takeovers };
}

function findRetryLinks(lane: CoordinationLane): RetryLink[] {
  const links: RetryLink[] = [];
  for (let i = 0; i < lane.events.length; i++) {
    const ev = lane.events[i]!;
    if (ev.kind !== 'conflict' || !ev.path) continue;
    const recovery = lane.events.slice(i + 1).find(
      next => (next.kind === 'edit' || next.kind === 'note') && next.path === ev.path && next.at > ev.at && next.at - ev.at <= RETRY_WINDOW_MS,
    );
    if (recovery) links.push({ id: `${ev.key}->${recovery.key}`, conflict: ev, write: recovery });
  }
  return links;
}

function findHeldIntervals(lane: CoordinationLane, handoffs: readonly FileHandoffArc[], domainEnd: number, effectiveSpan: number): HeldInterval[] {
  const intervals: HeldInterval[] = [];
  for (const arc of handoffs) {
    if (arc.toSessionId !== lane.sessionId || arc.status !== 'busy_held') continue;
    const fallbackEnd = Math.min(domainEnd, arc.atMs + Math.max(effectiveSpan * 0.16, 2500));
    let endMs = arc.takeoverAtMs && arc.takeoverAtMs > arc.atMs ? arc.takeoverAtMs : fallbackEnd;
    // Stop the hatched Held / Waiting bar BEFORE any accepted write on this lane so ✓ never sits inside Waiting!
    const nextWrite = lane.events.find(e => (e.kind === 'edit' || e.kind === 'note') && e.at > arc.atMs);
    if (nextWrite && nextWrite.at < endMs) endMs = Math.max(arc.atMs, nextWrite.at - 350);
    intervals.push({ arc, startMs: arc.atMs, endMs: Math.max(arc.atMs, endMs) });
  }
  return intervals;
}

function stripRedundantBrandPrefix(display: string, agent: string): string {
  if (!agent) return display;
  const parts = display.split('·').map(p => p.trim()).filter(Boolean);
  if (parts.length >= 2 && parts[0]!.toLowerCase() === agent.toLowerCase()) {
    return parts.slice(1).join(' · ');
  }
  return display;
}

function shortAgentLabel(agent: string): string {
  const raw = agent.includes('·') ? agent.split('·')[0]!.trim() : agent.trim();
  return raw ? agentDisplayName(raw) : '';
}

function reasonText(reason?: string | null): string {
  switch (reason) {
    case 'stale_digest': return uiText("Stale digest" as UiMessage);
    case 'unsaved_buffer': return uiText("Unsaved editor buffer" as UiMessage);
    case 'exists': return uiText("File already exists" as UiMessage);
    case 'lock_timeout': return uiText("Lock timeout" as UiMessage);
    case 'accepted': return uiText("Accepted");
    default: return reason || '—';
  }
}

function handoffStatusText(status?: HandoffStatus): string {
  switch (status) {
    case 'busy_held': return uiText("Busy (held elsewhere)" as UiMessage);
    case 'offline': return uiText("Target offline" as UiMessage);
    case 'claim_expired': return uiText("Claim expired" as UiMessage);
    case 'failed': return uiText("Failed");
    case 'accepted': return uiText("Takeover accepted" as UiMessage);
    default: return status || '—';
  }
}

function findWriteReceipt(layers: WorkLayers, receiptId?: string): WriteReceipt | null {
  if (!receiptId || !layers.coordinationEvents) return null;
  for (const ev of layers.coordinationEvents) {
    if ((ev.kind === 'write-conflict' || ev.kind === 'write-accepted') && ev.id === receiptId) return ev;
  }
  return null;
}

function findMatchingArc(model: CoordinationSwimlaneModel, event: SessionEvent): FileHandoffArc | null {
  if (event.kind !== 'handoff' || !event.receiptId) return null;
  return model.handoffs.find(a => a.id === event.receiptId || a.takeoverReceiptId === event.receiptId) ?? null;
}

function resolveRealNodeId(selection: SwimlaneSelection, layers: WorkLayers): string | null {
  const isReal = (id?: string | null): id is string => Boolean(id && !id.startsWith('coord:') && layers.nodes.has(id));
  if (selection.kind === 'event') {
    if (isReal(selection.event.node?.id)) return selection.event.node!.id;
    return isReal(selection.lane.spans[0]?.id) ? selection.lane.spans[0]!.id : null;
  }
  if (selection.kind === 'lane') return isReal(selection.lane.spans[0]?.id) ? selection.lane.spans[0]!.id : null;
  return null;
}

function laneLabelById(lanes: readonly CoordinationLane[], sessionId?: string | null, agentFallback?: string | null): string {
  if (!sessionId) return agentFallback ? shortAgentLabel(agentFallback) : '—';
  const lane = lanes.find(l => l.sessionId === sessionId);
  if (lane) return cleanSessionDisplayName(lane.title, lane.agent);
  return agentFallback ? `${shortAgentLabel(agentFallback)} · ${sessionId}` : sessionId;
}

function computeHandoffVisuals(
  lanes: readonly CoordinationLane[],
  handoffs: readonly FileHandoffArc[],
  laneIndex: ReadonlyMap<string, number>,
  geom: TrackGeom,
  playheadMs: number | null,
) {
  return handoffs.map(arc => {
    const targetIdx = laneIndex.get(arc.toSessionId);
    if (targetIdx === undefined) return null;
    const blocked = isBlockedStatus(arc.status);
    const fromX = geom.toX(arc.atMs);
    const fromY = targetIdx * LANE_HEIGHT + LANE_HEIGHT / 2;
    const succIdx = arc.reroutedToSessionId ? laneIndex.get(arc.reroutedToSessionId) : undefined;
    let curve: { d: string; toX: number; toY: number; midX: number; midY: number; pillX: number; pillY: number } | null = null;
    if (succIdx !== undefined) {
      const succLane = lanes[succIdx];
      const succWrites = (succLane?.events ?? []).filter(e => (e.kind === 'edit' || e.kind === 'note') && e.at >= (arc.takeoverAtMs ?? arc.atMs) - 500);
      const laneSpan = Math.abs(succIdx - targetIdx);
      // Multi-lane takeover lands cleanly from the right onto the successor's rightmost ✓ write (zero cutting across ✓!);
      // adjacent-lane takeover lands on the successor's earliest post-takeover ✓ write cleanly from below/left!
      const chosenWrite = laneSpan >= 2 ? succWrites[succWrites.length - 1] : succWrites[0];
      const rawToX = geom.toX(chosenWrite?.at ?? arc.takeoverAtMs ?? arc.atMs);
      const toY = succIdx * LANE_HEIGHT + LANE_HEIGHT / 2;
      if (laneSpan >= 2) {
        // Orthogonal rounded right-gutter bus at trackWidth - 26 (>= 78px past 39s timeline end!)
        // Travels horizontally along Row 4 -> drops straight down far RIGHT of Row 5's ✕ -> turns cleanly into Row 8's ✓!
        const gutterX = geom.trackWidth - 26;
        const landX = rawToX + 13;
        const midY = (fromY + toY) / 2;
        const r = 16;
        const dirY = toY > fromY ? 1 : -1;
        const d = [
          `M ${fromX + 12} ${fromY}`,
          `L ${gutterX - r} ${fromY}`,
          `Q ${gutterX} ${fromY} ${gutterX} ${fromY + dirY * r}`,
          `L ${gutterX} ${toY - dirY * r}`,
          `Q ${gutterX} ${toY} ${gutterX - r} ${toY}`,
          `L ${landX} ${toY}`,
        ].join(' ');
        const pillX = Math.min(geom.trackWidth - 46, gutterX - 18);
        const pillY = midY + 14;
        curve = { d, toX: rawToX, toY, midX: gutterX, midY, pillX, pillY };
      } else {
        const goingUp = succIdx < targetIdx;
        if (goingUp) {
          const bow = 42;
          const cpx = Math.min(geom.trackWidth - 16, Math.max(fromX, rawToX) + bow);
          const midY = (fromY + toY) / 2;
          const pillX = Math.min(geom.trackWidth - 48, cpx - 6);
          curve = { d: `M ${fromX + 10} ${fromY} C ${cpx} ${fromY}, ${cpx} ${toY}, ${rawToX + 11} ${toY}`, toX: rawToX, toY, midX: cpx, midY, pillX, pillY: midY };
        } else {
          // Row 6 -> Row 7: glide right along the clear y = fromY + 19 channel (ABOVE Row 7's ↻ Retry!),
          // drop cleanly down PAST Row 7's ✓ at dropX, and enter ✓ from the right!
          const midY = (fromY + toY) / 2;
          const dropX = Math.min(geom.trackWidth - 18, rawToX + 20);
          const channelY = fromY + 18;
          const d = `M ${fromX + 9} ${fromY + 5} C ${fromX + 24} ${channelY}, ${dropX} ${channelY - 2}, ${dropX} ${midY + 6} S ${dropX} ${toY}, ${rawToX + 12} ${toY}`;
          const pillX = Math.min(geom.trackWidth - 48, dropX + 24);
          curve = { d, toX: rawToX, toY, midX: dropX, midY, pillX, pillY: midY - 2 };
        }
      }
    }
    return { arc, blocked, fromX, fromY, curve, isFuture: playheadMs !== null && arc.atMs > playheadMs };
  }).filter((item): item is NonNullable<typeof item> => item !== null);
}

function SwimlaneHeader({ options, filterPath, onFilter, telemetry }: {
  options: readonly FileFilterOption[]; filterPath: string | null; onFilter: (next: string | null) => void; telemetry: TelemetrySummary;
}) {
  const parts: Array<{ key: string; text: string; tone?: string }> = [];
  if (telemetry.sessions > 0) parts.push({ key: 'sessions', text: formatCount(telemetry.sessions, "{0} session" as UiMessage, "{0} sessions" as UiMessage), tone: 'strong' });
  if (telemetry.overlapMs > 0) parts.push({ key: 'overlap', text: uiText("{0} parallel" as UiMessage, formatDuration(telemetry.overlapMs)) });
  if (telemetry.writes > 0) parts.push({ key: 'writes', text: formatCount(telemetry.writes, "{0} write" as UiMessage, "{0} writes" as UiMessage) });
  if (telemetry.conflicts > 0) parts.push({ key: 'conflicts', text: formatCount(telemetry.conflicts, "{0} conflict" as UiMessage, "{0} conflicts"), tone: 'conflict' });
  if (telemetry.takeovers > 0) parts.push({ key: 'takeovers', text: formatCount(telemetry.takeovers, "{0} takeover" as UiMessage, "{0} takeovers" as UiMessage), tone: 'takeover' });
  else if (telemetry.blocked > 0) parts.push({ key: 'blocked', text: uiText("{0} blocked" as UiMessage, telemetry.blocked), tone: 'blocked' });

  return <header className="gsw-header">
    <div className="gsw-filter-strip" role="group" aria-label={uiText("Filter by file" as UiMessage)}>
      <button type="button" className="gsw-file-pill" aria-pressed={filterPath === null} onClick={() => onFilter(null)}>
        <span>{uiText("All files")}</span>
      </button>
      {options.map(opt => <button
        key={opt.path} type="button" className="gsw-file-pill" aria-pressed={filterPath === opt.path}
        title={opt.path} onClick={() => onFilter(filterPath === opt.path ? null : opt.path)}
      >
        {opt.conflicts > 0 && <span className="gsw-file-pill-dot conflict" aria-hidden="true" />}
        {opt.conflicts === 0 && opt.blocked > 0 && <span className="gsw-file-pill-dot blocked" aria-hidden="true" />}
        <span className="gsw-file-pill-name">{opt.label}</span>
        {opt.conflicts > 0 && <span className="gsw-file-pill-badge">· {formatCount(opt.conflicts, "{0} conflict" as UiMessage, "{0} conflicts")}</span>}
        {opt.conflicts === 0 && opt.blocked > 0 && <span className="gsw-file-pill-badge blocked">· {uiText("{0} blocked" as UiMessage, opt.blocked)}</span>}
        {opt.conflicts === 0 && opt.blocked === 0 && opt.sessions >= 2 && <span className="gsw-file-pill-badge quiet">· {formatCount(opt.sessions, "{0} session" as UiMessage, "{0} sessions" as UiMessage)}</span>}
      </button>)}
    </div>
    {parts.length > 0 && <div className="gsw-telemetry" aria-live="polite">
      {parts.map((part, idx) => <span key={part.key} className={'gsw-telemetry-item' + (part.tone ? ' ' + part.tone : '')}>
        {idx > 0 && <span className="gsw-telemetry-sep" aria-hidden="true">·</span>}<span>{part.text}</span>
      </span>)}
    </div>}
  </header>;
}

function SwimlaneLaneRail({ lanes, handoffs, heldByLane, geom, selectedLaneId, onSelectLane }: {
  lanes: readonly CoordinationLane[]; handoffs: readonly FileHandoffArc[]; heldByLane: readonly HeldInterval[][]; geom: TrackGeom;
  selectedLaneId: string | null; onSelectLane: (lane: CoordinationLane) => void;
}) {
  return <div className="gsw-rail" role="list" aria-label={uiText("Sessions")}>
    {lanes.map((lane, idx) => {
      const fullDisplay = cleanSessionDisplayName(lane.title, lane.agent);
      const brand = brandOf(lane.agent);
      const agent = shortAgentLabel(lane.agent);
      // Strip redundant leading "Codex · " / "Claude · " on Line 1 (already shown via brand icon + Line 2!) so session IDs never truncate!
      const display = stripRedundantBrandPrefix(fullDisplay, agent);
      const hasVisibleHeld = (heldByLane[idx] ?? []).some(h => {
        const x1 = geom.toX(h.startMs) + 20;
        return Math.min(geom.trackWidth - 10 - x1, geom.toX(h.endMs) - x1) >= 38;
      });
      const blockedArc = handoffs.find(h => h.toSessionId === lane.sessionId && isBlockedStatus(h.status));
      const subParts: Array<{ key: string; text: string; cls?: string }> = [];
      if (agent) subParts.push({ key: 'agent', text: agent });
      if (blockedArc) subParts.push({ key: 'blocked', text: uiText("Blocked" as UiMessage), cls: 'is-held' });
      else if (hasVisibleHeld) subParts.push({ key: 'held', text: uiText("Held" as UiMessage), cls: 'is-held' });
      if (lane.conflicts > 0) subParts.push({ key: 'conflicts', text: formatCount(lane.conflicts, "{0} conflict" as UiMessage, "{0} conflicts"), cls: 'is-conflict' });
      if (lane.writes > 0) subParts.push({ key: 'writes', text: formatCount(lane.writes, "{0} write" as UiMessage, "{0} writes" as UiMessage) });
      if (subParts.length <= 1 && lane.spans.length > 0) subParts.push({ key: 'turns', text: formatCount(lane.spans.length, "{0} turn" as UiMessage, "{0} turns") });
      return <button
        key={lane.sessionId} type="button" className="gsw-lane-head" data-hue={idx % 6}
        aria-pressed={selectedLaneId === lane.sessionId} title={lane.title} onClick={() => onSelectLane(lane)}
      >
        <span className={'gsw-lane-dot' + (lane.running ? ' running' : '')} aria-hidden="true" />
        <span className="gsw-lane-meta">
          <span className="gsw-lane-name-row">{brand && <BrandMark brand={brand} size={14} />}<span className="gsw-lane-name">{display}</span></span>
          <span className="gsw-lane-sub">
            {subParts.map((part, pIdx) => <span key={part.key} className={part.cls}>{pIdx > 0 ? ' · ' : ''}{part.text}</span>)}
          </span>
        </span>
      </button>;
    })}
  </div>;
}

function SwimlaneHandoffOverlay({ lanes, handoffs, laneIndex, geom, totalHeight, playheadMs, selectedArcId, onSelectArc }: {
  lanes: readonly CoordinationLane[]; handoffs: readonly FileHandoffArc[]; laneIndex: ReadonlyMap<string, number>; geom: TrackGeom;
  totalHeight: number; playheadMs: number | null; selectedArcId: string | null; onSelectArc: (arc: FileHandoffArc) => void;
}) {
  const items = computeHandoffVisuals(lanes, handoffs, laneIndex, geom, playheadMs);
  if (items.length === 0) return null;
  return <>
    <svg className="gsw-handoff-svg" width={geom.trackWidth} height={totalHeight} aria-hidden="true">
      <defs>
        <marker id="gsw-arrow-emerald" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
          <path d="M 1 1.5 L 8.5 5 L 1 8.5 z" fill="var(--color-verified)" />
        </marker>
      </defs>
      {items.map(({ arc, blocked, curve, isFuture }) => curve && <path
        key={arc.id + ':curve'} d={curve.d} markerEnd="url(#gsw-arrow-emerald)"
        className={'gsw-handoff-curve' + (blocked ? '' : ' direct') + (selectedArcId === arc.id ? ' selected' : '') + (isFuture ? ' future' : '')}
      />)}
    </svg>
    <div className="gsw-handoff-layer">
      {items.map(({ arc, blocked, fromX, fromY, curve, isFuture }) => {
        const selected = selectedArcId === arc.id;
        const futureCls = isFuture ? ' future' : '';
        const targetLane = arc.reroutedToSessionId ? lanes.find(l => l.sessionId === arc.reroutedToSessionId) : null;
        const targetLaneIdx = arc.reroutedToSessionId ? laneIndex.get(arc.reroutedToSessionId) : undefined;
        const targetHasEventNearby = Boolean(curve && targetLane && targetLane.events.some(e => e.kind !== 'handoff' && Math.abs(geom.toX(e.at) - curve.toX) < 58));
        return <span key={arc.id} style={{ display: 'contents' }}>
          {blocked && <button
            type="button" className={'gsw-cap gsw-cap-blocked' + futureCls} style={{ left: fromX, top: fromY }}
            data-coord-event={arc.id} aria-pressed={selected} aria-label={uiText("Handoff blocked" as UiMessage)}
            title={arc.reason ?? uiText("Handoff blocked" as UiMessage)} onClick={() => onSelectArc(arc)}
          >✕</button>}
          {curve && <>
            {!targetHasEventNearby && targetLaneIdx !== undefined && <button
              type="button" className={'gsw-cap gsw-cap-takeover-arrived' + futureCls}
              style={{ left: curve.toX, top: targetLaneIdx * LANE_HEIGHT + LANE_HEIGHT / 2 }}
              aria-pressed={selected} aria-label={uiText("Takeover accepted" as UiMessage)}
              title={uiText("Takeover accepted" as UiMessage)} onClick={() => onSelectArc(arc)}
            >↳</button>}
            <button
              type="button" className={'gsw-cap gsw-cap-takeover-pill' + futureCls} style={{ left: curve.pillX, top: curve.pillY }}
              aria-pressed={selected} onClick={() => onSelectArc(arc)}
            >↳ {uiText("Takeover" as UiMessage)}</button>
          </>}
        </span>;
      })}
    </div>
  </>;
}

const SwimlaneEventButton = memo(function SwimlaneEventButton({ ev, lane, x, cy, nudgeY, futureCls, selected, conflictText, handoffs, onSelectEvent, onSelectArc }: {
  ev: SessionEvent; lane: CoordinationLane; x: number; cy: number; nudgeY: number; futureCls: string;
  selected: boolean; conflictText: string; handoffs: readonly FileHandoffArc[];
  onSelectEvent: (event: SessionEvent, lane: CoordinationLane) => void; onSelectArc: (arc: FileHandoffArc) => void;
}) {
  const tip = `${clock(ev.at, true)} · ${ev.label}${ev.path ? ' · ' + ev.path : ''}`;
  if (ev.kind === 'conflict') {
    return <button
      type="button" className={'gsw-cap gsw-cap-conflict' + futureCls} style={{ left: x, top: cy }}
      data-coord-event={ev.key} data-coord-kind="conflict" aria-pressed={selected} title={tip} onClick={() => onSelectEvent(ev, lane)}
    ><span>⊗</span>{conflictText && <span>{conflictText}</span>}</button>;
  }
  if (ev.kind === 'edit' || (ev.kind === 'note' && ev.touch?.makes)) {
    return <button
      type="button" className={'gsw-cap gsw-cap-write' + futureCls} style={{ left: x, top: cy + nudgeY }}
      data-coord-event={ev.key} data-coord-kind="write" aria-pressed={selected} aria-label={tip} title={tip} onClick={() => onSelectEvent(ev, lane)}
    >✓</button>;
  }
  if (ev.kind === 'failed') {
    return <button
      type="button" className={'gsw-cap gsw-cap-failed' + futureCls} style={{ left: x, top: cy + nudgeY }}
      data-coord-event={ev.key} data-coord-kind="failed" aria-pressed={selected} aria-label={tip} title={tip} onClick={() => onSelectEvent(ev, lane)}
    >!</button>;
  }
  if (ev.kind === 'handoff') {
    const arc = handoffs.find(a => a.id === ev.receiptId);
    const blocked = isBlockedStatus(ev.handoffStatus);
    return <button
      type="button" className={'gsw-cap ' + (blocked ? 'gsw-cap-blocked' : 'gsw-cap-takeover-dot') + futureCls}
      style={{ left: x, top: cy }} data-coord-event={ev.key} data-coord-kind="handoff" aria-pressed={selected} title={tip}
      onClick={() => arc ? onSelectArc(arc) : onSelectEvent(ev, lane)}
    >{blocked ? '✕' : null}</button>;
  }
  return <button
    type="button" className={'gsw-cap gsw-cap-quiet' + futureCls} style={{ left: x, top: cy + nudgeY }}
    data-coord-event={ev.key} data-coord-kind="read" aria-pressed={selected} aria-label={tip} title={tip} onClick={() => onSelectEvent(ev, lane)}
  />;
});

function SwimlaneTrackCapsules({
  lanes, handoffs, arcReceiptIds, retriesByLane, heldByLane, geom, playheadMs, selectedEventKey, onSelectEvent, onSelectArc,
}: {
  lanes: readonly CoordinationLane[]; handoffs: readonly FileHandoffArc[]; arcReceiptIds: ReadonlySet<string>;
  retriesByLane: readonly RetryLink[][]; heldByLane: readonly HeldInterval[][]; geom: TrackGeom;
  playheadMs: number | null; selectedEventKey: string | null;
  onSelectEvent: (event: SessionEvent, lane: CoordinationLane) => void; onSelectArc: (arc: FileHandoffArc) => void;
}) {
  const wide = geom.trackWidth >= 420;
  const conflictLabel = wide ? uiText("Conflict") : '';
  return <div className="gsw-overlay">
    {lanes.map((lane, laneIdx) => {
      const cy = laneIdx * LANE_HEIGHT + LANE_HEIGHT / 2;
      const visible = lane.events.filter(ev => !(ev.kind === 'handoff' && ev.receiptId && arcReceiptIds.has(ev.receiptId)));
      const conflictXs = visible.filter(e => e.kind === 'conflict').map(e => geom.toX(e.at));
      const blockedXs = handoffs
        .filter(h => h.toSessionId === lane.sessionId && isBlockedStatus(h.status))
        .map(h => geom.toX(h.atMs));
      const heldXs = (heldByLane[laneIdx] ?? []).map(h => geom.toX(h.startMs));
      return <span key={lane.sessionId} data-hue={laneIdx % 6} style={{ display: 'contents' }}>
        {(heldByLane[laneIdx] ?? []).map(h => {
          const x1 = geom.toX(h.startMs) + 20;
          const w = Math.min(geom.trackWidth - 10 - x1, geom.toX(h.endMs) - x1);
          // Crisp 10px clearance above the hatched Held bar (never clips the top border!)
          return w >= 42 ? <span key={h.arc.id + ':hl'} className="gsw-held-label" style={{ left: x1 + w / 2, top: cy - 21 }}>{uiText("Held" as UiMessage)}</span> : null;
        })}
        {(retriesByLane[laneIdx] ?? []).map(link => {
          const x1 = geom.toX(link.conflict.at), x2 = geom.toX(link.write.at);
          // Always keep Retry cleanly ABOVE its Conflict capsule so neighboring rows' Retry pills NEVER collide across lane borders!
          const nearBlockedRight = blockedXs.some(bx => bx >= x1 && bx - x1 < 46);
          const anchorX = nearBlockedRight ? Math.max(46, x1 - 44) : x1;
          const pillX = Math.max(36, Math.min(geom.trackWidth - 40, x2 - anchorX < 52 ? anchorX : (anchorX + x2) / 2));
          const pillY = cy - 20.5;
          return <button
            key={link.id + ':pill'} type="button" style={{ left: pillX, top: pillY }}
            data-coord-event={link.write.key} data-coord-kind="retry"
            className={'gsw-cap gsw-cap-retry' + (playheadMs !== null && link.write.at > playheadMs ? ' future' : '')}
            title={uiText("Recovered via retry" as UiMessage)} onClick={() => onSelectEvent(link.write, lane)}
          >{`↻ ${uiText("Retry")}`}</button>;
        })}
        {visible.map((ev, eIdx) => {
          // Hide redundant tiny green checkmark when it is already represented by a nearby Retry pill
          const isCoveredRetry = (retriesByLane[laneIdx] ?? []).some(r => r.write.key === ev.key && Math.abs(geom.toX(r.write.at) - geom.toX(r.conflict.at)) < 48);
          if (isCoveredRetry) return null;
          const x = geom.toX(ev.at);
          const prevX = eIdx > 0 ? geom.toX(visible[eIdx - 1]!.at) : -999;
          // Keep ✓ writes cleanly on the lane centerline even inside a hatched Held span (no floating off-axis checkmarks!)
          const nudgeY = ev.kind !== 'conflict' && Math.abs(x - prevX) < 14 ? (eIdx % 2 === 0 ? -6 : 6) : 0;
          // When a Conflict sits right before a Blocked ✕, shift Conflict cleanly left (-44px) so BOTH
          // the full labeled `⊗ Conflict` pill AND the amber `✕` badge sit side-by-side without crowding!
          const nearBlockedRight = ev.kind === 'conflict' && blockedXs.some(bx => bx >= x && bx - x < 46);
          const drawX = nearBlockedRight ? Math.max(46, x - 44) : x;
          const crowded = ev.kind === 'conflict' && conflictXs.some(cx => cx !== x && Math.abs(cx - x) < 76);
          return <SwimlaneEventButton
            key={ev.key} ev={ev} lane={lane} x={drawX} cy={cy} nudgeY={nudgeY}
            futureCls={playheadMs !== null && ev.at > playheadMs ? ' future' : ''}
            selected={selectedEventKey === ev.key} conflictText={ev.kind === 'conflict' && !crowded ? conflictLabel : ''}
            handoffs={handoffs} onSelectEvent={onSelectEvent} onSelectArc={onSelectArc}
          />;
        })}
      </span>;
    })}
  </div>;
}

function SwimlaneSvgLayer({ lanes, handoffs, ticks, heldByLane, retriesByLane, geom, totalHeight, playheadMs, selectedLaneId, onSelectArc }: {
  lanes: readonly CoordinationLane[]; handoffs: readonly FileHandoffArc[]; ticks: readonly AxisTick[]; heldByLane: readonly HeldInterval[][];
  retriesByLane: readonly RetryLink[][]; geom: TrackGeom; totalHeight: number;
  playheadMs: number | null; selectedLaneId: string | null; onSelectArc: (arc: FileHandoffArc) => void;
}) {
  return <svg className="gsw-svg" width={geom.trackWidth} height={totalHeight} aria-hidden="true">
    <defs>
      <pattern id="gsw-hatch" width="8" height="8" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="8" height="8" fill="var(--gsw-hatch-bg)" />
        <line x1="0" y1="0" x2="0" y2="8" stroke="var(--gsw-hatch-stroke)" strokeWidth="2.2" />
      </pattern>
      <linearGradient id="gsw-retry-grad" x1="0%" y1="0%" x2="100%" y2="0%">
        <stop offset="0%" stopColor="var(--color-amber)" />
        <stop offset="100%" stopColor="var(--color-verified)" />
      </linearGradient>
    </defs>
    {ticks.map(tk => <line key={tk.f} className="gsw-gridline" x1={tk.x} y1={0} x2={tk.x} y2={totalHeight} />)}
    {lanes.map((lane, idx) => {
      const y0 = idx * LANE_HEIGHT, cy = y0 + LANE_HEIGHT / 2;
      return <g key={lane.sessionId} data-hue={idx % 6}>
        <rect className={'gsw-row-band' + (selectedLaneId === lane.sessionId ? ' active' : '')} x={0} y={y0} width={geom.trackWidth} height={LANE_HEIGHT} />
        <line className="gsw-row-rule" x1={0} y1={y0 + LANE_HEIGHT} x2={geom.trackWidth} y2={y0 + LANE_HEIGHT} />
        {lane.spans.map(sp => {
          const x1 = geom.toX(sp.startMs), w = Math.max(10, geom.toX(sp.endMs) - x1);
          const cls = 'gsw-span-bar' + (sp.running ? ' running' : '') + (playheadMs !== null && sp.startMs > playheadMs ? ' future' : '');
          return <rect key={sp.id} className={cls} x={x1} y={cy - 9} width={w} height={18} rx={7} />;
        })}
        {(heldByLane[idx] ?? []).map(h => {
          const x1 = geom.toX(h.startMs) + 20;
          const w = Math.min(geom.trackWidth - 10 - x1, geom.toX(h.endMs) - x1);
          // Skip tiny unreadable edge slivers (< 38px) — the ✕ blocked badge already signals the refusal!
          if (w < 38) return null;
          const cls = 'gsw-held-bar' + (playheadMs !== null && h.startMs > playheadMs ? ' future' : '');
          return <rect key={h.arc.id + ':held'} className={cls} x={x1} y={cy - 10} width={w} height={20} rx={6} onClick={() => onSelectArc(h.arc)} />;
        })}
        {(retriesByLane[idx] ?? []).map(link => {
          const x1 = geom.toX(link.conflict.at), x2 = geom.toX(link.write.at);
          // Skip drawing the curved retry dashed line when a Blocked ✕ sits in between (avoids crossing ✕!)
          const hasBlockedBetween = handoffs.some(h => h.toSessionId === lane.sessionId && isBlockedStatus(h.status) && Math.abs(geom.toX(h.atMs) - x1) < 46);
          if (x2 - x1 < 48 || hasBlockedBetween) return null;
          const cls = 'gsw-retry-arc' + (playheadMs !== null && link.write.at > playheadMs ? ' future' : '');
          return <path key={link.id} className={cls} d={`M ${x1} ${cy - 10} Q ${(x1 + x2) / 2} ${cy - 27} ${x2} ${cy - 10}`} />;
        })}
      </g>;
    })}
  </svg>;
}

const SwimlaneCanvas = memo(function SwimlaneCanvas({ model, geom, tracksRef, playheadMs, selection, onSelectLane, onSelectEvent, onSelectArc }: {
  model: CoordinationSwimlaneModel; geom: TrackGeom; tracksRef: RefObject<HTMLDivElement | null>;
  playheadMs: number | null; selection: SwimlaneSelection | null;
  onSelectLane: (lane: CoordinationLane) => void;
  onSelectEvent: (event: SessionEvent, lane: CoordinationLane) => void;
  onSelectArc: (arc: FileHandoffArc) => void;
}) {
  useLanguage();
  const { lanes, handoffs } = model;
  const totalHeight = Math.max(LANE_HEIGHT, lanes.length * LANE_HEIGHT);
  const ticks = useMemo<AxisTick[]>(() => {
    const fracs = geom.trackWidth < 240 ? [0, 1] : geom.trackWidth < 380 ? [0, 0.5, 1] : [0, 0.25, 0.5, 0.75, 1];
    return fracs.map(f => {
      const ms = geom.domainStart + geom.effectiveSpan * f;
      return { f, ms, x: geom.toX(ms), rel: f === 0 ? '0s' : formatDuration(ms - geom.domainStart), abs: clock(ms, true) };
    });
  }, [geom]);
  const laneIndex = useMemo(() => new Map(lanes.map((l, i) => [l.sessionId, i])), [lanes]);
  const arcReceiptIds = useMemo(
    () => new Set(handoffs.flatMap(a => [a.id, a.takeoverReceiptId].filter((x): x is string => Boolean(x)))),
    [handoffs],
  );
  const retriesByLane = useMemo(() => lanes.map(findRetryLinks), [lanes]);
  const heldByLane = useMemo(
    () => lanes.map(l => findHeldIntervals(l, handoffs, geom.domainEnd, geom.effectiveSpan)),
    [lanes, handoffs, geom.domainEnd, geom.effectiveSpan],
  );
  const selectedLaneId = selection?.kind === 'lane' ? selection.lane.sessionId : null;
  const selectedEventKey = selection?.kind === 'event' ? selection.event.key : null;
  const selectedArcId = selection?.kind === 'handoff' ? selection.arc.id : null;
  const playheadX = playheadMs !== null ? geom.toX(playheadMs) : null;

  return <div className="gsw-scroll">
    <div className="gsw-axis-row">
      <div className="gsw-axis-corner">{uiText("Sessions")}</div>
      <div className="gsw-axis-ticks" aria-hidden="true">
        {ticks.map((tk, i) => <div key={tk.f} className={'gsw-tick' + (i === 0 ? ' first' : i === ticks.length - 1 ? ' last' : '')} style={{ left: tk.x }}>
          <span className="gsw-tick-rel">{tk.rel}</span><span className="gsw-tick-abs">{tk.abs}</span>
        </div>)}
      </div>
    </div>
    <div className="gsw-lanes-grid">
      <SwimlaneLaneRail lanes={lanes} handoffs={handoffs} heldByLane={heldByLane} geom={geom} selectedLaneId={selectedLaneId} onSelectLane={onSelectLane} />
      <div className="gsw-tracks" ref={tracksRef} style={{ height: totalHeight }}>
        <SwimlaneSvgLayer lanes={lanes} handoffs={handoffs} ticks={ticks} heldByLane={heldByLane} retriesByLane={retriesByLane} geom={geom} totalHeight={totalHeight} playheadMs={playheadMs} selectedLaneId={selectedLaneId} onSelectArc={onSelectArc} />
        <SwimlaneTrackCapsules lanes={lanes} handoffs={handoffs} arcReceiptIds={arcReceiptIds} retriesByLane={retriesByLane} heldByLane={heldByLane} geom={geom} playheadMs={playheadMs} selectedEventKey={selectedEventKey} onSelectEvent={onSelectEvent} onSelectArc={onSelectArc} />
        <SwimlaneHandoffOverlay lanes={lanes} handoffs={handoffs} laneIndex={laneIndex} geom={geom} totalHeight={totalHeight} playheadMs={playheadMs} selectedArcId={selectedArcId} onSelectArc={onSelectArc} />
        {playheadX !== null && playheadMs !== null && <div className="gsw-playhead-overlay" aria-hidden="true">
          <svg className="gsw-playhead-svg" width={geom.trackWidth} height={totalHeight}>
            <line className="gsw-playhead-line" x1={playheadX} y1={0} x2={playheadX} y2={totalHeight} />
          </svg>
          <span className="gsw-playhead-badge" style={{ left: playheadX }}>+{formatDuration(playheadMs - geom.domainStart)}</span>
        </div>}
      </div>
    </div>
  </div>;
});

function EventInspectorBody({ event, lane, layers, model, domainStart, onSelectEvent }: {
  event: SessionEvent; lane: CoordinationLane; layers: WorkLayers; model: CoordinationSwimlaneModel;
  domainStart: number; onSelectEvent: (event: SessionEvent, lane: CoordinationLane) => void;
}) {
  const matchedArc = findMatchingArc(model, event);
  if (matchedArc) return <HandoffInspectorBody arc={matchedArc} lanes={model.lanes} domainStart={domainStart} />;
  const receipt = findWriteReceipt(layers, event.receiptId);
  const actor = cleanSessionDisplayName(lane.title, lane.agent);
  const brand = brandOf(lane.agent);
  const showDigests = event.kind === 'conflict' || event.expectedDigest !== undefined || event.actualDigest !== undefined || Boolean(receipt);
  const expectedDigest = event.expectedDigest ?? receipt?.expectedDigest ?? null;
  const actualDigest = event.actualDigest ?? receipt?.newDigest ?? receipt?.actualDigest ?? null;
  const reason = event.reason ?? receipt?.reason ?? null;
  const retry = event.kind === 'conflict' ? findRetryLinks(lane).find(r => r.conflict.key === event.key) : undefined;

  const isLongCommand = event.label.length > 64 && /^Ran\s+/i.test(event.label);
  const heading = isLongCommand ? uiText("Recorded step" as UiMessage) : event.label;

  return <>
    <h3 className="gsw-drawer-title">{heading}</h3>
    {isLongCommand && <pre className="gsw-cmd-pre">{event.label}</pre>}
    <dl className="gsw-drawer-kv">
      <dt>{uiText("Time")}</dt><dd>{clock(event.at, true)} · +{formatDuration(event.at - domainStart)}</dd>
      <dt>{uiText("Actor" as UiMessage)}</dt>
      <dd className="gsw-actor-inline">{brand && <BrandMark brand={brand} size={14} />}<span>{actor}</span></dd>
      {event.path && <><dt>{uiText("File")}</dt><dd><span className="gsw-path-chip">{event.path}</span></dd></>}
      {receipt?.lastWriter && <><dt>{uiText("Last writer" as UiMessage)}</dt><dd>{receipt.lastWriter}</dd></>}
      {reason && <><dt>{uiText("Reason" as UiMessage)}</dt><dd>{reasonText(reason)}</dd></>}
    </dl>
    {showDigests && <div className="gsw-digest-box">
      <h4>{uiText("Digest diff" as UiMessage)}</h4>
      <div className="gsw-digest-row">
        <span>{uiText("Expected" as UiMessage)}</span>
        <code className={'gsw-digest-code' + (event.kind === 'conflict' ? ' expected' : '')} title={expectedDigest ?? ''}>
          {shortDigest(expectedDigest, 'expected', reason)}
        </code>
      </div>
      <div className="gsw-digest-row">
        <span>{event.kind === 'conflict' ? uiText("Actual") : uiText("New digest" as UiMessage)}</span>
        <code className={'gsw-digest-code' + (event.kind === 'conflict' ? ' actual' : '')} title={actualDigest ?? ''}>
          {shortDigest(actualDigest, 'actual', reason)}
        </code>
      </div>
    </div>}
    {retry && <div className="gsw-retry-callout">
      <span>↻ {uiText("Recovered via retry" as UiMessage)} (+{formatDuration(retry.write.at - event.at)})</span>
      <button type="button" className="small-button" onClick={() => onSelectEvent(retry.write, lane)}>{uiText("View retry write" as UiMessage)}</button>
    </div>}
  </>;
}

function HandoffInspectorBody({ arc, lanes, domainStart }: {
  arc: FileHandoffArc; lanes: readonly CoordinationLane[]; domainStart: number;
}) {
  const blocked = isBlockedStatus(arc.status);
  const targetLabel = laneLabelById(lanes, arc.toSessionId, arc.targetAgent);
  const targetBrand = brandOf(arc.targetAgent);
  const takerLabel = arc.reroutedToSessionId ? laneLabelById(lanes, arc.reroutedToSessionId, arc.reroutedToAgent) : null;
  const takerBrand = arc.reroutedToAgent ? brandOf(arc.reroutedToAgent) : null;
  return <>
    <h3 className="gsw-drawer-title">
      {blocked ? uiText("Handoff blocked" as UiMessage) : uiText("Takeover accepted" as UiMessage)} · {targetLabel}
    </h3>
    <dl className="gsw-drawer-kv">
      <dt>{uiText("Time")}</dt><dd>{clock(arc.atMs, true)} · +{formatDuration(arc.atMs - domainStart)}</dd>
      <dt>{uiText("Target" as UiMessage)}</dt>
      <dd className="gsw-actor-inline">{targetBrand && <BrandMark brand={targetBrand} size={14} />}<span>{targetLabel}</span></dd>
      {arc.heldBy && <><dt>{uiText("Held by" as UiMessage)}</dt><dd>{arc.heldBy}</dd></>}
      <dt>{uiText("Reason" as UiMessage)}</dt><dd>{arc.reason || handoffStatusText(arc.status)}</dd>
      {takerLabel && <>
        <dt>{uiText("Taken over by" as UiMessage)}</dt>
        <dd className="gsw-actor-inline">
          {takerBrand && <BrandMark brand={takerBrand} size={14} />}
          <span>{takerLabel}{arc.takeoverAtMs ? ` · ${clock(arc.takeoverAtMs, true)}` : ''}</span>
        </dd>
      </>}
      {arc.path && <><dt>{uiText("File")}</dt><dd><span className="gsw-path-chip">{arc.path}</span></dd></>}
    </dl>
    {arc.noteText && <div className="gsw-drawer-section">
      <h4>{uiText("Note text" as UiMessage)}</h4>
      <blockquote className="gsw-note-quote">{arc.noteText}</blockquote>
    </div>}
  </>;
}

function LaneInspectorBody({ lane, onFilterFile, onSelectEvent }: {
  lane: CoordinationLane; onFilterFile: (path: string) => void; onSelectEvent: (event: SessionEvent, lane: CoordinationLane) => void;
}) {
  const display = cleanSessionDisplayName(lane.title, lane.agent);
  const brand = brandOf(lane.agent);
  const notable = lane.events.filter(e => e.kind === 'conflict' || e.kind === 'edit' || e.kind === 'note' || e.kind === 'failed' || e.kind === 'handoff').slice(-8);
  return <>
    <h3 className="gsw-drawer-title">{display}</h3>
    <dl className="gsw-drawer-kv">
      <dt>{uiText("Actor" as UiMessage)}</dt>
      <dd className="gsw-actor-inline">{brand && <BrandMark brand={brand} size={14} />}<span>{shortAgentLabel(lane.agent) || lane.sessionId}</span></dd>
      {lane.startMs > 0 && <><dt>{uiText("Span")}</dt><dd>{clock(lane.startMs, true)} – {clock(lane.endMs, true)} ({formatDuration(lane.endMs - lane.startMs)})</dd></>}
    </dl>
    {lane.files.length > 0 && <div className="gsw-drawer-section">
      <h4>{uiText("Files touched")}</h4>
      <ul className="gsw-drawer-list">
        {lane.files.map(p => <li key={p}><button type="button" onClick={() => onFilterFile(p)}><code>{p}</code><Icon name="chevron" size={13} /></button></li>)}
      </ul>
    </div>}
    {notable.length > 0 && <div className="gsw-drawer-section">
      <h4>{uiText("Recent events" as UiMessage)}</h4>
      <ul className="gsw-drawer-list">
        {notable.map(ev => <li key={ev.key}><button type="button" onClick={() => onSelectEvent(ev, lane)}><span>{clock(ev.at, true)} · {ev.label}</span><Icon name="chevron" size={13} /></button></li>)}
      </ul>
    </div>}
  </>;
}

function inspectorStatus(selection: SwimlaneSelection): { tone: string; label: string } {
  if (selection.kind === 'handoff') {
    const blocked = isBlockedStatus(selection.arc.status);
    return blocked ? { tone: 'blocked', label: uiText("Handoff blocked" as UiMessage) } : { tone: 'takeover', label: uiText("Takeover accepted" as UiMessage) };
  }
  if (selection.kind === 'lane') return { tone: 'session', label: uiText("Agent session") };
  const k = selection.event.kind;
  if (k === 'conflict') return { tone: 'conflict', label: uiText("Version conflict" as UiMessage) };
  if (k === 'edit' || k === 'note') return { tone: 'write', label: uiText("Write accepted" as UiMessage) };
  if (k === 'failed') return { tone: 'failed', label: uiText("Step failed" as UiMessage) };
  if (k === 'handoff') {
    const blocked = isBlockedStatus(selection.event.handoffStatus);
    return blocked ? { tone: 'blocked', label: uiText("Handoff blocked" as UiMessage) } : { tone: 'takeover', label: uiText("Takeover accepted" as UiMessage) };
  }
  return { tone: 'step', label: uiText("Recorded step" as UiMessage) };
}

function SwimlaneInspector({ selection, layers, model, domainStart, onClose, onRevealNode, onOpenFile, onFilterFile, onSelectEvent }: {
  selection: SwimlaneSelection; layers: WorkLayers; model: CoordinationSwimlaneModel; domainStart: number;
  onClose: () => void; onRevealNode: (nodeId: string) => void; onOpenFile?: (path: string) => void;
  onFilterFile: (path: string) => void; onSelectEvent: (event: SessionEvent, lane: CoordinationLane) => void;
}) {
  const realNodeId = resolveRealNodeId(selection, layers);
  const filePath = selection.kind === 'event' ? selection.event.path ?? null
    : selection.kind === 'handoff' ? selection.arc.path : selection.lane.files[0] ?? null;
  const status = inspectorStatus(selection);
  return <aside className="gsw-drawer" aria-label={status.label}>
    <div className="gsw-drawer-head">
      <span className={'gsw-status-pill ' + status.tone}>{status.label}</span>
      <button type="button" className="icon-button" aria-label={uiText("Close details")} onClick={onClose}><Icon name="close" size={16} /></button>
    </div>
    <div className="gsw-drawer-body">
      {selection.kind === 'event' && <EventInspectorBody event={selection.event} lane={selection.lane} layers={layers} model={model} domainStart={domainStart} onSelectEvent={onSelectEvent} />}
      {selection.kind === 'handoff' && <HandoffInspectorBody arc={selection.arc} lanes={model.lanes} domainStart={domainStart} />}
      {selection.kind === 'lane' && <LaneInspectorBody lane={selection.lane} onFilterFile={onFilterFile} onSelectEvent={onSelectEvent} />}
    </div>
    {(realNodeId || (onOpenFile && filePath)) && <div className="gsw-drawer-foot">
      {realNodeId && <button type="button" className="small-button primary" onClick={() => onRevealNode(realNodeId)}>
        <Icon name="workflow" size={14} /><span>{uiText("Locate in Flow" as UiMessage)}</span>
      </button>}
      {onOpenFile && filePath && <button type="button" className="small-button" onClick={() => onOpenFile(filePath)}>
        <Icon name="file" size={14} /><span>{uiText("Open file")}</span>
      </button>}
    </div>}
  </aside>;
}

function SwimlaneFooter({ playing, speed, playheadMs, domainStart, domainEnd, effectiveSpan, hasSpans, hasBlocked, hasHeld, hasRetries, onTogglePlay, onToggleSpeed, onScrub }: {
  playing: boolean; speed: 1 | 2; playheadMs: number | null; domainStart: number; domainEnd: number; effectiveSpan: number;
  hasSpans: boolean; hasBlocked: boolean; hasHeld: boolean; hasRetries: boolean;
  onTogglePlay: () => void; onToggleSpeed: () => void; onScrub: (ms: number | null) => void;
}) {
  const ratio = playheadMs === null ? 1 : Math.max(0, Math.min(1, (playheadMs - domainStart) / effectiveSpan));
  const timeLabel = playheadMs === null ? (domainEnd > domainStart ? formatDuration(domainEnd - domainStart) : uiText("Live")) : clock(playheadMs, true);
  return <footer className="gsw-footer">
    <div className="gsw-transport">
      <button type="button" className="gsw-play-btn" onClick={onTogglePlay} aria-label={playing ? uiText("Pause") : uiText("Play" as UiMessage)}>
        <Icon name={playing ? 'pause' : 'run'} size={13} /><span>{playing ? uiText("Pause") : uiText("Play" as UiMessage)}</span>
      </button>
      <button type="button" className="gsw-speed-btn" aria-pressed={speed === 2} aria-label={uiText("Playback speed" as UiMessage)} onClick={onToggleSpeed}>{speed}x</button>
      <input
        type="range" className="gsw-scrubber" min={0} max={1000} value={Math.round(ratio * 1000)}
        aria-label={uiText("Timeline scrubber" as UiMessage)}
        onChange={e => { const v = Number(e.target.value); onScrub(v >= 1000 ? null : domainStart + (v / 1000) * effectiveSpan); }}
      />
      <span className="gsw-scrubber-time">{timeLabel}</span>
    </div>
    <div className="gsw-legend" aria-hidden="true">
      {hasSpans && <span className="gsw-legend-item"><span className="gsw-swatch gsw-swatch-activity" />{uiText("Activity")}</span>}
      <span className="gsw-legend-item"><span className="gsw-swatch gsw-swatch-write">✓</span>{uiText("Write")}</span>
      <span className="gsw-legend-item"><span className="gsw-swatch gsw-swatch-conflict">⊗</span>{uiText("Conflict")}</span>
      {hasRetries && <span className="gsw-legend-item"><span className="gsw-swatch gsw-swatch-retry">↻</span>{uiText("Retry")}</span>}
      {hasBlocked && <span className="gsw-legend-item"><span className="gsw-swatch gsw-swatch-blocked">✕</span>{uiText("Blocked" as UiMessage)}</span>}
      {hasHeld && <span className="gsw-legend-item"><span className="gsw-swatch gsw-swatch-held" />{uiText("Held / Waiting" as UiMessage)}</span>}
      <span className="gsw-legend-item"><span className="gsw-swatch gsw-swatch-takeover">↳</span>{uiText("Takeover" as UiMessage)}</span>
    </div>
  </footer>;
}

function useSwimlanePlayback(hasData: boolean, domainStart: number, domainEnd: number, effectiveSpan: number) {
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState<1 | 2>(1);
  const [playheadMs, setPlayheadMs] = useState<number | null>(null);

  useEffect(() => {
    if (!playing || !hasData) return;
    let raf = 0, prev = performance.now();
    const rate = effectiveSpan / (PLAYBACK_DURATION_MS / speed);
    const step = (now: number) => {
      const dt = Math.min(120, now - prev);
      prev = now;
      setPlayheadMs(cur => {
        const next = (cur === null || cur >= domainEnd ? domainStart : cur) + dt * rate;
        if (next >= domainEnd) { setPlaying(false); return domainEnd; }
        return next;
      });
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [playing, hasData, speed, domainStart, domainEnd, effectiveSpan]);

  const togglePlay = () => {
    if (!playing && (playheadMs === null || playheadMs >= domainEnd)) setPlayheadMs(domainStart);
    setPlaying(p => !p);
  };
  const scrub = (ms: number | null) => { setPlaying(false); setPlayheadMs(ms); };
  const reset = () => { setPlaying(false); setPlayheadMs(null); };
  return { playing, speed, playheadMs, togglePlay, toggleSpeed: () => setSpeed(s => (s === 1 ? 2 : 1)), scrub, reset };
}

const ARC_PALETTE = ['#2563eb', '#0d9488', '#7c3aed', '#d97706', '#0284c7', '#4f46e5'] as const;

const ArcDiagramRibbon = memo(function ArcDiagramRibbon({
  model,
  selection,
  onSelectLane,
  onSelectArc,
}: {
  model: CoordinationSwimlaneModel;
  selection: SwimlaneSelection | null;
  onSelectLane: (lane: CoordinationLane) => void;
  onSelectArc: (arc: FileHandoffArc) => void;
}) {
  useLanguage();
  const lanes = model.lanes;
  if (lanes.length < 2) return null;

  const laneIdx = new Map(lanes.map((l, i) => [l.sessionId, i]));
  // Full-width horizontal spread so all 8 role names render un-truncated!
  const width = Math.max(960, lanes.length * 144);
  const padX = 64;
  // 3 strictly separated vertical rails with span-nested depths -> ZERO crossing arcs slicing badges!
  const spineY = 72;
  const labelY = 96;
  const lowerStartY = 118;
  const stepX = lanes.length > 1 ? (width - padX * 2) / (lanes.length - 1) : 0;
  const xOf = (idx: number) => padX + idx * stepX;

  // Deduplicate conflict arcs strictly by lane pair (lo, hi) -> ONE crisp arc per colliding pair!
  const pairMap = new Map<string, { a: number; b: number; files: Set<string>; count: number }>();
  const fileWriters = new Map<string, Set<number>>();
  for (const ev of model.events) {
    if (!ev.path) continue;
    const idx = laneIdx.get(ev.sessionId);
    if (idx === undefined) continue;
    if (ev.kind === 'edit' || ev.kind === 'note' || ev.kind === 'conflict') {
      const set = fileWriters.get(ev.path) ?? new Set<number>();
      set.add(idx);
      fileWriters.set(ev.path, set);
    }
  }
  for (const ev of model.events) {
    if (ev.kind !== 'conflict' || !ev.path) continue;
    const idx = laneIdx.get(ev.sessionId);
    if (idx === undefined) continue;
    // Link strictly to the nearest peer writer to avoid N^2 hairball arcs at 8+ Agents!
    const peers = [...(fileWriters.get(ev.path) ?? [])].filter(p => p !== idx)
      .sort((p1, p2) => Math.abs(p1 - idx) - Math.abs(p2 - idx));
    const peer = peers[0];
    if (peer === undefined) continue;
    const lo = Math.min(idx, peer), hi = Math.max(idx, peer);
    const key = `${lo}:${hi}`;
    const existing = pairMap.get(key);
    if (existing) { existing.count++; existing.files.add(ev.path); }
    else pairMap.set(key, { a: lo, b: hi, files: new Set([ev.path]), count: 1 });
  }
  const conflictPairs = [...pairMap.entries()]
    .map(([id, v]) => ({ id, a: v.a, b: v.b, count: v.count, files: [...v.files] }))
    .sort((x, y) => (x.b - x.a) - (y.b - y.a));
  const maxConflictSpan = conflictPairs.reduce((m, c) => Math.max(m, c.b - c.a), 1);
  const height = Math.max(222, lowerStartY + 32 + maxConflictSpan * 24 + conflictPairs.length * 5);

  const upperArcs = model.handoffs
    .map(arc => {
      const from = arc.fromSessionId ? laneIdx.get(arc.fromSessionId) : undefined;
      const to = laneIdx.get(arc.toSessionId);
      const taker = arc.reroutedToSessionId ? laneIdx.get(arc.reroutedToSessionId) : undefined;
      if (to !== undefined && taker !== undefined && to !== taker) {
        return { arc, a: Math.min(to, taker), b: Math.max(to, taker), kind: 'takeover' as const };
      }
      if (from !== undefined && to !== undefined && from !== to) {
        return { arc, a: Math.min(from, to), b: Math.max(from, to), kind: isBlockedStatus(arc.status) ? 'blocked' as const : 'handoff' as const };
      }
      return null;
    })
    .filter((x): x is NonNullable<typeof x> => Boolean(x))
    .sort((x, y) => (x.b - x.a) - (y.b - y.a));

  if (!upperArcs.length && !conflictPairs.length && lanes.length < 3) return null;

  const selectedLaneId = selection?.kind === 'lane' ? selection.lane.sessionId : selection?.kind === 'event' ? selection.lane.sessionId : null;
  const selectedArcId = selection?.kind === 'handoff' ? selection.arc.id : null;

  return (
    <div className="gsw-arc-ribbon" aria-label={uiText("Agent arc diagram" as UiMessage)}>
      <svg viewBox={`0 0 ${width} ${height}`} className="gsw-arc-svg" preserveAspectRatio="xMidYMid meet">
        <line x1={padX} y1={spineY} x2={width - padX} y2={spineY} className="gsw-arc-spine" />

        {/* Rail 1 (Top): Handoffs & Takeovers strokes */}
        {upperArcs.map(({ arc, a, b, kind }, idx) => {
          const x1 = xOf(a), x2 = xOf(b);
          const apex = Math.max(8, spineY - 22 - Math.min(54, (b - a) * 16 + idx * 6));
          const midX = (x1 + x2) / 2;
          const isSel = selectedArcId === arc.id;
          return (
            <g key={arc.id} className={'gsw-arc-link upper ' + kind + (isSel ? ' selected' : '')} onClick={() => onSelectArc(arc)}>
              <path d={`M${x1},${spineY - 10} Q${midX},${apex} ${x2},${spineY - 10}`} className="gsw-arc-hit" />
              <path d={`M${x1},${spineY - 10} Q${midX},${apex} ${x2},${spineY - 10}`} className="gsw-arc-stroke" />
            </g>
          );
        })}

        {/* Rail 3 (Bottom): Span-nested CAS Conflict strokes (wider spans swoop strictly deeper!) */}
        {conflictPairs.map((cp, idx) => {
          const x1 = xOf(cp.a), x2 = xOf(cp.b);
          const dip = Math.min(height - 14, lowerStartY + 24 + (cp.b - cp.a) * 23 + idx * 4);
          const midX = (x1 + x2) / 2;
          return (
            <g key={cp.id} className="gsw-arc-link lower conflict">
              <path d={`M${x1},${lowerStartY} Q${midX},${dip} ${x2},${lowerStartY}`} className="gsw-arc-stroke" />
            </g>
          );
        })}

        {/* Top badge layer rendered AFTER all strokes with opaque canvas pill backing -> ZERO lines EVER cross ⊗ or ↳! */}
        <g className="gsw-arc-badges">
          {upperArcs.map(({ arc, a, b, kind }, idx) => {
            const x1 = xOf(a), x2 = xOf(b);
            const apex = Math.max(8, spineY - 22 - Math.min(54, (b - a) * 16 + idx * 6));
            const midX = (x1 + x2) / 2;
            const apexY = 0.5 * (spineY - 10) + 0.5 * apex;
            return (
              <g key={'ub:' + arc.id} transform={`translate(${midX.toFixed(1)},${apexY.toFixed(1)})`} onClick={() => onSelectArc(arc)} style={{ cursor: 'pointer' }}>
                <rect x={-9} y={-8} width={18} height={16} rx={8} className="gsw-arc-badge-bg takeover" />
                <text textAnchor="middle" dominantBaseline="central" className="gsw-arc-tag">
                  {kind === 'takeover' ? '↳' : '✕'}
                </text>
              </g>
            );
          })}
          {conflictPairs.map((cp, idx) => {
            const x1 = xOf(cp.a), x2 = xOf(cp.b);
            const dip = Math.min(height - 14, lowerStartY + 24 + (cp.b - cp.a) * 23 + idx * 4);
            const midX = (x1 + x2) / 2;
            const apexY = 0.5 * lowerStartY + 0.5 * dip;
            const lbl = cp.count > 1 ? `⊗×${cp.count}` : '⊗';
            const pw = cp.count > 1 ? 30 : 18;
            return (
              <g key={'cb:' + cp.id} transform={`translate(${midX.toFixed(1)},${apexY.toFixed(1)})`}>
                <rect x={-pw / 2} y={-8} width={pw} height={16} rx={8} className="gsw-arc-badge-bg conflict" />
                <text textAnchor="middle" dominantBaseline="central" className="gsw-arc-tag conflict">{lbl}</text>
              </g>
            );
          })}
        </g>

        {/* Rail 2 (Middle): Atomic Agent Nodes + Protected Clear Label Band */}
        {lanes.map((lane, i) => {
          const cx = xOf(i);
          const hue = ARC_PALETTE[i % ARC_PALETTE.length]!;
          const r = Math.min(10.5, Math.max(6.5, 6 + Math.sqrt(lane.writes + lane.conflicts + 1) * 1.4));
          const isSel = selectedLaneId === lane.sessionId;
          const fullLbl = cleanSessionDisplayName(lane.title, lane.agent);
          // Strip leading brand ("Codex · ") AND trailing session ID ("· sess-qc") so all 8 role names render in full!
          const parts = fullLbl.split('·').map(p => p.trim()).filter(Boolean);
          const roleParts = parts.filter((p, pIdx) => !(pIdx === 0 && /^(codex|claude|claude code|cursor|gemini|agent)$/i.test(p)) && !/^sess[-_]/i.test(p));
          const roleLbl = roleParts[0] || parts[0] || fullLbl;
          const shortLbl = roleLbl.length > 22 ? roleLbl.slice(0, 21).trimEnd() + '…' : roleLbl;
          return (
            <g
              key={lane.sessionId}
              className={'gsw-arc-node' + (isSel ? ' selected' : '')}
              onClick={() => onSelectLane(lane)}
            >
              <g transform={`translate(${cx},${spineY})`}>
                {isSel && <circle r={r + 4.5} fill="none" stroke={hue} strokeWidth={1.5} strokeOpacity={0.45} />}
                <circle r={r} fill="var(--surface)" stroke={lane.conflicts > 0 ? 'var(--danger)' : hue} strokeWidth={2} />
                <circle r={r * 0.46} fill={hue} />
              </g>
              <text x={cx} y={labelY} textAnchor="middle" className="gsw-arc-label">{shortLbl}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
});

export function GraphSwimlane({ layers, sceneSignals, initialPath, onRevealNode, onOpenFile, onSwitchLens }: GraphSwimlaneProps): JSX.Element {
  const [filterPath, setFilterPath] = useState<string | null>(initialPath ?? null);
  const [selection, setSelection] = useState<SwimlaneSelection | null>(null);
  const [trackWidth, setTrackWidth] = useState(640);
  const tracksRef = useRef<HTMLDivElement>(null);

  useEffect(() => { if (initialPath !== undefined) setFilterPath(initialPath ?? null); }, [initialPath]);

  const baseModel = useMemo(() => projectCoordinationLanes(layers), [layers]);
  const model = useMemo(() => (filterPath ? projectCoordinationLanes(layers, filterPath) : baseModel), [layers, filterPath, baseModel]);
  const fileOptions = useMemo(() => buildFileFilterOptions(baseModel, sceneSignals, filterPath), [baseModel, sceneSignals, filterPath]);
  const telemetry = useMemo(() => buildTelemetry(model, sceneSignals, filterPath), [model, sceneSignals, filterPath]);

  const hasData = model.lanes.length > 0 && (model.startMs > 0 || model.endMs > 0);
  const domainStart = model.startMs;
  const effectiveSpan = Math.max(Math.max(0, model.endMs - model.startMs), 1000);
  const domainEnd = domainStart + effectiveSpan;
  const geom = useMemo<TrackGeom>(() => {
    const innerW = Math.max(120, trackWidth - PAD_L - PAD_R);
    return { trackWidth, domainStart, domainEnd, effectiveSpan, toX: ms => PAD_L + Math.max(0, Math.min(1, (ms - domainStart) / effectiveSpan)) * innerW };
  }, [trackWidth, domainStart, domainEnd, effectiveSpan]);

  const playback = useSwimlanePlayback(hasData, domainStart, domainEnd, effectiveSpan);

  useLayoutEffect(() => {
    const el = tracksRef.current;
    if (!el) return;
    const measure = () => { if (el.clientWidth > 0) setTrackWidth(el.clientWidth); };
    measure();
    const obs = new ResizeObserver(measure);
    obs.observe(el);
    return () => obs.disconnect();
  }, [hasData]);

  useEffect(() => {
    if (!selection) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') setSelection(null); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [selection]);

  const applyFilter = (next: string | null) => { setFilterPath(next); playback.reset(); };
  const handleSelectLane = useCallback((lane: CoordinationLane) => setSelection({ kind: 'lane', lane }), []);
  const handleSelectArc = useCallback((arc: FileHandoffArc) => setSelection({ kind: 'handoff', arc }), []);
  const handleSelectEvent = useCallback((event: SessionEvent, lane: CoordinationLane) => {
    const arc = findMatchingArc(model, event);
    setSelection(arc ? { kind: 'handoff', arc } : { kind: 'event', event, lane });
  }, [model]);

  return <section className="gsw-root" aria-label={uiText("Parallel swimlane" as UiMessage)}>
    <SwimlaneHeader options={fileOptions} filterPath={filterPath} onFilter={applyFilter} telemetry={telemetry} />
    {hasData && <ArcDiagramRibbon
      model={model}
      selection={selection}
      onSelectLane={handleSelectLane}
      onSelectArc={handleSelectArc}
    />}
    <div className="gsw-body">
      {hasData ? <SwimlaneCanvas
        model={model} geom={geom} tracksRef={tracksRef} playheadMs={playback.playheadMs} selection={selection}
        onSelectLane={handleSelectLane} onSelectEvent={handleSelectEvent} onSelectArc={handleSelectArc}
      /> : <div className="gsw-empty">
        <span className="gsw-empty-icon"><Icon name="layers" size={22} stroke={1.5} /></span>
        <h3>{filterPath ? uiText("No activity recorded for {0}" as UiMessage, filterPath) : uiText("No parallel sessions recorded yet" as UiMessage)}</h3>
        <div className="gsw-empty-actions">
          {filterPath && <button type="button" className="small-button" onClick={() => applyFilter(null)}>{uiText("Show all files" as UiMessage)}</button>}
          {onSwitchLens && <button type="button" className="small-button" onClick={() => onSwitchLens('lineage')}>{uiText("Switch to Lineage" as UiMessage)}</button>}
        </div>
      </div>}
      {selection && <SwimlaneInspector
        selection={selection} layers={layers} model={model} domainStart={domainStart}
        onClose={() => setSelection(null)} onRevealNode={onRevealNode} onOpenFile={onOpenFile}
        onFilterFile={applyFilter} onSelectEvent={(event, lane) => setSelection({ kind: 'event', event, lane })}
      />}
    </div>
    {hasData && <SwimlaneFooter
      playing={playback.playing} speed={playback.speed} playheadMs={playback.playheadMs}
      domainStart={domainStart} domainEnd={domainEnd} effectiveSpan={effectiveSpan}
      hasSpans={model.lanes.some(l => l.spans.length > 0)}
      hasBlocked={telemetry.blocked > 0}
      hasHeld={model.lanes.some(l => findHeldIntervals(l, model.handoffs, domainEnd, effectiveSpan).some(h => {
        const x1 = geom.toX(h.startMs) + 20;
        return Math.min(geom.trackWidth - 10 - x1, geom.toX(h.endMs) - x1) >= 38;
      }))}
      hasRetries={model.lanes.some(l => findRetryLinks(l).length > 0)}
      onTogglePlay={playback.togglePlay} onToggleSpeed={playback.toggleSpeed} onScrub={playback.scrub}
    />}
  </section>;
}
