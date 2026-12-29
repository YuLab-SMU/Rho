import { uiText } from './i18n/messages.js';
import { useCallback, useEffect, useMemo, useRef, useState, type Dispatch, type ReactNode, type RefObject, type SetStateAction } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { Claim, WorkLayers } from '../src/work-layers.js';
import type { FindingCheck, FindingDeclarationCheck, FindingFieldCheck, FindingFigureMarkCheck } from '../src/graph/finding-check.js';
import { resolveClaimSelector, sha256Hex, type ClaimSelector } from '../src/graph/hash.js';
import type { ClaimWithEvidenceMeta } from '../src/graph/evidence-deps.js';
import type { TableTransitionSummary } from '../src/graph/graph-read-types.js';
import { capital, topicOf, withoutPaths } from '../src/notes-meaning.js';
import type { ServerClaimSummary } from './use-graph-projection.js';
import type { Target, View } from './graph-text.js';
import { isImeComposing } from './platform.js';
import { Icon } from './icons.js';
import { translateCheckProblem } from './graph-findings.js';

// --- 1. Structured Cognitive Inspector Reading-Path Models ---

export type ClaimCognitiveVerdict = 'conflict' | 'affected' | 'checked-scoped' | 'incomplete';
export interface RoundedFieldDisclosure { field: string; reported: string; actual: string; reportedScale?: number }
export interface ClaimCognitiveAnalysis {
  verdict: ClaimCognitiveVerdict; verdictLabel: string;
  hasConflict: boolean; isAffected: boolean; isStale: boolean; isSuperseded: boolean; isAmbiguous: boolean;
  coverage: 'full' | 'partial' | 'none'; coveredClauses: string[]; uncoveredClauses: string[];
  roundedFields: RoundedFieldDisclosure[]; transitionGist: string | null; transitions: TableTransitionSummary[];
  supersedingChoice: Claim | null; supersededChoice: Claim | null;
}
export type ServerClaimWithTransitions = ServerClaimSummary & {
  tableTransitions?: TableTransitionSummary[]; choiceStatus?: Claim['choiceStatus'];
  supersededBy?: string; supersededChoiceId?: string; supersededByChoiceId?: string;
};

function fieldColumnName(field: FindingFieldCheck): string {
  if (field.scope === 'col') {
    if (field.target?.includes('.')) return field.target.slice(0, field.target.indexOf('.'));
    const m = /^@col\(\s*([^)]+?)\s*\)/.exec(field.field);
    if (m) return m[1]!.trim();
  }
  return field.scope === 'param' ? (field.target ?? field.field) : field.field;
}

export function fieldStatusBucket(field: FindingFieldCheck): 'exact' | 'rounded' | 'conflict' | 'incomplete' {
  if (field.matchKind === 'conflict' || field.status === 'conflict') return 'conflict';
  if (field.matchKind === 'unknown' || field.status === 'unknown') return 'incomplete';
  return field.matchKind === 'rounded' ? 'rounded' : 'exact';
}

export function buildClaimTransitionGist(claim: Claim, serverClaim?: ServerClaimWithTransitions): string | null {
  const transitions = serverClaim?.tableTransitions ?? (claim as ClaimWithEvidenceMeta).tableTransitions ?? [];
  for (const tr of transitions) {
    if (tr.status === 'computed') {
      const rowChange = tr.targetedRowChanges?.[0];
      if (rowChange) return `${tr.path}: ${rowChange.rowKey}.${rowChange.column} ${rowChange.oldValue} → ${rowChange.newValue}`;
      if (tr.summaryLine) return tr.summaryLine;
      if (tr.rowsOld !== undefined && tr.rowsNew !== undefined && tr.rowsOld !== tr.rowsNew) return `${tr.path}: ${tr.rowsOld} → ${tr.rowsNew} rows`;
    }
    if (tr.status === 'historical-snapshot-unavailable') return `${tr.path}: ${tr.unavailableReason ?? uiText("Historical snapshot unavailable.")}`;
  }
  const check = claim.consistency;
  if (check) {
    const conflicts = check.fields.filter(f => fieldStatusBucket(f) === 'conflict');
    if (conflicts.length > 0) {
      const parts = conflicts.slice(0, 3).map(f =>
        f.reported !== undefined && f.actual !== undefined ? `${f.field}: ${f.reported} → ${f.actual}` : `${f.field} (${uiText("conflict")})`);
      return conflicts.length > 3 ? `${parts.join('; ')} (+${conflicts.length - 3})` : parts.join('; ');
    }
    const dc = check.declarations.find(d => d.report === 'conflict' || (d.tableApplicable !== false && d.table === 'conflict'));
    if (dc) return `${dc.path}: ${dc.param ?? dc.dependedFields.join(', ')} = ${dc.actual ?? uiText("Unknown")}`;
  }
  const staleFiles = claim.trace?.files.filter(f => f.later) ?? [];
  if (staleFiles.length > 0) {
    const first = staleFiles[0]!;
    if (first.boundSha256 && first.currentSha256 && first.boundSha256 !== first.currentSha256) {
      return `${first.path}: ${first.boundSha256.slice(0, 8)} → ${first.currentSha256.slice(0, 8)}`;
    }
    return `${first.path}: ${first.later === 'unverified' ? uiText("file unavailable") : uiText("updated later")}`;
  }
  if (claim.choiceStatus === 'superseded' || claim.choiceStatus === 'choice-superseded') {
    return uiText("Superseded by a newer choice in project notes.");
  }
  if (check && check.coverage === 'partial' && check.uncoveredClauses.length > 0) {
    return uiText("Covers {0} of {1} clauses; uncovered: {2}", check.coveredClauses.length, check.coveredClauses.length + check.uncoveredClauses.length, check.uncoveredClauses.join(', '));
  }
  const rounded = check?.fields.find(f => f.matchKind === 'rounded' && f.reported !== undefined && f.actual !== undefined);
  return rounded ? `${rounded.field}: ${rounded.reported} (${uiText("reported")}) vs ${rounded.actual} (${uiText("actual")})` : null;
}

export function resolveClaimCognitiveVerdict(claim: Claim, allClaims: readonly Claim[] = [], serverClaim?: ServerClaimWithTransitions): ClaimCognitiveAnalysis {
  const check = claim.consistency;
  const transitions = serverClaim?.tableTransitions ?? (claim as ClaimWithEvidenceMeta).tableTransitions ?? [];
  const isStale = (claim.trace?.files.some(f => f.later) ?? false) || Boolean(serverClaim?.stale);
  const effStatus = claim.choiceStatus ?? serverClaim?.choiceStatus;
  const isSuperseded = effStatus === 'superseded' || effStatus === 'choice-superseded';
  const isAmbiguous = Boolean(claim.ambiguous || claim.selector?.ambiguous);
  const hasConflict = Boolean(
    check && (
      check.verdict === 'conflict' || check.status === 'conflict' || check.conflictFieldsCount > 0
      || check.fields.some(f => fieldStatusBucket(f) === 'conflict')
      || check.declarations.some(d => d.report === 'conflict' || (d.tableApplicable !== false && d.table === 'conflict'))
      || (check.figureChecks ?? []).some(fc => fc.verdict === 'conflict')
    ),
  );
  const isAffected = isStale || isSuperseded || transitions.some(tr => tr.status === 'computed' && (tr.changedRows ?? 0) > 0);
  const coverage: 'full' | 'partial' | 'none' = check?.coverage ?? 'none';
  const coveredClauses = check ? [...check.coveredClauses] : [];
  const uncoveredClauses = check ? [...check.uncoveredClauses] : [];
  const roundedFields: RoundedFieldDisclosure[] = (check?.fields ?? [])
    .filter(f => f.matchKind === 'rounded' && f.reported !== undefined && f.actual !== undefined)
    .map(f => ({ field: f.field, reported: f.reported!, actual: f.actual!, ...(f.reportedScale !== undefined ? { reportedScale: f.reportedScale } : {}) }));
  const fullyChecked = Boolean(check && check.verdict === 'checked-scoped' && check.status === 'match' && coverage !== 'partial' && uncoveredClauses.length === 0 && !isAmbiguous);
  const verdict: ClaimCognitiveVerdict = hasConflict ? 'conflict' : isAffected ? 'affected' : fullyChecked ? 'checked-scoped' : 'incomplete';
  const verdictLabel = verdict === 'conflict' ? uiText("Conflict") : verdict === 'affected' ? uiText("Affected") : verdict === 'checked-scoped' ? uiText("Checked (scoped)") : uiText("Incomplete");
  const supersedingId = claim.supersededBy ?? claim.supersededByChoiceId ?? serverClaim?.supersededBy ?? serverClaim?.supersededByChoiceId;
  const supersededId = claim.supersededChoiceId ?? serverClaim?.supersededChoiceId;
  return {
    verdict, verdictLabel, hasConflict, isAffected, isStale, isSuperseded, isAmbiguous,
    coverage, coveredClauses, uncoveredClauses, roundedFields,
    transitionGist: buildClaimTransitionGist(claim, serverClaim), transitions,
    supersedingChoice: supersedingId ? allClaims.find(c => c.id === supersedingId) ?? null : null,
    supersededChoice: supersededId ? allClaims.find(c => c.id === supersededId) ?? null : null,
  };
}

// --- 2. Choice Per-Option Independent Links & Rationale Extraction ---

export interface ChoiceOptionView { index: number; label: string; rationale: string | null; links: string[]; rawText: string }
export interface ChoiceAlternativesView {
  topic: string | null; primaryText: string; primaryLinks: string[];
  choiceStatus: Claim['choiceStatus']; supersedingChoice: Claim | null; alternatives: ChoiceOptionView[];
}

