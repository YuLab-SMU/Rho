import type { FileKind, ScriptAstSummary } from '../work-graph.js';
import type { Claim, WorkLayers, WorkNode } from '../work-layers.js';
import {
  flows,
  isNotes,
  lineCoordination,
  lineExploration,
  lineFiles,
  talksOf,
} from '../work-layers.js';
import type { SceneSignals } from './coordination-store.js';
import { cleanSessionDisplayName } from './file-sessions.js';
import { plainText } from '../notes-meaning.js';

// First-principles Atomic Graph Grammar:
//   Atomic Node Primitives -> Distinct Pre-Attentive Silhouettes (zero overloaded bullseyes!)
//   Atomic Relation Primitives -> Relational Meaning -> High-Signal Micro-Annotations
//   Spatial Region Primitives -> Disjoint Sub-Catchments / Community Area Hulls / Radial Orbits
//   Structural Profiler -> Rule-Driven Topology Recommendation (zero hardcoded templates)

export type GraphTopologyId = 'catchment' | 'ramification' | 'communities' | 'arcs' | 'radial';

export type NodeEntityKind =
  | 'agent'
  | 'data'
  | 'code'
  | 'output'
  | 'figure'
  | 'claim'
  | 'choice'
  | 'scratch'
  | 'bundle';

export type NodePrimitive =
  | 'ring-agent'
  | 'scaled-data'
  | 'transform-code'
  | 'artifact-output'
  | 'artifact-figure'
  | 'epistemic-beacon'
  | 'choice-fork'
  | 'ghost-leaf'
  | 'cluster-stack';

export type EdgeRelationKind =
  | 'reads'
  | 'runs'
  | 'produces'
  | 'flows'
  | 'cowrites'
  | 'conflicts'
  | 'handoff-blocked'
  | 'takeover'
  | 'grounds'
  | 'supersedes'
  | 'explores-scratch';

export type EdgePrimitive =
  | 'weighted-stream'
  | 'arc-jump'
  | 'bidirectional-tie'
  | 'conflict-spark'
  | 'dendrite-twig'
  | 'evidential-ray'
  | 'radial-chord';

export type RegionPrimitive = 'sub-catchment' | 'community-hull' | 'concentric-orbit';

export type EpistemicStatus =
  | 'conflict'
  | 'unknown'
  | 'match'
  | 'note'
  | 'choice-active'
  | 'choice-superseded'
  | 'choice-deferred'
  | null;

export type StageColumn = 'inputs' | 'work' | 'scripts' | 'outputs' | 'concluded';

export interface NodeAtom {
  id: string;
  selectId: string;
  entityKind: NodeEntityKind;
  primitive: NodePrimitive;
  stage: StageColumn;
  lineId: string;
  communityId: number;
  isBridgeHub: boolean;
  title: string;
  fullTitle: string;
  subtitle: string;
  annotationChips: string[];
  path?: string;
  paths?: string[];
  bundleKey?: string;
  bundleOpen?: boolean;
  fileCategory?: FileKind;
  claimId?: string;
  claimText?: string;
  historyNote?: string;
  epistemicStatus: EpistemicStatus;
  agent?: string;
  colorIndex: number;
  weight: number;
  degree: number;
  radius: number;
  priority: number;
  active: boolean;
  failed: number;
  conflicts: number;
  blockedHandoffs: number;
  takeovers: number;
  scratchCount: number;
  steps: number;
  startMs: number;
  endMs: number;
  updatedLater: boolean;
  isFigure: boolean;
  isQuiet: boolean;
  isSubtle: boolean;
}

export interface EdgeAtom {
  id: string;
  from: string;
  to: string;
  relation: EdgeRelationKind;
  primitive: EdgePrimitive;
  weight: number;
  strokeWidth: number;
  directed: boolean;
  bidirectional: boolean;
  dashed: boolean;
  dotted: boolean;
  tone: 'neutral' | 'flow' | 'conflict' | 'takeover' | 'blocked' | 'epistemic' | 'scratch' | 'supersede';
  label: string;
  microTag: string;
  paths: string[];
  conflicts: number;
  handoffId?: string;
  reason?: string | null;
}

export interface CommunitySummary {
  id: number;
  label: string;
  colorIndex: number;
  nodeIds: string[];
  agentCount: number;
  fileCount: number;
  claimCount: number;
  conflicts: number;
}

export interface HubMetric {
  nodeId: string;
  label: string;
  entityKind: NodeEntityKind;
  degree: number;
  weight: number;
  conflicts: number;
  path?: string;
}

export interface GraphTopologyProfile {
  nodeCount: number;
  edgeCount: number;
  agentCount: number;
  fileCount: number;
  claimCount: number;
  scratchCount: number;
  failedSteps: number;
  supersededCount: number;
  conflictedClaims: number;
  updatedLaterClaims: number;
  writeConflicts: number;
  blockedHandoffs: number;
  reroutedHandoffs: number;
  overlapRatio: number;
  communityCount: number;
  hubConcentration: number;
  branchingRatio: number;
  topHub: HubMetric | null;
  recommendedTopology: GraphTopologyId;
  recommendedReason: string;
  communities: CommunitySummary[];
}

export interface CompiledGraph {
  nodes: NodeAtom[];
  nodeById: Map<string, NodeAtom>;
  edges: EdgeAtom[];
  communities: CommunitySummary[];
  profile: GraphTopologyProfile;
  stagesPresent: StageColumn[];
}

export interface BlastRadiusResult {
  focalId: string;
  upstream1: string[];
  upstream2: string[];
  downstream1: string[];
  downstream2: string[];
  scratchOffshoots: string[];
  affectedClaims: string[];
  affectedFiles: string[];
  edges: EdgeAtom[];
}

export interface CompileGrammarOptions {
  sceneSignals?: SceneSignals | null;
  scriptAst?: ReadonlyMap<string, ScriptAstSummary> | Record<string, ScriptAstSummary> | null;
  showQuiet?: boolean;
  smartFold?: boolean;
  expandedBundles?: ReadonlySet<string>;
  focusedPath?: string | null;
  hasFigurePreview?: (path: string) => boolean;
}

const isImagePath = (p: string) => /\.(png|jpe?g|svg|webp)$/i.test(p);

function basename(p: string): string {
  const parts = p.split('/');
  return parts[parts.length - 1] || p;
}

function shorten(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, max - 1).trimEnd() + '…';
}

function normalizeNameKey(raw: string): string {
  return raw.toLowerCase().replace(/[^a-z0-9\u4e00-\u9fff]+/g, ' ').trim();
}

// Strip raw machine tags (`[check ...]`, `[supersedes: ...]`) from claim labels
// while keeping full human wording intact (never chop sentence endings mid-phrase).
function cleanClaimLabel(raw: string): string {
  return plainText(raw)
    .replace(/\[(?:check|supersedes)[^\]]*\]/gi, '')
    .replace(/\s{2,}/g, ' ')
    .replace(/\s+([.,。；;:])/g, '$1')
    .trim();
}

function claimHistoryHint(c: Claim): string {
  const updated = c.trace?.files.filter(f => f.later) ?? [];
  if (updated.length === 1) return `${basename(updated[0]!.path)} · updated later`;
  if (updated.length > 1) return `${updated.length} files · updated later`;
  return '';
}

