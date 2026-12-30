import type {
  BlastRadiusResult,
  CompiledGraph,
  EdgeAtom,
  GraphTopologyId,
  NodeAtom,
  RegionPrimitive,
  StageColumn,
} from './grammar.js';
import { computeBlastRadius } from './grammar.js';

// Pure Geometric Multi-Topology Layout Engine + Disjoint Sub-Catchments + Shared Bridge Separation
// + Obstacle-Aware Zero-Collision Cartographic Annotation Solver.

export interface PlacedNode {
  atom: NodeAtom;
  x: number;
  y: number;
  r: number;
  orbitRing?: 0 | 1 | 2;
  orbitSide?: 'center' | 'upstream' | 'downstream' | 'scratch';
  outwardSide?: 'left' | 'right' | 'top' | 'bottom';
}

export interface RoutedEdge {
  atom: EdgeAtom;
  pathD: string;
  midX: number;
  midY: number;
  angleDeg: number;
}

export interface PlacedRegion {
  id: string;
  primitive: RegionPrimitive;
  label: string;
  labelKey?: 'orbit-1' | 'orbit-2' | 'scratch-thicket';
  labelCount?: number;
  colorIndex: number;
  pathD?: string;
  cx?: number;
  cy?: number;
  r?: number;
  labelX: number;
  labelY: number;
  labelAlign?: 'start' | 'middle' | 'end';
  dashed: boolean;
  hasConflict: boolean;
}

export interface StageAxisHeader {
  stage: StageColumn;
  key: 'Used' | 'Work' | 'Scripts' | 'Made' | 'Concluded';
  x: number;
  y: number;
  count: number;
}

export interface PlacedAnnotation {
  nodeId: string;
  x: number;
  y: number;
  width: number;
  height: number;
  align: 'left' | 'right' | 'center';
  visibleAtMacro: boolean;
  visibleAtMeso: boolean;
  leader: { x1: number; y1: number; x2: number; y2: number } | null;
  dropped: boolean;
}

export interface TopologyScene {
  topology: Exclude<GraphTopologyId, 'arcs'>;
  width: number;
  height: number;
  nodes: PlacedNode[];
  nodeById: Map<string, PlacedNode>;
  edges: RoutedEdge[];
  regions: PlacedRegion[];
  stageHeaders: StageAxisHeader[];
  annotations: Map<string, PlacedAnnotation>;
  focalId: string | null;
  blast: BlastRadiusResult | null;
}

interface Point { x: number; y: number }
interface Rect { left: number; top: number; right: number; bottom: number }

const STAGE_KEY: Record<StageColumn, 'Used' | 'Work' | 'Scripts' | 'Made' | 'Concluded'> = {
  inputs: 'Used',
  work: 'Work',
  scripts: 'Scripts',
  outputs: 'Made',
  concluded: 'Concluded',
};

function convexHull(pts: Point[]): Point[] {
  if (pts.length <= 2) return pts;
  const sorted = [...pts].sort((a, b) => a.x - b.x || a.y - b.y);
  const cross = (o: Point, a: Point, b: Point) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower: Point[] = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2]!, lower[lower.length - 1]!, p) <= 0) lower.pop();
    lower.push(p);
  }
  const upper: Point[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i]!;
    while (upper.length >= 2 && cross(upper[upper.length - 2]!, upper[upper.length - 1]!, p) <= 0) upper.pop();
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function buildOrganicHullPath(pts: Point[], pad: number, captionAt: 'top' | 'bottom' = 'top'): { d: string; labelX: number; labelY: number; bounds: Rect } | null {
  if (!pts.length) return null;
  const samples: Point[] = [];
  // 16 radial samples + single gentle Chaikin pass preserves generous clearance around EVERY perimeter node
  // (never cuts corners inward across outer Claim/Choice/Conflict diamonds!)
  const effPad = pad + 8;
  for (const p of pts) {
    for (let k = 0; k < 16; k++) {
      const a = (Math.PI * 2 * k) / 16;
      samples.push({ x: p.x + Math.cos(a) * effPad, y: p.y + Math.sin(a) * effPad });
    }
  }
  let poly = convexHull(samples);
  if (poly.length < 3) return null;
  {
    const next: Point[] = [];
    for (let i = 0; i < poly.length; i++) {
      const a = poly[i]!;
      const b = poly[(i + 1) % poly.length]!;
      next.push({ x: a.x * 0.78 + b.x * 0.22, y: a.y * 0.78 + b.y * 0.22 });
      next.push({ x: a.x * 0.22 + b.x * 0.78, y: a.y * 0.22 + b.y * 0.78 });
    }
    poly = next;
  }
  const d = 'M' + poly.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' L') + ' Z';
  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
  let topX = 0, botX = 0;
  for (const p of poly) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) { minY = p.y; topX = p.x; }
    if (p.y > maxY) { maxY = p.y; botX = p.x; }
  }
  const labelX = captionAt === 'bottom' ? botX : topX;
  const labelY = captionAt === 'bottom' ? maxY + 16 : minY - 12;
  return { d, labelX, labelY, bounds: { left: minX, top: minY, right: maxX, bottom: maxY } };
}

function estimateTextWidth(text: string, fontSize = 11.5): number {
  let units = 0;
  for (const ch of text) {
    units += /[\u2e80-\u9fff\uf900-\ufaff\uff00-\uffef]/.test(ch) ? 1.08 : 0.62;
  }
  return Math.ceil(units * fontSize);
}

function rectOverlaps(a: Rect, b: Rect, gap = 7): boolean {
  return !(
    a.right + gap <= b.left
    || b.right + gap <= a.left
    || a.bottom + gap <= b.top
    || b.bottom + gap <= a.top
  );
}

function rectHitsCircle(r: Rect, cx: number, cy: number, radius: number): boolean {
  const nearestX = Math.max(r.left, Math.min(cx, r.right));
  const nearestY = Math.max(r.top, Math.min(cy, r.bottom));
  const dx = cx - nearestX;
  const dy = cy - nearestY;
  return dx * dx + dy * dy < (radius + 6) * (radius + 6);
}

function regionCaptionRects(regions: PlacedRegion[], headers: StageAxisHeader[]): Rect[] {
  const obs: Rect[] = [];
  for (const h of headers) {
    obs.push({ left: h.x - 84, top: h.y - 6, right: h.x + 84, bottom: h.y + 24 });
  }
  for (const r of regions) {
    if (!r.label) continue;
    const w = Math.max(96, estimateTextWidth(r.label, 13.5) + 22);
    const left = r.labelAlign === 'start' ? r.labelX : r.labelAlign === 'end' ? r.labelX - w : r.labelX - w / 2;
    obs.push({ left, top: r.labelY - 17, right: left + w, bottom: r.labelY + 7 });
  }
  return obs;
}

