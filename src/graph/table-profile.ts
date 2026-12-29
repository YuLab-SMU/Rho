import { decodeXML } from 'entities/decode';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as zlib from 'node:zlib';
import {
  DEFAULT_PROFILE_DIFF_LIMITS,
  diffTableSnapshots,
  extractKeyedCellTransitions,
  profileTableColumns,
  type ColumnDistributionSummary,
  type ColumnTransitionSummary,
  type DiffTableSnapshotsOptions,
  type ProfileDiffLimits,
  type TableSnapshotDiff,
  type TruncatedReason,
} from '@rho-workspace/plugin-tables/profile-diff';
import type {
  TableTransitionColumnHighlight,
  TableTransitionRowChange,
  TableTransitionStatus,
  TableTransitionSummary,
} from './graph-read-types.js';

export type {
  ColumnDistributionSummary,
  TableTransitionColumnHighlight,
  TableTransitionRowChange,
  TableTransitionStatus,
  TableTransitionSummary,
  TruncatedReason,
};

let tablesPluginPromise: Promise<typeof import('@rho-workspace/plugin-tables')> | undefined;
function loadTablesPlugin() {
  return (tablesPluginPromise ??= import('@rho-workspace/plugin-tables'));
}

// Pure cold, zero-wakeup quantitative table & Excel workbook profiler.
// Reads bounded bytes from disk without starting Python, R, or any Core Host.
// Produces orthogonal domain-scope facts (`rowCount`, `colCount`, `columns`, `distinctKeys`,
// bounded `columnStats`, two-version `TableTransitionSummary`, and `.xlsx` manifests)
// kept strictly separate from byte-freshness `stale`.

export const TABLE_PROFILE_LIMITS = {
  maxCsvScanBytes: 4 * 1024 * 1024,
  maxDistinctKeys: 50_000,
  maxColumns: 16,
  maxProfileColumns: DEFAULT_PROFILE_DIFF_LIMITS.maxColumns,
  maxColumnHighlights: 12,
  maxTargetedRowChanges: 20,
  maxXlsxFileBytes: 32 * 1024 * 1024,
  maxSharedStringsBytes: 1024 * 1024,
  maxSharedStrings: 4000,
  maxSheetsPerWorkbook: 8,
  maxSheetHeadBytes: 32 * 1024,
} as const;

export interface TableProfile {
  path: string;
  kind: 'csv' | 'tsv';
  delimiter?: ',' | '\t' | ';';
  rowCount: number;
  colCount: number;
  columns: string[];
  exact: boolean;
  truncatedReason?: TruncatedReason;
  keyColumn?: string;
  distinctKeys?: number;
  candidateKeys?: string[];
  columnStats?: Record<string, ColumnDistributionSummary>;
}

// Only full, already-budgeted reads can identify an exact on-disk copy.
const completeHashes = new WeakMap<TableProfile, string>();
export const tableDigest = (profile: TableProfile) => completeHashes.get(profile);
// Only compare complete, unique, same-column key sets. Keep the actual values
// out of JSON, graph projections, model prompts and persisted claim records.
const completeKeys = new WeakMap<TableProfile, Set<string>>();
export function verifiedKeySubset(child: TableProfile, parent: TableProfile): boolean {
  const a = completeKeys.get(child), b = completeKeys.get(parent);
  if (!a || !b || a.size >= b.size || child.keyColumn !== parent.keyColumn) return false;
  for (const key of a) if (!b.has(key)) return false;
  return true;
}

export interface WorkbookSheetSummary {
  name: string;
  dimension?: string;
  headers: string[];
}

export interface WorkbookProfile {
  path: string;
  sheetCount: number;
  sheets: WorkbookSheetSummary[];
}

export interface TableTransitionTargetSpec {
  keyColumn?: string | readonly string[];
  rowKeys?: readonly (string | readonly string[])[];
  columns?: readonly string[];
}

export interface ComputeTableTransitionOptions {
  path: string;
  boundVersion?: string;
  currentVersion?: string;
  boundSha256?: string;
  currentSha256?: string;
  entityKey?: string | readonly string[];
  newEntityKey?: string | readonly string[];
  delimiter?: ',' | '\t' | ';';
  oldDelimiter?: ',' | '\t' | ';';
  newDelimiter?: ',' | '\t' | ';';
  oldBytesTruncated?: boolean;
  newBytesTruncated?: boolean;
  targets?: readonly TableTransitionTargetSpec[];
  limits?: Partial<ProfileDiffLimits>;
  maxColumnHighlights?: number;
  maxTargetedRowChanges?: number;
}

const KEY_COL_EXACT_RE = /^(?:usubjid|subjid|subject_?id|patient_?id|sample_?id|case_?id|donor_?id|specimen_?id|participant_?id|record_?id|individual_?id|id|sample|subject|patient)$/i;
const KEY_COL_SUFFIX_RE = /(?:_id|id)$/i;
const TABULAR_EXT_RE = /\.(?:csv|tsv|tab)$/i;

export function isSupportedTabularPath(relPath: string): boolean {
  return TABULAR_EXT_RE.test(relPath);
}

function chooseKeyColumnIndex(headers: string[]): number {
  const exact = headers.findIndex(h => KEY_COL_EXACT_RE.test(h));
  if (exact >= 0) return exact;
  const suffix = headers.findIndex(h => h.length >= 3 && KEY_COL_SUFFIX_RE.test(h));
  return suffix;
}

