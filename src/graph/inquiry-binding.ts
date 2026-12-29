import type { ScriptAstSummary } from '../work-graph.js';
import { ancestors, lineFiles, type Claim, type WorkLayers, type WorkNode } from '../work-layers.js';
import {
  clipInquiryWebForPolicy,
  type CallerPermissionPolicy,
  type ClaimWithEvidenceMeta,
} from './evidence-deps.js';
import {
  extractCheckRowKey,
  extractEntityLabelTokens,
  resolveClaimSelector,
} from './hash.js';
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

export type AbstainedInquiryReason =
  | 'ambiguous-claim'
  | 'tied-candidates'
  | 'zero-candidates'
  | 'global-summary'
  | 'renamed-or-missing-claim'
  | 'stale-evidence-signature'
  | 'missing-line-target';

export interface AbstainedInquiryItem {
  inquiry: InquiryNode;
  reason: AbstainedInquiryReason;
  candidateClaimIds?: string[];
}

export interface BindInquiryOptions {
  notesText?: string;
  projectId?: string;
  claimDependencySigs?: ReadonlyMap<string, string>;
  claimDependencyPaths?: ReadonlyMap<string, readonly string[]>;
  scriptAst?: ReadonlyMap<string, ScriptAstSummary>;
  policy?: CallerPermissionPolicy | null;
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
  // Enriched metadata strictly matched to non-ambiguous notes claims (never hijacked on ties/shared paths).
  byClaim: Map<string, InquiryNode>;
  // Summary per line of work for closed LineCards and open frame headers.
  byLine: Map<string, LineInquirySummary>;
  // Ordered turning points (anomaly + decision) across the graph for the Pivot stepper.
  pivots: BoundPivot[];
  // Primary figures/deliverables that stay stretched (unstacked) when Smart Folding is active.
  heroFilesByLine: Map<string, Set<string>>;
  // Inquiry nodes that honestly abstained from claim/line binding (zero forced attachments).
  abstained: AbstainedInquiryItem[];
  // Claims whose synthesized explanation/recommendation was invalidated by live `evidenceDependencySig`.
  invalidatedClaimIds: Set<string>;
  // Count of inquiry nodes omitted pre-delivery by caller common-permission clipping (restricted text omitted).
  clippedCount: number;
}

const isFigurePath = (p: string) => /\.(?:png|jpe?g|svg|webp)$/i.test(p);

const kindRank: Record<InquiryNodeKind, number> = {
  decision: 0,
  anomaly: 1,
  finding: 2,
  open: 3,
  question: 4,
};