function claimEpistemic(c: Claim): EpistemicStatus {
  if (c.kind === 'choice') {
    if (c.choiceStatus === 'superseded') return 'choice-superseded';
    if (c.choiceStatus === 'deferred') return 'choice-deferred';
    return 'choice-active';
  }
  const st = c.consistency?.status;
  if (st === 'conflict' || st === 'unknown' || st === 'match') return st;
  return 'note';
}

function classifyFileEntity(path: string, category: FileKind | undefined, isOutput: boolean): {
  entityKind: NodeEntityKind;
  primitive: NodePrimitive;
  stage: StageColumn;
  isFigure: boolean;
} {
  if (path.startsWith('.rho/scratch/')) {
    return { entityKind: 'scratch', primitive: 'ghost-leaf', stage: 'outputs', isFigure: false };
  }
  const fig = category === 'figures' || isImagePath(path);
  if (fig) {
    return { entityKind: 'figure', primitive: 'artifact-figure', stage: isOutput ? 'outputs' : 'inputs', isFigure: true };
  }
  if (category === 'code' || /\.(r|py|sh|js|mjs|ts|qmd|rmd|ipynb)$/i.test(path)) {
    return { entityKind: 'code', primitive: 'transform-code', stage: 'scripts', isFigure: false };
  }
  if (isOutput || category === 'results') {
    return { entityKind: 'output', primitive: 'artifact-output', stage: 'outputs', isFigure: false };
  }
  return { entityKind: 'data', primitive: 'scaled-data', stage: 'inputs', isFigure: false };
}

function computeScaledRadius(entityKind: NodeEntityKind, weight: number, degree: number, conflicts: number): number {
  if (entityKind === 'scratch') return 6.5;
  if (entityKind === 'bundle') return 13.5;
  if (entityKind === 'claim' || entityKind === 'choice') {
    return Math.min(16, Math.max(9.5, 9.5 + Math.sqrt(degree) * 1.9));
  }
  if (entityKind === 'agent') {
    return Math.min(21, Math.max(13, 12 + Math.sqrt(Math.max(1, weight) + degree * 1.3) * 1.8));
  }
  const boost = conflicts > 0 ? 2.5 : 0;
  return Math.min(20, Math.max(8, 7.5 + Math.sqrt(Math.max(1, weight) + degree * 1.4) * 2.0 + boost));
}

function computeNodePriority(node: NodeAtom): number {
  let p = 36;
  if (node.conflicts > 0 || node.blockedHandoffs > 0) p += 40;
  if (node.epistemicStatus === 'conflict') p += 38;
  if (node.epistemicStatus === 'unknown' || node.updatedLater) p += 26;
  if (node.entityKind === 'agent') p += 30;
  if (node.entityKind === 'claim' || node.entityKind === 'choice') p += 24;
  if (node.entityKind === 'figure') p += 18;
  if (node.entityKind === 'bundle') p += 16;
  if (node.isBridgeHub) p += 22;
  if (node.entityKind === 'scratch') p -= 18;
  p += Math.min(18, node.degree * 2.4);
  if (node.active) p += 15;
  return Math.round(p);
}

// Deterministic community detection + cross-community shared bridge hub detection!
function assignCommunities(nodes: NodeAtom[], edges: EdgeAtom[]): CommunitySummary[] {
  if (!nodes.length) return [];
  const adj = new Map<string, Array<{ to: string; w: number }>>();
  for (const n of nodes) adj.set(n.id, []);
  for (const e of edges) {
    if (!adj.has(e.from) || !adj.has(e.to)) continue;
    const bonus = e.relation === 'conflicts' || e.relation === 'takeover' ? 3 : e.relation === 'explores-scratch' ? 2.5 : 1.5;
    const w = Math.max(1, e.weight) * bonus;
    adj.get(e.from)!.push({ to: e.to, w });
    adj.get(e.to)!.push({ to: e.from, w });
  }

  const lineIndex = new Map<string, number>();
  const labelOf = new Map<string, number>();
  for (const n of nodes) {
    if (!lineIndex.has(n.lineId)) lineIndex.set(n.lineId, lineIndex.size);
    labelOf.set(n.id, lineIndex.get(n.lineId)!);
  }

  for (let pass = 0; pass < 4; pass++) {
    for (const n of nodes) {
      if (n.entityKind === 'agent' || n.entityKind === 'scratch') continue;
      const nbrs = adj.get(n.id) ?? [];
      if (!nbrs.length) continue;
      const scores = new Map<number, number>();
      scores.set(labelOf.get(n.id)!, 0.8);
      for (const { to, w } of nbrs) {
        const lbl = labelOf.get(to)!;
        scores.set(lbl, (scores.get(lbl) ?? 0) + w);
      }
      let bestLbl = labelOf.get(n.id)!;
      let bestScore = -1;
      for (const [lbl, sc] of scores) {
        if (sc > bestScore || (sc === bestScore && lbl < bestLbl)) {
          bestScore = sc;
          bestLbl = lbl;
        }
      }
      labelOf.set(n.id, bestLbl);
    }
  }

  const grouped = new Map<number, NodeAtom[]>();
  for (const n of nodes) {
    const lbl = labelOf.get(n.id) ?? 0;
    const arr = grouped.get(lbl);
    if (arr) arr.push(n);
    else grouped.set(lbl, [n]);
  }
  const ordered = [...grouped.values()].sort((a, b) => b.length - a.length || a[0]!.id.localeCompare(b[0]!.id));
  const summaries: CommunitySummary[] = [];
  ordered.forEach((members, idx) => {
    const leadAgent = members.find(m => m.entityKind === 'agent');
    const leadHub = [...members].sort((a, b) => b.degree - a.degree)[0];
    const teamColor = leadAgent?.colorIndex ?? leadHub?.colorIndex ?? idx;
    for (const m of members) {
      m.communityId = idx;
      // Keep every community member harmonized with its hull & hub agent hue!
      if (m.entityKind !== 'scratch') m.colorIndex = teamColor;
    }
    const label = leadAgent?.title || leadHub?.title || `Cluster ${idx + 1}`;
    summaries.push({
      id: idx,
      label: shorten(label, 42),
      colorIndex: teamColor,
      nodeIds: members.map(m => m.id),
      agentCount: members.filter(m => m.entityKind === 'agent').length,
      fileCount: members.filter(m => m.entityKind === 'data' || m.entityKind === 'code' || m.entityKind === 'output' || m.entityKind === 'figure').length,
      claimCount: members.filter(m => m.entityKind === 'claim' || m.entityKind === 'choice').length,
      conflicts: members.reduce((sum, m) => sum + m.conflicts, 0),
    });
  });

  // Identify shared cross-community bridge hubs (datasets/files feeding >= 2 distinct communities)
  // so Community Area Grouping keeps shared hubs cleanly outside single-team hulls!
  if (summaries.length >= 2) {
    const byId = new Map(nodes.map(n => [n.id, n]));
    for (const n of nodes) {
      if (n.entityKind !== 'data' && n.entityKind !== 'output') continue;
      const touchedComms = new Set<number>();
      for (const { to } of adj.get(n.id) ?? []) {
        const other = byId.get(to);
        if (other && other.entityKind !== 'scratch') touchedComms.add(other.communityId);
      }
      if (touchedComms.size >= 2) n.isBridgeHub = true;
    }
  }

  return summaries;
}

