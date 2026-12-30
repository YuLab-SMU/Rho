import { useEffect, useMemo, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { GraphNode } from '../src/work-graph.js';
import type {
  CompiledGraph,
  EdgeAtom,
  GraphTopologyId,
  NodeAtom,
} from '../src/graph/grammar.js';
import {
  layoutTopology,
  type PlacedAnnotation,
  type PlacedNode,
  type PlacedRegion,
  type RoutedEdge,
  type TopologyScene,
} from '../src/graph/topology-layout.js';
import { readPreview, type Preview } from './previews.js';
import { canCapture } from './canvas.js';
import { Icon } from './icons.js';
import { uiText } from './i18n/messages.js';
import './graph-network.css';

// Palette uses CSS custom properties so dark mode automatically shifts to luminous WCAG AA hues
// and NEVER overloads status crimson/red for decorative stream identity!
const PALETTE_VARS = ['var(--gn-p0)', 'var(--gn-p1)', 'var(--gn-p2)', 'var(--gn-p3)', 'var(--gn-p4)', 'var(--gn-p5)'] as const;

export type ZoomLod = 'macro' | 'meso' | 'micro';

export interface GraphNetworkCanvasProps {
  graph: CompiledGraph;
  topology: Exclude<GraphTopologyId, 'arcs'>;
  focalId: string | null;
  selected: string | null;
  hovered: string | null;
  searchMatchedIds: ReadonlySet<string> | null;
  inspectorOpen?: boolean;
  liveLineId?: string | null;
  liveFilePath?: string | null;
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  newestFileNode: (path: string) => GraphNode | undefined;
  onSelect: (selectId: string | null) => void;
  onHover: (nodeId: string | null) => void;
  onToggleBundle: (bundleKey: string) => void;
  onFocusOrbit: (nodeId: string) => void;
  onExitOrbit: () => void;
  onDrillArcs: (filePath?: string) => void;
  topOverlay?: ReactNode;
}

function colorAt(idx: number): string {
  return PALETTE_VARS[Math.abs(idx) % PALETTE_VARS.length]!;
}

function edgeStrokeColor(e: EdgeAtom): string {
  switch (e.tone) {
    case 'conflict': return 'var(--gn-danger)';
    case 'takeover': return 'var(--gn-takeover)';
    case 'blocked': return 'var(--gn-warn)';
    case 'supersede': return 'var(--gn-supersede)';
    case 'scratch': return 'var(--gn-scratch)';
    case 'epistemic': return 'var(--gn-epistemic)';
    case 'flow': return 'var(--gn-flow)';
    default: return 'var(--gn-edge)';
  }
}

function edgeMarkerEnd(e: EdgeAtom): string | undefined {
  if (!e.directed) return undefined;
  if (e.tone === 'conflict') return 'url(#gn-arrow-danger)';
  if (e.tone === 'takeover') return 'url(#gn-arrow-takeover)';
  if (e.tone === 'supersede') return 'url(#gn-arrow-supersede)';
  if (e.tone === 'scratch') return 'url(#gn-arrow-scratch)';
  if (e.tone === 'flow') return 'url(#gn-arrow-flow)';
  return 'url(#gn-arrow-neutral)';
}

function localizedRegionLabel(reg: PlacedRegion): string {
  if (reg.labelKey === 'orbit-1') return uiText("Direct · 1 hop");
  if (reg.labelKey === 'orbit-2') return uiText("Blast radius · 2 hops");
  if (reg.labelKey === 'scratch-thicket') return uiText("Discarded / scratch exploration ({0})", reg.labelCount ?? 0);
  return reg.label;
}

function MicroFigureMedallion({
  client,
  snapshot,
  node,
  path,
}: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  node?: GraphNode;
  path: string;
}) {
  const canReadDisk = !node?.resource && canCapture(snapshot);
  const version = node?.resource
    ? `${node.resource.id}@${node.resource.version}`
    : `${path}@${node?.bytes ?? 0}:${node?.modifiedAt ?? ''}`;
  const [read, setRead] = useState<{ version: string; preview: Preview } | null>(null);
  useEffect(() => {
    if ((!node?.resource && !canReadDisk) || read?.version === version) return;
    let alive = true;
    readPreview(client, snapshot, {
      path,
      bytes: node?.bytes,
      modifiedAt: node?.modifiedAt,
      resource: node?.resource
        ? { ...node.resource, kind: snapshot.resources.find(r => r.id === node.resource!.id)?.kind ?? 'file' }
        : undefined,
    }).then(preview => { if (alive) setRead({ version, preview }); });
    return () => { alive = false; };
  }, [version, canReadDisk, path]);
  if (!read || read.preview.kind !== 'image') return null;
  return (
    <span className="gn-fig-thumb" aria-hidden="true">
      <img src={read.preview.url} alt="" />
    </span>
  );
}