const MONTH_TOKEN_RE = /\b(january|february|march|april|may|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\b/gi;
const CJK_MONTH_RE = /(?:1[0-2]|[1-9])月|[一二三四五六七八九十]{1,2}月/gu;
const GLOBAL_SUMMARY_RE = /\b(?:overall|all\s+months|all\s+claims|across\s+all|whole\s+line|entire\s+pipeline|summary\s+of\s+all)\b|整体总结|全部月份|全线概括/i;
const MONTH_CANON: Record<string, string> = {
  january: 'm:01', jan: 'm:01', '1月': 'm:01', '一月': 'm:01',
  february: 'm:02', feb: 'm:02', '2月': 'm:02', '二月': 'm:02',
  march: 'm:03', mar: 'm:03', '3月': 'm:03', '三月': 'm:03',
  april: 'm:04', apr: 'm:04', '4月': 'm:04', '四月': 'm:04',
  may: 'm:05', '5月': 'm:05', '五月': 'm:05',
  june: 'm:06', jun: 'm:06', '6月': 'm:06', '六月': 'm:06',
  july: 'm:07', jul: 'm:07', '7月': 'm:07', '七月': 'm:07',
  august: 'm:08', aug: 'm:08', '8月': 'm:08', '八月': 'm:08',
  september: 'm:09', sep: 'm:09', sept: 'm:09', '9月': 'm:09', '九月': 'm:09',
  october: 'm:10', oct: 'm:10', '10月': 'm:10', '十月': 'm:10',
  november: 'm:11', nov: 'm:11', '11月': 'm:11', '十一月': 'm:11',
  december: 'm:12', dec: 'm:12', '12月': 'm:12', '十二月': 'm:12',
};

function extractDiscriminators(text: string, paths: readonly string[] = []): { entities: Set<string>; months: Set<string>; rowKey: string | null } {
  let cleaned = text;
  for (const p of paths) cleaned = cleaned.split(p).join(' ');
  const entities = new Set(extractEntityLabelTokens(cleaned, paths));
  const months = new Set<string>();
  for (const m of cleaned.matchAll(MONTH_TOKEN_RE)) {
    const canon = MONTH_CANON[m[1]!.toLowerCase()];
    if (canon) months.add(canon);
  }
  for (const m of cleaned.matchAll(CJK_MONTH_RE)) {
    const canon = MONTH_CANON[m[0]!];
    if (canon) months.add(canon);
  }
  const rowKey = extractCheckRowKey(text);
  if (rowKey) {
    const monthInKey = /month[-_]?0?([1-9]|1[0-2])\b/i.exec(rowKey);
    if (monthInKey) months.add(`m:${monthInKey[1]!.padStart(2, '0')}`);
  }
  return { entities, months, rowKey };
}

function hasDiscriminatorConflict(
  inqDisc: ReturnType<typeof extractDiscriminators>,
  claimDisc: ReturnType<typeof extractDiscriminators>,
): boolean {
  if (inqDisc.rowKey && claimDisc.rowKey && inqDisc.rowKey.toLowerCase() !== claimDisc.rowKey.toLowerCase()) {
    return true;
  }
  if (inqDisc.months.size > 0) {
    if (claimDisc.months.size === 0) return true;
    for (const m of inqDisc.months) if (!claimDisc.months.has(m)) return true;
  }
  if (inqDisc.entities.size > 0 && claimDisc.entities.size > 0) {
    let anyOverlap = false;
    for (const e of inqDisc.entities) if (claimDisc.entities.has(e)) { anyOverlap = true; break; }
    if (!anyOverlap) return true;
  }
  return false;
}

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
    for (const f of c.citedPaths ?? c.paths) claimCited.set(f, (claimCited.get(f) ?? 0) + (c.kind === 'finding' ? 3 : 2));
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

    const deliverables = made
      .filter(p => !heroes.has(p) && /\.(?:rho\.html|html|pdf|md)$/i.test(p) && !/SKILL\.md$/i.test(p))
      .sort((a, b) => score(b) - score(a));
    if (deliverables[0]) heroes.add(deliverables[0]);

    if (heroes.size < 2) {
      const ranked = [...made].filter(p => !heroes.has(p)).sort((a, b) => score(b) - score(a));
      for (const p of ranked.slice(0, 2 - heroes.size)) heroes.add(p);
    }
    out.set(lineId, heroes);
  }
  return out;
}

function liveDepSigOf(claim: Claim, options: BindInquiryOptions): string | undefined {
  return options.claimDependencySigs?.get(claim.id)
    ?? (claim as ClaimWithEvidenceMeta).evidenceDependencySig;
}

