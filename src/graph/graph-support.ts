import type { HotWorkGraphPorts } from './hot-graph.js';
import type { FigureIndexEntry } from '@rho-workspace/plugin-figures';
import { isNotes, support, type Claim } from '../work-layers.js';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import { isoOrNull, clipText, resourceUri, summarizeInputDataList } from './graph-format.js';
import type { DerivedSubsetWarning } from './graph-read-types.js';
import { type AstScriptLanguage, detectScriptLanguage } from './ast-lineage.js';

export type FigureMatchBasis = 'exact-revision' | 'path-mention' | 'candidate';

export interface FigureClaimMatch {
  matchBasis: FigureMatchBasis;
  matchedRevision?: string;
  matchedPath?: string;
  reason?: string;
}

export interface FigureRevisionLookup {
  figure: FigureIndexEntry | null;
  matchBasis: FigureMatchBasis | 'none';
  reason?: string;
}

const REVISION_TOKEN_RE = /\bfr-[a-f0-9]{4,}\b/gi;
const FULL_REVISION_RE = /^fr-[a-f0-9]{32}$/i;
const ID_CHAR_RE = /[A-Za-z0-9_-]/;
const PATH_TOKEN_CHAR_RE = /[A-Za-z0-9_./-]/;

/** Strict whole-token identifier match. Never matches prefixes or substrings of longer IDs. */
export function containsExactIdentifier(text: string, identifier: string | undefined | null): boolean {
  if (!text || !identifier) return false;
  let idx = text.indexOf(identifier);
  while (idx >= 0) {
    const before = idx > 0 ? text[idx - 1]! : '';
    const after = idx + identifier.length < text.length ? text[idx + identifier.length]! : '';
    if ((!before || !ID_CHAR_RE.test(before)) && (!after || !ID_CHAR_RE.test(after))) return true;
    idx = text.indexOf(identifier, idx + 1);
  }
  return false;
}

function containsFilenameToken(text: string, fileName: string): boolean {
  if (!text || !fileName) return false;
  let idx = text.indexOf(fileName);
  while (idx >= 0) {
    const before = idx > 0 ? text[idx - 1]! : '';
    const after = idx + fileName.length < text.length ? text[idx + fileName.length]! : '';
    if ((!before || !PATH_TOKEN_CHAR_RE.test(before)) && (!after || !PATH_TOKEN_CHAR_RE.test(after))) return true;
    idx = text.indexOf(fileName, idx + 1);
  }
  return false;
}

/** Resolve a figure by exact full revision equality only. Rejects prefix-only IDs as unresolved candidates. */
export function resolveFigureRevisionTarget(
  visibleFigures: readonly FigureIndexEntry[],
  figureRevision: string | undefined,
): FigureRevisionLookup {
  if (!figureRevision) return { figure: null, matchBasis: 'none' };
  const exact = visibleFigures.find(f => f.revision === figureRevision) ?? null;
  if (exact) return { figure: exact, matchBasis: 'exact-revision' };
  const prefixHit = figureRevision.length >= 4 && visibleFigures.some(f => f.revision.startsWith(figureRevision));
  if (prefixHit) {
    return {
      figure: null,
      matchBasis: 'candidate',
      reason: 'Prefix-only figureRevision is not permitted; exact full figureRevision is required.',
    };
  }
  return { figure: null, matchBasis: 'none' };
}

type ClaimLike = Pick<Claim, 'id' | 'text' | 'paths' | 'citedPaths' | 'sectionContextPaths'> & {
  statement?: { source?: string };
};

/**
 * Strictly classify how a claim references a figure before records enter the inspector:
 * - `exact-revision`: exact full `figureRevision` token match (prefix equality forbidden).
 * - `path-mention`: explicit inline path citation without pinning a revision.
 * - `candidate`: unresolved lead (truncated revision prefix, occurrenceId-only, different revision
 *   on same path, section-context path, basename-only text, or shared observed input).
 */
