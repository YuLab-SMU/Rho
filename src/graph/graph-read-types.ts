import type { StaleChangeAttribution, ClaimFileVersion, TextQuoteSelector } from '../notes-meaning.js';
import type { FindingCheck } from './finding-check.js';
import type { ProjectPathKind, CompactProjectSource } from '../project-paths.js';
import type { OpenAnnotationSummary } from '@rho-workspace/plugin-annotations';
import type { FigureIndexEntry } from '@rho-workspace/plugin-figures';
import type {
  CellChangeKind,
  KeyBasis,
  KeyFallbackReason,
  SignDistributionShift,
  TruncatedReason,
} from '@rho-workspace/plugin-tables/profile-diff';
import type { TableProfile, WorkbookProfile } from './table-profile.js';
import type { ScriptAstSummary } from '../work-graph.js';
import type { RecordedDigestBaseline, PersonPerspectiveInput } from '../perspective.js';
import type {
  CoordinationEvent,
  HandoffReceipt,
  WriteReceipt,
  SceneSignals,
  GraphLensKind,
  ContestedFileSignal,
} from './coordination-store.js';

export type {
  CoordinationEvent,
  HandoffReceipt,
  WriteReceipt,
  SceneSignals,
  GraphLensKind,
  ContestedFileSignal,
};

export interface GraphCoordinationState {
  events: CoordinationEvent[];
  truncated: boolean;
  signals: SceneSignals;
}

export interface GraphOverviewCoordinationConflict {
  id: string;
  at: string;
  path: string;
  actor: string;
  reason: WriteReceipt['reason'];
  expectedDigest: string | null;
  actualDigest: string | null;
  lastWriter?: string | null;
}

export interface GraphOverviewCoordinationHandoff {
  id: string;
  at: string;
  targetAgent: string;
  status: HandoffReceipt['status'];
  heldBy?: string | null;
  sourceRef: string;
  path?: string;
  reroutedTo?: string | null;
}

export interface GraphOverviewCoordination {
  recommendedLens: GraphLensKind;
  recommendedReason?: string;
  writeConflicts: number;
  acceptedCasWrites: number;
  blockedHandoffs: number;
  reroutedHandoffs: number;
  contestedFiles: ContestedFileSignal[];
  recentConflicts?: GraphOverviewCoordinationConflict[];
  recentBlockedHandoffs?: GraphOverviewCoordinationHandoff[];
  truncated?: boolean;
}

export interface GraphReadOverviewOutput {
  mode: 'overview';
  revision: string;
  topology: string;
  coordination?: GraphOverviewCoordination | GraphCoordinationState;
  [key: string]: unknown;
}

export type TableTransitionStatus =
  | 'computed'
  | 'historical-snapshot-unavailable'
  | 'current-unavailable'
  | 'unchanged'
  | 'unsupported-format';

export interface TableTransitionColumnHighlight {
  column: string;
  pairedCount: number | null;
  unchangedCount: number | null;
  changedCount: number | null;
  nonZeroToZero: number | null;
  zeroToNonZero: number | null;
  validToMissing: number | null;
  missingToValid: number | null;
  strictSignFlip: number | null;
  validToNonFinite: number | null;
  allNonZeroCollapsedToZero: boolean;
  allZeroExpandedToNonZero: boolean;
  missingDelta: number;
  nonFiniteDelta: number;
  signDistributionShift: SignDistributionShift;
  minOld: string | null;
  minNew: string | null;
  maxOld: string | null;
  maxNew: string | null;
  medianOld: string | null;
  medianNew: string | null;
  summary: string;
}

export interface TableTransitionRowChange {
  rowKey: string;
  column: string;
  oldValue: string;
  newValue: string;
  changeKind: CellChangeKind | 'added-row' | 'removed-row' | 'column-added' | 'column-removed';
}

