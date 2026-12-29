import fs from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { ProjectPaths } from '@rho-workspace/plugin-files';
import {
  compareNumericValues, compareParsedNumeric, formatCanonicalNumeric, parseExactNumeric,
  type NumericMatchKind, type NumericRoundingMode,
} from '@rho-workspace/plugin-contracts/numeric';
import type {
  ColumnDistributionSummary, ProfileDiffLimits, TableColumnProfile,
} from '@rho-workspace/plugin-tables';
import { markRow, type FigureIndexEntry, type FigureRecord } from '@rho-workspace/plugin-figures';
import {
  extractStaticLiteralParams, type StaticLiteralParamEntry, type StaticLiteralParamsResult,
} from './ast-lineage.js';
import { classifyFigureClaimMatch, type FigureMatchBasis } from './graph-support.js';
import { linksOf } from '../notes-links.js';
import type { Statement } from '../notes-meaning.js';
import { noteUpdateRows } from '../note-update.js';
import type { Claim } from '../work-layers.js';
import type { PathScope, ScriptAstSummary } from '../work-graph.js';

/**
 * Protected resources: cold-read file I/O (`fileBytes`, `totalBytes`), row-table heap
 * (`rows`, `columns`), column-profiler rows (`profileRows`), and figure-mark count
 * (`maxFigureMarks`). Exceeded limits return honest `incomplete` verdicts with reasons.
 */
export const findingLimits = {
  claims: 64, files: 32, fileBytes: 1024 * 1024, totalBytes: 4 * 1024 * 1024,
  rows: noteUpdateRows, columns: 64, fields: 8, inputs: 8,
  profileRows: 50_000, maxFigureMarks: 5_000,
};

export type FindingLimits = typeof findingLimits;
export type FindingLegacyStatus = 'conflict' | 'unknown' | 'match';
export type FindingVerdict = 'unchecked' | 'incomplete' | 'checked-scoped' | 'conflict';
export type FindingMatchKind = NumericMatchKind;
export type FindingCheckScope = 'row' | 'rows' | 'col' | 'param' | 'figure';
export type FindingCoverage = 'full' | 'partial' | 'none';
export type FindingComparisonOp = '=' | '!=' | '<' | '<=' | '>' | '>=';

export interface FindingFieldCheck {
  field: string; scope?: FindingCheckScope; target?: string; operator?: FindingComparisonOp;
  status: FindingLegacyStatus; matchKind: FindingMatchKind;
  reported?: string; actual?: string; reportedScale?: number; roundingMode?: NumericRoundingMode; reason?: string;
}
export interface FindingDeclarationCheck {
  path: string; dependedFields: string[]; param?: string;
  report: FindingLegacyStatus; table: FindingLegacyStatus;
  reportMatchKind?: FindingMatchKind; tableMatchKind?: FindingMatchKind; tableApplicable?: boolean;
  actual?: string; extractionStatus?: 'literal' | 'dynamic' | 'reassigned' | 'missing' | 'parse-error' | 'unavailable'; reason?: string;
}
export interface FindingFigureMarkCheck {
  path: string; revision?: string; matchBasis: FigureMatchBasis | 'none';
  layer?: number; geom?: string; bound: 'mark' | 'group' | 'none' | 'raster';
  status: FindingLegacyStatus; verdict: 'checked-scoped' | 'conflict' | 'incomplete';
  checkedMarkCount: number; matchedClauses: string[]; unmatchedClauses: string[]; reason?: string;
}
export interface FindingCheck {
  status: FindingLegacyStatus; verdict: FindingVerdict; notesSha256: string;
  table?: string; key?: string; keyValue?: string; inputs: string[];
  fields: FindingFieldCheck[]; declarations: FindingDeclarationCheck[];
  checkedFieldsCount: number; applicableFieldsCount: number; exactFieldsCount: number;
  roundedFieldsCount: number; conflictFieldsCount: number; incompleteFieldsCount: number;
  incompleteReasons: string[]; coverage: FindingCoverage; coveredClauses: string[]; uncoveredClauses: string[];
  figureChecks?: FindingFigureMarkCheck[]; redacted?: boolean; problems: string[];
}
export interface FindingCheckGrant { allowTableLiterals?: boolean; allowDeclarationLiterals?: boolean; allowNotesClauses?: boolean }
export interface QuantitativeClause { label: string; value: string; canonicalValue: string; qualifiers: string[]; explicitKey?: string }
export interface ScopedAssertionSpec {
  scope: 'rows' | 'col' | 'param'; field: string; target: string;
  colName?: string; metric?: string; paramName?: string; operator: FindingComparisonOp; expected: string;
}
export interface ParsedFindingCheckSpec {
  key?: { field: string; value: string };
  rowFields: Array<{ field: string; value: string }>;
  scoped: ScopedAssertionSpec[];
}
export interface PartialCoverageInput {
  source: string; fields: readonly FindingFieldCheck[]; tableColumns?: readonly string[];
  matchedRow?: Readonly<Record<string, string>>; figureCoveredLabels?: ReadonlySet<string>;
}
export interface PartialCoverageResult {
  clauses: QuantitativeClause[]; coverage: FindingCoverage; coveredClauses: string[]; uncoveredClauses: string[];
}
export interface FigureInspectionTarget { path: string; revision?: string; matchBasis: FigureMatchBasis | 'none'; record?: FigureRecord | null }
export interface FindingChecksOptions {
  figureRevisions?: readonly FigureIndexEntry[];
  readFigureRecord?: (entry: FigureIndexEntry) => Promise<FigureRecord | null>;
  inspectFiguresWithoutMarker?: boolean;
  profileLimits?: Partial<ProfileDiffLimits>;
}
export interface OfflineFindingDeclarationInput {
  text: string; language: 'r' | 'python' | 'markdown'; staticWrites?: readonly string[]; staticReads?: readonly string[];
}
export interface OfflineFindingCheckInput {
  notesSha256?: string; source: string; citedPaths?: readonly string[];
  tablePath?: string; tableBytes?: Uint8Array | string; tableProfile?: TableColumnProfile | null;
  declarations?: Readonly<Record<string, OfflineFindingDeclarationInput>>;
  figures?: readonly FigureInspectionTarget[];
  limits?: Partial<FindingLimits>; profileLimits?: Partial<ProfileDiffLimits>;
}
export interface ValueComparisonOutcome {
  status: FindingLegacyStatus; matchKind: FindingMatchKind;
  reportedScale?: number; roundingMode?: NumericRoundingMode; reason?: string;
}

// Permission-safe redaction: exposes verdict, counts, matchKinds, coverage and field names
// without leaking raw literal cell or script parameter values from restricted files.
export function summarizeFindingCheckForGrant(check: FindingCheck, grant: FindingCheckGrant = {}): FindingCheck {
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
    ...(figureChecks ? {
      figureChecks: figureChecks.map(fc => ({
        ...fc, matchedClauses: allowNotes ? [...fc.matchedClauses] : [], unmatchedClauses: allowNotes ? [...fc.unmatchedClauses] : [],
      })),
    } : {}),
    ...(!allowTable || !allowDecl || !allowNotes ? { redacted: true } : {}),
  };
}
export const redactFindingCheckValues = (check: FindingCheck): FindingCheck =>
  summarizeFindingCheckForGrant(check, { allowTableLiterals: false, allowDeclarationLiterals: false, allowNotesClauses: true });
export const checkSummary = (check: FindingCheck): FindingCheck => redactFindingCheckValues(check);