export function classifyFigureClaimMatch(
  claim: ClaimLike,
  targetFigure: FigureIndexEntry,
): FigureClaimMatch | null {
  const claimText = claim.statement?.source ? `${claim.text}\n${claim.statement.source}` : claim.text;
  const explicitPaths = claim.citedPaths ?? claim.paths;
  const citesPath = Boolean(targetFigure.path && explicitPaths.includes(targetFigure.path));

  if (containsExactIdentifier(claimText, targetFigure.revision)) {
    return { matchBasis: 'exact-revision', matchedRevision: targetFigure.revision };
  }

  const revTokens = claimText.match(REVISION_TOKEN_RE) ?? [];
  for (const tok of revTokens) {
    if (tok !== targetFigure.revision && targetFigure.revision.startsWith(tok)) {
      return {
        matchBasis: 'candidate',
        ...(targetFigure.path ? { matchedPath: targetFigure.path } : {}),
        reason: 'Truncated figureRevision prefix is not an exact revision match.',
      };
    }
  }
  const citesDifferentFullRev = revTokens.some(tok => FULL_REVISION_RE.test(tok) && tok !== targetFigure.revision);
  if (citesDifferentFullRev && citesPath && targetFigure.path) {
    return {
      matchBasis: 'candidate',
      matchedPath: targetFigure.path,
      reason: 'Claim explicitly cites a different figureRevision on the same path.',
    };
  }
  if (targetFigure.occurrenceId && containsExactIdentifier(claimText, targetFigure.occurrenceId)) {
    return {
      matchBasis: 'candidate',
      ...(targetFigure.path ? { matchedPath: targetFigure.path } : {}),
      reason: 'Claim references figure occurrenceId without exact full figureRevision.',
    };
  }
  if (citesPath && targetFigure.path) {
    return { matchBasis: 'path-mention', matchedPath: targetFigure.path };
  }
  if (targetFigure.path && (claim.sectionContextPaths ?? []).includes(targetFigure.path)) {
    return {
      matchBasis: 'candidate',
      matchedPath: targetFigure.path,
      reason: 'Figure path appears only in enclosing section context, not inline in this claim.',
    };
  }
  const baseName = targetFigure.path?.split('/').pop();
  if (baseName && targetFigure.path && containsFilenameToken(claimText, baseName)) {
    return {
      matchBasis: 'candidate',
      matchedPath: targetFigure.path,
      reason: 'Figure filename appears in text without an exact linked path or revision.',
    };
  }
  const readInputs = (targetFigure.observedInputs ?? []).filter(i => i.how === 'read').map(i => i.path);
  if (readInputs.some(p => explicitPaths.includes(p))) {
    return {
      matchBasis: 'candidate',
      ...(targetFigure.path ? { matchedPath: targetFigure.path } : {}),
      reason: 'Claim cites an observed input of this figure without citing the figure itself.',
    };
  }
  return null;
}

function isVisibleAt(entry: FigureIndexEntry, cutoff: number): boolean {
  const createdMs = Date.parse(entry.createdAt);
  if (Number.isFinite(createdMs) && createdMs > cutoff) return false;
  if (entry.enrichedAt) {
    const enrichedMs = Date.parse(entry.enrichedAt);
    if (Number.isFinite(enrichedMs) && enrichedMs > cutoff) return false;
  }
  return true;
}

function producerStepForCell(layers: HotWorkGraphPorts['layers'], lineOfNode: (id: string) => string | null, cellId: string | undefined, cutoff: number) {
  if (!cellId) return null;
  for (const wn of layers.nodes.values()) {
    if (cutoff !== Infinity && wn.start > cutoff) continue;
    const rec = wn.record as { cellId?: string; id?: string } | undefined;
    const recCellId = rec?.cellId ?? rec?.id
      ?? (wn.run as { cellId?: string } | undefined)?.cellId;
    const matchesKey = wn.key === cellId || wn.turn?.endsWith('/' + cellId) || containsExactIdentifier(wn.id, cellId) || recCellId === cellId;
    if (matchesKey && (wn.level === 'step' || wn.level === 'ask')) {
      return {
        stepId: wn.id,
        level: wn.level,
        lineId: lineOfNode(wn.id),
        title: redactSecrets(wn.title),
        cellId,
        at: isoOrNull(wn.end ?? wn.start),
      };
    }
  }
  return null;
}

