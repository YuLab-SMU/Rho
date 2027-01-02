import graphologyPkg from 'graphology';
import MiniSearch from 'minisearch';
import { populate } from './graph-collect.js';
import { readOverview } from './graph-overview.js';
import { readNode } from './graph-node.js';
import { readSupport } from './graph-support.js';
import { graphIndexTerm, readSearch, type SearchDoc, tokenizeGraphText } from './graph-search.js';
import { formatDigest } from './graph-digest.js';
import type { OpenAnnotationSummary, ColdAnnotationThread } from '@rho-workspace/plugin-annotations';
import type { FigureIndexEntry } from '@rho-workspace/plugin-figures';
import type { PendingManagedOperation, GraphProjectPathInput, HotGraphExtras, ClaimSummary, StaleFileReport, GraphProjectPaths, GraphReadInput, DerivedSubsetWarning, TableTransitionSummary } from './graph-read-types.js';
import type { ImpactTriageReport } from './triage.js';
import { type TableProfile, type WorkbookProfile, tableDigest, verifiedKeySubset } from './table-profile-core.js';
import type { ScriptAstSummary, GraphNode } from '../work-graph.js';
import { type PerspectiveSummary, buildPerspectiveSummary } from '../perspective.js';
import { type WorkLayers, ancestors, type Claim, isNotes, support } from '../work-layers.js';
import { shortHash8 } from './hash.js';
import { resourceUri, isoOrNull, clipText } from './graph-format.js';
import { redactSecrets } from '@rho-workspace/plugin-agent/native-sessions';
import { checkSummary } from './finding-check.js';
import { projectKindOf, externalProjectSources } from '../project-paths.js';
export { tokenizeGraphText, type SearchDoc } from './graph-search.js';
export { type StaleFileReport, type ClaimSummary, type GraphReadInput, type GraphProjectPaths, type GraphProjectPathInput, type PendingManagedOperation, type DerivedSubsetWarning, type HotGraphExtras } from './graph-read-types.js';
export { resourceUri, estimateTokens, DEFAULT_DIGEST_TOKENS } from './graph-format.js';

// L2 In-Memory Property Graph (`graphology` MultiDirectedGraph) + CJK/Code BM25 Search (`MiniSearch`)
// + LocAgent Tree-Topology Renderer + `<rho_work_state_digest>` Token-Budgeted Formatter.

const MultiDirectedGraphCtor: any =
  (graphologyPkg as any).MultiDirectedGraph
  ?? (graphologyPkg as any).default?.MultiDirectedGraph
  ?? graphologyPkg;

export class HotWorkGraph {
  // Keep one owner for all mutable state. Domain functions receive only the
  // fields and callbacks they use, with live access across reloads.
  private readonly operations: HotWorkGraphPorts = this.operationPorts();
  private operationPorts() {
    const host = this;
    return {
      get claimSummary() { return host.claimSummary.bind(host); },
      get compactPaths() { return host.compactPaths.bind(host); },
      get decodeCursor() { return host.decodeCursor.bind(host); },
      get encodeCursor() { return host.encodeCursor.bind(host); },
      get figureRevisions() { return host.figureRevisions; },
      get filesTruncated() { return host.filesTruncated; },
      get graph() { return host.graph; },
      get hasExternalPipelineFiles() { return host.hasExternalPipelineFiles.bind(host); },
      get lastAccessedAt() { return host.lastAccessedAt; },
      set lastAccessedAt(value: HotWorkGraph['lastAccessedAt']) { host.lastAccessedAt = value; },
      get latestArtifactNode() { return host.latestArtifactNode.bind(host); },
      get layers() { return host.layers; },
      get lineOfNode() { return host.lineOfNode.bind(host); },
      get notesTotalLines() { return host.notesTotalLines; },
      get openNotes() { return host.openNotes; },
      get pendingOperations() { return host.pendingOperations; },
      get perspective() { return host.perspective; },
      get projectName() { return host.projectName; },
      get rawInputDataFiles() { return host.rawInputDataFiles.bind(host); },
      get revision() { return host.revision; },
      get scratchFiles() { return host.scratchFiles; },
      get scriptAst() { return host.scriptAst; },
      get searchDocs() { return host.searchDocs; },
      get searchIndex() { return host.searchIndex; },
      get subsetWarningFor() { return host.subsetWarningFor.bind(host); },
      get summarizeWorkbookManifest() { return host.summarizeWorkbookManifest.bind(host); },
      get tableProfiles() { return host.tableProfiles; },
      get truncatedDirs() { return host.truncatedDirs; },
      get unconsumedInputDataFiles() { return host.unconsumedInputDataFiles.bind(host); },
      get workbookProfiles() { return host.workbookProfiles; },
    };
  }
  readonly graph: any;
  private readonly search: { docs: Map<string, SearchDoc>; index?: MiniSearch<SearchDoc> };
  get searchDocs() { return this.search.docs; }
  readonly revision: string;
  readonly openNotes: ReadonlyArray<OpenAnnotationSummary>;
  readonly figureRevisions: ReadonlyArray<FigureIndexEntry>;
  readonly notesTotalLines: number;
  readonly pendingOperations: ReadonlyArray<PendingManagedOperation>;
  readonly tableProfiles: ReadonlyMap<string, TableProfile>;
  readonly workbookProfiles: ReadonlyMap<string, WorkbookProfile>;
  readonly claimTableTransitions: ReadonlyMap<string, readonly TableTransitionSummary[]>;
  readonly scriptAst: ReadonlyMap<string, ScriptAstSummary>;
  readonly diskModifiedMs: ReadonlyMap<string, number>;
  readonly perspective: PerspectiveSummary;
  readonly impactTriage: ImpactTriageReport;
  readonly filesTruncated: boolean;
  readonly truncatedDirs: ReadonlyArray<string>;
  readonly scratchFiles: ReadonlyArray<string>;
  lastAccessedAt: number;

