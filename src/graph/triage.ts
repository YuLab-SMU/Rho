// Pure, browser-safe (zero `node:*` imports) deterministic four-column impact triage engine.
// Shared symmetrically by Overview UI (`perspective.ts`, `answer-board.ts`, `web/graph-findings.tsx`,
// `web/project-notes.tsx`) and `rho_graph_read(mode: 'overview')` (`graph-overview.ts`, `hot-graph.ts`).
//
// Precedence per claim (mutually exclusive):
//   1. `conflicts`  — explicit declared discrepancy (row/rows/col/param/declaration/mark conflict).
//   2. `affected`   — bound snapshot changed, relied-upon Choice superseded (`choice-superseded`),
//                     upstream partial-propagation risk, or new unlinked input table on disk.
//   3. `incomplete` — open handoff sticky-note thread, incomplete/partial FindingCheck (missing key,
//                     >4 MiB truncation, dynamic param, aggregate/raster figure, partial clause
//                     coverage), ambiguous identity, or explicit deferred/open note attribution.
//   4. `intact`     — unaffected independent claims/branches reusable as-is without re-running.

import type { OpenAnnotationSummary } from '@rho-workspace/plugin-annotations';
import type { FindingCheck, FindingCheckScope, FindingCoverage, FindingLegacyStatus } from './finding-check.js';
import type { StaleFileReport, TableTransitionSummary } from './graph-read-types.js';
import type { ScriptAstSummary } from '../work-graph.js';
import type { Claim, ClaimChoiceStatus, WorkLayers } from '../work-layers.js';
import type { PartialPropagationRisk } from '../perspective.js';

export type ImpactTriageBucket = 'conflicts' | 'affected' | 'incomplete' | 'intact';
export type ImpactTriageEntryKind = 'claim' | 'note' | 'risk' | 'unlinked-input';
export type ImpactTriageReason =
  | 'field-conflict'
  | 'declaration-conflict'
  | 'figure-mark-conflict'
  | 'table-changed'
  | 'file-changed'
  | 'stale-unverified'
  | 'historical-snapshot-unavailable'
  | 'choice-superseded'
  | 'partial-propagation'
  | 'unlinked-input'
  | 'open-handoff'
  | 'open-note'
  | 'partial-coverage'
  | 'incomplete-check'
  | 'deferred'
  | 'ambiguous-claim'
  | 'open-question'
  | 'intact';

export type ClaimBadgeTone = 'conflict' | 'affected' | 'checked-scoped' | 'incomplete' | 'unchecked';

export interface TriageConflictingField {
  field: string;
  scope?: FindingCheckScope;
  reported?: string;
  actual?: string;
  reason?: string;
}

export interface TriageConflictingDeclaration {
  path: string;
  param?: string;
  actual?: string;
  report: FindingLegacyStatus;
  table: FindingLegacyStatus;
  reason?: string;
}

export interface TriageConflictingFigure {
  path: string;
  revision?: string;
  layer?: number;
  geom?: string;
  reason?: string;
}

export interface TriageRoundedField {
  field: string;
  reported?: string;
  actual?: string;
  reportedScale?: number;
  roundingMode?: string;
}

export interface TriageChoiceRef {
  choiceId?: string;
  supersededByChoiceId?: string;
  choiceStatus?: ClaimChoiceStatus;
  choiceSlot?: string;
}

export interface ClaimBadgeInfo {
  tone: ClaimBadgeTone;
  bucket: ImpactTriageBucket;
  checkedFieldsCount: number;
  applicableFieldsCount: number;
  exactFieldsCount: number;
  roundedFieldsCount: number;
  conflictFieldsCount: number;
  incompleteFieldsCount: number;
  coverage: FindingCoverage;
  uncoveredClauses: string[];
  incompleteReasons: string[];
  roundedFields: TriageRoundedField[];
  choiceSuperseded: boolean;
  supersededByChoiceId?: string;
  stale: boolean;
  transitions: TableTransitionSummary[];
}