export interface TableTransitionSummary {
  path: string;
  status: TableTransitionStatus;
  historicalSnapshotUnavailable?: boolean;
  unavailableReason?: string;
  boundVersion?: string;
  currentVersion?: string;
  boundSha256?: string;
  currentSha256?: string;
  keyBasis?: KeyBasis;
  keyColumn?: string | string[];
  candidateKeys?: string[];
  keyFallbackReason?: KeyFallbackReason;
  exact: boolean;
  oldTruncated?: boolean;
  newTruncated?: boolean;
  oldTruncatedReason?: TruncatedReason;
  newTruncatedReason?: TruncatedReason;
  rowsOld?: number;
  rowsNew?: number;
  retainedKeys?: number | null;
  removedKeys?: number | null;
  addedKeys?: number | null;
  changedRows?: number | null;
  addedColumns: string[];
  removedColumns: string[];
  columnChanges: TableTransitionColumnHighlight[];
  columnChangesTruncated?: boolean;
  targetedRowChanges?: TableTransitionRowChange[];
  targetedRowChangesTruncated?: boolean;
  summaryLine: string;
}

export interface StaleFileReport {
  path: string;
  reason: 'kept' | 'written' | 'unverified';
  boundResourceUri: string | null;
  latestResourceUri: string | null;
  changedByStep: StaleChangeAttribution | null;
}

export interface ClaimSummary {
  consistency?: FindingCheck;
  id: string;
  lineId: string;
  kind: 'finding' | 'choice';
  text: string;
  ground: 'made' | 'named' | 'none';
  paths: string[];
  writtenStepId: string | null;
  substantiveAt: string | null;
  stale: boolean;
  staleFiles: StaleFileReport[];
  fileVersions: ClaimFileVersion[];
  tableTransitions?: TableTransitionSummary[];
  quote?: TextQuoteSelector;
}

export type GraphClaimSummary = ClaimSummary;
export type GraphSupportClaim = ClaimSummary;

export interface GraphEntityQuery {
  resource?: { id: string; version: string };
  namespace?: string;
  keyColumn?: string;
  keys: string[];
}

export interface GraphReadInput {
  mode?: 'overview' | 'node' | 'support' | 'search';
  nodeId?: string;
  claimId?: string;
  path?: string;
  figureRevision?: string;
  entity?: GraphEntityQuery;
  inputResource?: { id: string; version: string };
  query?: string;
  before?: string;
  limit?: number;
  cursor?: string;
}

export interface GraphProjectPaths {
  kind: ProjectPathKind;
  root: string;
  sources?: CompactProjectSource[];
}

export interface GraphProjectPathInput {
  root: string;
  workspace?: boolean;
  sources?: ReadonlyArray<{ id: string; name?: string; root: string }> | null;
}

export interface PendingManagedOperation {
  operationId: string;
  action: string;
  execution: string;
  delivery: string;
  acceptedAt?: string;
}

export interface DerivedSubsetWarning {
  derivedPath: string;
  parentPath: string;
  derivedRows: number;
  parentRows: number;
  retentionPct: number;
  keyColumn?: string;
  derivedKeys?: number;
  parentKeys?: number;
}

export interface HotGraphExtras {
  maxEagerSearchChars?: number;
  openNotes?: ReadonlyArray<OpenAnnotationSummary>;
  figureRevisions?: ReadonlyArray<FigureIndexEntry>;
  notesTotalLines?: number;
  pendingOperations?: ReadonlyArray<PendingManagedOperation>;
  tableProfiles?: ReadonlyMap<string, TableProfile>;
  workbookProfiles?: ReadonlyMap<string, WorkbookProfile>;
  claimTableTransitions?: ReadonlyMap<string, readonly TableTransitionSummary[]>;
  scriptAst?: ReadonlyMap<string, ScriptAstSummary>;
  diskModifiedMs?: ReadonlyMap<string, number>;
  artifactDigests?: ReadonlyMap<string, string>;
  recordedBaselines?: ReadonlyArray<RecordedDigestBaseline>;
  personPerspective?: PersonPerspectiveInput | null;
  filesTruncated?: boolean;
  truncatedDirs?: ReadonlyArray<string>;
  scratchFiles?: ReadonlyArray<string>;
  coordination?: GraphCoordinationState;
}