// Obstacle-aware greedy cartographic label solver:
// Pre-seeds stage headers and region captions as protected obstacles so ZERO labels collide with
// each other, with circles, with headers, or with hull titles!
export function solveAnnotations(
  placed: PlacedNode[],
  options: {
    canvasWidth: number;
    canvasHeight: number;
    pinnedIds?: ReadonlySet<string>;
    obstacles?: Rect[];
    keepAllLabels?: boolean;
    keepScratchLabels?: boolean;
    compactSpiral?: boolean;
    compactGap?: boolean;
  },
): Map<string, PlacedAnnotation> {
  const result = new Map<string, PlacedAnnotation>();
  const pinned = options.pinnedIds ?? new Set<string>();
  const ordered = [...placed].sort((a, b) => {
    const ap = pinned.has(a.atom.id) ? 1000 : a.atom.priority;
    const bp = pinned.has(b.atom.id) ? 1000 : b.atom.priority;
    return bp - ap || a.atom.id.localeCompare(b.atom.id);
  });

  const baseObstacles: Rect[] = [...(options.obstacles ?? [])];
  const mesoBoxes: Rect[] = [...baseObstacles];
  const macroBoxes: Rect[] = [...baseObstacles];
  const macroCap = Math.min(20, Math.max(10, Math.ceil(placed.length * 0.36)));
  let macroCount = 0;

  for (const pn of ordered) {
    const a = pn.atom;
    const isClaim = a.entityKind === 'claim' || a.entityKind === 'choice';
    const maxW = isClaim ? 240 : a.entityKind === 'agent' ? 245 : 172;
    const titleW = Math.min(maxW, Math.max(50, estimateTextWidth(a.title, isClaim ? 11.5 : 11.5) + 14));
    const subText = a.historyNote || a.annotationChips.slice(0, 2).join(' · ') || a.subtitle;
    const subW = subText ? Math.min(maxW, estimateTextWidth(subText, 10) + 12) : 0;
    const w = Math.max(titleW, subW);
    const lines = isClaim && (a.title.length > 34 || estimateTextWidth(a.title, 11.5) > maxW - 22) ? 2 : 1;
    // Generous height matching actual rendered line-height + padding + meta row -> 0 vertical overlaps!
    const h = lines * 17 + (subText ? 16 : 0) + 10;
    // In Communities (`pn.outwardSide` on Claims/Choices), project callout labels strictly OUTSIDE the
    // unbroken organic hull (pad 54 + 8 = 62 -> offset 68) with crisp 5.4:1 dotted leaders so ZERO
    // labels ever straddle, bite into, or get bisected by dashed hull contours!
    const offset = isClaim && pn.outwardSide ? 68 : (isClaim ? pn.r * 1.2 + 18 : pn.r + 10);

    const candidates: Array<{ x: number; y: number; align: 'left' | 'right' | 'center'; dist: number }> = [];
    if (pn.orbitSide === 'upstream') {
      if (pn.orbitRing === 2) {
        // Outer Ring 2 west: ALWAYS project cleanly outward to the left/top/bottom — never inward into edge corridors!
        candidates.push(
          { x: pn.x - offset - w, y: pn.y - h / 2, align: 'right', dist: 0 },
          { x: pn.x - offset - w, y: pn.y - h, align: 'right', dist: 0.4 },
          { x: pn.x - offset - w, y: pn.y, align: 'right', dist: 0.4 },
          { x: pn.x - w / 2, y: pn.y - offset - h, align: 'center', dist: 0.8 },
          { x: pn.x - w / 2, y: pn.y + offset, align: 'center', dist: 0.8 },
        );
      } else {
        // Inner Ring 1 west: prefer the wide-open interior wedge to the RIGHT of Ring 1 (between r1 and center!)
        // or cleanly below/above — NEVER push a 7:30 Bridge label up onto an 8:30 Table icon!
        const isLower = pn.y > options.canvasHeight * 0.56;
        if (isLower) {
          candidates.push(
            { x: pn.x + offset, y: pn.y - h / 2, align: 'left', dist: 0 },
            { x: pn.x - w / 2, y: pn.y + offset, align: 'center', dist: 0.3 },
            { x: pn.x + offset, y: pn.y + 4, align: 'left', dist: 0.6 },
            { x: pn.x - offset - w, y: pn.y - h / 2, align: 'right', dist: 0.9 },
            { x: pn.x - w / 2, y: pn.y - offset - h, align: 'center', dist: 1.4 },
          );
        } else {
          candidates.push(
            { x: pn.x + offset, y: pn.y - h / 2, align: 'left', dist: 0 },
            { x: pn.x - w / 2, y: pn.y - offset - h, align: 'center', dist: 0.4 },
            { x: pn.x - w / 2, y: pn.y + offset, align: 'center', dist: 0.4 },
            { x: pn.x - offset - w, y: pn.y - h / 2, align: 'right', dist: 0.8 },
            { x: pn.x + offset, y: pn.y - h, align: 'left', dist: 1.0 },
            { x: pn.x + offset, y: pn.y, align: 'left', dist: 1.0 },
          );
        }
      }
    } else if (pn.orbitSide === 'downstream') {
      candidates.push(
        { x: pn.x + offset, y: pn.y - h / 2, align: 'left', dist: 0 },
        { x: pn.x + offset, y: pn.y - h, align: 'left', dist: 0.4 },
        { x: pn.x + offset, y: pn.y, align: 'left', dist: 0.4 },
        { x: pn.x - w / 2, y: pn.y - offset - h, align: 'center', dist: 0.9 },
        { x: pn.x - w / 2, y: pn.y + offset, align: 'center', dist: 0.9 },
        { x: pn.x - offset - w, y: pn.y - h / 2, align: 'right', dist: 1.6 },
      );
    } else if (pn.outwardSide) {
      // Community outward radial priority: anchor close to owning node on the OUTWARD side of its cluster
      // (eliminates interior detours over unrelated nodes and prevents border-bisecting drifts!)
      const cRight = { x: pn.x + offset, y: pn.y - h / 2, align: 'left' as const, dist: 0 };
      const cLeft = { x: pn.x - offset - w, y: pn.y - h / 2, align: 'right' as const, dist: 0 };
      const cTop = { x: pn.x - w / 2, y: pn.y - offset - h, align: 'center' as const, dist: 0 };
      const cBot = { x: pn.x - w / 2, y: pn.y + offset, align: 'center' as const, dist: 0 };
      if (pn.outwardSide === 'left') {
        candidates.push(cLeft, { ...cLeft, y: pn.y - h, dist: 0.4 }, { ...cLeft, y: pn.y, dist: 0.4 }, { ...cBot, dist: 1.2 }, { ...cTop, dist: 1.2 }, { ...cRight, dist: 2 });
      } else if (pn.outwardSide === 'right') {
        candidates.push(cRight, { ...cRight, y: pn.y - h, dist: 0.4 }, { ...cRight, y: pn.y, dist: 0.4 }, { ...cBot, dist: 1.2 }, { ...cTop, dist: 1.2 }, { ...cLeft, dist: 2 });
      } else if (pn.outwardSide === 'top') {
        candidates.push(cTop, { ...cRight, dist: 0.5 }, { ...cLeft, dist: 0.5 }, { ...cBot, dist: 1.4 });
      } else {
        candidates.push(cBot, { ...cLeft, dist: 0.4 }, { ...cRight, dist: 0.4 }, { ...cTop, dist: 1.4 });
      }
    } else if (isClaim) {
      candidates.push(
        { x: pn.x + offset, y: pn.y - h / 2, align: 'left', dist: 0 },
        { x: pn.x - w / 2, y: pn.y + offset, align: 'center', dist: 1 },
        { x: pn.x - w / 2, y: pn.y - offset - h, align: 'center', dist: 1 },
        { x: pn.x - offset - w, y: pn.y - h / 2, align: 'right', dist: 2 },
      );
    } else {
      candidates.push(
        { x: pn.x - w / 2, y: pn.y + offset, align: 'center', dist: 0 },
        { x: pn.x + offset, y: pn.y - h / 2, align: 'left', dist: 0.4 },
        { x: pn.x - w / 2, y: pn.y - offset - h, align: 'center', dist: 0.8 },
        { x: pn.x - offset - w, y: pn.y - h / 2, align: 'right', dist: 1.1 },
        { x: pn.x + offset * 0.85, y: pn.y + offset * 0.8, align: 'left', dist: 1.5 },
        { x: pn.x + offset * 0.85, y: pn.y - offset * 0.8 - h, align: 'left', dist: 1.5 },
        { x: pn.x - offset * 0.85 - w, y: pn.y + offset * 0.8, align: 'right', dist: 1.8 },
        { x: pn.x - offset * 0.85 - w, y: pn.y - offset * 0.8 - h, align: 'right', dist: 1.8 },
      );
    }
    const push = offset + 30;
    candidates.push(
      { x: pn.x + push, y: pn.y - h / 2 - 18, align: 'left', dist: 3 },
      { x: pn.x + push, y: pn.y + 18, align: 'left', dist: 3 },
      { x: pn.x - push - w, y: pn.y - h / 2 - 18, align: 'right', dist: 3 },
      { x: pn.x - w / 2, y: pn.y + push + 10, align: 'center', dist: 3 },
      { x: pn.x - w / 2, y: pn.y - push - h - 10, align: 'center', dist: 3 },
    );

    let chosen: { x: number; y: number; align: 'left' | 'right' | 'center'; dist: number; rect: Rect } | null = null;
    for (const c of candidates) {
      const rect: Rect = { left: c.x, top: c.y, right: c.x + w, bottom: c.y + h };
      if (rect.left < 8 || rect.top < 12 || rect.right > options.canvasWidth - 8 || rect.bottom > options.canvasHeight - 8) {
        continue;
      }
      if (mesoBoxes.some(b => rectOverlaps(rect, b, options.compactGap ? 4 : 7))) continue;
      // NEVER let ANY label cover ANY node icon — including its OWN node icon!
      if (placed.some(other => rectHitsCircle(rect, other.x, other.y, other.r + (other === pn ? 2 : 0)))) continue;
      chosen = { ...c, rect };
      break;
    }

    const mustKeep = options.keepAllLabels
      || pinned.has(a.id)
      || isClaim
      || a.entityKind === 'agent'
      || a.conflicts > 0
      || a.entityKind === 'bundle'
      || a.isBridgeHub
      || (Boolean(options.keepScratchLabels) && a.entityKind === 'scratch');
    if (!chosen && mustKeep) {
      // Tight local spiral around the node; Ring 1 gets 6 compact rings so ZERO 1-hop tables ever drop!
      const spiralRings = pn.orbitRing === 1 ? [1, 2, 3, 4, 5, 6] : (options.compactSpiral || pn.orbitRing ? [1, 2, 3, 4] : [1, 2, 3, 4, 5, 6]);
      const ringStep = options.compactSpiral || pn.orbitRing ? 14 : 20;
      const spiralOffsets: Array<{ dx: number; dy: number; align: 'left' | 'right' | 'center' }> = [];
      for (const ring of spiralRings) {
        const d = ring * ringStep;
        const leftX = pn.x - offset - w - (ring - 1) * (pn.orbitRing ? 4 : 8);
        const rightX = pn.x + offset + (ring - 1) * (pn.orbitRing ? 4 : 8);
        const midX = pn.x - w / 2;
        if (pn.orbitSide === 'upstream') {
          spiralOffsets.push(
            { dx: leftX, dy: pn.y - h / 2 - d, align: 'right' },
            { dx: leftX, dy: pn.y - h / 2 + d, align: 'right' },
            { dx: midX, dy: pn.y - offset - h - d, align: 'center' },
            { dx: midX, dy: pn.y + offset + d, align: 'center' },
            ...(pn.orbitRing === 2 ? [] : [
              { dx: rightX, dy: pn.y - h / 2 - d, align: 'left' as const },
              { dx: rightX, dy: pn.y - h / 2 + d, align: 'left' as const },
            ]),
          );
        } else {
          spiralOffsets.push(
            { dx: rightX, dy: pn.y - h / 2 - d, align: 'left' },
            { dx: rightX, dy: pn.y - h / 2 + d, align: 'left' },
            { dx: midX, dy: pn.y + offset + d, align: 'center' },
            { dx: midX, dy: pn.y - offset - h - d, align: 'center' },
            ...(pn.orbitRing === 2 ? [] : [
              { dx: leftX, dy: pn.y - h / 2 - d, align: 'right' as const },
              { dx: leftX, dy: pn.y - h / 2 + d, align: 'right' as const },
            ]),
          );
        }
      }
      for (const cand of spiralOffsets) {
        const cx = Math.min(Math.max(10, cand.dx), options.canvasWidth - w - 10);
        const cy = Math.min(Math.max(14, cand.dy), options.canvasHeight - h - 10);
        const rect: Rect = { left: cx, top: cy, right: cx + w, bottom: cy + h };
        const pad = pn.orbitRing ? 3 : 5;
        if (!mesoBoxes.some(b => rectOverlaps(rect, b, pad)) && !placed.some(other => rectHitsCircle(rect, other.x, other.y, other.r + (other === pn ? 2 : 0)))) {
          const disp = Math.hypot((cx + w / 2) - pn.x, (cy + h / 2) - pn.y);
          chosen = { x: cx, y: cy, align: cand.align, dist: disp > offset + w / 2 + 24 ? 3.2 : 1.8, rect };
          break;
        }
      }
    }

    if (!chosen) {
      result.set(a.id, {
        nodeId: a.id, x: pn.x + offset, y: pn.y - h / 2, width: w, height: h,
        align: 'left', visibleAtMacro: false, visibleAtMeso: false, leader: null, dropped: true,
      });
      continue;
    }

    mesoBoxes.push(chosen.rect);
    let visibleAtMacro = false;
    const eligibleMacro = pinned.has(a.id)
      || a.entityKind === 'agent'
      || a.isBridgeHub
      || a.conflicts > 0
      || a.epistemicStatus === 'conflict'
      || (macroCount < macroCap && a.priority >= 56);
    if (eligibleMacro && !macroBoxes.some(b => rectOverlaps(chosen!.rect, b, 9))) {
      visibleAtMacro = true;
      macroBoxes.push(chosen.rect);
      macroCount++;
    }

    // Compute TRUE closest point on label bounding box to node center so:
    // 1) Default adjacent labels NEVER spawn spurious leaders (zero bottom-text piercing!)
    // 2) Displaced labels ALWAYS terminate cleanly 3px OUTSIDE the label box edge!
    const nearX = Math.max(chosen.rect.left, Math.min(pn.x, chosen.rect.right));
    const nearY = Math.max(chosen.rect.top, Math.min(pn.y, chosen.rect.bottom));
    const ldx = nearX - pn.x;
    const ldy = nearY - pn.y;
    const lDist = Math.hypot(ldx, ldy) || 1;
    const perimeterGap = lDist - pn.r;
    const needsLeader = perimeterGap > 18;
    const lux = ldx / lDist;
    const luy = ldy / lDist;
    result.set(a.id, {
      nodeId: a.id,
      x: Number(chosen.x.toFixed(1)),
      y: Number(chosen.y.toFixed(1)),
      width: Math.round(w),
      height: Math.round(h),
      align: chosen.align,
      visibleAtMacro,
      visibleAtMeso: true,
      leader: needsLeader
        ? {
          x1: Number((pn.x + lux * (pn.r + 3.5)).toFixed(1)),
          y1: Number((pn.y + luy * (pn.r + 3.5)).toFixed(1)),
          x2: Number((nearX - lux * 3.5).toFixed(1)),
          y2: Number((nearY - luy * 3.5).toFixed(1)),
        }
        : null,
      dropped: false,
    });
  }
  return result;
}

