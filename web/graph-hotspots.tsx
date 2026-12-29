import { useEffect, useMemo, useState, type JSX, type KeyboardEvent } from 'react';
import type { WorkLayers } from '../src/work-layers.js';
import type { FileKind } from '../src/work-graph.js';
import { projectNotesPath } from '../src/project-notes.js';
import type { ContestedFileSignal, HandoffStatus, SceneSignals } from '../src/graph/coordination-store.js';
import {
  cleanSessionDisplayName,
  fileSessions,
  projectCoordinationLanes,
  type CoordinationLane,
  type FileHandoffArc,
  type SessionFile,
} from '../src/graph/file-sessions.js';
import { uiText } from './i18n/messages.js';
import type { WorkbenchMessage } from './i18n/en.js';
import { Icon } from './icons.js';
import { fileIcon } from './graph-text.js';
import { kindOf } from './sources.js';
import { clock } from './timeline-kinds.js';
import './graph-hotspots.css';

export interface GraphHotspotsProps {
  layers: WorkLayers;
  sceneSignals: SceneSignals | null;
  onDrillSwimlane: (path?: string) => void;
  onRevealNode: (nodeId: string) => void;
  onOpenFile?: (path: string) => void;
}

const AGENT_PALETTE = ['#3b82f6', '#f59e0b', '#8b5cf6', '#10b981', '#f43f5e', '#14b8a6'] as const;
const MAX_DISPLAY_FILES = 18;
const MAX_CONTESTED_FILES = 10;

interface HotspotAgent {
  nodeId: string;
  sessionId: string;
  index: number;
  displayName: string;
  agent: string;
  color: string;
  running: boolean;
  writes: number;
  reads: number;
  conflicts: number;
  blockedHandoffs: number;
  takeoverCount: number;
  files: string[];
  revealNodeId: string | null;
  lane: CoordinationLane;
}

interface HotspotFileParticipant {
  agentNodeId: string;
  sessionId: string;
  displayName: string;
  color: string;
  writes: number;
  reads: number;
  conflicts: number;
}

interface HotspotFile {
  nodeId: string;
  path: string;
  name: string;
  category: FileKind;
  isContested: boolean;
  isInputOnly: boolean;
  sessionIds: string[];
  participants: HotspotFileParticipant[];
  writes: number;
  reads: number;
  conflicts: number;
  blockedHandoffs: number;
  latestDigest: string | null;
  lastWriter: string | null;
  lastAtMs: number;
  ownerColor: string | null;
  revealNodeId: string | null;
  handoffs: FileHandoffArc[];
}

interface HotspotEdge {
  id: string;
  kind: 'write' | 'conflict' | 'read' | 'takeover';
  from: string;
  to: string;
  color: string;
  count: number;
  offsetDir?: number;
  label: string;
  handoff?: FileHandoffArc;
}

interface HotspotModel {
  agents: HotspotAgent[];
  contested: HotspotFile[];
  outer: HotspotFile[];
  edges: HotspotEdge[];
  handoffs: FileHandoffArc[];
  overflowFiles: number;
  totalConflicts: number;
}

interface PlacedPoint {
  x: number;
  y: number;
  r: number;
}

interface HotspotLayout {
  width: number;
  height: number;
  pos: Map<string, PlacedPoint>;
  agentHull: string | null;
  agentHullTop: { x: number; y: number } | null;
  coreHalo: { cx: number; cy: number; rx: number; ry: number; hasConflict: boolean } | null;
  outerHull: string | null;
  outerHullTop: { x: number; y: number } | null;
}

const msg = (source: string, ...values: unknown[]) => uiText(source as WorkbenchMessage, ...values);

function isBlockedStatus(status: HandoffStatus): boolean {
  return status === 'busy_held' || status === 'offline' || status === 'claim_expired' || status === 'failed';
}

function truncateText(text: string, max: number): string {
  return text.length <= max ? text : text.slice(0, max - 1).trimEnd() + '…';
}

function countLabel(n: number, one: string, many: string): string {
  return n === 1 ? msg(one) : msg(many, n);
}

function buildHotspotAgents(lanes: readonly CoordinationLane[], handoffs: readonly FileHandoffArc[], layers: WorkLayers): HotspotAgent[] {
  const nameSeen = new Map<string, number>();
  return lanes.map((lane, i) => {
    const baseName = cleanSessionDisplayName(lane.title, lane.agent) || lane.sessionId;
    const count = (nameSeen.get(baseName) ?? 0) + 1;
    nameSeen.set(baseName, count);
    const displayName = count > 1 ? `${baseName} #${count}` : baseName;
    const blockedArcs = handoffs.filter(h => h.toSessionId === lane.sessionId && isBlockedStatus(h.status)).length;
    const takeoverCount = handoffs.filter(h => h.reroutedToSessionId === lane.sessionId && isBlockedStatus(h.status)).length;
    const revealSpan = lane.spans.find(sp => layers.nodes.has(sp.id))?.id ?? null;
    const reads = lane.events.filter(e => e.kind === 'read' || e.kind === 'run').length;
    return {
      nodeId: 'agent:' + lane.sessionId,
      sessionId: lane.sessionId,
      index: i + 1,
      displayName,
      agent: lane.agent,
      color: AGENT_PALETTE[i % AGENT_PALETTE.length]!,
      running: lane.running,
      writes: lane.writes,
      reads,
      conflicts: lane.conflicts,
      blockedHandoffs: Math.max(lane.blockedHandoffs, blockedArcs),
      takeoverCount,
      files: lane.files,
      revealNodeId: revealSpan,
      lane,
    };
  });
}

