import type { HotWorkGraphPorts } from './hot-graph.js';
import { DEFAULT_DIGEST_TOKENS, estimateTokens, clipText, summarizeInputDataList } from './graph-format.js';
import type { OpenAnnotationSummary } from '@rho-workspace/plugin-annotations';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import { formatCompactPathsLine } from '../project-paths.js';
import { formatPerspectiveDigestLines } from '../perspective.js';
import type { DerivedSubsetWarning } from './graph-read-types.js';
import { type WorkNode, lineFiles, talksOf } from '../work-layers.js';

export function formatDigest(this: Pick<HotWorkGraphPorts,
    'claimSummary' | 'compactPaths' | 'filesTruncated' | 'hasExternalPipelineFiles' | 'lastAccessedAt'
    | 'layers' | 'notesTotalLines' | 'openNotes' | 'pendingOperations' | 'perspective'
    | 'projectName' | 'revision' | 'subsetWarningFor' | 'summarizeWorkbookManifest' | 'tableProfiles'
    | 'truncatedDirs' | 'unconsumedInputDataFiles'>,
  maxTokens = DEFAULT_DIGEST_TOKENS,
  openNotes: ReadonlyArray<OpenAnnotationSummary> = this.openNotes,
  preseededRefs?: Readonly<Record<string, string>>,
  issues: readonly string[] = [],
): string {
  this.lastAccessedAt = Date.now();
  const budget = Math.max(80, Math.min(1200, maxTokens));
  const root = this.layers.nodes.get(this.layers.root)!;
  const allLines = root.children.map(id => this.layers.nodes.get(id)!).filter(Boolean);
  const activeLines = allLines.filter(l => !l.quiet);
  const claimSummaries = this.layers.claims.map(c => this.claimSummary(c));
  const staleClaims = claimSummaries.filter(c => c.stale);

  const paths = this.compactPaths(6);
  const conflicts = claimSummaries.filter(c => c.consistency?.status === 'conflict').length;
  const unknown = claimSummaries.filter(c => c.consistency?.status === 'unknown').length;
  const checks = conflicts || unknown ? ', ' + conflicts + ' conflicts, ' + unknown + ' unchecked' : '';
  const rootAttr = paths ? ` root="${redactSecrets(paths.root)}"` : '';
  const kindAttr = paths?.kind === 'managed-workspace' ? ' kind="managed-workspace"' : '';
  const openTag = `<rho_work_state_digest project="${redactSecrets(this.projectName)}"${rootAttr}${kindAttr} revision="${this.revision}">`;
  const closeTag = '</rho_work_state_digest>';
  const pointer = openNotes.length > 0
    ? 'Tools: `rho_graph_read({ nodeId: "note:<id>" })` for full OPEN NOTES; `rho_call({ operation: "notes.append", ... })` (with `replies`) or `annotation.reply`.'
    : 'Tools: `rho_graph_read` (overview/node/support/search) before rerunning; `rho_call({ operation: "notes.append", ... })` for zero-read notes.';
  const notesPart = openNotes.length > 0 ? `, ${openNotes.length} open notes` : '';
  const opsPart = this.pendingOperations.length > 0 ? `, ${this.pendingOperations.length} pending ops` : '';
  const warnings = [...new Set(issues)];
  const partial = warnings.length ? 'Incomplete observation. ' +
    warnings.slice(0, 3).join(' ').slice(0, 320) + (warnings.length > 3 ? ' More sources unavailable.' : '') +
    ' Check the original records before rerunning work.\n' : '';
  const summaryHeader = partial + `Summary: ${activeLines.length} work lines (${root.steps} steps, ${this.layers.artifacts.size}${this.filesTruncated ? '+' : ''} files, ${claimSummaries.length} claims, ${staleClaims.length} stale${checks}${notesPart}${opsPart}).`;

  const selectedLines: string[] = [openTag, summaryHeader];
  const tryAppend = (line: string): boolean => {
    const candidate = [...selectedLines, line, pointer, closeTag].join('\n');
    if (estimateTokens(candidate) <= budget) {
      selectedLines.push(line);
      return true;
    }
    return false;
  };

  // Priority 0a0: Unconfirmed / unknown managed Core operations — surfaced cold from `.rho/rho/operations`
  // without waking any Host so Agents observe the original identity and never replay or override `unknown`.
  for (const op of this.pendingOperations.slice(0, 2)) {
    const stateTag = op.execution === 'unknown' ? 'status=unknown' : 'outcome=unconfirmed';
    const fullLine = `EXECUTION ${op.operationId} [${stateTag}, ${op.action}]: Call rho_call("action.lookup") & "resource.list" with { operationId: "${op.operationId}" }; report returned status (e.g. "unknown", never guess "active"/"failed") & NEVER replay.`;
    const compactLine = `EXECUTION ${op.operationId} [${stateTag}]: Call action.lookup & resource.list ({ operationId }); report returned status & NEVER replay.`;
    if (!tryAppend(fullLine)) tryAppend(compactLine);
  }

  // Priority 0a: Project path orientation whenever the project is a managed workspace or mounts external sources.
  if (paths && (paths.kind === 'managed-workspace' || (paths.sources?.length ?? 0) > 0)) {
    tryAppend(formatCompactPathsLine({
      root: paths.root,
      workspace: paths.kind === 'managed-workspace',
      sources: paths.sources,
    }));
  }

  // Priority 0a1: Honest file-walk truncation warning so large HPC projects never appear silently complete.
  if (this.filesTruncated) {
    const dirsPart = this.truncatedDirs.length ? `: ${this.truncatedDirs.slice(0, 4).join(', ')}` : '';
    tryAppend(`FILES: Project walk capped${dirsPart} — add bulk folders to .rhoignore/.gitignore.`);
  }

  // Priority 0b1: Bidirectional perspective & empathy signals (stance fast-path, live human focus,
  // Studio view drift, and AST partial-propagation risk) placed BEFORE greedy open-note expansion
  // so long note bodies never starve high-signal stance or partial-propagation alerts.
  for (const pLine of formatPerspectiveDigestLines(this.perspective, openNotes)) {
    tryAppend(pLine);
  }

  // Priority 0b: Open sticky notes (handed-off & unread first) with full relative path, bound
  // resource version, thread version, and adaptive preview length when token budget has room.
  const rankedNotes = [...openNotes].sort((a, b) => Number(b.handedOff) - Number(a.handedOff) || Number(b.unread) - Number(a.unread));
  const shownNotes = rankedNotes.slice(0, 3);
  const previewSteps = shownNotes.length === 1 ? [800, 600, 480, 380, 300, 260, 220, 140, 96] : [320, 240, 160, 110, 72];
  for (const note of shownNotes) {
    const stancePart = note.stance ? `,STANCE=${note.stance}` : note.suggestedStance ? `,HINT=${note.suggestedStance}` : '';
    const intentPart = note.intent ? `,INTENT="${clipText(redactSecrets(note.intent), 48)}"` : '';
    const baseFlags = [
      ...(note.handedOff ? ['HANDED-OFF'] : []),
      ...(note.unread ? ['UNREAD'] : []),
    ].join(',');
    const metaTail = stancePart + intentPart;
    const tag = (baseFlags || metaTail) ? `[${baseFlags}${baseFlags && metaTail ? metaTail : metaTail.replace(/^,/, '')}] ` : '';
    const resTag = note.resource ? `, res=${note.resource.id.slice(0, 8)}@${note.resource.version.slice(0, 8)}` : '';
    const vTag = typeof note.version === 'number' ? `, v=${note.version}` : '';
    const epochTag = note.handedOff && typeof note.handoffEpoch === 'number' ? `, epoch=${note.handoffEpoch}` : '';
    const targetTag = note.handedOff && note.handoffTarget?.label ? `, to=${clipText(note.handoffTarget.label, 36)}` : '';
    const claimTag = note.claim ? `, claimed=${note.claim.label || note.claim.principal}` : '';
    const anchor = `${clipText(note.anchorSummary, 96)}${resTag}${vTag}${epochTag}${targetTag}${claimTag}`;
    const cleanPreview = redactSecrets(note.preview);
    let appended = false;
    for (const maxChars of previewSteps) {
      if (tryAppend(`NOTE ${note.annotationId} ${tag}(${anchor}): "${clipText(cleanPreview, maxChars)}"`)) {
        appended = true;
        break;
      }
    }
    if (!appended) break;
    if (note.rowPreview) {
      tryAppend(`  Row (${note.annotationId}): {${clipText(note.rowPreview, 160)}}`);
    }
  }

  // Priority 0c: Zero-read atomic notes handoff pointer whenever project-notes.md exists,
  // eliminating O(K^2) full-file re-reads after digest injection.
  if (this.notesTotalLines > 0) {
    const sectionCount = allLines.filter(l => l.section).length;
    tryAppend(`Notes: project-notes.md (${this.notesTotalLines}L${sectionCount ? `, ${sectionCount} sections` : ''}) — use 1-step zero-read \`notes.append\` (do not full-read from line 1).`);
  }

  // Priority 1: Top 3 most recent active work lines with compact CSV/TSV table dimensions.
  const sortedActive = [...activeLines].sort((a, b) => b.end - a.end);
  const derivedSubsetAlerts: DerivedSubsetWarning[] = [];
  const seenSubsets = new Set<string>();
  const appendWorkLine = (l: WorkNode): boolean => {
    const lf = lineFiles(this.layers, l.id);
    const outputs = lf.made.slice(-3).map(f => {
      const tp = this.tableProfiles.get(f.path);
      const sw = tp ? this.subsetWarningFor(f.path) : null;
      if (sw && !seenSubsets.has(sw.derivedPath)) {
        seenSubsets.add(sw.derivedPath);
        derivedSubsetAlerts.push(sw);
      }
      return tp ? `${f.path} (${tp.rowCount}x${tp.colCount})` : f.path;
    }).join(', ');
    const lineAsks = talksOf(this.layers, l.id).flatMap(t => t.asks);
    const latestAskState = lineAsks.at(-1)?.state;
    const terminalProblem = latestAskState && ['failed', 'stopped', 'unknown'].includes(latestAskState) ? latestAskState : null;
    const tag = l.running ? '[RUNNING] ' : terminalProblem ? `[${terminalProblem}] ` : '';
    const range = l.section && this.notesTotalLines > 0
      ? `[L${l.section.line + 1}-${(l.section.endLine ?? l.section.line) + 1}] `
      : '';
    return tryAppend(`Line ${l.id}: ${tag}${range}"${clipText(l.title, 54)}" (${l.steps}s${outputs ? ` -> ${outputs}` : ''})`);
  };
  for (const l of sortedActive.slice(0, 3)) {
    if (!appendWorkLine(l)) break;
  }

  // Priority 1.4: Quantitative derived-table subset alerts (separate from byte freshness `stale`).
  for (const sw of derivedSubsetAlerts.slice(0, 2)) {
    const keyStr = sw.keyColumn && sw.derivedKeys && sw.parentKeys ? `, ${sw.keyColumn} ${sw.derivedKeys}/${sw.parentKeys}` : '';
    tryAppend(`SUBSET: ${sw.derivedPath} (${sw.derivedRows}r vs raw ${sw.parentPath} ${sw.parentRows}r, ${sw.retentionPct}%${keyStr}) — filtered cohort; check raw denominator before reusing.`);
  }

  // Priority 1.5: Orthogonal cohort/input-scope warning when workspace contains unconsumed raw
  // input data files not referenced by prior work lines (distinct from byte-freshness `stale`).
  // Suppressed when no line has recorded execution steps or external pipeline scripts (.sh/.nf/Snakefile)
  // are present, preventing false "unused" claims on unmonitored workflows.
  if (activeLines.some(l => l.steps > 0) && !this.hasExternalPipelineFiles()) {
    const unconsumed = summarizeInputDataList(this.unconsumedInputDataFiles(), 4);
    if (unconsumed.length > 0) {
      tryAppend(`SCOPE: Input data unused by earlier lines: ${unconsumed.join(', ')} — verify sample N & filter scope before reusing stale=false summaries.`);
    }
  }

  // Priority 1.6: Cold multi-workbook / multi-sheet (.xlsx) schema manifest.
  const wbSummary = this.summarizeWorkbookManifest(3);
  if (wbSummary) {
    tryAppend(clipText(wbSummary.sampleLine, 280));
  }

  // Priority 2: Stale claims (compact path pointers; full step attribution is 1 call away via `{ claimId }`).
  for (const sc of staleClaims.slice(0, 3)) {
    const causes = sc.staleFiles.slice(0, 3).map(sf => sf.path).join(', ');
    if (!tryAppend(`STALE ${sc.id}: "${clipText(sc.text, 64)}" [${causes}]`)) break;
  }

  // Priority 2.5: Inline up to 2 compact finding/choice statements from the latest prior work line
  // (after stale-claim alerts so stale evidence is never starved) to cut post-digest full-reads.
  const latestWithSection = sortedActive.find(l => (l.section?.statements?.length ?? 0) > 0);
  if (latestWithSection) {
    let keyAdded = 0;
    for (const s of latestWithSection.section?.statements ?? []) {
      if ((s.kind === 'finding' || s.kind === 'choice') && keyAdded < 2) {
        if (tryAppend(`Key (${latestWithSection.id}): ${clipText(s.text, 78)}`)) keyAdded++;
      }
    }
  }

  // Priority 3: Additional recent active work lines & open To-dos from project-notes.md.
  for (const l of sortedActive.slice(3, 5)) {
    if (!appendWorkLine(l)) break;
  }
  for (const l of sortedActive) {
    for (const s of l.section?.statements ?? []) {
      if (s.kind === 'todo' && !s.done) {
        tryAppend(`Todo (${l.id}): ${clipText(s.text, 68)}`);
      }
    }
  }

  selectedLines.push(pointer, closeTag);
  let out = selectedLines.join('\n');
  // Hard safety cap if header alone approached tiny custom budget
  if (estimateTokens(out) > budget) {
    out = [openTag, summaryHeader, pointer, closeTag].join('\n');
    if (partial && estimateTokens(out) > budget) {
      const first = warnings[0]!.slice(0, 96);
      out = [openTag, 'Incomplete observation. ' + first + ' Verify before rerunning.', closeTag].join('\n');
    }
  }
  return out;
}
