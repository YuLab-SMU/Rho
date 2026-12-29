import { createHash } from 'node:crypto';
import {
  diffTableSnapshots,
  extractKeyedCellTransitions,
  type ColumnTransitionSummary,
  type DiffTableSnapshotsOptions,
  type ProfileDiffLimits,
  type TableSnapshotDiff,
} from '@rho-workspace/plugin-tables/profile-diff';
import type {
  TableTransitionColumnHighlight,
  TableTransitionRowChange,
  TableTransitionSummary,
} from './graph-read-types.js';
import {
  isSupportedTabularPath,
  TABLE_PROFILE_LIMITS,
  type ComputeTableTransitionOptions,
  type TableTransitionTargetSpec,
} from './table-profile-core.js';

export {
  isSupportedTabularPath,
  profileTabularFile,
  profileXlsxFile,
  TABLE_PROFILE_LIMITS,
  tableDigest,
  verifiedKeySubset,
  type ColumnDistributionSummary,
  type ComputeTableTransitionOptions,
  type TableProfile,
  type TableTransitionColumnHighlight,
  type TableTransitionRowChange,
  type TableTransitionStatus,
  type TableTransitionSummary,
  type TableTransitionTargetSpec,
  type TruncatedReason,
  type WorkbookProfile,
  type WorkbookSheetSummary,
} from './table-profile-core.js';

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