function markColumnStatsInexact(
  stats: Record<string, ColumnDistributionSummary>,
): Record<string, ColumnDistributionSummary> {
  const out: Record<string, ColumnDistributionSummary> = {};
  for (const [k, v] of Object.entries(stats)) out[k] = { ...v, exact: false };
  return out;
}

export async function profileTabularFile(absPath: string, relPath: string): Promise<TableProfile | null> {
  const lower = relPath.toLowerCase();
  const kind: 'csv' | 'tsv' | null = lower.endsWith('.csv') ? 'csv' : (lower.endsWith('.tsv') || lower.endsWith('.tab')) ? 'tsv' : null;
  if (!kind) return null;

  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(absPath, 'r');
    const st = await handle.stat();
    if (!st.isFile() || st.size === 0) return null;
    const readLen = Math.min(st.size, TABLE_PROFILE_LIMITS.maxCsvScanBytes);
    const buf = Buffer.allocUnsafe(readLen);
    let bytesRead = 0;
    while (bytesRead < readLen) {
      const r = await handle.read(buf, bytesRead, readLen - bytesRead, bytesRead);
      if (r.bytesRead <= 0) break;
      bytesRead += r.bytesRead;
    }
    if (bytesRead === 0) return null;

    const fileExact = bytesRead === st.size;
    let data = buf.subarray(0, bytesRead);
    if (!fileExact) {
      const lastBreak = data.lastIndexOf(10);
      if (lastBreak < 0) return null;
      data = data.subarray(0, lastBreak + 1);
    }
    const headerLine = data.subarray(0, Math.max(0, data.indexOf(10))).toString('utf8');
    let delim: ',' | '\t' | ';' = kind === 'tsv' ? '\t' : ',';
    if (kind === 'csv' && !headerLine.includes(',') && headerLine.includes('\t')) delim = '\t';
    else if (kind === 'csv' && !headerLine.includes(',') && headerLine.includes(';')) delim = ';';

    const { csvColumnNames, visitDelimitedRecords } = await loadTablesPlugin();
    let headers: string[] = [], keyIdx = -1, rowCount = 0, keysCapped = false;
    const keys = new Set<string>();
    visitDelimitedRecords(data, delim, fields => {
      if (!headers.length) {
        headers = csvColumnNames(fields);
        keyIdx = chooseKeyColumnIndex(headers);
        return;
      }
      rowCount++;
      const val = fields[keyIdx];
      if (val && !keysCapped && !['NA', 'NaN', 'null', 'NULL'].includes(val)) {
        keys.add(val);
        if (keys.size > TABLE_PROFILE_LIMITS.maxDistinctKeys) keysCapped = true;
      }
    });
    // A truncated quoted record, malformed row or invalid delimiter cannot
    // support an exact count. Parse errors follow the null-profile path below.
    if (!headers.length) return null;
    const colCount = headers.length;

    const estimatedRows = fileExact
      ? rowCount
      : Math.max(rowCount, Math.round(rowCount * (st.size / Math.max(1, bytesRead))));

    let exact = fileExact;
    let truncatedReason: TruncatedReason | undefined = fileExact ? undefined : 'bytes';
    let candidateKeys: string[] = [];
    let columnStats: Record<string, ColumnDistributionSummary> | undefined;
    try {
      const colProf = profileTableColumns(data, {
        delimiter: delim,
        encoding: kind,
        limits: {
          maxBytes: TABLE_PROFILE_LIMITS.maxCsvScanBytes,
          maxRows: TABLE_PROFILE_LIMITS.maxDistinctKeys,
          maxColumns: TABLE_PROFILE_LIMITS.maxProfileColumns,
        },
      });
      if (!fileExact) {
        exact = false;
        truncatedReason = 'bytes';
        candidateKeys = [];
        columnStats = markColumnStatsInexact(colProf.columnStats);
      } else {
        exact = colProf.exact;
        truncatedReason = colProf.truncatedReason;
        candidateKeys = colProf.exact ? colProf.candidateKeys : [];
        columnStats = colProf.columnStats;
      }
    } catch {
      // Pure distribution profiling is best-effort enrichment; retain core counts.
    }

    const profile: TableProfile = {
      path: relPath,
      kind,
      delimiter: delim,
      rowCount: estimatedRows,
      colCount,
      columns: headers.slice(0, TABLE_PROFILE_LIMITS.maxColumns).map(h => h.slice(0, 48)),
      exact,
      ...(truncatedReason ? { truncatedReason } : {}),
      ...(keyIdx >= 0 && keys.size > 0 && fileExact && !keysCapped
        ? { keyColumn: headers[keyIdx]!.slice(0, 48), distinctKeys: keys.size }
        : {}),
      candidateKeys,
      ...(columnStats ? { columnStats } : {}),
    };
    if (fileExact) completeHashes.set(profile, createHash('sha256').update(data).digest('hex'));
    if (profile.keyColumn && headers[keyIdx] === profile.keyColumn && keys.size === rowCount &&
        headers.filter(h => h === profile.keyColumn).length === 1) completeKeys.set(profile, keys);
    return profile;
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}

function toBytes(input: Uint8Array | string): Uint8Array {
  return typeof input === 'string' ? Buffer.from(input, 'utf8') : input;
}

