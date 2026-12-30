import type { HotWorkGraphPorts } from './hot-graph.js';
import { DEFAULT_DIGEST_TOKENS, estimateTokens, clipText, summarizeInputDataList } from './graph-format.js';
import type { OpenAnnotationSummary } from '@rho-workspace/plugin-annotations';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import { formatCompactPathsLine } from '../project-paths.js';
import { formatPerspectiveDigestLines } from '../perspective.js';
import type { DerivedSubsetWarning } from './graph-read-types.js';
import { type WorkNode, lineExploration, lineFiles, talksOf } from '../work-layers.js';
import { getNarrativeConflicts, type NarrativeConflictReport } from './narrative-check.js';

const PRIORITY_METADATA_INPUT_RE = /\.(?:xlsx|xls)$|(?:^|[/_-])(?:clinical|metadata|meta|sample|patient|cohort|status|mapping|manifest|design|pheno|covariate)/i;
const DIGEST_BINARY_FLAG_RE = /(?:^|_)(?:is_|has_|sig|significant|pass|passed|flag|rejected|outlier|filtered|kept|alert|error|warning|dropped)(?:$|_)/i;

type Profile = import('./table-profile-core.js').TableProfile;

// A constant prefix is not evidence that the rest of a large table is constant.
function degenerateColumns(tp: Profile) {
  const flags: { column: string; kind: 'zero' | 'missing' }[] = [];
  if (!tp.exact || tp.rowCount < 2 || !tp.columnStats) return flags;
  for (const [column, st] of Object.entries(tp.columnStats)) {
    if (flags.length >= 2) break;
    if (!st.exact || st.validCount + st.missingCount + st.nonFiniteCount !== tp.rowCount) continue;
    if (st.missingCount === tp.rowCount) flags.push({ column, kind: 'missing' });
    else if (st.numericCount === tp.rowCount && st.zeroCount === tp.rowCount && !DIGEST_BINARY_FLAG_RE.test(column)) {
      flags.push({ column, kind: 'zero' });
    }
  }
  return flags;
}

function summarizeDegenerateColumns(tp: Profile): string {
  const flags = degenerateColumns(tp).map(f => f.column + (f.kind === 'zero' ? '=all-0' : '=all-NA'));
  return flags.length ? `; ${flags.join(', ')}` : '';
}

export interface IrregularTableSignal {
  path: string;
  expectedColumns: number;
  irregularRowCount: number;
  sampleRows: Array<{ row: number; fields: number }>;
}

export function reviewSignals(graph: Pick<HotWorkGraphPorts, 'layers' | 'tableProfiles' | 'scratchFiles'>): {
  columns: Array<{ path: string; rows: number; column: string; kind: 'zero' | 'missing' }>;
  irregularTables: IrregularTableSignal[];
  narrativeConflicts: NarrativeConflictReport[];
  scratch: string[];
} {
  const made = new Set(graph.layers.touches.filter(t => t.makes).sort((a, b) => b.at - a.at).map(t => t.path));
  const candidateDegeneratePaths = [
    ...made,
    ...[...graph.tableProfiles.keys()].filter(p => !made.has(p) && /(?:^|\/)(?:result|revised|summary|output|table)/i.test(p)),
  ];
  const columns: Array<{ path: string; rows: number; column: string; kind: 'zero' | 'missing' }> = [];
  for (const path of candidateDegeneratePaths) {
    const profile = graph.tableProfiles.get(path);
    if (!profile) continue;
    for (const flag of degenerateColumns(profile)) columns.push({ path, rows: profile.rowCount, ...flag });
    if (columns.length >= 8) break;
  }
  const irregularTables: IrregularTableSignal[] = [];
  for (const [path, profile] of [...graph.tableProfiles.entries()].sort(([a], [b]) => a.localeCompare(b))) {
    if ((profile.irregularRowCount ?? 0) > 0) {
      irregularTables.push({
        path,
        expectedColumns: profile.colCount,
        irregularRowCount: profile.irregularRowCount!,
        sampleRows: (profile.irregularRows ?? []).slice(0, 6),
      });
      if (irregularTables.length >= 8) break;
    }
  }
  const narrativeConflicts = [...getNarrativeConflicts(graph.layers)].slice(0, 8);
  return {
    columns: columns.slice(0, 8),
    irregularTables,
    narrativeConflicts,
    scratch: [...graph.scratchFiles],
  };
}