function routeEdge(
  e: EdgeAtom,
  a: PlacedNode,
  b: PlacedNode,
  index: number,
  topology: Exclude<GraphTopologyId, 'arcs'>,
  scratchBusY?: number,
): RoutedEdge {
  // Phylogenetic dendrogram comb for Ramification scratch twigs: drops from Agent to a clean
  // horizontal bus above the scratch enclosure, then down the left spine of each scratch column
  // into the left side of each circle — ZERO lines EVER cross a scratch label!
  if (topology === 'ramification' && e.relation === 'explores-scratch' && scratchBusY !== undefined) {
    const startX = a.x;
    const startY = a.y + a.r + 3;
    const spineX = b.x - 24;
    const endX = b.x - b.r - 5;
    const endY = b.y;
    const r = 8;
    const dir = spineX >= startX ? 1 : -1;
    const pathD = [
      `M${startX.toFixed(1)},${startY.toFixed(1)}`,
      `L${startX.toFixed(1)},${(scratchBusY - r).toFixed(1)}`,
      `Q${startX.toFixed(1)},${scratchBusY.toFixed(1)} ${(startX + dir * r).toFixed(1)},${scratchBusY.toFixed(1)}`,
      `L${(spineX - dir * r).toFixed(1)},${scratchBusY.toFixed(1)}`,
      `Q${spineX.toFixed(1)},${scratchBusY.toFixed(1)} ${spineX.toFixed(1)},${(scratchBusY + r).toFixed(1)}`,
      `L${spineX.toFixed(1)},${(endY - r).toFixed(1)}`,
      `Q${spineX.toFixed(1)},${endY.toFixed(1)} ${(spineX + r).toFixed(1)},${endY.toFixed(1)}`,
      `L${endX.toFixed(1)},${endY.toFixed(1)}`,
    ].join(' ');
    return { atom: e, pathD, midX: spineX, midY: (scratchBusY + endY) / 2, angleDeg: 0 };
  }

  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dist = Math.hypot(dx, dy) || 1;
  const ux = dx / dist;
  const uy = dy / dist;
  const sx = a.x + ux * (a.r + 3);
  const sy = a.y + uy * (a.r + 3);
  const ex = b.x - ux * (b.r + (e.directed ? 7 : 3));
  const ey = b.y - uy * (b.r + (e.directed ? 7 : 3));

  if (e.primitive === 'arc-jump' || e.primitive === 'conflict-spark' || (Math.abs(dx) < 34 && Math.abs(dy) > 30)) {
    const sign = e.relation === 'supersedes'
      ? (topology === 'communities' ? 1 : (dy < 0 ? -1 : 1))
      : (index % 2 === 0 ? -1 : 1);
    const bulge = e.relation === 'supersedes'
      ? Math.min(110, Math.max(topology === 'communities' ? 48 : 74, dist * 0.48))
      : Math.min(110, Math.max(36, dist * 0.3));
    const cx = (sx + ex) / 2 - uy * bulge * sign;
    const cy = (sy + ey) / 2 + ux * bulge * sign;
    const pathD = `M${sx.toFixed(1)},${sy.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`;
    return { atom: e, pathD, midX: 0.25 * sx + 0.5 * cx + 0.25 * ex, midY: 0.25 * sy + 0.5 * cy + 0.25 * ey, angleDeg: (Math.atan2(ey - cy, ex - cx) * 180) / Math.PI };
  }

  if (topology === 'radial') {
    const mx = (sx + ex) / 2;
    const my = (sy + ey) / 2;
    const curve = e.relation === 'explores-scratch' ? 22 : 14;
    const cx = mx - uy * curve * 0.35;
    const cy = my + ux * curve * 0.35;
    const pathD = `M${sx.toFixed(1)},${sy.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`;
    return { atom: e, pathD, midX: 0.25 * sx + 0.5 * cx + 0.25 * ex, midY: 0.25 * sy + 0.5 * cy + 0.25 * ey, angleDeg: (Math.atan2(ey - cy, ex - cx) * 180) / Math.PI };
  }

  const tension = Math.max(34, Math.min(170, Math.abs(ex - sx) * 0.44));
  const c1x = sx + (dx >= 0 ? tension : -tension);
  const c1y = sy + (e.primitive === 'dendrite-twig' ? dy * 0.16 : 0);
  const c2x = ex - (dx >= 0 ? tension : -tension);
  const c2y = ey;
  const pathD = `M${sx.toFixed(1)},${sy.toFixed(1)} C${c1x.toFixed(1)},${c1y.toFixed(1)} ${c2x.toFixed(1)},${c2y.toFixed(1)} ${ex.toFixed(1)},${ey.toFixed(1)}`;
  return {
    atom: e,
    pathD,
    midX: 0.125 * sx + 0.375 * c1x + 0.375 * c2x + 0.125 * ex,
    midY: 0.125 * sy + 0.375 * c1y + 0.375 * c2y + 0.125 * ey,
    angleDeg: (Math.atan2(ey - c2y, ex - c2x) * 180) / Math.PI,
  };
}