function resolveExplicitClaimTarget(
  inq: InquiryNode,
  claims: readonly Claim[],
  web: InquiryWeb,
  options: BindInquiryOptions,
  byClaim: ReadonlyMap<string, InquiryNode>,
  invalidatedClaimIds: Set<string>,
): { claim: Claim | null; abstain?: AbstainedInquiryReason; candidates?: string[] } {
  if (inq.claimSelector?.ambiguous) {
    return { claim: null, abstain: 'ambiguous-claim' };
  }
  if (options.projectId && inq.claimSelector?.projectId && inq.claimSelector.projectId !== options.projectId) {
    return { claim: null, abstain: 'renamed-or-missing-claim' };
  }

  let matched: Claim | null = null;
  if (inq.claimId) {
    matched = claims.find(c => c.id === inq.claimId) ?? null;
    if (!matched) {
      // Distinguish an ambiguous duplicate claim whose ledger suffix shifted (e.g. `_0`) from a renamed/missing claim.
      const baseId = inq.claimId.replace(/_\d+$/, '');
      const ambiguousSibling = claims.find(c =>
        (c.ambiguous || c.selector?.ambiguous)
        && (c.id.replace(/_\d+$/, '') === baseId
          || (inq.claimSelector && c.line === inq.claimSelector.lineKey && c.kind === inq.claimSelector.kind
            && (c.selector?.exactQuote ?? c.quote?.exact) === inq.claimSelector.exactQuote)),
      );
      return { claim: null, abstain: ambiguousSibling ? 'ambiguous-claim' : 'renamed-or-missing-claim' };
    }
  } else if (inq.claimSelector) {
    const sel = inq.claimSelector;
    const hits = claims.filter(c => {
      if (c.line !== sel.lineKey || c.kind !== sel.kind) return false;
      if (sel.projectId && c.selector?.projectId && c.selector.projectId !== sel.projectId) return false;
      const liveQuote = c.selector?.exactQuote ?? c.quote?.exact ?? c.statement.source;
      if (liveQuote !== sel.exactQuote) return false;
      if (c.selector?.occurrenceIndex !== undefined && c.selector.occurrenceIndex !== sel.occurrenceIndex) return false;
      return true;
    });
    if (hits.length === 0) return { claim: null, abstain: 'renamed-or-missing-claim' };
    if (hits.length > 1) return { claim: null, abstain: 'tied-candidates', candidates: hits.map(c => c.id) };
    matched = hits[0]!;
  }

  if (!matched) return { claim: null, abstain: 'zero-candidates' };
  if (matched.ambiguous || matched.selector?.ambiguous) {
    return { claim: null, abstain: 'ambiguous-claim', candidates: [matched.id] };
  }

  if (inq.claimSelector) {
    const sel = inq.claimSelector;
    const liveQuote = matched.selector?.exactQuote ?? matched.quote?.exact ?? matched.statement.source;
    if (matched.line !== sel.lineKey || matched.kind !== sel.kind || liveQuote !== sel.exactQuote) {
      return { claim: null, abstain: 'renamed-or-missing-claim', candidates: [matched.id] };
    }
    if (sel.projectId && matched.selector?.projectId && matched.selector.projectId !== sel.projectId) {
      return { claim: null, abstain: 'renamed-or-missing-claim', candidates: [matched.id] };
    }
    if (options.notesText) {
      const res = resolveClaimSelector(options.notesText, sel);
      if (!res.matched) {
        return {
          claim: null,
          abstain: res.reason === 'ambiguous-duplicate' || res.reason === 'selector-ambiguous'
            ? 'ambiguous-claim'
            : 'renamed-or-missing-claim',
          candidates: [matched.id],
        };
      }
    }
  }

  const expectedSig = inq.claimDependencySig ?? web.claimDependencySigs?.[matched.id];
  const liveSig = liveDepSigOf(matched, options);
  if (invalidatedClaimIds.has(matched.id) || (expectedSig && liveSig && expectedSig !== liveSig)) {
    invalidatedClaimIds.add(matched.id);
    return { claim: null, abstain: 'stale-evidence-signature', candidates: [matched.id] };
  }

  if (byClaim.has(matched.id)) {
    return { claim: null, abstain: 'tied-candidates', candidates: [matched.id] };
  }
  return { claim: matched };
}

