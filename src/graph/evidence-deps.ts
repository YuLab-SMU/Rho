// Pure, browser-safe (zero `node:*` imports) WP-11 core module:
// 1. Per-claim actual evidence dependency signatures (`evidenceDependencySig`) replacing
//    coarse whole-file `notesSha256` invalidation while tracking upstream static inputs.
// 2. Strict canonical server-claim overlay (`overlayServerClaimsStrict`) shared by
//    `synthesizer.ts` and `web/use-graph-data.ts` (zero greedy fallback hijacks).
// 3. Common-permission intersection clipping (`evaluateCommonPermission`, pre-generation &
//    pre-delivery clipping) and late-synthesis live-state validation.

import type { FigureIndexEntry } from '@rho-workspace/plugin-figures';
import type { ClaimSummary, TableTransitionSummary } from './graph-read-types.js';
import type { FindingCheck, FindingCheckGrant } from './finding-check.js';
import type { InquiryNode, InquiryWeb } from './map-notes.js';
import type { ScriptAstSummary } from '../work-graph.js';
import { support, type ChoiceAlternativeRef, type Claim, type ClaimChoiceStatus, type WorkLayers } from '../work-layers.js';
import { resolveClaimSelector, sha256Hex, type ClaimSelector, type TextQuoteSelector } from './hash.js';

export type ResourceAccessDecision = 'allow' | 'deny' | 'unknown';

export interface CallerPermissionPolicy {
  principalId: string; grantFingerprint: string; methods?: readonly string[];
  canReadPath?: (relPath: string) => ResourceAccessDecision | boolean;
  deniedPaths?: ReadonlySet<string> | readonly string[]; allowedPaths?: ReadonlySet<string> | readonly string[];
  canReadNotes?: boolean; canReadFigures?: boolean; allowTableLiterals?: boolean; allowDeclarationLiterals?: boolean;
}
export interface CommonPermissionScope {
  textSource?: string | null; dependencies?: Iterable<string>; targets?: Iterable<string>; hasUnknownDependencies?: boolean;
}
export interface CommonPermissionResult {
  allowed: boolean; deniedPaths: string[]; unknownPaths: string[];
  reason?: 'notes-denied' | 'path-denied' | 'figure-denied' | 'unknown-dependency';
}
export interface ClaimEvidenceDependencies {
  statementSelector: { projectId: string | null; lineKey: string; kind: 'finding' | 'choice'; exactQuote: string; occurrenceIndex: number; ambiguous: boolean };
  perItemLinks: { citedPaths: string[]; alternativeLinks: string[][] };
  checkedTableAndSelector: {
    checkedTargets: Array<{ path: string | null; declarationPaths: string[]; keyColumn: string | null; keyValue: string | null; fields: string[] }>;
    table: string | null; key: string | null; keyValue: string | null; inputs: string[];
  };
  checkOutcomes: Record<string, unknown> | null;
  citedResourceDigests: Array<{ path: string; current: string | null; bound: string | null; later: false | 'kept' | 'written' | 'unverified' }>;
  upstreamStaticInputDigests: Array<{ path: string; digest: string | null }>;
  figureRevisionsAndMarks: Array<{ revision: string | null; path: string | null; sha256: string | null; matchBasis: string; page: number | null; summaryDigest: string | null; markChecks: Array<Record<string, unknown>> }>;
  stepReceipts: Array<{ stepId: string; path: string | null; verb: string | null; basis: string | null; at: number; outcome: string | null; exitCode: number | null }>;
  choiceLifecycle: { status: string | null; supersededBy: string | null; supersededChoiceId: string | null; supersededByChoiceId: string | null };
}
export interface ClaimEvidenceDependencyResult {
  claimId: string; sig: string; checkOutcomeSig: string | null;
  dependencyPaths: string[]; upstreamStaticInputs: string[]; hasUnknownDependencies: boolean;
  components: ClaimEvidenceDependencies;
}
export type ClaimWithEvidenceMeta = Claim & { evidenceDependencySig?: string; dependencyPaths?: string[]; tableTransitions?: TableTransitionSummary[] };
export interface ServerClaimLike {
  id: string; lineId: string; kind: 'finding' | 'choice'; text: string;
  ground: 'made' | 'named' | 'none'; paths: string[]; writtenStepId: string | null; substantiveAt: string | null; stale: boolean;
  consistency?: FindingCheck;
  fileVersions?: Array<{ path: string; boundSha256: string | null; currentSha256: string | null; matchingCopy?: string }>;
  staleFiles: Array<{ path: string; reason: 'kept' | 'written' | 'unverified'; boundResourceUri: string | null; latestResourceUri: string | null; changedByStep: { stepId: string; title: string; at: number; verb: string; basis: string } | null }>;
  quote?: TextQuoteSelector; selector?: ClaimSelector; ambiguous?: boolean;
  citedPaths?: string[]; choiceStatus?: ClaimChoiceStatus; choiceSlot?: string;
  supersedes?: string[]; supersededBy?: string; supersededChoiceId?: string; supersededByChoiceId?: string;
  alternatives?: ChoiceAlternativeRef[]; evidenceDependencySig?: string; dependencyPaths?: string[]; tableTransitions?: TableTransitionSummary[];
}
export interface SynthesisPreSnapshot {
  fingerprint: string; notesText: string; notesRevision?: string; principalFingerprint?: string;
  claims: Map<string, { sig: string; selector?: ClaimSelector; ambiguous?: boolean }>;
}
export interface SynthesisLiveValidation {
  valid: boolean;
  reason?: 'fingerprint-changed' | 'claim-missing' | 'claim-ambiguous' | 'selector-changed' | 'evidence-sig-changed' | 'principal-changed' | 'permission-revoked';
  changedClaimIds: string[];
}

const FIGURE_EXT_RE = /\.(?:png|jpe?g|svg|pdf|webp|tiff?|gif)$/i;
const ID_CHAR_RE = /[A-Za-z0-9_-]/;
const NOTES_PATH = 'project-notes.md';

export const normalizeRelPath = (raw: string): string => raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');

function containsExactToken(text: string, token: string | undefined | null): boolean {
  if (!text || !token) return false;
  for (let idx = text.indexOf(token); idx >= 0; idx = text.indexOf(token, idx + 1)) {
    const before = idx > 0 ? text[idx - 1]! : '';
    const after = idx + token.length < text.length ? text[idx + token.length]! : '';
    if ((!before || !ID_CHAR_RE.test(before)) && (!after || !ID_CHAR_RE.test(after))) return true;
  }
  return false;
}

/** Bounded reverse BFS over `scriptAst` (`staticReads -> script -> staticWrites`) without execution. */
export function collectUpstreamStaticInputs(
  seedPaths: Iterable<string>,
  scriptAst: ReadonlyMap<string, ScriptAstSummary>,
  maxPaths = 32,
): { scripts: string[]; inputs: string[]; all: string[] } {
  const seeds = new Set<string>();
  for (const raw of seedPaths) {
    const norm = normalizeRelPath(raw);
    if (norm && norm !== NOTES_PATH) seeds.add(norm);
  }
  if (seeds.size === 0 || scriptAst.size === 0) return { scripts: [], inputs: [], all: [] };

  const frontier = [...seeds], visited = new Set<string>(seeds);
  const scripts = new Set<string>(), inputs = new Set<string>();
  while (frontier.length > 0 && visited.size < maxPaths + seeds.size) {
    const current = frontier.shift()!;
    for (const [scriptPath, ast] of scriptAst) {
      const normScript = normalizeRelPath(scriptPath);
      if (normScript !== current && !ast.staticWrites.map(normalizeRelPath).includes(current)) continue;
      if (!scripts.has(normScript)) {
        scripts.add(normScript);
        if (!visited.has(normScript)) { visited.add(normScript); frontier.push(normScript); }
      }
      for (const readRaw of ast.staticReads) {
        const readPath = normalizeRelPath(readRaw);
        if (!readPath || readPath === NOTES_PATH || readPath === current) continue;
        if (!inputs.has(readPath) && inputs.size < maxPaths) inputs.add(readPath);
        if (!visited.has(readPath) && visited.size < maxPaths + seeds.size) {
          visited.add(readPath); frontier.push(readPath);
        }
      }
    }
  }
  const sortedScripts = [...scripts].sort(), sortedInputs = [...inputs].sort();
  return { scripts: sortedScripts, inputs: sortedInputs, all: [...new Set([...sortedScripts, ...sortedInputs])].sort() };
}