function computeHubConcentration(nodes: NodeAtom[]): { gini: number; topHub: HubMetric | null } {
  if (nodes.length < 3) return { gini: 0, topHub: null };
  const sorted = [...nodes].sort((a, b) => b.degree - a.degree || b.weight - a.weight);
  const top = sorted[0]!;
  const totalDeg = sorted.reduce((s, n) => s + Math.max(0, n.degree), 0);
  if (totalDeg === 0) return { gini: 0, topHub: null };
  const share = top.degree / totalDeg;
  const mean = totalDeg / sorted.length;
  const ratio = mean > 0 ? Math.min(1, (top.degree / mean - 1) / Math.max(3, sorted.length * 0.45)) : 0;
  const concentration = Math.min(1, Math.max(share * 1.4, ratio));
  return {
    gini: Number(concentration.toFixed(3)),
    topHub: {
      nodeId: top.id,
      label: top.title,
      entityKind: top.entityKind,
      degree: top.degree,
      weight: top.weight,
      conflicts: top.conflicts,
      path: top.path,
    },
  };
}

export function recommendTopologyFromProfile(profile: Omit<GraphTopologyProfile, 'recommendedTopology' | 'recommendedReason'>): {
  topology: GraphTopologyId;
  reason: string;
} {
  if (profile.writeConflicts > 0 || profile.blockedHandoffs > 0 || profile.reroutedHandoffs > 0) {
    const parts: string[] = [];
    if (profile.writeConflicts > 0) parts.push(`${profile.writeConflicts} CAS conflict${profile.writeConflicts === 1 ? '' : 's'}`);
    if (profile.blockedHandoffs > 0) parts.push(`${profile.blockedHandoffs} blocked handoff${profile.blockedHandoffs === 1 ? '' : 's'}`);
    if (profile.reroutedHandoffs > 0) parts.push(`${profile.reroutedHandoffs} takeover${profile.reroutedHandoffs === 1 ? '' : 's'}`);
    return { topology: 'arcs', reason: `${parts.join(', ')} — temporal arcs show race timing & takeovers` };
  }
  if (profile.agentCount >= 2 && profile.overlapRatio >= 0.12) {
    return {
      topology: 'arcs',
      reason: `${profile.agentCount} overlapping sessions (${Math.round(profile.overlapRatio * 100)}% concurrent) — temporal tracks expose parallel turns`,
    };
  }
  if (
    profile.scratchCount >= 2
    || (profile.failedSteps >= 3 && profile.branchingRatio >= 0.28)
    || (profile.supersededCount >= 2 && profile.branchingRatio >= 0.22)
  ) {
    const parts: string[] = [];
    if (profile.scratchCount > 0) parts.push(`${profile.scratchCount} scratch branches`);
    if (profile.failedSteps > 0) parts.push(`${profile.failedSteps} failed steps`);
    if (profile.supersededCount > 0) parts.push(`${profile.supersededCount} superseded choices`);
    return {
      topology: 'ramification',
      reason: `${parts.join(', ')} — ramification tree exposes discarded attempts alongside deliverables`,
    };
  }
  if (
    (profile.communityCount >= 3 && profile.nodeCount >= 16)
    || (profile.communityCount >= 2 && profile.nodeCount >= 24 && profile.claimCount < 8)
  ) {
    return {
      topology: 'communities',
      reason: `${profile.communityCount} distinct communities across ${profile.nodeCount} nodes — area grouping separates clusters and bridges`,
    };
  }
  if (profile.hubConcentration >= 0.62 && profile.nodeCount >= 9 && profile.communityCount <= 2 && profile.topHub) {
    return {
      topology: 'radial',
      reason: `High centrality around ${profile.topHub.label} (degree ${profile.topHub.degree}) — radial orbit highlights blast radius`,
    };
  }
  const reasonParts: string[] = [];
  if (profile.claimCount > 0) reasonParts.push(`${profile.claimCount} claim${profile.claimCount === 1 ? '' : 's'}`);
  if (profile.fileCount > 0) reasonParts.push(`${profile.fileCount} artifact${profile.fileCount === 1 ? '' : 's'}`);
  if (profile.agentCount > 0) reasonParts.push(`${profile.agentCount} line${profile.agentCount === 1 ? '' : 's'}`);
  return {
    topology: 'catchment',
    reason: reasonParts.length
      ? `${reasonParts.join(' · ')} — catchment flow maps inputs through workstreams to conclusions`
      : 'Catchment flow maps project lineage from inputs to outputs',
  };
}

function maybeBuildOutputBundles(
  lineId: string,
  madePaths: string[],
  importantPaths: ReadonlySet<string>,
  smartFold: boolean,
  expandedBundles: ReadonlySet<string>,
): { direct: string[]; bundles: Array<{ key: string; label: string; paths: string[]; open: boolean }> } {
  if (!smartFold || madePaths.length <= 5) {
    return { direct: madePaths, bundles: [] };
  }
  const direct: string[] = [];
  const rest: string[] = [];
  for (const p of madePaths) {
    if (importantPaths.has(p) || isImagePath(p)) direct.push(p);
    else rest.push(p);
  }
  if (rest.length < 4) return { direct: madePaths, bundles: [] };
  const key = `${lineId}|bundle|outputs`;
  const isOpen = expandedBundles.has(key);
  return {
    direct: isOpen ? madePaths : direct,
    bundles: [{ key, label: `${rest.length} output files`, paths: rest, open: isOpen }],
  };
}

interface GrammarBuildCtx {
  layers: WorkLayers;
  visibleLines: WorkNode[];
  nodes: NodeAtom[];
  nodeById: Map<string, NodeAtom>;
  edges: EdgeAtom[];
  lineIndexMap: Map<string, number>;
  makerLineByPath: Map<string, string>;
  addNode: (atom: NodeAtom) => NodeAtom;
  addEdge: (params: Omit<EdgeAtom, 'id' | 'strokeWidth'> & { id?: string }) => void;
  ensureFileNode: (path: string, ownerLineId: string, isOutput: boolean) => NodeAtom;
}

