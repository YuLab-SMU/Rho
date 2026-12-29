import path from 'node:path';
import {
  compareNumericValues,
  compareParsedNumeric,
  formatCanonicalNumeric,
  parseExactNumeric,
  type NumericMatchKind,
  type NumericRoundingMode,
} from '@rho-workspace/plugin-contracts/numeric';
import {
  diffTableSnapshots,
  type ProfileDiffLimits,
  type TableSnapshotDiff,
} from '@rho-workspace/plugin-tables/profile-diff';
import type { RunEvidence } from '../run-evidence.js';
import type { ExecutionSupport } from './execution.js';
import {
  computeTableTransitionSummary,
  type TableTransitionSummary,
  type TableTransitionTargetSpec,
} from './table-profile.js';

type Comparison = NonNullable<ExecutionSupport['comparisons']>[number];
type Change = Comparison['changes'][number];
export type CheckedRun = {
  key: string; operationId: string; requestId: string; acceptedAt: string; evidence: RunEvidence;
};

export interface SharedWorkspaceBoundary {
  isolationStatus: 'unisolated-shared-workspace';
  sharedInputFiles: string[];
  sharedMutableDirectories: string[];
  sharedMutableFiles: string[];
  unisolatedEnvironmentFactors: string[];
  disclosure: string;
}

export interface BranchTableSnapshot {
  path: string;
  version?: string;
  sha256?: string;
  bytes?: Uint8Array | string | null;
  delimiter?: ',' | '\t' | ';';
  entityKey?: string | readonly string[];
  bytesTruncated?: boolean;
}

export interface BranchNoteLineChange {
  line: number;
  before?: string;
  text: string;
}

export interface BranchResultVersion {
  id: string;
  label?: string;
  kind?: 'run' | 'note-branch' | 'snapshot';
  acceptedAt?: string;
  author?: string;
  run?: CheckedRun;
  tables?: readonly BranchTableSnapshot[];
  variables?: Readonly<Record<string, unknown>>;
  noteChanges?: readonly BranchNoteLineChange[];
  inputFiles?: readonly string[];
  mutableDirectories?: readonly string[];
  mutableFiles?: readonly string[];
  environmentFactors?: readonly string[];
}

export interface VariableDiffEntry {
  name: string;
  status: 'unchanged' | 'changed' | 'added' | 'removed';
  before?: string | null;
  after?: string | null;
  matchKind?: NumericMatchKind;
  reportedScale?: number;
  roundingMode?: NumericRoundingMode;
  numericDelta?: number | null;
}

export interface VariableComparisonSummary {
  comparedCount: number;
  unchangedCount: number;
  changedCount: number;
  addedCount: number;
  removedCount: number;
  entries: VariableDiffEntry[];
}

export interface BranchTableComparison {
  path: string;
  presence: 'both' | 'left-only' | 'right-only';
  transition: TableTransitionSummary;
  diff: TableSnapshotDiff | null;
  changed: boolean;
}

export interface BranchNoteLineDiff {
  line: number;
  before?: string;
  leftText?: string;
  rightText?: string;
  status: 'left-only' | 'right-only' | 'identical' | 'conflict';
}

export interface CompareBranchResultsOptions {
  limits?: Partial<ProfileDiffLimits>;
  includeRowChanges?: boolean;
  targetsByPath?: Readonly<Record<string, readonly TableTransitionTargetSpec[]>>;
  sharedInputFiles?: readonly string[];
  sharedMutableDirectories?: readonly string[];
  sharedMutableFiles?: readonly string[];
  environmentFactors?: readonly string[];
}

export interface BranchResultComparison {
  left: { id: string; label: string; kind: 'run' | 'note-branch' | 'snapshot'; acceptedAt?: string; author?: string };
  right: { id: string; label: string; kind: 'run' | 'note-branch' | 'snapshot'; acceptedAt?: string; author?: string };
  tableComparisons: BranchTableComparison[];
  variableComparison: VariableComparisonSummary;
  noteLineDiffs: BranchNoteLineDiff[];
  executionComparison?: Comparison;
  hasOutputChanges: boolean;
  sharedWorkspaceBoundary: SharedWorkspaceBoundary;
  unisolatedState: SharedWorkspaceBoundary;
  summaryLine: string;
}