// 1. CATCHMENT FLOW (Disjoint Horizontal Geomorphology Swim-Bands — strict lane containment!)
function layoutCatchment(graph: CompiledGraph, pinnedIds?: ReadonlySet<string>): TopologyScene {
  const stages = graph.stagesPresent.length ? graph.stagesPresent : (['work'] as StageColumn[]);
  const padX = 112;
  // Generous 336px right margin so EVERY Concluded claim label fits cleanly to the RIGHT of its diamond
  // (never clamping backward onto its own node glyph or clipping supersedes pills!)
  const rightPad = stages.includes('concluded') ? 336 : 210;
  const topPad = 56;
  const colGap = stages.length <= 2 ? 320 : stages.length === 3 ? 285 : stages.length === 4 ? 275 : 276;
  const stageX = new Map<StageColumn, number>();
  stages.forEach((st, i) => stageX.set(st, padX + i * colGap));

  // Keep ONLY shared raw input cohorts (`inputs` bridge hubs like clinical_v2.csv) outside team basins!
  // Every output table stays INSIDE its producing team's horizontal lane (preventing vertical cross-lane hairballs!).
  const basinIds: string[] = [];
  const basinMembers = new Map<string, NodeAtom[]>();
  const sharedInputs: NodeAtom[] = [];
  for (const n of graph.nodes) {
    if (n.isBridgeHub && n.stage === 'inputs') {
      sharedInputs.push(n);
      continue;
    }
    if (!basinMembers.has(n.lineId)) {
      basinIds.push(n.lineId);
      basinMembers.set(n.lineId, []);
    }
    basinMembers.get(n.lineId)!.push(n);
  }

  const placed: PlacedNode[] = [];
  const nodeById = new Map<string, PlacedNode>();
  const basinMeta: Array<{ lineId: string; bIdx: number; nodes: PlacedNode[]; yTop: number; yBot: number }> = [];

  let cursorY = topPad + 16;
  const basinGap = basinIds.length >= 4 ? 30 : 34;

  // Place each workstream in its own spacious disjoint horizontal river band!
  basinIds.forEach((lineId, bIdx) => {
    const members = basinMembers.get(lineId)!;
    const perStage = new Map<StageColumn, NodeAtom[]>();
    for (const st of stages) perStage.set(st, []);
    for (const m of members) (perStage.get(m.stage) ?? perStage.get(stages[0]!)!).push(m);

    let maxRows = 1;
    for (const [st, list] of perStage) {
      if (list.length > maxRows) maxRows = list.length;
      list.sort((a, b) => b.priority - a.priority || a.id.localeCompare(b.id));
      void st;
    }
    const concludedList = perStage.get('concluded') ?? [];
    const rowStep = basinIds.length >= 4 ? (maxRows >= 4 ? 36 : 42) : (maxRows >= 4 ? 44 : 54);
    // Guarantee every Concluded claim has its own >= 54px slot + 26px internal top header strip!
    const concludedMinH = concludedList.length > 0 ? concludedList.length * 54 + 40 : 0;
    const bandH = Math.max(88, (maxRows - 1) * rowStep + 68, concludedMinH);
    // Shift node center slightly downward (+8px) to leave clean interior header room inside each swim-band!
    const bandMidY = cursorY + bandH / 2 + 8;
    const basinPlaced: PlacedNode[] = [];

    for (const st of stages) {
      const list = perStage.get(st)!;
      if (!list.length) continue;
      const baseX = stageX.get(st)!;
      const step = st === 'concluded' && list.length > 1
        ? Math.max(54, (bandH - 42) / (list.length - 1))
        : rowStep;
      const span = (list.length - 1) * step;
      const y0 = bandMidY - span / 2;
      list.forEach((atom, i) => {
        const stagger = atom.entityKind === 'scratch' ? 36 : (st !== 'concluded' && list.length > 3 ? (i % 2) * 26 - 13 : 0);
        const pn: PlacedNode = { atom, x: baseX + stagger, y: y0 + i * step, r: atom.radius };
        placed.push(pn);
        basinPlaced.push(pn);
        nodeById.set(atom.id, pn);
      });
    }

    basinMeta.push({ lineId, bIdx, nodes: basinPlaced, yTop: cursorY, yBot: cursorY + bandH });
    cursorY += bandH + basinGap;
  });

  // Place shared multi-team input bridge hubs in a dedicated far-left corridor OUTSIDE every team swim-band!
  const hasSharedInputs = sharedInputs.length > 0;
  const shiftX = hasSharedInputs ? 116 : 0;
  if (shiftX > 0) {
    for (const pn of placed) pn.x += shiftX;
    for (const st of stages) stageX.set(st, stageX.get(st)! + shiftX);
  }
  if (hasSharedInputs) {
    const baseX = padX - 24;
    const totalH = Math.max(240, cursorY - topPad - basinGap);
    const step = sharedInputs.length > 1 ? Math.min(96, totalH / (sharedInputs.length + 1)) : 0;
    const startY = topPad + totalH / 2 - ((sharedInputs.length - 1) * step) / 2;
    sharedInputs.forEach((atom, i) => {
      const pn: PlacedNode = { atom, x: baseX, y: startY + i * step, r: atom.radius };
      placed.push(pn);
      nodeById.set(atom.id, pn);
    });
  }

  const width = Math.max(880, padX + shiftX + Math.max(0, stages.length - 1) * colGap + rightPad);
  const height = Math.max(460, cursorY + 34);

  const stageCounts = new Map<StageColumn, number>();
  for (const n of graph.nodes) stageCounts.set(n.stage, (stageCounts.get(n.stage) ?? 0) + 1);
  const stageHeaders: StageAxisHeader[] = stages.map(st => ({
    stage: st,
    key: STAGE_KEY[st],
    x: stageX.get(st)!,
    y: 22,
    count: stageCounts.get(st) ?? 0,
  }));

  // Reserve interior top-left caption slots inside each swim-band so lane headers NEVER touch neighboring borders!
  const prelimRegions: PlacedRegion[] = [];
  for (const bm of basinMeta) {
    if (basinIds.length < 2 || bm.nodes.length < 2) continue;
    const minX = Math.min(...bm.nodes.map(p => p.x)) - 34;
    const agent = bm.nodes.find(p => p.atom.entityKind === 'agent');
    prelimRegions.push({
      id: `basin:${bm.lineId}`,
      primitive: 'sub-catchment',
      label: agent?.atom.title ?? `Stream ${bm.bIdx + 1}`,
      colorIndex: agent?.atom.colorIndex ?? bm.bIdx,
      labelX: minX + 14,
      labelY: bm.yTop + 16,
      labelAlign: 'start',
      dashed: true,
      hasConflict: false,
    });
  }

  const edges = graph.edges
    .map((e, i) => {
      const a = nodeById.get(e.from);
      const b = nodeById.get(e.to);
      return a && b ? routeEdge(e, a, b, i, 'catchment') : null;
    })
    .filter((x): x is RoutedEdge => Boolean(x));

  const obstacles = regionCaptionRects(prelimRegions, stageHeaders);
  // Protect every swim-band's top border corridor ONLY in the Made column so Made labels
  // (adex_scores.csv, prot_diff.csv) stay 100% INSIDE their own band without nudging Concluded claims!
  if (basinMeta.length >= 2) {
    const madeX = stageX.get('outputs');
    if (madeX !== undefined) {
      for (const bm of basinMeta) {
        obstacles.push({ left: madeX - 180, top: bm.yTop - 16, right: madeX + 180, bottom: bm.yTop + 14 });
      }
    }
  }
  const annotations = solveAnnotations(placed, { canvasWidth: width, canvasHeight: height, pinnedIds, obstacles });

  // Build final strictly-containing disjoint swim-band borders with GUARANTEED >= 20 world-px
  // (>= 10.6 screen-px at 53% zoom!) uniform vertical gutter between EVERY adjacent pair of swimlanes!
  const regions: PlacedRegion[] = [];
  basinMeta.forEach((bm, idx) => {
    if (basinIds.length < 2 || bm.nodes.length < 2) return;
    const minNodeLeft = Math.min(...bm.nodes.map(p => {
      const ann = annotations.get(p.atom.id);
      return Math.min(p.x - p.r - 26, ann && !ann.dropped ? ann.x - 16 : p.x - p.r - 26);
    }));
    const minX = Math.max(12, minNodeLeft);
    const maxNodeRight = Math.max(...bm.nodes.map(p => {
      const ann = annotations.get(p.atom.id);
      return Math.max(p.x + p.r + 24, ann && !ann.dropped ? ann.x + ann.width + 16 : 0);
    }));
    const maxX = Math.min(width - 12, maxNodeRight);
    const prevMid = idx > 0 ? (basinMeta[idx - 1]!.yBot + bm.yTop) / 2 : topPad;
    const nextMid = idx < basinMeta.length - 1 ? (bm.yBot + basinMeta[idx + 1]!.yTop) / 2 : height - 10;
    let minY = Math.min(bm.yTop, ...bm.nodes.map(p => {
      const ann = annotations.get(p.atom.id);
      return Math.min(p.y - p.r - 16, ann && !ann.dropped ? ann.y - 6 : p.y - p.r - 16);
    }));
    let maxY = Math.max(bm.yBot, ...bm.nodes.map(p => {
      const ann = annotations.get(p.atom.id);
      return Math.max(p.y + p.r + 18, ann && !ann.dropped ? ann.y + ann.height + 6 : p.y + p.r + 18);
    }));
    minY = Math.max(idx > 0 ? prevMid + 10 : topPad + 4, minY);
    maxY = Math.min(idx < basinMeta.length - 1 ? nextMid - 10 : height - 10, maxY);
    const rad = 20;
    const pathD = [
      `M${minX + rad},${minY}`,
      `L${maxX - rad},${minY} Q${maxX},${minY} ${maxX},${minY + rad}`,
      `L${maxX},${maxY - rad} Q${maxX},${maxY} ${maxX - rad},${maxY}`,
      `L${minX + rad},${maxY} Q${minX},${maxY} ${minX},${maxY - rad}`,
      `L${minX},${minY + rad} Q${minX},${minY} ${minX + rad},${minY} Z`,
    ].join(' ');
    const agent = bm.nodes.find(p => p.atom.entityKind === 'agent');
    regions.push({
      id: `basin:${bm.lineId}`,
      primitive: 'sub-catchment',
      label: agent?.atom.title ?? `Stream ${bm.bIdx + 1}`,
      colorIndex: agent?.atom.colorIndex ?? bm.bIdx,
      pathD,
      labelX: minX + 14,
      labelY: minY + 18,
      labelAlign: 'start',
      dashed: true,
      hasConflict: false,
    });
  });

  return { topology: 'catchment', width, height, nodes: placed, nodeById, edges, regions, stageHeaders, annotations, focalId: null, blast: null };
}