const EXPLICIT_RATIONALE_RE = /^(.*?)(?:\s*[—–]\s+|\s+--\s+|\s*;\s*(?=(?:because|since|reason|rationale|trade-?off|why|因为|由于|理由|权衡)\b)|\s+(?=(?:because|since|因为|由于)\b)|(?:\s*[:：]\s+(?=(?:because|since|reason|rationale|trade-?off|因为|由于|理由|权衡)\b)))(.+)$/i;
const PAREN_RATIONALE_RE = /^(.*?)\s*[（(]([^()（）]{4,})[）)]\s*[.。;；]?$/;
const LABEL_COLON_RATIONALE_RE = /^([^:：]{2,48}?)\s*[:：]\s+(.{6,})$/;

export function parseAlternativeRationale(text: string, links: readonly string[], explicitRationale?: string | null): { label: string; rationale: string | null } {
  const cleaned = withoutPaths(text, [...links]).replace(/\s+\bin\s*[.。;；]?$/i, '').replace(/[.。;；]+$/, '').trim();
  if (explicitRationale?.trim()) return { label: cleaned ? capital(cleaned) : (links[0]?.split('/').at(-1) ?? uiText("Alternative option")), rationale: explicitRationale.trim() };
  if (!cleaned) return { label: links[0]?.split('/').at(-1) ?? uiText("Alternative option"), rationale: null };
  const paren = PAREN_RATIONALE_RE.exec(cleaned);
  if (paren) {
    const head = paren[1]!.replace(/\s+\bin$/i, '').trim(), note = paren[2]!.trim();
    if (head && note && !links.includes(note)) return { label: capital(head), rationale: note };
  }
  const explicit = EXPLICIT_RATIONALE_RE.exec(cleaned);
  if (explicit) {
    const head = explicit[1]!.replace(/\s+\bin$/i, '').replace(/[,;:\s]+$/, '').trim();
    const note = explicit[2]!.replace(/^(?:rationale|reason|trade-?off|理由|权衡)\s*[:：-]?\s*/i, '').trim();
    if (head && note) return { label: capital(head), rationale: note };
  }
  const colon = LABEL_COLON_RATIONALE_RE.exec(cleaned);
  if (colon && !/^(?:alternative|option|instead|备选|替代)$/i.test(colon[1]!.trim())) {
    return { label: capital(colon[1]!.trim()), rationale: colon[2]!.trim() };
  }
  return { label: capital(cleaned), rationale: null };
}

export function extractChoiceOptionsView(claim: Claim, allClaims: readonly Claim[] = []): ChoiceAlternativesView {
  const primaryLinks = [...new Set(claim.citedPaths ?? claim.paths)].filter(Boolean);
  const { topic, rest } = topicOf(withoutPaths(claim.text, primaryLinks));
  const alternatives: ChoiceOptionView[] = (claim.alternatives ?? claim.statement?.alternatives ?? []).map((alt, index) => {
    const ownLinks = [...new Set(alt.citedPaths ?? alt.links ?? [])].filter(Boolean);
    const maybeRat = 'rationale' in alt && typeof (alt as { rationale?: unknown }).rationale === 'string' ? (alt as { rationale?: string }).rationale : null;
    const { label, rationale } = parseAlternativeRationale(alt.text, ownLinks, maybeRat);
    return { index, label, rationale, links: ownLinks, rawText: alt.text };
  });
  const supersedingId = claim.supersededBy ?? claim.supersededByChoiceId;
  return {
    topic, primaryText: rest || claim.text, primaryLinks,
    choiceStatus: claim.choiceStatus ?? (claim.kind === 'choice' ? 'active' : undefined),
    supersedingChoice: supersedingId ? allClaims.find(c => c.id === supersedingId) ?? null : null,
    alternatives,
  };
}

// --- 3. Read-Only Column Trial Pure Engine ---

export type TrialStatus = 'conflict' | 'empty' | 'unknown' | 'aligned-in-trial';
export interface ColumnTrialGroupKey {
  projectId: string; notesSnapshot: string; workLine: string; tablePath: string;
  tableVersion: string; keyColumn: string; comparableFields: string[]; groupSignature: string;
}
export interface ColumnTrialClaimMember { claimId: string; label: string; keyValue?: string; claim: Claim }
export interface ColumnTrialGroup {
  eligible: boolean; ineligibleReason?: string; groupKey: ColumnTrialGroupKey | null;
  keyColumn: string | null; comparableColumns: string[]; members: ColumnTrialClaimMember[];
  excludedSiblingClaims: Array<{ claimId: string; reason: string }>;
}
export interface ColumnTrialFieldView { field: FindingFieldCheck; column: string; trialState: 'excluded' | 'exact' | 'rounded' | 'conflict' | 'unknown' }
export interface ColumnTrialDeclarationView { declaration: FindingDeclarationCheck; trialState: 'not-applicable-in-trial' | 'conflict' | 'unknown' | 'match'; excludedByFields: string[]; reason?: string }
export interface ColumnTrialCounts {
  conflicts: number; unknown: number; matched: number; applicable: number;
  fieldConflicts: number; fieldUnknown: number; fieldMatched: number; fieldApplicable: number;
  declConflicts: number; declUnknown: number; declApplicable: number; notApplicableDeclarations: number;
  hasCoverageLimit: boolean; hasTruncationOrProblems: boolean;
}
export interface ColumnTrialMemberResult {
  claimId: string; label: string; keyValue?: string; status: TrialStatus;
  baseline: ColumnTrialCounts; current: ColumnTrialCounts;
  fields: ColumnTrialFieldView[]; declarations: ColumnTrialDeclarationView[];
}
export interface ColumnTrialEvaluation {
  eligible: boolean; status: TrialStatus; statusLabel: string;
  excludedColumns: string[]; blockedKeyExclusion: boolean;
  baseline: ColumnTrialCounts; current: ColumnTrialCounts; members: ColumnTrialMemberResult[];
}

function defaultTableVersionOf(claim: Claim): string {
  const tablePath = claim.consistency?.table;
  if (!tablePath) return '';
  const tf = claim.trace?.files.find(f => f.path === tablePath);
  return tf?.currentSha256 ?? tf?.boundSha256 ?? tf?.kept?.resource.version ?? 'current';
}

function extractComparableColumns(check: FindingCheck | undefined): string[] {
  if (!check || !check.key) return [];
  const cols = new Set<string>();
  for (const f of check.fields) {
    const col = fieldColumnName(f);
    if (col && col !== check.key) cols.add(col);
  }
  return [...cols].sort();
}

export function buildColumnTrialGroup(input: {
  projectId: string; notesSnapshot?: string; claim: Claim; allClaims: readonly Claim[];
  tableVersionOf?: (claim: Claim) => string;
}): ColumnTrialGroup {
  const { projectId, claim, allClaims } = input;
  const check = claim.consistency;
  const versionOf = input.tableVersionOf ?? defaultTableVersionOf;
  if (!check || !check.table || !check.key) {
    return { eligible: false, ineligibleReason: uiText("Column trial requires a finding checked against a keyed table."), groupKey: null, keyColumn: check?.key ?? null, comparableColumns: [], members: [], excludedSiblingClaims: [] };
  }
  const comparableFields = extractComparableColumns(check);
  if (!comparableFields.length) {
    return { eligible: false, ineligibleReason: uiText("No comparable non-key columns are available for column trial."), groupKey: null, keyColumn: check.key, comparableColumns: [], members: [], excludedSiblingClaims: [] };
  }
  const notesSnapshot = input.notesSnapshot ?? check.notesSha256 ?? '';
  const tableVersion = versionOf(claim);
  const groupSignature = JSON.stringify([projectId, notesSnapshot, claim.line, check.table, tableVersion, check.key, comparableFields]);
  const groupKey: ColumnTrialGroupKey = { projectId, notesSnapshot, workLine: claim.line, tablePath: check.table, tableVersion, keyColumn: check.key, comparableFields, groupSignature };
  const members: ColumnTrialClaimMember[] = [], excludedSiblingClaims: Array<{ claimId: string; reason: string }> = [];
  const candidates = allClaims.some(c => c.id === claim.id) ? allClaims : [claim, ...allClaims];
  for (const c of candidates) {
    if (c.kind !== 'finding' || !c.consistency || c.line !== claim.line) continue;
    const cc = c.consistency;
    if (cc.table !== check.table) { excludedSiblingClaims.push({ claimId: c.id, reason: 'different-table' }); continue; }
    if ((input.notesSnapshot ?? cc.notesSha256 ?? '') !== notesSnapshot) { excludedSiblingClaims.push({ claimId: c.id, reason: 'different-notes-snapshot' }); continue; }
    if (versionOf(c) !== tableVersion) { excludedSiblingClaims.push({ claimId: c.id, reason: 'different-table-version' }); continue; }
    if (cc.key !== check.key) { excludedSiblingClaims.push({ claimId: c.id, reason: 'different-key-column' }); continue; }
    const cf = extractComparableColumns(cc);
    if (cf.length !== comparableFields.length || cf.some((f, i) => f !== comparableFields[i])) {
      excludedSiblingClaims.push({ claimId: c.id, reason: 'different-comparable-fields' }); continue;
    }
    members.push({ claimId: c.id, label: cc.keyValue ? `${cc.key}=${cc.keyValue}` : c.text.slice(0, 48), ...(cc.keyValue ? { keyValue: cc.keyValue } : {}), claim: c });
  }
  return { eligible: members.length > 0, groupKey, keyColumn: check.key, comparableColumns: comparableFields, members, excludedSiblingClaims };
}