export interface NoteBranchRoundInput {
  branches: ReadonlyArray<{
    changeId: string;
    label?: string;
    author?: string;
    at?: string;
    changes: readonly BranchNoteLineChange[];
    sources?: ReadonlyArray<{ id: string; version: string; path?: string }>;
  }>;
}

export interface NoteBranchRoundComparison {
  comparisons: BranchResultComparison[];
  sharedWorkspaceBoundary: SharedWorkspaceBoundary;
  unisolatedState: SharedWorkspaceBoundary;
}

const SHARED_WORKSPACE_DISCLOSURE =
  'Both versions executed in the same shared project directory without filesystem, environment, or process separation. '
  + 'Shared input files, mutable workspace directories, environment variables, and installed libraries may carry side effects between versions.';

const DEFAULT_UNISOLATED_ENV_FACTORS = [
  'shared project working directory',
  'shared environment variables and process state',
  'shared language runtimes and installed package libraries',
] as const;

function observations(e: RunEvidence) {
  const items = new Map<string, Pick<Change, 'kind' | 'name' | 'observed' | 'via'> & { fact: Change['before'] }>();
  function add(kind: Change['kind'], name: string, sha256: string | null, version: string | null = null, observed = false, via?: string[]) {
    items.set(JSON.stringify([observed, via, kind, name]),
      { kind, name, ...(via ? { via } : {}), ...(observed ? { observed: true } : {}), fact: { version, sha256 } });
  }
  add('code', 'Submitted code', e.codeSha256);
  add('executor', 'Executor configuration', e.executorConfigSha256);
  if (e.runtime) add('runtime', 'R', null, e.runtime.version + ' · ' + e.runtime.platform);
  for (const f of e.dependencies?.files ?? []) add('file', f.path, f.sha256);
  for (const p of e.dependencies?.packages ?? []) add('package', p.name, p.sha256 ?? null, p.version);
  for (const s of e.dependencies?.settings ?? []) add('setting', s.name, s.sha256);
  if (e.observation) {
    const { runtime, items } = e.observation;
    add('runtime', 'R', null, runtime.version + ' · ' + runtime.platform, true);
    for (const item of items) add(item.kind, item.name, item.sha256, item.version, true, item.via);
  }
  return items;
}

function compare(a: CheckedRun, b: CheckedRun, output: string): Comparison {
  const endpoint = ({ operationId, requestId, acceptedAt, evidence }: CheckedRun) => ({
    operationId, requestId, acceptedAt, outputSha256: evidence.outputs.find(o => o.path === output)!.sha256,
  });
  const from = endpoint(a), to = endpoint(b);
  const left = observations(a.evidence), right = observations(b.evidence);
  const changes: Change[] = [];
  const reports = a.evidence.dependencies && b.evidence.dependencies;
  const observedPair = a.evidence.observation && b.evidence.observation;
  let coverage: Comparison['coverage'] = reports ? 'reported' : 'unknown';
  if (observedPair) coverage = a.evidence.observation?.partial || b.evidence.observation?.partial ? 'partial' : 'observed';
  for (const key of new Set([...left.keys(), ...right.keys()])) {
    const old = left.get(key), next = right.get(key);
    const before = old?.fact ?? null, after = next?.fact ?? null;
    if (before?.version === after?.version && before?.sha256 === after?.sha256) continue;
    const { kind, name, observed, via } = (old ?? next)!;
    // A newly reported item may always have been present. Absent evidence
    // cannot establish that a package was added or a setting was removed.
    if (observed ? !observedPair : !reports && ['file', 'package', 'setting'].includes(kind)) continue;
    if (coverage !== 'unknown' && (!before || !after || !!before.sha256 !== !!after.sha256)) coverage = 'partial';
    // The other caller may not have been visible. Its absence alone
    // cannot establish an addition, deletion or move between processes.
    if ((via || kind === 'function' || kind === 'library' || kind === 'native') && (!before || !after)) continue;
    changes.push({ kind, name, before, after, ...(observed ? { observed } : {}), ...(via ? { via } : {}) });
  }
  return { from, to, output, outputChanged: from.outputSha256 !== to.outputSha256, coverage, changes };
}