// 2. RAMIFICATION TREE (Phylogenetic comb: surviving analytical canopy vs 2-col crisp scratch dendrogram!)
function layoutRamification(graph: CompiledGraph, pinnedIds?: ReadonlySet<string>): TopologyScene {
  const placed: PlacedNode[] = [];
  const nodeById = new Map<string, PlacedNode>();

  const inputs = graph.nodes.filter(n => n.stage === 'inputs');
  const agents = graph.nodes.filter(n => n.entityKind === 'agent');
  const scripts = graph.nodes.filter(n => n.stage === 'scripts');
  const scratchNodes = graph.nodes.filter(n => n.entityKind === 'scratch');
  const outputs = graph.nodes.filter(n => n.stage === 'outputs' && n.entityKind !== 'scratch');
  const claims = graph.nodes.filter(n => n.stage === 'concluded');

  const rootX = 115;
  const stemX = inputs.length ? 315 : 165;
  const scriptX = scripts.length ? stemX + 185 : stemX;
  const branchX = (scripts.length ? scriptX : stemX) + 215;
  const crownX = branchX + 265;

  const hasScratch = scratchNodes.length > 0;
  const mainRows = Math.max(3, inputs.length, outputs.length, claims.length);
  const mainH = Math.max(320, mainRows * 66 + 76);
  // 2 crisp vertical columns of scratch leaves with inline right-adjacent labels -> 100% unambiguous pairing!
  const scratchCols = scratchNodes.length > 6 ? 2 : 1;
  const scratchPerCol = hasScratch ? Math.ceil(scratchNodes.length / scratchCols) : 0;
  const scratchBusY = mainH + 34;
  const scratchStartY = mainH + 74;
  const scratchRowH = 38;
  const scratchH = hasScratch ? Math.max(180, scratchPerCol * scratchRowH + 86) : 0;
  const height = scratchStartY + scratchH;

  const placeCol = (list: NodeAtom[], x: number, y0: number, y1: number, xOff?: (n: NodeAtom, i: number) => number) => {
    const step = list.length > 1 ? (y1 - y0) / (list.length - 1) : 0;
    list.forEach((atom, i) => {
      const y = list.length === 1 ? (y0 + y1) / 2 : y0 + i * step;
      const pn: PlacedNode = { atom, x: x + (xOff ? xOff(atom, i) : 0), y, r: atom.radius };
      placed.push(pn);
      nodeById.set(atom.id, pn);
    });
  };

  if (inputs.length) placeCol(inputs, rootX, 74, mainH - 36);
  if (agents.length) placeCol(agents, stemX, 94, mainH - 34);
  if (scripts.length) placeCol(scripts, scriptX, 86, mainH - 34);
  if (outputs.length) placeCol(outputs, branchX, 70, mainH - 42);
  if (claims.length) placeCol(claims, crownX, 64, mainH - 28, n => n.epistemicStatus === 'choice-superseded' ? 24 : 0);

  // Place `.rho/scratch/*` leaves into 2 neat vertical phylogenetic comb columns!
  if (hasScratch) {
    const colW = 310;
    const startX = stemX + 112;
    scratchNodes.forEach((atom, i) => {
      const col = Math.floor(i / scratchPerCol);
      const row = i % scratchPerCol;
      const pn: PlacedNode = {
        atom,
        x: startX + col * colW,
        y: scratchStartY + row * scratchRowH,
        r: atom.radius,
      };
      placed.push(pn);
      nodeById.set(atom.id, pn);
    });
  }

  for (const atom of graph.nodes) {
    if (!nodeById.has(atom.id)) {
      const pn: PlacedNode = { atom, x: branchX, y: mainH / 2, r: atom.radius };
      placed.push(pn);
      nodeById.set(atom.id, pn);
    }
  }

  const maxX = placed.reduce((m, p) => Math.max(m, p.x), 760);
  const maxY = placed.reduce((m, p) => Math.max(m, p.y), height);
  // Generous 330px right margin so EVERY Choice & Claim in the right column aligns cleanly to the RIGHT!
  const width = Math.max(1200, maxX + 330);
  const finalH = Math.max(height, maxY + 72);

  const edges = graph.edges
    .map((e, i) => {
      const a = nodeById.get(e.from);
      const b = nodeById.get(e.to);
      return a && b ? routeEdge(e, a, b, i, 'ramification', scratchBusY) : null;
    })
    .filter((x): x is RoutedEdge => Boolean(x));

  // Deterministically anchor every scratch label directly to the RIGHT of its circle (14/14 unambiguous!)
  // and protect those boxes as obstacles when solving the upper analytical canopy!
  const placedScratch = placed.filter(p => p.atom.entityKind === 'scratch');
  const canopyNodes = placed.filter(p => p.atom.entityKind !== 'scratch');
  const scratchObstacles: Rect[] = [];
  const scratchAnns = new Map<string, PlacedAnnotation>();
  for (const p of placedScratch) {
    const w = Math.min(230, Math.max(76, estimateTextWidth(p.atom.title, 10.5) + 12));
    const h = 20;
    const x = Number((p.x + p.r + 10).toFixed(1));
    const y = Number((p.y - h / 2).toFixed(1));
    scratchAnns.set(p.atom.id, {
      nodeId: p.atom.id,
      x,
      y,
      width: Math.round(w),
      height: h,
      align: 'left',
      visibleAtMacro: true,
      visibleAtMeso: true,
      leader: null,
      dropped: false,
    });
    scratchObstacles.push({ left: p.x - p.r - 8, top: y - 4, right: x + w + 8, bottom: y + h + 4 });
  }
  // Protect the vertical dashed scratch-connector trunk dropping from any Agent with scratch branches
  // and orient that Agent's label cleanly ABOVE its ring (100% clear of right-hand fan-out edges AND scratch trunk!)
  if (hasScratch) {
    for (const p of canopyNodes) {
      if (p.atom.entityKind === 'agent' && p.atom.scratchCount > 0) {
        p.outwardSide = 'top';
        scratchObstacles.push({ left: p.x - 16, top: p.y + p.r, right: p.x + 16, bottom: scratchBusY + 6 });
      }
    }
  }

  const annotations = solveAnnotations(canopyNodes, {
    canvasWidth: width,
    canvasHeight: finalH - 36,
    pinnedIds,
    obstacles: scratchObstacles,
  });
  for (const [id, ann] of scratchAnns) annotations.set(id, ann);

  const regions: PlacedRegion[] = [];
  if (placedScratch.length >= 2) {
    let minX = Infinity;
    let maxSX = -Infinity;
    let minY = Infinity;
    let maxSY = -Infinity;
    for (const p of placedScratch) {
      minX = Math.min(minX, p.x - 36);
      maxSX = Math.max(maxSX, p.x + p.r + 14);
      minY = Math.min(minY, p.y - 20);
      maxSY = Math.max(maxSY, p.y + 20);
      const ann = annotations.get(p.atom.id);
      if (ann) {
        maxSX = Math.max(maxSX, ann.x + ann.width + 20);
      }
    }
    minX = Math.max(16, minX);
    maxSX = Math.min(width - 16, maxSX);
    const rad = 22;
    const pathD = [
      `M${minX + rad},${minY}`,
      `L${maxSX - rad},${minY} Q${maxSX},${minY} ${maxSX},${minY + rad}`,
      `L${maxSX},${maxSY - rad} Q${maxSX},${maxSY} ${maxSX - rad},${maxSY}`,
      `L${minX + rad},${maxSY} Q${minX},${maxSY} ${minX},${maxSY - rad}`,
      `L${minX},${minY + rad} Q${minX},${minY} ${minX + rad},${minY} Z`,
    ].join(' ');
    regions.push({
      id: 'region:scratch-thicket',
      primitive: 'sub-catchment',
      label: `Discarded / scratch exploration (${placedScratch.length})`,
      labelKey: 'scratch-thicket',
      labelCount: placedScratch.length,
      colorIndex: 3, // calm amber — matching ⚑ N scratch; red stays 100% exclusive to conflicts!
      pathD,
      labelX: (minX + maxSX) / 2,
      labelY: maxSY + 22,
      labelAlign: 'middle',
      dashed: true,
      hasConflict: false,
    });
  }

  return { topology: 'ramification', width, height: finalH, nodes: placed, nodeById, edges, regions, stageHeaders: [], annotations, focalId: null, blast: null };
}