// Pure SVG Geometric Node Primitives — 100% distinct pre-attentive silhouettes (ZERO overloaded bullseyes!)
function renderNodePrimitive(
  pn: PlacedNode,
  isSelected: boolean,
  isFocal: boolean,
  isLive: boolean,
  topology: Exclude<GraphTopologyId, 'arcs'>,
) {
  const { atom, x, y, r } = pn;
  const hue = colorAt(atom.colorIndex);
  const hasAlert = atom.conflicts > 0 || atom.epistemicStatus === 'conflict';
  const hasWarn = atom.blockedHandoffs > 0 || atom.epistemicStatus === 'unknown' || atom.updatedLater;

  if (atom.primitive === 'ring-agent') {
    // Double orbital ring + core dot — EXCLUSIVELY for Agent / Workstream hubs!
    const ringColor = hasAlert ? 'var(--gn-danger)' : hue;
    return (
      <g className="gn-mark-agent" transform={`translate(${x},${y})`}>
        {(isFocal || isSelected || isLive || atom.active) && (
          <circle r={r + 7} className="gn-halo" stroke={ringColor} />
        )}
        <circle r={r} className="gn-ring-outer" stroke={ringColor} strokeDasharray={atom.isQuiet ? '3 3' : undefined} />
        <circle r={Math.max(4.5, r * 0.52)} className="gn-ring-core" fill={ringColor} />
        {hasAlert && <circle cx={r * 0.72} cy={-r * 0.72} r={4.2} className="gn-alert-pip" />}
      </g>
    );
  }

  if (atom.primitive === 'transform-code') {
    // Crisp hollow hexagon — EXCLUSIVELY for Scripts / Code transforms!
    const s = r * 1.06;
    const pts = `0,${-s} ${s * 0.9},${-s * 0.4} ${s * 0.9},${s * 0.4} 0,${s} ${-s * 0.9},${s * 0.4} ${-s * 0.9},${-s * 0.4}`;
    const stroke = hasAlert ? 'var(--gn-danger)' : hue;
    return (
      <g className="gn-mark-code" transform={`translate(${x},${y})`}>
        {(isFocal || isSelected) && <circle r={r + 6} className="gn-halo" stroke={stroke} />}
        <polygon points={pts} className="gn-poly-code" stroke={stroke} />
        <path d={`M${-s * 0.3},${-s * 0.16} L${-s * 0.46},0 L${-s * 0.3},${s * 0.16} M${s * 0.3},${-s * 0.16} L${s * 0.46},0 L${s * 0.3},${s * 0.16}`}
          fill="none" stroke={stroke} strokeWidth={1.35} strokeLinecap="round" strokeLinejoin="round" />
      </g>
    );
  }

  if (atom.primitive === 'artifact-figure') {
    // Framed viewfinder square with inner chart mountain line — EXCLUSIVELY for Figures / Plots!
    const s = Math.max(8, r * 0.96);
    const stroke = hasAlert ? 'var(--gn-danger)' : hue;
    return (
      <g className="gn-mark-figure" transform={`translate(${x},${y})`}>
        {(isFocal || isSelected || isLive) && <rect x={-s - 5} y={-s - 5} width={(s + 5) * 2} height={(s + 5) * 2} rx={6} className="gn-halo" stroke={stroke} />}
        <rect x={-s} y={-s} width={s * 2} height={s * 2} rx={3.5} className="gn-fig-frame" stroke={stroke} />
        <path d={`M${-s * 0.56},${s * 0.38} L${-s * 0.16},${-s * 0.18} L${s * 0.12},${s * 0.12} L${s * 0.42},${-s * 0.28} L${s * 0.62},${s * 0.38}`}
          fill="none" stroke={stroke} strokeWidth={1.5} strokeLinecap="round" strokeLinejoin="round" />
        <circle cx={-s * 0.34} cy={-s * 0.36} r={1.6} fill={stroke} />
        {hasAlert && <circle cx={s} cy={-s} r={3.8} className="gn-alert-pip" />}
      </g>
    );
  }

  if (atom.primitive === 'artifact-output') {
    // Wide horizontal table card with header rule — inside Catchment swimlanes keep producing team's hue;
    // in Communities/Radial mark cross-community bridge tables with cyan so they stand apart outside hulls!
    const rw = Math.max(10, r * 1.12);
    const rh = Math.max(6.8, r * 0.72);
    const useBridgeHue = atom.isBridgeHub && topology !== 'catchment';
    const stroke = hasAlert ? 'var(--gn-danger)' : hasWarn ? 'var(--gn-warn)' : useBridgeHue ? 'var(--gn-bridge)' : hue;
    return (
      <g className="gn-mark-output" transform={`translate(${x},${y})`}>
        {(isFocal || isSelected || isLive) && <rect x={-rw - 5} y={-rh - 5} width={(rw + 5) * 2} height={(rh + 5) * 2} rx={6} className="gn-halo" stroke={stroke} />}
        <rect x={-rw} y={-rh} width={rw * 2} height={rh * 2} rx={3} className="gn-output-rect" stroke={stroke} />
        <line x1={-rw + 2} y1={-rh * 0.25} x2={rw - 2} y2={-rh * 0.25} stroke={stroke} strokeWidth={1.1} strokeOpacity={0.55} />
        <line x1={-rw * 0.15} y1={-rh * 0.25} x2={-rw * 0.15} y2={rh - 1.5} stroke={stroke} strokeWidth={1} strokeOpacity={0.35} />
        {hasAlert && <circle cx={rw} cy={-rh} r={3.8} className="gn-alert-pip" />}
      </g>
    );
  }

  if (atom.primitive === 'choice-fork') {
    // Octagon / decision gate mark — EXCLUSIVELY for Methodological Choices!
    const s = r * 1.1;
    const isSuperseded = atom.epistemicStatus === 'choice-superseded';
    const stroke = isSuperseded ? 'var(--gn-muted-ink)' : 'var(--gn-choice)';
    const pts = `${-s * 0.45},${-s} ${s * 0.45},${-s} ${s},${-s * 0.45} ${s},${s * 0.45} ${s * 0.45},${s} ${-s * 0.45},${s} ${-s},${s * 0.45} ${-s},${-s * 0.45}`;
    return (
      <g className="gn-mark-choice" transform={`translate(${x},${y})`}>
        {(isFocal || isSelected) && <circle r={s + 5} className="gn-halo" stroke={stroke} />}
        <polygon points={pts} className="gn-beacon-shape" fill={isSuperseded ? 'var(--surface)' : 'var(--gn-choice)'} stroke={stroke} strokeDasharray={isSuperseded ? '3 2.5' : undefined} />
        {!isSuperseded && <path d={`M${-s * 0.32},${s * 0.25} L0,${-s * 0.25} L${s * 0.32},${s * 0.25}`} fill="none" stroke="var(--surface)" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />}
        {isSuperseded && <line x1={-s * 0.65} y1={s * 0.65} x2={s * 0.65} y2={-s * 0.65} stroke="var(--gn-supersede)" strokeWidth={1.7} />}
      </g>
    );
  }

  if (atom.primitive === 'epistemic-beacon') {
    // Crisp diamond — EXCLUSIVELY for Scientific Claims / Findings!
    // Unchecked (`unknown`) uses slate-indigo dotted diamond + `?` (NEVER amber — zero collision with Scratch!)
    const s = r * 1.12;
    const pts = `0,${-s} ${s},0 0,${s} ${-s},0`;
    const status = atom.epistemicStatus;
    const stroke = status === 'conflict'
      ? 'var(--gn-danger)'
      : status === 'unknown'
        ? 'var(--gn-choice)'
        : status === 'match'
          ? 'var(--gn-match)'
          : 'var(--gn-muted-ink)';
    const fill = status === 'conflict' ? 'var(--gn-danger)' : 'var(--surface)';
    return (
      <g className="gn-mark-claim" transform={`translate(${x},${y})`} data-epistemic={status ?? 'note'}>
        {(isFocal || isSelected || status === 'conflict') && (
          <circle r={s + 5} className={'gn-halo' + (status === 'conflict' ? ' danger' : '')} stroke={stroke} />
        )}
        <polygon points={pts} className="gn-beacon-shape" fill={fill} stroke={stroke} strokeDasharray={status === 'unknown' ? '3 2.5' : undefined} />
        {status === 'match' && <circle r={3.2} fill="var(--gn-match)" />}
        {status === 'unknown' && (
          <text textAnchor="middle" dominantBaseline="central" className="gn-claim-q" fill="var(--gn-choice)">?</text>
        )}
        {status === 'conflict' && <path d={`M0,${-s * 0.38} L0,${s * 0.1} M0,${s * 0.34} L0,${s * 0.38}`} stroke="var(--surface)" strokeWidth={1.8} strokeLinecap="round" />}
      </g>
    );
  }

  if (atom.primitive === 'ghost-leaf') {
    // Open dotted circle — EXCLUSIVELY for `.rho/scratch/*` discarded explorations!
    return (
      <g className="gn-mark-scratch" transform={`translate(${x},${y})`}>
        {(isFocal || isSelected) && <circle r={r + 5} className="gn-halo" stroke="var(--gn-warn)" />}
        <circle r={r} className="gn-ghost-circle" />
      </g>
    );
  }

  if (atom.primitive === 'cluster-stack') {
    return (
      <g className="gn-mark-bundle" transform={`translate(${x},${y})`}>
        <circle r={r + 2.5} className="gn-stack-outer" stroke={hue} />
        <circle r={r - 1.5} className="gn-stack-inner" stroke={hue} />
        <text className="gn-stack-count" textAnchor="middle" dominantBaseline="central">
          {atom.paths?.length ?? atom.weight}
        </text>
      </g>
    );
  }

  // `scaled-data`: Pure solid slate circle (NO concentric bullseye halo — NEVER confused with Agents!)
  // Shared cross-community bridge hubs get 4 crisp radial compass ticks instead of an outer ring!
  const fill = hasAlert ? 'var(--gn-danger)' : atom.isBridgeHub ? 'var(--gn-bridge)' : 'var(--gn-data-fill)';
  const tickIn = r + 2.5;
  const tickOut = r + 6;
  return (
    <g className="gn-mark-data" transform={`translate(${x},${y})`}>
      {(isFocal || isSelected) && <circle r={r + 5.5} className="gn-halo" stroke={hue} />}
      {atom.isBridgeHub && (
        <g stroke={fill} strokeWidth={1.6} strokeLinecap="round" opacity={0.85}>
          <line x1={0} y1={-tickIn} x2={0} y2={-tickOut} />
          <line x1={0} y1={tickIn} x2={0} y2={tickOut} />
          <line x1={-tickIn} y1={0} x2={-tickOut} y2={0} />
          <line x1={tickIn} y1={0} x2={tickOut} y2={0} />
        </g>
      )}
      <circle r={r} className="gn-data-solid" fill={fill} />
    </g>
  );
}