export function resolveTrialStatus(counts: { conflicts: number; unknown: number; applicable: number; hasCoverageLimit?: boolean; hasTruncationOrProblems?: boolean }): TrialStatus {
  if (counts.conflicts > 0) return 'conflict';
  if (counts.applicable <= 0) return 'empty';
  if (counts.unknown > 0 || counts.hasCoverageLimit || counts.hasTruncationOrProblems) return 'unknown';
  return 'aligned-in-trial';
}

export function trialStatusLabel(status: TrialStatus): string {
  if (status === 'conflict') return uiText("Conflicts remain in trial");
  if (status === 'empty') return uiText("No remaining items in trial");
  if (status === 'unknown') return uiText("Unknown — unresolved items remain");
  return uiText("Consistent within trial scope");
}

function evaluateSingleClaimInTrial(member: ColumnTrialClaimMember, excludedSet: ReadonlySet<string>) {
  const check = member.claim.consistency!;
  const fields: ColumnTrialFieldView[] = check.fields.map(field => {
    const column = fieldColumnName(field);
    if (excludedSet.has(column)) return { field, column, trialState: 'excluded' };
    const b = fieldStatusBucket(field);
    return { field, column, trialState: b === 'incomplete' ? 'unknown' : b };
  });
  // Mechanical linkage strictly via structured `declaration.dependedFields` (zero regex over prose).
  const declarations: ColumnTrialDeclarationView[] = check.declarations.map(declaration => {
    const excludedByFields = (Array.isArray(declaration.dependedFields) ? declaration.dependedFields : []).filter(df => excludedSet.has(df));
    if (excludedByFields.length > 0) {
      return { declaration, trialState: 'not-applicable-in-trial', excludedByFields, reason: uiText("Not applicable in trial — depends on excluded column: {0}", excludedByFields.join(', ')) };
    }
    const outcomes = declaration.tableApplicable === false ? [declaration.report] : [declaration.report, declaration.table];
    return { declaration, trialState: outcomes.includes('conflict') ? 'conflict' : outcomes.includes('unknown') ? 'unknown' : 'match', excludedByFields: [] };
  });
  const activeFields = fields.filter(f => f.trialState !== 'excluded');
  const activeDecls = declarations.filter(d => d.trialState !== 'not-applicable-in-trial');
  const fieldConflicts = activeFields.filter(f => f.trialState === 'conflict').length;
  const fieldUnknown = activeFields.filter(f => f.trialState === 'unknown').length;
  const fieldMatched = activeFields.filter(f => f.trialState === 'exact' || f.trialState === 'rounded').length;
  const declConflicts = activeDecls.filter(d => d.trialState === 'conflict').length;
  const declUnknown = activeDecls.filter(d => d.trialState === 'unknown').length;
  const declMatched = activeDecls.filter(d => d.trialState === 'match').length;
  const figChecks = check.figureChecks ?? [];
  const figConflicts = figChecks.filter(fc => fc.verdict === 'conflict').length;
  const figUnknown = figChecks.filter(fc => fc.verdict === 'incomplete').length;
  const counts: ColumnTrialCounts = {
    conflicts: fieldConflicts + declConflicts + figConflicts, unknown: fieldUnknown + declUnknown + figUnknown,
    matched: fieldMatched + declMatched, applicable: activeFields.length + activeDecls.length + figChecks.length,
    fieldConflicts, fieldUnknown, fieldMatched, fieldApplicable: activeFields.length,
    declConflicts, declUnknown, declApplicable: activeDecls.length,
    notApplicableDeclarations: declarations.length - activeDecls.length,
    hasCoverageLimit: check.coverage === 'partial' || check.uncoveredClauses.length > 0,
    hasTruncationOrProblems: check.problems.length > 0 || figUnknown > 0,
  };
  return { counts, fields, declarations };
}

const emptyTrialCounts = (): ColumnTrialCounts => ({
  conflicts: 0, unknown: 0, matched: 0, applicable: 0, fieldConflicts: 0, fieldUnknown: 0,
  fieldMatched: 0, fieldApplicable: 0, declConflicts: 0, declUnknown: 0, declApplicable: 0,
  notApplicableDeclarations: 0, hasCoverageLimit: false, hasTruncationOrProblems: false,
});

function sumTrialCounts(items: readonly ColumnTrialCounts[]): ColumnTrialCounts {
  return items.reduce((a, c) => ({
    conflicts: a.conflicts + c.conflicts, unknown: a.unknown + c.unknown, matched: a.matched + c.matched, applicable: a.applicable + c.applicable,
    fieldConflicts: a.fieldConflicts + c.fieldConflicts, fieldUnknown: a.fieldUnknown + c.fieldUnknown,
    fieldMatched: a.fieldMatched + c.fieldMatched, fieldApplicable: a.fieldApplicable + c.fieldApplicable,
    declConflicts: a.declConflicts + c.declConflicts, declUnknown: a.declUnknown + c.declUnknown,
    declApplicable: a.declApplicable + c.declApplicable, notApplicableDeclarations: a.notApplicableDeclarations + c.notApplicableDeclarations,
    hasCoverageLimit: a.hasCoverageLimit || c.hasCoverageLimit, hasTruncationOrProblems: a.hasTruncationOrProblems || c.hasTruncationOrProblems,
  }), emptyTrialCounts());
}

export function evaluateColumnTrial(group: ColumnTrialGroup, excludedColumns: readonly string[]): ColumnTrialEvaluation {
  if (!group.eligible || !group.groupKey) {
    const z = emptyTrialCounts();
    return { eligible: false, status: 'empty', statusLabel: trialStatusLabel('empty'), excludedColumns: [], blockedKeyExclusion: false, baseline: z, current: z, members: [] };
  }
  const blockedKeyExclusion = Boolean(group.keyColumn && excludedColumns.includes(group.keyColumn));
  const allowedCols = new Set(group.comparableColumns);
  const sanitized = [...new Set(excludedColumns.filter(col => col !== group.keyColumn && allowedCols.has(col)))].sort();
  const emptySet = new Set<string>(), excludedSet = new Set<string>(sanitized);
  const members: ColumnTrialMemberResult[] = group.members.map(member => {
    const baseEval = evaluateSingleClaimInTrial(member, emptySet);
    const curEval = evaluateSingleClaimInTrial(member, excludedSet);
    return {
      claimId: member.claimId, label: member.label, ...(member.keyValue ? { keyValue: member.keyValue } : {}),
      status: resolveTrialStatus(curEval.counts), baseline: baseEval.counts, current: curEval.counts,
      fields: curEval.fields, declarations: curEval.declarations,
    };
  });
  const baseline = sumTrialCounts(members.map(m => m.baseline));
  const current = sumTrialCounts(members.map(m => m.current));
  const status = resolveTrialStatus(current);
  return { eligible: true, status, statusLabel: trialStatusLabel(status), excludedColumns: sanitized, blockedKeyExclusion, baseline, current, members };
}

// --- 4. Auto-Reset, Write-Isolation & Two-Stage Escape Guards ---

export interface TrialContextSignature {
  projectId: string; grantKey: string; tablePath: string | null;
  tableVersion: string | null; groupSignature: string | null; inspectorOpen: boolean;
}

export function shouldResetColumnTrial(prev: TrialContextSignature | null, next: TrialContextSignature): {
  reset: boolean; reason?: 'inspector-closed' | 'project-changed' | 'grant-changed' | 'table-changed' | 'table-version-changed' | 'group-changed';
} {
  if (!next.inspectorOpen) return { reset: true, reason: 'inspector-closed' };
  if (!prev) return { reset: false };
  if (prev.projectId !== next.projectId) return { reset: true, reason: 'project-changed' };
  if (prev.grantKey !== next.grantKey) return { reset: true, reason: 'grant-changed' };
  if (prev.tablePath !== next.tablePath) return { reset: true, reason: 'table-changed' };
  if (prev.tableVersion !== next.tableVersion) return { reset: true, reason: 'table-version-changed' };
  if (prev.groupSignature !== next.groupSignature || !next.groupSignature) return { reset: true, reason: 'group-changed' };
  return { reset: false };
}

export interface InspectorWriteGate {
  readOnly: boolean; reason: 'none' | 'column-trial' | 'replay-history' | 'both';
  disableWrites: boolean; allowSynthesis: boolean;
}

export function resolveInspectorWriteGate(input: { trialActive: boolean; replayActive: boolean }): InspectorWriteGate {
  const readOnly = input.trialActive || input.replayActive;
  const reason: InspectorWriteGate['reason'] = input.trialActive && input.replayActive ? 'both' : input.trialActive ? 'column-trial' : input.replayActive ? 'replay-history' : 'none';
  return { readOnly, reason, disableWrites: readOnly, allowSynthesis: !readOnly };
}

export type EscapeAction = 'exit-trial' | 'close-inspector' | 'noop';
export function resolveInspectorEscapeAction(input: { trialActive: boolean; inspectorOpen: boolean }): EscapeAction {
  return input.trialActive ? 'exit-trial' : input.inspectorOpen ? 'close-inspector' : 'noop';
}

// --- 5. Tiered Challenge: Shared Applicability Premise vs Revision-Only ---

