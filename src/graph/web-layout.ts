import type { InquiryEdge, InquiryEdgeRelation, InquiryNode, InquiryWeb } from './map-notes.js';

export interface InquiryLayoutItem {
  id: string;
  node: InquiryNode;
  rank: number;
  x: number;
  y: number;
  width: number;
  height: number;
  figurePath: string | null;
}

export interface InquiryLayoutColumn {
  rank: number;
  kind: InquiryNode['kind'];
  x: number;
  width: number;
}

export interface InquiryLayoutWire {
  id: string;
  from: string;
  to: string;
  relation: InquiryEdgeRelation;
  label: string;
  spanRanks: number;
}

export interface InquiryScene {
  items: InquiryLayoutItem[];
  columns: InquiryLayoutColumn[];
  wires: InquiryLayoutWire[];
  ranks: number;
  width: number;
  height: number;
}

export const inquirySizes = {
  cardWidth: 296,
  colGap: 134,
  rowGap: 44,
  padX: 40,
  padTop: 62,
  padBottom: 48,
  figureHeight: 112,
};

function estimateLines(text: string, charsPerLine: number, maxLines: number): number {
  if (!text) return 0;
  let units = 0;
  for (const ch of text) units += ch.charCodeAt(0) > 0x2e80 ? 1.85 : 1;
  return Math.min(maxLines, Math.max(1, Math.ceil(units / charsPerLine)));
}

function estimateCardHeight(node: InquiryNode, figurePath: string | null): number {
  let h = 66;
  h += estimateLines(node.title, 30, 2) * 20;
  h += 6 + estimateLines(node.summary, 35, figurePath ? 3 : 4) * 18;
  if (node.alternative) {
    h += 14 + 18 + estimateLines(node.alternative, 33, 2) * 17;
  }
  if (node.metrics && node.metrics.length > 0) {
    h += node.metrics.length >= 2 ? 54 : 30;
  }
  if (figurePath) {
    h += 10 + inquirySizes.figureHeight;
  }
  const nonFigureFiles = node.files.filter(f => f !== figurePath);
  if (nonFigureFiles.length > 0 || (!figurePath && node.files.length > 0)) {
    h += 30;
  }
  return Math.round(h);
}

const kindStage: Record<InquiryNode['kind'], number> = {
  question: 0,
  anomaly: 1,
  decision: 2,
  finding: 3,
  open: 4,
};

const stageKinds: InquiryNode['kind'][] = ['question', 'anomaly', 'decision', 'finding', 'open'];

