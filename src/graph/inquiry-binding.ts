import { ancestors, lineFiles, type Claim, type WorkLayers, type WorkNode } from '../work-layers.js';
import type { InquiryNode, InquiryNodeKind, InquiryWeb } from './map-notes.js';

export interface BoundPivot {
  inquiry: InquiryNode;
  lineId: string;
  askId?: string;
  activityId?: string;
  targetId: string;
  relatedPaths: string[];
  at: number;
}

export interface LineInquirySummary {
  lead: InquiryNode | null;
  turningPoints: InquiryNode[];
  findings: InquiryNode[];
  openQuestions: InquiryNode[];
  questions: InquiryNode[];
}

export interface InquiryBinding {
  headline: string | null;
  agent: string | null;
  model: string | null;
  at: string | null;
  // Direct milestone attached to an activity (or ask when activity-less).
  byActivity: Map<string, InquiryNode>;
  // All inquiry nodes associated with any work node (line, ask, activity, step) for the Inspector.
  byWorkNode: Map<string, InquiryNode[]>;
  // Enriched metadata matched to notes claims by shared files.
  byClaim: Map<string, InquiryNode>;
  // Summary per line of work for closed LineCards and open frame headers.
  byLine: Map<string, LineInquirySummary>;
  // Ordered turning points (anomaly + decision) across the graph for the Pivot stepper.
  pivots: BoundPivot[];
  // Primary figures/deliverables that stay stretched (unstacked) when Smart Folding is active.
  heroFilesByLine: Map<string, Set<string>>;
}

const isFigurePath = (p: string) => /\.(?:png|jpe?g|svg|webp)$/i.test(p);

const kindRank: Record<InquiryNodeKind, number> = {
  decision: 0,
  anomaly: 1,
  finding: 2,
  open: 3,
  question: 4,
};

export function computeHeroFiles(layers: WorkLayers, web: InquiryWeb | null): Map<string, Set<string>> {
  const root = layers.nodes.get(layers.root);
  const out = new Map<string, Set<string>>();
  if (!root) return out;

  const webCited = new Map<string, number>();
  if (web) {
    for (const n of web.nodes) {
      const weight = n.kind === 'finding' ? 4 : n.kind === 'anomaly' ? 3 : n.kind === 'decision' ? 2 : 1;
      for (const f of n.files) webCited.set(f, (webCited.get(f) ?? 0) + weight);
    }
  }
  const claimCited = new Map<string, number>();
  for (const c of layers.claims) {
    for (const f of c.paths) claimCited.set(f, (claimCited.get(f) ?? 0) + (c.kind === 'finding' ? 3 : 2));
  }

  for (const lineId of root.children) {
    const made = lineFiles(layers, lineId).made.map(f => f.path);
    const heroes = new Set<string>();
    if (made.length <= 3) {
      for (const p of made) heroes.add(p);
      out.set(lineId, heroes);
      continue;
    }

    const score = (p: string) => (webCited.get(p) ?? 0) * 10 + (claimCited.get(p) ?? 0) * 5;
    const figures = made.filter(isFigurePath).sort((a, b) => score(b) - score(a));
    for (const fig of figures.slice(0, 2)) heroes.add(fig);

    // Keep at most 1 high-value interactive deliverable or summary report unstacked alongside hero figures.
    const deliverables = made
      .filter(p => !heroes.has(p) && /\.(?:rho\.html|html|pdf|md)$/i.test(p) && !/SKILL\.md$/i.test(p))
      .sort((a, b) => score(b) - score(a));
    if (deliverables[0]) heroes.add(deliverables[0]);

    // If fewer than 2 heroes were found (e.g. a table-only pipeline), keep the top 2 cited outputs visible.
    if (heroes.size < 2) {
      const ranked = [...made].filter(p => !heroes.has(p)).sort((a, b) => score(b) - score(a));
      for (const p of ranked.slice(0, 2 - heroes.size)) heroes.add(p);
    }
    out.set(lineId, heroes);
  }
  return out;
}