function summarizeFileNode(
  path: string,
  sf: SessionFile | undefined,
  signal: ContestedFileSignal | undefined,
  agentBySession: ReadonlyMap<string, HotspotAgent>,
  layers: WorkLayers,
): HotspotFile {
  const events = sf?.events ?? [];
  const handoffs = sf?.handoffs ?? [];
  const byActor = new Map<string, { writes: number; reads: number; conflicts: number }>();
  let latestDigest = signal?.latestDigest ?? null;
  let lastWriter = signal?.lastWriter ?? null;
  let lastAtMs = signal?.lastAt ? Date.parse(signal.lastAt) || 0 : 0;
  let revealNodeId: string | null = null;

  for (const ev of events) {
    const cur = byActor.get(ev.session.id) ?? { writes: 0, reads: 0, conflicts: 0 };
    const isRealWrite = ev.kind === 'edit' || (ev.kind === 'note' && Boolean(ev.touch?.makes));
    if (ev.kind === 'conflict') cur.conflicts++;
    else if (isRealWrite) cur.writes++;
    else if (ev.kind === 'read' || ev.kind === 'run' || ev.kind === 'note') cur.reads++;
    byActor.set(ev.session.id, cur);
    if (ev.at >= lastAtMs) {
      lastAtMs = ev.at;
      if (ev.actualDigest) latestDigest = ev.actualDigest;
      if (isRealWrite) {
        lastWriter = agentBySession.get(ev.session.id)?.displayName ?? ev.session.title;
      }
    }
    if (!revealNodeId && layers.nodes.has(ev.node.id)) revealNodeId = ev.node.id;
  }

  const participants: HotspotFileParticipant[] = [];
  for (const [sid, counts] of byActor) {
    const ag = agentBySession.get(sid);
    if (!ag) continue;
    participants.push({ agentNodeId: ag.nodeId, sessionId: sid, displayName: ag.displayName, color: ag.color, ...counts });
  }
  participants.sort((a, b) => (b.conflicts - a.conflicts) || (b.writes - a.writes) || (b.reads - a.reads) || a.displayName.localeCompare(b.displayName));

  const writes = Math.max(signal?.writes ?? 0, participants.reduce((s, p) => s + p.writes, 0));
  const reads = participants.reduce((s, p) => s + p.reads, 0);
  const conflicts = Math.max(signal?.conflicts ?? 0, participants.reduce((s, p) => s + p.conflicts, 0));
  const blockedHandoffs = handoffs.filter(h => isBlockedStatus(h.status)).length;
  const sessionIds = participants.map(p => p.sessionId);
  const writersCount = participants.filter(p => p.writes > 0).length;
  const isContested = conflicts > 0 || blockedHandoffs > 0 || writersCount >= 2;
  const isInputOnly = writes === 0 && conflicts === 0 && blockedHandoffs === 0;
  const writer = participants.find(p => p.writes > 0);
  return {
    nodeId: 'file:' + path,
    path,
    name: path.split('/').at(-1) ?? path,
    category: layers.artifacts.get(path)?.category ?? kindOf(path),
    isContested,
    isInputOnly,
    sessionIds,
    participants,
    writes,
    reads,
    conflicts,
    blockedHandoffs,
    latestDigest,
    lastWriter,
    lastAtMs,
    ownerColor: !isContested && !isInputOnly && writer ? writer.color : null,
    revealNodeId,
    handoffs,
  };
}

function collectHotspotFiles(
  layers: WorkLayers,
  sessionFiles: readonly SessionFile[],
  sceneSignals: SceneSignals | null,
  agentBySession: ReadonlyMap<string, HotspotAgent>,
): { contested: HotspotFile[]; outer: HotspotFile[]; overflowFiles: number } {
  const byPath = new Map<string, SessionFile>(sessionFiles.map(sf => [sf.path, sf]));
  const signalByPath = new Map<string, ContestedFileSignal>((sceneSignals?.contestedFiles ?? []).map(s => [s.path, s]));
  const allPaths = new Set<string>([...byPath.keys(), ...signalByPath.keys()]);
  for (const artPath of layers.artifacts.keys()) {
    if (byPath.has(artPath) || layers.touches.some(t => t.path === artPath)) allPaths.add(artPath);
  }

  const summaries: HotspotFile[] = [];
  for (const p of allPaths) {
    const item = summarizeFileNode(p, byPath.get(p), signalByPath.get(p), agentBySession, layers);
    if (p === projectNotesPath && !item.isContested) continue;
    if (item.participants.length === 0 && item.writes === 0 && item.conflicts === 0) continue;
    summaries.push(item);
  }
  // Disambiguate colliding basenames by keeping parent folder prefix.
  const baseCount = new Map<string, number>();
  for (const f of summaries) baseCount.set(f.name, (baseCount.get(f.name) ?? 0) + 1);
  for (const f of summaries) {
    if ((baseCount.get(f.name) ?? 0) > 1 && f.path.includes('/')) {
      const parts = f.path.split('/');
      f.name = parts.slice(-2).join('/');
    }
  }

  const contestedAll = summaries
    .filter(f => f.isContested)
    .sort((a, b) => (b.conflicts - a.conflicts) || (b.sessionIds.length - a.sessionIds.length) || (b.writes - a.writes) || a.path.localeCompare(b.path));
  const outerAll = summaries
    .filter(f => !f.isContested)
    .sort((a, b) => (Number(a.isInputOnly) - Number(b.isInputOnly)) || (b.writes - a.writes) || (b.reads - a.reads) || a.path.localeCompare(b.path));

  const contested = contestedAll.slice(0, MAX_CONTESTED_FILES);
  const outerCap = Math.max(0, MAX_DISPLAY_FILES - contested.length);
  const outer = outerAll.slice(0, outerCap);
  const overflowFiles = Math.max(0, (contestedAll.length - contested.length) + (outerAll.length - outer.length));
  return { contested, outer, overflowFiles };
}