export interface ImpactTriageItem {
  id: string;
  entryKind: ImpactTriageEntryKind;
  bucket: ImpactTriageBucket;
  claimKind?: 'finding' | 'choice' | 'open';
  lineId?: string | null;
  text: string;
  paths: string[];
  reasons: ImpactTriageReason[];
  reusable?: boolean;
  badge?: ClaimBadgeInfo;
  conflictingFields?: TriageConflictingField[];
  conflictingDeclarations?: TriageConflictingDeclaration[];
  conflictingFigures?: TriageConflictingFigure[];
  declarationPaths?: string[];
  stalePaths?: string[];
  tableTransitions?: TableTransitionSummary[];
  transitionSummary?: string;
  choiceRef?: TriageChoiceRef;
  partialPropagation?: PartialPropagationRisk;
  coverage?: FindingCoverage;
  uncoveredClauses?: string[];
  gapReasons?: string[];
  roundedFields?: TriageRoundedField[];
  annotationId?: string;
  anchorSummary?: string;
  handedOff?: boolean;
  stance?: string;
}

export interface ImpactTriageCounts {
  conflicts: number;
  affected: number;
  incomplete: number;
  intact: number;
}

export interface ImpactTriageReport {
  counts: ImpactTriageCounts;
  conflicts: ImpactTriageItem[];
  affected: ImpactTriageItem[];
  incomplete: ImpactTriageItem[];
  intact: ImpactTriageItem[];
}

export interface CompactImpactTriagePointer {
  id: string;
  entryKind: ImpactTriageEntryKind;
  kind?: 'finding' | 'choice' | 'open';
  lineId?: string;
  reasons: ImpactTriageReason[];
  paths?: string[];
  fields?: string[];
  declarations?: string[];
  supersededBy?: string;
  transition?: string;
  uncoveredCount?: number;
  noteId?: string;
  reusable?: true;
}

export interface CompactImpactTriage {
  counts: ImpactTriageCounts;
  conflicts: CompactImpactTriagePointer[];
  affected: CompactImpactTriagePointer[];
  incomplete: CompactImpactTriagePointer[];
  intact: CompactImpactTriagePointer[];
  truncated?: boolean;
}

export interface TriageClaimInput {
  id: string;
  line?: string;
  lineId?: string | null;
  kind: 'finding' | 'choice' | 'open';
  text: string;
  paths?: readonly string[];
  citedPaths?: readonly string[];
  sectionContextPaths?: readonly string[];
  alternatives?: ReadonlyArray<{ links?: readonly string[]; citedPaths?: readonly string[] }>;
  consistency?: FindingCheck;
  stale?: boolean;
  staleFiles?: ReadonlyArray<Pick<StaleFileReport, 'path' | 'reason'>>;
  trace?: Claim['trace'];
  tableTransitions?: readonly TableTransitionSummary[];
  choiceStatus?: ClaimChoiceStatus;
  choiceSlot?: string;
  supersedes?: readonly string[];
  supersededBy?: string;
  supersededChoiceId?: string;
  supersededByChoiceId?: string;
  ambiguous?: boolean;
  selector?: { ambiguous?: boolean };
  statement?: { source?: string; kind?: string };
}

export interface TriageOpenNoteInput {
  annotationId: string;
  status?: string;
  anchorSummary?: string;
  preview?: string;
  handedOff?: boolean;
  handoff?: unknown;
  unread?: boolean;
  stance?: string;
  suggestedStance?: string;
  intent?: string;
  path?: string;
  anchor?: { path?: string; kind?: string; locus?: string };
  messages?: ReadonlyArray<{ draft?: { text?: string }; text?: string }>;
}

export interface ImpactTriageInput {
  claims?: readonly TriageClaimInput[];
  layers?: Pick<WorkLayers, 'claims' | 'touches'> | null;
  claimTableTransitions?: ReadonlyMap<string, readonly TableTransitionSummary[]>;
  openNotes?: ReadonlyArray<OpenAnnotationSummary | TriageOpenNoteInput>;
  partialPropagationRisks?: readonly PartialPropagationRisk[];
  unconsumedInputs?: readonly string[];
  scriptAst?: ReadonlyMap<string, ScriptAstSummary>;
}

export interface CompactTriageOptions {
  maxPerBucket?: number | Partial<Record<ImpactTriageBucket, number>>;
  maxTransitionChars?: number;
  maxPaths?: number;
}

const TABULAR_OR_DATA_EXT_RE = /\.(?:csv|tsv|tab|parquet|feather|xlsx?|rds|rdata|h5|h5ad|hdf5|mtx|json|jsonl)$/i;
const DEFERRED_OR_OPEN_TEXT_RE = /\[(?:deferred|open|pending|status\s*[:=]\s*(?:deferred|open|pending))\]|\b(?:deferred attribution|pending independent evidence|awaiting independent evidence|open question|needs independent evidence)\b|暂缓归因|待独立证据|待独立验证|未决问题/i;