type SupportPorts = Pick<HotWorkGraphPorts,
  'claimSummary' | 'decodeCursor' | 'encodeCursor' | 'figureRevisions' | 'latestArtifactNode'
  | 'layers' | 'lineOfNode' | 'openNotes' | 'rawInputDataFiles' | 'revision'
  | 'scriptAst' | 'subsetWarningFor' | 'tableProfiles' | 'workbookProfiles'>;

function buildFigureSupport(ports: SupportPorts, targetFigure: FigureIndexEntry, cutoff: number) {
  const producerStep = producerStepForCell(ports.layers, ports.lineOfNode, targetFigure.cellId, cutoff);
  const explicitClaims: Array<ReturnType<HotWorkGraphPorts['claimSummary']> & { matchBasis: 'exact-revision' }> = [];
  const pathMentionClaims: Array<ReturnType<HotWorkGraphPorts['claimSummary']> & { matchBasis: 'path-mention' }> = [];
  const candidateClaims: Array<ReturnType<HotWorkGraphPorts['claimSummary']> & { matchBasis: 'candidate'; matchReason?: string }> = [];
  const claimReferences: Array<FigureClaimMatch & { claimId: string }> = [];

  for (const c of ports.layers.claims) {
    const match = classifyFigureClaimMatch(c, targetFigure);
    if (!match) continue;
    claimReferences.push({ claimId: c.id, ...match });
    const summary = ports.claimSummary(c);
    if (match.matchBasis === 'exact-revision') explicitClaims.push({ ...summary, matchBasis: 'exact-revision' });
    else if (match.matchBasis === 'path-mention') pathMentionClaims.push({ ...summary, matchBasis: 'path-mention' });
    else candidateClaims.push({ ...summary, matchBasis: 'candidate', ...(match.reason ? { matchReason: match.reason } : {}) });
  }

  const citedAnnotations: Array<{ annotationId: string; path?: string; locus?: string; figureRevision?: string; anchorSummary: string; matchBasis: 'exact-revision' }> = [];
  const pathMentionAnnotations: Array<{ annotationId: string; path?: string; locus?: string; anchorSummary: string; matchBasis: 'path-mention' }> = [];
  const candidateAnnotations: Array<{ annotationId: string; path?: string; locus?: string; figureRevision?: string; anchorSummary: string; matchBasis: 'candidate'; matchReason: string }> = [];
  for (const n of ports.openNotes) {
    if (n.anchorKind !== 'figure') continue;
    if (n.figureRevision) {
      if (n.figureRevision === targetFigure.revision) {
        citedAnnotations.push({ annotationId: n.annotationId, path: n.path, locus: n.locus, figureRevision: n.figureRevision, anchorSummary: n.anchorSummary, matchBasis: 'exact-revision' });
      } else if (n.figureRevision.length >= 4 && targetFigure.revision.startsWith(n.figureRevision)) {
        candidateAnnotations.push({ annotationId: n.annotationId, path: n.path, locus: n.locus, figureRevision: n.figureRevision, anchorSummary: n.anchorSummary, matchBasis: 'candidate', matchReason: 'Truncated figureRevision prefix is not an exact revision match.' });
      }
      continue;
    }
    if (containsExactIdentifier(n.anchorSummary, targetFigure.revision)) {
      citedAnnotations.push({ annotationId: n.annotationId, path: n.path, locus: n.locus, anchorSummary: n.anchorSummary, matchBasis: 'exact-revision' });
    } else if (targetFigure.path && n.path === targetFigure.path) {
      pathMentionAnnotations.push({ annotationId: n.annotationId, path: n.path, locus: n.locus, anchorSummary: n.anchorSummary, matchBasis: 'path-mention' });
    }
  }

  const inputs = [
    ...(targetFigure.summary?.sources ?? []).map(s => ({
      source: s.id,
      ...(s.resource ? { resource: s.resource } : {}),
      ...(s.namespace ? { namespace: s.namespace } : {}),
      ...(s.keyColumn ? { keyColumn: s.keyColumn } : {}),
      rows: s.rows,
      basis: s.resource ? 'verified-keys' as const : 'declared' as const,
    })),
    ...(targetFigure.observedInputs ?? []).filter(i => i.how === 'read').map(i => ({
      path: i.path,
      ...(i.resource ? { resource: i.resource } : {}),
      basis: i.basis,
    })),
  ];

  return {
    revision: targetFigure.revision,
    occurrenceId: targetFigure.occurrenceId,
    kind: targetFigure.kind,
    cellId: targetFigure.cellId ?? null,
    ...(targetFigure.plot !== undefined ? { plot: targetFigure.plot } : {}),
    ...(targetFigure.savedNumber !== undefined ? { savedNumber: targetFigure.savedNumber } : {}),
    path: targetFigure.path ?? null,
    sha256: targetFigure.sha256 ?? null,
    page: targetFigure.page,
    retained: targetFigure.retained,
    createdAt: targetFigure.createdAt,
    ...(targetFigure.enrichedAt ? { enrichedAt: targetFigure.enrichedAt } : {}),
    ...(targetFigure.evidence ? { evidence: targetFigure.evidence } : {}),
    ...(targetFigure.summary ? { summary: targetFigure.summary } : {}),
    producerStep,
    inputs,
    explicitCitations: { claims: explicitClaims, annotations: citedAnnotations },
    pathMentionClaims,
    ...(pathMentionAnnotations.length ? { pathMentionAnnotations } : {}),
    candidateClaims,
    ...(candidateAnnotations.length ? { candidateAnnotations } : {}),
    claimReferences,
  };
}