export type ChallengeScope = 'shared-premise' | 'revision-only';
export type StickyChallengeIntent = 'audit' | 'revise' | 'protect' | 'compare';
export interface ChallengeClassification { scope: ChallengeScope; defaultStance: StickyChallengeIntent; allowedStances: StickyChallengeIntent[]; label: string; effectSummary: string }
export interface TieredChallengeRecommendation { id: string; kind: 'revise-notes' | 'update-script' | 'keep-original' | 'other'; label: string; dependsOnSharedPremise: boolean; claimId?: string; status: 'active' | 'pending-review' | 'paused' }
export interface TieredChallengeLiteralItem { claimId: string; rowKey?: string; field: string; reported?: string; actual?: string; status: 'conflict' | 'unknown' | 'match' }
export interface TieredChallengeTargetState { claimId: string; sharedPremiseLabel?: string; literalDiscrepancies: TieredChallengeLiteralItem[]; recommendations: TieredChallengeRecommendation[] }
export interface TieredChallengeEffectResult {
  scope: ChallengeScope; stance: StickyChallengeIntent; premiseStatus: 'challenged-pending-review' | 'intact';
  literalDiscrepancies: TieredChallengeLiteralItem[]; independentConflictsPreserved: number; recommendations: TieredChallengeRecommendation[];
}

export function classifyChallengeScope(scope: ChallengeScope, preferredStance?: StickyChallengeIntent): ChallengeClassification {
  if (scope === 'shared-premise') {
    return {
      scope, defaultStance: preferredStance === 'compare' ? 'compare' : 'audit', allowedStances: ['audit', 'compare'],
      label: uiText("Challenge shared applicability premise"),
      effectSummary: uiText("Marks mutually opposing recommendations relying on this premise as pending review, without erasing literal table differences or independent conflicts in other rows."),
    };
  }
  return {
    scope, defaultStance: preferredStance === 'revise' ? 'revise' : 'protect', allowedStances: ['protect', 'revise'],
    label: uiText("Challenge revision suggestion only"),
    effectSummary: uiText("Pauses only the proposed revision suggestion while keeping the underlying literal discrepancy and premise intact."),
  };
}

export function applyTieredChallengeEffect(
  state: TieredChallengeTargetState,
  input: { scope: ChallengeScope; stance?: StickyChallengeIntent; targetClaimId?: string },
): TieredChallengeEffectResult {
  const cls = classifyChallengeScope(input.scope, input.stance);
  const targetId = input.targetClaimId ?? state.claimId;
  const literalDiscrepancies = state.literalDiscrepancies.map(item => ({ ...item }));
  const independentConflictsPreserved = literalDiscrepancies.filter(item => item.claimId !== targetId && item.status === 'conflict').length;
  const recommendations: TieredChallengeRecommendation[] = state.recommendations.map(rec => {
    if (input.scope === 'shared-premise') return rec.dependsOnSharedPremise ? { ...rec, status: 'pending-review' } : { ...rec };
    return rec.kind === 'revise-notes' && (!rec.claimId || rec.claimId === targetId) ? { ...rec, status: 'paused' } : { ...rec };
  });
  return {
    scope: input.scope, stance: cls.defaultStance,
    premiseStatus: input.scope === 'shared-premise' ? 'challenged-pending-review' : 'intact',
    literalDiscrepancies, independentConflictsPreserved, recommendations,
  };
}

export function buildDefaultChallengeState(claim: Claim, allClaims: readonly Claim[] = []): TieredChallengeTargetState {
  const candidates = allClaims.some(c => c.id === claim.id) ? allClaims : [claim, ...allClaims];
  const literalDiscrepancies: TieredChallengeLiteralItem[] = [];
  for (const c of candidates) {
    for (const f of c.consistency?.fields ?? []) {
      literalDiscrepancies.push({
        claimId: c.id, ...(c.consistency?.keyValue ? { rowKey: c.consistency.keyValue } : {}),
        field: f.field, ...(f.reported !== undefined ? { reported: f.reported } : {}),
        ...(f.actual !== undefined ? { actual: f.actual } : {}), status: f.status,
      });
    }
  }
  const hasDeclConflict = Boolean(claim.consistency?.declarations.some(d => d.report === 'conflict' || (d.tableApplicable !== false && d.table === 'conflict')));
  const sharedPremiseField = claim.consistency?.declarations[0]?.dependedFields[0];
  const recommendations: TieredChallengeRecommendation[] = [
    { id: `${claim.id}:revise-notes`, kind: 'revise-notes', label: uiText("Revise project notes to match current table"), dependsOnSharedPremise: true, claimId: claim.id, status: 'active' },
    ...(hasDeclConflict || sharedPremiseField ? [{ id: `${claim.id}:update-script`, kind: 'update-script' as const, label: uiText("Update script/method declaration to match notes"), dependsOnSharedPremise: true, claimId: claim.id, status: 'active' as const }] : []),
  ];
  return { claimId: claim.id, ...(sharedPremiseField ? { sharedPremiseLabel: sharedPremiseField } : {}), literalDiscrepancies, recommendations };
}

export function buildChallengeAnnotationPayload(input: {
  projectId: string; claim: Claim; scope: ChallengeScope; stance?: StickyChallengeIntent;
  noteText: string; anchor: Record<string, unknown>; annotationId?: string;
}) {
  const cls = classifyChallengeScope(input.scope, input.stance);
  const annotationId = input.annotationId ?? ('note-' + sha256Hex(`${input.projectId}:${input.claim.id}:${input.scope}:${Date.now()}:${Math.random()}`).slice(0, 10));
  const targetBrief = input.claim.consistency?.keyValue ?? input.claim.text.slice(0, 40).trim();
  const intentPrefix = input.scope === 'shared-premise' ? 'Challenge shared applicability premise' : 'Challenge revision suggestion only';
  const bodyPrefix = input.scope === 'shared-premise' ? '[Challenge: shared applicability premise]' : '[Challenge: revision suggestion only]';
  return {
    projectId: input.projectId, annotationId, expectedVersion: 0 as const, changeId: 'create-' + annotationId,
    kind: 'question' as const, stance: cls.defaultStance, intent: `${intentPrefix}: ${targetBrief}`.slice(0, 80),
    pinned: true as const, text: `${bodyPrefix} ${input.noteText.trim()}`.trim(), anchor: input.anchor,
  };
}

// --- 6. Historical View Return State & Safe ClaimSelector Re-Anchor ---

export interface GraphReturnState {
  version: 1; selectedId: string | null; selectedKind?: Target['kind'];
  selectedClaimSelector?: ClaimSelector | null; selectedClaimText?: string; selectedLineId?: string | null;
  view: View; inspectorScrollTop: number; updatedAt: number;
}
export interface GraphReanchorNotice {
  kind: 'unanchored'; previousId: string; previousText: string; previousLineId: string | null;
  reason: 'quote-not-found' | 'ambiguous-duplicate' | 'revision-mismatch' | 'selector-ambiguous' | 'target-missing';
  message: string;
}
export interface GraphReturnResolution { selectedId: string | null; view: View | null; inspectorScrollTop: number; reanchorNotice: GraphReanchorNotice | null }

export const graphReturnStorageKey = (projectId: string, grantKey: string) => `rho.graph.returnState.v1:${projectId}:${grantKey}`;

export function saveGraphViewMemory(storage: Pick<Storage, 'setItem'> | null | undefined, projectId: string, grantKey: string, state: GraphReturnState): void {
  if (!storage) return;
  try { storage.setItem(graphReturnStorageKey(projectId, grantKey), JSON.stringify(state)); } catch { /* ignore */ }
}

export function loadGraphViewMemory(storage: Pick<Storage, 'getItem'> | null | undefined, projectId: string, grantKey: string): GraphReturnState | null {
  if (!storage) return null;
  try {
    const raw = storage.getItem(graphReturnStorageKey(projectId, grantKey));
    if (!raw) return null;
    const p = JSON.parse(raw) as Partial<GraphReturnState>;
    if (p.version !== 1 || !p.view || !Number.isFinite(p.view.x) || !Number.isFinite(p.view.y) || !Number.isFinite(p.view.k)) return null;
    return {
      version: 1, selectedId: typeof p.selectedId === 'string' ? p.selectedId : null,
      ...(p.selectedKind ? { selectedKind: p.selectedKind } : {}),
      ...(p.selectedClaimSelector ? { selectedClaimSelector: p.selectedClaimSelector } : {}),
      ...(typeof p.selectedClaimText === 'string' ? { selectedClaimText: p.selectedClaimText } : {}),
      ...(p.selectedLineId !== undefined ? { selectedLineId: p.selectedLineId } : {}),
      view: { x: p.view.x, y: p.view.y, k: p.view.k },
      inspectorScrollTop: Number.isFinite(p.inspectorScrollTop) && (p.inspectorScrollTop ?? 0) >= 0 ? p.inspectorScrollTop! : 0,
      updatedAt: Number.isFinite(p.updatedAt) ? p.updatedAt! : 0,
    };
  } catch { return null; }
}

export function clearGraphViewMemory(storage: Pick<Storage, 'removeItem'> | null | undefined, projectId: string, grantKey: string): void {
  if (!storage) return;
  try { storage.removeItem(graphReturnStorageKey(projectId, grantKey)); } catch { /* ignore */ }
}