// Reconcile external coordination sessions (CAS writes, conflicts, scratch files, handoffs)
// into matching existing workstream lines BEFORE creating synthetic agent nodes (zero duplicate hubs!).
function ingestCoordinationSessions(ctx: GrammarBuildCtx): void {
  const { layers, visibleLines, nodeById, lineIndexMap, addNode, addEdge, ensureFileNode } = ctx;
  const coordEvents = layers.coordinationEvents ?? [];
  if (!coordEvents.length) return;

  const lineByConv = new Map<string, string>();
  const lineByNormTitle = new Map<string, string>();
  const lineByPath = new Map<string, string>();
  for (const l of visibleLines) {
    for (const cid of l.conversations ?? []) lineByConv.set(cid, l.id);
    const norm = normalizeNameKey(l.title || l.said || '');
    if (norm) lineByNormTitle.set(norm, l.id);
    const lf = lineFiles(layers, l.id);
    for (const f of [...lf.made, ...lf.used]) if (!lineByPath.has(f.path)) lineByPath.set(f.path, l.id);
    for (const c of layers.claims) {
      if (c.line === l.id) for (const p of c.paths) if (!lineByPath.has(p)) lineByPath.set(p, l.id);
    }
  }

  const synthStats = new Map<string, {
    id: string; agent: string; writes: string[]; conflicts: Map<string, number>;
    scratch: string[]; blocked: number; takeovers: number; firstMs: number; lastMs: number;
  }>();
  const ensureSynth = (sid: string, agentHint?: string | null) => {
    let s = synthStats.get(sid);
    if (!s) {
      s = { id: sid, agent: (agentHint || sid).trim(), writes: [], conflicts: new Map(), scratch: [], blocked: 0, takeovers: 0, firstMs: Infinity, lastMs: 0 };
      synthStats.set(sid, s);
    } else if (agentHint && s.agent === sid) {
      s.agent = agentHint.trim();
    }
    return s;
  };
  const handoffEdges: Array<{ fromSid: string; toSid: string; path: string; reason: string | null; id: string }> = [];

  for (const ev of coordEvents) {
    const atMs = Date.parse(ev.at) || 0;
    if (ev.kind === 'write-accepted' || ev.kind === 'write-conflict') {
      const sid = (ev.sessionId || ev.principalId || ev.agent || '').trim();
      if (!sid) continue;
      const st = ensureSynth(sid, ev.agent);
      if (atMs > 0) { st.firstMs = Math.min(st.firstMs, atMs); st.lastMs = Math.max(st.lastMs, atMs); }
      if (ev.path.startsWith('.rho/scratch/')) {
        if (!st.scratch.includes(ev.path)) st.scratch.push(ev.path);
      } else if (ev.kind === 'write-conflict') {
        st.conflicts.set(ev.path, (st.conflicts.get(ev.path) ?? 0) + 1);
      } else if (!st.writes.includes(ev.path)) {
        st.writes.push(ev.path);
      }
    } else if (ev.kind === 'handoff') {
      const targetSid = (ev.targetSessionId || ev.targetConversationId || ev.targetAgent || '').trim();
      const takerSid = (ev.reroutedToSessionId || ev.reroutedToConversationId || ev.reroutedToAgent || '').trim();
      const isBlocked = ev.status === 'busy_held' || ev.status === 'offline' || ev.status === 'claim_expired' || ev.status === 'failed';
      if (targetSid) {
        const tSt = ensureSynth(targetSid, ev.targetAgent);
        if (isBlocked) tSt.blocked++;
      }
      if (takerSid) {
        const rSt = ensureSynth(takerSid, ev.reroutedToAgent);
        rSt.takeovers++;
      }
      if (targetSid && takerSid && targetSid !== takerSid) {
        handoffEdges.push({ fromSid: targetSid, toSid: takerSid, path: ev.path ?? '', reason: ev.reason ?? null, id: ev.id });
      }
    }
  }

  const resolvedNodeBySid = new Map<string, string>();
  let synthIdx = visibleLines.length;
  for (const [sid, st] of synthStats) {
    const cleanName = cleanSessionDisplayName(st.agent, st.agent) || sid;
    // Match against existing workstream line by conversation ID, exact normalized title, or majority written files!
    let matchedLineId = lineByConv.get(sid) ?? lineByNormTitle.get(normalizeNameKey(cleanName));
    if (!matchedLineId && st.writes.length > 0) {
      const votes = new Map<string, number>();
      for (const wp of st.writes) {
        const lId = lineByPath.get(wp);
        if (lId) votes.set(lId, (votes.get(lId) ?? 0) + 1);
      }
      const best = [...votes.entries()].sort((a, b) => b[1] - a[1])[0];
      if (best && best[1] >= Math.max(2, Math.ceil(st.writes.length * 0.4))) matchedLineId = best[0];
    }

    const existing = matchedLineId ? nodeById.get(matchedLineId) : undefined;
    const nodeId = existing ? existing.id : (matchedLineId && visibleLines.some(l => l.id === matchedLineId) ? matchedLineId : `coord:${sid}`);
    const totalConf = [...st.conflicts.values()].reduce((a, b) => a + b, 0);

    if (existing) {
      // Enrich the real existing workstream node instead of creating a duplicate!
      existing.conflicts += totalConf;
      existing.blockedHandoffs += st.blocked;
      existing.takeovers += st.takeovers;
      existing.scratchCount += st.scratch.length;
      existing.weight += st.writes.length * 2 + totalConf * 3 + st.scratch.length;
      if (totalConf > 0 && !existing.annotationChips.some(c => c.startsWith('⊗'))) existing.annotationChips.push(`⊗ ${totalConf}`);
      if (st.blocked > 0 && !existing.annotationChips.some(c => c.startsWith('✕'))) existing.annotationChips.push('✕ Held');
      if (st.takeovers > 0 && !existing.annotationChips.some(c => c.startsWith('↳'))) existing.annotationChips.push('↳ Takeover');
      if (st.scratch.length > 0 && !existing.annotationChips.some(c => c.startsWith('⚑'))) existing.annotationChips.push(`⚑ ${st.scratch.length} scratch`);
    } else if (!nodeById.has(nodeId)) {
      const chips: string[] = [];
      if (totalConf > 0) chips.push(`⊗ ${totalConf}`);
      if (st.blocked > 0) chips.push('✕ Held');
      if (st.takeovers > 0) chips.push('↳ Takeover');
      if (st.scratch.length > 0) chips.push(`⚑ ${st.scratch.length} scratch`);
      const cIdx = lineIndexMap.get(nodeId) ?? synthIdx++;
      lineIndexMap.set(nodeId, cIdx);
      addNode({
        id: nodeId,
        selectId: matchedLineId ?? (st.writes[0] ? `${nodeId}|${st.writes[0]}` : nodeId),
        entityKind: 'agent',
        primitive: 'ring-agent',
        stage: 'work',
        lineId: nodeId,
        communityId: cIdx,
        isBridgeHub: false,
        title: shorten(cleanName, 26),
        fullTitle: st.agent,
        subtitle: st.writes.length ? `${st.writes.length} writes` : '',
        annotationChips: chips,
        epistemicStatus: null,
        agent: st.agent,
        colorIndex: cIdx,
        weight: Math.max(1, st.writes.length * 2 + totalConf * 3 + st.scratch.length),
        degree: 0,
        radius: 15,
        priority: 72 + (totalConf > 0 ? 15 : 0),
        active: false,
        failed: totalConf,
        conflicts: totalConf,
        blockedHandoffs: st.blocked,
        takeovers: st.takeovers,
        scratchCount: st.scratch.length,
        steps: st.writes.length + totalConf + st.scratch.length,
        startMs: Number.isFinite(st.firstMs) ? st.firstMs : 0,
        endMs: st.lastMs,
        updatedLater: false,
        isFigure: false,
        isQuiet: false,
        isSubtle: false,
      });
    }
    resolvedNodeBySid.set(sid, nodeId);

    for (const wp of st.writes) {
      if (isNotes(wp)) continue;
      const fAtom = ensureFileNode(wp, nodeId, true);
      // Scripts belong in the scripts stage; link agent -> script, and let AST link script -> outputs!
      addEdge({
        from: nodeId,
        to: fAtom.id,
        relation: fAtom.entityKind === 'code' ? 'runs' : 'produces',
        primitive: 'weighted-stream',
        weight: 2,
        directed: true,
        bidirectional: false,
        dashed: false,
        dotted: false,
        tone: 'flow',
        label: fAtom.entityKind === 'code' ? 'authored script' : 'wrote (CAS)',
        microTag: '',
        paths: [wp],
        conflicts: 0,
      });
    }
    for (const [cp, cnt] of st.conflicts) {
      if (isNotes(cp)) continue;
      const fAtom = ensureFileNode(cp, nodeId, true);
      addEdge({
        from: nodeId,
        to: fAtom.id,
        relation: 'conflicts',
        primitive: 'conflict-spark',
        weight: Math.max(2, cnt + 1),
        directed: false,
        bidirectional: true,
        dashed: true,
        dotted: false,
        tone: 'conflict',
        label: `${cnt} CAS conflict${cnt === 1 ? '' : 's'}`,
        microTag: `⊗ ×${cnt}`,
        paths: [cp],
        conflicts: cnt,
      });
    }
    for (const sp of st.scratch.slice(0, 16)) {
      const sAtom = ensureFileNode(sp, nodeId, true);
      addEdge({
        from: nodeId,
        to: sAtom.id,
        relation: 'explores-scratch',
        primitive: 'dendrite-twig',
        weight: 1,
        directed: true,
        bidirectional: false,
        dashed: false,
        dotted: true,
        tone: 'scratch',
        label: 'scratch attempt',
        microTag: '',
        paths: [sp],
        conflicts: 0,
      });
    }
  }

  for (const he of handoffEdges) {
    const fromId = resolvedNodeBySid.get(he.fromSid);
    const toId = resolvedNodeBySid.get(he.toSid);
    if (fromId && toId && fromId !== toId) {
      addEdge({
        from: fromId,
        to: toId,
        relation: 'takeover',
        primitive: 'arc-jump',
        weight: 2,
        directed: true,
        bidirectional: false,
        dashed: false,
        dotted: false,
        tone: 'takeover',
        label: he.reason ? `takeover (${he.reason})` : 'takeover',
        microTag: '↳ Takeover',
        paths: he.path ? [he.path] : [],
        conflicts: 0,
        handoffId: he.id,
        reason: he.reason,
      });
    }
  }
}