function resolveUnannotatedClaimTarget(
  inq: InquiryNode,
  lineId: string,
  claims: readonly Claim[],
  byClaim: ReadonlyMap<string, InquiryNode>,
  invalidatedClaimIds: ReadonlySet<string>,
): { claim: Claim | null; abstain?: AbstainedInquiryReason; candidates?: string[] } {
  const expectedKind = inq.kind === 'decision' ? 'choice' : 'finding';
  const lineClaims = claims.filter(c => c.line === lineId && c.kind === expectedKind);
  if (!lineClaims.length) return { claim: null, abstain: 'zero-candidates' };

  const inqText = `${inq.title} ${inq.summary} ${(inq.metrics ?? []).join(' ')}`;
  if (GLOBAL_SUMMARY_RE.test(inqText)) {
    return { claim: null, abstain: 'global-summary' };
  }

  const inqDisc = extractDiscriminators(inqText, inq.files);
  // Multi-month / multi-entity summary node is a whole-line global summary -> abstain!
  if (inqDisc.months.size >= 2) {
    return { claim: null, abstain: 'global-summary' };
  }

  const fileShared = lineClaims.filter(c => {
    const cited = c.citedPaths ?? c.paths;
    return cited.some(p => inq.files.includes(p));
  });
  if (fileShared.length === 0) return { claim: null, abstain: 'zero-candidates' };

  const sharedPathAmbiguous = fileShared.length >= 2;
  const scored: Array<{ claim: Claim; score: number }> = [];
  let sawAmbiguousCandidate = false;
  let sawInvalidatedCandidate = false;

  for (const c of fileShared) {
    const cited = c.citedPaths ?? c.paths;
    const claimSource = c.statement?.source ? `${c.text} ${c.statement.source}` : c.text;
    const claimDisc = extractDiscriminators(claimSource, cited);
    if (hasDiscriminatorConflict(inqDisc, claimDisc)) continue;

    let discScore = 0;
    if (inqDisc.rowKey && claimDisc.rowKey && inqDisc.rowKey.toLowerCase() === claimDisc.rowKey.toLowerCase()) {
      discScore += 10;
    }
    for (const m of inqDisc.months) if (claimDisc.months.has(m)) discScore += 6;
    for (const e of inqDisc.entities) if (claimDisc.entities.has(e)) discScore += 5;

    // Metric literal containment provides additional specific grounding only when non-conflicting.
    const metricHits = (inq.metrics ?? []).filter(m => {
      const nums = m.match(/[+-]?\d+(?:\.\d+)?/g) ?? [];
      return nums.some(n => n.length >= 2 && claimSource.includes(n));
    }).length;
    discScore += metricHits * 2;

    // CRITICAL ANTI-HIJACK: when >= 2 claims share the same file(s), shared-path overlap alone
    // CANNOT bind any claim! Require an explicit distinguishing entity/month/metric match.
    if (sharedPathAmbiguous && discScore === 0) continue;

    if (c.ambiguous || c.selector?.ambiguous) {
      sawAmbiguousCandidate = true;
      continue;
    }
    if (invalidatedClaimIds.has(c.id)) {
      sawInvalidatedCandidate = true;
      continue;
    }

    const fileOverlap = cited.filter(p => inq.files.includes(p)).length;
    const totalScore = discScore + (sharedPathAmbiguous ? 0 : fileOverlap);
    if (totalScore > 0) scored.push({ claim: c, score: totalScore });
  }

  if (sawAmbiguousCandidate && scored.length === 0) {
    return { claim: null, abstain: 'ambiguous-claim' };
  }
  if (sawInvalidatedCandidate && scored.length === 0) {
    return { claim: null, abstain: 'stale-evidence-signature' };
  }
  if (scored.length === 0) {
    return {
      claim: null,
      abstain: sharedPathAmbiguous ? 'global-summary' : 'zero-candidates',
      ...(sharedPathAmbiguous ? { candidates: fileShared.map(c => c.id) } : {}),
    };
  }

  scored.sort((a, b) => b.score - a.score);
  if (scored.length >= 2 && scored[0]!.score - scored[1]!.score < 1) {
    return {
      claim: null,
      abstain: 'tied-candidates',
      candidates: scored.filter(s => scored[0]!.score - s.score < 1).map(s => s.claim.id),
    };
  }

  const winner = scored[0]!.claim;
  if (byClaim.has(winner.id)) {
    return { claim: null, abstain: 'tied-candidates', candidates: [winner.id] };
  }
  return { claim: winner };
}