const tablePath = (p: string) => /\.(?:csv|tsv)$/i.test(p);
const scriptPath = (p: string) => /\.(?:R|r|py)$/i.test(p);
const methodPath = (p: string) => /\.md$/i.test(p);
const figurePath = (p: string) => /\.(?:png|jpe?g|svg|pdf|webp)$/i.test(p);
const tokenRe = /^[\p{L}\p{N}_.+-]{1,64}$/u;
const LEADING_ZERO_CODE_RE = /^[+-]?0\d+$/;
const MISSING_CELL_RE = /^(?:NA|N\/A|null)$/i;
const marked = (stmt: Statement) => stmt.kind === 'finding' && /\[check\s/.test(stmt.source);
const SUPPORTED_COL_METRICS = new Set([
  'nonzero', 'zeros', 'missing', 'nonfinite', 'valid', 'numeric',
  'pos', 'neg', 'min', 'max', 'median', 'distinct', 'constant',
]);

const legacyStatusOf = (kind: FindingMatchKind): FindingLegacyStatus =>
  kind === 'exact' || kind === 'rounded' ? 'match' : kind === 'conflict' ? 'conflict' : 'unknown';

function stripOptionalQuotes(raw: string): string {
  const t = raw.trim();
  return t.length >= 2 && ((t.startsWith('"') && t.endsWith('"')) || (t.startsWith("'") && t.endsWith("'")))
    ? t.slice(1, -1) : t;
}

/** Three-tier numeric / exact comparison powered by `@rho-workspace/plugin-contracts/numeric`. */
export function compareFindingValue(
  reported: string | undefined,
  actual: string | undefined,
  options: { operator?: FindingComparisonOp; allowNumeric?: boolean; booleanMode?: boolean } = {},
): ValueComparisonOutcome {
  if (reported === undefined || actual === undefined) return { status: 'unknown', matchKind: 'unknown' };
  const op = options.operator ?? '=', repTrim = reported.trim(), actTrim = actual.trim();
  if (!repTrim || !actTrim) return { status: 'unknown', matchKind: 'unknown' };

  if (options.booleanMode) {
    const rb = repTrim.toLowerCase(), ab = actTrim.toLowerCase();
    if ((rb === 'true' || rb === 'false') && (ab === 'true' || ab === 'false')) {
      if (op === '=') return rb === ab ? { status: 'match', matchKind: 'exact' } : { status: 'conflict', matchKind: 'conflict' };
      if (op === '!=') return rb !== ab ? { status: 'match', matchKind: 'exact' } : { status: 'conflict', matchKind: 'conflict' };
      return { status: 'unknown', matchKind: 'unknown', reason: `Ordered operator "${op}" is not applicable to boolean values.` };
    }
  }

  if ((options.allowNumeric ?? true) && !LEADING_ZERO_CODE_RE.test(repTrim) && !LEADING_ZERO_CODE_RE.test(actTrim)) {
    const repParsed = parseExactNumeric(repTrim), actParsed = parseExactNumeric(actTrim);
    if (repParsed.kind === 'missing' || actParsed.kind === 'missing') return { status: 'unknown', matchKind: 'unknown' };
    if (repParsed.kind === 'non-finite' || actParsed.kind === 'non-finite') {
      if (op !== '=') return { status: 'conflict', matchKind: 'conflict', reason: 'Non-finite value cannot satisfy ordered assertion.' };
      const res = compareNumericValues(repParsed, actParsed);
      return { status: legacyStatusOf(res.status), matchKind: res.status };
    }
    if (repParsed.kind === 'number' && actParsed.kind === 'number') {
      if (op === '=') {
        const res = compareNumericValues(repParsed, actParsed);
        return {
          status: legacyStatusOf(res.status), matchKind: res.status,
          ...(res.status === 'rounded' && res.reportedScale !== undefined ? { reportedScale: res.reportedScale } : {}),
          ...(res.status === 'rounded' && res.roundingMode ? { roundingMode: res.roundingMode } : {}),
        };
      }
      const cmp = compareParsedNumeric(actParsed, repParsed);
      const ok = op === '!=' ? cmp !== 0 : op === '<' ? cmp < 0 : op === '<=' ? cmp <= 0 : op === '>' ? cmp > 0 : cmp >= 0;
      return ok ? { status: 'match', matchKind: 'exact' } : { status: 'conflict', matchKind: 'conflict' };
    }
    if (repParsed.kind === 'number' || actParsed.kind === 'number') {
      if (op === '=') return { status: 'conflict', matchKind: 'conflict' };
      if (op === '!=') return { status: 'match', matchKind: 'exact' };
      return { status: 'unknown', matchKind: 'unknown', reason: `Ordered operator "${op}" requires numeric values.` };
    }
  }

  if (op === '=') return actTrim === repTrim ? { status: 'match', matchKind: 'exact' } : { status: 'conflict', matchKind: 'conflict' };
  if (op === '!=') return actTrim !== repTrim ? { status: 'match', matchKind: 'exact' } : { status: 'conflict', matchKind: 'conflict' };
  return { status: 'unknown', matchKind: 'unknown', reason: `Ordered operator "${op}" is not applicable to text values.` };
}

/** Parse one `[check ...]` block: plain `key=val, col=val` stays strictly row-column; `@rows/@col/@param` are scoped. */
export function parseFindingCheckSpec(source: string, maxFields = findingLimits.fields): ParsedFindingCheckSpec | null {
  const body = /\[check\s+([^\[\]\r\n]{1,1024})\]/.exec(source)?.[1];
  if (!body || source.split(/\[check\s/).length !== 2) return null;

  const plain: Array<{ field: string; value: string }> = [];
  const scoped: ScopedAssertionSpec[] = [];
  const seenPlain = new Set<string>(), seenScoped = new Set<string>();

  for (const rawPart of body.split(',')) {
    const part = rawPart.trim();
    if (!part) return null;
    if (part.startsWith('@')) {
      const rowsMatch = /^@rows\s*(<=|>=|!=|=|<|>)\s*(\S+)$/i.exec(part);
      if (rowsMatch) {
        const op = rowsMatch[1] as FindingComparisonOp, expected = rowsMatch[2]!;
        const parsed = parseExactNumeric(expected);
        if (parsed.kind !== 'number' || parsed.sign < 0 || parsed.scale > 0 || seenScoped.has(`rows:${op}`)) return null;
        seenScoped.add(`rows:${op}`);
        scoped.push({ scope: 'rows', field: '@rows', target: '@rows', operator: op, expected });
        continue;
      }
      const colMatch = /^@col\(\s*([^()]{1,128}?)\s*\)\.([a-zA-Z_]\w{0,31})\s*(<=|>=|!=|=|<|>)\s*(\S+)$/i.exec(part);
      if (colMatch) {
        const colName = colMatch[1]!.trim(), metric = colMatch[2]!.toLowerCase();
        const op = colMatch[3] as FindingComparisonOp, expected = stripOptionalQuotes(colMatch[4]!);
        const key = `col:${colName}.${metric}:${op}`;
        if (!colName || !tokenRe.test(expected) || seenScoped.has(key)) return null;
        seenScoped.add(key);
        scoped.push({ scope: 'col', field: `@col(${colName}).${metric}`, target: `${colName}.${metric}`, colName, metric, operator: op, expected });
        continue;
      }
      const paramMatch = /^@param\(\s*([a-zA-Z_][\w.-]{0,63})\s*\)\s*(<=|>=|!=|=|<|>)\s*(\S+)$/i.exec(part);
      if (paramMatch) {
        const paramName = paramMatch[1]!.trim(), op = paramMatch[2] as FindingComparisonOp;
        const expected = stripOptionalQuotes(paramMatch[3]!), key = `param:${paramName}:${op}`;
        if (!expected || expected.length > 128 || seenScoped.has(key)) return null;
        seenScoped.add(key);
        scoped.push({ scope: 'param', field: `@param(${paramName})`, target: paramName, paramName, operator: op, expected });
        continue;
      }
      return null;
    }
    const pair = /^([a-zA-Z_]\w{0,63})\s*=\s*(\S+)$/.exec(part);
    if (!pair || !tokenRe.test(pair[2]!) || seenPlain.has(pair[1]!)) return null;
    seenPlain.add(pair[1]!);
    plain.push({ field: pair[1]!, value: pair[2]! });
  }

  if (plain.length === 1) return null;
  const rowFields = plain.length >= 2 ? plain.slice(1) : [];
  const totalAssertions = rowFields.length + scoped.length;
  if (totalAssertions < 1 || totalAssertions > maxFields) return null;
  return { ...(plain.length >= 2 ? { key: plain[0]! } : {}), rowFields, scoped };
}

/** Extract single-constant literal declarations from a Markdown method file. */
export function extractMethodLiteralParams(text: string): Record<string, StaticLiteralParamEntry> {
  const params: Record<string, StaticLiteralParamEntry> = {};
  let inFence = false;
  text.split(/\r?\n/).forEach((line, i) => {
    if (/^\s*(?:```|~~~)/.test(line)) { inFence = !inFence; return; }
    if (inFence) return;
    const m = /^\s*(?:[-*+]\s+)?([a-zA-Z_]\w{0,63})\s*=\s*(.+?)\s*$/.exec(line);
    if (!m) return;
    const name = m[1]!, raw = m[2]!, lineNo = i + 1;
    if (Object.prototype.hasOwnProperty.call(params, name)) {
      params[name] = { status: 'reassigned', name, line: lineNo, reason: `Parameter "${name}" is declared multiple times in the method file.` };
      return;
    }
    const quoted = /^(['"])([^'"\r\n]{1,256})\1$/.exec(raw);
    if (quoted) params[name] = { status: 'literal', name, value: quoted[2]!, raw, valueKind: 'string', line: lineNo };
    else if (/^(?:true|false)$/i.test(raw)) params[name] = { status: 'literal', name, value: raw.toLowerCase(), raw, valueKind: 'boolean', line: lineNo };
    else if (!LEADING_ZERO_CODE_RE.test(raw) && parseExactNumeric(raw).kind === 'number') params[name] = { status: 'literal', name, value: raw, raw, valueKind: 'number', line: lineNo };
    else params[name] = { status: 'dynamic', name, line: lineNo, reason: `Parameter "${name}" in method file is not a single constant literal.` };
  });
  return params;
}

/** Evaluate `@rows` or `@col(x).metric` against a bounded WP-04 `TableColumnProfile`. */
export function evaluateTableScopedAssertion(
  assertion: ScopedAssertionSpec,
  profile: TableColumnProfile | null,
  unavailableReason?: string,
): FindingFieldCheck {
  const base = { field: assertion.field, scope: assertion.scope, target: assertion.target, operator: assertion.operator, reported: assertion.expected };
  const unknown = (reason: string): FindingFieldCheck => ({ ...base, status: 'unknown', matchKind: 'unknown', reason });
  if (!profile) return unknown(unavailableReason ?? 'Table unavailable, invalid or over the check limit.');
  if (!profile.exact) return unknown(`Table scan truncated (${profile.truncatedReason ?? 'limit'}); exact ${assertion.field} check is incomplete.`);

  if (assertion.scope === 'rows') {
    const actual = String(profile.rowCount);
    return { ...base, actual, ...compareFindingValue(assertion.expected, actual, { operator: assertion.operator, allowNumeric: true }) };
  }
  const colName = assertion.colName ?? '', metric = assertion.metric ?? '';
  if (!SUPPORTED_COL_METRICS.has(metric)) return unknown(`Unsupported column metric "${metric}".`);
  const matches = profile.columns.filter(c => c === colName);
  if (matches.length !== 1) return unknown(matches.length === 0 ? `Column "${colName}" is not present in table.` : `Column "${colName}" is duplicated in table header.`);
  const stats: ColumnDistributionSummary | undefined = profile.columnStats[colName];
  if (!stats || !stats.exact) return unknown(`Exact distribution summary for column "${colName}" is unavailable.`);

  if (metric === 'constant') {
    if (profile.rowCount === 0) return unknown('Table has no data rows.');
    if (stats.constantValue === null) {
      if (assertion.operator === '=') return { ...base, status: 'conflict', matchKind: 'conflict', reason: `Column "${colName}" is not constant across all rows.` };
      return assertion.operator === '!=' ? { ...base, status: 'match', matchKind: 'exact' } : unknown(`Column "${colName}" is not constant.`);
    }
    return { ...base, actual: stats.constantValue, ...compareFindingValue(assertion.expected, stats.constantValue, { operator: assertion.operator, allowNumeric: true }) };
  }
  if (metric === 'missing' || metric === 'nonfinite' || metric === 'valid' || metric === 'numeric') {
    const actual = String(metric === 'missing' ? stats.missingCount : metric === 'nonfinite' ? stats.nonFiniteCount : metric === 'valid' ? stats.validCount : stats.numericCount);
    return { ...base, actual, ...compareFindingValue(assertion.expected, actual, { operator: assertion.operator, allowNumeric: true }) };
  }
  if (stats.validCount > stats.numericCount) return unknown(`Column "${colName}" contains non-numeric text; numeric metric "${metric}" is incomplete.`);
  if (metric === 'nonzero' || metric === 'zeros' || metric === 'pos' || metric === 'neg') {
    const actual = String(metric === 'nonzero' ? stats.posCount + stats.negCount : metric === 'zeros' ? stats.zeroCount : metric === 'pos' ? stats.posCount : stats.negCount);
    return { ...base, actual, ...compareFindingValue(assertion.expected, actual, { operator: assertion.operator, allowNumeric: true }) };
  }
  if (metric === 'distinct') {
    if (stats.distinctCapped) return unknown(`Distinct numeric count for column "${colName}" exceeded profiler cap.`);
    const actual = String(stats.distinctNumericCount);
    return { ...base, actual, ...compareFindingValue(assertion.expected, actual, { operator: assertion.operator, allowNumeric: true }) };
  }
  const statVal = metric === 'min' ? stats.min : metric === 'max' ? stats.max : stats.medianApprox;
  if (statVal === null) return unknown(`Exact "${metric}" is unavailable for column "${colName}".`);
  return { ...base, actual: statVal, ...compareFindingValue(assertion.expected, statVal, { operator: assertion.operator, allowNumeric: true }) };
}

// --- Quantitative clause extraction & partial coverage detection ---

const PROSE_STOP_WORDS = new Set([
  'the', 'a', 'an', 'of', 'in', 'on', 'at', 'to', 'for', 'by', 'from', 'with', 'as',
  'is', 'are', 'was', 'were', 'be', 'been', 'being', 'has', 'have', 'had', 'that',
  'which', 'who', 'whom', 'this', 'these', 'those', 'there', 'their', 'its', 'and',
  'or', 'but', 'while', 'whereas', 'including', 'about', 'around', 'approximately',
  'recorded', 'showed', 'shows', 'found', 'contains', 'contained', 'reported', 'equals',
  'finding', 'result', 'results',
]);
const CLAUSE_RESET_VERBS_RE = /\b(?:recorded|showed|shows|found|contains|contained|reported|had|has|have|with)\b/gi;
const GENERIC_COUNT_TOKENS = new Set([
  'n', 'count', 'counts', 'total', 'totals', 'row', 'rows', 'sample', 'samples',
  'observation', 'observations', 'ride', 'rides', 'trip', 'trips', 'record', 'records',
  'case', 'cases', 'item', 'items', 'entry', 'entries', 'value', 'values', 'num', 'number',
  '总计', '总数', '总骑行', '骑行', '样本', '样本数', '观测',
]);
const BILINGUAL_SYNONYMS: Record<string, string[]> = {
  '会员': ['member'], '会员骑行': ['member', 'ride'], '非会员': ['casual', 'nonmember'], '普通用户': ['casual'],
  '总骑行': ['total', 'ride', 'trip'], '总计': ['total'], '总数': ['total', 'count'], '骑行': ['ride', 'trip'],
  '样本': ['sample', 'n'], '样本数': ['sample', 'n'], '均值': ['mean', 'avg'], '中位数': ['median'],
  ride: ['trip'], trip: ['ride'], avg: ['mean'], mean: ['avg'],
};

function singularizeWord(w: string): string {
  const l = w.toLowerCase();
  if (l.length > 3 && l.endsWith('ies')) return l.slice(0, -3) + 'y';
  if (l.length > 3 && l.endsWith('s') && !l.endsWith('ss') && !l.endsWith('us')) return l.slice(0, -1);
  return l;
}

function expandQualifierTokens(words: readonly string[]): string[] {
  const out = new Set<string>();
  for (const raw of words) {
    for (const piece of raw.split(/[_\s./-]+/)) {
      const clean = piece.trim().toLowerCase();
      if (!clean || PROSE_STOP_WORDS.has(clean)) continue;
      out.add(clean);
      const stem = singularizeWord(clean);
      out.add(stem);
      for (const syn of BILINGUAL_SYNONYMS[clean] ?? BILINGUAL_SYNONYMS[stem] ?? []) out.add(syn);
    }
  }
  return [...out];
}

function sanitizeFindingProse(source: string): string {
  return source
    .replace(/\[check\s+[^\[\]\r\n]{1,1024}\]/g, ' ')
    .replace(/\[(?:supersedes|replaces|slot|topic|deferred|status)[^\[\]\r\n]*\]/gi, ' ')
    .replace(/!?\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\b(?:fr-[a-f0-9]{4,32}|fo-[a-f0-9]{4,24}|[a-f0-9]{16,64})\b/gi, ' ')
    .replace(/\b\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?Z?)?\b/g, ' ')
    .replace(/\bv\d+(?:\.\d+)*\b/gi, ' ')
    .replace(/\b(?:row|item|case|sample|record|gene|line|station|model|exp|experiment|trial|patient|subject|donor|run|phase|figure|fig|table|panel|layer|page|step|session|round|month|week|day|year|cluster|group|cohort|batch|finding|claim|result|note|point|task|question|choice|option|section|part)\s*[-#]?\s*\d+(?![.\d])\b/gi, ' ')
    .replace(/第\s*\d+\s*[轮步次图表面]/g, ' ')
    .replace(/`[^`]*\.[a-z][a-z0-9]{0,7}`/gi, ' ')
    .replace(/(?<![\w.])(?=[A-Za-z0-9_/-]*[A-Za-z_/])[\w/-]+\.(?:csv|tsv|tab|json|jsonl|md|txt|png|jpe?g|webp|svg|pdf|html|htm|rds|rda|rdata|parquet|xlsx?|py|r|rmd|qmd|sh|js|mjs|cjs|ts|tsx|css|xml|yaml|yml|log|zip|gz|tar)\b/gi, ' ');
}

/** Deterministically extract quantitative assertions from finding prose outside `[check ...]`. */
export function extractQuantitativeClauses(source: string): QuantitativeClause[] {
  const clean = sanitizeFindingProse(source);
  const clauses: QuantitativeClause[] = [], seen = new Set<string>();
  const addClause = (label: string, value: string, qualifiers: string[], explicitKey?: string) => {
    const parsed = parseExactNumeric(value);
    if (parsed.kind !== 'number') return;
    const canonicalValue = formatCanonicalNumeric(parsed), normLabel = label.replace(/\s+/g, ' ').trim();
    const dedupe = `${canonicalValue}:${[...new Set(qualifiers)].sort().join(',')}`;
    if (!normLabel || seen.has(dedupe)) return;
    seen.add(dedupe);
    clauses.push({ label: normLabel, value, canonicalValue, qualifiers, ...(explicitKey ? { explicitKey } : {}) });
  };

  let remainder = clean.replace(
    /\b([a-zA-Z_][\w-]{0,31})\s*(?:=|:)\s*([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?:\s*(%|ppb|ppm|ms|s|min|hr))?(?![A-Za-z0-9_])/g,
    (full, key: string, num: string, unit?: string) => {
      const kLower = key.toLowerCase();
      if (['revision', 'rev', 'id', 'key', 'page', 'layer', 'step', 'run', 'line'].includes(kLower)) return ' ';
      addClause(unit ? `${key}=${num} ${unit}` : `${key}=${num}`, num, expandQualifierTokens([key]), kLower);
      return ' '.repeat(full.length);
    },
  );
  remainder = remainder.replace(
    /(总骑行|总计|总数|会员骑行|会员|非会员|普通用户|样本数|样本|基因数|基因|均值|中位数)\s*(?:为|是|有|共|约|达|[:：=])?\s*([+-]?\d+(?:\.\d+)?)\s*(次|人|个|条|行|例|%|名)?/g,
    (full, noun: string, num: string, unit?: string) => {
      addClause(`${noun} ${num}${unit ? ' ' + unit : ''}`, num, expandQualifierTokens([noun]));
      return ' '.repeat(full.length);
    },
  );
  remainder = remainder.replace(
    /([+-]?\d+(?:\.\d+)?)\s*(?:次|个|条|名|例|行)\s*(?:为|是)?\s*(总骑行|骑行|会员骑行|会员|非会员|普通用户|样本|基因|观测)/g,
    (full, num: string, noun: string) => {
      addClause(`${num} ${noun}`, num, expandQualifierTokens([noun]));
      return ' '.repeat(full.length);
    },
  );

  const segments = remainder.split(/[,;()—–]|(?<!\d)\.(?!\d)|\b(?:of which|including|while|whereas|with|and|but)\b|其中|，|。|；/i);
  const numRe = /(?<![A-Za-z0-9_.-])([+-]?(?:\d+(?:\.\d+)?|\.\d+)(?:[eE][+-]?\d+)?)(?![A-Za-z0-9_.-])/g;
  for (const seg of segments) {
    for (const m of seg.matchAll(numRe)) {
      const num = m[1]!, idx = m.index ?? 0;
      const beforeChunk = seg.slice(0, idx).split(CLAUSE_RESET_VERBS_RE).at(-1) ?? '';
      const beforeWords = (beforeChunk.match(/[A-Za-z_][A-Za-z0-9_-]*/g) ?? []).filter(w => !PROSE_STOP_WORDS.has(w.toLowerCase())).slice(-2);
      const afterWords = (seg.slice(idx + num.length).match(/[A-Za-z_][A-Za-z0-9_-]*/g) ?? []).filter(w => !PROSE_STOP_WORDS.has(w.toLowerCase())).slice(0, 3);
      const label = afterWords.length > 0 ? `${num} ${afterWords.join(' ')}` : beforeWords.length > 0 ? `${beforeWords.join(' ')} ${num}` : num;
      addClause(label, num, expandQualifierTokens([...beforeWords, ...afterWords]));
    }
  }
  return clauses;
}

function qualifiersCompatible(clause: QuantitativeClause, evidenceTokens: ReadonlySet<string>, isGenericCountEvidence: boolean): boolean {
  const specific = clause.qualifiers.filter(q => !GENERIC_COUNT_TOKENS.has(q) && q.length >= 2);
  if (specific.length > 0) return specific.some(q => evidenceTokens.has(q));
  if (clause.qualifiers.length === 0 || clause.qualifiers.some(q => evidenceTokens.has(q))) return true;
  return isGenericCountEvidence && clause.qualifiers.every(q => GENERIC_COUNT_TOKENS.has(q));
}

const SUBGROUP_CONTRAST_TOKENS = new Set(['member', 'members', 'nonmember', 'nonmembers', 'casual', 'subscriber', 'female', 'male', 'control', 'treated', 'case', 'subgroup']);

function fieldCoversClause(
  clause: QuantitativeClause,
  field: FindingFieldCheck,
  rowContextTokens: ReadonlySet<string>,
  singleClauseInSentence: boolean,
): boolean {
  if (field.matchKind === 'unknown') return false;
  const reportedMatch = field.reported !== undefined && ['exact', 'rounded'].includes(compareFindingValue(clause.value, field.reported).matchKind);
  const actualMatch = field.actual !== undefined && ['exact', 'rounded'].includes(compareFindingValue(clause.value, field.actual).matchKind);
  if (!reportedMatch && !actualMatch) return false;
  const targetTokens = new Set(expandQualifierTokens([field.target ?? field.field, field.field]));
  const isGeneric = field.scope === 'rows' || [...targetTokens].some(t => GENERIC_COUNT_TOKENS.has(t));
  if (qualifiersCompatible(clause, targetTokens, isGeneric)) return true;
  if (!reportedMatch || clause.explicitKey) return false;
  const hasUnmatchedSubgroup = clause.qualifiers.some(q => SUBGROUP_CONTRAST_TOKENS.has(q) && !targetTokens.has(q));
  if (hasUnmatchedSubgroup) return false;
  if (rowContextTokens.size > 0 && clause.qualifiers.some(q => rowContextTokens.has(q))) return true;
  return singleClauseInSentence;
}

/** Evaluate whether checked fields, table columns, and bound figure marks cover all quantitative clauses. */
export function evaluatePartialCoverage(input: PartialCoverageInput): PartialCoverageResult {
  const clauses = extractQuantitativeClauses(input.source);
  const rowContextTokens = new Set<string>();
  if (input.matchedRow) {
    for (const cellVal of Object.values(input.matchedRow)) {
      if (parseExactNumeric(cellVal).kind !== 'number') {
        for (const tok of expandQualifierTokens([cellVal])) rowContextTokens.add(tok);
      }
    }
  }
  const singleClause = clauses.length === 1;
  const coveredClauses: string[] = [], uncoveredClauses: string[] = [];
  for (const clause of clauses) {
    let covered = input.figureCoveredLabels?.has(clause.label) ?? false;
    if (!covered) covered = input.fields.some(f => fieldCoversClause(clause, f, rowContextTokens, singleClause));
    if (!covered && input.matchedRow) {
      for (const [col, cellVal] of Object.entries(input.matchedRow)) {
        const k = compareFindingValue(clause.value, cellVal).matchKind;
        if (k !== 'exact' && k !== 'rounded') continue;
        const colTokens = new Set(expandQualifierTokens([col]));
        if (qualifiersCompatible(clause, colTokens, [...colTokens].some(t => GENERIC_COUNT_TOKENS.has(t)))) { covered = true; break; }
      }
    }
    (covered ? coveredClauses : uncoveredClauses).push(clause.label);
  }
  const checkedCount = input.fields.filter(f => f.matchKind !== 'unknown').length;
  const incompleteCount = input.fields.filter(f => f.matchKind === 'unknown').length;
  const coverage: FindingCoverage = clauses.length > 0
    ? (uncoveredClauses.length === 0 && (coveredClauses.length > 0 || checkedCount > 0) && incompleteCount === 0
      ? 'full' : coveredClauses.length > 0 || checkedCount > 0 ? 'partial' : 'none')
    : (checkedCount === 0 ? 'none' : incompleteCount > 0 ? 'partial' : 'full');
  return { clauses, coverage, coveredClauses, uncoveredClauses };
}

// --- rho.figure/1 bound === 'mark' layer verification ---

interface ExtractedBoundMark { numericValues: string[]; labelTokens: Set<string>; rawLabels: string[] }

function collectBoundLayerMarks(record: FigureRecord, layerIdx: number, maxMarks: number) {
  const layer = record.figure.layers[layerIdx]!;
  const plot = record.figure.plots.find(p => p.plot === layer.plot);
  const srcId = layer.source ?? layer.membershipSource ?? null;
  const sourceObj = srcId ? record.sources.find(s => s.id === srcId) : undefined;
  const layerTokens = new Set(expandQualifierTokens([
    ...Object.keys(layer.mapping), ...Object.values(layer.mapping),
    ...(sourceObj?.id ? [sourceObj.id] : []), ...(sourceObj?.key ? [sourceObj.key] : []),
    ...(plot?.title ? [plot.title] : []), ...(plot?.subtitle ? [plot.subtitle] : []),
    ...Object.values(plot?.labels ?? {}), ...(plot?.scales ?? []).map(s => s.title).filter(Boolean),
  ]));
  if (layer.marks > maxMarks) return { marks: [] as ExtractedBoundMark[], truncated: true, layerTokens, isGenericCount: true };

  const mappedCols = new Set(Object.values(layer.mapping));
  const numericAesthetics = new Set(['y', 'x', 'ymax', 'ymin', 'xmax', 'xmin', 'height', 'width', 'count', 'value', 'weight', 'size']);
  const marks: ExtractedBoundMark[] = [];
  for (let m = 0; m < layer.marks; m++) {
    const row = markRow(record, { layer: layerIdx, mark: m });
    if (!row) continue;
    const numericValues: string[] = [], rawLabels: string[] = [];
    for (const [k, v] of Object.entries(row.built)) {
      if (v === null || v === undefined) continue;
      if (typeof v === 'number' && Number.isFinite(v) && numericAesthetics.has(k)) numericValues.push(String(v));
      else if (typeof v === 'string' && v.trim()) (numericAesthetics.has(k) && parseExactNumeric(v).kind === 'number' ? numericValues : rawLabels).push(v);
    }
    if (typeof row.memberCount === 'number' && row.memberCount > 0) numericValues.push(String(row.memberCount));
    if (row.values) {
      for (const col of mappedCols) {
        const v = row.values[col];
        if (typeof v === 'number' && Number.isFinite(v)) numericValues.push(String(v));
        else if (typeof v === 'string' && v.trim()) (parseExactNumeric(v).kind === 'number' ? numericValues : rawLabels).push(v);
      }
    }
    for (const [fk, fv] of Object.entries(row.facets)) { layerTokens.add(fk.toLowerCase()); rawLabels.push(fv); }
    if (row.key?.value !== null && row.key?.value !== undefined) rawLabels.push(String(row.key.value));
    marks.push({ numericValues, labelTokens: new Set(expandQualifierTokens(rawLabels)), rawLabels });
  }
  const isGenericCount = layer.geom.includes('bar') || layer.geom.includes('col') || layer.geom.includes('point')
    || [...layerTokens].some(t => GENERIC_COUNT_TOKENS.has(t));
  return { marks, truncated: false, layerTokens, isGenericCount };
}

/** Verify quantitative clauses ONLY against `rho.figure/1` layers where `bound === 'mark'`. */
export function inspectFigureMarksForFinding(
  clauses: readonly QuantitativeClause[],
  targets: readonly FigureInspectionTarget[],
  options: { maxMarks?: number; findingText?: string } = {},
) {
  const maxMarks = options.maxMarks ?? findingLimits.maxFigureMarks;
  const findingLower = (options.findingText ?? '').toLowerCase();
  const figureChecks: FindingFigureMarkCheck[] = [], coveredByFigures = new Set<string>(), incompleteReasons: string[] = [];
  let hasConflict = false;

  const pushIncomplete = (target: FigureInspectionTarget, bound: 'mark' | 'group' | 'none' | 'raster', reason: string, extra?: { layer?: number; geom?: string }) => {
    incompleteReasons.push(reason);
    figureChecks.push({
      path: target.path, ...(target.revision ? { revision: target.revision } : {}),
      matchBasis: target.matchBasis, ...extra, bound, status: 'unknown', verdict: 'incomplete',
      checkedMarkCount: 0, matchedClauses: [], unmatchedClauses: clauses.map(c => c.label), reason,
    });
  };

  for (const target of targets) {
    if (target.matchBasis === 'candidate') { pushIncomplete(target, target.record ? 'none' : 'raster', `Figure ${target.path} is an unresolved candidate without exact revision or direct path citation.`); continue; }
    if (!target.record || target.record.schema !== 'rho.figure/1') { pushIncomplete(target, 'raster', `Static raster image or missing rho.figure/1 manifest for ${target.path}; mark verification is incomplete.`); continue; }
    const markLayers = target.record.figure.layers.map((layer, idx) => ({ layer, idx })).filter(({ layer }) => layer.bound === 'mark');
    if (markLayers.length === 0) {
      const hasGroup = target.record.figure.layers.some(l => l.bound === 'group');
      pushIncomplete(target, hasGroup ? 'group' : 'none', hasGroup
        ? `Figure ${target.path} contains only aggregate (bound="group") layers; mark-level verification is incomplete.`
        : `Figure ${target.path} has no bound="mark" layers; mark-level verification is incomplete.`);
      continue;
    }
    const pathTokens = new Set(expandQualifierTokens([(target.path.split('/').pop() ?? target.path).replace(/\.[^.]+$/, '')]));
    for (const { layer, idx } of markLayers) {
      const extracted = collectBoundLayerMarks(target.record, idx, maxMarks);
      if (extracted.truncated) { pushIncomplete(target, 'mark', `Layer ${idx} of ${target.path} exceeds mark check budget (${maxMarks}); verification is incomplete.`, { layer: idx, geom: layer.geom }); continue; }
      const layerAndPathTokens = new Set([...extracted.layerTokens, ...pathTokens]);
      const focusedMarks = findingLower ? extracted.marks.filter(mk => mk.rawLabels.some(lbl => lbl.length >= 2 && findingLower.includes(lbl.toLowerCase()))) : [];
      const candidateMarks = focusedMarks.length > 0 ? focusedMarks : extracted.marks;
      const matched: string[] = [], unmatched: string[] = [];
      let layerConflict = false;
      for (const clause of clauses) {
        const hit = candidateMarks.some(mk =>
          qualifiersCompatible(clause, new Set([...layerAndPathTokens, ...mk.labelTokens]), extracted.isGenericCount)
          && mk.numericValues.some(v => ['exact', 'rounded'].includes(compareFindingValue(clause.value, v).matchKind)),
        );
        if (hit) { matched.push(clause.label); coveredByFigures.add(clause.label); }
        else {
          unmatched.push(clause.label);
          if (focusedMarks.length === 1 && focusedMarks[0]!.numericValues.length > 0
            && qualifiersCompatible(clause, new Set([...layerAndPathTokens, ...focusedMarks[0]!.labelTokens]), extracted.isGenericCount)) {
            layerConflict = true; hasConflict = true;
          }
        }
      }
      const verdict: 'checked-scoped' | 'conflict' | 'incomplete' = layerConflict ? 'conflict' : clauses.length === 0 || unmatched.length > 0 ? 'incomplete' : 'checked-scoped';
      const reason = layerConflict ? `Bound mark value in ${target.path} (layer ${idx}) conflicts with finding clause.`
        : clauses.length === 0 ? `Figure ${target.path} layer ${idx} has bound marks but no quantitative prose clauses to verify.`
        : unmatched.length > 0 ? `Bound marks in ${target.path} (layer ${idx}) cover ${matched.length} of ${clauses.length} quantitative clauses; uncovered: ${unmatched.join(', ')}.` : undefined;
      if (verdict === 'incomplete' && reason) incompleteReasons.push(reason);
      figureChecks.push({
        path: target.path, ...(target.revision ? { revision: target.revision } : {}), matchBasis: target.matchBasis,
        layer: idx, geom: layer.geom, bound: 'mark', status: verdict === 'conflict' ? 'conflict' : verdict === 'checked-scoped' ? 'match' : 'unknown',
        verdict, checkedMarkCount: extracted.marks.length, matchedClauses: matched, unmatchedClauses: unmatched, ...(reason ? { reason } : {}),
      });
    }
  }
  return { figureChecks, coveredByFigures, hasConflict, incompleteReasons };
}

// --- Shared evaluation kernel (live graph + offline WP-12/WP-17 verifier) ---

function emptyFindingCheck(notesSha256: string, inputs: string[] = []): FindingCheck {
  return {
    status: 'unknown', verdict: 'incomplete', notesSha256, inputs, fields: [], declarations: [],
    checkedFieldsCount: 0, applicableFieldsCount: 0, exactFieldsCount: 0, roundedFieldsCount: 0,
    conflictFieldsCount: 0, incompleteFieldsCount: 0, incompleteReasons: [],
    coverage: 'none', coveredClauses: [], uncoveredClauses: [], problems: [],
  };
}

/** Represent a finding with no `[check ...]` assertions honestly as `verdict: 'unchecked'`. */
export function uncheckedFindingCheck(notesSha256: string, source = ''): FindingCheck {
  const check = emptyFindingCheck(notesSha256);
  check.verdict = 'unchecked';
  if (source) check.uncoveredClauses = extractQuantitativeClauses(source).map(c => c.label);
  return check;
}

function finalizeFindingCheck(
  check: FindingCheck, source: string, tableColumns: readonly string[] | undefined,
  matchedRow: Readonly<Record<string, string>> | undefined, figureCovered?: ReadonlySet<string>, figureHasConflict = false,
): FindingCheck {
  const cov = evaluatePartialCoverage({ source, fields: check.fields, tableColumns, matchedRow, figureCoveredLabels: figureCovered });
  check.coverage = cov.coverage; check.coveredClauses = cov.coveredClauses; check.uncoveredClauses = cov.uncoveredClauses;
  const pushReason = (msg: string) => { if (msg && !check.incompleteReasons.includes(msg)) check.incompleteReasons.push(msg); };
  if (cov.coverage === 'partial' && cov.uncoveredClauses.length > 0) {
    pushReason(`Evidence covers ${cov.coveredClauses.length} of ${cov.clauses.length} quantitative clauses; uncovered: ${cov.uncoveredClauses.join(', ')}.`);
  }
  for (const p of check.problems) pushReason(p);
  for (const f of check.fields) if (f.matchKind === 'unknown' && f.reason) pushReason(f.reason);

  check.applicableFieldsCount = check.fields.length;
  check.exactFieldsCount = check.fields.filter(f => f.matchKind === 'exact').length;
  check.roundedFieldsCount = check.fields.filter(f => f.matchKind === 'rounded').length;
  check.conflictFieldsCount = check.fields.filter(f => f.matchKind === 'conflict').length;
  check.incompleteFieldsCount = check.fields.filter(f => f.matchKind === 'unknown').length;
  check.checkedFieldsCount = check.exactFieldsCount + check.roundedFieldsCount + check.conflictFieldsCount;

  const declOutcomes = check.declarations.flatMap(d => d.tableApplicable === false ? [d.report] : [d.report, d.table]);
  const hasConflict = figureHasConflict || check.conflictFieldsCount > 0 || declOutcomes.includes('conflict');
  const hasIncomplete = check.problems.length > 0 || check.incompleteReasons.length > 0 || check.incompleteFieldsCount > 0
    || declOutcomes.includes('unknown') || check.coverage === 'partial'
    || (check.checkedFieldsCount === 0 && !(check.figureChecks ?? []).some(fc => fc.verdict === 'checked-scoped'))
    || (check.figureChecks ?? []).some(fc => fc.verdict === 'incomplete');

  check.verdict = hasConflict ? 'conflict' : hasIncomplete ? 'incomplete' : 'checked-scoped';
  check.status = hasConflict ? 'conflict' : hasIncomplete ? 'unknown' : 'match';
  return check;
}

let tablesPluginPromise: Promise<typeof import('@rho-workspace/plugin-tables')> | undefined;
const loadTablesPlugin = () => (tablesPluginPromise ??= import('@rho-workspace/plugin-tables'));

async function parseRowTable(bytes: Buffer, path: string, limits: FindingLimits) {
  const { visitDelimitedRecords } = await loadTablesPlugin();
  const rows: string[][] = [];
  visitDelimitedRecords(bytes, /\.tsv$/i.test(path) ? '\t' : ',', row => {
    if (rows.length > limits.rows || row.length > limits.columns) throw Error('Table limit');
    rows.push(row);
  });
  const header = rows.shift();
  if (!header?.length || new Set(header).size !== header.length || header.some(x => !x)) throw Error('Ambiguous columns');
  return { header, rows };
}

async function buildRowTableProfile(bytes: Buffer, path: string, limits: FindingLimits, overrides?: Partial<ProfileDiffLimits>): Promise<TableColumnProfile> {
  const { profileTableColumns } = await loadTablesPlugin();
  return profileTableColumns(bytes, {
    encoding: /\.tsv$/i.test(path) ? 'tsv' : 'csv',
    limits: { maxBytes: limits.fileBytes, maxRows: limits.profileRows, maxColumns: Math.max(limits.columns, 256), ...overrides },
  });
}

type ExtractedParams = StaticLiteralParamsResult | { parseError: false; params: Record<string, StaticLiteralParamEntry> };

function evaluateParamAgainstDeclaration(
  paramName: string, declPath: string, expected: string, operator: FindingComparisonOp,
  extracted: ExtractedParams | null, tableActual: string | undefined, tableApplicable: boolean,
): FindingDeclarationCheck {
  const mkUnknown = (extractionStatus: NonNullable<FindingDeclarationCheck['extractionStatus']>, reason: string): FindingDeclarationCheck => ({
    path: declPath, dependedFields: [paramName], param: paramName, report: 'unknown', table: 'unknown',
    reportMatchKind: 'unknown', tableMatchKind: 'unknown', tableApplicable, extractionStatus, reason,
  });
  if (!extracted) return mkUnknown('unavailable', `Declaration file ${declPath} is unavailable or over the check limit.`);
  if (extracted.parseError) return mkUnknown('parse-error', extracted.parseErrorReason ?? `Syntax error in ${declPath}; static parameter check is incomplete.`);
  const entry = extracted.params[paramName];
  if (!entry) return mkUnknown('missing', `No single literal ${paramName} declaration in ${declPath}.`);
  if (entry.status !== 'literal') return mkUnknown(entry.status, entry.reason);
  const opts = { allowNumeric: entry.valueKind === 'number', booleanMode: entry.valueKind === 'boolean' };
  const repCmp = compareFindingValue(expected, entry.value, { operator, ...opts });
  const tabCmp = tableApplicable
    ? compareFindingValue(tableActual, entry.value, { operator: '=', ...opts })
    : { status: 'unknown' as const, matchKind: 'unknown' as const };
  return {
    path: declPath, dependedFields: [paramName], param: paramName, actual: entry.value,
    report: repCmp.status, table: tabCmp.status, reportMatchKind: repCmp.matchKind, tableMatchKind: tabCmp.matchKind,
    tableApplicable, extractionStatus: 'literal',
  };
}

interface ClaimEvalAdapter {
  allowedPaths?: ReadonlySet<string>;
  declPathsForParam(paramName: string, links: readonly string[]): string[];
  legacyFilterPaths(links: readonly string[]): { paths: string[]; warning?: string };
  loadTable(tableName: string, needRowTable: boolean, needProfile: boolean): Promise<{
    rowTable?: { header: string[]; rows: string[][] };
    profile?: TableColumnProfile | null;
    unavailableReason?: string;
  }>;
  loadDeclaration(declPath: string): Promise<ExtractedParams | null>;
  validateScriptForTable?(declPath: string, tableName: string, strictLegacy: boolean): { skip?: boolean; problem?: string };
  loadFigures?(links: readonly string[]): Promise<FigureInspectionTarget[]>;
}

async function evaluateClaimCore(
  source: string, notesSha256: string, inputs: string[], links: readonly string[],
  limits: FindingLimits, adapter: ClaimEvalAdapter, explicitTablePath?: string,
): Promise<FindingCheck> {
  const check = emptyFindingCheck(notesSha256, inputs);
  const stop = (reason: string) => { check.problems.push(reason); return finalizeFindingCheck(check, source, undefined, undefined); };
  const hasMarker = /\[check\s/.test(source);
  const spec = hasMarker ? parseFindingCheckSpec(source, limits.fields) : null;
  if (hasMarker && !spec) {
    return stop('Use one check with a row key and up to ' + limits.fields + ' distinct fields, or explicit @rows/@col/@param assertions.');
  }

  const tables = explicitTablePath ? [explicitTablePath] : links.filter(tablePath);
  const needsTable = Boolean(spec && (spec.key || spec.scoped.some(s => s.scope === 'rows' || s.scope === 'col')));
  let table: string | undefined, rowTable: { header: string[]; rows: string[][] } | undefined;
  let profile: TableColumnProfile | null = null, tableUnavailableReason: string | undefined, matchedRow: Record<string, string> | undefined;

  if (needsTable) {
    if (tables.length !== 1 || (adapter.allowedPaths && !adapter.allowedPaths.has(tables[0]!))) return stop('Link one exact CSV or TSV path.');
    table = tables[0]!; check.table = table;
    const loaded = await adapter.loadTable(table, Boolean(spec?.key), Boolean(spec?.scoped.some(s => s.scope === 'rows' || s.scope === 'col')));
    rowTable = loaded.rowTable; profile = loaded.profile ?? null; tableUnavailableReason = loaded.unavailableReason;
  } else if (tables.length === 1 && (!adapter.allowedPaths || adapter.allowedPaths.has(tables[0]!))) {
    table = tables[0]!; check.table = table;
  }

  if (spec?.key) {
    check.key = spec.key.field; check.keyValue = spec.key.value;
    let row: string[] | undefined;
    if (!rowTable) check.problems.push(tableUnavailableReason ?? 'Table unavailable, invalid or over the check limit.');
    else {
      const idx = rowTable.header.indexOf(spec.key.field);
      const matches = idx >= 0 ? rowTable.rows.filter(r => r[idx] === spec.key!.value) : [];
      if (idx < 0) check.problems.push('Key column unavailable.');
      else if (matches.length !== 1) check.problems.push(matches.length ? 'Multiple rows have this key.' : 'Row key not found.');
      else { row = matches[0]!; matchedRow = Object.fromEntries(rowTable.header.map((col, ci) => [col, row![ci] ?? ''])); }
    }
    for (const { field, value } of spec.rowFields) {
      const cell = rowTable && row ? row[rowTable.header.indexOf(field)] : undefined;
      const actual = cell && tokenRe.test(cell) && !MISSING_CELL_RE.test(cell) ? cell : undefined;
      check.fields.push({ field, scope: 'row', target: field, operator: '=', reported: value, actual, ...compareFindingValue(value, actual, { operator: '=', allowNumeric: field !== 'filter' }) });
      if (row && !actual) check.problems.push('Missing or unsupported value for ' + field + '.');
    }
  }

  for (const scoped of spec?.scoped ?? []) {
    if (scoped.scope === 'rows' || scoped.scope === 'col') {
      check.fields.push(evaluateTableScopedAssertion(scoped, profile, tableUnavailableReason));
      continue;
    }
    const paramName = scoped.paramName!, declPaths = adapter.declPathsForParam(paramName, links);
    if (declPaths.length === 0) {
      const reason = `Link a script (.R/.py) or method (.md) file to check @param(${paramName}).`;
      check.problems.push(reason);
      check.fields.push({ field: scoped.field, scope: 'param', target: paramName, operator: scoped.operator, reported: scoped.expected, status: 'unknown', matchKind: 'unknown', reason });
      continue;
    }
    const matchingRow = check.fields.find(f => f.scope === 'row' && f.field === paramName);
    const paramDecls: FindingDeclarationCheck[] = [];
    for (const dp of declPaths) {
      const checkScript = table && scriptPath(dp) ? adapter.validateScriptForTable?.(dp, table, false) : undefined;
      if (checkScript?.problem) check.problems.push(checkScript.problem);
      if (checkScript?.skip) {
        const d: FindingDeclarationCheck = { path: dp, dependedFields: [paramName], param: paramName, report: 'unknown', table: 'unknown', reportMatchKind: 'unknown', tableMatchKind: 'unknown', tableApplicable: Boolean(matchingRow), extractionStatus: 'unavailable', reason: checkScript.problem };
        check.declarations.push(d); paramDecls.push(d); continue;
      }
      const d = evaluateParamAgainstDeclaration(paramName, dp, scoped.expected, scoped.operator, await adapter.loadDeclaration(dp), matchingRow?.actual, Boolean(matchingRow));
      if (d.reason) check.incompleteReasons.push(d.reason);
      check.declarations.push(d); paramDecls.push(d);
    }
    const matchKind: FindingMatchKind = paramDecls.some(d => d.report === 'conflict') ? 'conflict' : paramDecls.some(d => d.report === 'unknown') ? 'unknown' : paramDecls.some(d => d.reportMatchKind === 'rounded') ? 'rounded' : 'exact';
    const firstLiteral = paramDecls.find(d => d.actual !== undefined)?.actual, firstReason = paramDecls.find(d => d.reason)?.reason;
    check.fields.push({ field: scoped.field, scope: 'param', target: paramName, operator: scoped.operator, reported: scoped.expected, ...(firstLiteral !== undefined ? { actual: firstLiteral } : {}), status: legacyStatusOf(matchKind), matchKind, ...(matchKind === 'unknown' && firstReason ? { reason: firstReason } : {}) });
  }

  const rowFilter = check.fields.find(f => f.scope === 'row' && f.field === 'filter');
  if (rowFilter && !spec?.scoped.some(s => s.scope === 'param' && s.paramName === 'filter')) {
    const legacy = adapter.legacyFilterPaths(links);
    if (legacy.warning) check.problems.push(legacy.warning);
    for (const p of legacy.paths) {
      const checkScript = table && scriptPath(p) ? adapter.validateScriptForTable?.(p, table, true) : undefined;
      if (checkScript?.problem) check.problems.push(checkScript.problem);
      if (checkScript?.skip) continue;
      const d = evaluateParamAgainstDeclaration('filter', p, rowFilter.reported ?? '', '=', await adapter.loadDeclaration(p), rowFilter.actual, true);
      if (d.extractionStatus !== 'literal') check.problems.push(d.reason ?? 'No single literal filter declaration in ' + p + '.');
      check.declarations.push(d);
    }
  }

  let figureCovered: Set<string> | undefined, figureHasConflict = false;
  const figTargets = adapter.loadFigures ? await adapter.loadFigures(links) : [];
  if (figTargets.length > 0) {
    const figRes = inspectFigureMarksForFinding(extractQuantitativeClauses(source), figTargets, { maxMarks: limits.maxFigureMarks, findingText: source });
    check.figureChecks = figRes.figureChecks; figureCovered = figRes.coveredByFigures; figureHasConflict = figRes.hasConflict;
    for (const r of figRes.incompleteReasons) check.incompleteReasons.push(r);
  }
  return finalizeFindingCheck(check, source, rowTable?.header ?? profile?.columns, matchedRow, figureCovered, figureHasConflict);
}

/** Pure, zero-I/O offline finding check evaluator for WP-12 (`notes.append`) and WP-17 (`rho --verify-evidence`). */
export async function evaluateFindingOffline(input: OfflineFindingCheckInput): Promise<FindingCheck> {
  const limits: FindingLimits = { ...findingLimits, ...input.limits };
  const notesSha256 = input.notesSha256 ?? createHash('sha256').update(input.source).digest('hex');
  const links = input.citedPaths ? [...input.citedPaths] : linksOf(input.source);
  if (!/\[check\s/.test(input.source) && (!input.figures || input.figures.length === 0)) {
    return uncheckedFindingCheck(notesSha256, input.source);
  }
  const declCache = new Map<string, ExtractedParams>();
  return evaluateClaimCore(input.source, notesSha256, [], links, limits, {
    declPathsForParam: () => Object.keys(input.declarations ?? {}).filter(p => scriptPath(p) || methodPath(p)),
    legacyFilterPaths: () => ({ paths: Object.keys(input.declarations ?? {}).filter(p => scriptPath(p) || methodPath(p)) }),
    async loadTable(tableName, needRowTable, needProfile) {
      let rowTable: { header: string[]; rows: string[][] } | undefined, profile: TableColumnProfile | null = input.tableProfile ?? null, unavailableReason: string | undefined;
      if (input.tableBytes !== undefined) {
        const bytes = typeof input.tableBytes === 'string' ? Buffer.from(input.tableBytes, 'utf8') : Buffer.from(input.tableBytes);
        if (bytes.byteLength > limits.fileBytes) unavailableReason = 'Table exceeds the check byte budget (fileBytes).';
        else {
          if (needRowTable) { try { rowTable = await parseRowTable(bytes, tableName, limits); } catch { unavailableReason = 'Table unavailable, invalid or over the check limit.'; } }
          if (needProfile && !profile) { try { profile = await buildRowTableProfile(bytes, tableName, limits, input.profileLimits); } catch { unavailableReason ??= 'Table unavailable, invalid or over the check limit.'; } }
        }
      }
      return { rowTable, profile, unavailableReason };
    },
    async loadDeclaration(declPath) {
      if (declCache.has(declPath)) return declCache.get(declPath)!;
      const item = input.declarations?.[declPath];
      if (!item) return null;
      const parsed: ExtractedParams = item.language === 'markdown' ? { parseError: false, params: extractMethodLiteralParams(item.text) } : await extractStaticLiteralParams(item.text, item.language);
      declCache.set(declPath, parsed); return parsed;
    },
    async loadFigures() { return input.figures ? [...input.figures] : []; },
  }, input.tablePath);
}

interface CachedSource {
  table?: { header: string[]; rows: string[][] }; profile?: TableColumnProfile;
  rawBytes?: Buffer; tableError?: string; params?: ExtractedParams; unavailableReason?: string;
}
type Script = ScriptAstSummary & { contentSha256: string };

// One short-lived cache per graph build. Open only explicit project paths
// already hashed by the walk. A changed read cannot inherit that version.
export function findingChecks(
  project: PathScope, notes: string, scripts: ReadonlyMap<string, Script>,
  hashes: ReadonlyMap<string, string>, rawLimits: Partial<FindingLimits> = findingLimits,
  options: FindingChecksOptions = {},
) {
  const limits: FindingLimits = { ...findingLimits, ...rawLimits };
  const paths = new ProjectPaths(project.root, (project.sources ?? []).map(s => ({ ...s, name: s.id })));
  const cache = new Map<string, CachedSource | null>();
  const notesSha256 = createHash('sha256').update(notes).digest('hex');
  let bytesLeft = limits.totalBytes, checked = 0;

  async function source(path: string, needRowTable = false, needProfile = false): Promise<CachedSource | null> {
    if (cache.has(path)) {
      const hit = cache.get(path) ?? null;
      if (hit?.rawBytes) {
        if (needRowTable && !hit.table && !hit.tableError) { try { hit.table = await parseRowTable(hit.rawBytes, path, limits); } catch { hit.tableError = 'Table unavailable, invalid or over the check limit.'; } }
        if (needProfile && !hit.profile) { try { hit.profile = await buildRowTableProfile(hit.rawBytes, path, limits, options.profileLimits); } catch { hit.unavailableReason ??= 'Table unavailable, invalid or over the check limit.'; } }
      }
      return hit;
    }
    if (!hashes.has(path) || cache.size >= limits.files) return null;
    cache.set(path, null);
    try {
      const resolved = await paths.resolve(path);
      if (resolved.relative !== path) return null;
      const handle = await fs.open(resolved.file, 'r');
      let bytes: Buffer;
      try {
        const stat = await handle.stat();
        if (!stat.isFile() || stat.size > Math.min(limits.fileBytes, bytesLeft)) {
          const entry: CachedSource = { unavailableReason: 'Table exceeds the check byte budget or is unavailable.' };
          cache.set(path, entry); return entry;
        }
        bytesLeft -= stat.size;
        bytes = Buffer.alloc(stat.size);
        if ((await handle.read(bytes, 0, bytes.length, 0)).bytesRead !== bytes.length
            || (await handle.stat()).size !== bytes.length
            || createHash('sha256').update(bytes).digest('hex') !== hashes.get(path)) return null;
      } finally { await handle.close(); }
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      const result: CachedSource = {};
      if (tablePath(path)) {
        result.rawBytes = bytes;
        if (needRowTable) { try { result.table = await parseRowTable(bytes, path, limits); } catch { result.tableError = 'Table unavailable, invalid or over the check limit.'; } }
        if (needProfile) { try { result.profile = await buildRowTableProfile(bytes, path, limits, options.profileLimits); } catch { result.unavailableReason = 'Table unavailable, invalid or over the check limit.'; } }
      } else if (/\.R$/i.test(path)) result.params = await extractStaticLiteralParams(text, 'r');
      else if (/\.py$/i.test(path)) result.params = await extractStaticLiteralParams(text, 'python');
      else result.params = { parseError: false, params: extractMethodLiteralParams(text) };
      cache.set(path, result); return result;
    } catch { return null; }
  }

  function inputs(stmt: Statement) {
    if (!marked(stmt)) return [];
    const links = linksOf(stmt.source), tables = links.filter(tablePath), code = links.filter(scriptPath);
    if (tables.length !== 1 || code.length !== 1) return [];
    const table = tables[0]!, script = scripts.get(code[0]!);
    return script?.staticWrites.includes(table) ? script.staticReads.slice(0, limits.inputs).filter(p => p !== table) : [];
  }

  async function inspect(claim: Claim): Promise<FindingCheck> {
    const stmt = claim.statement;
    if (++checked > limits.claims) {
      const check = emptyFindingCheck(notesSha256, inputs(stmt));
      check.problems.push('Finding limit reached.');
      return finalizeFindingCheck(check, stmt.source, undefined, undefined);
    }
    const links = linksOf(stmt.source), claimInputs = inputs(stmt), allowed = new Set(claim.paths);
    return evaluateClaimCore(stmt.source, notesSha256, claimInputs, links, limits, {
      allowedPaths: allowed,
      declPathsForParam: (_param, allLinks) => allLinks.filter(p => (scriptPath(p) || methodPath(p)) && allowed.has(p)),
      legacyFilterPaths: allLinks => {
        const methods = allLinks.filter(methodPath), code = allLinks.filter(scriptPath);
        return {
          paths: [methods, code].flatMap(group => group.length === 1 ? group : []),
          ...(methods.length !== 1 || code.length !== 1 ? { warning: 'Link one method Markdown file and one R script to check filter.' } : {}),
        };
      },
      async loadTable(tableName, needRowTable, needProfile) {
        const loaded = await source(tableName, needRowTable, needProfile);
        return { rowTable: loaded?.table, profile: loaded?.profile ?? null, unavailableReason: loaded?.tableError ?? loaded?.unavailableReason };
      },
      async loadDeclaration(declPath) { return allowed.has(declPath) ? (await source(declPath))?.params ?? null : null; },
      validateScriptForTable(declPath, tableName, strictLegacy) {
        const script = scripts.get(declPath);
        if (strictLegacy) {
          if (!script?.staticWrites.includes(tableName) || script.contentSha256 !== hashes.get(declPath)) {
            return { skip: true, problem: 'The saved script does not declare this output at the checked version.' };
          }
          return script.staticReads.length > limits.inputs || claimInputs.some(inp => !hashes.has(inp))
            ? { problem: 'Some declared input versions are unavailable.' } : {};
        }
        if (script && script.staticWrites.length > 0 && (!script.staticWrites.includes(tableName) || script.contentSha256 !== hashes.get(declPath))) {
          return { skip: true, problem: 'The saved script does not declare this output at the checked version.' };
        }
        return {};
      },
      async loadFigures(allLinks) {
        const figLinks = allLinks.filter(figurePath);
        if (!options.figureRevisions || figLinks.length === 0) return [];
        const targets: FigureInspectionTarget[] = [];
        for (const fl of figLinks) {
          const hits = options.figureRevisions
            .map(entry => ({ entry, match: classifyFigureClaimMatch(claim, entry) }))
            .filter((x): x is { entry: FigureIndexEntry; match: NonNullable<ReturnType<typeof classifyFigureClaimMatch>> } =>
              Boolean(x.match && (x.entry.path === fl || x.match.matchBasis === 'exact-revision')));
          const picked = hits.find(x => x.match.matchBasis === 'exact-revision') ?? (hits.length === 1 ? hits[0] : undefined);
          if (picked) targets.push({ path: fl, revision: picked.entry.revision, matchBasis: picked.match.matchBasis, record: options.readFigureRecord ? await options.readFigureRecord(picked.entry) : null });
          else targets.push({ path: fl, matchBasis: allowed.has(fl) ? 'path-mention' : 'candidate', record: null });
        }
        return targets;
      },
    });
  }

  return {
    inputs,
    async apply(claims: Claim[]) {
      for (const claim of claims) {
        const shouldInspectFigure = Boolean(
          options.inspectFiguresWithoutMarker && options.figureRevisions && claim.statement.kind === 'finding'
          && linksOf(claim.statement.source).some(figurePath),
        );
        if (marked(claim.statement) || shouldInspectFigure) claim.consistency = await inspect(claim);
      }
    },
  };
}