  constructor(
    readonly projectId: string,
    readonly projectName: string,
    readonly layers: WorkLayers,
    revisionSeed: string,
    readonly projectPaths?: GraphProjectPathInput,
    private readonly extras: HotGraphExtras = {},
    reuse?: HotWorkGraph,
  ) {
    this.revision = shortHash8(revisionSeed);
    this.openNotes = extras.openNotes ?? [];
    this.figureRevisions = extras.figureRevisions ?? [];
    this.notesTotalLines = extras.notesTotalLines ?? 0;
    this.pendingOperations = extras.pendingOperations ?? [];
    this.tableProfiles = extras.tableProfiles ?? new Map();
    this.workbookProfiles = extras.workbookProfiles ?? new Map();
    this.claimTableTransitions = extras.claimTableTransitions ?? new Map();
    this.scriptAst = extras.scriptAst ?? new Map();
    this.diskModifiedMs = extras.diskModifiedMs ?? new Map();
    this.filesTruncated = Boolean(extras.filesTruncated);
    this.truncatedDirs = extras.truncatedDirs ? [...extras.truncatedDirs] : [];
    this.scratchFiles = extras.scratchFiles ? [...extras.scratchFiles] : [];
    this.lastAccessedAt = Date.now();
    if (reuse && reuse.layers === layers && reuse.projectId === projectId) {
      this.graph = reuse.graph;
      this.search = reuse.search;
    } else {
      this.graph = new MultiDirectedGraphCtor({ multi: true, type: 'directed' });
      this.search = { docs: new Map() };
      this.populate();
      this.warmSearch(extras.maxEagerSearchChars ?? 8 * 1024 * 1024);
    }
    const unconsumed = this.hasExternalPipelineFiles() ? [] : this.unconsumedInputDataFiles();
    this.perspective = buildPerspectiveSummary({
      layers: this.layers,
      openNotes: this.openNotes,
      scriptAst: this.scriptAst,
      diskModifiedMs: this.diskModifiedMs,
      artifactDigests: extras.artifactDigests,
      recordedBaselines: extras.recordedBaselines,
      claimTableTransitions: this.claimTableTransitions,
      unconsumedInputs: unconsumed,
      pendingOperationsCount: this.pendingOperations.length,
      person: extras.personPerspective ?? null,
    });
    this.impactTriage = this.perspective.impactTriage!;
  }

  // Each reader keeps its own revision and viewport. Share only the indexes
  // built from the same immutable work, including a search warmed on demand.
  withPerson(revisionSeed: string, personPerspective: HotGraphExtras['personPerspective']) {
    return new HotWorkGraph(this.projectId, this.projectName, this.layers, revisionSeed,
      this.projectPaths, { ...this.extras, personPerspective }, this);
  }