function sha256Hex(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

function tagPreTruncated(bytes: Uint8Array, preTruncated: boolean, maxBytes: number): Uint8Array {
  if (!preTruncated || bytes.byteLength > maxBytes) return bytes;
  // Signal pre-truncated prefixes cleanly to `diffTableSnapshots` without losing complete lines.
  const padded = new Uint8Array(maxBytes + 1);
  padded.fill(32, bytes.byteLength);
  padded.set(bytes, 0);
  return padded;
}

function encodingForPath(relPath: string): 'csv' | 'tsv' {
  const lower = relPath.toLowerCase();
  return lower.endsWith('.tsv') || lower.endsWith('.tab') ? 'tsv' : 'csv';
}

function keyColumnSet(keyColumn: string | string[] | undefined): Set<string> {
  if (!keyColumn) return new Set();
  return new Set(Array.isArray(keyColumn) ? keyColumn : [keyColumn]);
}

function formatColumnHighlightText(t: ColumnTransitionSummary, keyed: boolean): string {
  const col = t.column;
  const paired = t.pairedCount ?? 0;
  const d = t.distribution;
  if (t.allNonZeroCollapsedToZero) {
    if (keyed && (t.nonZeroToZero ?? 0) > 0 && paired > 0) {
      return `${col}: ${t.nonZeroToZero}/${paired} paired values non-zero -> 0 (all collapsed to 0)`;
    }
    const oldNonZero = t.oldStats.posCount + t.oldStats.negCount;
    return `${col}: all numeric values collapsed to 0 (${oldNonZero} non-zero -> ${t.newStats.zeroCount} zero)`;
  }

  const parts: string[] = [];
  if (keyed && paired > 0) {
    if ((t.nonZeroToZero ?? 0) > 0) parts.push(`${t.nonZeroToZero}/${paired} paired non-zero -> 0`);
    if ((t.zeroToNonZero ?? 0) > 0) parts.push(`${t.zeroToNonZero}/${paired} paired 0 -> non-zero`);
    if ((t.strictSignFlip ?? 0) > 0) parts.push(`${t.strictSignFlip}/${paired} paired sign flips`);
    if ((t.validToMissing ?? 0) > 0) parts.push(`${t.validToMissing}/${paired} paired valid -> missing`);
    if ((t.missingToValid ?? 0) > 0) parts.push(`${t.missingToValid}/${paired} paired missing -> valid`);
    if ((t.validToNonFinite ?? 0) > 0) parts.push(`${t.validToNonFinite}/${paired} paired valid -> non-finite`);
    const specificCount = (t.nonZeroToZero ?? 0) + (t.zeroToNonZero ?? 0) + (t.strictSignFlip ?? 0)
      + (t.validToMissing ?? 0) + (t.missingToValid ?? 0) + (t.validToNonFinite ?? 0);
    if ((t.changedCount ?? 0) > 0 && (parts.length === 0 || (t.changedCount ?? 0) > specificCount)) {
      parts.push(`${t.changedCount}/${paired} paired values changed`);
    }
  }
  if (!keyed || paired === 0 || parts.length === 0) {
    if (d.allZeroExpandedToNonZero) parts.push('all-zero column expanded to non-zero');
    if (d.signDistributionShift !== 'none') parts.push(`sign shift (${d.signDistributionShift})`);
    if (d.missingnessIncreased) parts.push(`missing ${t.oldStats.missingCount} -> ${t.newStats.missingCount}`);
    if (d.nonFiniteDelta !== 0) parts.push(`non-finite ${t.oldStats.nonFiniteCount} -> ${t.newStats.nonFiniteCount}`);
  }

  if (d.medianChanged && d.medianOld !== null && d.medianNew !== null) {
    parts.push(`median ${d.medianOld} -> ${d.medianNew}`);
  } else if (d.rangeChanged && (d.minOld !== null || d.minNew !== null || d.maxOld !== null || d.maxNew !== null)) {
    parts.push(`range [${d.minOld ?? 'NA'}, ${d.maxOld ?? 'NA'}] -> [${d.minNew ?? 'NA'}, ${d.maxNew ?? 'NA'}]`);
  } else if (parts.length === 0 && d.missingDelta !== 0) {
    parts.push(`missing ${t.oldStats.missingCount} -> ${t.newStats.missingCount}`);
  } else if (parts.length === 0 && t.oldStats.constantValue !== t.newStats.constantValue) {
    parts.push(`constant ${t.oldStats.constantValue ?? 'varied'} -> ${t.newStats.constantValue ?? 'varied'}`);
  }
  return `${col}: ${parts.join('; ')}`;
}

function scoreColumnTransition(t: ColumnTransitionSummary, keyed: boolean, isKeyCol: boolean): number {
  const d = t.distribution;
  if (isKeyCol && (t.changedCount ?? 0) === 0 && d.nonFiniteDelta <= 0 && !d.missingnessIncreased) {
    return 0;
  }
  // For keyed tables with paired rows, skip columns whose paired cells are 100% identical
  // unless an explicit collapse/expansion/missingness/non-finite distribution shift occurred.
  if (
    keyed && (t.pairedCount ?? 0) > 0 && (t.changedCount ?? 0) === 0
    && !t.allNonZeroCollapsedToZero && !d.allZeroExpandedToNonZero
    && d.signDistributionShift === 'none' && d.nonFiniteDelta <= 0 && !d.missingnessIncreased
  ) {
    return 0;
  }

  let score = 0;
  if (t.allNonZeroCollapsedToZero) score += 1000;
  if ((t.strictSignFlip ?? 0) > 0) score += 800 + Math.min(100, t.strictSignFlip!);
  else if (d.signDistributionShift === 'all-pos-to-all-neg' || d.signDistributionShift === 'all-neg-to-all-pos') score += 800;
  if ((t.validToNonFinite ?? 0) > 0) score += 700 + Math.min(100, t.validToNonFinite!);
  else if (d.nonFiniteDelta > 0) score += 700 + Math.min(100, d.nonFiniteDelta);
  if ((t.nonZeroToZero ?? 0) > 0) score += 600 + Math.min(100, t.nonZeroToZero!);
  if ((t.validToMissing ?? 0) > 0) score += 500 + Math.min(100, t.validToMissing!);
  else if (d.missingnessIncreased) score += 500 + Math.min(100, Math.abs(d.missingDelta));
  if (d.allZeroExpandedToNonZero) score += 450;
  if ((t.zeroToNonZero ?? 0) > 0) score += 400 + Math.min(100, t.zeroToNonZero!);
  if ((t.missingToValid ?? 0) > 0) score += 300 + Math.min(100, t.missingToValid!);
  if (d.signDistributionShift === 'pos-neg-shift') score += 250;
  if ((t.changedCount ?? 0) > 0) score += 200 + Math.min(100, t.changedCount!);
  if (!keyed || (t.pairedCount ?? 0) === 0) {
    if (d.medianChanged) score += 150;
    if (d.rangeChanged) score += 100;
    const meaningfulMissingDrop = d.missingDelta < 0
      && ((t.oldStats.missingCount > 0 && t.newStats.missingCount === 0) || Math.abs(d.missingRateDelta) >= 0.05);
    const meaningfulNonFiniteDrop = d.nonFiniteDelta < 0 && t.newStats.nonFiniteCount === 0;
    if (meaningfulMissingDrop || meaningfulNonFiniteDrop) score += 60;
    if (t.oldStats.constantValue !== t.newStats.constantValue) score += 40;
  }
  return score;
}

function buildColumnHighlights(
  diff: TableSnapshotDiff,
  maxHighlights: number,
): { highlights: TableTransitionColumnHighlight[]; truncated: boolean } {
  const keyed = diff.keyBasis !== 'unkeyed-distribution';
  const keys = keyColumnSet(diff.keyColumn);
  const scored: Array<{ score: number; index: number; highlight: TableTransitionColumnHighlight }> = [];

  diff.columnTransitions.forEach((t, index) => {
    const score = scoreColumnTransition(t, keyed, keys.has(t.column));
    if (score <= 0) return;
    const d = t.distribution;
    scored.push({
      score,
      index,
      highlight: {
        column: t.column,
        pairedCount: t.pairedCount,
        unchangedCount: t.unchangedCount,
        changedCount: t.changedCount,
        nonZeroToZero: t.nonZeroToZero,
        zeroToNonZero: t.zeroToNonZero,
        validToMissing: t.validToMissing,
        missingToValid: t.missingToValid,
        strictSignFlip: t.strictSignFlip,
        validToNonFinite: t.validToNonFinite,
        allNonZeroCollapsedToZero: t.allNonZeroCollapsedToZero,
        allZeroExpandedToNonZero: d.allZeroExpandedToNonZero,
        missingDelta: d.missingDelta,
        nonFiniteDelta: d.nonFiniteDelta,
        signDistributionShift: d.signDistributionShift,
        minOld: d.minOld,
        minNew: d.minNew,
        maxOld: d.maxOld,
        maxNew: d.maxNew,
        medianOld: d.medianOld,
        medianNew: d.medianNew,
        summary: formatColumnHighlightText(t, keyed),
      },
    });
  });

  scored.sort((a, b) => b.score - a.score || a.index - b.index);
  const cap = Math.max(0, maxHighlights);
  return {
    highlights: scored.slice(0, cap).map(s => s.highlight),
    truncated: scored.length > cap,
  };
}

function formatCellValue(normalized: string | null, raw: string | null): string {
  if (normalized !== null) return normalized;
  return raw !== null ? raw.trim() : '';
}

/** Extract bounded targeted `oldValue -> newValue` cell transitions for claim-named row keys. */
export function extractTargetedRowChanges(
  oldBytes: Uint8Array | string,
  newBytes: Uint8Array | string,
  targets: readonly TableTransitionTargetSpec[],
  options: {
    path: string;
    defaultKeyColumn?: string | readonly string[];
    delimiter?: ',' | '\t' | ';';
    oldDelimiter?: ',' | '\t' | ';';
    newDelimiter?: ',' | '\t' | ';';
    limits?: Partial<ProfileDiffLimits>;
    maxTargetedRowChanges?: number;
  },
): { changes: TableTransitionRowChange[]; truncated: boolean } {
  const maxChanges = options.maxTargetedRowChanges ?? TABLE_PROFILE_LIMITS.maxTargetedRowChanges;
  if (!targets.length || maxChanges <= 0) return { changes: [], truncated: false };

  const encoding = encodingForPath(options.path);
  const diffOpts: Omit<DiffTableSnapshotsOptions, 'entityKey' | 'columns' | 'includeRowChanges'> = {
    encoding,
    ...(options.delimiter ? { delimiter: options.delimiter } : {}),
    ...(options.oldDelimiter ? { oldDelimiter: options.oldDelimiter } : {}),
    ...(options.newDelimiter ? { newDelimiter: options.newDelimiter } : {}),
    ...(options.limits ? { limits: options.limits } : {}),
  };

  const out: TableTransitionRowChange[] = [];
  const seen = new Set<string>();
  let truncated = false;

  for (const target of targets) {
    const rowKeys = target.rowKeys?.filter(k => (typeof k === 'string' ? k.length > 0 : k.length > 0)) ?? [];
    if (!rowKeys.length) continue;
    const keyCol = target.keyColumn ?? options.defaultKeyColumn;
    if (!keyCol) continue;

    let res: ReturnType<typeof extractKeyedCellTransitions>;
    try {
      res = extractKeyedCellTransitions(
        oldBytes,
        newBytes,
        keyCol,
        rowKeys,
        target.columns?.length ? target.columns : undefined,
        diffOpts,
      );
    } catch {
      continue;
    }
    if (res.keyBasis !== 'registered') continue;
    for (const tr of res.transitions) {
      if (tr.status === 'unchanged' || tr.status === 'missing-both') continue;
      const dedupeKey = `${tr.key}\0${tr.column}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      if (out.length >= maxChanges) {
        truncated = true;
        break;
      }
      const oldValue = tr.status === 'added-row' || tr.status === 'column-added'
        ? ''
        : formatCellValue(tr.oldNormalized, tr.oldRaw);
      const newValue = tr.status === 'removed-row' || tr.status === 'column-removed'
        ? ''
        : formatCellValue(tr.newNormalized, tr.newRaw);
      out.push({
        rowKey: tr.key,
        column: tr.column,
        oldValue,
        newValue,
        changeKind: tr.changeKind ?? (tr.status === 'changed' ? 'changed' : tr.status),
      });
    }
    if (truncated) break;
  }
  return { changes: out, truncated };
}

function buildTransitionSummaryLine(
  diff: TableSnapshotDiff,
  highlights: readonly TableTransitionColumnHighlight[],
): string {
  const parts: string[] = [];
  const truncSuffix = diff.exact ? '' : '+';
  if (diff.rowsOld !== diff.rowsNew) {
    parts.push(`${diff.rowsOld}${truncSuffix} -> ${diff.rowsNew}${truncSuffix} rows${diff.exact ? '' : ' (truncated)'}`);
  } else if (diff.keyBasis !== 'unkeyed-distribution' && ((diff.removedKeys ?? 0) > 0 || (diff.addedKeys ?? 0) > 0)) {
    parts.push(`${diff.rowsNew} rows (${diff.removedKeys ?? 0} removed, ${diff.addedKeys ?? 0} added)`);
  } else if (diff.keyBasis !== 'unkeyed-distribution' && (diff.changedRows ?? 0) > 0) {
    parts.push(`${diff.rowsNew} rows (${diff.changedRows} changed)`);
  } else if (!diff.exact) {
    parts.push(`${diff.rowsNew}+ rows (truncated; unkeyed distribution)`);
  }

  if (diff.addedColumns.length > 0) {
    const shown = diff.addedColumns.slice(0, 3).join(', ');
    parts.push(`+${diff.addedColumns.length} col (${shown}${diff.addedColumns.length > 3 ? ', ...' : ''})`);
  }
  if (diff.removedColumns.length > 0) {
    const shown = diff.removedColumns.slice(0, 3).join(', ');
    parts.push(`-${diff.removedColumns.length} col (${shown}${diff.removedColumns.length > 3 ? ', ...' : ''})`);
  }

  for (const h of highlights.slice(0, 3)) {
    parts.push(h.summary);
  }
  if (highlights.length > 3) {
    parts.push(`+${highlights.length - 3} more col`);
  }

  if (parts.length === 0) {
    return `No semantic value changes across ${diff.rowsNew} rows (formatting/order only).`;
  }
  return parts.join('; ');
}

/**
 * Pure, zero-I/O, bounded two-version tabular transition summary built on WP-04
 * `diffTableSnapshots` and `extractKeyedCellTransitions`.
 */
export function computeTableTransitionSummary(
  oldBytes: Uint8Array | string | null | undefined,
  newBytes: Uint8Array | string | null | undefined,
  options: ComputeTableTransitionOptions,
): TableTransitionSummary {
  const versionMeta = {
    ...(options.boundVersion ? { boundVersion: options.boundVersion } : {}),
    ...(options.currentVersion ? { currentVersion: options.currentVersion } : {}),
    ...(options.boundSha256 ? { boundSha256: options.boundSha256 } : {}),
    ...(options.currentSha256 ? { currentSha256: options.currentSha256 } : {}),
  };

  if (!options.delimiter && !options.oldDelimiter && !options.newDelimiter && !isSupportedTabularPath(options.path)) {
    return {
      path: options.path,
      status: 'unsupported-format',
      ...versionMeta,
      exact: false,
      addedColumns: [],
      removedColumns: [],
      columnChanges: [],
      summaryLine: `Unsupported tabular format for transition diff (${options.path}).`,
    };
  }

  if (oldBytes === null || oldBytes === undefined) {
    return {
      path: options.path,
      status: 'historical-snapshot-unavailable',
      historicalSnapshotUnavailable: true,
      unavailableReason: 'Historical snapshot bytes were not retained or are unavailable.',
      ...versionMeta,
      exact: false,
      addedColumns: [],
      removedColumns: [],
      columnChanges: [],
      summaryLine: 'Historical snapshot unavailable; table transition could not be computed.',
    };
  }

  if (newBytes === null || newBytes === undefined) {
    return {
      path: options.path,
      status: 'current-unavailable',
      unavailableReason: 'Current table bytes are unavailable.',
      ...versionMeta,
      exact: false,
      addedColumns: [],
      removedColumns: [],
      columnChanges: [],
      summaryLine: 'Current table unavailable; table transition could not be computed.',
    };
  }

  const maxBytes = options.limits?.maxBytes ?? TABLE_PROFILE_LIMITS.maxCsvScanBytes;
  const oldRaw = toBytes(oldBytes);
  const newRaw = toBytes(newBytes);
  const oldPreTrunc = Boolean(options.oldBytesTruncated) || oldRaw.byteLength > maxBytes;
  const newPreTrunc = Boolean(options.newBytesTruncated) || newRaw.byteLength > maxBytes;
  const boundSha256 = options.boundSha256 ?? (!oldPreTrunc ? sha256Hex(oldRaw) : undefined);
  const currentSha256 = options.currentSha256 ?? (!newPreTrunc ? sha256Hex(newRaw) : undefined);
  const resolvedMeta = {
    ...versionMeta,
    ...(boundSha256 ? { boundSha256 } : {}),
    ...(currentSha256 ? { currentSha256 } : {}),
  };

  if (boundSha256 && currentSha256 && boundSha256 === currentSha256) {
    return {
      path: options.path,
      status: 'unchanged',
      ...resolvedMeta,
      exact: !oldPreTrunc && !newPreTrunc,
      ...(oldPreTrunc ? { oldTruncated: true, oldTruncatedReason: 'bytes' as const } : {}),
      ...(newPreTrunc ? { newTruncated: true, newTruncatedReason: 'bytes' as const } : {}),
      addedColumns: [],
      removedColumns: [],
      columnChanges: [],
      summaryLine: 'Table bytes unchanged.',
    };
  }

  const effectiveLimits: Partial<ProfileDiffLimits> = {
    maxBytes,
    maxRows: options.limits?.maxRows ?? TABLE_PROFILE_LIMITS.maxDistinctKeys,
    maxColumns: options.limits?.maxColumns ?? TABLE_PROFILE_LIMITS.maxProfileColumns,
    ...(options.limits?.maxDistinctNumeric !== undefined ? { maxDistinctNumeric: options.limits.maxDistinctNumeric } : {}),
    ...(options.limits?.maxSampleRowChanges !== undefined ? { maxSampleRowChanges: options.limits.maxSampleRowChanges } : {}),
  };

  const oldInput = tagPreTruncated(oldRaw, Boolean(options.oldBytesTruncated), maxBytes);
  const newInput = tagPreTruncated(newRaw, Boolean(options.newBytesTruncated), maxBytes);
  const encoding = encodingForPath(options.path);

  let diff: TableSnapshotDiff;
  try {
    diff = diffTableSnapshots(oldInput, newInput, {
      encoding,
      ...(options.entityKey !== undefined ? { entityKey: options.entityKey } : {}),
      ...(options.newEntityKey !== undefined ? { newEntityKey: options.newEntityKey } : {}),
      ...(options.delimiter ? { delimiter: options.delimiter } : {}),
      ...(options.oldDelimiter ? { oldDelimiter: options.oldDelimiter } : {}),
      ...(options.newDelimiter ? { newDelimiter: options.newDelimiter } : {}),
      limits: effectiveLimits,
      includeRowChanges: false,
    });
  } catch {
    return {
      path: options.path,
      status: 'unsupported-format',
      unavailableReason: 'Table bytes could not be parsed as delimited text.',
      ...resolvedMeta,
      exact: false,
      addedColumns: [],
      removedColumns: [],
      columnChanges: [],
      summaryLine: `Table bytes could not be parsed for transition diff (${options.path}).`,
    };
  }

  const maxHighlights = options.maxColumnHighlights ?? TABLE_PROFILE_LIMITS.maxColumnHighlights;
  const { highlights, truncated: columnChangesTruncated } = buildColumnHighlights(diff, maxHighlights);

  let targetedRowChanges: TableTransitionRowChange[] | undefined;
  let targetedRowChangesTruncated = false;
  if (options.targets?.length && !diff.oldTruncated && !diff.newTruncated) {
    const targeted = extractTargetedRowChanges(oldInput, newInput, options.targets, {
      path: options.path,
      defaultKeyColumn: diff.keyColumn,
      delimiter: options.delimiter,
      oldDelimiter: options.oldDelimiter,
      newDelimiter: options.newDelimiter,
      limits: effectiveLimits,
      maxTargetedRowChanges: options.maxTargetedRowChanges,
    });
    if (targeted.changes.length > 0) {
      targetedRowChanges = targeted.changes;
      targetedRowChangesTruncated = targeted.truncated;
    }
  }

  return {
    path: options.path,
    status: 'computed',
    ...resolvedMeta,
    keyBasis: diff.keyBasis,
    ...(diff.keyColumn !== undefined ? { keyColumn: diff.keyColumn } : {}),
    candidateKeys: diff.candidateKeys,
    ...(diff.keyFallbackReason ? { keyFallbackReason: diff.keyFallbackReason } : {}),
    exact: diff.exact,
    ...(diff.oldTruncated ? { oldTruncated: true } : {}),
    ...(diff.newTruncated ? { newTruncated: true } : {}),
    ...(diff.oldTruncatedReason ? { oldTruncatedReason: diff.oldTruncatedReason } : {}),
    ...(diff.newTruncatedReason ? { newTruncatedReason: diff.newTruncatedReason } : {}),
    rowsOld: diff.rowsOld,
    rowsNew: diff.rowsNew,
    retainedKeys: diff.retainedKeys,
    removedKeys: diff.removedKeys,
    addedKeys: diff.addedKeys,
    changedRows: diff.changedRows,
    addedColumns: diff.addedColumns,
    removedColumns: diff.removedColumns,
    columnChanges: highlights,
    ...(columnChangesTruncated ? { columnChangesTruncated: true } : {}),
    ...(targetedRowChanges ? { targetedRowChanges } : {}),
    ...(targetedRowChangesTruncated ? { targetedRowChangesTruncated: true } : {}),
    summaryLine: buildTransitionSummaryLine(diff, highlights),
  };
}

interface ZipEntry {
  name: string;
  method: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

async function readZipEntries(handle: fs.FileHandle, fileSize: number): Promise<Map<string, ZipEntry> | null> {
  if (fileSize < 22 || fileSize > TABLE_PROFILE_LIMITS.maxXlsxFileBytes) return null;
  const tailLen = Math.min(fileSize, 65557);
  const tail = Buffer.allocUnsafe(tailLen);
  const { bytesRead } = await handle.read(tail, 0, tailLen, fileSize - tailLen);
  if (bytesRead < 22) return null;

  let eocdPos = -1;
  for (let i = bytesRead - 22; i >= 0; i--) {
    if (tail.readUInt32LE(i) === 0x06054b50) {
      eocdPos = i;
      break;
    }
  }
  if (eocdPos < 0) return null;
  const cdSize = tail.readUInt32LE(eocdPos + 12);
  const cdOffset = tail.readUInt32LE(eocdPos + 16);
  if (cdSize === 0 || cdSize > 4 * 1024 * 1024 || cdOffset + cdSize > fileSize) return null;

  const cd = Buffer.allocUnsafe(cdSize);
  const cdRead = await handle.read(cd, 0, cdSize, cdOffset);
  if (cdRead.bytesRead < cdSize) return null;

  const entries = new Map<string, ZipEntry>();
  let pos = 0;
  while (pos + 46 <= cdSize) {
    if (cd.readUInt32LE(pos) !== 0x02014b50) break;
    const method = cd.readUInt16LE(pos + 10);
    const compressedSize = cd.readUInt32LE(pos + 20);
    const uncompressedSize = cd.readUInt32LE(pos + 24);
    const nameLen = cd.readUInt16LE(pos + 28);
    const extraLen = cd.readUInt16LE(pos + 30);
    const commentLen = cd.readUInt16LE(pos + 32);
    const localHeaderOffset = cd.readUInt32LE(pos + 42);
    if (pos + 46 + nameLen > cdSize) break;
    const name = cd.subarray(pos + 46, pos + 46 + nameLen).toString('utf8');
    entries.set(name, { name, method, compressedSize, uncompressedSize, localHeaderOffset });
    pos += 46 + nameLen + extraLen + commentLen;
  }
  return entries;
}

async function readZipEntryPrefix(handle: fs.FileHandle, entry: ZipEntry, maxOutputBytes: number): Promise<string | null> {
  if (entry.method !== 0 && entry.method !== 8) return null;
  const hdr = Buffer.allocUnsafe(30);
  const hRead = await handle.read(hdr, 0, 30, entry.localHeaderOffset);
  if (hRead.bytesRead < 30 || hdr.readUInt32LE(0) !== 0x04034b50) return null;
  const nameLen = hdr.readUInt16LE(26);
  const extraLen = hdr.readUInt16LE(28);
  const dataOffset = entry.localHeaderOffset + 30 + nameLen + extraLen;

  if (entry.method === 0) {
    const take = Math.min(entry.compressedSize, maxOutputBytes);
    const out = Buffer.allocUnsafe(take);
    const { bytesRead } = await handle.read(out, 0, take, dataOffset);
    return out.subarray(0, bytesRead).toString('utf8');
  }

  // Cap compressed read proportionally when streaming only the prefix of a huge sheet XML.
  const maxCompressedRead = Math.min(entry.compressedSize, Math.max(maxOutputBytes * 2, 128 * 1024));
  const comp = Buffer.allocUnsafe(maxCompressedRead);
  const { bytesRead } = await handle.read(comp, 0, maxCompressedRead, dataOffset);
  const slice = comp.subarray(0, bytesRead);

  return new Promise<string | null>(resolve => {
    const chunks: Buffer[] = [];
    let outLen = 0;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      resolve(chunks.length ? Buffer.concat(chunks).subarray(0, maxOutputBytes).toString('utf8') : null);
    };
    const inf = zlib.createInflateRaw();
    inf.on('data', (chunk: Buffer) => {
      chunks.push(chunk);
      outLen += chunk.byteLength;
      if (outLen >= maxOutputBytes) {
        inf.removeAllListeners();
        inf.destroy();
        finish();
      }
    });
    inf.on('end', finish);
    inf.on('error', () => {
      // Truncated compressed stream for prefix extraction still yields valid XML prefix chunks.
      finish();
    });
    inf.end(slice);
  });
}

function parseSharedStrings(xml: string): string[] {
  const strings: string[] = [];
  const siRe = /<si\b[^>]*>([\s\S]*?)<\/si>/g;
  const tRe = /<t\b[^>]*>([\s\S]*?)<\/t>/g;
  let m: RegExpExecArray | null;
  while ((m = siRe.exec(xml)) !== null && strings.length < TABLE_PROFILE_LIMITS.maxSharedStrings) {
    let text = '';
    tRe.lastIndex = 0;
    let tm: RegExpExecArray | null;
    while ((tm = tRe.exec(m[1]!)) !== null) {
      text += decodeXML(tm[1]!);
    }
    strings.push(text.trim());
  }
  return strings;
}

function parseSheetHeaderSummary(xml: string, sharedStrings: string[]): { dimension?: string; headers: string[] } {
  const dimMatch = /<dimension\b[^>]*\bref="([^"]+)"/.exec(xml);
  const dimension = dimMatch ? dimMatch[1] : undefined;
  const rowMatch = /<row\b[^>]*>([\s\S]*?)<\/row>/.exec(xml);
  const headers: string[] = [];
  if (rowMatch) {
    const cellRe = /<c\b([^>]*)>([\s\S]*?)<\/c>/g;
    let cm: RegExpExecArray | null;
    while ((cm = cellRe.exec(rowMatch[1]!)) !== null && headers.length < TABLE_PROFILE_LIMITS.maxColumns) {
      const attrs = cm[1] ?? '';
      const body = cm[2] ?? '';
      const typeMatch = /\bt="([^"]+)"/.exec(attrs);
      const cellType = typeMatch ? typeMatch[1] : '';
      let val = '';
      if (cellType === 's') {
        const vm = /<v[^>]*>(\d+)<\/v>/.exec(body);
        if (vm) val = sharedStrings[Number(vm[1])] ?? '';
      } else if (cellType === 'inlineStr') {
        const tm = /<t[^>]*>([\s\S]*?)<\/t>/.exec(body);
        if (tm) val = decodeXML(tm[1]!).trim();
      } else {
        const vm = /<v[^>]*>([\s\S]*?)<\/v>/.exec(body);
        if (vm) val = decodeXML(vm[1]!).trim();
      }
      if (val) headers.push(val.slice(0, 48));
    }
  }
  return { ...(dimension ? { dimension } : {}), headers };
}

export async function profileXlsxFile(absPath: string, relPath: string): Promise<WorkbookProfile | null> {
  if (!relPath.toLowerCase().endsWith('.xlsx')) return null;
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(absPath, 'r');
    const st = await handle.stat();
    if (!st.isFile()) return null;
    const entries = await readZipEntries(handle, st.size);
    if (!entries) return null;

    const wbEntry = entries.get('xl/workbook.xml');
    if (!wbEntry) return null;
    const wbXml = await readZipEntryPrefix(handle, wbEntry, 256 * 1024);
    if (!wbXml) return null;

    const relsMap = new Map<string, string>();
    const relsEntry = entries.get('xl/_rels/workbook.xml.rels');
    if (relsEntry) {
      const relsXml = await readZipEntryPrefix(handle, relsEntry, 256 * 1024);
      if (relsXml) {
        const relRe = /<Relationship\b([^>]+)\/?>/g;
        let rm: RegExpExecArray | null;
        while ((rm = relRe.exec(relsXml)) !== null) {
          const attrs = rm[1] ?? '';
          const id = /\bId="([^"]+)"/.exec(attrs)?.[1];
          const target = /\bTarget="([^"]+)"/.exec(attrs)?.[1];
          if (id && target) {
            const cleanTarget = target.replace(/^\/+/, '');
            relsMap.set(id, cleanTarget.startsWith('xl/') ? cleanTarget : `xl/${cleanTarget}`);
          }
        }
      }
    }

    const sheetSpecs: Array<{ name: string; target?: string }> = [];
    const sheetRe = /<sheet\b([^>]+)\/?>/g;
    let sm: RegExpExecArray | null;
    while ((sm = sheetRe.exec(wbXml)) !== null) {
      const attrs = sm[1] ?? '';
      const name = /\bname="([^"]+)"/.exec(attrs)?.[1];
      const rid = /\b(?:r:id|id)="([^"]+)"/.exec(attrs)?.[1];
      if (name) sheetSpecs.push({ name: decodeXML(name).slice(0, 64), target: rid ? relsMap.get(rid) : undefined });
    }
    if (!sheetSpecs.length) return null;

    let sharedStrings: string[] = [];
    const ssEntry = entries.get('xl/sharedStrings.xml');
    if (ssEntry) {
      const ssXml = await readZipEntryPrefix(handle, ssEntry, TABLE_PROFILE_LIMITS.maxSharedStringsBytes);
      if (ssXml) sharedStrings = parseSharedStrings(ssXml);
    }

    const sheets: WorkbookSheetSummary[] = [];
    for (let i = 0; i < Math.min(sheetSpecs.length, TABLE_PROFILE_LIMITS.maxSheetsPerWorkbook); i++) {
      const spec = sheetSpecs[i]!;
      const targetPath = spec.target ?? `xl/worksheets/sheet${i + 1}.xml`;
      const sheetEntry = entries.get(targetPath);
      if (!sheetEntry) {
        sheets.push({ name: spec.name, headers: [] });
        continue;
      }
      const sheetXml = await readZipEntryPrefix(handle, sheetEntry, TABLE_PROFILE_LIMITS.maxSheetHeadBytes);
      const parsed = sheetXml ? parseSheetHeaderSummary(sheetXml, sharedStrings) : { headers: [] };
      sheets.push({ name: spec.name, ...parsed });
    }

    return {
      path: relPath,
      sheetCount: sheetSpecs.length,
      sheets,
    };
  } catch {
    return null;
  } finally {
    await handle?.close().catch(() => {});
  }
}