function serializeCheckOutcomes(check: FindingCheck | undefined): Record<string, unknown> | null {
  if (!check) return null;
  // Explicitly OMIT `notesSha256` so trailing comments elsewhere in `project-notes.md` never trigger false invalidation.
  return {
    verdict: check.verdict, status: check.status, coverage: check.coverage,
    coveredClauses: [...check.coveredClauses], uncoveredClauses: [...check.uncoveredClauses],
    checkedFieldsCount: check.checkedFieldsCount, applicableFieldsCount: check.applicableFieldsCount,
    exactFieldsCount: check.exactFieldsCount, roundedFieldsCount: check.roundedFieldsCount,
    conflictFieldsCount: check.conflictFieldsCount, incompleteFieldsCount: check.incompleteFieldsCount,
    incompleteReasons: [...check.incompleteReasons], problems: [...check.problems],
    fields: check.fields.map(f => [
      f.field, f.scope ?? 'row', f.target ?? f.field, f.operator ?? '=', f.status, f.matchKind,
      f.reported ?? null, f.actual ?? null, f.reportedScale ?? null, f.roundingMode ?? null, f.reason ?? null,
    ]),
    declarations: check.declarations.map(d => [
      d.path, d.param ?? null, [...d.dependedFields].sort(), d.report, d.table,
      d.reportMatchKind ?? null, d.tableMatchKind ?? null, d.tableApplicable ?? null,
      d.actual ?? null, d.extractionStatus ?? null, d.reason ?? null,
    ]),
    figureChecks: (check.figureChecks ?? []).map(fc => [
      fc.path, fc.revision ?? null, fc.matchBasis, fc.layer ?? null, fc.geom ?? null, fc.bound,
      fc.status, fc.verdict, fc.checkedMarkCount, [...fc.matchedClauses], [...fc.unmatchedClauses], fc.reason ?? null,
    ]),
  };
}

/**
 * Deterministic per-claim actual evidence dependency signature (`evidenceDependencySig`).
 * Excludes whole-file `notesSha256`, `notesRevision`, and neighbor `prefixQuote`/`suffixQuote`
 * so unrelated trailing comments cause 0% false invalidation, while upstream static input
 * mutations (`daily.csv` `111 -> 116 -> 117 -> 111`) update the signature on every transition.
 */
export function computeClaimEvidenceDependency(input: {
  claim: Claim; layers: WorkLayers; scriptAst: ReadonlyMap<string, ScriptAstSummary>;
  artifactDigests: ReadonlyMap<string, string>; diskSigMap?: ReadonlyMap<string, string>;
  figureRevisions?: ReadonlyArray<FigureIndexEntry>; projectId?: string; maxInputs?: number;
}): ClaimEvidenceDependencyResult {
  const { claim, layers, scriptAst, artifactDigests, diskSigMap, figureRevisions = [], projectId, maxInputs = 32 } = input;
  const citedPaths = [...new Set((claim.citedPaths ?? claim.paths).map(normalizeRelPath).filter(p => p && p !== NOTES_PATH))].sort();
  const alternativeLinks = (claim.alternatives ?? []).map(a =>
    [...new Set((a.citedPaths ?? a.links).map(normalizeRelPath).filter(p => p && p !== NOTES_PATH))].sort(),
  );

  const directSeeds = new Set<string>(citedPaths);
  if (claim.consistency?.table) directSeeds.add(normalizeRelPath(claim.consistency.table));
  for (const inp of claim.consistency?.inputs ?? []) directSeeds.add(normalizeRelPath(inp));
  for (const ct of claim.checkedTargets ?? []) {
    if (ct.path) directSeeds.add(normalizeRelPath(ct.path));
    for (const dp of ct.declarationPaths ?? []) directSeeds.add(normalizeRelPath(dp));
  }
  for (const tf of claim.trace?.files ?? []) directSeeds.add(normalizeRelPath(tf.path));
  directSeeds.delete(''); directSeeds.delete(NOTES_PATH);

  const astUpstream = collectUpstreamStaticInputs(directSeeds, scriptAst, maxInputs);
  const supportUpstream = directSeeds.size > 0 ? support(layers, [...directSeeds]) : null;
  const upstreamSet = new Set<string>([...astUpstream.inputs, ...astUpstream.scripts]);
  for (const inp of claim.consistency?.inputs ?? []) {
    const norm = normalizeRelPath(inp);
    if (norm && norm !== NOTES_PATH) upstreamSet.add(norm);
  }
  if (supportUpstream) {
    for (const p of supportUpstream.paths) {
      const norm = normalizeRelPath(p);
      if (norm && norm !== NOTES_PATH && !directSeeds.has(norm)) upstreamSet.add(norm);
    }
  }

  const claimSourceText = claim.statement?.source ? `${claim.text}\n${claim.statement.source}` : claim.text;
  const figureEntries: ClaimEvidenceDependencies['figureRevisionsAndMarks'] = [];
  const figChecks = claim.consistency?.figureChecks ?? [];
  for (const fig of figureRevisions) {
    const figPath = fig.path ? normalizeRelPath(fig.path) : null;
    const exactRev = containsExactToken(claimSourceText, fig.revision);
    if (!exactRev && !(figPath && citedPaths.includes(figPath))) continue;
    for (const obs of fig.observedInputs ?? []) {
      if (obs.how === 'read' && obs.path) {
        const norm = normalizeRelPath(obs.path);
        if (norm && norm !== NOTES_PATH) upstreamSet.add(norm);
      }
    }
    figureEntries.push({
      revision: fig.revision, path: figPath, sha256: fig.sha256 ?? null,
      matchBasis: exactRev ? 'exact-revision' : 'path-mention', page: fig.page ?? null,
      summaryDigest: fig.summary ? sha256Hex(JSON.stringify(fig.summary)) : null,
      markChecks: figChecks
        .filter(fc => fc.revision === fig.revision || (figPath && normalizeRelPath(fc.path) === figPath))
        .map(fc => ({
          layer: fc.layer ?? null, geom: fc.geom ?? null, bound: fc.bound, verdict: fc.verdict,
          checkedMarkCount: fc.checkedMarkCount, matchedClauses: [...fc.matchedClauses], unmatchedClauses: [...fc.unmatchedClauses],
        })),
    });
  }
  figureEntries.sort((a, b) => (a.revision ?? '').localeCompare(b.revision ?? '') || (a.path ?? '').localeCompare(b.path ?? ''));

  const traceByPath = new Map((claim.trace?.files ?? []).map(tf => [normalizeRelPath(tf.path), tf]));
  const digestOf = (p: string): string | null => artifactDigests.get(p) ?? traceByPath.get(p)?.currentSha256 ?? diskSigMap?.get(p) ?? null;
  const citedResourceDigests = [...directSeeds].sort().map(p => {
    const tf = traceByPath.get(p);
    return { path: p, current: digestOf(p), bound: tf?.boundSha256 ?? null, later: tf?.later ?? false };
  });
  const upstreamStaticInputs = [...upstreamSet].sort();
  const upstreamStaticInputDigests = upstreamStaticInputs.map(p => ({ path: p, digest: digestOf(p) }));

  const stepReceipts: ClaimEvidenceDependencies['stepReceipts'] = [];
  const seenReceipt = new Set<string>();
  const addReceipt = (stepId: string, relPath: string | null, verb: string | null, basis: string | null, at: number) => {
    const key = `${stepId}\0${relPath ?? ''}\0${verb ?? ''}\0${at}`;
    if (seenReceipt.has(key)) return;
    seenReceipt.add(key);
    const node = layers.nodes.get(stepId);
    stepReceipts.push({ stepId, path: relPath, verb, basis, at, outcome: node?.outcome ?? null, exitCode: node?.record?.exitCode ?? null });
  };
  if (claim.written) {
    const wn = layers.nodes.get(claim.written);
    addReceipt(claim.written, NOTES_PATH, 'wrote', 'observed', wn?.end ?? wn?.start ?? 0);
  }
  const citedSet = new Set(citedPaths);
  for (const t of layers.touches) {
    const norm = normalizeRelPath(t.path);
    if (t.makes && citedSet.has(norm)) addReceipt(t.work, norm, t.verb, t.basis, t.at);
  }
  for (const tf of claim.trace?.files ?? []) {
    if (tf.changedByStep) addReceipt(tf.changedByStep.stepId, normalizeRelPath(tf.path), tf.changedByStep.verb, tf.changedByStep.basis, tf.changedByStep.at);
  }
  stepReceipts.sort((a, b) => a.stepId.localeCompare(b.stepId) || (a.path ?? '').localeCompare(b.path ?? '') || a.at - b.at);

  const checkOutcomes = serializeCheckOutcomes(claim.consistency);
  const checkOutcomeSig = checkOutcomes ? sha256Hex(JSON.stringify(checkOutcomes)) : null;

  const components: ClaimEvidenceDependencies = {
    statementSelector: {
      projectId: claim.selector?.projectId ?? projectId ?? null,
      lineKey: claim.selector?.lineKey ?? claim.line,
      kind: claim.kind,
      exactQuote: claim.selector?.exactQuote ?? claim.quote?.exact ?? claim.statement?.source ?? claim.text,
      occurrenceIndex: claim.selector?.occurrenceIndex ?? 0,
      ambiguous: Boolean(claim.ambiguous || claim.selector?.ambiguous),
    },
    perItemLinks: { citedPaths, alternativeLinks },
    checkedTableAndSelector: {
      checkedTargets: (claim.checkedTargets ?? []).map(ct => ({
        path: ct.path ? normalizeRelPath(ct.path) : null,
        declarationPaths: [...(ct.declarationPaths ?? []).map(normalizeRelPath)].sort(),
        keyColumn: ct.keyColumn ?? null, keyValue: ct.keyValue ?? null, fields: [...ct.fields],
      })),
      table: claim.consistency?.table ? normalizeRelPath(claim.consistency.table) : null,
      key: claim.consistency?.key ?? null, keyValue: claim.consistency?.keyValue ?? null,
      inputs: [...new Set((claim.consistency?.inputs ?? []).map(normalizeRelPath))].sort(),
    },
    checkOutcomes, citedResourceDigests, upstreamStaticInputDigests,
    figureRevisionsAndMarks: figureEntries, stepReceipts,
    choiceLifecycle: {
      status: claim.choiceStatus ?? null, supersededBy: claim.supersededBy ?? null,
      supersededChoiceId: claim.supersededChoiceId ?? null, supersededByChoiceId: claim.supersededByChoiceId ?? null,
    },
  };

  const dependencyPaths = [...new Set([
    ...directSeeds, ...upstreamStaticInputs, ...alternativeLinks.flat(),
    ...figureEntries.map(f => f.path).filter((p): p is string => Boolean(p)),
  ])].sort();
  const hasUnknownDependencies = Boolean(
    citedResourceDigests.some(d => d.later === 'unverified')
    || (claim.consistency?.problems ?? []).some(p => /unavailable|limit/i.test(p)),
  );

  return {
    claimId: claim.id, sig: sha256Hex(JSON.stringify(components)), checkOutcomeSig,
    dependencyPaths, upstreamStaticInputs, hasUnknownDependencies, components,
  };
}