// Anchor each series to its latest byte match. Compare in acceptance order,
// without inferring finish order, a parent relationship or a unique cause.
export function compareRuns(runs: CheckedRun[], result: ExecutionSupport, maximum: number) {
  const seen = new Set<string>();
  const ordered = [...runs].sort((a, b) => b.acceptedAt.localeCompare(a.acceptedAt) || b.requestId.localeCompare(a.requestId));
  const comparisons: Comparison[] = [];
  for (const [start, anchor] of ordered.entries()) {
    for (const match of result.matches.filter(m => m.requestId === anchor.requestId)) {
      const series = anchor.key + '/' + match.output;
      if (seen.has(series)) continue;
      seen.add(series);
      let next = anchor;
      for (const previous of ordered.slice(start + 1)) {
        if (previous.key !== anchor.key || !previous.evidence.outputs.some(o => o.path === match.output)) continue;
        if (comparisons.length >= maximum) { result.truncated = true; break; }
        comparisons.push(compare(previous, next, match.output));
        next = previous;
      }
    }
  }
  if (comparisons.length) result.comparisons = comparisons.reverse().sort((a, b) => a.to.acceptedAt.localeCompare(b.to.acceptedAt));
}

function normalizeRelativePosix(raw: string): string | null {
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  if (!cleaned) return '.';
  if (cleaned === '.') return '.';
  if (cleaned.startsWith('/') || /^[A-Za-z]:/.test(cleaned)) return null;
  const parts = cleaned.split('/');
  if (parts.some(p => !p || p === '..' || p === '.')) return null;
  return cleaned;
}

function parentDirPosix(relPath: string): string {
  const dir = path.posix.dirname(relPath);
  return dir === '' ? '.' : dir;
}

function collectVersionInputs(version: BranchResultVersion): Set<string> {
  const out = new Set<string>();
  const add = (p: string | null | undefined) => {
    if (!p) return;
    const norm = normalizeRelativePosix(p);
    if (norm && norm !== '.') out.add(norm);
  };
  for (const p of version.inputFiles ?? []) add(p);
  for (const inp of version.run?.evidence.inputs ?? []) add(inp.path);
  for (const dep of version.run?.evidence.dependencies?.files ?? []) add(dep.path);
  for (const obs of version.run?.evidence.observation?.items ?? []) {
    if (obs.kind === 'file' || obs.kind === 'child') add(obs.name);
  }
  return out;
}

function collectVersionOutputs(version: BranchResultVersion): Set<string> {
  const out = new Set<string>();
  const add = (p: string | null | undefined) => {
    if (!p) return;
    const norm = normalizeRelativePosix(p);
    if (norm && norm !== '.') out.add(norm);
  };
  for (const t of version.tables ?? []) add(t.path);
  for (const o of version.run?.evidence.outputs ?? []) add(o.path);
  for (const m of version.mutableFiles ?? []) add(m);
  return out;
}

function collectVersionMutableDirs(version: BranchResultVersion, outputs: ReadonlySet<string>): Set<string> {
  const out = new Set<string>(['.']);
  for (const d of version.mutableDirectories ?? []) {
    const norm = normalizeRelativePosix(d);
    if (norm) out.add(norm);
  }
  for (const file of outputs) out.add(parentDirPosix(file));
  return out;
}

/**
 * Mandatory shared-state disclosure for multi-version / branch comparisons.
 * Always states `isolationStatus: 'unisolated-shared-workspace'` and enumerates shared
 * input files and mutable workspace directories without claiming isolation.
 */