export function GraphNetworkCanvas({
  graph,
  topology,
  focalId,
  selected,
  hovered,
  searchMatchedIds,
  inspectorOpen = false,
  liveLineId,
  liveFilePath,
  client,
  snapshot,
  newestFileNode,
  onSelect,
  onHover,
  onToggleBundle,
  onFocusOrbit,
  onExitOrbit,
  onDrillArcs,
  topOverlay,
}: GraphNetworkCanvasProps) {
  const wrapRef = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ width: 1120, height: 680 });
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });
  const [legendOpen, setLegendOpen] = useState(false);
  const [hoveredEdgeId, setHoveredEdgeId] = useState<string | null>(null);
  const userTouchedRef = useRef(false);
  const dragRef = useRef<{ sx: number; sy: number; vx: number; vy: number; moved: boolean } | null>(null);

  const selectedAtomId = useMemo(() => {
    if (!selected) return null;
    if (graph.nodeById.has(selected)) return selected;
    const bySelect = graph.nodes.find(n => n.selectId === selected || (n.path && selected.endsWith('|' + n.path)));
    return bySelect?.id ?? null;
  }, [graph, selected]);

  const pinnedIds = useMemo(() => {
    const s = new Set<string>();
    if (selectedAtomId) s.add(selectedAtomId);
    if (hovered) s.add(hovered);
    if (focalId) s.add(focalId);
    if (searchMatchedIds && searchMatchedIds.size <= 10) {
      for (const id of searchMatchedIds) s.add(id);
    }
    return s;
  }, [selectedAtomId, hovered, focalId, searchMatchedIds]);

  const scene: TopologyScene = useMemo(
    () => layoutTopology(graph, topology, { focalId, pinnedIds }),
    [graph, topology, focalId, pinnedIds],
  );

  useEffect(() => {
    const el = wrapRef.current;
    if (!el) return;
    const measure = () => {
      const r = el.getBoundingClientRect();
      if (r.width > 100 && r.height > 100) setBox({ width: r.width, height: r.height });
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const fitView = (sc: TopologyScene, dims = box, rightReserved = inspectorOpen ? Math.min(410, Math.round(dims.width * 0.36)) : 0) => {
    const padX = 28;
    const padTop = 22;
    // Reserve 58px at bottom so no bottom swimlane border or label EVER touches the footer legend / zoom HUD!
    const padBottom = 58;
    const availW = Math.max(240, dims.width - rightReserved - padX * 2);
    const availH = Math.max(180, dims.height - padTop - padBottom);
    const scaleX = availW / Math.max(1, sc.width);
    const scaleY = availH / Math.max(1, sc.height);
    const k = Number(Math.max(0.45, Math.min(1.18, Math.min(scaleX, scaleY))).toFixed(3));
    const x = Math.round(padX + (availW - sc.width * k) / 2);
    const y = Math.round(padTop + (availH - sc.height * k) / 2);
    setView({ x, y, k });
  };

  useEffect(() => {
    userTouchedRef.current = false;
    fitView(scene, box);
  }, [topology, scene.focalId, scene.width, scene.height, box.width, box.height, inspectorOpen]);

  // Clean, leak-free neighborhood spotlight: walks ONLY directed upstream & downstream chains from
  // the focal node (never jumps sideways through shared inputs into unrelated teams' scripts!).
  const spotlightId = hovered ?? selectedAtomId;
  const spotlight = useMemo(() => {
    if (!spotlightId && !hoveredEdgeId && !searchMatchedIds) return null;
    const activeNodes = new Set<string>();
    const activeEdges = new Set<string>();
    if (searchMatchedIds) {
      for (const id of searchMatchedIds) activeNodes.add(id);
    }
    if (hoveredEdgeId) {
      const edge = scene.edges.find(e => e.atom.id === hoveredEdgeId);
      if (edge) {
        activeEdges.add(edge.atom.id);
        activeNodes.add(edge.atom.from);
        activeNodes.add(edge.atom.to);
      }
    }
    if (spotlightId && scene.nodeById.has(spotlightId)) {
      activeNodes.add(spotlightId);
      const down1: string[] = [];
      const up1: string[] = [];
      for (const e of scene.edges) {
        if (e.atom.from === spotlightId) {
          activeEdges.add(e.atom.id);
          activeNodes.add(e.atom.to);
          down1.push(e.atom.to);
        } else if (e.atom.to === spotlightId) {
          activeEdges.add(e.atom.id);
          activeNodes.add(e.atom.from);
          up1.push(e.atom.from);
        }
      }
      // 2nd hop strictly follows direction (downstream continues downstream; upstream continues upstream!)
      for (const e of scene.edges) {
        if (down1.includes(e.atom.from) && e.atom.directed) {
          activeEdges.add(e.atom.id);
          activeNodes.add(e.atom.to);
        }
        if (up1.includes(e.atom.to) && e.atom.directed) {
          activeEdges.add(e.atom.id);
          activeNodes.add(e.atom.from);
        }
      }
    }
    return { nodes: activeNodes, edges: activeEdges };
  }, [spotlightId, hoveredEdgeId, searchMatchedIds, scene]);

  // Never drop labels to Macro on small graphs (<= 8 nodes) OR inside Impact Orbit (ego blast-radius view)!
  const lod: ZoomLod = (scene.nodes.length <= 8 || topology === 'radial')
    ? (view.k >= 1.26 ? 'micro' : 'meso')
    : (view.k < 0.64 ? 'macro' : view.k >= 1.26 ? 'micro' : 'meso');

  const onWheel = (e: React.WheelEvent) => {
    if (!wrapRef.current) return;
    e.preventDefault();
    userTouchedRef.current = true;
    const rect = wrapRef.current.getBoundingClientRect();
    const px = e.clientX - rect.left;
    const py = e.clientY - rect.top;
    const factor = e.deltaY < 0 ? 1.12 : 1 / 1.12;
    setView(prev => {
      const nextK = Math.max(0.35, Math.min(2.2, Number((prev.k * factor).toFixed(3))));
      const ratio = nextK / prev.k;
      return { k: nextK, x: Math.round(px - (px - prev.x) * ratio), y: Math.round(py - (py - prev.y) * ratio) };
    });
  };

  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    const target = e.target as HTMLElement;
    if (target.closest('button, a, input, select, .gn-hud, .gn-orbit-bar, .gn-focus-pill, .gn-legend-pop')) return;
    dragRef.current = { sx: e.clientX, sy: e.clientY, vx: view.x, vy: view.y, moved: false };
    (e.currentTarget as HTMLElement).setPointerCapture(e.pointerId);
  };

  const onPointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    if (!d) return;
    const dx = e.clientX - d.sx;
    const dy = e.clientY - d.sy;
    if (Math.hypot(dx, dy) > 4) d.moved = true;
    if (d.moved) {
      userTouchedRef.current = true;
      setView(v => ({ ...v, x: d.vx + dx, y: d.vy + dy }));
    }
  };

  const onPointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (!d.moved && !(e.target as HTMLElement).closest('[data-node], .gn-edge-hit')) {
      onSelect(null);
    }
  };

  const zoomStep = (mult: number) => {
    userTouchedRef.current = true;
    setView(prev => {
      const nextK = Math.max(0.35, Math.min(2.2, Number((prev.k * mult).toFixed(3))));
      const cx = box.width / 2;
      const cy = box.height / 2;
      const ratio = nextK / prev.k;
      return { k: nextK, x: Math.round(cx - (cx - prev.x) * ratio), y: Math.round(cy - (cy - prev.y) * ratio) };
    });
  };

  const handleNodeClick = (atom: NodeAtom) => {
    if (atom.entityKind === 'bundle' && atom.bundleKey) {
      onToggleBundle(atom.bundleKey);
      return;
    }
    onSelect(selectedAtomId === atom.id ? null : atom.selectId);
  };

  const handleEdgeClick = (edge: RoutedEdge) => {
    const e = edge.atom;
    if (e.relation === 'conflicts' || e.relation === 'takeover' || e.relation === 'handoff-blocked' || e.relation === 'cowrites') {
      onDrillArcs(e.paths[0]);
      return;
    }
    if (e.paths[0]) {
      const fileNode = graph.nodes.find(n => n.path === e.paths[0]);
      if (fileNode) { onSelect(fileNode.selectId); return; }
    }
    const targetNode = graph.nodeById.get(e.to);
    if (targetNode) onSelect(targetNode.selectId);
  };

  const focalAtom = scene.focalId ? graph.nodeById.get(scene.focalId) ?? null : null;
  const selectedAtom = selectedAtomId ? graph.nodeById.get(selectedAtomId) ?? null : null;

  return (
    <div
      ref={wrapRef}
      className={'graph-canvas gn-canvas' + (spotlight ? ' spotlighting' : '')}
      data-topology={topology}
      data-lod={lod}
      tabIndex={0}
      onWheel={onWheel}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onKeyDown={e => {
        if (e.key === '0') { e.preventDefault(); fitView(scene, box); }
        else if (e.key === '+' || e.key === '=') { e.preventDefault(); zoomStep(1.2); }
        else if (e.key === '-') { e.preventDefault(); zoomStep(1 / 1.2); }
        else if ((e.key === 'f' || e.key === 'F') && selectedAtomId) { e.preventDefault(); onFocusOrbit(selectedAtomId); }
        else if (e.key === 'Escape') {
          if (legendOpen) setLegendOpen(false);
          else if (selected) onSelect(null);
          else if (topology === 'radial') onExitOrbit();
        }
      }}
    >
      {topOverlay}

      {/* Focal Orbit Bar when inside Radial Convergence / Impact Orbit */}
      {topology === 'radial' && focalAtom && scene.blast && (
        <div className="gn-orbit-bar" role="status">
          <span
            className="gn-orbit-dot"
            style={{
              background: focalAtom.isBridgeHub
                ? 'var(--gn-bridge)'
                : focalAtom.entityKind === 'data'
                  ? 'var(--gn-data-fill)'
                  : colorAt(focalAtom.colorIndex),
            }}
            aria-hidden="true"
          />
          <strong className="gn-orbit-name" title={focalAtom.fullTitle}>{focalAtom.title}</strong>
          <span className="gn-orbit-stat">
            {uiText("{0} upstream", scene.blast.upstream1.length + scene.blast.upstream2.length)}
          </span>
          <span className="gn-orbit-stat">
            {uiText("{0} downstream", scene.blast.downstream1.length + scene.blast.downstream2.length)}
          </span>
          {scene.blast.affectedClaims.length > 0 && (
            <span className="gn-orbit-stat accent">
              {scene.blast.affectedClaims.length === 1
                ? uiText("1 claim")
                : uiText("{0} claims", scene.blast.affectedClaims.length)}
            </span>
          )}
          {scene.blast.scratchOffshoots.length > 0 && (
            <span className="gn-orbit-stat warn">
              ⚑ {uiText("{0} scratch", scene.blast.scratchOffshoots.length)}
            </span>
          )}
          <button type="button" className="gn-orbit-btn" onClick={onExitOrbit}>
            {uiText("Back to Flow")}
          </button>
        </div>
      )}

      {/* Selected-node quick "Impact orbit" floating pill */}
      {topology !== 'radial' && selectedAtom && (
        <div className="gn-focus-pill">
          <span className="gn-orbit-name" title={selectedAtom.fullTitle}>{selectedAtom.title}</span>
          <button type="button" className="gn-orbit-btn" onClick={() => onFocusOrbit(selectedAtom.id)}>
            <Icon name="spark" size={12} />
            <span>{uiText("Impact orbit")}</span>
          </button>
          <button type="button" className="gn-clear-btn" aria-label={uiText("Clear selection")} onClick={() => onSelect(null)}>
            <Icon name="close" size={12} />
          </button>
        </div>
      )}

      <div
        className="gn-world"
        style={{
          transform: `translate(${view.x}px, ${view.y}px) scale(${view.k})`,
          width: scene.width,
          height: scene.height,
          '--gn-k': view.k,
        } as CSSProperties}
      >
        <svg
          className="gn-svg"
          width={scene.width}
          height={scene.height}
          viewBox={`0 0 ${scene.width} ${scene.height}`}
          aria-hidden="true"
        >
          <defs>
            <marker id="gn-arrow-neutral" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
              <path d="M1,1.5 L7,4 L1,6.5 z" fill="var(--gn-edge)" />
            </marker>
            <marker id="gn-arrow-flow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M1,1.5 L7,4 L1,6.5 z" fill="var(--gn-flow)" />
            </marker>
            <marker id="gn-arrow-danger" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M1,1.5 L7,4 L1,6.5 z" fill="var(--gn-danger)" />
            </marker>
            <marker id="gn-arrow-takeover" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto-start-reverse">
              <path d="M1,1.5 L7,4 L1,6.5 z" fill="var(--gn-takeover)" />
            </marker>
            <marker id="gn-arrow-supersede" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5.5" markerHeight="5.5" orient="auto-start-reverse">
              <path d="M1,1.5 L7,4 L1,6.5 z" fill="var(--gn-supersede)" />
            </marker>
            <marker id="gn-arrow-scratch" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="5" markerHeight="5" orient="auto-start-reverse">
              <path d="M1,1.8 L6.8,4 L1,6.2 z" fill="var(--gn-scratch)" />
            </marker>
          </defs>

          {/* LAYER 0: SPATIAL REGION ENCLOSURES (strokes & fills below edges; titles lift cleanly to Layer 2.6 ABOVE edges!) */}
          <g className="gn-regions">
            {scene.regions.map(reg => {
              const hue = colorAt(reg.colorIndex);
              if (reg.primitive === 'concentric-orbit' && reg.cx !== undefined && reg.cy !== undefined && reg.r !== undefined) {
                return (
                  <g key={reg.id} className="gn-orbit-ring">
                    <circle cx={reg.cx} cy={reg.cy} r={reg.r} fill="none" stroke="var(--gn-orbit-stroke)" strokeWidth={1.1} strokeDasharray="4 5" />
                  </g>
                );
              }
              if (!reg.pathD) return null;
              return (
                <g key={reg.id} className={'gn-region kind-' + reg.primitive}>
                  <path
                    d={reg.pathD}
                    fill={hue}
                    fillOpacity={reg.primitive === 'community-hull' ? 0.065 : 0.036}
                    stroke={hue}
                    strokeOpacity={0.44}
                    strokeWidth={1.2}
                    strokeDasharray={reg.dashed ? '5 4' : undefined}
                  />
                </g>
              );
            })}
          </g>

          {/* LAYER 1: ATOMIC RELATIONS (whisper-quiet at rest so nodes & typography win figure-ground!) */}
          <g className="gn-edges">
            {scene.edges.map(re => {
              const e = re.atom;
              const isLit = !spotlight || spotlight.edges.has(e.id);
              const isHot = hoveredEdgeId === e.id;
              const isSpotlightEdge = Boolean(spotlight && spotlight.edges.has(e.id));
              const stroke = edgeStrokeColor(e);
              const dash = e.dotted ? '2.5 3.5' : e.dashed ? '6 4' : undefined;
              const showMidTag = Boolean(e.microTag) && (isHot || isLit) && (
                e.tone === 'conflict' || e.tone === 'takeover' || e.tone === 'supersede' || isHot
              );
              return (
                <g
                  key={e.id}
                  className={'gn-edge tone-' + e.tone + (isLit ? ' lit' : ' dim') + (isHot || isSpotlightEdge ? ' hot' : '')}
                >
                  <path
                    d={re.pathD}
                    className="gn-edge-hit"
                    strokeWidth={Math.max(12, e.strokeWidth + 8)}
                    onPointerEnter={() => setHoveredEdgeId(e.id)}
                    onPointerLeave={() => setHoveredEdgeId(prev => prev === e.id ? null : prev)}
                    onClick={ev => { ev.stopPropagation(); handleEdgeClick(re); }}
                  />
                  <path
                    d={re.pathD}
                    className="gn-edge-stroke"
                    stroke={stroke}
                    strokeWidth={isHot || isSpotlightEdge ? Math.min(3.4, e.strokeWidth + 0.6) : Math.min(2.6, e.strokeWidth)}
                    strokeDasharray={dash}
                    markerEnd={edgeMarkerEnd(e)}
                  />
                </g>
              );
            })}
          </g>

          {/* LAYER 1.5: DISPLACED ANNOTATION HAIRLINE LEADERS */}
          <g className="gn-leaders">
            {scene.nodes.map(pn => {
              const ann = scene.annotations.get(pn.atom.id);
              if (!ann?.leader) return null;
              if (!isNodeAnnotationShown(pn.atom, ann, lod, topology, scene, selectedAtomId, hovered, searchMatchedIds)) return null;
              const isLit = !spotlight || spotlight.nodes.has(pn.atom.id);
              return (
                <line
                  key={'ldr:' + pn.atom.id}
                  x1={ann.leader.x1}
                  y1={ann.leader.y1}
                  x2={ann.leader.x2}
                  y2={ann.leader.y2}
                  className={'gn-leader' + (isLit ? '' : ' dim')}
                />
              );
            })}
          </g>

          {/* LAYER 2: ATOMIC GEOMETRIC NODE PRIMITIVES */}
          <g className="gn-nodes">
            {scene.nodes.map(pn => {
              const a = pn.atom;
              const isSel = a.id === selectedAtomId;
              const isFoc = a.id === scene.focalId;
              const isLive = Boolean((liveLineId && a.id === liveLineId) || (liveFilePath && a.path === liveFilePath));
              const isLit = !spotlight || spotlight.nodes.has(a.id);
              return (
                <g
                  key={a.id}
                  className={'gn-node-g' + (isLit ? ' lit' : ' dim') + (isSel ? ' selected' : '')}
                  onPointerEnter={() => onHover(a.id)}
                  onPointerLeave={() => onHover(null)}
                  onClick={ev => { ev.stopPropagation(); handleNodeClick(a); }}
                  onDoubleClick={ev => { ev.stopPropagation(); onFocusOrbit(a.id); }}
                >
                  <circle cx={pn.x} cy={pn.y} r={Math.max(18, pn.r + 7)} className="gn-node-hit" />
                  {renderNodePrimitive(pn, isSel, isFoc, isLive, topology)}
                </g>
              );
            })}
          </g>

          {/* LAYER 2.5: HIGH-SIGNAL EDGE MICRO-TAGS ABOVE NODES (never occluded by adjacent node circles!) */}
          <g className="gn-edge-tags">
            {scene.edges.map(re => {
              const e = re.atom;
              const isLit = !spotlight || spotlight.edges.has(e.id);
              const isHot = hoveredEdgeId === e.id;
              const showMidTag = Boolean(e.microTag) && (isHot || isLit) && (
                e.tone === 'conflict' || e.tone === 'takeover' || e.tone === 'supersede' || isHot
              );
              if (!showMidTag) return null;
              const stroke = edgeStrokeColor(e);
              const isGlyphOnly = e.microTag.length <= 2;
              const tagW = isGlyphOnly ? 22 : e.microTag.length * 8.2 + 18;
              return (
                <g key={'tag:' + e.id} transform={`translate(${re.midX.toFixed(1)},${re.midY.toFixed(1)})`} className={'gn-edge-tag' + (isLit ? '' : ' dim')}>
                  <rect x={-tagW / 2} y={-11} width={tagW} height={22} rx={11} />
                  <text textAnchor="middle" dominantBaseline="central" fill={stroke}>{e.microTag}</text>
                </g>
              );
            })}
          </g>
          {/* LAYER 2.6: REGION & ORBIT CAPTIONS ABOVE EDGES (crisp canvas backing pill — ZERO edges ever slash a cluster title!) */}
          <g className="gn-region-labels">
            {scene.regions.map(reg => {
              const hue = colorAt(reg.colorIndex);
              const caption = localizedRegionLabel(reg);
              if (reg.primitive === 'concentric-orbit') {
                const w = caption.length * 7.6 + 16;
                return (
                  <g key={'cap:' + reg.id}>
                    <rect x={reg.labelX - w / 2} y={reg.labelY - 12} width={w} height={18} rx={5} className="gn-caption-pill" />
                    <text x={reg.labelX} y={reg.labelY} textAnchor="middle" className="gn-region-caption orbit-cap">
                      {caption}
                    </text>
                  </g>
                );
              }
              if (!reg.pathD) return null;
              const align = reg.labelAlign ?? 'middle';
              const estW = caption.length * 8.1 + 18;
              const pillX = align === 'start' ? reg.labelX - 6 : align === 'end' ? reg.labelX - estW + 6 : reg.labelX - estW / 2;
              return (
                <g key={'cap:' + reg.id}>
                  {reg.primitive === 'community-hull' && (
                    <rect x={pillX} y={reg.labelY - 13} width={estW} height={19} rx={6} className="gn-caption-pill" />
                  )}
                  <text
                    x={reg.labelX}
                    y={reg.labelY}
                    textAnchor={align}
                    className="gn-region-caption"
                    fill={hue}
                  >
                    {caption}
                  </text>
                </g>
              );
            })}
            {topology === 'radial' && scene.blast && (
              <g className="gn-orbit-axes">
                {(scene.blast.upstream1.length + scene.blast.upstream2.length) > 0 && (
                  <text x={28} y={76} className="gn-region-caption orbit-cap">{uiText("← Upstream causes")}</text>
                )}
                {(scene.blast.downstream1.length + scene.blast.downstream2.length) > 0 && (
                  <text x={scene.width - 28} y={76} textAnchor="end" className="gn-region-caption orbit-cap">{uiText("Downstream impact →")}</text>
                )}
              </g>
            )}
          </g>
        </svg>

        {/* LAYER 3: STAGE AXIS HEADERS */}
        {scene.stageHeaders.map(sh => (
          <span
            key={sh.stage}
            className="lg-label gn-stage-header"
            style={{ left: sh.x - 80, top: sh.y, width: 160 }}
          >
            {uiText(sh.key)}
            <small>{sh.count}</small>
          </span>
        ))}

        {/* LAYER 4: BORDERLESS COLLISION-SOLVED TYPOGRAPHIC ANNOTATION LAYER */}
        <div className="gn-annotations">
          {scene.nodes.map(pn => {
            const a = pn.atom;
            const ann = scene.annotations.get(a.id);
            if (!ann) return null;
            const isSel = a.id === selectedAtomId;
            const isHov = a.id === hovered;
            const isClaim = a.entityKind === 'claim' || a.entityKind === 'choice';
            const isBundle = a.entityKind === 'bundle';
            const isFile = a.entityKind === 'data' || a.entityKind === 'code' || a.entityKind === 'output' || a.entityKind === 'figure';
            if (!isNodeAnnotationShown(a, ann, lod, topology, scene, selectedAtomId, hovered, searchMatchedIds)) return null;

            const isLit = !spotlight || spotlight.nodes.has(a.id);
            // Figure thumbnail ONLY on explicit selection or hover — never covers neighbor nodes at Micro zoom!
            const showThumb = a.isFigure && a.path && (isSel || isHov);
            const dataKind = isFile ? 'file' : isClaim ? 'claim' : isBundle ? 'bundle' : a.entityKind;
            const cls = [
              'gn-ann',
              `kind-${a.entityKind}`,
              `align-${ann.align}`,
              a.isBridgeHub ? 'is-bridge' : '',
              isClaim ? 'lg-claim' : '',
              isBundle ? 'lg-bundle output' : '',
              isSel ? 'selected' : '',
              isHov ? 'hovered' : '',
              isLit ? 'lit' : 'dim',
            ].filter(Boolean).join(' ');

            // Exact edge-anchored positioning so right-aligned labels NEVER float left or crash right into icons!
            const annStyle: CSSProperties = ann.align === 'right'
              ? { left: ann.x + ann.width, top: ann.y, transform: 'translateX(-100%)', maxWidth: ann.width }
              : ann.align === 'center'
                ? { left: ann.x + ann.width / 2, top: ann.y, transform: 'translateX(-50%)', maxWidth: ann.width }
                : { left: ann.x, top: ann.y, maxWidth: ann.width };

            return (
              <button
                key={'ann:' + a.id}
                type="button"
                className={cls}
                data-node={a.selectId}
                data-kind={dataKind}
                data-check={isClaim && a.epistemicStatus && ['conflict', 'match', 'unknown', 'note'].includes(a.epistemicStatus) ? a.epistemicStatus : undefined}
                aria-pressed={isSel}
                title={a.fullTitle}
                style={annStyle}
                onPointerEnter={() => onHover(a.id)}
                onPointerLeave={() => onHover(null)}
                onClick={ev => { ev.stopPropagation(); handleNodeClick(a); }}
                onDoubleClick={ev => { ev.stopPropagation(); onFocusOrbit(a.id); }}
              >
                <span className="gn-ann-title">{a.title}</span>
                {(() => {
                  // Inside Ramification's enclosed amber scratch hull, omit redundant per-node "scratch" chips!
                  const chips = topology === 'ramification' && a.entityKind === 'scratch'
                    ? a.annotationChips.filter(c => c.toLowerCase() !== 'scratch')
                    : a.annotationChips;
                  const showMeta = Boolean(a.historyNote) || chips.length > 0 || (lod === 'micro' && Boolean(a.subtitle) && a.entityKind !== 'scratch');
                  if (!showMeta) return null;
                  return (
                    <span className="gn-ann-meta">
                      {a.historyNote && <span className="gn-ann-note">{a.historyNote}</span>}
                      {!a.historyNote && chips.slice(0, 2).map(ch => (
                        <span
                          key={ch}
                          className={'gn-ann-chip' + (ch.startsWith('⊗') || ch.startsWith('!') ? ' danger' : ch.startsWith('⚑') || ch.startsWith('✕') ? ' warn' : ch.startsWith('↳') ? ' takeover' : '')}
                        >
                          {ch}
                        </span>
                      ))}
                      {lod === 'micro' && a.subtitle && !a.historyNote && chips.length === 0 && a.entityKind !== 'scratch' && (
                        <span className="gn-ann-sub">{a.subtitle}</span>
                      )}
                    </span>
                  );
                })()}
                {showThumb && a.path && (
                  <MicroFigureMedallion
                    client={client}
                    snapshot={snapshot}
                    node={newestFileNode(a.path)}
                    path={a.path}
                  />
                )}
              </button>
            );
          })}
        </div>
      </div>

      {/* Bottom-Left Structural Profile + Compact Always-Visible Inline Symbol Key */}
      <div className="gn-profile-whisper" aria-live="polite">
        <span>{uiText("{0} nodes · {1} links", scene.nodes.length, scene.edges.length)}</span>
        {graph.profile.scratchCount > 0 && (
          <span className="warn">⚑ {uiText("{0} scratch", graph.profile.scratchCount)}</span>
        )}
        {graph.profile.writeConflicts > 0 && (
          <span className="danger">⊗ {uiText("{0} conflicts", graph.profile.writeConflicts)}</span>
        )}
        <span className="gn-inline-key" aria-hidden="true">
          {scene.nodes.some(n => n.atom.entityKind === 'agent') && <span><i className="k-sym ring" />{uiText("Agent")}</span>}
          {scene.nodes.some(n => n.atom.entityKind === 'data' && !n.atom.isBridgeHub) && <span><i className="k-sym data" />{uiText("Data")}</span>}
          {scene.nodes.some(n => n.atom.isBridgeHub) && (
            <span>
              <svg className="k-svg" width="12" height="12" viewBox="-7 -7 14 14">
                <line x1="0" y1="-6.2" x2="0" y2="-4.2" stroke="var(--gn-bridge)" strokeWidth="1.4" strokeLinecap="round" />
                <line x1="0" y1="4.2" x2="0" y2="6.2" stroke="var(--gn-bridge)" strokeWidth="1.4" strokeLinecap="round" />
                <line x1="-6.2" y1="0" x2="-4.2" y2="0" stroke="var(--gn-bridge)" strokeWidth="1.4" strokeLinecap="round" />
                <line x1="4.2" y1="0" x2="6.2" y2="0" stroke="var(--gn-bridge)" strokeWidth="1.4" strokeLinecap="round" />
                <circle r="3.4" fill="var(--gn-bridge)" />
              </svg>
              {uiText("Bridge")}
            </span>
          )}
          {scene.nodes.some(n => n.atom.entityKind === 'code') && <span><i className="k-sym code" />{uiText("Script")}</span>}
          {scene.nodes.some(n => n.atom.entityKind === 'output' && !n.atom.isBridgeHub) && <span><i className="k-sym output" />{uiText("Table")}</span>}
          {scene.nodes.some(n => n.atom.entityKind === 'figure') && <span><i className="k-sym figure" />{uiText("Figure")}</span>}
          {scene.nodes.some(n => n.atom.entityKind === 'bundle') && <span><i className="k-sym bundle" />{uiText("Bundle")}</span>}
          {scene.nodes.some(n => n.atom.entityKind === 'claim' && n.atom.epistemicStatus === 'match') && (
            <span>
              <svg className="k-svg" width="12" height="12" viewBox="-7 -7 14 14">
                <polygon points="0,-5.5 5.5,0 0,5.5 -5.5,0" fill="var(--surface)" stroke="var(--gn-match)" strokeWidth="1.5" />
                <circle r="1.9" fill="var(--gn-match)" />
              </svg>
              {uiText("Verified")}
            </span>
          )}
          {scene.nodes.some(n => n.atom.entityKind === 'claim' && (n.atom.epistemicStatus === 'note' || !n.atom.epistemicStatus)) && (
            <span><i className="k-sym claim" />{uiText("Claim")}</span>
          )}
          {scene.nodes.some(n => n.atom.entityKind === 'claim' && n.atom.epistemicStatus === 'unknown') && (
            <span>
              <svg className="k-svg" width="12" height="12" viewBox="-7 -7 14 14">
                <polygon points="0,-5.5 5.5,0 0,5.5 -5.5,0" fill="var(--surface)" stroke="var(--gn-choice)" strokeWidth="1.4" strokeDasharray="2 1.5" />
                <text textAnchor="middle" dominantBaseline="central" fontSize="6.5" fontWeight="700" fill="var(--gn-choice)">?</text>
              </svg>
              {uiText("Unchecked")}
            </span>
          )}
          {scene.nodes.some(n => n.atom.entityKind === 'choice' && n.atom.epistemicStatus !== 'choice-superseded') && (
            <span>
              <svg className="k-svg" width="12" height="12" viewBox="-7 -7 14 14">
                <polygon points="-2.5,-5.5 2.5,-5.5 5.5,-2.5 5.5,2.5 2.5,5.5 -2.5,5.5 -5.5,2.5 -5.5,-2.5" fill="var(--gn-choice)" />
                <path d="M-2.2,1.5 L0,-1.6 L2.2,1.5" fill="none" stroke="var(--surface)" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
              </svg>
              {uiText("Choice")}
            </span>
          )}
          {scene.nodes.some(n => n.atom.entityKind === 'choice' && n.atom.epistemicStatus === 'choice-superseded') && (
            <span>
              <svg className="k-svg" width="12" height="12" viewBox="-7 -7 14 14">
                <polygon points="-2.5,-5.5 2.5,-5.5 5.5,-2.5 5.5,2.5 2.5,5.5 -2.5,5.5 -5.5,2.5 -5.5,-2.5" fill="var(--surface)" stroke="var(--gn-muted-ink)" strokeWidth="1.3" strokeDasharray="2 1.5" />
                <line x1="-3.5" y1="3.5" x2="3.5" y2="-3.5" stroke="var(--gn-supersede)" strokeWidth="1.5" />
              </svg>
              {uiText("Superseded")}
            </span>
          )}
          {scene.nodes.some(n => n.atom.epistemicStatus === 'conflict' || n.atom.conflicts > 0) && <span><i className="k-sym conflict" />{uiText("Conflict")}</span>}
          {scene.nodes.some(n => n.atom.entityKind === 'scratch') && <span><i className="k-sym scratch" />{uiText("Scratch")}</span>}
        </span>
        <span className="lod-tag">{lod === 'macro' ? uiText("Macro") : lod === 'micro' ? uiText("Micro") : uiText("Meso")}</span>
      </div>

      {/* Bottom-Right Floating Zoom + Full Grammar Legend */}
      <div className="gn-hud">
        {legendOpen && (
          <div className="gn-legend-pop" role="dialog" aria-label={uiText("Visual grammar legend")}>
            <div className="gn-legend-col">
              <strong>{uiText("Nodes")}</strong>
              <span><i className="sym ring" />{uiText("Agent / workstream")}</span>
              <span><i className="sym data" />{uiText("Input dataset (size = degree)")}</span>
              <span><i className="sym code" />{uiText("Script / transform")}</span>
              <span><i className="sym output" />{uiText("Output table")}</span>
              <span><i className="sym figure" />{uiText("Rendered figure")}</span>
              <span><i className="sym claim" />{uiText("Claim / method choice")}</span>
              <span><i className="sym scratch" />{uiText("Scratch / discarded branch")}</span>
            </div>
            <div className="gn-legend-col">
              <strong>{uiText("Relations & regions")}</strong>
              <span><i className="ln stream" />{uiText("Weighted causal flow")}</span>
              <span><i className="ln conflict" />{uiText("CAS conflict / mismatch")}</span>
              <span><i className="ln takeover" />{uiText("Handoff takeover arc")}</span>
              <span><i className="ln scratch" />{uiText("Exploratory dead-end twig")}</span>
              <span><i className="ln region" />{uiText("Sub-catchment / community")}</span>
            </div>
          </div>
        )}
        <div className="gn-zoom" role="group" aria-label={uiText("Zoom and legend")}>
          <button type="button" className="icon-button" aria-label={uiText("Fit the graph")} title={uiText("Fit (0)")} onClick={() => fitView(scene, box)}>
            <Icon name="fit" size={14} />
          </button>
          <button type="button" className="icon-button" aria-label={uiText("Zoom out")} title={uiText("Zoom out (−)")} onClick={() => zoomStep(1 / 1.2)}>
            <Icon name="minus" size={14} />
          </button>
          <span className="gn-zoom-val">{Math.round(view.k * 100)}%</span>
          <button type="button" className="icon-button" aria-label={uiText("Zoom in")} title={uiText("Zoom in (+)")} onClick={() => zoomStep(1.2)}>
            <Icon name="plus" size={14} />
          </button>
          <span className="gn-zoom-sep" aria-hidden="true" />
          <button
            type="button"
            className={'icon-button' + (legendOpen ? ' active' : '')}
            aria-expanded={legendOpen}
            aria-label={uiText("Visual grammar legend")}
            title={uiText("Visual grammar legend")}
            onClick={() => setLegendOpen(v => !v)}
          >
            <Icon name="info" size={14} />
          </button>
        </div>
      </div>
    </div>
  );
}