export function bindInquiryToLayers(
  layers: WorkLayers,
  rawWeb: InquiryWeb | null,
  options: BindInquiryOptions = {},
): InquiryBinding {
  const { web, clippedCount } = clipInquiryWebForPolicy(
    rawWeb,
    layers,
    options.policy,
    options.claimDependencyPaths,
    options.scriptAst,
  );
  const heroFilesByLine = computeHeroFiles(layers, web);
  const abstained: AbstainedInquiryItem[] = [];
  const invalidatedClaimIds = new Set<string>();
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
    abstained,
    invalidatedClaimIds,
    clippedCount,
  };
  if (!web || !web.nodes.length) return empty;

  const root = layers.nodes.get(layers.root);
  if (!root) return empty;
  const lines = root.children.map(id => layers.nodes.get(id)).filter((n): n is WorkNode => !!n);
  if (!lines.length) return empty;

  // Pre-detect invalidated claims whose `evidenceDependencySig` changed since synthesis.
  if (web.claimDependencySigs) {
    for (const c of layers.claims) {
      const synthSig = web.claimDependencySigs[c.id];
      const liveSig = liveDepSigOf(c, options);
      if (synthSig && liveSig && synthSig !== liveSig) invalidatedClaimIds.add(c.id);
    }
  }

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
  const orderedNodes = [...web.nodes].sort((a, b) => kindRank[a.kind] - kindRank[b.kind]);

  for (const inq of orderedNodes) {
    // 1. Score activities strictly against explicit sources & exact files (no blind tie hijack).
    const scoredActs: Array<{ act: (typeof allActivities)[number]; rawScore: number; adjScore: number }> = [];
    for (const act of allActivities) {
      let rawScore = 0;
      for (const s of inq.sources) {
        if (act.stepIds.has(s)) rawScore += 6;
        else if (s === act.askId) rawScore += 2;
        else if (s === act.lineId) rawScore += 1;
      }
      for (const f of inq.files) {
        if (act.madeFiles.has(f)) rawScore += 5;
        else if (act.touchedFiles.has(f)) rawScore += 2;
      }
      if (rawScore > 0) {
        const adjScore = rawScore + (claimedActivities.has(act.node.id) ? 0 : 1.5);
        scoredActs.push({ act, rawScore, adjScore });
      }
    }
    scoredActs.sort((a, b) => b.adjScore - a.adjScore || b.rawScore - a.rawScore);
    const bestAct = scoredActs.length > 0 && (scoredActs.length === 1 || scoredActs[0]!.adjScore > scoredActs[1]!.adjScore)
      ? scoredActs[0]!.act
      : null;

    // 2. Determine owning line STRICTLY — NO `lines[0]` first-line fallback!
    const explicitClaim = inq.claimId ? layers.claims.find(c => c.id === inq.claimId) : undefined;
    let lineId: string | undefined = explicitClaim?.line ?? bestAct?.lineId;
    if (!lineId && inq.sources.length > 0) {
      const sourceLines = new Set<string>();
      for (const s of inq.sources) {
        const hitLine = ancestors(layers, s).find(id => layers.nodes.get(id)?.level === 'line');
        if (hitLine) sourceLines.add(hitLine);
      }
      if (sourceLines.size === 1) lineId = [...sourceLines][0];
    }
    if (!lineId && inq.files.length > 0) {
      const matchingLines = lines.filter(l => {
        const lf = lineFiles(layers, l.id);
        const lineClaims = layers.claims.filter(c => c.line === l.id);
        return inq.files.some(f =>
          lf.made.some(m => m.path === f)
          || lf.used.some(u => u.path === f)
          || lineClaims.some(c => (c.citedPaths ?? c.paths).includes(f)),
        );
      });
      if (matchingLines.length === 1) lineId = matchingLines[0]!.id;
    }

    if (!lineId) {
      abstained.push({ inquiry: inq, reason: 'missing-line-target' });
      continue;
    }

    // 3. Strict claim binding (`byClaim`) with bidirectional abstention.
    let staleInvalidated = false;
    if (inq.kind === 'finding' || inq.kind === 'decision') {
      if (inq.scope === 'line' || inq.scope === 'project') {
        abstained.push({ inquiry: inq, reason: 'global-summary' });
      } else if (inq.claimId || inq.claimSelector) {
        const res = resolveExplicitClaimTarget(inq, layers.claims, web, options, byClaim, invalidatedClaimIds);
        if (res.claim) {
          byClaim.set(res.claim.id, inq);
        } else {
          if (res.abstain === 'stale-evidence-signature') staleInvalidated = true;
          abstained.push({
            inquiry: inq,
            reason: res.abstain ?? 'zero-candidates',
            ...(res.candidates?.length ? { candidateClaimIds: res.candidates } : {}),
          });
        }
      } else {
        const res = resolveUnannotatedClaimTarget(inq, lineId, layers.claims, byClaim, invalidatedClaimIds);
        if (res.claim) {
          byClaim.set(res.claim.id, inq);
        } else {
          if (res.abstain === 'stale-evidence-signature') staleInvalidated = true;
          abstained.push({
            inquiry: inq,
            reason: res.abstain ?? 'zero-candidates',
            ...(res.candidates?.length ? { candidateClaimIds: res.candidates } : {}),
          });
        }
      }
    }

    // Stale claim-targeted recommendations/highlights are cleared immediately from line/activity/pivots too.
    if (staleInvalidated) continue;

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
    abstained,
    invalidatedClaimIds,
    clippedCount,
  };
}