/** Batch compute per-claim dependency signatures + aggregate `claimsRevisionSig` & `checkSig`. */
export function computeProjectClaimEvidenceDeps(input: {
  claims: readonly Claim[]; layers: WorkLayers; scriptAst: ReadonlyMap<string, ScriptAstSummary>;
  artifactDigests: ReadonlyMap<string, string>; diskSigMap?: ReadonlyMap<string, string>;
  figureRevisions?: ReadonlyArray<FigureIndexEntry>; projectId?: string; maxInputs?: number;
}) {
  const byClaimId = new Map<string, ClaimEvidenceDependencyResult>();
  const sigByClaimId = new Map<string, string>();
  const pathsByClaimId = new Map<string, string[]>();
  const revParts: string[] = [];
  const checkParts: Array<string | null> = [];

  for (const claim of input.claims) {
    const dep = computeClaimEvidenceDependency({ ...input, claim });
    byClaimId.set(claim.id, dep);
    sigByClaimId.set(claim.id, dep.sig);
    pathsByClaimId.set(claim.id, dep.dependencyPaths);
    const mutable = claim as ClaimWithEvidenceMeta;
    mutable.evidenceDependencySig = dep.sig;
    mutable.dependencyPaths = dep.dependencyPaths;
    revParts.push(`${claim.id}:${claim.substantiveAt ?? ''}:${dep.sig}`);
    checkParts.push(dep.checkOutcomeSig);
  }
  return {
    byClaimId, sigByClaimId, pathsByClaimId,
    claimsRevisionSig: revParts.join('|'),
    checkSig: checkParts.some(Boolean) ? sha256Hex(JSON.stringify(checkParts)) : '',
  };
}

/** Decorate `hot.claimSummary` to attach WP-06 selectors/supersession, WP-10 `tableTransitions`, and WP-11 `evidenceDependencySig`. */
export function attachHotClaimExtras(
  hot: { claimSummary: (c: Claim) => ClaimSummary },
  input: {
    depsByClaimId: ReadonlyMap<string, ClaimEvidenceDependencyResult>;
    claimTableTransitions?: ReadonlyMap<string, readonly TableTransitionSummary[]>;
  },
): void {
  const baseSummary = hot.claimSummary.bind(hot);
  hot.claimSummary = (c: Claim): ClaimSummary => {
    const base = baseSummary(c);
    const dep = input.depsByClaimId.get(c.id);
    const transitions = input.claimTableTransitions?.get(c.id);
    return {
      ...base,
      ...(c.selector ? { selector: c.selector } : {}),
      ...(c.ambiguous || c.selector?.ambiguous ? { ambiguous: true } : {}),
      ...(c.citedPaths ? { citedPaths: [...c.citedPaths] } : {}),
      ...(c.choiceStatus ? { choiceStatus: c.choiceStatus } : {}),
      ...(c.choiceSlot ? { choiceSlot: c.choiceSlot } : {}),
      ...(c.supersedes?.length ? { supersedes: [...c.supersedes] } : {}),
      ...(c.supersededBy ? { supersededBy: c.supersededBy } : {}),
      ...(c.supersededChoiceId ? { supersededChoiceId: c.supersededChoiceId } : {}),
      ...(c.supersededByChoiceId ? { supersededByChoiceId: c.supersededByChoiceId } : {}),
      ...(c.alternatives?.length ? { alternatives: c.alternatives.map(a => ({ ...a, links: [...a.links], citedPaths: [...a.citedPaths] })) } : {}),
      ...(dep ? { evidenceDependencySig: dep.sig } : {}),
      ...(transitions?.length ? { tableTransitions: transitions.map(t => ({ ...t })) } : {}),
    } as unknown as ClaimSummary;
  };
}

// --- Strict Canonical Server-Claim Alignment (shared by synthesizer.ts & web/use-graph-data.ts) ---

const selectorExactQuote = (sel: ClaimSelector | undefined, quote: TextQuoteSelector | undefined): string | null =>
  sel?.exactQuote ?? quote?.exact ?? null;