export function layoutInquiryWeb(
  web: InquiryWeb,
  options: { figureForNode?: (node: InquiryNode) => string | null } = {},
): InquiryScene {
  const S = inquirySizes;
  if (!web.nodes.length) return { items: [], columns: [], wires: [], ranks: 0, width: 0, height: 0 };

  const nodeMap = new Map(web.nodes.map((n, idx) => [n.id, { node: n, idx }]));
  const outgoing = new Map<string, InquiryEdge[]>(web.nodes.map(n => [n.id, []]));
  for (const e of web.edges) {
    if (nodeMap.has(e.from) && nodeMap.has(e.to) && e.from !== e.to) {
      outgoing.get(e.from)!.push(e);
    }
  }

  // Break accidental cycles via DFS ordered by cognitive stage so forward edges stay intact.
  const state = new Map<string, 'visiting' | 'done'>();
  const dagEdges: InquiryEdge[] = [];
  const visitDfs = (id: string) => {
    state.set(id, 'visiting');
    const sortedOut = [...(outgoing.get(id) ?? [])].sort(
      (a, b) => kindStage[nodeMap.get(a.to)!.node.kind] - kindStage[nodeMap.get(b.to)!.node.kind],
    );
    for (const e of sortedOut) {
      const st = state.get(e.to);
      if (st === 'visiting') continue;
      dagEdges.push(e);
      if (!st) visitDfs(e.to);
    }
    state.set(id, 'done');
  };
  const roots = [...web.nodes].sort(
    (a, b) => (kindStage[a.kind] - kindStage[b.kind]) || (nodeMap.get(a.id)!.idx - nodeMap.get(b.id)!.idx),
  );
  for (const r of roots) if (!state.has(r.id)) visitDfs(r.id);

  // Assign each node to its 2D cognitive stage column (0..4, compacted to non-empty stages),
  // preventing 8-12 node chains from stretching into tiny 1D horizontal strips.
  const rawStage = new Map<string, number>();
  for (const n of web.nodes) rawStage.set(n.id, kindStage[n.kind]);

  // If a column has > 4 nodes of the exact same kind (rare), split overflow into an adjacent sub-stage.
  const presentStages = [...new Set(rawStage.values())].sort((a, b) => a - b);
  const compactRank = new Map(presentStages.map((st, idx) => [st, idx]));
  const rank = new Map<string, number>();
  for (const [id, st] of rawStage) rank.set(id, compactRank.get(st) ?? 0);

  const numRanks = presentStages.length;
  const cols: InquiryNode[][] = Array.from({ length: numRanks }, () => []);
  for (const n of web.nodes) cols[rank.get(n.id) ?? 0]!.push(n);

  const crossParents = new Map<string, string[]>(web.nodes.map(n => [n.id, []]));
  const crossChildren = new Map<string, string[]>(web.nodes.map(n => [n.id, []]));
  const sameColAbove = new Map<string, Set<string>>(web.nodes.map(n => [n.id, new Set()]));
  for (const e of dagEdges) {
    const rFrom = rank.get(e.from) ?? 0;
    const rTo = rank.get(e.to) ?? 0;
    if (rFrom === rTo) {
      sameColAbove.get(e.to)!.add(e.from);
    } else if (rFrom < rTo) {
      crossParents.get(e.to)!.push(e.from);
      crossChildren.get(e.from)!.push(e.to);
    } else {
      crossParents.get(e.from)!.push(e.to);
      crossChildren.get(e.to)!.push(e.from);
    }
  }

  // Sort within each stage column respecting intra-column causal order + barycenter alignment.
  const topoSortColumn = (col: InquiryNode[], score: (n: InquiryNode) => number): InquiryNode[] => {
    if (col.length <= 1) return col;
    const inCol = new Set(col.map(n => n.id));
    const placed = new Set<string>();
    const out: InquiryNode[] = [];
    const pool = [...col].sort((a, b) => score(a) - score(b) || (nodeMap.get(a.id)!.idx - nodeMap.get(b.id)!.idx));
    while (out.length < col.length) {
      let idx = pool.findIndex(n => !placed.has(n.id) && [...(sameColAbove.get(n.id) ?? [])].every(dep => !inCol.has(dep) || placed.has(dep)));
      if (idx < 0) idx = pool.findIndex(n => !placed.has(n.id));
      const picked = pool[idx]!;
      placed.add(picked.id);
      out.push(picked);
    }
    return out;
  };

  for (let r = 0; r < numRanks; r++) {
    cols[r] = topoSortColumn(cols[r]!, n => nodeMap.get(n.id)!.idx);
  }

  const orderIndex = () => {
    const pos = new Map<string, number>();
    for (const col of cols) col.forEach((n, idx) => pos.set(n.id, idx));
    return pos;
  };
  for (let pass = 0; pass < 3; pass++) {
    const forward = pass % 2 === 0;
    const pos = orderIndex();
    const indices = forward
      ? Array.from({ length: Math.max(0, numRanks - 1) }, (_, i) => i + 1)
      : Array.from({ length: Math.max(0, numRanks - 1) }, (_, i) => numRanks - 2 - i);
    for (const r of indices) {
      cols[r] = topoSortColumn(cols[r]!, n => {
        const neighbors = (forward ? crossParents.get(n.id) : crossChildren.get(n.id)) ?? [];
        return neighbors.length
          ? neighbors.reduce((s, id) => s + (pos.get(id) ?? 0), 0) / neighbors.length
          : pos.get(n.id) ?? 0;
      });
      cols[r]!.forEach((n, idx) => pos.set(n.id, idx));
    }
  }

  // Assign each unique figure at most once on the canvas (preferring finding > anomaly > decision).
  const figByNode = new Map<string, string | null>(web.nodes.map(n => [n.id, null]));
  const figurePriority: Record<InquiryNode['kind'], number> = {
    finding: 0,
    anomaly: 1,
    decision: 2,
    question: 3,
    open: 4,
  };
  const usedFigures = new Set<string>();
  const nodesForFigures = [...web.nodes].sort(
    (a, b) => (figurePriority[a.kind] - figurePriority[b.kind]) || (nodeMap.get(a.id)!.idx - nodeMap.get(b.id)!.idx),
  );
  for (const n of nodesForFigures) {
    const candidates = n.files.filter(f => /\.(?:png|jpe?g|svg|webp)$/i.test(f));
    let chosen: string | null = null;
    for (const c of candidates) {
      if (usedFigures.has(c)) continue;
      if (options.figureForNode) {
        const checked = options.figureForNode({ ...n, files: [c] });
        if (checked) { chosen = checked; break; }
      } else {
        chosen = c;
        break;
      }
    }
    if (chosen) {
      usedFigures.add(chosen);
      figByNode.set(n.id, chosen);
    }
  }

  const heightByNode = new Map<string, number>();
  for (const n of web.nodes) heightByNode.set(n.id, estimateCardHeight(n, figByNode.get(n.id) ?? null));

  const colHeights = cols.map(col =>
    col.reduce((sum, n, idx) => sum + heightByNode.get(n.id)! + (idx > 0 ? S.rowGap : 0), 0),
  );
  const maxColHeight = Math.max(0, ...colHeights);

  const items: InquiryLayoutItem[] = [];
  const columns: InquiryLayoutColumn[] = [];
  const centerY = new Map<string, number>();

  for (let r = 0; r < numRanks; r++) {
    const col = cols[r]!;
    const x = S.padX + r * (S.cardWidth + S.colGap);
    const stageIdx = presentStages[r] ?? 0;
    columns.push({ rank: r, kind: stageKinds[stageIdx] ?? 'finding', x, width: S.cardWidth });

    let freeY = S.padTop + Math.max(0, Math.round((maxColHeight - colHeights[r]!) * 0.35));
    for (const n of col) {
      const h = heightByNode.get(n.id)!;
      const ps = (crossParents.get(n.id) ?? []).map(p => centerY.get(p)).filter((v): v is number => v !== undefined);
      const idealTop = ps.length && col.length === 1
        ? Math.round(ps.reduce((a, b) => a + b, 0) / ps.length - h / 2)
        : freeY;
      const y = Math.min(S.padTop + Math.max(0, maxColHeight - h), Math.max(freeY, idealTop));
      items.push({
        id: n.id,
        node: n,
        rank: r,
        x,
        y,
        width: S.cardWidth,
        height: h,
        figurePath: figByNode.get(n.id) ?? null,
      });
      centerY.set(n.id, y + h / 2);
      freeY = y + h + S.rowGap;
    }
  }

  const maxBottom = items.reduce((m, it) => Math.max(m, it.y + it.height), 0);
  const maxRight = S.padX + numRanks * S.cardWidth + Math.max(0, numRanks - 1) * S.colGap + S.padX;

  const wires: InquiryLayoutWire[] = dagEdges.map(e => ({
    id: e.id,
    from: e.from,
    to: e.to,
    relation: e.relation,
    label: e.label,
    spanRanks: (rank.get(e.to) ?? 0) - (rank.get(e.from) ?? 0),
  }));

  return {
    items,
    columns,
    wires,
    ranks: numRanks,
    width: maxRight,
    height: maxBottom + S.padBottom,
  };
}

export function causalNeighborhood(web: InquiryWeb, focusId: string | null) {
  if (!focusId || !web.nodes.some(n => n.id === focusId)) return null;
  const nodes = new Set<string>([focusId]);
  const upstream = new Set<string>();
  const downstream = new Set<string>();
  const edges = new Set<string>();
  const upQueue = [focusId];
  while (upQueue.length) {
    const cur = upQueue.shift()!;
    for (const e of web.edges) {
      if (e.to === cur) {
        edges.add(e.id);
        if (!upstream.has(e.from) && e.from !== focusId) {
          upstream.add(e.from);
          nodes.add(e.from);
          upQueue.push(e.from);
        }
      }
    }
  }
  const downQueue = [focusId];
  while (downQueue.length) {
    const cur = downQueue.shift()!;
    for (const e of web.edges) {
      if (e.from === cur) {
        edges.add(e.id);
        if (!downstream.has(e.to) && e.to !== focusId) {
          downstream.add(e.to);
          nodes.add(e.to);
          downQueue.push(e.to);
        }
      }
    }
  }
  return {
    nodes,
    upstream,
    downstream,
    edges,
    upstreamCount: upstream.size,
    downstreamCount: downstream.size,
  };
}