function buildImpact(
  ports: SupportPorts,
  visibleFigures: readonly FigureIndexEntry[],
  cleanTargetPath: string | undefined,
  inputResource: { id: string; version: string } | undefined,
) {
  const depFigures = visibleFigures.filter(f => {
    const byRes = inputResource && (f.summary?.sources ?? []).some(s => s.resource?.id === inputResource.id);
    const byPathRead = cleanTargetPath && (f.observedInputs ?? []).some(i => i.how === 'read' && i.path === cleanTargetPath);
    const bySourceName = cleanTargetPath && (f.summary?.sources ?? []).some(s => s.id === cleanTargetPath || s.id === cleanTargetPath.replace(/\.[^.]+$/, ''));
    return Boolean(byRes || byPathRead || bySourceName);
  });
  if (!depFigures.length && !inputResource) return null;
  const depRevisions = new Set(depFigures.map(f => f.revision));
  const depPaths = new Set(depFigures.map(f => f.path).filter((p): p is string => !!p));
  const dependentFigures = depFigures.map(f => {
    const matchedSource = inputResource
      ? ((f.summary?.sources ?? []).find(s => s.resource?.id === inputResource.id)
        ?? (f.summary?.sources ?? []).find(s => s.resource))
      : (f.summary?.sources ?? []).find(s => s.resource);
    const boundResource = matchedSource?.resource ?? null;
    const matchesInputVersion = inputResource && boundResource
      ? (boundResource.id === inputResource.id && boundResource.version === inputResource.version)
      : 'unknown';
    const basis = matchedSource?.resource ? 'verified-keys'
      : (f.observedInputs ?? []).some(i => i.how === 'read' && i.path === cleanTargetPath && i.basis === 'observed') ? 'observed'
      : 'declared';
    return {
      revision: f.revision, occurrenceId: f.occurrenceId, path: f.path ?? null,
      cellId: f.cellId ?? null, page: f.page, createdAt: f.createdAt,
      boundResource, matchesInputVersion, basis,
    };
  });

  const explicitClaims: Array<ReturnType<HotWorkGraphPorts['claimSummary']> & { matchBasis: 'exact-revision' }> = [];
  const pathMentionClaims: Array<ReturnType<HotWorkGraphPorts['claimSummary']> & { matchBasis: 'path-mention' }> = [];
  const candidateClaims: Array<ReturnType<HotWorkGraphPorts['claimSummary']> & { matchBasis: 'candidate'; matchReason?: string }> = [];
  for (const c of ports.layers.claims) {
    const matches = depFigures.map(df => classifyFigureClaimMatch(c, df)).filter((m): m is FigureClaimMatch => !!m);
    const claimText = c.statement?.source ? `${c.text}\n${c.statement.source}` : c.text;
    const citesExactInputVersion = Boolean(inputResource && containsExactIdentifier(claimText, inputResource.version));
    const explicitPaths = c.citedPaths ?? c.paths;
    if (matches.some(m => m.matchBasis === 'exact-revision') || citesExactInputVersion) {
      explicitClaims.push({ ...ports.claimSummary(c), matchBasis: 'exact-revision' });
    } else if (
      matches.some(m => m.matchBasis === 'path-mention')
      || (cleanTargetPath && explicitPaths.includes(cleanTargetPath))
    ) {
      pathMentionClaims.push({ ...ports.claimSummary(c), matchBasis: 'path-mention' });
    } else if (matches.length > 0) {
      const firstCand = matches[0]!;
      candidateClaims.push({ ...ports.claimSummary(c), matchBasis: 'candidate', ...(firstCand.reason ? { matchReason: firstCand.reason } : {}) });
    } else if (inputResource && inputResource.version.length >= 8 && containsExactIdentifier(claimText, inputResource.version.slice(0, 8))) {
      candidateClaims.push({ ...ports.claimSummary(c), matchBasis: 'candidate', matchReason: 'Truncated resource version prefix is not an exact version match.' });
    }
  }

  const affectedAnnotations = ports.openNotes
    .filter(n => {
      if (n.anchorKind === 'figure' && n.figureRevision) return depRevisions.has(n.figureRevision);
      if (n.path && (n.path === cleanTargetPath || depPaths.has(n.path))) return true;
      if (inputResource && n.resource?.id === inputResource.id) return true;
      return false;
    })
    .map(n => ({
      annotationId: n.annotationId, anchorKind: n.anchorKind, path: n.path, resource: n.resource,
      ...(n.figureRevision ? { figureRevision: n.figureRevision } : {}),
      anchorSummary: n.anchorSummary,
      matchBasis: (n.anchorKind === 'figure' && n.figureRevision && depRevisions.has(n.figureRevision))
        ? 'exact-revision' as const
        : 'path-mention' as const,
    }));

  return {
    ...(cleanTargetPath ? { inputPath: cleanTargetPath } : {}),
    ...(inputResource ? { inputResource } : {}),
    dependentFigures,
    affectedAnnotations,
    affectedClaims: {
      explicitCitations: explicitClaims,
      pathMentions: pathMentionClaims,
      candidates: candidateClaims,
    },
  };
}

