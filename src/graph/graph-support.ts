import type { HotWorkGraphPorts } from './hot-graph.js';
import type { FigureIndexEntry } from '@rho-workspace/plugin-figures';
import { isNotes, support } from '../work-layers.js';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import { isoOrNull, clipText, resourceUri, summarizeInputDataList } from './graph-format.js';
import type { DerivedSubsetWarning } from './graph-read-types.js';
import { type AstScriptLanguage, detectScriptLanguage } from './ast-lineage.js';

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
    const matchesKey = wn.key === cellId || wn.turn?.endsWith('/' + cellId) || wn.id.includes(cellId) || recCellId === cellId;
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
  const targetFigure = figureRevision ? visibleFigures.find(f => f.revision === figureRevision) ?? null : null;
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
      id: wid,
      level: wn?.level ?? 'step',
      title: redactSecrets(wn?.title ?? wid),
      lineId: this.lineOfNode(wid),
      conversationId: wn?.conversationId ?? null,
      action: wn?.action ?? null,
      outcome: wn?.outcome ?? null,
      at: isoOrNull(wn?.end ?? wn?.start),
      command: wn?.run?.command ? clipText(wn.run.command, 260) : null,
      files: stepTouches,
    };
  });

  const subsetWarnings: DerivedSubsetWarning[] = [];
  const supportingFiles = [...sup.paths].map(p => {
    const art = this.layers.artifacts.get(p);
    const latest = this.latestArtifactNode(p, cutoff);
    const fileTouches = this.layers.touches.filter(t => t.path === p && (cutoff === Infinity || t.at <= cutoff));
    const makers = fileTouches.filter(t => t.makes).map(t => ({ stepId: t.work, verb: t.verb, basis: t.basis, at: isoOrNull(t.at) }));
    const readers = fileTouches.filter(t => !t.makes).map(t => ({ stepId: t.work, verb: t.verb, basis: t.basis, at: isoOrNull(t.at) }));
    const tableProfile = this.tableProfiles.get(p) ?? null;
    const workbookProfile = this.workbookProfiles.get(p) ?? null;
    const subsetWarning = makers.length > 0 ? this.subsetWarningFor(p, cutoff) : null;
    if (subsetWarning) subsetWarnings.push(subsetWarning);
    const pathFigures = visibleFigures
      .filter(f => f.path === p)
      .map(f => ({
        revision: f.revision,
        occurrenceId: f.occurrenceId,
        kind: f.kind,
        cellId: f.cellId ?? null,
        page: f.page,
        retained: f.retained,
        createdAt: f.createdAt,
        ...(f.enrichedAt ? { enrichedAt: f.enrichedAt } : {}),
        ...(f.evidence ? { evidence: f.evidence } : {}),
        sources: f.summary?.sources ?? [],
      }));
    return {
      path: p,
      category: art?.category ?? null,
      exists: art?.exists ?? false,
      resourceUri: resourceUri(latest?.resource),
      ...(tableProfile ? { tableProfile } : {}),
      ...(workbookProfile ? { workbookProfile } : {}),
      ...(subsetWarning ? { subsetWarning } : {}),
      ...(pathFigures.length ? { figureRevisions: pathFigures } : {}),
      makers: makers.slice(-12),
      readers: readers.slice(-12),
    };
  });

  // Exact figure revision provenance (Traversal 1: from a figure to its producing step, inputs and citations).
  const figureSupport = targetFigure ? (() => {
    const producerStep = producerStepForCell(this.layers, this.lineOfNode, targetFigure.cellId, cutoff);
    const explicitClaims = this.layers.claims
      .filter(c => c.text.includes(targetFigure.revision) || (targetFigure.occurrenceId && c.text.includes(targetFigure.occurrenceId)))
      .map(c => this.claimSummary(c));
    const pathMentionClaims = targetFigure.path
      ? this.layers.claims
        .filter(c => c.paths.includes(targetFigure.path!) && !explicitClaims.some(e => e.id === c.id))
        .map(c => this.claimSummary(c))
      : [];
    const citedAnnotations = this.openNotes
      .filter(n => n.anchorKind === 'figure' && (
        n.figureRevision
          ? n.figureRevision === targetFigure.revision
          : (n.path === targetFigure.path || n.anchorSummary.includes(targetFigure.revision))
      ))
      .map(n => ({
        annotationId: n.annotationId,
        path: n.path,
        locus: n.locus,
        ...(n.figureRevision ? { figureRevision: n.figureRevision } : {}),
        anchorSummary: n.anchorSummary,
      }));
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
    };
  })() : null;

  // Reverse change-impact analysis (Traversal 3: from a changed input resource or path to dependent
  // figure revisions, annotations, explicit citations and path-only claim leads).
  const impact = (cleanTargetPath || inputResource) ? (() => {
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
        revision: f.revision,
        occurrenceId: f.occurrenceId,
        path: f.path ?? null,
        cellId: f.cellId ?? null,
        page: f.page,
        createdAt: f.createdAt,
        boundResource,
        matchesInputVersion,
        basis,
      };
    });
    const explicitClaims: ReturnType<HotWorkGraphPorts['claimSummary']>[] = [];
    const pathMentionClaims: ReturnType<HotWorkGraphPorts['claimSummary']>[] = [];
    for (const c of this.layers.claims) {
      const citesRevision = [...depRevisions].some(rev => c.text.includes(rev));
      const citesResourceVersion = Boolean(inputResource && c.text.includes(inputResource.version.slice(0, 8)));
      if (citesRevision || citesResourceVersion) {
        explicitClaims.push(this.claimSummary(c));
      } else if ((cleanTargetPath && c.paths.includes(cleanTargetPath)) || [...depPaths].some(dp => c.paths.includes(dp))) {
        pathMentionClaims.push(this.claimSummary(c));
      }
    }
    const affectedAnnotations = this.openNotes
      .filter(n => {
        if (n.anchorKind === 'figure' && n.figureRevision) return depRevisions.has(n.figureRevision);
        if (n.path && (n.path === cleanTargetPath || depPaths.has(n.path))) return true;
        if (inputResource && n.resource?.id === inputResource.id) return true;
        return false;
      })
      .map(n => ({
        annotationId: n.annotationId,
        anchorKind: n.anchorKind,
        path: n.path,
        resource: n.resource,
        ...(n.figureRevision ? { figureRevision: n.figureRevision } : {}),
        anchorSummary: n.anchorSummary,
      }));
    return {
      ...(cleanTargetPath ? { inputPath: cleanTargetPath } : {}),
      ...(inputResource ? { inputResource } : {}),
      dependentFigures,
      affectedAnnotations,
      affectedClaims: {
        explicitCitations: explicitClaims,
        pathMentions: pathMentionClaims,
      },
    };
  })() : null;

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
            script: scriptPath,
            language: detectScriptLanguage(scriptPath)!,
            reads: [...ast.staticReads],
            writes: [...ast.staticWrites],
            basis: 'declared',
            source: 'script-ast',
          });
          for (const r of ast.staticReads) {
            if (!visitedPaths.has(r)) {
              visitedPaths.add(r);
              frontier.push(r);
            }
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
    if (check.declarations.some(d => d.report === 'conflict' || d.table === 'conflict')) fields.push('filter declaration');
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