export function matchServerClaimStrict(
  localClaim: Claim,
  serverClaims: readonly ServerClaimLike[],
  serverById: ReadonlyMap<string, ServerClaimLike>,
  usedServerIds: ReadonlySet<string>,
  options: { projectId?: string; notesText?: string } = {},
): { matched: ServerClaimLike | null; ambiguous: boolean } {
  if (localClaim.ambiguous || localClaim.selector?.ambiguous) return { matched: null, ambiguous: true };
  const localQuote = selectorExactQuote(localClaim.selector, localClaim.quote);
  const localProjectId = localClaim.selector?.projectId ?? options.projectId;

  const selectorCompatible = (srv: ServerClaimLike): boolean => {
    if (srv.ambiguous || srv.selector?.ambiguous) return false;
    if (srv.lineId !== localClaim.line || srv.kind !== localClaim.kind) return false;
    if (localProjectId && srv.selector?.projectId && srv.selector.projectId !== localProjectId) return false;
    const srvQuote = selectorExactQuote(srv.selector, srv.quote);
    if (localQuote && srvQuote) { if (srvQuote !== localQuote) return false; }
    else if (srv.text !== localClaim.text) return false;
    if (localClaim.selector?.occurrenceIndex !== undefined && srv.selector?.occurrenceIndex !== undefined
        && localClaim.selector.occurrenceIndex !== srv.selector.occurrenceIndex) return false;
    return true;
  };

  const direct = serverById.get(localClaim.id);
  if (direct && !usedServerIds.has(direct.id)) {
    if (direct.ambiguous || direct.selector?.ambiguous) return { matched: null, ambiguous: true };
    return selectorCompatible(direct) ? { matched: direct, ambiguous: false } : { matched: null, ambiguous: false };
  }

  const allQuoteMatches = serverClaims.filter(s => {
    if (usedServerIds.has(s.id) || s.lineId !== localClaim.line || s.kind !== localClaim.kind) return false;
    if (localProjectId && s.selector?.projectId && s.selector.projectId !== localProjectId) return false;
    const srvQuote = selectorExactQuote(s.selector, s.quote);
    return localQuote && srvQuote ? srvQuote === localQuote : s.text === localClaim.text;
  });
  if (allQuoteMatches.length === 0) return { matched: null, ambiguous: false };
  if (allQuoteMatches.some(s => s.ambiguous || s.selector?.ambiguous)) return { matched: null, ambiguous: true };

  const exactCandidates = allQuoteMatches.filter(selectorCompatible);
  if (exactCandidates.length !== 1) return { matched: null, ambiguous: exactCandidates.length > 1 || allQuoteMatches.length > 1 };

  const winner = exactCandidates[0]!;
  if (options.notesText && winner.selector) {
    const res = resolveClaimSelector(options.notesText, winner.selector);
    if (!res.matched) return { matched: null, ambiguous: res.ambiguous };
  }
  return { matched: winner, ambiguous: false };
}

export function overlayServerClaimsStrict(
  claims: Claim[],
  serverClaims: readonly ServerClaimLike[],
  options: { projectId?: string; notesText?: string } = {},
): { matchedCount: number; abstainedIds: string[]; ambiguousIds: string[] } {
  const serverById = new Map<string, ServerClaimLike>();
  for (const s of serverClaims) if (typeof s?.id === 'string') serverById.set(s.id, s);
  const usedServerIds = new Set<string>(), abstainedIds: string[] = [], ambiguousIds: string[] = [];
  let matchedCount = 0;

  for (const c of claims) {
    const { matched: srv, ambiguous } = matchServerClaimStrict(c, serverClaims, serverById, usedServerIds, options);
    if (!srv) {
      if (ambiguous) {
        c.ambiguous = true;
        if (c.selector) c.selector = { ...c.selector, ambiguous: true };
        ambiguousIds.push(c.id);
      }
      abstainedIds.push(c.id);
      continue;
    }
    usedServerIds.add(srv.id);
    matchedCount++;
    const mutable = c as ClaimWithEvidenceMeta;
    c.id = srv.id; c.ground = srv.ground; c.consistency = srv.consistency;
    if (srv.selector) c.selector = { ...srv.selector };
    if (srv.ambiguous || srv.selector?.ambiguous) c.ambiguous = true; else delete c.ambiguous;
    if (Array.isArray(srv.citedPaths)) c.citedPaths = [...srv.citedPaths];
    if (Array.isArray(srv.paths) && srv.paths.length > 0) c.paths = [...srv.paths];
    if (srv.choiceStatus) c.choiceStatus = srv.choiceStatus;
    if (srv.choiceSlot) c.choiceSlot = srv.choiceSlot;
    if (srv.supersedes) c.supersedes = [...srv.supersedes];
    if (srv.supersededBy) c.supersededBy = srv.supersededBy;
    if (srv.supersededChoiceId) c.supersededChoiceId = srv.supersededChoiceId;
    if (srv.supersededByChoiceId) c.supersededByChoiceId = srv.supersededByChoiceId;
    if (srv.alternatives) c.alternatives = srv.alternatives.map(a => ({ ...a, links: [...a.links], citedPaths: [...a.citedPaths] }));
    if (srv.evidenceDependencySig) mutable.evidenceDependencySig = srv.evidenceDependencySig;
    if (srv.dependencyPaths) mutable.dependencyPaths = [...srv.dependencyPaths];
    if (srv.tableTransitions) mutable.tableTransitions = srv.tableTransitions.map(t => ({ ...t }));
    if (srv.writtenStepId && !c.written) c.written = srv.writtenStepId;
    const subMs = srv.substantiveAt ? Date.parse(srv.substantiveAt) : NaN;
    if (Number.isFinite(subMs)) c.substantiveAt = subMs;

    const knownPaths = [...c.paths, ...(srv.consistency?.inputs ?? [])];
    if (!c.trace) {
      c.trace = { written: null, ...(Number.isFinite(subMs) ? { substantiveAt: subMs } : {}), files: knownPaths.map(p => ({ path: p, kept: null, later: false })) };
    } else {
      if (Number.isFinite(subMs)) c.trace.substantiveAt = subMs;
      for (const p of knownPaths) if (!c.trace.files.some(x => x.path === p)) c.trace.files.push({ path: p, kept: null, later: false });
    }
    for (const tf of c.trace.files) {
      tf.later = false;
      const versions = srv.fileVersions?.find(f => f.path === tf.path);
      tf.boundSha256 = versions?.boundSha256 ?? null;
      tf.currentSha256 = versions?.currentSha256 ?? null;
      delete tf.changedByStep;
    }
    for (const sf of srv.staleFiles ?? []) {
      let tf = c.trace.files.find(x => x.path === sf.path);
      if (!tf) { tf = { path: sf.path, kept: null, later: sf.reason }; c.trace.files.push(tf); }
      tf.later = sf.reason;
      if (sf.changedByStep) tf.changedByStep = sf.changedByStep;
    }
  }
  return { matchedCount, abstainedIds, ambiguousIds };
}

// --- Pre-Generation & Pre-Delivery Common-Permission Intersection Clipping ---

function toPathSet(input: ReadonlySet<string> | readonly string[] | undefined): Set<string> | null {
  if (!input) return null;
  const out = new Set<string>();
  for (const p of input) { const norm = normalizeRelPath(p); if (norm) out.add(norm); }
  return out;
}

export function checkPathAccess(policy: CallerPermissionPolicy, rawPath: string): ResourceAccessDecision {
  const norm = normalizeRelPath(rawPath);
  if (!norm) return 'unknown';
  if (norm === NOTES_PATH && policy.canReadNotes === false) return 'deny';
  if (FIGURE_EXT_RE.test(norm) && policy.canReadFigures === false) return 'deny';
  if (toPathSet(policy.deniedPaths)?.has(norm)) return 'deny';
  const allowed = toPathSet(policy.allowedPaths);
  if (allowed && !allowed.has(norm)) return 'deny';
  if (policy.canReadPath) {
    try {
      const v = policy.canReadPath(norm);
      return v === true || v === 'allow' ? 'allow' : v === false || v === 'deny' ? 'deny' : 'unknown';
    } catch { return 'unknown'; }
  }
  return 'allow';
}