export function readSupport(this: Pick<HotWorkGraphPorts,
    'claimSummary' | 'decodeCursor' | 'encodeCursor' | 'figureRevisions' | 'latestArtifactNode'
    | 'layers' | 'lineOfNode' | 'openNotes' | 'rawInputDataFiles' | 'revision'
    | 'scriptAst' | 'subsetWarningFor' | 'tableProfiles' | 'workbookProfiles'>,
  claimId: string | undefined,
  targetPath: string | undefined,
  limit: number,
  cursor: string | undefined,
  cutoff: number,
  figureRevision?: string,
  inputResource?: { id: string; version: string },
): Record<string, unknown> {
  const visibleFigures = this.figureRevisions.filter(f => isVisibleAt(f, cutoff));
  const figureLookup = resolveFigureRevisionTarget(visibleFigures, figureRevision);
  const targetFigure = figureLookup.figure;
  const cleanTargetPath = targetPath?.replace(/^\.\//, '');

  const claim = claimId ? this.layers.claims.find(c => c.id === claimId) ?? null : null;
  const figureSeedPaths = targetFigure
    ? [
      ...(targetFigure.path ? [targetFigure.path] : []),
      ...(targetFigure.observedInputs ?? []).filter(i => i.how === 'read').map(i => i.path),
    ]
    : [];
  const seedPaths = [
    ...(claim ? claim.paths : []),
    ...(cleanTargetPath ? [cleanTargetPath] : []),
    ...figureSeedPaths,
  ];
  const uniqueSeeds = [...new Set(seedPaths)].filter(p => !isNotes(p));
  const sup = support(this.layers, uniqueSeeds, cutoff);

  const allWorkIds = [...sup.work].sort((a, b) => {
    const na = this.layers.nodes.get(a), nb = this.layers.nodes.get(b);
    return (na?.start ?? 0) - (nb?.start ?? 0);
  });
  const offset = this.decodeCursor(cursor, `support:${claimId ?? ''}:${cleanTargetPath ?? ''}:${figureRevision ?? ''}`);
  const pagedSteps = allWorkIds.slice(offset, offset + limit).map(wid => {
    const wn = this.layers.nodes.get(wid);
    const stepTouches = this.layers.touches
      .filter(t => t.work === wid && (cutoff === Infinity || t.at <= cutoff))
      .map(t => ({ path: t.path, verb: t.verb, basis: t.basis, makes: t.makes }));
    return {
      id: wid, level: wn?.level ?? 'step', title: redactSecrets(wn?.title ?? wid),
      lineId: this.lineOfNode(wid), conversationId: wn?.conversationId ?? null,
      action: wn?.action ?? null, outcome: wn?.outcome ?? null,
      at: isoOrNull(wn?.end ?? wn?.start),
      command: wn?.run?.command ? clipText(wn.run.command, 260) : null,
      files: stepTouches,
    };
  });

  const redactTableProfile = (tp: NonNullable<ReturnType<SupportPorts['tableProfiles']['get']>>) => {
    if (!tp.columnStats) return tp;
    const redactedStats = Object.fromEntries(
      Object.entries(tp.columnStats).map(([col, st]) => [col, {
        name: st.name, validCount: st.validCount, missingCount: st.missingCount,
        nonFiniteCount: st.nonFiniteCount, numericCount: st.numericCount,
        distinctNumericCount: st.distinctNumericCount, distinctCapped: st.distinctCapped,
        isConstant: st.constantValue !== null, zeroCount: st.zeroCount,
        posCount: st.posCount, negCount: st.negCount, exact: st.exact,
      }]),
    );
    return { ...tp, columnStats: redactedStats };
  };

  const subsetWarnings: DerivedSubsetWarning[] = [];
  const supportingFiles = [...sup.paths].map(p => {
    const art = this.layers.artifacts.get(p);
    const latest = this.latestArtifactNode(p, cutoff);
    const fileTouches = this.layers.touches.filter(t => t.path === p && (cutoff === Infinity || t.at <= cutoff));
    const makers = fileTouches.filter(t => t.makes).map(t => ({ stepId: t.work, verb: t.verb, basis: t.basis, at: isoOrNull(t.at) }));
    const readers = fileTouches.filter(t => !t.makes).map(t => ({ stepId: t.work, verb: t.verb, basis: t.basis, at: isoOrNull(t.at) }));
    const rawTableProfile = this.tableProfiles.get(p) ?? null;
    const tableProfile = rawTableProfile ? redactTableProfile(rawTableProfile) : null;
    const workbookProfile = this.workbookProfiles.get(p) ?? null;
    const subsetWarning = makers.length > 0 ? this.subsetWarningFor(p, cutoff) : null;
    if (subsetWarning) subsetWarnings.push(subsetWarning);
    const pathFigures = visibleFigures
      .filter(f => f.path === p)
      .map(f => ({
        revision: f.revision, occurrenceId: f.occurrenceId, kind: f.kind, cellId: f.cellId ?? null,
        page: f.page, retained: f.retained, createdAt: f.createdAt,
        ...(f.enrichedAt ? { enrichedAt: f.enrichedAt } : {}),
        ...(f.evidence ? { evidence: f.evidence } : {}),
        sources: f.summary?.sources ?? [],
      }));
    return {
      path: p, category: art?.category ?? null, exists: art?.exists ?? false,
      resourceUri: resourceUri(latest?.resource),
      ...(tableProfile ? { tableProfile } : {}),
      ...(workbookProfile ? { workbookProfile } : {}),
      ...(subsetWarning ? { subsetWarning } : {}),
      ...(pathFigures.length ? { figureRevisions: pathFigures } : {}),
      makers: makers.slice(-12), readers: readers.slice(-12),
    };
  });

  const figureSupport = targetFigure ? buildFigureSupport(this, targetFigure, cutoff) : null;
  const impact = (cleanTargetPath || inputResource) ? buildImpact(this, visibleFigures, cleanTargetPath, inputResource) : null;
  const claimFigureMatches = claim
    ? visibleFigures
      .map(f => {
        const match = classifyFigureClaimMatch(claim, f);
        return match ? { revision: f.revision, path: f.path ?? null, ...match } : null;
      })
      .filter((x): x is { revision: string; path: string | null } & FigureClaimMatch => !!x)
    : [];

  const relatedClaims = cleanTargetPath
    ? this.layers.claims.filter(c => c.paths.includes(cleanTargetPath) ||
      c.consistency?.inputs.includes(cleanTargetPath)).map(c => this.claimSummary(c))
    : claim
      ? [this.claimSummary(claim)]
      : [];

  const nextCursor = this.encodeCursor(offset + limit, allWorkIds.length, `support:${claimId ?? ''}:${cleanTargetPath ?? ''}:${figureRevision ?? ''}`);
  const claimReport = claim ? this.claimSummary(claim) : null;
  const staticLineage: Array<{ script: string; language: AstScriptLanguage; reads: string[]; writes: string[]; basis: 'declared'; source: 'script-ast' }> = [];
  if (this.scriptAst.size > 0 && uniqueSeeds.length > 0) {
    const frontier = [...uniqueSeeds];
    const visitedPaths = new Set<string>(uniqueSeeds);
    const addedScripts = new Set<string>();
    while (frontier.length > 0 && staticLineage.length < 16) {
      const current = frontier.shift()!;
      for (const [scriptPath, ast] of this.scriptAst) {
        if (addedScripts.has(scriptPath)) continue;
        if (ast.staticWrites.includes(current) || scriptPath === current) {
          addedScripts.add(scriptPath);
          staticLineage.push({
            script: scriptPath, language: detectScriptLanguage(scriptPath)!,
            reads: [...ast.staticReads], writes: [...ast.staticWrites],
            basis: 'declared', source: 'script-ast',
          });
          for (const r of ast.staticReads) {
            if (!visitedPaths.has(r)) { visitedPaths.add(r); frontier.push(r); }
          }
        }
      }
    }
  }
  const staticLinkedPaths = new Set<string>(staticLineage.flatMap(s => [s.script, ...s.reads, ...s.writes]));
  const unlinkedInputData = this.rawInputDataFiles().filter(p => !sup.paths.has(p) && !staticLinkedPaths.has(p));
  const summarizedUnlinked = summarizeInputDataList(unlinkedInputData, 6);

  const topo: string[] = [
    `[WorkGraph Support] target=${figureRevision ?? claimId ?? cleanTargetPath ?? inputResource?.id ?? '(none)'} seeds=[${uniqueSeeds.join(', ')}] steps=${allWorkIds.length} files=${supportingFiles.length} unrecorded=[${sup.open.join(', ')}]`,
  ];
  if (figureSupport) {
    topo.push(`  figure ${figureSupport.revision} (${figureSupport.kind}, cell=${figureSupport.cellId ?? 'external'}, path=${figureSupport.path ?? 'inline'}, retained=${figureSupport.retained})`);
    if (figureSupport.producerStep) topo.push(`  produced by ${figureSupport.producerStep.stepId} "${figureSupport.producerStep.title}"`);
  }
  if (impact?.dependentFigures.length) {
    topo.push(`  impact: ${impact.dependentFigures.length} dependent figure revision(s), ${impact.affectedClaims.explicitCitations.length} explicit claim citation(s), ${impact.affectedClaims.pathMentions.length} path mention lead(s)`);
  }
  if (claimReport) {
    topo.push(`  claim ${claimReport.id} (${claimReport.kind}, ground=${claimReport.ground}, stale=${claimReport.stale}): "${clipText(claimReport.text, 120)}"`);
    for (const sf of claimReport.staleFiles) {
      topo.push(`  ⚠ stale file ${sf.path}: ${sf.reason}${sf.changedByStep ? ` by ${sf.changedByStep.stepId} ("${sf.changedByStep.title}")` : ''}`);
    }
  }
  for (const c of relatedClaims.filter(c => c.consistency).slice(0, 6)) {
    const check = c.consistency!;
    const fields = check.fields.filter(f => f.status === 'conflict').map(f => f.field);
    if (check.declarations.some(d => d.report === 'conflict' || d.table === 'conflict')) fields.push('declaration');
    topo.push('  Finding ' + check.status + ' · ' + clipText(c.id, 100) + (fields.length ? ' · ' + fields.join(', ') : ''));
  }
  for (const sl of staticLineage.slice(0, 6)) {
    topo.push(`  ◇ static script ${sl.script} (declared AST, unobserved): [${sl.reads.join(', ')}] -> [${sl.writes.join(', ')}]`);
  }
  for (const sw of subsetWarnings.slice(0, 3)) {
    const keyPart = sw.keyColumn && sw.derivedKeys && sw.parentKeys ? `, ${sw.keyColumn}: ${sw.derivedKeys}/${sw.parentKeys}` : '';
    topo.push(`  ⚠ scope-subset: ${sw.derivedPath} has ${sw.derivedRows} rows (${sw.retentionPct}% of upstream ${sw.parentPath} ${sw.parentRows} rows${keyPart}) — stale=false verifies byte integrity only, NOT full-cohort coverage.`);
  }
  if (summarizedUnlinked.length) {
    topo.push(`  ℹ scope: stale=false checks byte hashes only; workspace input data outside this lineage: [${summarizedUnlinked.join(', ')}]`);
  }
  for (const s of pagedSteps) {
    const made = s.files.filter(f => f.makes).map(f => `${f.path}(${f.verb}:${f.basis})`).join(', ');
    const used = s.files.filter(f => !f.makes).map(f => `${f.path}(${f.verb}:${f.basis})`).join(', ');
    topo.push(`  ├─ ${s.id} "${s.title}"${made ? ` => [${made}]` : ''}${used ? ` <= [${used}]` : ''}`);
  }

  return {
    mode: 'support',
    revision: this.revision,
    found: Boolean(claim || figureSupport || impact?.dependentFigures.length || staticLineage.length > 0 || (cleanTargetPath && (this.layers.artifacts.has(cleanTargetPath) || sup.work.size > 0 || relatedClaims.length > 0))),
    claim: claimReport,
    ...(figureSupport ? { figureSupport } : {}),
    ...(figureLookup.matchBasis === 'candidate' && figureRevision ? { figureMatchDiagnostic: { requested: figureRevision, matchBasis: 'candidate', reason: figureLookup.reason } } : {}),
    ...(claimFigureMatches.length ? { claimFigureMatches } : {}),
    ...(impact ? { impact } : {}),
    relatedClaims,
    seedPaths: uniqueSeeds,
    supportingFiles,
    supportingSteps: pagedSteps,
    totalSupportingSteps: allWorkIds.length,
    unrecordedInputs: sup.open,
    ...(staticLineage.length ? { staticLineage } : {}),
    ...(subsetWarnings.length ? { subsetWarnings } : {}),
    ...(unlinkedInputData.length ? { unlinkedInputData: unlinkedInputData.slice(0, 24), unlinkedInputSummary: summarizedUnlinked } : {}),
    truncated: nextCursor !== null,
    nextCursor,
    topology: topo.join('\n'),
  };
}