export function bindInquiryToLayers(layers: WorkLayers, web: InquiryWeb | null): InquiryBinding {
  const heroFilesByLine = computeHeroFiles(layers, web);
  const empty: InquiryBinding = {
    headline: web?.headline ?? null,
    agent: web?.agent ?? null,
    model: web?.model ?? null,
    at: web?.at ?? null,
    byActivity: new Map(),
    byWorkNode: new Map(),
    byClaim: new Map(),
    byLine: new Map(),
    pivots: [],
    heroFilesByLine,
  };
  if (!web || !web.nodes.length) return empty;

  const root = layers.nodes.get(layers.root);
  if (!root) return empty;
  const lines = root.children.map(id => layers.nodes.get(id)).filter((n): n is WorkNode => !!n);
  if (!lines.length) return empty;

  const byActivity = new Map<string, InquiryNode>();
  const byWorkNode = new Map<string, InquiryNode[]>();
  const byClaim = new Map<string, InquiryNode>();
  const byLine = new Map<string, LineInquirySummary>();

  for (const l of lines) {
    byLine.set(l.id, { lead: null, turningPoints: [], findings: [], openQuestions: [], questions: [] });
  }

  const pushWork = (id: string | undefined, node: InquiryNode) => {
    if (!id || !layers.nodes.has(id)) return;
    const list = byWorkNode.get(id) ?? [];
    if (!list.some(x => x.id === node.id)) list.push(node);
    byWorkNode.set(id, list);
  };

  // Pre-index all activities and which files/steps fall under each activity.
  const allActivities: Array<{ node: WorkNode; lineId: string; askId?: string; stepIds: Set<string>; touchedFiles: Set<string>; madeFiles: Set<string> }> = [];
  for (const n of layers.nodes.values()) {
    if (n.level !== 'activity') continue;
    const chain = ancestors(layers, n.id);
    const lineId = chain.find(id => layers.nodes.get(id)?.level === 'line');
    if (!lineId) continue;
    const askId = chain.find(id => layers.nodes.get(id)?.level === 'ask');
    const stepIds = new Set<string>([n.id, ...n.children]);
    const touchedFiles = new Set<string>();
    const madeFiles = new Set<string>();
    for (const t of layers.touches) {
      if (stepIds.has(t.work)) {
        touchedFiles.add(t.path);
        if (t.makes) madeFiles.add(t.path);
      }
    }
    allActivities.push({ node: n, lineId, askId, stepIds, touchedFiles, madeFiles });
  }

  const claimedActivities = new Set<string>();
  const pivots: BoundPivot[] = [];

  // Process turning points (decision, anomaly) first so they claim their best activity anchors.
  const orderedNodes = [...web.nodes].sort((a, b) => kindRank[a.kind] - kindRank[b.kind]);

  for (const inq of orderedNodes) {
    // 1. Score every activity against this InquiryNode's sources and files.
    let bestAct: (typeof allActivities)[number] | null = null;
    let bestScore = 0;
    for (const act of allActivities) {
      let score = 0;
      for (const s of inq.sources) {
        if (act.stepIds.has(s)) score += 6;
        else if (s === act.askId) score += 2;
        else if (s === act.lineId) score += 1;
      }
      for (const f of inq.files) {
        if (act.madeFiles.has(f)) score += 5;
        else if (act.touchedFiles.has(f)) score += 2;
      }
      // Slight preference for unoccupied activities so distinct turning points spread cleanly across activities.
      if (score > 0 && !claimedActivities.has(act.node.id)) score += 1.5;
      if (score > bestScore) {
        bestScore = score;
        bestAct = act;
      }
    }

    // 2. Determine owning line even when there are 0 activities (e.g. notes-only or single-step lines).
    let lineId = bestAct?.lineId;
    if (!lineId) {
      for (const s of inq.sources) {
        const hitLine = ancestors(layers, s).find(id => layers.nodes.get(id)?.level === 'line');
        if (hitLine) { lineId = hitLine; break; }
      }
    }
    if (!lineId && inq.files.length) {
      const hitLine = lines.find(l => {
        const lf = lineFiles(layers, l.id);
        return inq.files.some(f => lf.made.some(m => m.path === f) || lf.used.some(u => u.path === f));
      });
      if (hitLine) lineId = hitLine.id;
    }
    lineId ??= lines[0]!.id;

    const lineSummary = byLine.get(lineId);
    if (lineSummary) {
      if (inq.kind === 'anomaly' || inq.kind === 'decision') lineSummary.turningPoints.push(inq);
      else if (inq.kind === 'finding') lineSummary.findings.push(inq);
      else if (inq.kind === 'open') lineSummary.openQuestions.push(inq);
      else if (inq.kind === 'question') lineSummary.questions.push(inq);
    }

    pushWork(lineId, inq);
    for (const s of inq.sources) pushWork(s, inq);

    if (bestAct) {
      pushWork(bestAct.askId, inq);
      pushWork(bestAct.node.id, inq);
      if ((inq.kind === 'decision' || inq.kind === 'anomaly') && !byActivity.has(bestAct.node.id)) {
        byActivity.set(bestAct.node.id, inq);
        claimedActivities.add(bestAct.node.id);
      }
    }

    // 3. Match findings & decisions to claims on the same line by shared files.
    if (inq.kind === 'finding' || inq.kind === 'decision') {
      const lineClaims = layers.claims.filter(c => c.line === lineId && !byClaim.has(c.id));
      let bestClaim: Claim | null = null;
      let bestClaimOverlap = 0;
      for (const c of lineClaims) {
        const overlap = c.paths.filter(p => inq.files.includes(p)).length;
        if (overlap > bestClaimOverlap) {
          bestClaimOverlap = overlap;
          bestClaim = c;
        }
      }
      if (bestClaim) byClaim.set(bestClaim.id, inq);
    }

    // 4. Register turning points (anomaly + decision) for the toolbar Pivot stepper.
    if (inq.kind === 'anomaly' || inq.kind === 'decision') {
      const targetNode = bestAct?.node ?? layers.nodes.get(lineId)!;
      pivots.push({
        inquiry: inq,
        lineId,
        askId: bestAct?.askId,
        activityId: bestAct?.node.id,
        targetId: bestAct?.node.id ?? bestAct?.askId ?? lineId,
        relatedPaths: inq.files,
        at: targetNode.start || 0,
      });
    }
  }

  for (const summary of byLine.values()) {
    summary.lead = summary.turningPoints.find(n => n.kind === 'decision')
      ?? summary.turningPoints[0]
      ?? summary.findings[0]
      ?? summary.questions[0]
      ?? null;
  }

  pivots.sort((a, b) => a.at - b.at);

  return {
    headline: web.headline,
    agent: web.agent,
    model: web.model,
    at: web.at,
    byActivity,
    byWorkNode,
    byClaim,
    byLine,
    pivots,
    heroFilesByLine,
  };
}