function collectHotspotEdges(
  agents: readonly HotspotAgent[],
  files: readonly HotspotFile[],
  handoffs: readonly FileHandoffArc[],
): HotspotEdge[] {
  const edges: HotspotEdge[] = [];
  const agentBySession = new Map(agents.map(a => [a.sessionId, a]));

  for (const file of files) {
    for (const p of file.participants) {
      const hasBoth = p.writes > 0 && p.conflicts > 0;
      if (p.writes > 0) {
        edges.push({
          id: `w:${p.agentNodeId}->${file.nodeId}`,
          kind: 'write',
          from: p.agentNodeId,
          to: file.nodeId,
          color: p.color,
          count: p.writes,
          offsetDir: hasBoth ? 1 : 0,
          label: `${p.displayName} → ${file.name} (${countLabel(p.writes, '1 write', '{0} writes')})`,
        });
      }
      if (p.conflicts > 0) {
        edges.push({
          id: `c:${p.agentNodeId}->${file.nodeId}`,
          kind: 'conflict',
          from: p.agentNodeId,
          to: file.nodeId,
          color: '#e11d48',
          count: p.conflicts,
          offsetDir: hasBoth ? -1 : 0,
          label: `${p.displayName} ✕ ${file.name} (${countLabel(p.conflicts, '1 conflict', '{0} conflicts')})`,
        });
      }
      if (p.writes === 0 && p.conflicts === 0 && p.reads > 0) {
        edges.push({
          id: `r:${p.agentNodeId}->${file.nodeId}`,
          kind: 'read',
          from: p.agentNodeId,
          to: file.nodeId,
          color: p.color,
          count: p.reads,
          label: `${p.displayName} · ${file.name} (${countLabel(p.reads, '1 read', '{0} reads')})`,
        });
      }
    }
  }

  const seenTakeover = new Set<string>();
  for (const h of handoffs) {
    if (!isBlockedStatus(h.status) || !h.reroutedToSessionId || h.reroutedToSessionId === h.toSessionId) continue;
    const fromAg = agentBySession.get(h.toSessionId);
    const toAg = agentBySession.get(h.reroutedToSessionId);
    if (!fromAg || !toAg) continue;
    const key = `${fromAg.nodeId}->${toAg.nodeId}`;
    if (seenTakeover.has(key)) continue;
    seenTakeover.add(key);
    edges.push({
      id: `t:${key}`,
      kind: 'takeover',
      from: fromAg.nodeId,
      to: toAg.nodeId,
      color: '#10b981',
      count: 1,
      label: `${fromAg.displayName} ↳ ${toAg.displayName}`,
      handoff: h,
    });
  }
  return edges;
}

function buildHotspotModel(layers: WorkLayers, sceneSignals: SceneSignals | null): HotspotModel {
  const swim = projectCoordinationLanes(layers);
  const sFiles = fileSessions(layers);
  const agents = buildHotspotAgents(swim.lanes, swim.handoffs, layers);
  const agentBySession = new Map(agents.map(a => [a.sessionId, a]));
  const { contested, outer, overflowFiles } = collectHotspotFiles(layers, sFiles, sceneSignals, agentBySession);
  const edges = collectHotspotEdges(agents, [...contested, ...outer], swim.handoffs);
  const totalConflicts = contested.reduce((s, f) => s + f.conflicts, 0);
  return { agents, contested, outer, edges, handoffs: swim.handoffs, overflowFiles, totalConflicts };
}

function buildArcHullPath(points: ReadonlyArray<PlacedPoint>, padLeft: number, padRight: number, padY: number, width: number): string | null {
  if (!points.length) return null;
  const sorted = [...points].sort((a, b) => a.y - b.y);
  const first = sorted[0]!;
  const last = sorted[sorted.length - 1]!;
  const topY = Math.max(24, first.y - first.r - padY);
  const botY = last.y + last.r + padY;
  const leftPts = sorted.map(p => ({ x: Math.max(12, p.x - p.r - padLeft), y: p.y }));
  const rightPts = sorted.map(p => ({ x: Math.min(width - 12, p.x + p.r + padRight), y: p.y }));
  const minL = Math.min(...leftPts.map(p => p.x));
  const maxR = Math.max(...rightPts.map(p => p.x));
  const midL = leftPts[Math.floor(leftPts.length / 2)]!.x;
  const midR = rightPts[Math.floor(rightPts.length / 2)]!.x;
  const midY = (topY + botY) / 2;
  const rCap = Math.min(46, (maxR - minL) * 0.34, (botY - topY) * 0.25);
  return [
    `M ${leftPts[0]!.x + rCap} ${topY}`,
    `L ${rightPts[0]!.x - rCap} ${topY}`,
    `Q ${rightPts[0]!.x} ${topY} ${rightPts[0]!.x} ${topY + rCap}`,
    `Q ${midR + 6} ${midY} ${rightPts.at(-1)!.x} ${botY - rCap}`,
    `Q ${rightPts.at(-1)!.x} ${botY} ${rightPts.at(-1)!.x - rCap} ${botY}`,
    `L ${leftPts.at(-1)!.x + rCap} ${botY}`,
    `Q ${leftPts.at(-1)!.x} ${botY} ${leftPts.at(-1)!.x} ${botY - rCap}`,
    `Q ${midL - 6} ${midY} ${leftPts[0]!.x} ${topY + rCap}`,
    `Q ${leftPts[0]!.x} ${topY} ${leftPts[0]!.x + rCap} ${topY}`,
    'Z',
  ].join(' ');
}

function placeContestedCore(contested: readonly HotspotFile[], height: number, pos: Map<string, PlacedPoint>): HotspotLayout['coreHalo'] {
  if (!contested.length) return null;
  const cxBase = 540;
  const twoCol = contested.length >= 5;
  const rows = twoCol ? Math.ceil(contested.length / 2) : contested.length;
  const topY = 128;
  const botY = height - 118;
  const placed: PlacedPoint[] = [];

  contested.forEach((f, idx) => {
    const r = Math.round(Math.min(36, Math.max(20, 16 + Math.sqrt(f.sessionIds.length + f.conflicts * 1.2) * 6.5)));
    const row = twoCol ? Math.floor(idx / 2) : idx;
    const t = rows === 1 ? 0.5 : row / (rows - 1);
    const colShift = twoCol ? (idx % 2 === 0 ? -74 : 74) : (contested.length > 1 ? (idx % 2 === 0 ? -24 : 24) : 0);
    const y = Math.round(topY + t * (botY - topY) + (twoCol && idx % 2 === 1 ? 26 : 0));
    const pt = { x: cxBase + colShift, y, r };
    pos.set(f.nodeId, pt);
    placed.push(pt);
  });

  const minX = Math.min(...placed.map(p => p.x - p.r - 36));
  const maxX = Math.max(...placed.map(p => p.x + p.r + 36));
  const minY = Math.min(...placed.map(p => p.y - p.r - 44));
  const maxY = Math.max(...placed.map(p => p.y + p.r + 54));
  return {
    cx: (minX + maxX) / 2,
    cy: (minY + maxY) / 2,
    rx: Math.max(96, (maxX - minX) / 2 + 16),
    ry: Math.max(96, (maxY - minY) / 2 + 14),
    hasConflict: contested.some(f => f.conflicts > 0 || f.blockedHandoffs > 0),
  };
}