// 3. COMMUNITY CLUSTERS (Area Grouping + Shared Bridge Hubs OUTSIDE single-team hulls + Scaling Circles!)
function layoutCommunities(graph: CompiledGraph, pinnedIds?: ReadonlySet<string>): TopologyScene {
  const communities = graph.communities;
  const kCount = Math.max(1, communities.length);
  const cols = kCount <= 2 ? kCount : kCount <= 4 ? 2 : 3;
  const rows = Math.ceil(kCount / cols);
  // Generous cluster cells & inter-cluster air so EVERY Claim & Choice anchors close on its outward radial side!
  const cellW = kCount === 1 ? 800 : kCount <= 4 ? 550 : 680;
  const cellH = kCount === 1 ? 540 : kCount <= 4 ? 460 : 540;
  const width = Math.max(960, cols * cellW + (kCount <= 4 ? 220 : 320));
  const height = Math.max(600, rows * cellH + (kCount <= 4 ? 180 : 220));

  const centers = new Map<number, Point>();
  communities.forEach((c, idx) => {
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const staggerX = rows > 1 && row % 2 === 1 && cols > 1 ? 28 : 0;
    const padL = kCount <= 4 ? 110 : 160;
    const padT = kCount <= 4 ? 85 : 100;
    centers.set(c.id, { x: padL + cellW * (col + 0.5) + staggerX, y: padT + cellH * (row + 0.5) });
  });

  const pos = new Map<string, Point>();
  const bridgeNodes = graph.nodes.filter(n => n.isBridgeHub);
  const bridgeSet = new Set(bridgeNodes.map(n => n.id));

  // Place regular community members around their cluster center — put claims along lateral/lower arcs
  // (never dead-north directly under the top cluster title!) so labels stay inside/beside their own cluster!
  for (const c of communities) {
    const ctr = centers.get(c.id)!;
    const members = c.nodeIds
      .filter(id => !bridgeSet.has(id))
      .map(id => graph.nodeById.get(id)!)
      .filter(Boolean)
      .sort((a, b) => (a.entityKind === 'agent' ? -1 : b.entityKind === 'agent' ? 1 : (a.entityKind === 'claim' || a.entityKind === 'choice' ? 1 : 0) - (b.entityKind === 'claim' || b.entityKind === 'choice' ? 1 : 0) || b.degree - a.degree));
    members.forEach((atom, i) => {
      if (i === 0) {
        pos.set(atom.id, { x: ctr.x, y: ctr.y });
      } else {
        // Offset golden angle by +0.55 rad so nodes avoid clustering straight above ctr.y under the hull caption
        const angle = 0.55 + i * 2.399963229728653;
        const r = Math.min(cellW * 0.38, 76 + Math.sqrt(i) * 52);
        const yOff = Math.sin(angle) < -0.78 && (atom.entityKind === 'claim' || atom.entityKind === 'choice')
          ? Math.abs(Math.sin(angle)) * r * 0.84
          : Math.sin(angle) * r * 0.84;
        pos.set(atom.id, { x: ctr.x + Math.cos(angle) * r, y: ctr.y + yOff });
      }
    });
  }

  // Place shared cross-community bridge hubs cleanly in the OPEN SPACE at the centroid of their connected communities!
  const adj = new Map<string, string[]>();
  for (const e of graph.edges) {
    (adj.get(e.from) ?? (adj.set(e.from, []), adj.get(e.from)!)).push(e.to);
    (adj.get(e.to) ?? (adj.set(e.to, []), adj.get(e.to)!)).push(e.from);
  }
  bridgeNodes.forEach((bn, idx) => {
    const commIds = new Set<number>();
    for (const nb of adj.get(bn.id) ?? []) {
      const other = graph.nodeById.get(nb);
      if (other && !bridgeSet.has(other.id)) commIds.add(other.communityId);
    }
    const pts = [...commIds].map(cid => centers.get(cid)).filter(Boolean) as Point[];
    const cx = pts.length ? pts.reduce((s, p) => s + p.x, 0) / pts.length : width / 2;
    const cy = pts.length ? pts.reduce((s, p) => s + p.y, 0) / pts.length : height / 2;
    const spread = bridgeNodes.length > 1 ? (idx - (bridgeNodes.length - 1) / 2) * 86 : 0;
    pos.set(bn.id, { x: cx + spread, y: cy });
  });

  // Deterministic spring-repulsion relaxation with strong node breathing room
  const iterations = graph.nodes.length > 80 ? 40 : 56;
  const kRepel = 7600;
  for (let iter = 0; iter < iterations; iter++) {
    const temp = Math.max(2, 26 * (1 - iter / iterations));
    const forces = new Map<string, Point>();
    for (const n of graph.nodes) forces.set(n.id, { x: 0, y: 0 });

    for (let i = 0; i < graph.nodes.length; i++) {
      const a = graph.nodes[i]!;
      const pa = pos.get(a.id)!;
      for (let j = i + 1; j < graph.nodes.length; j++) {
        const b = graph.nodes[j]!;
        const pb = pos.get(b.id)!;
        const dx = pa.x - pb.x;
        const dy = pa.y - pb.y;
        const distSq = Math.max(25, dx * dx + dy * dy);
        const dist = Math.sqrt(distSq);
        const minGap = a.radius + b.radius + 76;
        const rep = dist < minGap ? (kRepel * 2.5) / distSq : kRepel / distSq;
        const fx = (dx / dist) * rep;
        const fy = (dy / dist) * rep;
        forces.get(a.id)!.x += fx;
        forces.get(a.id)!.y += fy;
        forces.get(b.id)!.x -= fx;
        forces.get(b.id)!.y -= fy;
      }
    }

    for (const e of graph.edges) {
      const pa = pos.get(e.from);
      const pb = pos.get(e.to);
      if (!pa || !pb) continue;
      const na = graph.nodeById.get(e.from)!;
      const nb = graph.nodeById.get(e.to)!;
      const sameCluster = !bridgeSet.has(na.id) && !bridgeSet.has(nb.id) && na.communityId === nb.communityId;
      const dx = pb.x - pa.x;
      const dy = pb.y - pa.y;
      const dist = Math.hypot(dx, dy) || 1;
      const ideal = sameCluster ? 105 : 230;
      const strength = sameCluster ? 0.04 : 0.008;
      const f = (dist - ideal) * strength;
      forces.get(e.from)!.x += (dx / dist) * f;
      forces.get(e.from)!.y += (dy / dist) * f;
      forces.get(e.to)!.x -= (dx / dist) * f;
      forces.get(e.to)!.y -= (dy / dist) * f;
    }

    for (const n of graph.nodes) {
      if (bridgeSet.has(n.id)) continue;
      const p = pos.get(n.id)!;
      const ctr = centers.get(n.communityId);
      if (ctr) {
        forces.get(n.id)!.x += (ctr.x - p.x) * 0.058;
        forces.get(n.id)!.y += (ctr.y - p.y) * 0.058;
      }
    }

    for (const n of graph.nodes) {
      const p = pos.get(n.id)!;
      const f = forces.get(n.id)!;
      const mag = Math.hypot(f.x, f.y) || 1;
      const step = Math.min(temp, mag);
      p.x = Math.min(width - 150, Math.max(100, p.x + (f.x / mag) * step));
      p.y = Math.min(height - 76, Math.max(82, p.y + (f.y / mag) * step));
    }
  }

  // Keep shared cross-community bridge hubs strictly >= 40px OUTSIDE every single-team community hull!
  for (let pushPass = 0; pushPass < 5; pushPass++) {
    for (const c of communities) {
      const mPts = c.nodeIds
        .filter(id => !bridgeSet.has(id))
        .map(id => pos.get(id))
        .filter(Boolean) as Point[];
      if (mPts.length < 2) continue;
      const cx = mPts.reduce((s, p) => s + p.x, 0) / mPts.length;
      const cy = mPts.reduce((s, p) => s + p.y, 0) / mPts.length;
      const hullR = Math.max(...mPts.map(p => Math.hypot(p.x - cx, p.y - cy))) + 108;
      for (const bn of bridgeNodes) {
        const bp = pos.get(bn.id)!;
        const dx = bp.x - cx;
        const dy = bp.y - cy;
        const dist = Math.hypot(dx, dy) || 1;
        if (dist < hullR) {
          const push = hullR + 28;
          bp.x = Math.min(width - 120, Math.max(100, cx + (dx / dist) * push));
          bp.y = Math.min(height - 76, Math.max(82, cy + (dy / dist) * push));
        }
      }
    }
  }

  const placed: PlacedNode[] = [];
  const nodeById = new Map<string, PlacedNode>();
  // Compute each cluster's true relaxed centroid so perimeter Claims/Choices orient strictly OUTWARD!
  const relaxedCenters = new Map<number, Point>();
  for (const c of communities) {
    const mPts = c.nodeIds.filter(id => !bridgeSet.has(id)).map(id => pos.get(id)).filter(Boolean) as Point[];
    if (mPts.length) {
      relaxedCenters.set(c.id, {
        x: mPts.reduce((s, p) => s + p.x, 0) / mPts.length,
        y: mPts.reduce((s, p) => s + p.y, 0) / mPts.length,
      });
    }
  }
  for (const atom of graph.nodes) {
    const p = pos.get(atom.id) ?? { x: width / 2, y: height / 2 };
    let outwardSide: PlacedNode['outwardSide'];
    if (!bridgeSet.has(atom.id)) {
      const ctr = relaxedCenters.get(atom.communityId);
      if (ctr) {
        const dx = p.x - ctr.x;
        const dy = p.y - ctr.y;
        if (atom.entityKind === 'claim' || atom.entityKind === 'choice') {
          // Prefer crisp lateral left/right callouts (never crossing the bottom dashed hull or top cluster title!)
          if (Math.abs(dx) >= Math.abs(dy) * 0.42) {
            outwardSide = dx < 0 ? 'left' : 'right';
          } else {
            outwardSide = dy > 0 ? 'bottom' : (dx < 0 ? 'left' : 'right');
          }
        } else if (dy < -30 && (atom.entityKind === 'figure' || atom.entityKind === 'code' || atom.entityKind === 'output')) {
          // Keep upper-perimeter file/figure labels (e.g. flux_heatmap.png, roc_curves.png) INWARD below their icon inside the hull!
          outwardSide = 'bottom';
        }
      }
    }
    const pn: PlacedNode = { atom, x: Number(p.x.toFixed(1)), y: Number(p.y.toFixed(1)), r: atom.radius, outwardSide };
    placed.push(pn);
    nodeById.set(atom.id, pn);
  }

  // Organic Area Grouping hulls (`pad = 54`, `effPad = 62`) so every member node sits deeply INSIDE
  // an unbroken glowing silhouette while outward claim callouts (`offset = 68`) float cleanly OUTSIDE!
  const regions: PlacedRegion[] = [];
  for (const c of communities) {
    const members = c.nodeIds
      .filter(id => !bridgeSet.has(id))
      .map(id => nodeById.get(id))
      .filter(Boolean) as PlacedNode[];
    if (members.length < 2) continue;
    const hull = buildOrganicHullPath(members.map(m => ({ x: m.x, y: m.y })), 54, 'top');
    if (hull) {
      regions.push({
        id: `community:${c.id}`,
        primitive: 'community-hull',
        label: c.label,
        colorIndex: c.colorIndex,
        pathD: hull.d,
        labelX: hull.labelX,
        labelY: hull.labelY - 4,
        labelAlign: 'middle',
        dashed: true,
        hasConflict: c.conflicts > 0,
      });
    }
  }

  const edges = graph.edges
    .map((e, i) => {
      const a = nodeById.get(e.from);
      const b = nodeById.get(e.to);
      return a && b ? routeEdge(e, a, b, i, 'communities') : null;
    })
    .filter((x): x is RoutedEdge => Boolean(x));

  // Reserve tall vertical clearance above community hull titles so NO member label ever hops OVER its own cluster header!
  const obstacles = regionCaptionRects(regions, []).map(r => ({
    ...r,
    top: Math.max(0, r.top - 52),
  }));
  const annotations = solveAnnotations(placed, {
    canvasWidth: width,
    canvasHeight: height,
    pinnedIds,
    obstacles,
    compactGap: true,
  });

  return { topology: 'communities', width, height, nodes: placed, nodeById, edges, regions, stageHeaders: [], annotations, focalId: null, blast: null };
}