  // Keep small histories ready for interactive search. Larger ones only pay
  // the indexing cost on the first search, without dropping any documents.
  private warmSearch(remaining: number) {
    for (const d of this.searchDocs.values()) {
      remaining -= d.title.length + d.path.length + d.claim.length + d.said.length + d.body.length;
      if (remaining < 0) return;
    }
    void this.searchIndex;
  }

  get searchIndex(): MiniSearch<SearchDoc> {
    if (this.search.index) return this.search.index;
    const index = new MiniSearch<SearchDoc>({
      fields: ['title', 'path', 'claim', 'said', 'body'],
      storeFields: ['id', 'docKind', 'title', 'path', 'lineId', 'at'],
      tokenize: tokenizeGraphText,
      processTerm: graphIndexTerm,
      searchOptions: {
        tokenize: tokenizeGraphText,
        boost: { claim: 3.0, title: 3.0, path: 2.5, said: 2.0, body: 1.0 },
        prefix: true,
        combineWith: 'OR',
      },
    });
    index.addAll([...this.searchDocs.values()]);
    this.search.index = index;
    return index;
  }

  private lineOfNode(id: string): string | null {
    for (const anc of ancestors(this.layers, id)) {
      if (this.layers.nodes.get(anc)?.level === 'line') return anc;
    }
    return null;
  }

  private latestArtifactNode(filePath: string, before = Infinity): GraphNode | null {
    const art = this.layers.artifacts.get(filePath);
    if (!art?.nodes.length) return null;
    const candidates = art.nodes.filter(n => (n.capturedAt ?? n.at) <= before);
    return candidates.at(-1) ?? art.nodes.at(-1) ?? null;
  }

  claimSummary(c: Claim): ClaimSummary {
    const staleFiles: StaleFileReport[] = [];
    const fileVersions: ClaimSummary['fileVersions'] = [];
    for (const tf of c.trace?.files ?? []) {
      // A content match does not establish who made the file. Keep it separate
      // from the turn's resource and only offer copies with the same encoding.
      const kind = /\.csv$/i.test(tf.path) ? 'csv' : /\.(tab|tsv)$/i.test(tf.path) ? 'tsv' : null;
      const matchingCopy = tf.later && kind && tf.boundSha256 && tf.currentSha256
        ? [...this.tableProfiles.values()].find(p => p.path !== tf.path && p.kind === kind && tableDigest(p) === tf.boundSha256)
        : undefined;
      fileVersions.push({ path: tf.path, boundSha256: tf.boundSha256 ?? null, currentSha256: tf.currentSha256 ?? null,
        ...(matchingCopy ? { matchingCopy: matchingCopy.path } : {}) });
      if (tf.later) {
        const latestNode = this.latestArtifactNode(tf.path);
        staleFiles.push({
          path: tf.path,
          reason: tf.later,
          boundResourceUri: resourceUri(tf.kept?.resource),
          latestResourceUri: resourceUri(latestNode?.resource),
          changedByStep: tf.changedByStep ?? null,
        });
      }
    }
    const transitions = this.claimTableTransitions.get(c.id);
    return {
      id: c.id,
      lineId: c.line,
      kind: c.kind,
      text: redactSecrets(c.text),
      ground: c.ground,
      paths: c.paths,
      writtenStepId: c.written,
      substantiveAt: isoOrNull(c.substantiveAt ?? c.trace?.written?.at),
      ...(c.consistency ? { consistency: checkSummary(c.consistency) } : {}),
      stale: staleFiles.length > 0,
      staleFiles,
      fileVersions,
      ...(c.citedPaths ? { citedPaths: [...c.citedPaths] } : {}),
      ...(c.choiceStatus ? { choiceStatus: c.choiceStatus } : {}),
      ...(c.choiceSlot ? { choiceSlot: c.choiceSlot } : {}),
      ...(c.supersedes?.length ? { supersedes: [...c.supersedes] } : {}),
      ...(c.supersededBy ? { supersededBy: c.supersededBy } : {}),
      ...(c.supersededChoiceId ? { supersededChoiceId: c.supersededChoiceId } : {}),
      ...(c.supersededByChoiceId ? { supersededByChoiceId: c.supersededByChoiceId } : {}),
      ...(c.alternatives?.length ? { alternatives: c.alternatives.map(a => ({ ...a, links: [...a.links], citedPaths: [...a.citedPaths] })) } : {}),
      ...(transitions?.length ? { tableTransitions: transitions.map(t => ({ ...t })) } : {}),
      ...(c.quote ? { quote: c.quote } : {}),
    } as ClaimSummary;
  }
  private populate = populate.bind(this.operations);