export function buildSharedWorkspaceBoundary(
  left: BranchResultVersion,
  right: BranchResultVersion,
  extra: Pick<CompareBranchResultsOptions, 'sharedInputFiles' | 'sharedMutableDirectories' | 'sharedMutableFiles' | 'environmentFactors'> = {},
): SharedWorkspaceBoundary {
  const leftInputs = collectVersionInputs(left);
  const rightInputs = collectVersionInputs(right);
  const sharedInputs = new Set<string>();
  for (const p of leftInputs) if (rightInputs.has(p)) sharedInputs.add(p);
  for (const p of extra.sharedInputFiles ?? []) {
    const norm = normalizeRelativePosix(p);
    if (norm && norm !== '.') sharedInputs.add(norm);
  }

  const leftOutputs = collectVersionOutputs(left);
  const rightOutputs = collectVersionOutputs(right);
  const sharedFiles = new Set<string>();
  for (const p of leftOutputs) if (rightOutputs.has(p)) sharedFiles.add(p);
  for (const p of extra.sharedMutableFiles ?? []) {
    const norm = normalizeRelativePosix(p);
    if (norm && norm !== '.') sharedFiles.add(norm);
  }

  const leftDirs = collectVersionMutableDirs(left, leftOutputs);
  const rightDirs = collectVersionMutableDirs(right, rightOutputs);
  const sharedDirs = new Set<string>(['.']);
  for (const d of leftDirs) if (rightDirs.has(d)) sharedDirs.add(d);
  for (const d of extra.sharedMutableDirectories ?? []) {
    const norm = normalizeRelativePosix(d);
    if (norm) sharedDirs.add(norm);
  }
  for (const p of sharedInputs) {
    const parent = parentDirPosix(p);
    if (parent !== '.') sharedDirs.add(parent);
  }

  const envFactors = new Set<string>(DEFAULT_UNISOLATED_ENV_FACTORS);
  for (const f of [...(left.environmentFactors ?? []), ...(right.environmentFactors ?? []), ...(extra.environmentFactors ?? [])]) {
    if (f.trim()) envFactors.add(f.trim());
  }

  return {
    isolationStatus: 'unisolated-shared-workspace',
    sharedInputFiles: [...sharedInputs].sort(),
    sharedMutableDirectories: [...sharedDirs].sort(),
    sharedMutableFiles: [...sharedFiles].sort(),
    unisolatedEnvironmentFactors: [...envFactors],
    disclosure: SHARED_WORKSPACE_DISCLOSURE,
  };
}

function serializeVariableValue(value: unknown): string | null {
  if (value === undefined) return null;
  if (value === null) return 'null';
  if (typeof value === 'number') return Object.is(value, -0) ? '-0' : String(value);
  if (typeof value === 'string') return value;
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  try { return JSON.stringify(value); } catch { return String(value); }
}

/** Compare scalar/structured variable snapshots across two runs or branches using WP-01 exact numeric semantics. */
export function compareVariableSnapshots(
  before: Readonly<Record<string, unknown>> = {},
  after: Readonly<Record<string, unknown>> = {},
): VariableComparisonSummary {
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])].sort();
  const entries: VariableDiffEntry[] = [];
  let unchangedCount = 0, changedCount = 0, addedCount = 0, removedCount = 0;

  for (const name of keys) {
    const hasLeft = Object.prototype.hasOwnProperty.call(before, name) && before[name] !== undefined;
    const hasRight = Object.prototype.hasOwnProperty.call(after, name) && after[name] !== undefined;
    const rawBefore = hasLeft ? serializeVariableValue(before[name]) : null;
    const rawAfter = hasRight ? serializeVariableValue(after[name]) : null;

    if (!hasLeft && hasRight) {
      addedCount++;
      entries.push({ name, status: 'added', before: null, after: rawAfter });
      continue;
    }
    if (hasLeft && !hasRight) {
      removedCount++;
      entries.push({ name, status: 'removed', before: rawBefore, after: null });
      continue;
    }

    const leftVal = before[name];
    const rightVal = after[name];
    const bothScalarNumericLike = (typeof leftVal === 'number' || typeof leftVal === 'string')
      && (typeof rightVal === 'number' || typeof rightVal === 'string');

    if (bothScalarNumericLike) {
      const parsedL = parseExactNumeric(leftVal);
      const parsedR = parseExactNumeric(rightVal);
      if (parsedL.kind === 'number' && parsedR.kind === 'number') {
        const cmp = compareNumericValues(parsedL, parsedR);
        const exactSame = compareParsedNumeric(parsedL, parsedR) === 0;
        const nL = Number(formatCanonicalNumeric(parsedL));
        const nR = Number(formatCanonicalNumeric(parsedR));
        const numericDelta = Number.isFinite(nL) && Number.isFinite(nR) ? (nR - nL === 0 ? 0 : nR - nL) : null;
        if (exactSame) {
          unchangedCount++;
          entries.push({ name, status: 'unchanged', before: rawBefore, after: rawAfter, matchKind: 'exact', numericDelta: 0 });
        } else {
          changedCount++;
          entries.push({
            name,
            status: 'changed',
            before: rawBefore,
            after: rawAfter,
            matchKind: cmp.status,
            ...(cmp.reportedScale !== undefined ? { reportedScale: cmp.reportedScale } : {}),
            ...(cmp.roundingMode ? { roundingMode: cmp.roundingMode } : {}),
            numericDelta,
          });
        }
        continue;
      }
      if (parsedL.kind === 'non-finite' && parsedR.kind === 'non-finite') {
        const cmp = compareNumericValues(parsedL, parsedR);
        if (cmp.status === 'exact') {
          unchangedCount++;
          entries.push({ name, status: 'unchanged', before: rawBefore, after: rawAfter, matchKind: 'exact', numericDelta: null });
        } else {
          changedCount++;
          entries.push({ name, status: 'changed', before: rawBefore, after: rawAfter, matchKind: 'conflict', numericDelta: null });
        }
        continue;
      }
    }

    if (rawBefore === rawAfter) {
      unchangedCount++;
      entries.push({ name, status: 'unchanged', before: rawBefore, after: rawAfter, matchKind: 'exact' });
    } else {
      changedCount++;
      entries.push({ name, status: 'changed', before: rawBefore, after: rawAfter, matchKind: 'conflict' });
    }
  }

  return { comparedCount: keys.length, unchangedCount, changedCount, addedCount, removedCount, entries };
}