function ingestColdScriptAst(ctx: GrammarBuildCtx, scriptAst: CompileGrammarOptions['scriptAst']): void {
  if (!scriptAst) return;
  const entries: Array<[string, ScriptAstSummary]> = scriptAst instanceof Map
    ? [...scriptAst.entries()]
    : Object.entries(scriptAst);
  const { visibleLines, nodeById, lineIndexMap, makerLineByPath, addEdge, ensureFileNode } = ctx;

  for (const [scriptPath, ast] of entries) {
    if (!ast || (ast.staticReads.length === 0 && ast.staticWrites.length === 0)) continue;
    const existingScript = [...nodeById.values()].find(n => n.path === scriptPath);
    const ownerLine = existingScript?.lineId
      ?? makerLineByPath.get(scriptPath)
      ?? visibleLines[0]?.id
      ?? `ast:${scriptPath}`;
    if (!lineIndexMap.has(ownerLine)) lineIndexMap.set(ownerLine, lineIndexMap.size);
    const scriptAtom = ensureFileNode(scriptPath, ownerLine, false);
    scriptAtom.stage = 'scripts';

    for (const rPath of ast.staticReads) {
      if (isNotes(rPath) || rPath === scriptPath) continue;
      const inAtom = ensureFileNode(rPath, ownerLine, false);
      addEdge({
        from: inAtom.id,
        to: scriptAtom.id,
        relation: 'reads',
        primitive: 'weighted-stream',
        weight: 1,
        directed: true,
        bidirectional: false,
        dashed: false,
        dotted: false,
        tone: 'neutral',
        label: 'read in script',
        microTag: '',
        paths: [rPath],
        conflicts: 0,
      });
    }
    for (const wPath of ast.staticWrites) {
      if (isNotes(wPath) || wPath === scriptPath) continue;
      const outAtom = ensureFileNode(wPath, ownerLine, true);
      addEdge({
        from: scriptAtom.id,
        to: outAtom.id,
        relation: 'produces',
        primitive: 'weighted-stream',
        weight: 1,
        directed: true,
        bidirectional: false,
        dashed: false,
        dotted: false,
        tone: 'flow',
        label: 'written by script',
        microTag: '',
        paths: [wPath],
        conflicts: 0,
      });
    }
  }
}

