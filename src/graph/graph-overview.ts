import type { HotWorkGraphPorts } from './hot-graph.js';
import { clipText } from './graph-format.js';
import { type WorkNode, lineFiles, talksOf, flows } from '../work-layers.js';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import { formatCompactPathsLine } from '../project-paths.js';
import { formatPerspectiveDigestLines } from '../perspective.js';
import { buildImpactTriage, compactImpactTriage, type CompactTriageOptions, type ImpactTriageReport } from './triage.js';

export function readOverview(this: Pick<HotWorkGraphPorts,
    'claimSummary' | 'compactPaths' | 'decodeCursor' | 'encodeCursor' | 'filesTruncated'
    | 'layers' | 'notesTotalLines' | 'openNotes' | 'pendingOperations' | 'perspective'
    | 'projectName' | 'revision' | 'summarizeWorkbookManifest' | 'truncatedDirs'>, limit: number, cursor: string | undefined, cutoff: number, explicitLimit = false): Record<string, unknown> {
  const OVERVIEW_MAX_BYTES = 4096;
  const root = this.layers.nodes.get(this.layers.root)!;
  const allLines = root.children
    .map(id => this.layers.nodes.get(id)!)
    .filter(l => l && (cutoff === Infinity || l.start <= cutoff));
  // Order running & most-recent work lines first so bounded page-1 overviews never drop active/recent stages.
  const orderedLines = [...allLines].sort(
    (a, b) => Number(b.running) - Number(a.running) || b.end - a.end || b.start - a.start,
  );

  const claimSummaries = this.layers.claims
    .filter(c => cutoff === Infinity || (c.substantiveAt ?? c.trace?.written?.at ?? 0) <= cutoff)
    .map(c => this.claimSummary(c));
  const fullTriage: ImpactTriageReport = cutoff === Infinity && this.perspective.impactTriage
    ? this.perspective.impactTriage
    : buildImpactTriage({
        layers: this.layers,
        claims: claimSummaries,
        openNotes: this.openNotes,
        partialPropagationRisks: this.perspective.legibility.partialPropagationRisks,
      });
  const staleClaimsAll = claimSummaries.filter(c => c.stale);
  const conflicts = claimSummaries.filter(c => c.consistency?.status === 'conflict');
  const unknown = claimSummaries.filter(c => c.consistency?.status === 'unknown');

  const openTodosAll: Array<{ lineId: string; text: string }> = [];
  for (const l of allLines) {
    for (const s of l.section?.statements ?? []) {
      if (s.kind === 'todo' && !s.done) {
        openTodosAll.push({ lineId: l.id, text: clipText(s.text, 100) });
      }
    }
  }

  const offset = this.decodeCursor(cursor, 'overview');
  const buildLine = (l: WorkNode) => {
    const lf = lineFiles(this.layers, l.id);
    const lClaims = claimSummaries.filter(c => c.lineId === l.id);
    const talks = talksOf(this.layers, l.id);
    const recentMade = lf.made.slice(-4).map(f => f.path);
    const latestFigure = [...lf.made].reverse().find(f => /\.(png|jpe?g|svg|pdf)$/i.test(f.path))?.path ?? null;
    const notesLines = l.section
      ? [l.section.line + 1, (l.section.endLine ?? l.section.line) + 1] as const
      : null;
    const subagentTalks = l.children.filter(cid => this.layers.nodes.get(cid)?.subagent).length;
    return {
      id: l.id,
      title: clipText(l.title, 72),
      ...(l.quiet ? { quiet: true } : {}),
      ...(l.running ? { running: true } : {}),
      ...(l.person ? { person: true } : {}),
      ...(l.terminal ? { terminal: true } : {}),
      steps: l.steps,
      ...(l.failed > 0 ? { failed: l.failed } : {}),
      talks: talks.length,
      ...(subagentTalks > 0 ? { subagentTalks } : {}),
      usedCount: lf.used.length,
      madeCount: lf.made.length,
      ...(recentMade.length ? { madeFiles: recentMade } : {}),
      claimCount: lClaims.length,
      staleClaimCount: lClaims.filter(c => c.stale).length,
      ...(notesLines ? { notesLines } : {}),
      ...(latestFigure ? { latestFigure } : {}),
    };
  };

  const allFlows = flows(this.layers);
  const rankedOpenNotes = [...this.openNotes].sort(
    (a, b) => Number(b.handedOff) - Number(a.handedOff) || Number(b.unread) - Number(a.unread),
  );
  const counts = {
    lines: allLines.filter(l => !l.quiet).length,
    quietLines: allLines.filter(l => l.quiet).length,
    talks: new Set(allLines.flatMap(l => l.conversations ?? [])).size,
    asks: [...this.layers.nodes.values()].filter(n => n.level === 'ask').length,
    activities: [...this.layers.nodes.values()].filter(n => n.level === 'activity').length,
    steps: root.steps,
    files: this.layers.artifacts.size,
    claims: claimSummaries.length,
    staleClaims: staleClaimsAll.length,
    ...(conflicts.length ? { conflictingClaims: conflicts.length } : {}),
    ...(unknown.length ? { uncheckedClaims: unknown.length } : {}),
    ...(rankedOpenNotes.length ? { openNotes: rankedOpenNotes.length } : {}),
    ...(this.pendingOperations.length ? { pendingOperations: this.pendingOperations.length } : {}),
  };

  const makeStaleItems = (maxItems: number, previewChars: number) =>
    staleClaimsAll.slice(0, maxItems).map(sc => ({
      id: sc.id,
      lineId: sc.lineId,
      kind: sc.kind,
      preview: clipText(sc.text, previewChars),
      stalePaths: sc.staleFiles.slice(0, 3).map(sf => sf.path),
    }));

  const buildPayload = (
    linesSlice: ReturnType<typeof buildLine>[],
    maxFlows: number,
    maxTodos: number,
    maxStale: number,
    stalePreviewChars: number,
    includeMadeInTopo: boolean,
    maxOpenNotes = 3,
    notePreviewChars = 180,
    triageOpts: CompactTriageOptions = { maxPerBucket: { conflicts: 4, affected: 4, incomplete: 3, intact: 3 }, maxTransitionChars: 88, maxPaths: 2 },
  ) => {
    const paths = this.compactPaths();
    const staleItems = makeStaleItems(maxStale, stalePreviewChars);
    const impactTriage = compactImpactTriage(fullTriage, triageOpts);
    const compactNotes = rankedOpenNotes.slice(0, maxOpenNotes).map(n => ({
      annotationId: n.annotationId,
      handedOff: n.handedOff,
      ...(typeof n.handoffEpoch === 'number' ? { handoffEpoch: n.handoffEpoch } : {}),
      ...(n.handoffTarget ? { handoffTarget: n.handoffTarget } : {}),
      ...(n.stance ? { stance: n.stance } : {}),
      ...(n.suggestedStance ? { suggestedStance: n.suggestedStance } : {}),
      ...(n.intent ? { intent: n.intent } : {}),
      ...(n.claim ? { claim: { principal: n.claim.principal, ...(n.claim.label ? { label: n.claim.label } : {}), expiresAt: n.claim.expiresAt } } : {}),
      unread: n.unread,
      anchorSummary: clipText(n.anchorSummary, 96),
      ...(n.path ? { path: n.path } : {}),
      ...(n.locus ? { locus: n.locus } : {}),
      ...(n.resource ? { resource: n.resource } : {}),
      ...(typeof n.version === 'number' ? { version: n.version } : {}),
      ...(n.replyTo ? { replyTo: n.replyTo } : {}),
      preview: clipText(redactSecrets(n.preview), notePreviewChars),
    }));
    const compactFlows = allFlows.slice(0, maxFlows).map(fl => ({
      from: fl.from,
      to: fl.to,
      paths: fl.paths.slice(0, 3),
      ...(fl.paths.length > 3 ? { more: fl.paths.length - 3 } : {}),
    }));
    const openTodos = openTodosAll.slice(0, maxTodos);
    const notesIndex = this.notesTotalLines > 0
      ? {
          path: 'project-notes.md',
          totalLines: this.notesTotalLines,
          tailOffset: Math.max(1, this.notesTotalLines - 25),
        }
      : undefined;
    const topoLines: string[] = [
      `[WorkGraph Overview] project=${this.projectName} rev=${this.revision} lines=${counts.lines}${counts.quietLines ? `+${counts.quietLines}q` : ''} steps=${counts.steps} files=${counts.files}${this.filesTruncated ? '+' : ''} claims=${counts.claims} stale=${counts.staleClaims}${rankedOpenNotes.length ? ` notes=${rankedOpenNotes.length}` : ''}`,
    ];
    const tc = impactTriage.counts;
    if (tc.conflicts + tc.affected + tc.incomplete + tc.intact > 0) {
      topoLines.push(`Triage: conflicts=${tc.conflicts} affected=${tc.affected} incomplete=${tc.incomplete} intact=${tc.intact}`);
    }
    if (this.filesTruncated) {
      const dirsPart = this.truncatedDirs.length ? ` (${this.truncatedDirs.slice(0, 6).join(', ')})` : '';
      topoLines.push(`ℹ walk-truncated: file scan hit cap${dirsPart}; add bulk data folders to .rhoignore or .gitignore.`);
    }
    if (paths && (paths.kind === 'managed-workspace' || (paths.sources?.length ?? 0) > 0)) {
      topoLines.push(formatCompactPathsLine({
        root: paths.root,
        workspace: paths.kind === 'managed-workspace',
        sources: paths.sources,
      }));
    }
    if (notesIndex && notesIndex.totalLines > 0) {
      topoLines.push(`Notes: project-notes.md (${notesIndex.totalLines}L; tail Read offset=${notesIndex.tailOffset})`);
    }
    for (const op of this.pendingOperations.slice(0, 3)) {
      topoLines.push(`⚠ EXECUTION ${op.operationId} [status=${op.execution}, action=${op.action}]: inspect via action.lookup; preserve "${op.execution}", never replay.`);
    }
    for (const n of compactNotes) {
      const stanceTag = n.stance ? `,STANCE=${n.stance}` : n.suggestedStance ? `,HINT=${n.suggestedStance}` : '';
      const intentTag = n.intent ? `,INTENT="${clipText(n.intent, 36)}"` : '';
      const baseFlags = [
        ...(n.handedOff ? ['HANDED-OFF'] : []),
        ...(n.unread ? ['UNREAD'] : []),
      ].join(',');
      const metaTail = stanceTag + intentTag;
      const tag = (baseFlags || metaTail) ? `[${baseFlags}${baseFlags && metaTail ? metaTail : metaTail.replace(/^,/, '')}] ` : '';
      topoLines.push(`★ note:${n.annotationId} ${tag}(${clipText(n.anchorSummary, 64)}): "${clipText(n.preview, 96)}"`);
    }
    for (const pLine of formatPerspectiveDigestLines(this.perspective, rankedOpenNotes)) {
      if (pLine.startsWith('VIEW_DRIFT:') || pLine.startsWith('PARTIAL_PROPAGATION:') || pLine.startsWith('PERSON_VIEW:')) {
        topoLines.push(`👁 ${clipText(pLine, 140)}`);
      }
    }
    for (const l of linesSlice.slice(0, 12)) {
      const status = l.running ? ' [RUNNING]' : l.staleClaimCount > 0 ? ` [STALE:${l.staleClaimCount}]` : l.quiet ? ' [quiet]' : '';
      const rangeSuffix = l.notesLines ? ` [L${l.notesLines[0]}-${l.notesLines[1]}]` : '';
      const madeSuffix = includeMadeInTopo && l.madeFiles?.length
        ? ` => ${l.madeFiles.slice(0, 2).join(', ')}${l.madeCount > 2 ? ` (+${l.madeCount - 2})` : ''}`
        : '';
      topoLines.push(`├─ ${l.id}${rangeSuffix} "${clipText(l.title, 48)}"${status} (${l.steps}s, m:${l.madeCount}, c:${l.claimCount})${madeSuffix}`);
    }
    if (linesSlice.length > 12) topoLines.push(`└─ ... +${linesSlice.length - 12} more in page`);
    for (const fl of compactFlows.slice(0, 4)) {
      topoLines.push(`⇢ ${fl.from} -> ${fl.to} [${fl.paths.slice(0, 2).join(', ')}]`);
    }
    const recentClaims = includeMadeInTopo && staleClaimsAll.length === 0 && claimSummaries.length > 0
      ? claimSummaries.slice(0, 3).map(cs => ({ id: cs.id, kind: cs.kind, preview: clipText(cs.text, 80) }))
      : undefined;
    for (const c of [...conflicts, ...unknown].slice(0, 2)) {
      topoLines.push('Finding ' + c.consistency!.status + ' · ' + clipText(c.id, 100));
    }
    for (const sc of staleItems.slice(0, maxStale)) {
      topoLines.push(`⚠ ${sc.id}: "${clipText(sc.preview, 64)}" <= ${sc.stalePaths.join(', ')}`);
    }
    const wbManifest = this.summarizeWorkbookManifest(6);
    if (wbManifest) {
      topoLines.push(`  📚 ${clipText(wbManifest.sampleLine, 180)}`);
    }
    const nextCursor = this.encodeCursor(offset + linesSlice.length, orderedLines.length, 'overview');
    const hasPerspectiveAlert = this.perspective.person.connected
      || this.perspective.legibility.viewDrift.length > 0
      || this.perspective.legibility.partialPropagationRisks.length > 0
      || (this.perspective.legibility.protectedAnchorModified?.length ?? 0) > 0;
    const compactPerspective = hasPerspectiveAlert && includeMadeInTopo
      ? {
          person: {
            connected: this.perspective.person.connected,
            page: this.perspective.person.page,
            visiblePanes: this.perspective.person.visiblePanes.slice(0, 4).map(p => ({ id: p.id, component: p.component, ...(p.path ? { path: p.path } : {}), ...(p.title ? { title: p.title } : {}) })),
            ...(this.perspective.person.unseenOutputs.length ? { unseenOutputs: this.perspective.person.unseenOutputs.slice(0, 4) } : {}),
          },
          ...(this.perspective.legibility.viewDrift.length ? { viewDrift: this.perspective.legibility.viewDrift.slice(0, 2) } : {}),
          ...(this.perspective.legibility.partialPropagationRisks.length ? { partialPropagationRisks: this.perspective.legibility.partialPropagationRisks.slice(0, 2) } : {}),
          ...(this.perspective.legibility.protectedAnchorModified?.length ? { protectedAnchorModified: this.perspective.legibility.protectedAnchorModified.slice(0, 4) } : {}),
        }
      : undefined;
    return {
      mode: 'overview',
      revision: this.revision,
      ...(paths ? { paths } : {}),
      ...(notesIndex ? { notesIndex } : {}),
      counts,
      impactTriage,
      ...(this.pendingOperations.length ? { pendingOperations: this.pendingOperations.slice(0, 4) } : {}),
      ...(compactNotes.length ? { openNotes: compactNotes } : {}),
      ...(compactPerspective ? { perspective: compactPerspective } : {}),
      ...(wbManifest ? { workbookManifest: wbManifest } : {}),
      lines: linesSlice,
      flows: compactFlows,
      staleClaims: {
        total: staleClaimsAll.length,
        shown: staleItems.length,
        items: staleItems,
      },
      ...(recentClaims?.length ? { recentClaims } : {}),
      openTodos,
      ...(openTodosAll.length > openTodos.length ? { totalOpenTodos: openTodosAll.length } : {}),
      totalLines: orderedLines.length,
      truncated: nextCursor !== null,
      ...(this.filesTruncated ? { filesTruncated: true, truncatedDirs: [...this.truncatedDirs] } : {}),
      nextCursor,
      topology: topoLines.join('\n'),
    };
  };

  const candidateLines = orderedLines.slice(offset, offset + limit).map(buildLine);
  const triageTier0: CompactTriageOptions = { maxPerBucket: { conflicts: 4, affected: 4, incomplete: 3, intact: 3 }, maxTransitionChars: 88, maxPaths: 2 };
  const triageTier1: CompactTriageOptions = { maxPerBucket: { conflicts: 3, affected: 3, incomplete: 2, intact: 2 }, maxTransitionChars: 64, maxPaths: 2 };
  const triageTier2: CompactTriageOptions = { maxPerBucket: { conflicts: 2, affected: 2, incomplete: 1, intact: 1 }, maxTransitionChars: 48, maxPaths: 1 };
  const triageTier3: CompactTriageOptions = { maxPerBucket: { conflicts: 1, affected: 1, incomplete: 1, intact: 0 }, maxTransitionChars: 36, maxPaths: 1 };
  const triageCountsOnly: CompactTriageOptions = { maxPerBucket: 0, maxTransitionChars: 0, maxPaths: 0 };

  let payload = buildPayload(candidateLines, 6, 8, 5, 96, true, 3, 180, triageTier0);
  if (!explicitLimit && Buffer.byteLength(JSON.stringify(payload)) > OVERVIEW_MAX_BYTES) {
    // Tighten secondary sections first so all active work lines still fit on page 1 when possible.
    payload = buildPayload(candidateLines, 4, 5, 5, 64, false, 2, 120, triageTier1);
    if (Buffer.byteLength(JSON.stringify(payload)) > OVERVIEW_MAX_BYTES) {
      payload = buildPayload(candidateLines, 2, 3, 5, 48, false, 1, 96, triageTier2);
    }
    if (Buffer.byteLength(JSON.stringify(payload)) > OVERVIEW_MAX_BYTES && candidateLines.length > 1) {
      let lo = 1, hi = candidateLines.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        const trial = buildPayload(candidateLines.slice(0, mid), 2, 3, 5, 48, false, 1, 96, triageTier2);
        if (Buffer.byteLength(JSON.stringify(trial)) <= OVERVIEW_MAX_BYTES) lo = mid;
        else hi = mid - 1;
      }
      payload = buildPayload(candidateLines.slice(0, lo), 2, 3, 5, 48, false, 1, 96, triageTier2);
    }
    if (Buffer.byteLength(JSON.stringify(payload)) > OVERVIEW_MAX_BYTES) {
      const keptLines = (payload.lines as ReturnType<typeof buildLine>[]).slice(0, 1);
      payload = buildPayload(keptLines, 1, 2, 5, 40, false, 1, 64, triageTier3);
      if (Buffer.byteLength(JSON.stringify(payload)) > OVERVIEW_MAX_BYTES) {
        payload = buildPayload(keptLines, 0, 1, 5, 32, false, 0, 48, triageCountsOnly);
      }
    }
  }
  return payload;
}