  // Raw external/input data tables present on disk with zero `makes: true` touches by recorded work.
  private rawInputDataFiles(): string[] {
    const madePaths = new Set<string>();
    for (const t of this.layers.touches) {
      if (t.makes) madePaths.add(t.path);
    }
    const raw: string[] = [];
    for (const art of this.layers.artifacts.values()) {
      if (!art.exists || art.category !== 'data' || isNotes(art.path)) continue;
      if (madePaths.has(art.path)) continue;
      raw.push(art.path);
    }
    return raw.sort();
  }

  // Input data files present in the workspace that have not been read/used by any recorded work step.
  private unconsumedInputDataFiles(): string[] {
    const touchedPaths = new Set<string>();
    for (const t of this.layers.touches) touchedPaths.add(t.path);
    return this.rawInputDataFiles().filter(p => !touchedPaths.has(p));
  }

  // External workflow/shell runners (Nextflow, Snakemake, WDL, Bash, Make, targets, DVC) whose
  // internal file reads are not statically traced by Rho's R/Python AST extractor.
  private hasExternalPipelineFiles(): boolean {
    for (const art of this.layers.artifacts.values()) {
      if (!art.exists) continue;
      const base = art.path.split('/').at(-1)?.toLowerCase() ?? '';
      if (
        base === 'snakefile'
        || base === 'nextflow.config'
        || base === 'makefile'
        || base === 'gnumakefile'
        || base === '_targets.r'
        || base === 'dvc.yaml'
        || /\.(?:nf|smk|wdl|sh|bash)$/i.test(base)
      ) {
        return true;
      }
    }
    return false;
  }

  private compactPaths(maxSources = 8): GraphProjectPaths | null {
    if (!this.projectPaths?.root) return null;
    const kind = projectKindOf(this.projectPaths);
    const external = externalProjectSources({
      root: this.projectPaths.root,
      sources: (this.projectPaths.sources ?? []).map(s => ({ id: s.id, name: s.name ?? '', root: s.root })),
    }).slice(0, maxSources);
    return {
      kind,
      root: this.projectPaths.root,
      ...(external.length ? { sources: external } : {}),
    };
  }

  private decodeCursor(cursor: string | undefined, scopeKey: string): number {
    if (!cursor) return 0;
    const [offStr, scopeHash] = cursor.split(':');
    const offset = Number.parseInt(offStr ?? '', 10);
    const expected = shortHash8(`${this.revision}:${scopeKey}`);
    if (!Number.isSafeInteger(offset) || offset < 0 || (scopeHash && scopeHash !== expected)) {
      return Number.isSafeInteger(offset) && offset >= 0 ? offset : 0;
    }
    return offset;
  }

  private encodeCursor(nextOffset: number, total: number, scopeKey: string): string | null {
    if (nextOffset >= total) return null;
    return `${nextOffset}:${shortHash8(`${this.revision}:${scopeKey}`)}`;
  }

  read(
    rawInput: GraphReadInput = {},
    coldFallbackSearch?: (q: string, limit: number) => Array<{ turnPk: string; conversationId: string; conversationTitle: string }>,
    coldNoteThread?: ColdAnnotationThread | null,
  ): Record<string, unknown> {
    this.lastAccessedAt = Date.now();
    const inferredMode: NonNullable<GraphReadInput['mode']> = rawInput.mode
      ?? (rawInput.nodeId ? 'node' : rawInput.claimId || rawInput.path || rawInput.figureRevision || rawInput.entity || rawInput.inputResource ? 'support' : rawInput.query ? 'search' : 'overview');
    const limit = Math.max(1, Math.min(200, rawInput.limit ?? 50));
    const beforeMs = rawInput.before ? Date.parse(rawInput.before) : Infinity;
    const cutoff = Number.isFinite(beforeMs) ? beforeMs : Infinity;

    if (inferredMode === 'node') return this.readNode(rawInput.nodeId ?? 'w', limit, rawInput.cursor, cutoff, coldNoteThread);
    if (inferredMode === 'support') return this.readSupport(rawInput.claimId, rawInput.path, limit, rawInput.cursor, cutoff, rawInput.figureRevision, rawInput.inputResource);
    if (inferredMode === 'search') return this.readSearch(rawInput.query ?? '', limit, rawInput.cursor, coldFallbackSearch);
    return this.readOverview(limit, rawInput.cursor, cutoff, rawInput.limit !== undefined);
  }
  private readOverview = readOverview.bind(this.operations);
  private readNode = readNode.bind(this.operations);