function compareNoteLines(
  leftChanges: readonly BranchNoteLineChange[] = [],
  rightChanges: readonly BranchNoteLineChange[] = [],
): BranchNoteLineDiff[] {
  const leftMap = new Map(leftChanges.map(c => [c.line, c]));
  const rightMap = new Map(rightChanges.map(c => [c.line, c]));
  const lines = [...new Set([...leftMap.keys(), ...rightMap.keys()])].sort((a, b) => a - b);
  return lines.map(line => {
    const l = leftMap.get(line), r = rightMap.get(line);
    const before = l?.before ?? r?.before;
    if (l && !r) return { line, ...(before !== undefined ? { before } : {}), leftText: l.text, status: 'left-only' as const };
    if (!l && r) return { line, ...(before !== undefined ? { before } : {}), rightText: r.text, status: 'right-only' as const };
    return {
      line,
      ...(before !== undefined ? { before } : {}),
      leftText: l!.text,
      rightText: r!.text,
      status: l!.text === r!.text ? 'identical' as const : 'conflict' as const,
    };
  });
}

function encodingForTablePath(relPath: string): 'csv' | 'tsv' {
  const lower = relPath.toLowerCase();
  return lower.endsWith('.tsv') || lower.endsWith('.tab') ? 'tsv' : 'csv';
}

function compareTablePair(
  relPath: string,
  left: BranchTableSnapshot | undefined,
  right: BranchTableSnapshot | undefined,
  options: CompareBranchResultsOptions,
): BranchTableComparison {
  if (!left && right) {
    return {
      path: relPath,
      presence: 'right-only',
      transition: {
        path: relPath,
        status: 'historical-snapshot-unavailable',
        historicalSnapshotUnavailable: true,
        unavailableReason: `Table ${relPath} exists only in the right version.`,
        ...(right.version ? { currentVersion: right.version } : {}),
        ...(right.sha256 ? { currentSha256: right.sha256 } : {}),
        exact: false,
        addedColumns: [],
        removedColumns: [],
        columnChanges: [],
        summaryLine: `${relPath}: present only in the right version.`,
      },
      diff: null,
      changed: true,
    };
  }
  if (left && !right) {
    return {
      path: relPath,
      presence: 'left-only',
      transition: {
        path: relPath,
        status: 'current-unavailable',
        unavailableReason: `Table ${relPath} exists only in the left version.`,
        ...(left.version ? { boundVersion: left.version } : {}),
        ...(left.sha256 ? { boundSha256: left.sha256 } : {}),
        exact: false,
        addedColumns: [],
        removedColumns: [],
        columnChanges: [],
        summaryLine: `${relPath}: present only in the left version.`,
      },
      diff: null,
      changed: true,
    };
  }

  const l = left!, r = right!;
  const targets = options.targetsByPath?.[relPath];
  const transition = computeTableTransitionSummary(l.bytes, r.bytes, {
    path: relPath,
    boundVersion: l.version,
    currentVersion: r.version,
    boundSha256: l.sha256,
    currentSha256: r.sha256,
    entityKey: l.entityKey ?? r.entityKey,
    newEntityKey: r.entityKey,
    oldDelimiter: l.delimiter,
    newDelimiter: r.delimiter,
    oldBytesTruncated: l.bytesTruncated,
    newBytesTruncated: r.bytesTruncated,
    targets,
    limits: options.limits,
  });

  let diff: TableSnapshotDiff | null = null;
  if (l.bytes !== null && l.bytes !== undefined && r.bytes !== null && r.bytes !== undefined
    && transition.status !== 'unsupported-format') {
    try {
      diff = diffTableSnapshots(l.bytes, r.bytes, {
        encoding: encodingForTablePath(relPath),
        ...(l.entityKey ?? r.entityKey ? { entityKey: l.entityKey ?? r.entityKey } : {}),
        ...(r.entityKey ? { newEntityKey: r.entityKey } : {}),
        ...(l.delimiter ? { oldDelimiter: l.delimiter } : {}),
        ...(r.delimiter ? { newDelimiter: r.delimiter } : {}),
        limits: options.limits,
        includeRowChanges: options.includeRowChanges ?? false,
      });
    } catch {
      diff = null;
    }
  }

  const changed = transition.status === 'computed'
    ? (transition.rowsOld !== transition.rowsNew
      || (transition.changedRows ?? 0) > 0
      || (transition.addedKeys ?? 0) > 0
      || (transition.removedKeys ?? 0) > 0
      || transition.addedColumns.length > 0
      || transition.removedColumns.length > 0
      || transition.columnChanges.length > 0)
    : transition.status !== 'unchanged';

  return { path: relPath, presence: 'both', transition, diff, changed };
}