function layoutHotspotNetwork(model: HotspotModel): HotspotLayout {
  const width = 1080;
  const contestedRows = model.contested.length >= 5 ? Math.ceil(model.contested.length / 2) : model.contested.length;
  const height = Math.max(
    590,
    Math.min(920, Math.max(model.agents.length * 86 + 150, contestedRows * 142 + 170, model.outer.length * 56 + 150)),
  );
  const pos = new Map<string, PlacedPoint>();

  // Zone 1: Left concave organic arc for Agent Sessions.
  const agentPts: PlacedPoint[] = [];
  const nA = model.agents.length;
  model.agents.forEach((ag, i) => {
    const t = nA === 1 ? 0.5 : i / (nA - 1);
    const x = Math.round(234 - 28 * Math.sin(t * Math.PI));
    const y = Math.round(112 + t * (height - 208));
    const r = Math.min(20, Math.max(14, 14 + Math.min(6, Math.round(Math.sqrt(ag.writes + ag.conflicts * 2) * 2))));
    const pt = { x, y, r };
    pos.set(ag.nodeId, pt);
    agentPts.push(pt);
  });

  // Zone 2: Center focal Contested Core.
  const coreHalo = placeContestedCore(model.contested, height, pos);

  // Zone 3: Order outer files by owner Agent y-barycenter to minimize edge crossings.
  const barycenter = (f: HotspotFile): number => {
    if (f.isInputOnly) return height + 100 + f.reads;
    const ys = f.participants.map(p => pos.get(p.agentNodeId)?.y).filter((v): v is number => v !== undefined);
    return ys.length ? ys.reduce((s, v) => s + v, 0) / ys.length : height / 2;
  };
  const orderedOuter = [...model.outer].sort((a, b) => barycenter(a) - barycenter(b) || a.path.localeCompare(b.path));
  const outerPts: PlacedPoint[] = [];
  const nO = orderedOuter.length;
  orderedOuter.forEach((f, i) => {
    const t = nO === 1 ? 0.5 : i / (nO - 1);
    const x = Math.round(814 + 26 * Math.sin(t * Math.PI));
    const y = Math.round(108 + t * (height - 202));
    const r = f.isInputOnly ? (f.sessionIds.length >= 2 ? 12 : 10) : Math.min(14, 10 + Math.min(4, f.writes));
    const pt = { x, y, r };
    pos.set(f.nodeId, pt);
    outerPts.push(pt);
  });

  const agentHull = buildArcHullPath(agentPts, 186, 36, 48, width);
  const outerHull = buildArcHullPath(outerPts, 34, 198, 44, width);
  const agentHullTop = agentPts.length ? { x: 130, y: Math.max(42, agentPts[0]!.y - agentPts[0]!.r - 28) } : null;
  const outerHullTop = outerPts.length ? { x: 904, y: Math.max(42, outerPts[0]!.y - outerPts[0]!.r - 24) } : null;
  return { width, height, pos, agentHull, agentHullTop, coreHalo, outerHull, outerHullTop };
}

function edgeGeometry(edge: HotspotEdge, layout: HotspotLayout, hasCore: boolean): { d: string; badge?: { x: number; y: number } } | null {
  const a = layout.pos.get(edge.from);
  const b = layout.pos.get(edge.to);
  if (!a || !b) return null;
  if (edge.kind === 'takeover') {
    const sx = a.x + a.r + 4;
    const sy = a.y;
    const ex = b.x + b.r + 6;
    const ey = b.y;
    const bulge = Math.max(a.x, b.x) + 66 + Math.min(48, Math.abs(ey - sy) * 0.24);
    const ax = 0.125 * sx + 0.75 * bulge + 0.125 * ex;
    const ay = (sy + ey) / 2;
    return { d: `M ${sx} ${sy} C ${bulge} ${sy} ${bulge} ${ey} ${ex} ${ey}`, badge: { x: ax, y: ay } };
  }
  const sx = a.x + a.r + 2;
  const sy = a.y;
  const ex = b.x - b.r - 3;
  const ey = b.y;
  const dx = Math.max(60, ex - sx);
  const pairOffset = (edge.offsetDir ?? 0) * 16;
  const isLong = dx > 420 && hasCore;
  const midY = layout.height / 2;
  const avgY = (sy + ey) / 2;
  const coreAvoid = isLong && Math.abs(avgY - midY) < 130 ? (avgY <= midY ? -44 : 44) : 0;
  const c1x = sx + dx * 0.42;
  const c2x = ex - dx * 0.42;
  const c1y = sy + pairOffset + coreAvoid;
  const c2y = ey + pairOffset + coreAvoid;
  return { d: `M ${sx} ${sy} C ${c1x} ${c1y} ${c2x} ${c2y} ${ex} ${ey}` };
}

interface NodeLayerView {
  layout: HotspotLayout;
  activeId: string | null;
  selectedId: string | null;
  connectedNodes: ReadonlySet<string>;
  onHover: (id: string | null) => void;
  onSelect: (id: string) => void;
}

interface DrawerActions {
  onSelectNode: (nodeId: string) => void;
  onDrillSwimlane: (path?: string) => void;
  onRevealNode: (nodeId: string) => void;
  onOpenFile?: (path: string) => void;
  onClose: () => void;
}

function activateKey(e: KeyboardEvent<SVGGElement>, onSelect: (id: string) => void, id: string) {
  if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); onSelect(id); }
}

