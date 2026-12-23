import type { HotWorkGraphPorts } from './hot-graph.js';
import { isNotes, support } from '../work-layers.js';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import { isoOrNull, clipText, resourceUri, summarizeInputDataList } from './graph-format.js';
import type { DerivedSubsetWarning } from './graph-read-types.js';
import { type AstScriptLanguage, detectScriptLanguage } from './ast-lineage.js';

export function readSupport(this: HotWorkGraphPorts,
  claimId: string | undefined,
  targetPath: string | undefined,
  limit: number,
  cursor: string | undefined,
  cutoff: number,
): Record<string, unknown> {
  const claim = claimId ? this.layers.claims.find(c => c.id === claimId) ?? null : null;
  const seedPaths = [
    ...(claim ? claim.paths : []),
    ...(targetPath ? [targetPath.replace(/^\.\//, '')] : []),
  ];
  const uniqueSeeds = [...new Set(seedPaths)].filter(p => !isNotes(p));
  const sup = support(this.layers, uniqueSeeds, cutoff);

  const allWorkIds = [...sup.work].sort((a, b) => {
    const na = this.layers.nodes.get(a), nb = this.layers.nodes.get(b);
    return (na?.start ?? 0) - (nb?.start ?? 0);
  });
  const offset = this.decodeCursor(cursor, `support:${claimId ?? ''}:${targetPath ?? ''}`);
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
    return {
      path: p,
      category: art?.category ?? null,
      exists: art?.exists ?? false,
      resourceUri: resourceUri(latest?.resource),
      ...(tableProfile ? { tableProfile } : {}),
      ...(workbookProfile ? { workbookProfile } : {}),
      ...(subsetWarning ? { subsetWarning } : {}),
      makers: makers.slice(-12),
      readers: readers.slice(-12),
    };
  });

  const relatedClaims = targetPath
    ? this.layers.claims.filter(c => c.paths.includes(targetPath.replace(/^\.\//, '')) ||
      c.consistency?.inputs.includes(targetPath.replace(/^\.\//, ''))).map(c => this.claimSummary(c))
    : claim
      ? [this.claimSummary(claim)]
      : [];

  const nextCursor = this.encodeCursor(offset + limit, allWorkIds.length, `support:${claimId ?? ''}:${targetPath ?? ''}`);
  const claimReport = claim ? this.claimSummary(claim) : null;
  // Collect declared static script-AST lineage upstream of seed paths (clearly marked `declared` /
  // unobserved so external Bash/Slurm/Nextflow runs still expose script-to-file provenance honestly).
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
  // Orthogonal scope coverage fact (separate from byte freshness `stale`): workspace raw input
  // data tables outside this claim/artifact's upstream `support()` closure.
  const unlinkedInputData = this.rawInputDataFiles().filter(p => !sup.paths.has(p) && !staticLinkedPaths.has(p));
  const summarizedUnlinked = summarizeInputDataList(unlinkedInputData, 6);

  const topo: string[] = [
    `[WorkGraph Support] target=${claimId ?? targetPath ?? '(none)'} seeds=[${uniqueSeeds.join(', ')}] steps=${allWorkIds.length} files=${supportingFiles.length} unrecorded=[${sup.open.join(', ')}]`,
  ];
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
    found: !!(claim || staticLineage.length > 0 || (targetPath && (this.layers.artifacts.has(targetPath.replace(/^\.\//, '')) || sup.work.size > 0 || relatedClaims.length > 0))),
    claim: claimReport,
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