/**
 * Pure multi-version / branch result comparison combining WP-04 `diffTableSnapshots`,
 * WP-10 `computeTableTransitionSummary`, WP-01 variable snapshot comparison, note-branch
 * line diffs, and mandatory `unisolated-shared-workspace` disclosure.
 */
export function compareBranchResults(
  left: BranchResultVersion,
  right: BranchResultVersion,
  options: CompareBranchResultsOptions = {},
): BranchResultComparison {
  const leftTables = new Map((left.tables ?? []).map(t => [t.path, t]));
  const rightTables = new Map((right.tables ?? []).map(t => [t.path, t]));
  const allTablePaths = [...new Set([...leftTables.keys(), ...rightTables.keys()])].sort();

  const tableComparisons = allTablePaths.map(relPath =>
    compareTablePair(relPath, leftTables.get(relPath), rightTables.get(relPath), options),
  );
  const variableComparison = compareVariableSnapshots(left.variables, right.variables);
  const noteLineDiffs = compareNoteLines(left.noteChanges, right.noteChanges);

  let executionComparison: Comparison | undefined;
  if (left.run && right.run) {
    const commonOutput = left.run.evidence.outputs.find(o =>
      right.run!.evidence.outputs.some(rOut => rOut.path === o.path),
    );
    if (commonOutput) executionComparison = compare(left.run, right.run, commonOutput.path);
  }

  const sharedWorkspaceBoundary = buildSharedWorkspaceBoundary(left, right, options);
  const changedTables = tableComparisons.filter(t => t.changed).length;
  const hasOutputChanges = changedTables > 0
    || variableComparison.changedCount > 0
    || variableComparison.addedCount > 0
    || variableComparison.removedCount > 0
    || Boolean(executionComparison?.outputChanged)
    || noteLineDiffs.some(d => d.status !== 'identical');

  const summaryParts: string[] = [];
  if (tableComparisons.length > 0) {
    summaryParts.push(`${changedTables}/${tableComparisons.length} table(s) changed`);
  }
  if (variableComparison.comparedCount > 0) {
    summaryParts.push(
      `${variableComparison.changedCount} variable(s) changed`
      + (variableComparison.addedCount ? `, +${variableComparison.addedCount} added` : '')
      + (variableComparison.removedCount ? `, -${variableComparison.removedCount} removed` : ''),
    );
  }
  if (noteLineDiffs.length > 0) {
    const conflicts = noteLineDiffs.filter(d => d.status === 'conflict').length;
    summaryParts.push(`${noteLineDiffs.length} note line(s) (${conflicts} conflict(s))`);
  }
  summaryParts.push(
    `unisolated shared workspace (${sharedWorkspaceBoundary.sharedInputFiles.length} shared input(s), `
    + `${sharedWorkspaceBoundary.sharedMutableDirectories.length} shared mutable dir(s))`,
  );

  return {
    left: {
      id: left.id,
      label: left.label ?? left.id,
      kind: left.kind ?? (left.run ? 'run' : left.noteChanges ? 'note-branch' : 'snapshot'),
      ...(left.acceptedAt ? { acceptedAt: left.acceptedAt } : {}),
      ...(left.author ? { author: left.author } : {}),
    },
    right: {
      id: right.id,
      label: right.label ?? right.id,
      kind: right.kind ?? (right.run ? 'run' : right.noteChanges ? 'note-branch' : 'snapshot'),
      ...(right.acceptedAt ? { acceptedAt: right.acceptedAt } : {}),
      ...(right.author ? { author: right.author } : {}),
    },
    tableComparisons,
    variableComparison,
    noteLineDiffs,
    ...(executionComparison ? { executionComparison } : {}),
    hasOutputChanges,
    sharedWorkspaceBoundary,
    unisolatedState: sharedWorkspaceBoundary,
    summaryLine: summaryParts.join('; '),
  };
}