export function resolveGraphReturnTarget(saved: GraphReturnState | null, layers: WorkLayers, notesText: string): GraphReturnResolution {
  if (!saved) return { selectedId: null, view: null, inspectorScrollTop: 0, reanchorNotice: null };
  if (!saved.selectedId) return { selectedId: null, view: saved.view, inspectorScrollTop: 0, reanchorNotice: null };
  const unanchored = (reason: GraphReanchorNotice['reason']): GraphReturnResolution => ({
    selectedId: null, view: saved.view, inspectorScrollTop: 0,
    reanchorNotice: {
      kind: 'unanchored', previousId: saved.selectedId!, previousText: saved.selectedClaimText ?? saved.selectedId!,
      previousLineId: saved.selectedLineId && layers.nodes.has(saved.selectedLineId) ? saved.selectedLineId : null,
      reason, message: uiText("This item changed and cannot be uniquely relocated."),
    },
  });
  if (saved.selectedKind === 'claim' || saved.selectedClaimSelector) {
    const exactClaim = layers.claims.find(c => c.id === saved.selectedId);
    if (saved.selectedClaimSelector) {
      const selRes = resolveClaimSelector(notesText, saved.selectedClaimSelector);
      if (!selRes.matched) return unanchored(selRes.reason === 'unique' ? 'target-missing' : selRes.reason);
      if (exactClaim && !exactClaim.ambiguous && !exactClaim.selector?.ambiguous) {
        return { selectedId: exactClaim.id, view: saved.view, inspectorScrollTop: saved.inspectorScrollTop, reanchorNotice: null };
      }
      const matches = layers.claims.filter(c =>
        !c.ambiguous && !c.selector?.ambiguous && c.line === saved.selectedClaimSelector!.lineKey
        && (c.selector?.exactQuote ?? c.quote?.exact) === saved.selectedClaimSelector!.exactQuote && c.statement.line === selRes.line);
      return matches.length === 1
        ? { selectedId: matches[0]!.id, view: saved.view, inspectorScrollTop: saved.inspectorScrollTop, reanchorNotice: null }
        : unanchored(matches.length > 1 ? 'ambiguous-duplicate' : 'target-missing');
    }
    return exactClaim && !exactClaim.ambiguous && !exactClaim.selector?.ambiguous
      ? { selectedId: exactClaim.id, view: saved.view, inspectorScrollTop: saved.inspectorScrollTop, reanchorNotice: null }
      : unanchored(exactClaim?.ambiguous ? 'selector-ambiguous' : 'target-missing');
  }
  if (layers.nodes.has(saved.selectedId)) return { selectedId: saved.selectedId, view: saved.view, inspectorScrollTop: saved.inspectorScrollTop, reanchorNotice: null };
  const pipe = saved.selectedId.indexOf('|');
  if (pipe > 0 && layers.nodes.has(saved.selectedId.slice(0, pipe)) && layers.artifacts.has(saved.selectedId.slice(pipe + 1))) {
    return { selectedId: saved.selectedId, view: saved.view, inspectorScrollTop: saved.inspectorScrollTop, reanchorNotice: null };
  }
  if (saved.selectedId.startsWith('t:')) {
    const cid = saved.selectedId.slice(2);
    if ([...layers.nodes.values()].some(n => n.conversationId === cid || n.conversations?.includes(cid))) {
      return { selectedId: saved.selectedId, view: saved.view, inspectorScrollTop: saved.inspectorScrollTop, reanchorNotice: null };
    }
  }
  return unanchored('target-missing');
}

// --- 7. Controller Hook for WorkGraph (Trial, Two-Stage Esc, Return State, P1 Answer Link) ---

export function useCognitiveInspectorController(params: {
  projectId: string; grantKey: string; layers: WorkLayers; notesText: string; target: Target | null;
  selected: string | null; setSelected: (id: string | null) => void; setOpen: Dispatch<SetStateAction<Set<string>>>;
  cursor: number | null; inspectorOpen: boolean; loading: boolean; hasInitialNav: boolean;
  viewNow: RefObject<View>; setView: (v: View) => void; touched: RefObject<boolean>;
  drawerOpen: boolean; searchFocused: boolean; onCloseInspector: () => void;
}) {
  const { projectId, grantKey, layers, notesText, target, selected, setSelected, setOpen, cursor, inspectorOpen, loading, hasInitialNav, viewNow, setView, touched, drawerOpen, searchFocused, onCloseInspector } = params;
  const [trialActive, setTrialActive] = useState(false);
  const [excludedColumns, setExcludedColumns] = useState<string[]>([]);
  const [reanchorNotice, setReanchorNotice] = useState<GraphReanchorNotice | null>(null);
  const [restoredScroll, setRestoredScroll] = useState<{ id: string; top: number } | null>(null);
  const inspectorBodyRef = useRef<HTMLDivElement | null>(null);
  const prevTrialCtxRef = useRef<TrialContextSignature | null>(null);
  const prevGrantRef = useRef(grantKey);
  const restoredKeyRef = useRef('');

  const trialGroup = useMemo(() => (target?.kind === 'claim' ? buildColumnTrialGroup({ projectId, claim: target.claim, allClaims: layers.claims }) : null), [projectId, target, layers.claims]);
  const trialEvaluation = useMemo(() => (trialGroup ? evaluateColumnTrial(trialGroup, trialActive ? excludedColumns : []) : null), [trialGroup, trialActive, excludedColumns]);
  const writeGate = useMemo(() => resolveInspectorWriteGate({ trialActive, replayActive: cursor !== null }), [trialActive, cursor]);

  const trialCtxSig: TrialContextSignature = {
    projectId, grantKey, tablePath: trialGroup?.groupKey?.tablePath ?? null,
    tableVersion: trialGroup?.groupKey?.tableVersion ?? null, groupSignature: trialGroup?.groupKey?.groupSignature ?? null,
    inspectorOpen: inspectorOpen && target?.kind === 'claim',
  };
  useEffect(() => {
    if (shouldResetColumnTrial(prevTrialCtxRef.current, trialCtxSig).reset) { setTrialActive(false); setExcludedColumns([]); }
    prevTrialCtxRef.current = trialCtxSig;
  }, [trialCtxSig.projectId, trialCtxSig.grantKey, trialCtxSig.tablePath, trialCtxSig.tableVersion, trialCtxSig.groupSignature, trialCtxSig.inspectorOpen]);

  const toggleTrial = useCallback((next: boolean) => { setTrialActive(next); if (!next) setExcludedColumns([]); }, []);
  const toggleTrialColumn = useCallback((col: string) => {
    if (trialGroup?.keyColumn && col === trialGroup.keyColumn) return;
    setExcludedColumns(prev => (prev.includes(col) ? prev.filter(c => c !== col) : [...prev, col].sort()));
  }, [trialGroup?.keyColumn]);
  const clearTrial = useCallback(() => setExcludedColumns([]), []);
  const handleEscape = useCallback((): boolean => {
    const action = resolveInspectorEscapeAction({ trialActive, inspectorOpen });
    if (action === 'exit-trial') { setTrialActive(false); setExcludedColumns([]); return true; }
    if (action === 'close-inspector') { onCloseInspector(); return true; }
    return false;
  }, [trialActive, inspectorOpen, onCloseInspector]);

  useEffect(() => {
    if (!inspectorOpen && !trialActive) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || isImeComposing(e) || drawerOpen || searchFocused) return;
      if ((e.target as HTMLElement | null)?.closest('input, textarea, select, [contenteditable]')) return;
      if (handleEscape()) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [inspectorOpen, trialActive, drawerOpen, searchFocused, handleEscape]);

  const persistReturnState = useCallback(() => {
    if (typeof sessionStorage === 'undefined') return;
    const lineId = target?.kind === 'claim' ? target.claim.line : target?.kind === 'file' ? target.line : target?.kind === 'talk' ? target.talk.line : target?.kind === 'work' ? target.node.id : null;
    saveGraphViewMemory(sessionStorage, projectId, grantKey, {
      version: 1, selectedId: selected, ...(target ? { selectedKind: target.kind } : {}),
      ...(target?.kind === 'claim' ? { selectedClaimSelector: target.claim.selector ?? null, selectedClaimText: target.claim.text } : {}),
      selectedLineId: lineId, view: { ...viewNow.current },
      inspectorScrollTop: inspectorBodyRef.current?.scrollTop ?? 0, updatedAt: Date.now(),
    });
  }, [projectId, grantKey, selected, target, viewNow]);
  const persistRef = useRef(persistReturnState);
  persistRef.current = persistReturnState;

  useEffect(() => {
    if (prevGrantRef.current !== grantKey) {
      if (typeof sessionStorage !== 'undefined') clearGraphViewMemory(sessionStorage, projectId, prevGrantRef.current);
      prevGrantRef.current = grantKey; restoredKeyRef.current = '';
      setReanchorNotice(null); setRestoredScroll(null);
    }
  }, [projectId, grantKey]);

  useEffect(() => {
    if (loading || hasInitialNav || typeof sessionStorage === 'undefined') return;
    const key = `${projectId}:${grantKey}`;
    if (restoredKeyRef.current === key || layers.nodes.size <= 1) return;
    restoredKeyRef.current = key;
    const res = resolveGraphReturnTarget(loadGraphViewMemory(sessionStorage, projectId, grantKey), layers, notesText);
    if (res.view) { touched.current = true; viewNow.current = res.view; setView(res.view); }
    if (res.selectedId) {
      const claim = layers.claims.find(c => c.id === res.selectedId);
      const pipe = res.selectedId.indexOf('|');
      const lineToOpen = claim?.line ?? (pipe > 0 ? res.selectedId.slice(0, pipe) : null);
      if (lineToOpen && layers.nodes.has(lineToOpen)) setOpen(prev => new Set([...prev, lineToOpen]));
      setSelected(res.selectedId);
      setRestoredScroll(res.inspectorScrollTop > 0 ? { id: res.selectedId, top: res.inspectorScrollTop } : null);
      setReanchorNotice(null);
    } else if (res.reanchorNotice) setReanchorNotice(res.reanchorNotice);
  }, [loading, hasInitialNav, projectId, grantKey, layers, notesText, setOpen, setSelected, setView, touched]);

  useEffect(() => () => { persistRef.current(); }, []);

  const openOriginalAnswer = useCallback((conversationId: string) => {
    persistReturnState();
    if (typeof location === 'undefined') return;
    location.hash = new URLSearchParams({ project: projectId, page: 'overview', conversation: conversationId, panel: 'none' }).toString();
  }, [persistReturnState, projectId]);

  const restoredScrollTop = selected && restoredScroll?.id === selected ? restoredScroll.top : 0;
  return {
    trialGroup, trialEvaluation, trialActive, excludedColumns, writeGate, reanchorNotice, setReanchorNotice,
    restoredScrollTop, inspectorBodyRef, toggleTrial, toggleTrialColumn, clearTrial, handleEscape,
    persistReturnState, openOriginalAnswer,
  };
}