function isAnnotationVisible(ann: PlacedAnnotation, lod: ZoomLod, pinned: boolean): boolean {
  if (pinned) return true;
  if (ann.dropped) return false;
  if (lod === 'macro') return ann.visibleAtMacro;
  return ann.visibleAtMeso;
}

function isNodeAnnotationShown(
  a: NodeAtom,
  ann: PlacedAnnotation,
  lod: ZoomLod,
  topology: Exclude<GraphTopologyId, 'arcs'>,
  scene: TopologyScene,
  selectedAtomId: string | null,
  hovered: string | null,
  searchMatchedIds: ReadonlySet<string> | null,
): boolean {
  const isSel = a.id === selectedAtomId;
  const isHov = a.id === hovered;
  const isFoc = a.id === scene.focalId;
  const isSearchHit = Boolean(searchMatchedIds && searchMatchedIds.size <= 10 && searchMatchedIds.has(a.id));
  const isClaim = a.entityKind === 'claim' || a.entityKind === 'choice';
  const isBundle = a.entityKind === 'bundle';
  const pinned = isSel || isHov || isFoc || isSearchHit || (!ann.dropped && (isClaim || isBundle || a.isBridgeHub));
  const skipDupAgentInCluster = topology === 'communities' && a.entityKind === 'agent' && !isSel && !isHov && scene.regions.some(r => r.label === a.title);
  return !skipDupAgentInCluster && isAnnotationVisible(ann, lod, pinned);
}