/**
 * Compare consecutive branch pairs in a `note-branches` review round, attaching any
 * per-branch table/variable snapshots and enforcing shared-state disclosure on every pair.
 */
export function compareNoteBranchRound(
  round: NoteBranchRoundInput,
  snapshotsByBranchId: Readonly<Record<string, Partial<BranchResultVersion>>> = {},
  options: CompareBranchResultsOptions = {},
): NoteBranchRoundComparison {
  const versions: BranchResultVersion[] = round.branches.map(b => {
    const extra = snapshotsByBranchId[b.changeId] ?? {};
    const sourcePaths = (b.sources ?? []).map(s => s.path).filter((p): p is string => Boolean(p));
    return {
      id: b.changeId,
      label: extra.label ?? b.label ?? b.changeId,
      kind: 'note-branch',
      acceptedAt: extra.acceptedAt ?? b.at,
      author: extra.author ?? b.author,
      noteChanges: b.changes,
      tables: extra.tables,
      variables: extra.variables,
      run: extra.run,
      inputFiles: [...(extra.inputFiles ?? []), ...sourcePaths],
      mutableDirectories: extra.mutableDirectories,
      mutableFiles: extra.mutableFiles,
      environmentFactors: extra.environmentFactors,
    };
  });

  const comparisons: BranchResultComparison[] = [];
  for (let i = 1; i < versions.length; i++) {
    comparisons.push(compareBranchResults(versions[i - 1]!, versions[i]!, options));
  }

  const sharedInputFiles = new Set<string>(options.sharedInputFiles ?? []);
  const sharedMutableDirectories = new Set<string>(['.', ...(options.sharedMutableDirectories ?? [])]);
  const sharedMutableFiles = new Set<string>(options.sharedMutableFiles ?? []);
  const envFactors = new Set<string>([...DEFAULT_UNISOLATED_ENV_FACTORS, ...(options.environmentFactors ?? [])]);
  for (const c of comparisons) {
    for (const f of c.sharedWorkspaceBoundary.sharedInputFiles) sharedInputFiles.add(f);
    for (const d of c.sharedWorkspaceBoundary.sharedMutableDirectories) sharedMutableDirectories.add(d);
    for (const m of c.sharedWorkspaceBoundary.sharedMutableFiles) sharedMutableFiles.add(m);
    for (const e of c.sharedWorkspaceBoundary.unisolatedEnvironmentFactors) envFactors.add(e);
  }
  const sharedWorkspaceBoundary: SharedWorkspaceBoundary = {
    isolationStatus: 'unisolated-shared-workspace',
    sharedInputFiles: [...sharedInputFiles].sort(),
    sharedMutableDirectories: [...sharedMutableDirectories].sort(),
    sharedMutableFiles: [...sharedMutableFiles].sort(),
    unisolatedEnvironmentFactors: [...envFactors],
    disclosure: SHARED_WORKSPACE_DISCLOSURE,
  };
  return { comparisons, sharedWorkspaceBoundary, unisolatedState: sharedWorkspaceBoundary };
}