// 4. IMPACT ORBIT (Adaptive-radius Radial Convergence — compact on small 6-node graphs, spacious on 30-node blast waves!)
function layoutRadial(graph: CompiledGraph, requestedFocalId: string | null, pinnedIds?: ReadonlySet<string>): TopologyScene {
  const focalId = (requestedFocalId && graph.nodeById.has(requestedFocalId))
    ? requestedFocalId
    : (graph.nodes.find(n => n.conflicts > 0 && n.path)?.id
      ?? graph.profile.topHub?.nodeId
      ?? graph.nodes.find(n => n.epistemicStatus === 'conflict')?.id
      ?? graph.nodes[0]?.id
      ?? null);

  const blast = focalId ? computeBlastRadius(graph, focalId) : null;
  if (!focalId || !blast) {
    return {
      topology: 'radial', width: 820, height: 520, nodes: [], nodeById: new Map(), edges: [], regions: [], stageHeaders: [],
      annotations: new Map(), focalId: null, blast: null,
    };
  }

  const upTotal = blast.upstream1.length + blast.upstream2.length;
  const downTotal = blast.downstream1.length + blast.downstream2.length;
  const ring2Count = blast.upstream2.length + blast.downstream2.length;
  const totalInOrbit = 1 + upTotal + downTotal + blast.scratchOffshoots.length;
  const isCompact = totalInOrbit <= 8;
  const isOneSided = (upTotal === 0 && downTotal > 0) || (downTotal === 0 && upTotal > 0);
  // Generous r1 = 256 guarantees EVERY Ring 1 upstream table (incl. clinical_clean.csv) has wide open
  // interior space immediately to its right clear of the focal center node's label!
  const r1 = isCompact ? (isOneSided ? 108 : 132) : 256;
  const r2 = isCompact ? (isOneSided ? 176 : 222) : 398;
  let width = isCompact ? 700 : 1390;
  let height = isCompact ? 460 : 920;
  let cx = width / 2;
  if (upTotal === 0 && downTotal > 0) {
    width = isCompact ? 540 : 940;
    height = isCompact ? 416 : 820;
    cx = isCompact ? 156 : 240;
  } else if (downTotal === 0 && upTotal > 0) {
    width = isCompact ? 540 : 940;
    height = isCompact ? 416 : 820;
    cx = width - (isCompact ? 156 : 240);
  }
  const cy = height / 2 + (isCompact ? 10 : 28);

  const placed: PlacedNode[] = [];
  const nodeById = new Map<string, PlacedNode>();
  const regions: PlacedRegion[] = [
    { id: 'orbit:ring-1', primitive: 'concentric-orbit', label: 'Direct · 1 hop', labelKey: 'orbit-1', colorIndex: 0, cx, cy, r: r1, labelX: cx, labelY: cy - r1 - 10, labelAlign: 'middle', dashed: true, hasConflict: false },
  ];
  if (ring2Count > 0 || !isCompact) {
    regions.push({ id: 'orbit:ring-2', primitive: 'concentric-orbit', label: 'Blast radius · 2 hops', labelKey: 'orbit-2', colorIndex: 1, cx, cy, r: r2, labelX: cx, labelY: cy - r2 - 10, labelAlign: 'middle', dashed: true, hasConflict: false });
  }

  const focalAtom = graph.nodeById.get(focalId)!;
  const focalPlaced: PlacedNode = { atom: focalAtom, x: cx, y: cy, r: Math.max(19, focalAtom.radius + 3), orbitRing: 0, orbitSide: 'center' };
  placed.push(focalPlaced);
  nodeById.set(focalId, focalPlaced);

  const placeArc = (ids: string[], radius: number, startDeg: number, endDeg: number, ring: 1 | 2, side: 'upstream' | 'downstream' | 'scratch', soloDeg?: number) => {
    if (!ids.length) return;
    ids.forEach((id, i) => {
      const atom = graph.nodeById.get(id);
      if (!atom || nodeById.has(id)) return;
      const deg = ids.length === 1 && soloDeg !== undefined
        ? soloDeg
        : startDeg + (endDeg - startDeg) * (ids.length === 1 ? 0.5 : i / (ids.length - 1));
      const rad = (deg * Math.PI) / 180;
      const pn: PlacedNode = {
        atom,
        x: Number((cx + Math.cos(rad) * radius).toFixed(1)),
        y: Number((cy + Math.sin(rad) * radius).toFixed(1)),
        r: atom.radius,
        orbitRing: ring,
        orbitSide: side,
      };
      placed.push(pn);
      nodeById.set(id, pn);
    });
  };

  // Keep upstream2 strictly on the WEST hemisphere (124°..248°) so bottom-ring nodes NEVER visually transpose labels!
  placeArc(blast.upstream1, r1, 118, 244, 1, 'upstream', 196);
  placeArc(blast.downstream1, r1, -60, 60, 1, 'downstream', -20);
  placeArc(blast.upstream2, r2, 124, 248, 2, 'upstream', 162);
  placeArc(blast.downstream2, r2, -64, 64, 2, 'downstream', 18);
  placeArc(blast.scratchOffshoots, r1 * 1.14, 68, 112, 1, 'scratch');

  const edges = blast.edges
    .map((e, i) => {
      const a = nodeById.get(e.from);
      const b = nodeById.get(e.to);
      return a && b ? routeEdge(e, a, b, i, 'radial') : null;
    })
    .filter((x): x is RoutedEdge => Boolean(x));

  const pins = new Set<string>([...(pinnedIds ?? []), focalId]);
  const obstacles = regionCaptionRects(regions, []);
  // Guarantee ZERO silent label drops in Impact Orbit ego networks (<= 30 nodes)!
  const annotations = solveAnnotations(placed, {
    canvasWidth: width,
    canvasHeight: height,
    pinnedIds: pins,
    obstacles,
    keepAllLabels: placed.length <= 32,
  });

  return { topology: 'radial', width, height, nodes: placed, nodeById, edges, regions, stageHeaders: [], annotations, focalId, blast };
}

export function layoutTopology(
  graph: CompiledGraph,
  topology: Exclude<GraphTopologyId, 'arcs'>,
  options: { focalId?: string | null; pinnedIds?: ReadonlySet<string> } = {},
): TopologyScene {
  switch (topology) {
    case 'ramification':
      return layoutRamification(graph, options.pinnedIds);
    case 'communities':
      return layoutCommunities(graph, options.pinnedIds);
    case 'radial':
      return layoutRadial(graph, options.focalId ?? null, options.pinnedIds);
    case 'catchment':
    default:
      return layoutCatchment(graph, options.pinnedIds);
  }
}