function HotspotEdgesLayer(props: {
  edges: readonly HotspotEdge[];
  layout: HotspotLayout;
  hasCore: boolean;
  activeId: string | null;
  connectedEdges: ReadonlySet<string>;
  onSelectEdge: (nodeId: string) => void;
}) {
  const { edges, layout, hasCore, activeId, connectedEdges, onSelectEdge } = props;
  const order = { read: 0, write: 1, conflict: 2, takeover: 3 } as const;
  const sorted = [...edges].sort((a, b) => order[a.kind] - order[b.kind]);
  return (
    <g className="gh-edges">
      {sorted.map(edge => {
        const geom = edgeGeometry(edge, layout, hasCore);
        if (!geom) return null;
        const lit = activeId !== null && connectedEdges.has(edge.id);
        const dim = activeId !== null && !lit;
        const writeW = Math.min(3.2, 1.8 + Math.max(0, edge.count - 1) * 0.35);
        const sw = edge.kind === 'write' ? writeW : edge.kind === 'conflict' ? 2.1 : edge.kind === 'takeover' ? 2.2 : 1.1;
        return (
          <g key={edge.id} className={`gh-edge kind-${edge.kind}${lit ? ' lit' : ''}${dim ? ' dim' : ''}`}>
            <title>{edge.label}</title>
            <path d={geom.d} stroke={edge.kind === 'read' ? undefined : edge.color} strokeWidth={lit && edge.kind !== 'read' ? sw + 0.5 : sw} markerEnd={edge.kind === 'takeover' ? 'url(#gh-takeover-arrow)' : undefined} />
            {edge.kind === 'takeover' && geom.badge && (
              <g className="gh-takeover-badge" transform={`translate(${geom.badge.x}, ${geom.badge.y})`} onClick={e => { e.stopPropagation(); onSelectEdge(edge.to); }}>
                <circle r={10} />
                <text x={0} y={3.5} textAnchor="middle">↳</text>
              </g>
            )}
          </g>
        );
      })}
    </g>
  );
}

function HotspotHullsLayer({ layout, hasCore }: { layout: HotspotLayout; hasCore: boolean }) {
  return (
    <g className="gh-hulls" aria-hidden="true">
      {layout.agentHull && <path className="gh-hull hull-agents" d={layout.agentHull} />}
      {layout.agentHullTop && <text className="gh-zone-label" x={layout.agentHullTop.x} y={layout.agentHullTop.y} textAnchor="middle">{msg('Agent Sessions')}</text>}
      {hasCore && layout.coreHalo ? (
        <g>
          <ellipse className={`gh-hull ${layout.coreHalo.hasConflict ? 'hull-core-hot' : 'hull-core-clean'}`} cx={layout.coreHalo.cx} cy={layout.coreHalo.cy} rx={layout.coreHalo.rx} ry={layout.coreHalo.ry} />
          <text className="gh-zone-label" x={layout.coreHalo.cx} y={Math.max(36, layout.coreHalo.cy - layout.coreHalo.ry + 20)} textAnchor="middle">{msg('Contested Core')}</text>
        </g>
      ) : (
        <g className="gh-calm-core">
          <circle cx={540} cy={layout.height / 2} r={54} />
          <text className="gh-zone-label" x={540} y={layout.height / 2 + 4} textAnchor="middle">{msg('No write contention')}</text>
        </g>
      )}
      {layout.outerHull && <path className="gh-hull hull-outer" d={layout.outerHull} />}
      {layout.outerHullTop && <text className="gh-zone-label" x={layout.outerHullTop.x} y={layout.outerHullTop.y} textAnchor="middle">{msg('Deliverables & Inputs')}</text>}
    </g>
  );
}

function HotspotAgentsLayer({ agents, view }: { agents: readonly HotspotAgent[]; view: NodeLayerView }) {
  return (
    <g className="gh-agents">
      {agents.map(ag => {
        const pt = view.layout.pos.get(ag.nodeId);
        if (!pt) return null;
        const dim = view.activeId !== null && !view.connectedNodes.has(ag.nodeId);
        const sel = view.selectedId === ag.nodeId;
        const meta = [
          ag.writes > 0 ? countLabel(ag.writes, '1 write', '{0} writes') : '',
          ag.conflicts > 0 ? countLabel(ag.conflicts, '1 conflict', '{0} conflicts') : '',
          ag.blockedHandoffs > 0 ? uiText('Blocked') : '',
          ag.writes === 0 && ag.conflicts === 0 && ag.reads > 0 ? countLabel(ag.reads, '1 read', '{0} reads') : '',
        ].filter(Boolean).slice(0, 2).join(' · ');
        return (
          <g key={ag.nodeId} className={`gh-node gh-agent${sel ? ' selected' : ''}${dim ? ' dim' : ''}${ag.blockedHandoffs > 0 ? ' blocked' : ''}`} transform={`translate(${pt.x}, ${pt.y})`} role="button" tabIndex={0} aria-label={`${ag.displayName}${meta ? ` · ${meta}` : ''}`} onPointerEnter={() => view.onHover(ag.nodeId)} onPointerLeave={() => view.onHover(null)} onClick={e => { e.stopPropagation(); view.onSelect(ag.nodeId); }} onKeyDown={e => activateKey(e, view.onSelect, ag.nodeId)}>
            <title>{`${ag.displayName}${ag.agent ? ` (${ag.agent})` : ''}${meta ? `\n${meta}` : ''}`}</title>
            <circle className="gh-agent-halo" r={pt.r + 6} fill={ag.color} />
            {ag.blockedHandoffs > 0 && <circle className="gh-agent-blocked-ring" r={pt.r + 5} />}
            <circle className="gh-agent-core" r={pt.r} fill={ag.color} />
            <text className="gh-agent-num" x={0} y={4} textAnchor="middle">{ag.index}</text>
            {ag.blockedHandoffs > 0 && <circle className="gh-agent-blocked-dot" cx={pt.r * 0.72} cy={-pt.r * 0.72} r={4.2} />}
            {ag.running && <circle className="gh-agent-live-ring" r={pt.r + 3.5} />}
            <text className="gh-node-title" x={-pt.r - 13} y={meta ? -2 : 4} textAnchor="end">{truncateText(ag.displayName, 22)}</text>
            {meta && <text className="gh-node-meta" x={-pt.r - 13} y={13} textAnchor="end">{meta}</text>}
          </g>
        );
      })}
    </g>
  );
}