  // Orthogonal cohort-coverage check (separate from byte-freshness `stale`):
  // detects when a derived CSV/TSV table contains a strict row/entity subset (< 95%) of an upstream raw input table.
  private subsetWarningFor(derivedPath: string, cutoff = Infinity): DerivedSubsetWarning | null {
    const derived = this.tableProfiles.get(derivedPath);
    if (!derived || derived.rowCount <= 0) return null;
    const rawInputs = new Set(this.rawInputDataFiles());
    if (rawInputs.has(derivedPath)) return null;

    // Resolve lineage per output. Other seeds in a multi-file claim, matching
    // headers or the ratio of two table sizes cannot establish ancestry.
    const upstream = support(this.layers, [derivedPath], cutoff);
    const candidates = [...upstream.paths].filter(p => p !== derivedPath && rawInputs.has(p));

    let strongest: DerivedSubsetWarning | null = null;
    for (const parentPath of candidates) {
      const parent = this.tableProfiles.get(parentPath);
      if (!parent || !verifiedKeySubset(derived, parent)) continue;
      if (parent.rowCount < 10) continue;
      const ratio = derived.rowCount / parent.rowCount;
      if (ratio >= 0.95) continue;
      const retentionPct = Number((ratio * 100).toFixed(1));
      const sameKey = Boolean(derived.keyColumn && parent.keyColumn && derived.keyColumn.toLowerCase() === parent.keyColumn.toLowerCase());
      const warning: DerivedSubsetWarning = {
        derivedPath,
        parentPath,
        derivedRows: derived.rowCount,
        parentRows: parent.rowCount,
        retentionPct,
        ...(sameKey && derived.distinctKeys && parent.distinctKeys
          ? { keyColumn: derived.keyColumn, derivedKeys: derived.distinctKeys, parentKeys: parent.distinctKeys }
          : {}),
      };
      if (!strongest || warning.retentionPct < strongest.retentionPct) strongest = warning;
    }
    return strongest;
  }

  private summarizeWorkbookManifest(maxEntries = 3): {
    totalWorkbooks: number;
    sampleLine: string;
    entries: Array<{ path: string; sheetCount: number; sheets: WorkbookProfile['sheets'] }>;
  } | null {
    if (this.workbookProfiles.size < 2 && ![...this.workbookProfiles.values()].some(wb => wb.sheetCount >= 2)) return null;
    const all = [...this.workbookProfiles.values()].sort((a, b) => a.path.localeCompare(b.path));
    const entries = all.slice(0, maxEntries).map(wb => ({
      path: wb.path,
      sheetCount: wb.sheetCount,
      sheets: wb.sheets.slice(0, 4),
    }));
    const describeWb = (wb: { path: string; sheetCount: number; sheets: WorkbookProfile['sheets'] }, maxSheets: number): string => {
      const sheetDesc = wb.sheets.slice(0, maxSheets).map(s => {
        const hdr = s.headers.length ? ` [${s.headers.slice(0, 4).join(', ')}${s.headers.length > 4 ? ', …' : ''}]` : '';
        return `${s.name}${s.dimension ? `(${s.dimension})` : ''}${hdr}`;
      }).join('; ');
      return `${wb.path} (${wb.sheetCount}sh: ${sheetDesc})`;
    };
    const preview = clipText(entries.slice(0, 2).map(wb => describeWb(wb, entries.length === 1 ? 3 : 2)).join(' | '), 185);
    const sampleLine = `WORKBOOKS (${all.length} .xlsx): ${preview} — load once in rho_kernel_run (Python/R RAM).`;
    return { totalWorkbooks: all.length, sampleLine, entries };
  }
  private readSupport = readSupport.bind(this.operations);
  private readSearch = readSearch.bind(this.operations);
  formatDigest = formatDigest.bind(this.operations);
}

export type HotWorkGraphPorts = ReturnType<HotWorkGraph['operationPorts']>;