export function evaluateCommonPermission(
  policy: CallerPermissionPolicy | null | undefined,
  scope: CommonPermissionScope,
): CommonPermissionResult {
  if (!policy) return { allowed: true, deniedPaths: [], unknownPaths: [] };
  const deniedPaths: string[] = [], unknownPaths: string[] = [];
  let reason: CommonPermissionResult['reason'];

  const inspect = (raw: string, isNotesSource = false) => {
    const norm = normalizeRelPath(raw);
    if (!norm) { unknownPaths.push('(empty)'); reason ??= 'unknown-dependency'; return; }
    const d = checkPathAccess(policy, norm);
    if (d === 'deny') {
      if (!deniedPaths.includes(norm)) deniedPaths.push(norm);
      reason ??= isNotesSource ? 'notes-denied' : (FIGURE_EXT_RE.test(norm) && policy.canReadFigures === false ? 'figure-denied' : 'path-denied');
    } else if (d === 'unknown') {
      if (!unknownPaths.includes(norm)) unknownPaths.push(norm);
      reason ??= 'unknown-dependency';
    }
  };
  if (scope.textSource) inspect(scope.textSource, scope.textSource === NOTES_PATH);
  if (scope.hasUnknownDependencies) { unknownPaths.push('(unverifiable-dependency)'); reason ??= 'unknown-dependency'; }
  for (const dep of scope.dependencies ?? []) inspect(dep, dep === NOTES_PATH);
  for (const target of scope.targets ?? []) inspect(target, target === NOTES_PATH);

  return { allowed: deniedPaths.length === 0 && unknownPaths.length === 0 && !scope.hasUnknownDependencies, deniedPaths, unknownPaths, ...(reason ? { reason } : {}) };
}

function redactFindingCheckForPolicy(check: FindingCheck, grant: FindingCheckGrant): FindingCheck {
  const allowTable = Boolean(grant.allowTableLiterals);
  const allowDecl = grant.allowDeclarationLiterals ?? allowTable;
  const allowNotes = grant.allowNotesClauses ?? true;
  const { keyValue, figureChecks, ...rest } = check;
  return {
    ...rest,
    ...(allowTable && keyValue !== undefined ? { keyValue } : {}),
    fields: check.fields.map(({ reported, actual, ...meta }) => ({
      ...meta, ...(allowTable && reported !== undefined ? { reported } : {}), ...(allowTable && actual !== undefined ? { actual } : {}),
    })),
    declarations: check.declarations.map(({ actual, ...meta }) => ({
      ...meta, dependedFields: [...meta.dependedFields], ...(allowDecl && actual !== undefined ? { actual } : {}),
    })),
    coveredClauses: allowNotes ? [...check.coveredClauses] : [],
    uncoveredClauses: allowNotes ? [...check.uncoveredClauses] : [],
    ...(figureChecks ? { figureChecks: figureChecks.map(fc => ({ ...fc, matchedClauses: allowNotes ? [...fc.matchedClauses] : [], unmatchedClauses: allowNotes ? [...fc.unmatchedClauses] : [] })) } : {}),
    ...(!allowTable || !allowDecl || !allowNotes ? { redacted: true } : {}),
  };
}

function redactTransitionForPolicy(tr: TableTransitionSummary, allowTableLiterals: boolean): TableTransitionSummary {
  if (allowTableLiterals) return tr;
  const { targetedRowChanges: _r, targetedRowChangesTruncated: _t, ...rest } = tr;
  return {
    ...rest,
    columnChanges: tr.columnChanges.map(col => ({ ...col, minOld: null, minNew: null, maxOld: null, maxNew: null, medianOld: null, medianNew: null })),
  };
}

const lineMentionsDeniedPath = (line: string, deniedPaths: readonly string[]): boolean =>
  deniedPaths.some(dp => { const base = dp.split('/').pop() ?? dp; return line.includes(dp) || (base.length >= 4 && line.includes(base)); });

const lineMentionsDeniedClaim = (line: string, deniedClaims: readonly { id: string; text: string }[]): boolean =>
  deniedClaims.some(c => {
    if (line.includes(c.id)) return true;
    const norm = c.text.replace(/\s+/g, ' ').trim();
    return norm.length >= 4 && line.includes(norm.slice(0, 24));
  });

export function clipClaimSummaryForPolicy<T extends Partial<ServerClaimLike> & { id: string; paths: string[] }>(
  claim: T,
  depInfo: { dependencyPaths?: readonly string[]; hasUnknownDependencies?: boolean } | undefined,
  policy: CallerPermissionPolicy | null | undefined,
  context?: { deniedPaths?: readonly string[]; deniedClaims?: readonly { id: string; text: string }[]; safeNotesText?: string },
): T | null {
  if (!policy) return claim;
  const deps = new Set<string>([
    ...claim.paths, ...(claim.citedPaths ?? []), ...(claim.dependencyPaths ?? []), ...(depInfo?.dependencyPaths ?? []),
    ...(claim.consistency?.inputs ?? []), ...(claim.consistency?.table ? [claim.consistency.table] : []),
    ...(claim.consistency?.declarations ?? []).map(d => d.path),
    ...(claim.staleFiles ?? []).map(sf => sf.path), ...(claim.tableTransitions ?? []).map(tr => tr.path),
  ]);
  if (!evaluateCommonPermission(policy, { textSource: NOTES_PATH, dependencies: deps, targets: claim.paths, hasUnknownDependencies: depInfo?.hasUnknownDependencies }).allowed) {
    return null;
  }
  const allowTableLiterals = policy.allowTableLiterals ?? true;
  const allowDeclarationLiterals = policy.allowDeclarationLiterals ?? allowTableLiterals;
  const scrubContext = (s: string): string => {
    if (!s) return s;
    if (context?.deniedPaths?.length && lineMentionsDeniedPath(s, context.deniedPaths)) return '';
    if (context?.deniedClaims?.length && lineMentionsDeniedClaim(s, context.deniedClaims)) return '';
    if (context?.safeNotesText !== undefined && !context.safeNotesText.includes(s)) return '';
    return s;
  };
  return {
    ...claim,
    ...(claim.quote ? { quote: { ...claim.quote, prefix: scrubContext(claim.quote.prefix), suffix: scrubContext(claim.quote.suffix) } } : {}),
    ...(claim.selector ? { selector: { ...claim.selector, prefixQuote: scrubContext(claim.selector.prefixQuote), suffixQuote: scrubContext(claim.selector.suffixQuote) } } : {}),
    ...(claim.consistency ? { consistency: redactFindingCheckForPolicy(claim.consistency, { allowTableLiterals, allowDeclarationLiterals, allowNotesClauses: true }) } : {}),
    ...(claim.tableTransitions ? { tableTransitions: claim.tableTransitions.map(tr => redactTransitionForPolicy(tr, allowTableLiterals)) } : {}),
  };
}