function HotspotContestedLayer({ contested, view }: { contested: readonly HotspotFile[]; view: NodeLayerView }) {
  return (
    <g className="gh-core-files">
      {contested.map(f => {
        const pt = view.layout.pos.get(f.nodeId);
        if (!pt) return null;
        const dim = view.activeId !== null && !view.connectedNodes.has(f.nodeId);
        const sel = view.selectedId === f.nodeId;
        const hot = f.conflicts > 0 || f.blockedHandoffs > 0;
        const badge = f.conflicts > 0 ? `${f.conflicts}!` : String(f.sessionIds.length);
        const meta = [
          countLabel(f.sessionIds.length, '1 agent', '{0} agents'),
          f.conflicts > 0 ? countLabel(f.conflicts, '1 conflict', '{0} conflicts') : countLabel(f.writes, '1 write', '{0} writes'),
        ].join(' · ');
        return (
          <g key={f.nodeId} className={`gh-node gh-core-file${hot ? ' has-conflict' : ' clean-multi'}${sel ? ' selected' : ''}${dim ? ' dim' : ''}`} transform={`translate(${pt.x}, ${pt.y})`} role="button" tabIndex={0} aria-label={`${f.path} · ${meta}`} onPointerEnter={() => view.onHover(f.nodeId)} onPointerLeave={() => view.onHover(null)} onClick={e => { e.stopPropagation(); view.onSelect(f.nodeId); }} onKeyDown={e => activateKey(e, view.onSelect, f.nodeId)}>
            <title>{`${f.path}\n${meta}`}</title>
            {hot && <circle className="gh-heat-ring ring-3" r={pt.r + 27} />}
            <circle className="gh-heat-ring ring-2" r={pt.r + 17} />
            <circle className="gh-heat-ring ring-1" r={pt.r + 8} />
            <circle className="gh-core-circle" r={pt.r} />
            <text className="gh-core-count" x={0} y={5} textAnchor="middle">{badge}</text>
            <text className="gh-file-name core" x={0} y={pt.r + 19} textAnchor="middle">{truncateText(f.name, 26)}</text>
            <text className="gh-node-meta" x={0} y={pt.r + 34} textAnchor="middle">{meta}</text>
          </g>
        );
      })}
    </g>
  );
}

function HotspotOuterLayer({ outer, view }: { outer: readonly HotspotFile[]; view: NodeLayerView }) {
  return (
    <g className="gh-outer-files">
      {outer.map(f => {
        const pt = view.layout.pos.get(f.nodeId);
        if (!pt) return null;
        const dim = view.activeId !== null && !view.connectedNodes.has(f.nodeId);
        const sel = view.selectedId === f.nodeId;
        const strokeColor = f.ownerColor ?? undefined;
        const meta = f.isInputOnly
          ? (f.sessionIds.length >= 2 ? `${msg('Shared input')} · ${countLabel(f.reads, '1 read', '{0} reads')}` : countLabel(f.reads, '1 read', '{0} reads'))
          : countLabel(f.writes, '1 write', '{0} writes');
        return (
          <g key={f.nodeId} className={`gh-node gh-outer-file${f.isInputOnly ? ' is-input' : ' is-output'}${sel ? ' selected' : ''}${dim ? ' dim' : ''}`} transform={`translate(${pt.x}, ${pt.y})`} role="button" tabIndex={0} aria-label={`${f.path} · ${meta}`} onPointerEnter={() => view.onHover(f.nodeId)} onPointerLeave={() => view.onHover(null)} onClick={e => { e.stopPropagation(); view.onSelect(f.nodeId); }} onKeyDown={e => activateKey(e, view.onSelect, f.nodeId)}>
            <title>{`${f.path}\n${meta}`}</title>
            <circle className="gh-outer-circle" r={pt.r} stroke={strokeColor} fill={strokeColor} />
            <circle className="gh-outer-dot" r={Math.max(3.5, pt.r * 0.36)} fill={strokeColor} />
            <text className="gh-file-name outer" x={pt.r + 12} y={-1} textAnchor="start">{truncateText(f.name, 24)}</text>
            <text className="gh-node-meta" x={pt.r + 12} y={13} textAnchor="start">{meta}</text>
          </g>
        );
      })}
    </g>
  );
}

