import type { StaleChangeAttribution, ClaimFileVersion, TextQuoteSelector } from '../notes-meaning.js';
import type { FindingCheck } from './finding-check.js';
import type { ProjectPathKind, CompactProjectSource } from '../project-paths.js';
import type { OpenAnnotationSummary } from '@rho-workspace/plugin-annotations';
import type { FigureIndexEntry } from '@rho-workspace/plugin-figures';
import type { TableProfile, WorkbookProfile } from './table-profile.js';
import type { ScriptAstSummary } from '../work-graph.js';
import type { RecordedDigestBaseline, PersonPerspectiveInput } from '../perspective.js';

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
  quote?: TextQuoteSelector;
}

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
  openNotes?: ReadonlyArray<OpenAnnotationSummary>;
  figureRevisions?: ReadonlyArray<FigureIndexEntry>;
  notesTotalLines?: number;
  pendingOperations?: ReadonlyArray<PendingManagedOperation>;
  tableProfiles?: ReadonlyMap<string, TableProfile>;
  workbookProfiles?: ReadonlyMap<string, WorkbookProfile>;
  scriptAst?: ReadonlyMap<string, ScriptAstSummary>;
  diskModifiedMs?: ReadonlyMap<string, number>;
  artifactDigests?: ReadonlyMap<string, string>;
  recordedBaselines?: ReadonlyArray<RecordedDigestBaseline>;
  personPerspective?: PersonPerspectiveInput | null;
  filesTruncated?: boolean;
  truncatedDirs?: ReadonlyArray<string>;
}