export function compileAtomicGraph(layers: WorkLayers, options: CompileGrammarOptions = {}): CompiledGraph {
  const showQuiet = options.showQuiet ?? false;
  const smartFold = options.smartFold ?? true;
  const expandedBundles = options.expandedBundles ?? new Set<string>();
  const root = layers.nodes.get(layers.root);
  const allLines = (root?.children ?? []).map(id => layers.nodes.get(id)!).filter(Boolean);
  const nonQuiet = allLines.filter(l => !l.quiet);
  const visibleLines = showQuiet || nonQuiet.length === 0 ? allLines : nonQuiet;

  const nodes: NodeAtom[] = [];
  const nodeById = new Map<string, NodeAtom>();
  const edges: EdgeAtom[] = [];
  const edgeIndex = new Map<string, EdgeAtom>();

  const addNode = (atom: NodeAtom) => {
    if (nodeById.has(atom.id)) return nodeById.get(atom.id)!;
    nodeById.set(atom.id, atom);
    nodes.push(atom);
    return atom;
  };

  const addEdge = (params: Omit<EdgeAtom, 'id' | 'strokeWidth'> & { id?: string }) => {
    if (params.from === params.to) return;
    if (!nodeById.has(params.from) || !nodeById.has(params.to)) return;
    const key = `${params.from}>${params.to}:${params.relation}`;
    const existing = edgeIndex.get(key);
    if (existing) {
      existing.weight += params.weight;
      existing.strokeWidth = Number(Math.min(4.6, 1.15 + Math.log2(1 + existing.weight) * 1.05).toFixed(2));
      existing.conflicts += params.conflicts;
      for (const p of params.paths) if (!existing.paths.includes(p)) existing.paths.push(p);
      return;
    }
    const edge: EdgeAtom = {
      ...params,
      id: params.id ?? key,
      strokeWidth: Number(Math.min(4.6, 1.15 + Math.log2(1 + Math.max(1, params.weight)) * 1.05).toFixed(2)),
    };
    edgeIndex.set(key, edge);
    edges.push(edge);
  };

  const lineIndexMap = new Map<string, number>();
  visibleLines.forEach((l, i) => lineIndexMap.set(l.id, i));

  const contestedPaths = new Set<string>();
  const conflictCountByPath = new Map<string, number>();
  for (const ev of layers.coordinationEvents ?? []) {
    if (ev.kind === 'write-conflict' && ev.path) {
      contestedPaths.add(ev.path);
      conflictCountByPath.set(ev.path, (conflictCountByPath.get(ev.path) ?? 0) + 1);
    }
  }
  const citedPaths = new Set<string>();
  for (const c of layers.claims) for (const p of c.paths) citedPaths.add(p);
  const importantPaths = new Set<string>([...contestedPaths, ...citedPaths]);
  if (options.focusedPath) importantPaths.add(options.focusedPath);

  const fileNodeIdByPath = new Map<string, string>();
  const fileTouchCount = new Map<string, number>();
  for (const t of layers.touches) {
    if (!isNotes(t.path)) fileTouchCount.set(t.path, (fileTouchCount.get(t.path) ?? 0) + 1);
  }
  const makerLineByPath = new Map<string, string>();
  for (const l of visibleLines) {
    for (const f of lineFiles(layers, l.id).made) {
      if (!makerLineByPath.has(f.path)) makerLineByPath.set(f.path, l.id);
    }
  }

  let totalScratchNodes = 0;
  let totalFailedSteps = 0;
  const visibleLineIds = new Set(visibleLines.map(l => l.id));

  // 1. Add Workstream / Agent atomic nodes
  for (const line of visibleLines) {
    const idx = lineIndexMap.get(line.id) ?? 0;
    const coord = lineCoordination(layers, line.id);
    const explore = lineExploration(layers, line.id);
    totalFailedSteps += line.failed;
    const isColdNoteLine = line.steps === 0 && Boolean(line.section);
    const rawTitle = line.title || line.said || line.id;
    const cleanTitle = cleanSessionDisplayName(rawTitle, line.agents?.[0]) || rawTitle;
    const chips: string[] = [];
    if (coord.conflicts > 0) chips.push(`⊗ ${coord.conflicts}`);
    if (coord.blockedHandoffs > 0) chips.push('✕ Held');
    if (coord.takeovers > 0) chips.push('↳ Takeover');
    if (explore.scratchPaths.length > 0) chips.push(`⚑ ${explore.scratchPaths.length} scratch`);
    if (line.failed > 0 && explore.scratchPaths.length === 0) chips.push(`! ${line.failed} failed`);
    const talksCount = talksOf(layers, line.id).length;

    if (!isColdNoteLine || visibleLines.length > 1 || coord.writes > 0 || coord.conflicts > 0 || explore.scratchPaths.length > 0) {
      addNode({
        id: line.id,
        selectId: line.id,
        entityKind: 'agent',
        primitive: 'ring-agent',
        stage: 'work',
        lineId: line.id,
        communityId: idx,
        isBridgeHub: false,
        title: shorten(cleanTitle, 38),
        fullTitle: rawTitle,
        subtitle: line.steps > 0 ? `${line.steps} steps` : (talksCount > 0 ? `${talksCount} session` : (line.agents?.[0] ?? '')),
        annotationChips: chips,
        epistemicStatus: null,
        agent: line.agents?.[0],
        colorIndex: idx,
        weight: Math.max(1, line.steps + coord.writes * 2 + explore.runSteps),
        degree: 0,
        radius: 15,
        priority: 70,
        active: line.running,
        failed: line.failed,
        conflicts: coord.conflicts,
        blockedHandoffs: coord.blockedHandoffs,
        takeovers: coord.takeovers,
        scratchCount: explore.scratchPaths.length,
        steps: line.steps,
        startMs: line.start,
        endMs: line.end,
        updatedLater: false,
        isFigure: false,
        isQuiet: Boolean(line.quiet),
        isSubtle: Boolean(line.quiet),
      });
    }
  }

  const ensureFileNode = (path: string, ownerLineId: string, isOutput: boolean): NodeAtom => {
    const existingId = fileNodeIdByPath.get(path);
    if (existingId && nodeById.has(existingId)) {
      const existing = nodeById.get(existingId)!;
      if (isOutput && existing.stage === 'inputs' && existing.entityKind !== 'data') {
        existing.stage = 'outputs';
      }
      return existing;
    }
    const art = layers.artifacts.get(path);
    const cls = classifyFileEntity(path, art?.category, isOutput);
    const colorIdx = lineIndexMap.get(ownerLineId) ?? 0;
    const conflicts = conflictCountByPath.get(path) ?? 0;
    const touches = fileTouchCount.get(path) ?? 1;
    const selectId = `${ownerLineId}|${path}`;
    const id = cls.entityKind === 'scratch' ? `${ownerLineId}|scratch|${path}` : `file:${path}`;
    fileNodeIdByPath.set(path, id);
    const chips: string[] = [];
    if (conflicts > 0) chips.push(`⊗ ×${conflicts}`);
    if (cls.entityKind === 'scratch') chips.push('scratch');
    const atom = addNode({
      id,
      selectId,
      entityKind: cls.entityKind,
      primitive: cls.primitive,
      stage: cls.stage,
      lineId: ownerLineId,
      communityId: colorIdx,
      isBridgeHub: false,
      title: shorten(basename(path), 28),
      fullTitle: path,
      subtitle: cls.entityKind === 'scratch' ? 'discarded' : (art?.category ?? ''),
      annotationChips: chips,
      path,
      fileCategory: art?.category,
      epistemicStatus: null,
      colorIndex: colorIdx,
      weight: Math.max(1, touches + conflicts * 2),
      degree: 0,
      radius: 10,
      priority: 45,
      active: false,
      failed: 0,
      conflicts,
      blockedHandoffs: 0,
      takeovers: 0,
      scratchCount: 0,
      steps: 0,
      startMs: 0,
      endMs: 0,
      updatedLater: false,
      isFigure: cls.isFigure || Boolean(options.hasFigurePreview?.(path)),
      isQuiet: false,
      isSubtle: cls.entityKind === 'scratch',
    });
    if (cls.entityKind === 'scratch') totalScratchNodes++;
    return atom;
  };

  // 2. Files, bundles, and scratch tendrils from recorded work lines
  for (const line of visibleLines) {
    const lf = lineFiles(layers, line.id);
    const explore = lineExploration(layers, line.id);
    const hasAgentNode = nodeById.has(line.id);

    for (const u of lf.used) {
      if (isNotes(u.path) || u.path.startsWith('.rho/scratch/')) continue;
      const isProducedSomewhere = makerLineByPath.has(u.path);
      const owner = u.from ?? makerLineByPath.get(u.path) ?? line.id;
      const fileAtom = ensureFileNode(u.path, owner, isProducedSomewhere);
      if (hasAgentNode) {
        const isCode = fileAtom.entityKind === 'code';
        addEdge({
          from: fileAtom.id,
          to: line.id,
          relation: isCode ? 'runs' : 'reads',
          primitive: 'weighted-stream',
          weight: 1,
          directed: true,
          bidirectional: false,
          dashed: isCode,
          dotted: false,
          tone: 'neutral',
          label: isCode ? 'ran' : 'read',
          microTag: '',
          paths: [u.path],
          conflicts: 0,
        });
      }
    }

    const madePaths = lf.made.map(f => f.path).filter(p => !isNotes(p) && !p.startsWith('.rho/scratch/'));
    const { direct, bundles } = maybeBuildOutputBundles(line.id, madePaths, importantPaths, smartFold, expandedBundles);

    for (const p of direct) {
      const fileAtom = ensureFileNode(p, line.id, true);
      if (hasAgentNode) {
        const conflicts = conflictCountByPath.get(p) ?? 0;
        addEdge({
          from: line.id,
          to: fileAtom.id,
          relation: conflicts > 0 ? 'conflicts' : 'produces',
          primitive: conflicts > 0 ? 'conflict-spark' : 'weighted-stream',
          weight: Math.max(1, fileTouchCount.get(p) ?? 1),
          directed: true,
          bidirectional: false,
          dashed: conflicts > 0,
          dotted: false,
          tone: conflicts > 0 ? 'conflict' : 'flow',
          label: conflicts > 0 ? `conflict (${conflicts})` : 'wrote',
          microTag: conflicts > 0 ? `⊗ ×${conflicts}` : '',
          paths: [p],
          conflicts,
        });
      }
    }

    for (const b of bundles) {
      const idx = lineIndexMap.get(line.id) ?? 0;
      const bAtom = addNode({
        id: b.key,
        selectId: b.key,
        entityKind: 'bundle',
        primitive: 'cluster-stack',
        stage: 'outputs',
        lineId: line.id,
        communityId: idx,
        isBridgeHub: false,
        title: b.label,
        fullTitle: b.paths.join('\n'),
        subtitle: basename(b.paths[0]!) + (b.paths.length > 1 ? ` +${b.paths.length - 1}` : ''),
        annotationChips: [`×${b.paths.length}`],
        paths: b.paths,
        bundleKey: b.key,
        bundleOpen: b.open,
        epistemicStatus: null,
        colorIndex: idx,
        weight: b.paths.length,
        degree: 0,
        radius: 13.5,
        priority: 64,
        active: false,
        failed: 0,
        conflicts: 0,
        blockedHandoffs: 0,
        takeovers: 0,
        scratchCount: 0,
        steps: 0,
        startMs: 0,
        endMs: 0,
        updatedLater: false,
        isFigure: false,
        isQuiet: false,
        isSubtle: false,
      });
      if (hasAgentNode) {
        addEdge({
          from: line.id,
          to: bAtom.id,
          relation: 'produces',
          primitive: 'weighted-stream',
          weight: b.paths.length,
          directed: true,
          bidirectional: false,
          dashed: false,
          dotted: false,
          tone: 'flow',
          label: `wrote ${b.paths.length} files`,
          microTag: `×${b.paths.length}`,
          paths: b.paths,
          conflicts: 0,
        });
      }
    }

    for (const sp of explore.scratchPaths.slice(0, 16)) {
      const sAtom = ensureFileNode(sp, line.id, true);
      if (hasAgentNode) {
        addEdge({
          from: line.id,
          to: sAtom.id,
          relation: 'explores-scratch',
          primitive: 'dendrite-twig',
          weight: 1,
          directed: true,
          bidirectional: false,
          dashed: false,
          dotted: true,
          tone: 'scratch',
          label: 'scratch attempt',
          microTag: '',
          paths: [sp],
          conflicts: 0,
        });
      }
    }
  }

  // 3. Scientific Claims & Methodological Choices (with cleaned human labels!)
  let supersededCount = 0;
  let conflictedClaims = 0;
  let updatedLaterClaims = 0;

  for (const claim of layers.claims) {
    if (!visibleLineIds.has(claim.line) && visibleLines.length > 0) continue;
    const idx = lineIndexMap.get(claim.line) ?? 0;
    const ep = claimEpistemic(claim);
    if (ep === 'conflict') conflictedClaims++;
    if (ep === 'choice-superseded' || claim.choiceStatus === 'choice-superseded') supersededCount++;
    const hist = claimHistoryHint(claim);
    if (hist) updatedLaterClaims++;
    const cleanTxt = cleanClaimLabel(claim.text) || plainText(claim.text);
    const chips: string[] = [];
    if (hist) chips.push(hist);
    if (ep === 'choice-superseded') chips.push('superseded');
    if (claim.choiceStatus === 'choice-superseded') chips.push('choice changed');

    const isChoice = claim.kind === 'choice';
    const cAtom = addNode({
      id: claim.id,
      selectId: claim.id,
      entityKind: isChoice ? 'choice' : 'claim',
      primitive: isChoice ? 'choice-fork' : 'epistemic-beacon',
      stage: 'concluded',
      lineId: claim.line,
      communityId: idx,
      isBridgeHub: false,
      title: shorten(cleanTxt, 58),
      fullTitle: cleanTxt,
      subtitle: hist,
      annotationChips: chips,
      claimId: claim.id,
      claimText: cleanTxt,
      historyNote: hist,
      epistemicStatus: ep,
      colorIndex: idx,
      weight: Math.max(1, claim.paths.length),
      degree: 0,
      radius: 11.5,
      priority: ep === 'conflict' ? 92 : ep === 'unknown' ? 78 : 66,
      active: false,
      failed: ep === 'conflict' ? 1 : 0,
      conflicts: ep === 'conflict' ? 1 : 0,
      blockedHandoffs: 0,
      takeovers: 0,
      scratchCount: 0,
      steps: 0,
      startMs: claim.substantiveAt ?? 0,
      endMs: claim.substantiveAt ?? 0,
      updatedLater: Boolean(hist),
      isFigure: false,
      isQuiet: false,
      isSubtle: ep === 'choice-superseded',
    });

    let linkedAnyFile = false;
    for (const p of claim.paths) {
      if (isNotes(p)) continue;
      const fAtom = ensureFileNode(p, claim.line, true);
      linkedAnyFile = true;
      addEdge({
        from: fAtom.id,
        to: cAtom.id,
        relation: 'grounds',
        primitive: 'evidential-ray',
        weight: 1,
        directed: true,
        bidirectional: false,
        dashed: ep === 'unknown' || ep === 'conflict' || Boolean(hist),
        dotted: false,
        tone: ep === 'conflict' ? 'conflict' : 'epistemic',
        label: ep === 'conflict' ? 'conflicting evidence' : (hist ? 'updated later' : 'grounds'),
        microTag: ep === 'conflict' ? '!' : '',
        paths: [p],
        conflicts: ep === 'conflict' ? 1 : 0,
      });
    }
    if (!linkedAnyFile && nodeById.has(claim.line)) {
      addEdge({
        from: claim.line,
        to: cAtom.id,
        relation: 'grounds',
        primitive: 'evidential-ray',
        weight: 1,
        directed: true,
        bidirectional: false,
        dashed: claim.ground !== 'made',
        dotted: false,
        tone: 'epistemic',
        label: 'concluded',
        microTag: '',
        paths: [],
        conflicts: 0,
      });
    }
  }

  for (const claim of layers.claims) {
    if (claim.supersedes?.length && nodeById.has(claim.id)) {
      for (const oldId of claim.supersedes) {
        if (!nodeById.has(oldId)) continue;
        addEdge({
          from: claim.id,
          to: oldId,
          relation: 'supersedes',
          primitive: 'arc-jump',
          weight: 1,
          directed: true,
          bidirectional: false,
          dashed: true,
          dotted: false,
          tone: 'supersede',
          label: 'supersedes',
          microTag: 'supersedes',
          paths: claim.paths,
          conflicts: 0,
        });
      }
    }
  }

  // 4. Inter-Line Flows + External Coordination Sessions + Cold-Drop Script AST Lineage
  for (const flow of flows(layers)) {
    if (!nodeById.has(flow.from) || !nodeById.has(flow.to)) continue;
    const kind = flow.kind ?? 'artifact';
    if (kind === 'takeover') {
      addEdge({
        from: flow.from, to: flow.to, relation: 'takeover', primitive: 'arc-jump', weight: 2,
        directed: true, bidirectional: false, dashed: false, dotted: false, tone: 'takeover',
        label: flow.reason ? `takeover (${flow.reason})` : 'takeover', microTag: '↳ Takeover',
        paths: flow.paths, conflicts: 0, handoffId: flow.handoffId, reason: flow.reason,
      });
    } else if (kind === 'conflict') {
      const c = flow.conflicts ?? 1;
      addEdge({
        from: flow.from, to: flow.to, relation: 'conflicts', primitive: 'conflict-spark', weight: Math.max(2, c + 1),
        directed: false, bidirectional: true, dashed: true, dotted: false, tone: 'conflict',
        label: `${c} CAS conflict${c === 1 ? '' : 's'}`, microTag: `⊗ ×${c}`, paths: flow.paths, conflicts: c,
      });
    } else if (kind === 'cowrite') {
      addEdge({
        from: flow.from, to: flow.to, relation: 'cowrites', primitive: 'bidirectional-tie', weight: Math.max(1, flow.paths.length),
        directed: false, bidirectional: true, dashed: false, dotted: false, tone: 'flow',
        label: `co-edited ${flow.paths.map(basename).join(', ')}`,
        microTag: flow.paths.length === 1 ? basename(flow.paths[0]!) : `${flow.paths.length} shared`,
        paths: flow.paths, conflicts: 0,
      });
    } else {
      addEdge({
        from: flow.from, to: flow.to, relation: 'flows', primitive: 'arc-jump', weight: Math.max(1, flow.paths.length),
        directed: true, bidirectional: false, dashed: false, dotted: false, tone: 'flow',
        label: `passed ${flow.paths.map(basename).join(', ')}`,
        microTag: flow.paths.length === 1 ? basename(flow.paths[0]!) : `${flow.paths.length} files`,
        paths: flow.paths, conflicts: 0,
      });
    }
  }

  const ctx: GrammarBuildCtx = { layers, visibleLines, nodes, nodeById, edges, lineIndexMap, makerLineByPath, addNode, addEdge, ensureFileNode };
  ingestCoordinationSessions(ctx);
  ingestColdScriptAst(ctx, options.scriptAst);

  // 5. Degrees, Scaling Circles radii, communities & bridge hubs, priorities, profile
  for (const e of edges) {
    const a = nodeById.get(e.from);
    const b = nodeById.get(e.to);
    if (a) a.degree++;
    if (b) b.degree++;
  }
  const communities = assignCommunities(nodes, edges);
  for (const n of nodes) {
    n.radius = Number(computeScaledRadius(n.entityKind, n.weight, n.degree, n.conflicts).toFixed(1));
    n.priority = computeNodePriority(n);
  }
  const { gini: hubConcentration, topHub } = computeHubConcentration(nodes);

  const signals = options.sceneSignals ?? null;
  const agentCount = nodes.filter(n => n.entityKind === 'agent').length;
  const fileCount = nodes.filter(n => n.entityKind === 'data' || n.entityKind === 'code' || n.entityKind === 'output' || n.entityKind === 'figure').length;
  const claimCount = nodes.filter(n => n.entityKind === 'claim' || n.entityKind === 'choice').length;
  const writeConflicts = signals?.writeConflicts ?? [...conflictCountByPath.values()].reduce((a, b) => a + b, 0);
  const blockedHandoffs = signals?.blockedHandoffs ?? visibleLines.reduce((s, l) => s + lineCoordination(layers, l.id).blockedHandoffs, 0);
  const reroutedHandoffs = signals?.reroutedHandoffs ?? visibleLines.reduce((s, l) => s + lineCoordination(layers, l.id).takeovers, 0);
  const overlapRatio = signals?.overlapRatio ?? 0;

  const totalDeliverables = Math.max(1, fileCount + claimCount);
  const branchingRatio = Number(((totalScratchNodes + totalFailedSteps * 0.5 + supersededCount) / (totalDeliverables + totalScratchNodes + 1)).toFixed(3));

  const baseProfile = {
    nodeCount: nodes.length, edgeCount: edges.length, agentCount, fileCount, claimCount,
    scratchCount: totalScratchNodes, failedSteps: totalFailedSteps, supersededCount,
    conflictedClaims, updatedLaterClaims, writeConflicts, blockedHandoffs, reroutedHandoffs,
    overlapRatio, communityCount: communities.length, hubConcentration, branchingRatio, topHub, communities,
  };
  const rec = recommendTopologyFromProfile(baseProfile);
  const profile: GraphTopologyProfile = { ...baseProfile, recommendedTopology: rec.topology, recommendedReason: rec.reason };

  const stageOrder: StageColumn[] = ['inputs', 'work', 'scripts', 'outputs', 'concluded'];
  const stagesPresent = stageOrder.filter(st => nodes.some(n => n.stage === st));

  return { nodes, nodeById, edges, communities, profile, stagesPresent };
}