export function formatDigest(this: Pick<HotWorkGraphPorts,
    'claimSummary' | 'compactPaths' | 'filesTruncated' | 'hasExternalPipelineFiles' | 'lastAccessedAt'
    | 'layers' | 'notesTotalLines' | 'openNotes' | 'pendingOperations' | 'perspective'
    | 'projectName' | 'revision' | 'scratchFiles' | 'scriptAst' | 'subsetWarningFor'
    | 'summarizeWorkbookManifest' | 'tableProfiles' | 'truncatedDirs' | 'unconsumedInputDataFiles'>,
  maxTokens = DEFAULT_DIGEST_TOKENS,
  openNotes: ReadonlyArray<OpenAnnotationSummary> = this.openNotes,
  preseededRefs?: Readonly<Record<string, string>>,
  issues: readonly string[] = [],
  options: { includeToolHints?: boolean } = {},
): string {
  this.lastAccessedAt = Date.now();
  const includeTools = options.includeToolHints !== false;
  const budget = Math.max(80, Math.min(1200, maxTokens));
  const root = this.layers.nodes.get(this.layers.root)!;
  const allLines = root.children.map(id => this.layers.nodes.get(id)!).filter(Boolean);
  const activeLines = allLines.filter(l => !l.quiet);
  const claimSummaries = this.layers.claims.map(c => this.claimSummary(c));
  const staleClaims = claimSummaries.filter(c => c.stale);
  const signals = reviewSignals(this);

  const paths = this.compactPaths(6);
  const conflicts = claimSummaries.filter(c => c.consistency?.status === 'conflict').length + signals.narrativeConflicts.length;
  const unknown = claimSummaries.filter(c => c.kind === 'finding' &&
    (!c.consistency || c.consistency.status === 'unknown')).length;
  const tableErrPart = signals.irregularTables.length ? `, ${signals.irregularTables.length} malformed tables` : '';
  const checks = (conflicts || unknown || tableErrPart) ? `, ${conflicts} conflicts, ${unknown} unchecked${tableErrPart}` : '';
  const rootAttr = paths ? ` root="${redactSecrets(paths.root)}"` : '';
  const kindAttr = paths?.kind === 'managed-workspace' ? ' kind="managed-workspace"' : '';
  const tagName = includeTools ? 'rho_work_state_digest' : 'project_work_state';
  const openTag = `<${tagName} project="${redactSecrets(this.projectName)}"${rootAttr}${kindAttr} revision="${this.revision}">`;
  const closeTag = `</${tagName}>`;
  const pointer = !includeTools
    ? ''
    : openNotes.length > 0
      ? 'Tools: `rho_graph_read({ nodeId: "note:<id>" })` for full OPEN NOTES; `rho_call({ operation: "notes.append", ... })` (with `replies`) or `annotation.reply`.'
      : activeLines.length === 0 && (this.tableProfiles.size || this.scriptAst.size)
        ? 'Tools: `rho_graph_read` before exploring. For a live, inspectable calculation use `rho_kernel_run` if granted. Compare inputs with `data.diff`. Record the result, alternatives & limits with `rho_call({ operation: "notes.append", ... })`.'
        : 'Tools: `rho_graph_read` (overview/node/support/search) before rerunning; `rho_call({ operation: "notes.append", ... })` for zero-read notes.';
  const notesPart = openNotes.length > 0 ? `, ${openNotes.length} open notes` : '';
  const opsPart = this.pendingOperations.length > 0 ? `, ${this.pendingOperations.length} pending ops` : '';
  const warnings = [...new Set(issues)];
  const partial = warnings.length ? 'Incomplete observation. ' +
    warnings.slice(0, 3).join(' ').slice(0, 320) + (warnings.length > 3 ? ' More sources unavailable.' : '') +
    ' Check the original records before rerunning work.\n' : '';
  const summaryHeader = partial + `Summary: ${activeLines.length} work lines (${root.steps} steps, ${this.layers.artifacts.size}${this.filesTruncated ? '+' : ''} files, ${claimSummaries.length} claims, ${staleClaims.length} stale${notesPart}${opsPart})${checks}.`;

  const selectedLines: string[] = [openTag, summaryHeader];
  const tryAppend = (line: string): boolean => {
    const candidate = pointer ? [...selectedLines, line, pointer, closeTag].join('\n') : [...selectedLines, line, closeTag].join('\n');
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
    const fullLine = includeTools
      ? `EXECUTION ${op.operationId} [${stateTag}, ${op.action}]: Call rho_call("action.lookup") & "resource.list" with { operationId: "${op.operationId}" }; report returned status (e.g. "unknown", never guess "active"/"failed") & NEVER replay.`
      : `EXECUTION ${op.operationId} [${stateTag}, ${op.action}]: outcome unconfirmed; do not replay under a new identity.`;
    const compactLine = includeTools
      ? `EXECUTION ${op.operationId} [${stateTag}]: Call action.lookup & resource.list ({ operationId }); report returned status & NEVER replay.`
      : `EXECUTION ${op.operationId} [${stateTag}]: outcome unconfirmed; never replay.`;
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

  // Priority 0b2: Structural CSV column-shift & narrative direction conflict alerts across all workspace files.
  for (const it of signals.irregularTables.slice(0, 2)) {
    const rowsSample = it.sampleRows.slice(0, 3).map(r => `row ${r.row}=${r.fields} cols`).join(', ');
    tryAppend(`TABLE_ERROR ${it.path}: ${it.irregularRowCount} row(s) do not match ${it.expectedColumns} header columns (${rowsSample}).`);
  }
  for (const nc of signals.narrativeConflicts.slice(0, 2)) {
    tryAppend(`NARRATIVE_CONFLICT ${nc.path}: ${clipText(nc.summary, 180)}`);
  }

  // Priority 0c: Zero-read atomic notes handoff pointer whenever project-notes.md exists,
  // eliminating O(K^2) full-file re-reads after digest injection.
  if (this.notesTotalLines > 0) {
    const sectionCount = allLines.filter(l => l.section).length;
    tryAppend(includeTools
      ? `Notes: project-notes.md (${this.notesTotalLines}L${sectionCount ? `, ${sectionCount} sections` : ''}) — append via \`notes.append\`.`
      : `Notes: project-notes.md (${this.notesTotalLines}L${sectionCount ? `, ${sectionCount} sections` : ''}).`);
  }

  // Priority 1: Top 3 most recent active work lines with compact CSV/TSV table dimensions.
  const sortedActive = [...activeLines].sort((a, b) => b.end - a.end);
  const derivedSubsetAlerts: DerivedSubsetWarning[] = [];
  const seenSubsets = new Set<string>();
  const dataFactAlerts: string[] = [];
  const seenDataFacts = new Set<string>();
  const workLines = sortedActive.slice(0, 5).map((l: WorkNode) => {
    const lf = lineFiles(this.layers, l.id);
    for (const f of lf.made) {
      if (seenDataFacts.has(f.path)) continue;
      const tp = this.tableProfiles.get(f.path);
      if (!tp) continue;
      const deg = summarizeDegenerateColumns(tp);
      if (deg) {
        seenDataFacts.add(f.path);
        dataFactAlerts.push(`${f.path} (${tp.rowCount}x${tp.colCount}${deg})`);
      }
    }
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
    return `Line ${l.id}: ${tag}${range}"${clipText(l.title, 54)}" (${l.steps}s${outputs ? ` -> ${outputs}` : ''})`;
  });

  // Priority 1.4: Quantitative derived-table subset & degenerate-column facts (orthogonal to `stale`).
  for (const df of dataFactAlerts.slice(0, 2)) {
    tryAppend(`DATA_FACT: ${df} — check preprocessing.`);
  }
  for (const sw of derivedSubsetAlerts.slice(0, 2)) {
    const keyStr = sw.keyColumn && sw.derivedKeys && sw.parentKeys ? `, ${sw.keyColumn} ${sw.derivedKeys}/${sw.parentKeys}` : '';
    tryAppend(`SUBSET: ${sw.derivedPath} (${sw.derivedRows}r vs raw ${sw.parentPath} ${sw.parentRows}r, ${sw.retentionPct}%${keyStr}) — filtered cohort; check raw denominator before reusing.`);
  }

  // Priority 1.45: Surface unarchived scratch analysis artifacts (sensitivity runs / alternative
  // branches) across sessions so hidden exploratory outputs never disappear from handoffs.
  const scratchSet = new Set<string>(this.scratchFiles);
  for (const l of sortedActive.slice(0, 3)) {
    for (const sp of lineExploration(this.layers, l.id).scratchPaths) {
      if (/\.(?:csv|tsv|tab|py|r|md|json|png|pdf|rds)$/i.test(sp)) scratchSet.add(sp);
    }
  }
  if (scratchSet.size > 0) {
    const scratchList = [...scratchSet].sort();
    const shown = scratchList.slice(0, 3).join(', ');
    const more = scratchList.length > 3 ? ` (+${scratchList.length - 3} more)` : '';
    const hint = `EXPLORATION: ${scratchList.length} scratch file(s)`;
    if (!tryAppend(`${hint}: ${shown}${more}`)) {
      if (scratchList.length === 1 || !tryAppend(`${hint}: ${scratchList[0]} (+${scratchList.length - 1})`)) tryAppend(hint);
    }
  }

  // Allocate the remaining space to narrative only after observable warnings and controls.
  if (workLines.length) tryAppend(workLines[0]!);

  // Priority 1.5: Cold-repo snapshot when entering an unannotated repository with 0 prior lines
  // so Turn 1 immediately sees table dimensions, degenerate columns, and script lineage.
  if (activeLines.length === 0 && (this.tableProfiles.size > 0 || this.scriptAst.size > 0)) {
    if (this.tableProfiles.size > 0) {
      const tEntries = [...this.tableProfiles.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, 4)
        .map(([p, tp]) => `${p} (${tp.rowCount}x${tp.colCount}${summarizeDegenerateColumns(tp)})`);
      const more = this.tableProfiles.size > 4 ? ` (+${this.tableProfiles.size - 4})` : '';
      tryAppend(clipText(`COLD_REPO tables: ${tEntries.join(', ')}${more}`, 280));
    }
    if (this.scriptAst.size > 0) {
      const sEntries = [...this.scriptAst.entries()]
        .sort(([a], [b]) => a.localeCompare(b))
        .slice(0, 4)
        .map(([p, ast]) => {
          const io = ast.staticWrites.length ? ` -> ${ast.staticWrites.slice(0, 2).join(',')}` : '';
          return `${p}${io}`;
        });
      const more = this.scriptAst.size > 4 ? ` (+${this.scriptAst.size - 4})` : '';
      tryAppend(clipText(`COLD_REPO scripts: ${sEntries.join(', ')}${more}`, 280));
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

  for (const line of workLines.slice(1, 3)) tryAppend(line);

  // Priority 2.7: Orthogonal cohort/input-scope hint placed AFTER stale claims & key findings so
  // unrelated untouched files never starve core continuity signals; metadata/clinical tables sort first.
  if (activeLines.some(l => l.steps > 0) && !this.hasExternalPipelineFiles()) {
    const rawUnconsumed = this.unconsumedInputDataFiles();
    const prioritized = [...rawUnconsumed].sort((a, b) =>
      Number(PRIORITY_METADATA_INPUT_RE.test(b)) - Number(PRIORITY_METADATA_INPUT_RE.test(a)) || a.localeCompare(b),
    );
    const unconsumed = summarizeInputDataList(prioritized, 4);
    if (unconsumed.length > 0) {
      tryAppend(`SCOPE: Input data unused by earlier lines: ${unconsumed.join(', ')} — verify sample N & filter scope before reusing stale=false summaries.`);
    }
  }

  // Priority 3: Additional recent active work lines & open To-dos from project-notes.md.
  for (const line of workLines.slice(3)) {
    if (!tryAppend(line)) break;
  }
  for (const l of sortedActive) {
    for (const s of l.section?.statements ?? []) {
      if (s.kind === 'todo' && !s.done) {
        tryAppend(`Todo (${l.id}): ${clipText(s.text, 68)}`);
      }
    }
  }

  if (pointer) selectedLines.push(pointer);
  selectedLines.push(closeTag);
  let out = selectedLines.join('\n');
  // Hard safety cap if header alone approached tiny custom budget
  if (estimateTokens(out) > budget) {
    out = pointer ? [openTag, summaryHeader, pointer, closeTag].join('\n') : [openTag, summaryHeader, closeTag].join('\n');
    if (partial && estimateTokens(out) > budget) {
      const first = warnings[0]!.slice(0, 96);
      out = [openTag, 'Incomplete observation. ' + first + ' Verify before rerunning.', closeTag].join('\n');
    }
  }
  return out;
}