export function filterNotesTextForPolicy(
  notesText: string,
  claims: readonly Claim[],
  depsByClaimId: ReadonlyMap<string, { dependencyPaths?: readonly string[]; hasUnknownDependencies?: boolean }>,
  policy: CallerPermissionPolicy | null | undefined,
  knownProjectPaths?: Iterable<string>,
): string {
  if (!policy || !notesText) return notesText;
  if (checkPathAccess(policy, NOTES_PATH) !== 'allow') return '';
  const blockedRanges: Array<[number, number]> = [];
  const deniedPaths = new Set<string>();
  for (const p of knownProjectPaths ?? []) {
    const norm = normalizeRelPath(p);
    if (norm && norm !== NOTES_PATH && checkPathAccess(policy, norm) !== 'allow') deniedPaths.add(norm);
  }
  for (const c of claims) {
    const dep = depsByClaimId.get(c.id);
    const deps = dep?.dependencyPaths ?? (c as ClaimWithEvidenceMeta).dependencyPaths ?? c.citedPaths ?? c.paths;
    const perm = evaluateCommonPermission(policy, { textSource: NOTES_PATH, dependencies: deps, targets: c.paths, hasUnknownDependencies: dep?.hasUnknownDependencies });
    if (!perm.allowed) {
      blockedRanges.push([c.statement.line, c.statement.endLine ?? c.statement.line]);
      for (const dp of [...perm.deniedPaths, ...perm.unknownPaths]) if (dp && dp !== NOTES_PATH && !dp.startsWith('(')) deniedPaths.add(dp);
    }
  }
  const deniedArr = [...deniedPaths];
  return notesText.replace(/\r\n/g, '\n').split('\n').filter((line, i) =>
    !blockedRanges.some(([s, e]) => i >= s && i <= e) && !lineMentionsDeniedPath(line, deniedArr),
  ).join('\n');
}

function collectNodeDependencies(
  node: InquiryNode, layers: WorkLayers,
  claimDepPaths?: ReadonlyMap<string, readonly string[]>,
  scriptAst?: ReadonlyMap<string, ScriptAstSummary>,
): { deps: Set<string>; textSource: string | null; unknown: boolean } {
  const deps = new Set<string>();
  let textSource: string | null = null, unknown = false;
  for (const f of node.files) deps.add(normalizeRelPath(f));
  for (const dp of node.dependencyPaths ?? []) deps.add(normalizeRelPath(dp));
  for (const srcId of node.sources) {
    for (const t of layers.touches) {
      if (t.work !== srcId) continue;
      const norm = normalizeRelPath(t.path);
      if (norm === NOTES_PATH) textSource = NOTES_PATH; else if (norm) deps.add(norm);
    }
  }
  if (node.claimId) {
    textSource = NOTES_PATH;
    const claim = layers.claims.find(c => c.id === node.claimId);
    const knownDepPaths = claimDepPaths?.get(node.claimId) ?? (claim as ClaimWithEvidenceMeta | undefined)?.dependencyPaths;
    if (knownDepPaths) for (const p of knownDepPaths) deps.add(normalizeRelPath(p));
    else if (claim) for (const p of claim.citedPaths ?? claim.paths) deps.add(normalizeRelPath(p));
    else unknown = true;
  }
  if (deps.size > 0) {
    for (const p of support(layers, [...deps]).paths) {
      const norm = normalizeRelPath(p);
      if (norm && norm !== NOTES_PATH) deps.add(norm);
    }
    if (scriptAst && scriptAst.size > 0) {
      for (const p of collectUpstreamStaticInputs(deps, scriptAst, 32).all) deps.add(p);
    }
  }
  deps.delete(''); deps.delete(NOTES_PATH);
  return { deps, textSource, unknown };
}

export function clipInquiryWebForPolicy(
  web: InquiryWeb | null, layers: WorkLayers, policy: CallerPermissionPolicy | null | undefined,
  claimDepPaths?: ReadonlyMap<string, readonly string[]>, scriptAst?: ReadonlyMap<string, ScriptAstSummary>,
): { web: InquiryWeb | null; clippedCount: number } {
  if (!web || !policy) return { web, clippedCount: 0 };
  const principalMismatch = Boolean(web.principalFingerprint && web.principalFingerprint !== policy.grantFingerprint);
  const keptNodes: InquiryNode[] = [];
  let clippedCount = 0;

  for (const node of web.nodes) {
    const { deps, textSource, unknown } = collectNodeDependencies(node, layers, claimDepPaths, scriptAst);
    const effectiveTextSource = textSource ?? (node.kind === 'finding' || node.kind === 'decision' ? NOTES_PATH : null);
    if (!evaluateCommonPermission(policy, { textSource: effectiveTextSource, dependencies: deps, targets: node.files, hasUnknownDependencies: unknown }).allowed) {
      clippedCount++; continue;
    }
    keptNodes.push(node);
  }
  if (keptNodes.length === 0) return { web: null, clippedCount: web.nodes.length };

  const keptIds = new Set(keptNodes.map(n => n.id));
  const keptEdges = web.edges.filter(e => keptIds.has(e.from) && keptIds.has(e.to));
  const safeHeadline = (clippedCount > 0 || principalMismatch) ? keptNodes[0]!.title : web.headline;
  const keptSigs = web.claimDependencySigs
    ? Object.fromEntries(Object.entries(web.claimDependencySigs).filter(([cid]) => {
        const claim = layers.claims.find(c => c.id === cid);
        if (!claim) return false;
        const deps = claimDepPaths?.get(cid) ?? (claim as ClaimWithEvidenceMeta).dependencyPaths ?? claim.citedPaths ?? claim.paths;
        return evaluateCommonPermission(policy, { textSource: NOTES_PATH, dependencies: deps, targets: claim.paths }).allowed;
      }))
    : undefined;
  return { web: { ...web, headline: safeHeadline, nodes: keptNodes, edges: keptEdges, ...(keptSigs ? { claimDependencySigs: keptSigs } : {}) }, clippedCount };
}