function normalizePath(raw: string | null | undefined): string {
  return String(raw ?? '').replace(/\\/g, '/').replace(/^\.?\//, '').trim();
}

function clip(text: string, max: number): string {
  const s = text.replace(/\s+/g, ' ').trim();
  return s.length > max ? s.slice(0, Math.max(1, max - 1)).trimEnd() + '…' : s;
}

function claimCitedPaths(claim: TriageClaimInput): string[] {
  const raw = claim.citedPaths?.length ? claim.citedPaths : claim.paths ?? [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const p of raw) {
    const norm = normalizePath(p);
    if (norm && norm !== 'project-notes.md' && !seen.has(norm)) {
      seen.add(norm);
      out.push(norm);
    }
  }
  return out;
}

function claimStaleDetails(claim: TriageClaimInput): { stale: boolean; paths: string[]; hasUnverified: boolean; hasRealChange: boolean } {
  const paths: string[] = [];
  const seen = new Set<string>();
  let hasUnverified = false;
  let hasRealChange = false;
  const push = (p: string, reason: string | false) => {
    if (!reason) return;
    const norm = normalizePath(p);
    if (norm && !seen.has(norm)) {
      seen.add(norm);
      paths.push(norm);
    }
    if (reason === 'unverified') hasUnverified = true;
    else hasRealChange = true;
  };
  for (const sf of claim.staleFiles ?? []) push(sf.path, sf.reason);
  for (const tf of claim.trace?.files ?? []) if (tf.later) push(tf.path, tf.later);
  const stale = Boolean(claim.stale) || paths.length > 0;
  return { stale, paths, hasUnverified, hasRealChange };
}

function claimTransitionsOf(
  claim: TriageClaimInput,
  map?: ReadonlyMap<string, readonly TableTransitionSummary[]>,
): TableTransitionSummary[] {
  const raw = claim.tableTransitions ?? map?.get(claim.id) ?? [];
  return raw.length ? [...raw] : [];
}

function hasActiveTransition(tr: TableTransitionSummary): boolean {
  return tr.status === 'computed'
    || tr.status === 'historical-snapshot-unavailable'
    || tr.status === 'current-unavailable';
}

export function formatTransitionHeadline(tr: TableTransitionSummary, maxChars = 140): string {
  if (tr.summaryLine && tr.summaryLine.trim()) {
    return clip(tr.summaryLine, maxChars);
  }
  if (tr.status === 'historical-snapshot-unavailable') {
    return clip(`${tr.path}: historical snapshot unavailable (${tr.unavailableReason ?? 'missing'})`, maxChars);
  }
  if (tr.status === 'current-unavailable') {
    return clip(`${tr.path}: current table unavailable`, maxChars);
  }
  const parts: string[] = [];
  if (typeof tr.rowsOld === 'number' && typeof tr.rowsNew === 'number' && tr.rowsOld !== tr.rowsNew) {
    parts.push(`${tr.rowsOld} -> ${tr.rowsNew} rows`);
  }
  for (const col of tr.columnChanges.slice(0, 2)) {
    parts.push(col.summary);
  }
  const body = parts.length ? parts.join('; ') : tr.status;
  return clip(`${tr.path}: ${body}`, maxChars);
}

function extractConflictDetails(check: FindingCheck | undefined) {
  const conflictingFields: TriageConflictingField[] = [];
  const conflictingDeclarations: TriageConflictingDeclaration[] = [];
  const conflictingFigures: TriageConflictingFigure[] = [];
  const declarationPaths: string[] = [];
  const reasons: ImpactTriageReason[] = [];

  if (!check) return { isConflict: false, conflictingFields, conflictingDeclarations, conflictingFigures, declarationPaths, reasons };

  for (const f of check.fields) {
    if (f.status === 'conflict' || f.matchKind === 'conflict') {
      conflictingFields.push({
        field: f.field,
        ...(f.scope ? { scope: f.scope } : {}),
        ...(f.reported !== undefined ? { reported: f.reported } : {}),
        ...(f.actual !== undefined ? { actual: f.actual } : {}),
        ...(f.reason ? { reason: f.reason } : {}),
      });
    }
  }
  for (const d of check.declarations) {
    const tableConflict = d.tableApplicable !== false && d.table === 'conflict';
    if (d.report === 'conflict' || tableConflict) {
      conflictingDeclarations.push({
        path: d.path,
        ...(d.param ? { param: d.param } : {}),
        ...(d.actual !== undefined ? { actual: d.actual } : {}),
        report: d.report,
        table: d.table,
        ...(d.reason ? { reason: d.reason } : {}),
      });
      if (!declarationPaths.includes(d.path)) declarationPaths.push(d.path);
    }
  }
  for (const fc of check.figureChecks ?? []) {
    if (fc.verdict === 'conflict' || fc.status === 'conflict') {
      conflictingFigures.push({
        path: fc.path,
        ...(fc.revision ? { revision: fc.revision } : {}),
        ...(fc.layer !== undefined ? { layer: fc.layer } : {}),
        ...(fc.geom ? { geom: fc.geom } : {}),
        ...(fc.reason ? { reason: fc.reason } : {}),
      });
    }
  }

  const isConflict = check.verdict === 'conflict'
    || check.status === 'conflict'
    || conflictingFields.length > 0
    || conflictingDeclarations.length > 0
    || conflictingFigures.length > 0;

  if (conflictingFields.length > 0) reasons.push('field-conflict');
  if (conflictingDeclarations.length > 0) reasons.push('declaration-conflict');
  if (conflictingFigures.length > 0) reasons.push('figure-mark-conflict');
  if (isConflict && reasons.length === 0) reasons.push('field-conflict');

  return { isConflict, conflictingFields, conflictingDeclarations, conflictingFigures, declarationPaths, reasons };
}

function extractRoundedFields(check: FindingCheck | undefined): TriageRoundedField[] {
  if (!check) return [];
  const out: TriageRoundedField[] = [];
  for (const f of check.fields) {
    if (f.matchKind === 'rounded') {
      out.push({
        field: f.field,
        ...(f.reported !== undefined ? { reported: f.reported } : {}),
        ...(f.actual !== undefined ? { actual: f.actual } : {}),
        ...(f.reportedScale !== undefined ? { reportedScale: f.reportedScale } : {}),
        ...(f.roundingMode ? { roundingMode: f.roundingMode } : {}),
      });
    }
  }
  return out;
}

function isCheckIncomplete(check: FindingCheck | undefined): boolean {
  if (!check) return false;
  if (check.verdict === 'incomplete') return true;
  if (check.verdict === 'unchecked') return false;
  if (check.coverage === 'partial' && check.uncoveredClauses.length > 0) return true;
  if (check.status === 'unknown') return true;
  return false;
}

function isDeferredOrOpenClaim(claim: TriageClaimInput): { deferred: boolean; openQuestion: boolean; ambiguous: boolean } {
  const deferred = claim.choiceStatus === 'deferred'
    || DEFERRED_OR_OPEN_TEXT_RE.test(claim.statement?.source ?? claim.text);
  const openQuestion = claim.kind === 'open' || claim.statement?.kind === 'open';
  const ambiguous = Boolean(claim.ambiguous || claim.selector?.ambiguous);
  return { deferred, openQuestion, ambiguous };
}

function classifyClaim(
  claim: TriageClaimInput,
  transitionsMap?: ReadonlyMap<string, readonly TableTransitionSummary[]>,
  downstreamRiskMap?: ReadonlyMap<string, PartialPropagationRisk>,
): ImpactTriageItem {
  const paths = claimCitedPaths(claim);
  const lineId = claim.lineId ?? claim.line ?? null;
  const check = claim.consistency;
  const staleInfo = claimStaleDetails(claim);
  const transitions = claimTransitionsOf(claim, transitionsMap);
  const activeTransitions = transitions.filter(hasActiveTransition);
  const conflict = extractConflictDetails(check);
  const roundedFields = extractRoundedFields(check);
  const choiceSuperseded = claim.choiceStatus === 'choice-superseded' || claim.choiceStatus === 'superseded';
  const supersededByChoiceId = claim.supersededByChoiceId ?? claim.supersededBy;
  const hitRisk = paths.map(p => downstreamRiskMap?.get(p)).find((r): r is PartialPropagationRisk => Boolean(r));
  const defInfo = isDeferredOrOpenClaim(claim);
  const incompleteCheck = isCheckIncomplete(check);

  const transitionSummary = activeTransitions.length > 0
    ? activeTransitions.map(t => formatTransitionHeadline(t, 120)).join(' | ')
    : undefined;

  const choiceRef: TriageChoiceRef | undefined = (choiceSuperseded || claim.choiceStatus === 'deferred' || claim.choiceSlot)
    ? {
        ...(claim.supersededChoiceId ? { choiceId: claim.supersededChoiceId } : claim.kind === 'choice' ? { choiceId: claim.id } : {}),
        ...(supersededByChoiceId ? { supersededByChoiceId } : {}),
        ...(claim.choiceStatus ? { choiceStatus: claim.choiceStatus } : {}),
        ...(claim.choiceSlot ? { choiceSlot: claim.choiceSlot } : {}),
      }
    : undefined;

  // Deterministic 4-column classification (strict precedence: conflicts > affected > incomplete > intact).
  let bucket: ImpactTriageBucket;
  const reasons: ImpactTriageReason[] = [];

  if (conflict.isConflict) {
    bucket = 'conflicts';
    reasons.push(...conflict.reasons);
    if (choiceSuperseded) reasons.push('choice-superseded');
    if (activeTransitions.length > 0) reasons.push('table-changed');
    else if (staleInfo.stale) reasons.push(staleInfo.hasUnverified && !staleInfo.hasRealChange ? 'stale-unverified' : 'file-changed');
  } else if (staleInfo.stale || activeTransitions.length > 0 || choiceSuperseded || Boolean(hitRisk)) {
    bucket = 'affected';
    if (choiceSuperseded) reasons.push('choice-superseded');
    if (activeTransitions.some(t => t.status === 'computed')) reasons.push('table-changed');
    if (activeTransitions.some(t => t.status === 'historical-snapshot-unavailable')) reasons.push('historical-snapshot-unavailable');
    if (staleInfo.stale && !reasons.includes('table-changed') && !reasons.includes('historical-snapshot-unavailable')) {
      reasons.push(staleInfo.hasUnverified && !staleInfo.hasRealChange ? 'stale-unverified' : 'file-changed');
    }
    if (hitRisk) reasons.push('partial-propagation');
  } else if (incompleteCheck || defInfo.deferred || defInfo.openQuestion || defInfo.ambiguous) {
    bucket = 'incomplete';
    if (check?.coverage === 'partial' && check.uncoveredClauses.length > 0) reasons.push('partial-coverage');
    if (incompleteCheck && !reasons.includes('partial-coverage')) reasons.push('incomplete-check');
    if (defInfo.deferred) reasons.push('deferred');
    if (defInfo.ambiguous) reasons.push('ambiguous-claim');
    if (defInfo.openQuestion) reasons.push('open-question');
  } else {
    bucket = 'intact';
    reasons.push('intact');
  }

  const gapReasons: string[] = [];
  if (check) {
    for (const r of check.incompleteReasons) if (r && !gapReasons.includes(r)) gapReasons.push(r);
    for (const p of check.problems) if (p && !gapReasons.includes(p)) gapReasons.push(p);
  }
  if (defInfo.ambiguous) gapReasons.push('Claim identity is ambiguous in notes; anchor cannot be uniquely bound.');
  if (defInfo.deferred) gapReasons.push('Explicitly marked deferred or awaiting independent evidence.');
  if (defInfo.openQuestion) gapReasons.push('Recorded as an open question in project notes.');

  const tone: ClaimBadgeTone = bucket === 'conflicts'
    ? 'conflict'
    : bucket === 'affected'
      ? 'affected'
      : bucket === 'incomplete'
        ? 'incomplete'
        : check && check.verdict === 'checked-scoped'
          ? 'checked-scoped'
          : 'unchecked';

  const badge: ClaimBadgeInfo = {
    tone,
    bucket,
    checkedFieldsCount: check?.checkedFieldsCount ?? 0,
    applicableFieldsCount: check?.applicableFieldsCount ?? 0,
    exactFieldsCount: check?.exactFieldsCount ?? 0,
    roundedFieldsCount: check?.roundedFieldsCount ?? roundedFields.length,
    conflictFieldsCount: check?.conflictFieldsCount ?? conflict.conflictingFields.length,
    incompleteFieldsCount: check?.incompleteFieldsCount ?? 0,
    coverage: check?.coverage ?? 'none',
    uncoveredClauses: check?.uncoveredClauses ? [...check.uncoveredClauses] : [],
    incompleteReasons: gapReasons,
    roundedFields,
    choiceSuperseded,
    ...(supersededByChoiceId ? { supersededByChoiceId } : {}),
    stale: staleInfo.stale,
    transitions,
  };

  return {
    id: claim.id,
    entryKind: 'claim',
    bucket,
    claimKind: claim.kind,
    lineId,
    text: claim.text,
    paths,
    reasons,
    ...(bucket === 'intact' ? { reusable: true } : {}),
    badge,
    ...(conflict.conflictingFields.length ? { conflictingFields: conflict.conflictingFields } : {}),
    ...(conflict.conflictingDeclarations.length ? { conflictingDeclarations: conflict.conflictingDeclarations } : {}),
    ...(conflict.conflictingFigures.length ? { conflictingFigures: conflict.conflictingFigures } : {}),
    ...(conflict.declarationPaths.length ? { declarationPaths: conflict.declarationPaths } : {}),
    ...(staleInfo.paths.length ? { stalePaths: staleInfo.paths } : {}),
    ...(transitions.length ? { tableTransitions: transitions } : {}),
    ...(transitionSummary ? { transitionSummary } : {}),
    ...(choiceRef ? { choiceRef } : {}),
    ...(hitRisk ? { partialPropagation: hitRisk } : {}),
    ...(check ? { coverage: check.coverage } : {}),
    ...(check?.uncoveredClauses?.length ? { uncoveredClauses: [...check.uncoveredClauses] } : {}),
    ...(gapReasons.length ? { gapReasons } : {}),
    ...(roundedFields.length ? { roundedFields } : {}),
  };
}

/** Pure helper for UI components to compute honest 4-state badges + inline capsules for one claim. */
export function describeClaimBadge(
  claim: TriageClaimInput,
  options: {
    claimTableTransitions?: ReadonlyMap<string, readonly TableTransitionSummary[]>;
    partialPropagationRisks?: readonly PartialPropagationRisk[];
  } = {},
): ClaimBadgeInfo {
  const riskMap = new Map<string, PartialPropagationRisk>();
  for (const r of options.partialPropagationRisks ?? []) {
    const down = normalizePath(r.downstreamPath);
    if (down && !riskMap.has(down)) riskMap.set(down, r);
  }
  return classifyClaim(claim, options.claimTableTransitions, riskMap).badge!;
}

function normalizeOpenNote(raw: OpenAnnotationSummary | TriageOpenNoteInput): ImpactTriageItem | null {
  const status = 'status' in raw ? raw.status : undefined;
  if (status === 'resolved') return null;
  const id = String(raw.annotationId ?? '').trim();
  if (!id) return null;
  const anchorPath = normalizePath(raw.path ?? ('anchor' in raw ? raw.anchor?.path : undefined));
  const handedOff = Boolean(raw.handedOff || ('handoff' in raw && raw.handoff));
  const latestMsg = 'messages' in raw && Array.isArray(raw.messages) ? raw.messages.at(-1) : undefined;
  const preview = String(raw.preview ?? latestMsg?.draft?.text ?? latestMsg?.text ?? '').replace(/\s+/g, ' ').trim();
  const anchorSummary = String(raw.anchorSummary ?? anchorPath ?? id).trim();
  const stance = raw.stance ?? raw.suggestedStance;
  return {
    id: `note:${id}`,
    entryKind: 'note',
    bucket: 'incomplete',
    text: preview || anchorSummary,
    paths: anchorPath ? [anchorPath] : [],
    reasons: [handedOff ? 'open-handoff' : 'open-note'],
    gapReasons: [handedOff ? 'Open handoff sticky-note thread awaiting resolution.' : 'Unresolved review annotation thread.'],
    annotationId: id,
    anchorSummary,
    handedOff,
    ...(stance ? { stance } : {}),
  };
}

function collectLinkedPaths(
  claims: readonly TriageClaimInput[],
  layers: ImpactTriageInput['layers'],
  scriptAst: ReadonlyMap<string, ScriptAstSummary> | undefined,
  risks: readonly PartialPropagationRisk[],
): Set<string> {
  const linked = new Set<string>();
  const add = (p: string | null | undefined) => {
    const norm = normalizePath(p);
    if (norm) linked.add(norm);
  };
  for (const c of claims) {
    for (const p of c.paths ?? []) add(p);
    for (const p of c.citedPaths ?? []) add(p);
    for (const p of c.sectionContextPaths ?? []) add(p);
    add(c.consistency?.table);
    for (const p of c.consistency?.inputs ?? []) add(p);
    for (const d of c.consistency?.declarations ?? []) add(d.path);
    for (const a of c.alternatives ?? []) {
      for (const p of a.links ?? []) add(p);
      for (const p of a.citedPaths ?? []) add(p);
    }
  }
  for (const t of layers?.touches ?? []) add(t.path);
  for (const [scriptPath, ast] of scriptAst ?? []) {
    add(scriptPath);
    for (const r of ast.staticReads) add(r);
    for (const w of ast.staticWrites) add(w);
  }
  for (const r of risks) {
    add(r.scriptPath);
    add(r.upstreamPath);
    add(r.downstreamPath);
  }
  return linked;
}

/** Deterministic four-column impact triage shared by Overview UI and `rho_graph_read(mode: 'overview')`. */
export function buildImpactTriage(input: ImpactTriageInput): ImpactTriageReport {
  const claims = input.claims ?? input.layers?.claims ?? [];
  const risks = input.partialPropagationRisks ?? [];
  const downstreamRiskMap = new Map<string, PartialPropagationRisk>();
  for (const r of risks) {
    const down = normalizePath(r.downstreamPath);
    if (down && !downstreamRiskMap.has(down)) downstreamRiskMap.set(down, r);
  }

  const conflicts: ImpactTriageItem[] = [];
  const affected: ImpactTriageItem[] = [];
  const incomplete: ImpactTriageItem[] = [];
  const intact: ImpactTriageItem[] = [];

  for (const claim of claims) {
    const item = classifyClaim(claim, input.claimTableTransitions, downstreamRiskMap);
    if (item.bucket === 'conflicts') conflicts.push(item);
    else if (item.bucket === 'affected') affected.push(item);
    else if (item.bucket === 'incomplete') incomplete.push(item);
    else intact.push(item);
  }

  // Partial-propagation risks (upstream table/script newer than downstream figure/output).
  const seenRiskKeys = new Set<string>();
  for (const r of risks) {
    const up = normalizePath(r.upstreamPath);
    const down = normalizePath(r.downstreamPath);
    const script = normalizePath(r.scriptPath);
    const key = `${script}|${up}|${down}`;
    if (seenRiskKeys.has(key)) continue;
    seenRiskKeys.add(key);
    affected.push({
      id: `risk:${script}->${down}`,
      entryKind: 'risk',
      bucket: 'affected',
      text: r.reason,
      paths: [up, down].filter(Boolean),
      reasons: ['partial-propagation'],
      partialPropagation: r,
    });
  }

  // Unlinked new input tables on disk not yet incorporated into lineage (claims, touches, or script AST).
  const hasExistingWork = claims.length > 0
    || (input.layers?.touches?.length ?? 0) > 0
    || (input.scriptAst?.size ?? 0) > 0
    || risks.length > 0;
  if (hasExistingWork && (input.unconsumedInputs?.length ?? 0) > 0) {
    const linked = collectLinkedPaths(claims, input.layers, input.scriptAst, risks);
    const seenInputs = new Set<string>();
    for (const raw of [...(input.unconsumedInputs ?? [])].sort()) {
      const norm = normalizePath(raw);
      if (!norm || norm === 'project-notes.md' || seenInputs.has(norm) || linked.has(norm)) continue;
      if (!TABULAR_OR_DATA_EXT_RE.test(norm)) continue;
      seenInputs.add(norm);
      affected.push({
        id: `input:${norm}`,
        entryKind: 'unlinked-input',
        bucket: 'affected',
        text: `Unlinked input table on disk: ${norm}`,
        paths: [norm],
        reasons: ['unlinked-input'],
      });
    }
  }

  // Open / unresolved handoff sticky-note threads.
  const seenNoteIds = new Set<string>();
  for (const rawNote of input.openNotes ?? []) {
    const item = normalizeOpenNote(rawNote);
    if (!item || seenNoteIds.has(item.id)) continue;
    seenNoteIds.add(item.id);
    incomplete.push(item);
  }

  // Deterministic ordering within every bucket.
  conflicts.sort((a, b) =>
    (b.conflictingFields?.length ?? 0) - (a.conflictingFields?.length ?? 0)
    || (a.lineId ?? '').localeCompare(b.lineId ?? '')
    || a.id.localeCompare(b.id),
  );
  const affectedRank = (it: ImpactTriageItem) =>
    it.entryKind === 'claim' ? (it.reasons.includes('choice-superseded') ? 0 : 1) : it.entryKind === 'risk' ? 2 : 3;
  affected.sort((a, b) =>
    affectedRank(a) - affectedRank(b)
    || (a.lineId ?? '').localeCompare(b.lineId ?? '')
    || a.id.localeCompare(b.id),
  );
  const incompleteRank = (it: ImpactTriageItem) =>
    it.entryKind === 'note' ? (it.handedOff ? 0 : 1) : it.reasons.includes('partial-coverage') ? 2 : 3;
  incomplete.sort((a, b) =>
    incompleteRank(a) - incompleteRank(b)
    || (a.lineId ?? '').localeCompare(b.lineId ?? '')
    || a.id.localeCompare(b.id),
  );
  intact.sort((a, b) =>
    (a.lineId ?? '').localeCompare(b.lineId ?? '')
    || (a.claimKind ?? '').localeCompare(b.claimKind ?? '')
    || a.id.localeCompare(b.id),
  );

  return {
    counts: {
      conflicts: conflicts.length,
      affected: affected.length,
      incomplete: incomplete.length,
      intact: intact.length,
    },
    conflicts,
    affected,
    incomplete,
    intact,
  };
}

/**
 * Compact Top-K pointer projection for `rho_graph_read(mode: 'overview')` (`<= 4,096 B` budget).
 * Omits raw claim prose and raw table cell literals; preserves exact 4-column counts and
 * objective transition summaries so Agents drill into full details on demand via `mode: 'support'`.
 */
export function compactImpactTriage(
  report: ImpactTriageReport,
  options: CompactTriageOptions = {},
): CompactImpactTriage {
  const maxTransitionChars = options.maxTransitionChars ?? 88;
  const maxPaths = options.maxPaths ?? 2;
  const capFor = (bucket: ImpactTriageBucket, fallback: number): number => {
    if (typeof options.maxPerBucket === 'number') return Math.max(0, options.maxPerBucket);
    const v = options.maxPerBucket?.[bucket];
    return v === undefined ? fallback : Math.max(0, v);
  };

  const toPointer = (item: ImpactTriageItem): CompactImpactTriagePointer => {
    const fields = item.conflictingFields?.map(f => f.field).slice(0, 4);
    const declarations = item.declarationPaths?.slice(0, 2);
    const paths = (item.stalePaths?.length ? item.stalePaths : item.paths).slice(0, maxPaths);
    const supersededBy = item.choiceRef?.supersededByChoiceId;
    const transition = item.transitionSummary && maxTransitionChars > 0
      ? clip(item.transitionSummary, maxTransitionChars)
      : undefined;
    const uncoveredCount = item.uncoveredClauses?.length;
    return {
      id: item.id,
      entryKind: item.entryKind,
      ...(item.claimKind ? { kind: item.claimKind } : {}),
      ...(item.lineId ? { lineId: item.lineId } : {}),
      reasons: item.reasons.slice(0, 3),
      ...(paths.length ? { paths } : {}),
      ...(fields?.length ? { fields } : {}),
      ...(declarations?.length ? { declarations } : {}),
      ...(supersededBy ? { supersededBy } : {}),
      ...(transition ? { transition } : {}),
      ...(uncoveredCount ? { uncoveredCount } : {}),
      ...(item.annotationId ? { noteId: item.annotationId } : {}),
      ...(item.reusable ? { reusable: true as const } : {}),
    };
  };

  const cCap = capFor('conflicts', 4);
  const aCap = capFor('affected', 4);
  const iCap = capFor('incomplete', 3);
  const nCap = capFor('intact', 3);

  const conflicts = report.conflicts.slice(0, cCap).map(toPointer);
  const affected = report.affected.slice(0, aCap).map(toPointer);
  const incomplete = report.incomplete.slice(0, iCap).map(toPointer);
  const intact = report.intact.slice(0, nCap).map(toPointer);

  const truncated = conflicts.length < report.conflicts.length
    || affected.length < report.affected.length
    || incomplete.length < report.incomplete.length
    || intact.length < report.intact.length;

  return {
    counts: { ...report.counts },
    conflicts,
    affected,
    incomplete,
    intact,
    ...(truncated ? { truncated: true } : {}),
  };
}