function HotspotHandoffList({ handoffs, agentBySession, focusSessionId }: { handoffs: readonly FileHandoffArc[]; agentBySession: ReadonlyMap<string, HotspotAgent>; focusSessionId?: string }) {
  if (!handoffs.length) return null;
  const resolvedRefs = new Set(handoffs.filter(h => h.status !== 'requested').map(h => h.sourceRef).filter(Boolean));
  const visible = handoffs.filter(h => h.status !== 'requested' || !h.sourceRef || !resolvedRefs.has(h.sourceRef));
  return (
    <section className="gh-section">
      <h3>{msg('Handoff status')}</h3>
      <ul className="gh-handoffs">
        {visible.map(h => {
          const blocked = isBlockedStatus(h.status);
          const tookOver = Boolean(focusSessionId && h.reroutedToSessionId === focusSessionId);
          const peerId = tookOver ? h.toSessionId : h.reroutedToSessionId;
          const peerName = peerId ? agentBySession.get(peerId)?.displayName ?? h.reroutedToAgent ?? peerId : null;
          return (
            <li key={h.id} className={tookOver ? 'takeover' : blocked ? 'blocked' : 'ok'}>
              <div className="gh-handoff-row">
                <span className="gh-badge">{tookOver ? msg('Takeover') : blocked ? msg('Blocked handoff') : h.status}</span>
                {h.heldBy && !tookOver && <small>{msg('Held by {0}', h.heldBy)}</small>}
              </div>
              {peerName && <div className="gh-handoff-takeover">↳ {tookOver ? msg('Took over from {0}', peerName) : msg('Taken over by {0}', peerName)}</div>}
              {h.reason && <p>{h.reason}</p>}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function partSummary(p: { writes: number; conflicts: number; reads: number }): string {
  return [
    p.writes > 0 ? countLabel(p.writes, '1 write', '{0} writes') : '',
    p.conflicts > 0 ? countLabel(p.conflicts, '1 conflict', '{0} conflicts') : '',
    p.writes === 0 && p.conflicts === 0 ? countLabel(p.reads, '1 read', '{0} reads') : '',
  ].filter(Boolean).join(' · ');
}

function HotspotFileDrawer({ file, agentBySession, actions }: { file: HotspotFile; agentBySession: ReadonlyMap<string, HotspotAgent>; actions: DrawerActions }) {
  const roleTag = file.isContested ? msg('Contested file') : file.isInputOnly ? msg('Shared input') : msg('Single-owner output');
  return (
    <aside className="gh-drawer" aria-label={file.path} onClick={e => e.stopPropagation()}>
      <header className="gh-drawer-head">
        <span className={`gh-drawer-icon${file.conflicts > 0 ? ' conflict' : ''}`}><Icon name={fileIcon(file.category)} size={15} /></span>
        <div className="gh-drawer-title">
          <strong title={file.path}>{file.name}</strong>
          <small title={file.path}>{file.path !== file.name ? file.path : roleTag}</small>
        </div>
        <button type="button" className="icon-button" aria-label={msg('Close inspector')} onClick={actions.onClose}><Icon name="close" size={14} /></button>
      </header>
      <div className="gh-drawer-body">
        <div className="gh-kpis">
          <div className="gh-kpi"><span>{uiText('Agents')}</span><strong>{file.participants.length}</strong></div>
          <div className="gh-kpi"><span>{msg('Writes')}</span><strong>{file.writes}</strong></div>
          <div className={`gh-kpi${file.conflicts > 0 ? ' conflict' : ''}`}><span>{uiText('Conflicts')}</span><strong>{file.conflicts}</strong></div>
          <div className="gh-kpi"><span>{uiText('Reads')}</span><strong>{file.reads}</strong></div>
        </div>
        {file.latestDigest && (
          <section className="gh-section">
            <h3>{msg('Latest digest')}</h3>
            <div className="gh-digest-box">
              <code>{file.latestDigest.slice(0, 12)}</code>
              {file.lastAtMs > 0 && <time>{clock(file.lastAtMs, true)}</time>}
              {file.lastWriter && <small>{msg('Last written by {0}', file.lastWriter)}</small>}
            </div>
          </section>
        )}
        <section className="gh-section">
          <h3>{msg('Participants')}</h3>
          <ul className="gh-list">
            {file.participants.map(p => (
              <li key={p.sessionId}>
                <button type="button" className="gh-list-btn" onClick={() => actions.onSelectNode(p.agentNodeId)}>
                  <i className="gh-dot" style={{ background: p.color }} />
                  <span className="gh-list-name">{p.displayName}</span>
                  <small className={`gh-list-meta${p.conflicts > 0 ? ' conflict' : ''}`}>{partSummary(p)}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
        <HotspotHandoffList handoffs={file.handoffs} agentBySession={agentBySession} />
      </div>
      <footer className="gh-drawer-foot">
        <button type="button" className="primary small-button gh-drill-btn" onClick={() => actions.onDrillSwimlane(file.path)}>
          <Icon name="layers" size={13} /><span>{msg('Inspect in Swimlane')}</span>
        </button>
        <div className="gh-drawer-subactions">
          {actions.onOpenFile && <button type="button" className="small-button" onClick={() => actions.onOpenFile!(file.path)}><Icon name="arrow-up-right" size={13} /><span>{uiText('Open file')}</span></button>}
          {file.revealNodeId && <button type="button" className="small-button" onClick={() => actions.onRevealNode(file.revealNodeId!)}><Icon name="graph" size={13} /><span>{msg('Locate in Lineage')}</span></button>}
        </div>
      </footer>
    </aside>
  );
}

function HotspotAgentDrawer({ agent, files, handoffs, agentBySession, actions }: { agent: HotspotAgent; files: readonly HotspotFile[]; handoffs: readonly FileHandoffArc[]; agentBySession: ReadonlyMap<string, HotspotAgent>; actions: DrawerActions }) {
  const touched = files
    .map(f => ({ file: f, part: f.participants.find(p => p.sessionId === agent.sessionId) }))
    .filter((x): x is { file: HotspotFile; part: HotspotFileParticipant } => Boolean(x.part));
  const ownHandoffs = handoffs.filter(h => h.toSessionId === agent.sessionId || h.reroutedToSessionId === agent.sessionId);
  return (
    <aside className="gh-drawer" aria-label={agent.displayName} onClick={e => e.stopPropagation()}>
      <header className="gh-drawer-head">
        <span className="gh-drawer-swatch" style={{ background: agent.color }}>{agent.index}</span>
        <div className="gh-drawer-title">
          <strong>{agent.displayName}</strong>
          <small>{[agent.agent, agent.running ? uiText('Working') : ''].filter(Boolean).join(' · ') || agent.sessionId}</small>
        </div>
        <button type="button" className="icon-button" aria-label={msg('Close inspector')} onClick={actions.onClose}><Icon name="close" size={14} /></button>
      </header>
      <div className="gh-drawer-body">
        <div className="gh-kpis">
          <div className="gh-kpi"><span>{msg('Writes')}</span><strong>{agent.writes}</strong></div>
          <div className={`gh-kpi${agent.conflicts > 0 ? ' conflict' : ''}`}><span>{uiText('Conflicts')}</span><strong>{agent.conflicts}</strong></div>
          <div className={`gh-kpi${agent.blockedHandoffs > 0 ? ' conflict' : ''}`}><span>{uiText('Blocked')}</span><strong>{agent.blockedHandoffs}</strong></div>
          <div className="gh-kpi"><span>{uiText('Reads')}</span><strong>{agent.reads}</strong></div>
        </div>
        <HotspotHandoffList handoffs={ownHandoffs} agentBySession={agentBySession} focusSessionId={agent.sessionId} />
        <section className="gh-section">
          <h3>{msg('Touched files')}</h3>
          <ul className="gh-list">
            {touched.map(({ file, part }) => (
              <li key={file.path}>
                <button type="button" className="gh-list-btn" onClick={() => actions.onSelectNode(file.nodeId)}>
                  <Icon name={fileIcon(file.category)} size={13} />
                  <code className="gh-list-name">{file.name}</code>
                  <small className={`gh-list-meta${part.conflicts > 0 ? ' conflict' : ''}`}>{partSummary(part)}</small>
                </button>
              </li>
            ))}
          </ul>
        </section>
      </div>
      <footer className="gh-drawer-foot">
        <button type="button" className="primary small-button gh-drill-btn" onClick={() => actions.onDrillSwimlane()}>
          <Icon name="layers" size={13} /><span>{msg('Inspect in Swimlane')}</span>
        </button>
        {agent.revealNodeId && (
          <div className="gh-drawer-subactions">
            <button type="button" className="small-button" onClick={() => actions.onRevealNode(agent.revealNodeId!)}><Icon name="graph" size={13} /><span>{msg('Locate in Lineage')}</span></button>
          </div>
        )}
      </footer>
    </aside>
  );
}

export function GraphHotspots({ layers, sceneSignals, onDrillSwimlane, onRevealNode, onOpenFile }: GraphHotspotsProps): JSX.Element {
  const model = useMemo(() => buildHotspotModel(layers, sceneSignals), [layers, sceneSignals]);
  const layout = useMemo(() => layoutHotspotNetwork(model), [model]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const allFiles = useMemo(() => [...model.contested, ...model.outer], [model]);
  const agentBySession = useMemo(() => new Map(model.agents.map(a => [a.sessionId, a])), [model.agents]);
  const selectedAgent = selectedId?.startsWith('agent:') ? model.agents.find(a => a.nodeId === selectedId) ?? null : null;
  const selectedFile = selectedId?.startsWith('file:') ? allFiles.find(f => f.nodeId === selectedId) ?? null : null;

  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setSelectedId(null); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const activeId = hoveredId ?? selectedId;
  const { connectedNodes, connectedEdges } = useMemo(() => {
    const nodes = new Set<string>(), edges = new Set<string>();
    if (!activeId) return { connectedNodes: nodes, connectedEdges: edges };
    nodes.add(activeId);
    for (const e of model.edges) {
      if (e.from === activeId || e.to === activeId) { edges.add(e.id); nodes.add(e.from); nodes.add(e.to); }
    }
    return { connectedNodes: nodes, connectedEdges: edges };
  }, [activeId, model.edges]);

  if (model.agents.length === 0 && allFiles.length === 0) {
    return <section className="gh-root gh-empty" aria-label={msg('Hotspot network map')}><Icon name="graph" size={24} /><p>{msg('No multi-session activity recorded yet')}</p></section>;
  }
  const toggleSelect = (id: string) => setSelectedId(prev => prev === id ? null : id);
  const view: NodeLayerView = { layout, activeId, selectedId, connectedNodes, onHover: setHoveredId, onSelect: toggleSelect };
  const actions: DrawerActions = { onSelectNode: setSelectedId, onDrillSwimlane, onRevealNode, onOpenFile, onClose: () => setSelectedId(null) };
  return (
    <section className={`gh-root${selectedAgent || selectedFile ? ' inspecting' : ''}`} aria-label={msg('Hotspot network map')} onClick={() => setSelectedId(null)}>
      <div className="gh-summary-strip" onClick={e => e.stopPropagation()}>
        <span>{countLabel(model.agents.length, '1 agent', '{0} agents')}</span>
        <span>{msg('{0} contested', model.contested.length)}</span>
        {model.totalConflicts > 0 && <span className="conflict">{countLabel(model.totalConflicts, '1 conflict', '{0} conflicts')}</span>}
        {model.overflowFiles > 0 && <span className="muted">{msg('+{0} more files', model.overflowFiles)}</span>}
        <button type="button" className="gh-strip-btn" onClick={() => onDrillSwimlane()}><Icon name="layers" size={12} /><span>{msg('Open Swimlane')}</span></button>
      </div>
      <div className="gh-stage">
        <svg className="gh-svg" viewBox={`0 0 ${layout.width} ${layout.height}`} preserveAspectRatio="xMidYMid meet">
          <defs>
            <marker id="gh-takeover-arrow" viewBox="0 0 10 10" refX="8" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto">
              <path d="M0 1.2 L9 5 L0 8.8 Z" fill="#10b981" />
            </marker>
          </defs>
          <HotspotHullsLayer layout={layout} hasCore={model.contested.length > 0} />
          <HotspotEdgesLayer edges={model.edges} layout={layout} hasCore={model.contested.length > 0} activeId={activeId} connectedEdges={connectedEdges} onSelectEdge={setSelectedId} />
          <HotspotAgentsLayer agents={model.agents} view={view} />
          <HotspotContestedLayer contested={model.contested} view={view} />
          <HotspotOuterLayer outer={model.outer} view={view} />
        </svg>
      </div>
      <div className="gh-legend" aria-hidden="true">
        <span><i className="sw write" />{msg('Accepted write')}</span>
        <span><i className="sw conflict" />{msg('CAS conflict')}</span>
        <span><i className="sw takeover" />{msg('Handoff takeover')}</span>
        <span><i className="sw read" />{uiText('Read-only')}</span>
      </div>
      {selectedFile && <HotspotFileDrawer file={selectedFile} agentBySession={agentBySession} actions={actions} />}
      {selectedAgent && <HotspotAgentDrawer agent={selectedAgent} files={allFiles} handoffs={model.handoffs} agentBySession={agentBySession} actions={actions} />}
    </section>
  );
}