export function clipProjectionForPolicy<T extends {
  files: ReadonlyArray<{ path: string }>;
  turns: ReadonlyArray<{ turn: { text: string; steps: ReadonlyArray<{ detail?: string; text?: string; output?: { text?: string } }>; files?: { changed?: ReadonlyArray<{ path: string }> }; evidence?: { records?: ReadonlyArray<{ path: string }> } } }>;
  cells: ReadonlyArray<{ files?: ReadonlyArray<{ path: string }>; observedFiles?: ReadonlyArray<{ path: string }>; saved?: ReadonlyArray<string | { path: string }> }>;
  scriptAst: Record<string, ScriptAstSummary>; notesText: string; claims: ReadonlyArray<ServerClaimLike>;
  claimDependencySigs?: Record<string, string>;
  perspective?: {
    person: { visiblePanes: ReadonlyArray<{ path?: string }>; unseenOutputs: readonly string[] };
    legibility: {
      flipped: readonly string[]; intactK: readonly string[]; openOrDeferred: readonly string[];
      viewDrift: ReadonlyArray<{ displayedPath: string; newerSiblingPath: string }>;
      partialPropagationRisks: ReadonlyArray<{ scriptPath: string; upstreamPath: string; downstreamPath: string }>;
      protectedAnchorModified?: readonly string[];
    };
  };
  agentDigest?: string;
  review?: { columns: { path: string }[]; scratch: string[] };
}>(
  projection: T, layers: WorkLayers,
  depsByClaimId: ReadonlyMap<string, ClaimEvidenceDependencyResult>,
  policy: CallerPermissionPolicy | null | undefined,
): T {
  if (!policy) return projection;
  const pathAllowed = (p: string) => checkPathAccess(policy, p) === 'allow';
  const allProjectPaths = projection.files.map(f => f.path);
  const deniedPaths = [...allProjectPaths, ...(projection.review?.scratch ?? [])].filter(p => !pathAllowed(p));
  const clippedNotes = filterNotesTextForPolicy(projection.notesText, layers.claims, depsByClaimId, policy, allProjectPaths);
  const clipCtx = { deniedPaths, safeNotesText: clippedNotes };
  const clippedClaims = projection.claims.map(c => clipClaimSummaryForPolicy(c, depsByClaimId.get(c.id), policy, clipCtx)).filter((c): c is ServerClaimLike => c !== null);
  const keptClaimIds = new Set(clippedClaims.map(c => c.id));
  const deniedClaims = projection.claims.filter(c => !keptClaimIds.has(c.id));
  const clippedFiles = projection.files.filter(f => pathAllowed(f.path));
  const clippedScriptAst = Object.fromEntries(Object.entries(projection.scriptAst).filter(([sp, ast]) =>
    evaluateCommonPermission(policy, { targets: [sp], dependencies: [...ast.staticReads, ...ast.staticWrites] }).allowed,
  ));
  const clippedCells = projection.cells.filter(cell =>
    [
      ...(cell.files ?? []).map(f => f.path),
      ...(cell.observedFiles ?? []).map(f => f.path),
      ...(cell.saved ?? []).map(s => (typeof s === 'string' ? s : s.path)),
    ].every(pathAllowed),
  );
  const clippedTurns = projection.turns.filter(gt => {
    const touched = [...(gt.turn.files?.changed ?? []).map(f => f.path), ...(gt.turn.evidence?.records ?? []).map(r => r.path)];
    if (touched.some(p => !pathAllowed(p))) return false;
    if (deniedPaths.length === 0) return true;
    const blob = [gt.turn.text, ...gt.turn.steps.map(s => `${s.detail ?? ''}\n${s.text ?? ''}\n${s.output?.text ?? ''}`)].join('\n');
    return !lineMentionsDeniedPath(blob, deniedPaths);
  });
  const clippedSigs = projection.claimDependencySigs
    ? Object.fromEntries(clippedClaims.map(c => [c.id, projection.claimDependencySigs![c.id]!]).filter(([, v]) => Boolean(v)))
    : undefined;
  const clippedPerspective = projection.perspective ? {
    ...projection.perspective,
    person: {
      ...projection.perspective.person,
      visiblePanes: projection.perspective.person.visiblePanes.filter(p => !p.path || pathAllowed(p.path)),
      unseenOutputs: projection.perspective.person.unseenOutputs.filter(pathAllowed),
    },
    legibility: {
      ...projection.perspective.legibility,
      flipped: projection.perspective.legibility.flipped.filter(l => !lineMentionsDeniedPath(l, deniedPaths)),
      intactK: projection.perspective.legibility.intactK.filter(l => !lineMentionsDeniedPath(l, deniedPaths)),
      openOrDeferred: projection.perspective.legibility.openOrDeferred.filter(l => !lineMentionsDeniedPath(l, deniedPaths)),
      viewDrift: projection.perspective.legibility.viewDrift.filter(v => pathAllowed(v.displayedPath) && pathAllowed(v.newerSiblingPath)),
      partialPropagationRisks: projection.perspective.legibility.partialPropagationRisks.filter(r =>
        evaluateCommonPermission(policy, { targets: [r.scriptPath], dependencies: [r.upstreamPath, r.downstreamPath] }).allowed,
      ),
      ...(projection.perspective.legibility.protectedAnchorModified
        ? { protectedAnchorModified: projection.perspective.legibility.protectedAnchorModified.filter(pathAllowed) }
        : {}),
    },
  } : undefined;
  const anyClipped = deniedPaths.length > 0 || clippedClaims.length < projection.claims.length || clippedFiles.length < projection.files.length
    || clippedNotes !== projection.notesText || Object.keys(clippedScriptAst).length < Object.keys(projection.scriptAst).length;
  const clippedDigest = projection.agentDigest && anyClipped
    ? projection.agentDigest.split('\n').filter(l => !lineMentionsDeniedPath(l, deniedPaths) && !lineMentionsDeniedClaim(l, deniedClaims)).join('\n')
    : projection.agentDigest;

  return {
    ...projection, principalFingerprint: policy.grantFingerprint, files: clippedFiles, turns: clippedTurns,
    cells: clippedCells, scriptAst: clippedScriptAst, notesText: clippedNotes, claims: clippedClaims,
    ...(clippedSigs ? { claimDependencySigs: clippedSigs } : {}),
    ...(clippedPerspective ? { perspective: clippedPerspective } : {}),
    ...(projection.review ? { review: {
      columns: policy.allowTableLiterals === false ? [] : projection.review.columns.filter(c => pathAllowed(c.path)),
      scratch: projection.review.scratch.filter(pathAllowed),
    } } : {}),
    ...(clippedDigest !== undefined ? { agentDigest: clippedDigest } : {}),
  };
}

export function clipGraphReadForPolicy(
  result: Record<string, unknown>, layers: WorkLayers,
  depsByClaimId: ReadonlyMap<string, ClaimEvidenceDependencyResult>,
  policy: CallerPermissionPolicy | null | undefined,
): Record<string, unknown> {
  if (!policy) return result;
  const pathAllowed = (p: string) => checkPathAccess(policy, p) === 'allow';
  const claimAllowed = (cid: string): boolean => {
    const claim = layers.claims.find(c => c.id === cid);
    if (!claim) return false;
    const dep = depsByClaimId.get(cid);
    return evaluateCommonPermission(policy, { textSource: NOTES_PATH, dependencies: dep?.dependencyPaths ?? claim.citedPaths ?? claim.paths, targets: claim.paths, hasUnknownDependencies: dep?.hasUnknownDependencies }).allowed;
  };
  const deniedPaths = [...layers.artifacts.keys()].filter(p => !pathAllowed(p));
  const deniedClaims = layers.claims.filter(c => !claimAllowed(c.id));
  const keepLine = (line: string) => !lineMentionsDeniedPath(line, deniedPaths) && !lineMentionsDeniedClaim(line, deniedClaims);
  const out: Record<string, unknown> = { ...result, principalFingerprint: policy.grantFingerprint };

  const clipCtx = { deniedPaths, deniedClaims };
  if (result.mode === 'support') {
    const rawClaim = result.claim as ServerClaimLike | null | undefined;
    if (rawClaim) {
      const clipped = clipClaimSummaryForPolicy(rawClaim, depsByClaimId.get(rawClaim.id), policy, clipCtx);
      out.claim = clipped;
      if (!clipped) { out.found = false; out.clipped = true; }
    }
    if (Array.isArray(result.relatedClaims)) out.relatedClaims = (result.relatedClaims as ServerClaimLike[]).map(c => clipClaimSummaryForPolicy(c, depsByClaimId.get(c.id), policy, clipCtx)).filter(Boolean);
    if (Array.isArray(result.supportingFiles)) out.supportingFiles = (result.supportingFiles as Array<{ path: string }>).filter(f => pathAllowed(f.path));
    if (Array.isArray(result.supportingSteps)) out.supportingSteps = (result.supportingSteps as Array<{ files?: Array<{ path: string }> }>).filter(s => !(s.files ?? []).some(f => !pathAllowed(f.path)));
    if (Array.isArray(result.staticLineage)) out.staticLineage = (result.staticLineage as Array<{ script: string; reads: string[]; writes: string[] }>).filter(sl => evaluateCommonPermission(policy, { targets: [sl.script], dependencies: [...sl.reads, ...sl.writes] }).allowed);
    if (Array.isArray(result.seedPaths)) out.seedPaths = (result.seedPaths as string[]).filter(pathAllowed);
    if (Array.isArray(result.unrecordedInputs)) out.unrecordedInputs = (result.unrecordedInputs as string[]).filter(pathAllowed);
  }
  if (result.mode === 'overview') {
    const staleObj = result.staleClaims as { total: number; shown: number; items: Array<{ id: string; stalePaths: string[] }> } | undefined;
    if (staleObj && Array.isArray(staleObj.items)) {
      const kept = staleObj.items.filter(it => claimAllowed(it.id) && it.stalePaths.every(pathAllowed));
      out.staleClaims = { total: kept.length, shown: kept.length, items: kept };
    }
    if (Array.isArray(result.recentClaims)) out.recentClaims = (result.recentClaims as Array<{ id: string }>).filter(c => claimAllowed(c.id));
    if (Array.isArray(result.lines)) out.lines = (result.lines as Array<{ madeFiles?: string[] }>).map(l => l.madeFiles ? { ...l, madeFiles: l.madeFiles.filter(pathAllowed) } : l);
    if (Array.isArray(result.flows)) out.flows = (result.flows as Array<{ paths: string[] }>).map(fl => ({ ...fl, paths: fl.paths.filter(pathAllowed) })).filter(fl => fl.paths.length > 0);
    if (checkPathAccess(policy, NOTES_PATH) !== 'allow') { out.openTodos = []; delete out.notesIndex; }
    const triage = result.impactTriage as {
      counts?: Record<string, number>;
      conflicts?: Array<{ claimId?: string; paths?: string[]; path?: string }>;
      affected?: Array<{ claimId?: string; paths?: string[]; path?: string }>;
      incomplete?: Array<{ claimId?: string; paths?: string[]; path?: string }>;
      intact?: Array<{ claimId?: string; paths?: string[]; path?: string }>;
    } | undefined;
    if (triage && typeof triage === 'object') {
      const keepItem = (it: { claimId?: string; paths?: string[]; path?: string }) =>
        (!it.claimId || claimAllowed(it.claimId)) &&
        (!it.path || pathAllowed(it.path)) &&
        (!Array.isArray(it.paths) || it.paths.every(pathAllowed));
      const conflicts = (triage.conflicts ?? []).filter(keepItem);
      const affected = (triage.affected ?? []).filter(keepItem);
      const incomplete = (triage.incomplete ?? []).filter(keepItem);
      const intact = (triage.intact ?? []).filter(keepItem);
      out.impactTriage = {
        ...triage,
        counts: { conflicts: conflicts.length, affected: affected.length, incomplete: incomplete.length, intact: intact.length },
        conflicts, affected, incomplete, intact,
      };
    }
  }
  if (result.mode === 'search' && Array.isArray(result.hits)) {
    const keptHits = (result.hits as Array<{ id: string; kind: string; path?: string; snippet?: string }>).filter(h =>
      (h.kind !== 'claim' || claimAllowed(h.id)) && (!h.path || pathAllowed(h.path)) && (!h.snippet || keepLine(h.snippet)),
    );
    out.hits = keptHits;
    out.totalHits = keptHits.length;
    if (typeof out.topology === 'string') {
      out.topology = out.topology
        .replace(/hits=\d+\s+showing=\[\d+\.\.\d+\]/, `hits=${keptHits.length} showing=[0..${keptHits.length}]`)
        .split('\n')
        .filter(keepLine)
        .join('\n');
    }
    return out;
  }
  if (typeof out.topology === 'string') out.topology = out.topology.split('\n').filter(keepLine).join('\n');
  return out;
}