export function computeBlastRadius(graph: CompiledGraph, focalId: string): BlastRadiusResult | null {
  if (!graph.nodeById.has(focalId)) return null;
  const incoming = new Map<string, EdgeAtom[]>();
  const outgoing = new Map<string, EdgeAtom[]>();
  for (const e of graph.edges) {
    if (e.directed) {
      (outgoing.get(e.from) ?? (outgoing.set(e.from, []), outgoing.get(e.from)!)).push(e);
      (incoming.get(e.to) ?? (incoming.set(e.to, []), incoming.get(e.to)!)).push(e);
    } else {
      (outgoing.get(e.from) ?? (outgoing.set(e.from, []), outgoing.get(e.from)!)).push(e);
      (outgoing.get(e.to) ?? (outgoing.set(e.to, []), outgoing.get(e.to)!)).push(e);
      (incoming.get(e.from) ?? (incoming.set(e.from, []), incoming.get(e.from)!)).push(e);
      (incoming.get(e.to) ?? (incoming.set(e.to, []), incoming.get(e.to)!)).push(e);
    }
  }

  const seen = new Set<string>([focalId]);
  const upstream1: string[] = [];
  const upstream2: string[] = [];
  const downstream1: string[] = [];
  const downstream2: string[] = [];
  const scratchOffshoots: string[] = [];
  const activeEdges: EdgeAtom[] = [];
  const edgeSeen = new Set<string>();
  const keepEdge = (e: EdgeAtom) => {
    if (!edgeSeen.has(e.id)) { edgeSeen.add(e.id); activeEdges.push(e); }
  };

  for (const e of incoming.get(focalId) ?? []) {
    const other = e.from === focalId ? e.to : e.from;
    if (seen.has(other)) continue;
    const node = graph.nodeById.get(other);
    if (node?.entityKind === 'scratch') { scratchOffshoots.push(other); seen.add(other); keepEdge(e); continue; }
    seen.add(other);
    upstream1.push(other);
    keepEdge(e);
  }
  for (const e of outgoing.get(focalId) ?? []) {
    const other = e.to === focalId ? e.from : e.to;
    if (seen.has(other)) continue;
    const node = graph.nodeById.get(other);
    if (node?.entityKind === 'scratch') { scratchOffshoots.push(other); seen.add(other); keepEdge(e); continue; }
    seen.add(other);
    downstream1.push(other);
    keepEdge(e);
  }
  for (const u of upstream1) {
    for (const e of incoming.get(u) ?? []) {
      const other = e.from === u ? e.to : e.from;
      if (seen.has(other)) continue;
      seen.add(other);
      upstream2.push(other);
      keepEdge(e);
    }
  }
  for (const d of downstream1) {
    for (const e of outgoing.get(d) ?? []) {
      const other = e.to === d ? e.from : e.to;
      if (seen.has(other)) continue;
      const node = graph.nodeById.get(other);
      if (node?.entityKind === 'scratch') { scratchOffshoots.push(other); seen.add(other); keepEdge(e); continue; }
      seen.add(other);
      downstream2.push(other);
      keepEdge(e);
    }
  }

  const allDown = [...downstream1, ...downstream2];
  const affectedClaims = allDown
    .map(id => graph.nodeById.get(id)!)
    .filter(n => n && (n.entityKind === 'claim' || n.entityKind === 'choice'))
    .map(n => n.id);
  const affectedFiles = allDown
    .map(id => graph.nodeById.get(id)!)
    .filter(n => n && Boolean(n.path))
    .map(n => n.path!);

  return { focalId, upstream1, upstream2, downstream1, downstream2, scratchOffshoots, affectedClaims, affectedFiles, edges: activeEdges };
}