// --- 8. UI Components (Strictly inside lazy Graph chunk) ---

export type CognitiveInspectorBridge = ReturnType<typeof useCognitiveInspectorController>;

const fieldScopeBadge = (f: FindingFieldCheck) => f.scope === 'rows' ? '@rows' : f.scope === 'col' ? '@col' : f.scope === 'param' ? '@param' : f.scope === 'figure' ? 'figure' : null;
const fieldMatchLabel = (b: 'exact' | 'rounded' | 'conflict' | 'incomplete') => b === 'exact' ? uiText("Exact") : b === 'rounded' ? uiText("Rounded") : b === 'conflict' ? uiText("Conflict") : uiText("Incomplete");

export function ColumnTrialPanel({ group, evaluation, active, excludedColumns, onToggleActive, onToggleColumn, onClear }: {
  group: ColumnTrialGroup; evaluation: ColumnTrialEvaluation; active: boolean; excludedColumns: readonly string[];
  onToggleActive: (next: boolean) => void; onToggleColumn: (col: string) => void; onClear: () => void;
}) {
  if (!group.eligible || !group.groupKey) return null;
  const { baseline, current } = evaluation, n = group.members.length;
  return <section className={'gi-trial-panel' + (active ? ' is-active' : '')} data-column-trial={active ? 'active' : 'inactive'} data-trial-status={active ? evaluation.status : undefined} aria-label={uiText("Read-only column trial")}>
    <div className="gi-trial-head">
      <div className="gi-trial-title"><Icon name="layers" size={13} /><strong>{uiText("Column trial")}</strong>{active && <span className="gi-readonly-pill" data-readonly-badge="column-trial">{uiText("Read-only trial")}</span>}</div>
      <div className="gi-trial-actions">
        {active && excludedColumns.length > 0 && <button type="button" className="text-button" onClick={onClear}>{uiText("Reset columns")}</button>}
        <button type="button" className={'small-button' + (active ? ' active' : '')} aria-pressed={active} onClick={() => onToggleActive(!active)}>{active ? uiText("Exit trial (Esc)") : uiText("Try excluding columns")}</button>
      </div>
    </div>
    {active && <div className="gi-trial-body">
      <p className="gi-trial-note">{uiText("Temporarily narrow comparison scope across {0} matching {1} on {2}. No files or notes are changed.", n, n === 1 ? uiText("claim") : uiText("claims"), group.groupKey.tablePath)}</p>
      <div className="gi-trial-cols" role="group" aria-label={uiText("Columns to exclude in trial")}>
        {group.keyColumn && <label className="gi-trial-col locked" title={uiText("Primary key cannot be excluded")}><input type="checkbox" disabled checked={false} readOnly aria-label={uiText("{0} (Primary key · locked)", group.keyColumn)} /><Icon name="lock" size={11} /><code>{group.keyColumn}</code><small>{uiText("Primary key")}</small></label>}
        {group.comparableColumns.map(col => {
          const checked = excludedColumns.includes(col);
          return <label key={col} className={'gi-trial-col' + (checked ? ' excluded' : '')}><input type="checkbox" checked={checked} onChange={() => onToggleColumn(col)} aria-label={uiText("Exclude column {0}", col)} /><code>{col}</code></label>;
        })}
      </div>
      <div className={'gi-trial-verdict status-' + evaluation.status} role="status" data-trial-verdict={evaluation.status}>
        <div className="gi-trial-verdict-main">
          <strong>{evaluation.statusLabel}</strong>
          <span className="gi-trial-denom">{excludedColumns.length > 0 ? `${baseline.fieldConflicts}/${baseline.fieldApplicable} → ${current.fieldConflicts}/${current.fieldApplicable} ${uiText("field conflicts")}` : `${current.fieldConflicts}/${current.fieldApplicable} ${uiText("field conflicts")}`}</span>
        </div>
        <div className="gi-trial-verdict-meta">
          {current.unknown > 0 && <span className="gi-trial-unknown" data-trial-unknown={current.unknown}>{uiText("{0} unknown", current.unknown)}</span>}
          {current.notApplicableDeclarations > 0 && <span>{uiText("{0} declaration check(s) not applicable in trial", current.notApplicableDeclarations)}</span>}
          {current.hasCoverageLimit && <span>{uiText("Partial coverage limits remain")}</span>}
        </div>
      </div>
      {evaluation.members.length > 1 && <ul className="gi-trial-members" aria-label={uiText("Trial group breakdown")}>
        {evaluation.members.map(m => <li key={m.claimId} data-member-status={m.status}><code>{m.label}</code><span>{m.baseline.fieldConflicts}/{m.baseline.fieldApplicable} → {m.current.fieldConflicts}/{m.current.fieldApplicable}{m.current.unknown > 0 ? ` · ${uiText("{0} unknown", m.current.unknown)}` : ''}</span></li>)}
      </ul>}
    </div>}
  </section>;
}

export function ChoiceAlternativesSection({ claim, allClaims, conversationId, client, projectId, writeGate, onPath, onSelectClaim, onSent }: {
  claim: Claim; allClaims: readonly Claim[]; conversationId: string | null; client?: BrowserClient; projectId?: string;
  writeGate: InspectorWriteGate; onPath: (path: string) => void; onSelectClaim: (id: string) => void; onSent?: (conversationId: string) => void;
}) {
  const view = useMemo(() => extractChoiceOptionsView(claim, allClaims), [claim, allClaims]);
  const [askingIdx, setAskingIdx] = useState<number | null>(null), [draft, setDraft] = useState(''), [busy, setBusy] = useState(false), [err, setErr] = useState('');
  const fileChips = (links: readonly string[]) => links.length > 0 ? (
    <div className="gi-opt-links">{links.map(path => <button key={path} type="button" className="gi-opt-file" title={path} onClick={() => onPath(path)}>
      <Icon name={/\.(png|jpe?g|svg)$/i.test(path) ? 'image' : /\.(csv|tsv)$/i.test(path) ? 'table' : 'file'} size={12} /><span>{path.split('/').at(-1)}</span>
    </button>)}</div>
  ) : null;
  async function sendAlternative() {
    if (writeGate.disableWrites || !client || !projectId || !conversationId || !draft.trim() || busy) return;
    setBusy(true); setErr('');
    try {
      await client.call('conversation.send', { projectId, conversationId, changeId: 'choice-' + crypto.randomUUID(), text: draft.trim() });
      setAskingIdx(null); setDraft(''); onSent?.(conversationId);
    } catch (e) { setErr(e instanceof Error ? e.message : uiText("Rho couldn't reach the Agent session — try again.")); }
    finally { setBusy(false); }
  }
  return <div className="gi-choice-section" data-ci-choice-status={view.choiceStatus ?? 'active'}>
      <div className="gi-choice-primary" data-choice-option="primary">
        <div className="gi-choice-primary-head">
          {view.topic && <span className="gi-choice-topic">{view.topic}</span>}
          <span className={'gi-choice-status status-' + (view.choiceStatus ?? 'active')}>
            {view.choiceStatus === 'superseded' || view.choiceStatus === 'choice-superseded' ? uiText("Superseded") : view.choiceStatus === 'deferred' ? uiText("Deferred") : uiText("Chosen")}
          </span>
        </div>
        <p className="gi-choice-taken">{view.primaryText}</p>
        {fileChips(view.primaryLinks)}
      </div>
      {view.supersedingChoice && <div className="gi-supersession-box" data-superseding-choice={view.supersedingChoice.id}>
        <span>{uiText("Superseded by newer choice:")}</span>
        <button type="button" className="graph-link" onClick={() => onSelectClaim(view.supersedingChoice!.id)}><Icon name="updown" size={13} /><span>{view.supersedingChoice.text}</span></button>
      </div>}
      {view.alternatives.length > 0 && <div className="gi-alternatives-list">
        <strong className="gi-subcaption">{uiText("Alternatives")} ({view.alternatives.length})</strong>
        {view.alternatives.map(opt => <div key={opt.index} className="gi-alternative-card" data-choice-alternative={opt.index}>
          <p className="gi-alternative-label">{opt.label}</p>
          <p className="gi-alternative-rationale" data-rationale-stated={opt.rationale ? 'true' : 'false'}>
            <span>{uiText("Rationale")}:</span> {opt.rationale ? opt.rationale : <em>{uiText("Not stated")}</em>}
          </p>
          {fileChips(opt.links)}
          {conversationId && askingIdx !== opt.index && <button type="button" className="text-button gi-alt-switch-btn" disabled={writeGate.disableWrites} title={writeGate.disableWrites ? uiText("Disabled in read-only mode") : undefined}
            onClick={() => { if (writeGate.disableWrites) return; setAskingIdx(opt.index); setDraft(`Use this option instead: “${opt.rawText || opt.label}” (in place of “${claim.text}”). Redo what depends on it and update the notes.`); setErr(''); }}>
            {uiText("Use this instead…")}
          </button>}
          {conversationId && !writeGate.disableWrites && askingIdx === opt.index && <div className="gi-alt-send-box">
            <textarea rows={2} value={draft} onChange={e => setDraft(e.target.value)} aria-label={uiText("Message to the Agent")} />
            {err && <p className="inline-error" role="alert">{err}</p>}
            <div className="gi-alt-send-actions"><button type="button" onClick={() => setAskingIdx(null)}>{uiText("Cancel")}</button>
              <button type="button" className="primary" disabled={busy || !draft.trim()} onClick={() => void sendAlternative()}>{busy ? uiText("Sending…") : uiText("Send to the Agent")}</button></div>
          </div>}
        </div>)}
      </div>}
    </div>;
}