export function clipDigestTextForPolicy(
  digestText: string, layers: WorkLayers,
  depsByClaimId: ReadonlyMap<string, ClaimEvidenceDependencyResult>,
  policy: CallerPermissionPolicy | null | undefined,
  scratch: readonly string[] = [],
): string {
  if (!policy) return digestText;
  const deniedPaths = [...layers.artifacts.keys(), ...scratch].filter(p => checkPathAccess(policy, p) !== 'allow');
  const deniedClaims = layers.claims.filter(c => {
    const dep = depsByClaimId.get(c.id);
    return !evaluateCommonPermission(policy, { textSource: NOTES_PATH, dependencies: dep?.dependencyPaths ?? c.citedPaths ?? c.paths, targets: c.paths, hasUnknownDependencies: dep?.hasUnknownDependencies }).allowed;
  });
  const notesDenied = checkPathAccess(policy, NOTES_PATH) !== 'allow';
  return digestText.split('\n').filter(line =>
    !(notesDenied && /^(?:Key|Todo|STALE|Notes:)\b/.test(line.trim()))
    && !lineMentionsDeniedPath(line, deniedPaths) && !lineMentionsDeniedClaim(line, deniedClaims),
  ).join('\n');
}

// --- Late Synthesis Response Guard & Browser Grant Fingerprint ---

export function buildSynthesisPreSnapshot(
  fingerprint: string, layers: WorkLayers, notesText: string,
  options: { notesRevision?: string; principalFingerprint?: string } = {},
): SynthesisPreSnapshot {
  const claims = new Map<string, { sig: string; selector?: ClaimSelector; ambiguous?: boolean }>();
  for (const c of layers.claims) {
    claims.set(c.id, {
      sig: (c as ClaimWithEvidenceMeta).evidenceDependencySig ?? '',
      ...(c.selector ? { selector: { ...c.selector } } : {}),
      ...(c.ambiguous || c.selector?.ambiguous ? { ambiguous: true } : {}),
    });
  }
  return {
    fingerprint, notesText,
    ...(options.notesRevision ? { notesRevision: options.notesRevision } : {}),
    ...(options.principalFingerprint ? { principalFingerprint: options.principalFingerprint } : {}),
    claims,
  };
}

export function validateSynthesisAgainstLiveState(
  web: InquiryWeb, pre: SynthesisPreSnapshot, live: SynthesisPreSnapshot,
  options: {
    policy?: CallerPermissionPolicy | null; liveLayers?: WorkLayers;
    liveClaimDepPaths?: ReadonlyMap<string, readonly string[]>;
    liveScriptAst?: ReadonlyMap<string, ScriptAstSummary>;
  } = {},
): SynthesisLiveValidation {
  if (pre.principalFingerprint && live.principalFingerprint && pre.principalFingerprint !== live.principalFingerprint) {
    return { valid: false, reason: 'principal-changed', changedClaimIds: [] };
  }
  if (options.policy && options.liveLayers) {
    const clipped = clipInquiryWebForPolicy(web, options.liveLayers, options.policy, options.liveClaimDepPaths, options.liveScriptAst);
    if (clipped.clippedCount > 0 || !clipped.web) return { valid: false, reason: 'permission-revoked', changedClaimIds: [] };
  }
  const changedClaimIds: string[] = [];
  for (const node of web.nodes) {
    if (!node.claimId) continue;
    const liveClaim = live.claims.get(node.claimId);
    if (!liveClaim) return { valid: false, reason: 'claim-missing', changedClaimIds: [node.claimId] };
    if (liveClaim.ambiguous || liveClaim.selector?.ambiguous) return { valid: false, reason: 'claim-ambiguous', changedClaimIds: [node.claimId] };
    if (node.claimSelector) {
      if (liveClaim.selector && liveClaim.selector.exactQuote !== node.claimSelector.exactQuote) {
        return { valid: false, reason: 'selector-changed', changedClaimIds: [node.claimId] };
      }
      if (!resolveClaimSelector(live.notesText, node.claimSelector).matched) {
        return { valid: false, reason: 'selector-changed', changedClaimIds: [node.claimId] };
      }
    }
    const expectedSig = node.claimDependencySig ?? web.claimDependencySigs?.[node.claimId] ?? pre.claims.get(node.claimId)?.sig;
    if (expectedSig && liveClaim.sig && expectedSig !== liveClaim.sig) {
      return { valid: false, reason: 'evidence-sig-changed', changedClaimIds: [node.claimId] };
    }
  }
  for (const [cid, preClaim] of pre.claims) {
    const liveClaim = live.claims.get(cid);
    if (!liveClaim || (preClaim.sig && liveClaim.sig && preClaim.sig !== liveClaim.sig)) changedClaimIds.push(cid);
  }
  if (pre.fingerprint !== live.fingerprint) {
    return { valid: false, reason: changedClaimIds.length > 0 ? 'evidence-sig-changed' : 'fingerprint-changed', changedClaimIds };
  }
  return { valid: true, changedClaimIds: [] };
}

export function computeBrowserGrantFingerprint(
  snapshot: {
    project: { id: string };
    catalog?: { operations?: ReadonlyArray<{ method: string; authorized?: boolean; state?: string }> };
    principal?: string | { id?: string } | null;
  },
  principalHint?: string | null,
): string {
  const principal = principalHint
    ?? (typeof snapshot.principal === 'string' ? snapshot.principal : snapshot.principal?.id)
    ?? 'browser:local';
  const authorizedMethods = (snapshot.catalog?.operations ?? [])
    .filter(o => o.authorized && o.state === 'available')
    .map(o => o.method)
    .sort();
  return sha256Hex(JSON.stringify({ projectId: snapshot.project.id, principal, authorizedMethods }));
}