export function TieredChallengePanel({ claim, allClaims, notesText, client, snapshot, writeGate, onCreated }: {
  claim: Claim; allClaims: readonly Claim[]; notesText: string; client?: BrowserClient; snapshot?: WorkspaceSnapshot;
  writeGate: InspectorWriteGate; onCreated?: (annotationId: string, scope: ChallengeScope, stance: StickyChallengeIntent) => void;
}) {
  const [openScope, setOpenScope] = useState<ChallengeScope | null>(null), [stance, setStance] = useState<StickyChallengeIntent>('audit');
  const [noteText, setNoteText] = useState(''), [busy, setBusy] = useState(false), [error, setError] = useState('');
  const [recorded, setRecorded] = useState<{ scope: ChallengeScope; stance: StickyChallengeIntent; effect: TieredChallengeEffectResult } | null>(null);
  const canCreate = Boolean(snapshot?.catalog.operations.some(op => op.method === 'annotation.create' && op.authorized && op.state === 'available'));
  const disabled = writeGate.disableWrites || !canCreate;
  const targetState = useMemo(() => buildDefaultChallengeState(claim, allClaims), [claim, allClaims]);
  const previewEffect = useMemo(() => (openScope ? applyTieredChallengeEffect(targetState, { scope: openScope, stance }) : recorded?.effect ?? null), [openScope, stance, targetState, recorded]);
  const selectScope = (next: ChallengeScope) => {
    if (disabled) return;
    if (openScope === next) { setOpenScope(null); setError(''); return; }
    setOpenScope(next); setStance(classifyChallengeScope(next).defaultStance); setError('');
  };

  async function submitChallenge() {
    if (disabled || !openScope || !noteText.trim() || busy || !client || !snapshot) return;
    setBusy(true); setError('');
    try {
      let anchor: Record<string, unknown> | null = null;
      if (snapshot.catalog.operations.some(op => op.method === 'document.open' && op.authorized && op.state === 'available')) {
        const doc = await client.call('document.open', { projectId: snapshot.project.id, path: 'project-notes.md' });
        const content = doc.content ?? notesText, exact = claim.quote?.exact ?? claim.statement?.source ?? claim.text;
        const idx = exact ? content.indexOf(exact) : -1, from = idx >= 0 ? idx : 0, to = idx >= 0 ? idx + exact.length : Math.min(content.length, 1);
        const startLine = (claim.statement?.line ?? 0) + 1, endLine = (claim.statement?.endLine ?? claim.statement?.line ?? 0) + 1;
        anchor = { kind: 'document', documentId: doc.id, version: doc.version, from, to, lines: [startLine, Math.max(startLine, endLine)], path: 'project-notes.md', ...(claim.quote ? { quote: { exact: claim.quote.exact, prefix: claim.quote.prefix, suffix: claim.quote.suffix } } : {}) };
      } else {
        const res = snapshot.resources.find(r => r.path === 'project-notes.md' || r.path === claim.consistency?.table);
        if (res) anchor = { kind: 'resource', path: res.path, resource: { id: res.id, version: res.version } };
      }
      if (!anchor) throw new Error(uiText("Could not anchor this challenge to project-notes.md."));
      const payload = buildChallengeAnnotationPayload({ projectId: snapshot.project.id, claim, scope: openScope, stance, noteText, anchor });
      await client.call('annotation.create', payload as never);
      const effect = applyTieredChallengeEffect(targetState, { scope: openScope, stance: payload.stance });
      setRecorded({ scope: openScope, stance: payload.stance, effect }); setOpenScope(null); setNoteText('');
      onCreated?.(payload.annotationId, openScope, payload.stance);
    } catch (e) { setError(e instanceof Error ? e.message : uiText("Could not save challenge note.")); }
    finally { setBusy(false); }
  }

  return (
    <div className="gi-challenge-panel" data-tiered-challenge="true" data-disabled={disabled || undefined}>
      <div className="gi-challenge-head">
        <strong>{uiText("Raise a scoped challenge")}</strong>
        {writeGate.disableWrites && <span className="gi-readonly-pill">{writeGate.reason === 'replay-history' ? uiText("Read-only history") : uiText("Read-only trial")}</span>}
      </div>
      <div className="gi-challenge-triggers">
        <button type="button" className={'small-button' + (openScope === 'shared-premise' ? ' active' : '')} disabled={disabled} data-challenge-btn="shared-premise" onClick={() => selectScope('shared-premise')}>{uiText("Challenge shared applicability premise")}</button>
        <button type="button" className={'small-button' + (openScope === 'revision-only' ? ' active' : '')} disabled={disabled} data-challenge-btn="revision-only" onClick={() => selectScope('revision-only')}>{uiText("Challenge revision suggestion only")}</button>
      </div>
      {openScope && !disabled && (() => {
        const cls = classifyChallengeScope(openScope, stance);
        return <div className="gi-challenge-form" data-challenge-scope={openScope}>
          <p className="gi-challenge-effect">{cls.effectSummary}</p>
          <div className="gi-challenge-stances" role="group" aria-label={uiText("Sticky note intent")}>
            {cls.allowedStances.map(st => <button key={st} type="button" className={'gi-stance-chip' + (stance === st ? ' active' : '')} aria-pressed={stance === st} onClick={() => setStance(st)}>{st}</button>)}
          </div>
          <textarea rows={2} value={noteText} disabled={busy} onChange={e => setNoteText(e.target.value)}
            placeholder={openScope === 'shared-premise' ? uiText("Describe which shared applicability premise needs review…") : uiText("Describe why the revision suggestion should pause…")} />
          {error && <p className="inline-error" role="alert">{error}</p>}
          <div className="gi-challenge-form-actions"><button type="button" disabled={busy} onClick={() => setOpenScope(null)}>{uiText("Cancel")}</button>
            <button type="button" className="primary" disabled={busy || !noteText.trim()} onClick={() => void submitChallenge()}>{busy ? uiText("Saving…") : uiText("Save challenge note")}</button></div>
        </div>;
      })()}
      {previewEffect && <div className="gi-challenge-impact" data-challenge-impact={previewEffect.scope}>
        <small>{previewEffect.scope === 'shared-premise' ? uiText("Opposing recommendations marked pending review; raw literal differences stay visible.") : uiText("Revision suggestion paused; literal table discrepancy and premise stay intact.")}</small>
        <ul>{previewEffect.recommendations.map(rec => <li key={rec.id} data-rec-status={rec.status}><span>{rec.label}</span><b>{rec.status === 'pending-review' ? uiText("Pending review") : rec.status === 'paused' ? uiText("Paused") : uiText("Active")}</b></li>)}</ul>
        {previewEffect.independentConflictsPreserved > 0 && <small>{uiText("{0} independent conflict(s) in other rows remain untouched.", previewEffect.independentConflictsPreserved)}</small>}
      </div>}
    </div>
  );
}

export function ClaimCognitiveInspector({
  claim, allClaims, serverClaim, notesText, conversationId, client, snapshot, trialGroup, trialEvaluation,
  trialActive, excludedColumns, writeGate, onToggleTrial, onToggleTrialColumn, onClearTrial, onPath,
  onSelectClaim, onOpenOriginalAnswer, onOpenNotes, onAgent, resolvedLine, extraChildren,
}: {
  claim: Claim; allClaims: readonly Claim[]; serverClaim?: ServerClaimWithTransitions; notesText: string;
  conversationId: string | null; client?: BrowserClient; snapshot?: WorkspaceSnapshot;
  trialGroup: ColumnTrialGroup; trialEvaluation: ColumnTrialEvaluation; trialActive: boolean;
  excludedColumns: readonly string[]; writeGate: InspectorWriteGate;
  onToggleTrial: (next: boolean) => void; onToggleTrialColumn: (col: string) => void; onClearTrial: () => void;
  onPath: (path: string) => void; onSelectClaim: (id: string) => void; onOpenOriginalAnswer?: (conversationId: string) => void;
  onOpenNotes: () => void; onAgent?: (conversationId?: string) => void; resolvedLine: number; extraChildren?: ReactNode;
}) {
  const analysis = useMemo(() => resolveClaimCognitiveVerdict(claim, allClaims, serverClaim), [claim, allClaims, serverClaim]);
  const memberTrial = useMemo(() => (trialActive ? trialEvaluation.members.find(m => m.claimId === claim.id) ?? null : null), [trialActive, trialEvaluation, claim.id]);
  const check = claim.consistency;
  const figChecks: FindingFigureMarkCheck[] = check?.figureChecks ?? [];
  const distribution = analysis.transitions.find(tr =>
    tr.status === 'computed' && tr.keyBasis === 'unkeyed-distribution'
    && !tr.targetedRowChanges?.length && tr.summaryLine === analysis.transitionGist);
  const totalClauses = analysis.coveredClauses.length + analysis.uncoveredClauses.length;
  const issues = [...new Set([...(check?.problems ?? []), ...(check?.incompleteReasons ?? [])])];

  return <div className="gi-cognitive-flow" data-ci-verdict={analysis.verdict}>
    <section className="gi-ci-block" data-ci-section="statement-coverage">
      <div className="gi-ci-verdict-row">
        <span className={'gi-verdict-badge verdict-' + analysis.verdict} data-verdict={analysis.verdict}>{analysis.verdictLabel}</span>
        {writeGate.readOnly && <span className="gi-readonly-pill" data-readonly-mode={writeGate.reason}>{writeGate.reason === 'replay-history' ? uiText("Read-only history") : uiText("Read-only trial")}</span>}
        {analysis.isAmbiguous && <span className="gi-verdict-badge verdict-incomplete">{uiText("Ambiguous anchor")}</span>}
      </div>
      {claim.kind === 'finding' && <p className="meaning-statement">{claim.text}</p>}
      {(analysis.coverage === 'partial' || analysis.uncoveredClauses.length > 0) && <div className="gi-partial-coverage" data-ci-partial-coverage="true" role="status">
        <strong>{totalClauses > 0 ? uiText("Partial evidence coverage · {0} / {1} clauses covered", analysis.coveredClauses.length, totalClauses) : uiText("Partial evidence coverage")}</strong>
        {analysis.coveredClauses.length > 0 && <div className="gi-clause-row"><span>{uiText("Covered")}:</span><code>{analysis.coveredClauses.join(', ')}</code></div>}
        {analysis.uncoveredClauses.length > 0 && <div className="gi-clause-row uncovered"><span>{uiText("Not covered")}:</span><code>{analysis.uncoveredClauses.join(', ')}</code></div>}
      </div>}
      {analysis.roundedFields.length > 0 && <div className="gi-rounded-callout" data-ci-rounded="true">
        <strong>{uiText("Rounded values (raw actual preserved)")}</strong>
        <ul>{analysis.roundedFields.map(r => <li key={r.field}><code>{r.field}</code>: <span>{r.reported}</span> {uiText("reported")} vs <code>{r.actual}</code> {uiText("actual")}</li>)}</ul>
      </div>}
    </section>
    {analysis.transitionGist && <section className="gi-ci-block gi-transition-gist" data-ci-section="transition-summary">
      <small className="gi-step-kicker">{distribution ? uiText("Column summaries · rows not matched") : uiText("Observed difference")}</small>
      <p>{analysis.transitionGist}</p>
      {distribution?.keyFallbackReason === 'multiple-candidates' &&
        <p>{uiText("To check individual rows, choose a match key in Compare versions.")}</p>}
    </section>}
    {check && (check.fields.length > 0 || check.declarations.length > 0 || figChecks.length > 0 || issues.length > 0) && <section className="gi-ci-block" data-ci-section="checks">
      <div className="gi-ci-section-head">
        <small className="gi-step-kicker">{uiText("Itemized checks")}</small>
        {check.applicableFieldsCount > 0 && <span className="gi-ci-denom">{check.checkedFieldsCount}/{check.applicableFieldsCount} {uiText("checked")}</span>}
      </div>
      {check.fields.length > 0 && <ul className="gi-check-list" aria-label={uiText("Field checks")}>{check.fields.map((field, idx) => {
        const excluded = memberTrial?.fields[idx]?.trialState === 'excluded', bucket = fieldStatusBucket(field), scopeTag = fieldScopeBadge(field);
        return <li key={`${field.field}:${idx}`} className={'gi-check-row' + (excluded ? ' excluded' : ' status-' + bucket)} data-field-name={field.field} data-field-status={excluded ? 'excluded' : bucket}>
          <div className="gi-check-row-head"><code>{field.field}</code>{scopeTag && <span className="gi-scope-tag">{scopeTag}</span>}<span className={'gi-field-pill ' + (excluded ? 'excluded' : bucket)}>{excluded ? uiText("Excluded in trial") : fieldMatchLabel(bucket)}</span></div>
          <div className="gi-check-row-vals">{field.reported !== undefined && <span>{uiText("Notes")}: <code>{field.reported}</code></span>}{field.actual !== undefined && <span>{uiText("Actual")}: <code>{field.actual}</code></span>}{field.reason && <small>{field.reason}</small>}</div>
        </li>;
      })}</ul>}
      {figChecks.length > 0 && <ul className="gi-check-list" aria-label={uiText("Figure mark checks")}>{figChecks.map((fc, idx) => <li key={`${fc.path}:${fc.layer ?? idx}`} className={'gi-check-row status-' + (fc.verdict === 'checked-scoped' ? 'exact' : fc.verdict)} data-figure-bound={fc.bound} data-figure-match-basis={fc.matchBasis}>
        <div className="gi-check-row-head"><code>{fc.path}</code><span className="gi-scope-tag">bound={fc.bound}</span><span className="gi-scope-tag">{fc.matchBasis}</span><span className={'gi-field-pill ' + (fc.verdict === 'checked-scoped' ? 'exact' : fc.verdict)}>{fc.verdict === 'conflict' ? uiText("Conflict") : fc.verdict === 'checked-scoped' ? uiText("Checked (scoped)") : uiText("Incomplete")}</span></div>
        {fc.reason && <small>{fc.reason}</small>}
      </li>)}</ul>}
      {check.declarations.length > 0 && <ul className="gi-check-list" aria-label={uiText("Declaration checks")}>{check.declarations.map((decl, idx) => {
        const trialDecl = memberTrial?.declarations[idx], notApp = trialDecl?.trialState === 'not-applicable-in-trial';
        const status = notApp ? 'not-applicable-in-trial' : (decl.report === 'conflict' || (decl.tableApplicable !== false && decl.table === 'conflict')) ? 'conflict' : (decl.report === 'unknown' || (decl.tableApplicable !== false && decl.table === 'unknown')) ? 'incomplete' : 'exact';
        return <li key={`${decl.path}:${decl.param ?? idx}`} className={'gi-check-row status-' + status} data-declaration-path={decl.path} data-trial-state={notApp ? 'not-applicable-in-trial' : undefined}>
          <div className="gi-check-row-head"><code>{decl.path}</code>{decl.dependedFields.map(df => <span key={df} className="gi-scope-tag" data-depended-field={df}>{uiText("depends on")} {df}</span>)}<span className={'gi-field-pill ' + status}>{notApp ? uiText("Not applicable in trial") : status === 'conflict' ? uiText("Conflict") : status === 'incomplete' ? uiText("Incomplete") : uiText("Exact")}</span></div>
          <div className="gi-check-row-vals">{decl.actual !== undefined && <span>{uiText("Declared")}: <code>{decl.actual}</code></span>}{notApp && trialDecl?.reason && <small>{trialDecl.reason}</small>}{!notApp && decl.reason && <small>{decl.reason}</small>}</div>
        </li>;
      })}</ul>}
      {issues.length > 0 && <ul className="gi-check-issues">{issues.map(msg => <li key={msg}>{translateCheckProblem(msg)}</li>)}</ul>}
      <ColumnTrialPanel group={trialGroup} evaluation={trialEvaluation} active={trialActive} excludedColumns={excludedColumns} onToggleActive={onToggleTrial} onToggleColumn={onToggleTrialColumn} onClear={onClearTrial} />
    </section>}
    <section className="gi-ci-block" data-ci-section="applicability-choices">
      {claim.kind === 'choice' && <ChoiceAlternativesSection claim={claim} allClaims={allClaims} conversationId={conversationId} client={client} projectId={snapshot?.project.id} writeGate={writeGate} onPath={onPath} onSelectClaim={onSelectClaim} onSent={id => onAgent?.(id)} />}
      {claim.kind === 'finding' && analysis.isSuperseded && analysis.supersedingChoice && <div className="gi-supersession-box" data-superseding-choice={analysis.supersedingChoice.id}><span>{uiText("Depends on a superseded choice:")}</span><button type="button" className="graph-link" onClick={() => onSelectClaim(analysis.supersedingChoice!.id)}><Icon name="updown" size={13} /><span>{analysis.supersedingChoice.text}</span></button></div>}
      <TieredChallengePanel claim={claim} allClaims={allClaims} notesText={notesText} client={client} snapshot={snapshot} writeGate={writeGate} />
    </section>
    <section className="gi-ci-block" data-ci-section="source-next">
      <small className="gi-step-kicker">{uiText("Source entry & next step")}</small>
      <div className="graph-actions">
        <button type="button" onClick={onOpenNotes}><Icon name="document" size={13} /><span>{uiText("Open project notes (line")} {resolvedLine})</span></button>
        {conversationId && onOpenOriginalAnswer && <button type="button" data-open-original-answer={conversationId} onClick={() => onOpenOriginalAnswer(conversationId)}><Icon name="overview" size={13} /><span>{uiText("Open original answer")}</span></button>}
      </div>
      {extraChildren}
    </section>
  </div>;
}

export function GraphReanchorBanner({ notice, onBrowseLine, onDismiss }: { notice: GraphReanchorNotice; onBrowseLine?: (lineId: string) => void; onDismiss: () => void }) {
  return <div className="graph-overlay gi-reanchor-banner" role="status" data-reanchor-notice="true">
    <Icon name="info" size={14} /><span>{notice.message}</span>
    {notice.previousLineId && onBrowseLine && <button type="button" className="small-button" onClick={() => onBrowseLine(notice.previousLineId!)}>{uiText("Browse line")}</button>}
    <button type="button" className="small-button" onClick={onDismiss}>{uiText("Dismiss")}</button>
  </div>;
}
