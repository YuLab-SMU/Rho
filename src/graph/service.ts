import { fileMetadata, type MetadataFiles } from '@rho-workspace/plugin-contracts';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  readAnnotationThreadCold,
  readOpenAnnotationSummaries,
  type ColdAnnotationThread,
  type OpenAnnotationSummary,
} from '@rho-workspace/plugin-annotations';
import { peekDocument } from '@rho-workspace/plugin-documents';

import { commandHistory } from './command-history.js';
import { confined, Fault } from '@rho-workspace/plugin-contracts';
import { findFiguresByEntityCold, readFigureIndexCold, type FigureAssetIndex } from '@rho-workspace/plugin-figures';
import { ProjectPaths, readCapturedText } from '@rho-workspace/plugin-files';
import { readKernelHistory } from '@rho-workspace/plugin-kernel';
import { externalSessionId } from '@rho-workspace/plugin-agent/external-session';
import {
  listNativeSessionFiles,
  readNativeSessionIncremental,
  redactSecrets,
  type NativeSessionFileEntry,
  type NativeSessionSources,
} from '@rho-workspace/plugin-agent/native-sessions';
import { externalWork } from '../external-work.js';
import { linksOf } from '../notes-links.js';
import { contentSignature, graphFingerprint, mergeGraphTurns, type GraphConversation } from './graph-inputs.js';
import type { ConsoleCommandRecord, TerminalCommandRecord } from '../terminal-work.js';
import {
  buildWorkGraph,
  foldVersions,
  type GraphFile,
  type GraphTurn,
  type KernelCellFiles,
  type PathScope,
  type ScriptAstSummary,
} from '../work-graph.js';
import { buildWorkLayers } from '../work-layers.js';
import { projectNotesPath } from '../project-notes.js';
import type { KeptVersion, NotesVersion } from '../notes-meaning.js';
import { detectScriptLanguage, parseProjectScriptFile } from './ast-lineage.js';
import { findingChecks, findingLimits } from './finding-check.js';
import { ClaimsLedgerStore, type LedgerLimits } from './claims-ledger.js';
import { DEFAULT_DIGEST_TOKENS, HotWorkGraph, type GraphReadInput } from './hot-graph.js';
import type { MakerTouchCandidate } from './notes-ledger.js';
import { WorkGraphSqliteStore, type NormalizedTurnRow } from './sqlite-store.js';
import { profileTabularFile, profileXlsxFile, type TableProfile, type WorkbookProfile } from './table-profile.js';
import type { PersonPerspectiveInput, PerspectiveSummary, RecordedDigestBaseline } from '../perspective.js';

import {
  classifyFileKind, mapBounded, ProjectWatch, WALK_STAT_CONCURRENCY, type DirectoryListing, type GraphWatchOptions,
} from './project-watch.js';
import { readColdManagedOperations, readColdRhoConversations, statColdRhoConversations } from './cold-records.js';

export {
  classifyFileKind, MAX_FILES_PER_DIR, MAX_WALK_FILES, walkProjectFiles, type GraphWatchOptions, type ProjectWalkResult,
} from './project-watch.js';
export { readColdManagedOperations } from './cold-records.js';

// WorkLayersService:
// Read-only, zero-process-wakeup graph service backing `/api/v2/graph.read`,
// `/api/v2/project.graph.read` (1-request homogeneous browser projection),
// and `rho graph digest`. Combines L1 SQLite WAL incremental tail-seeking with
// L2 `graphology` + `MiniSearch` hot caching (5-minute idle TTL eviction).

export const HOT_GRAPH_IDLE_MS = 5 * 60_000;
const MAX_CLAIM_HASH_BYTES = 64 * 1024 * 1024;

export type GraphProjectRef = PathScope & {
  id: string;
  name?: string;
  workspace?: boolean;
  sources?: ReadonlyArray<{ id: string; root: string; name?: string }> | null;
};

export interface LiveProjectPorts {
  metadata?: MetadataFiles;
  consoleMetadata?: MetadataFiles;
  figuresMetadata?: MetadataFiles;
  canReadFigures?: boolean;
  claims?: import('./claims-ledger.js').ClaimRecords;
  currentEpoch?: () => boolean;
  lease?: string;
  agentEnabled?: boolean;
  liveTurns?: () => Array<{ conversationId: string; turn: { id: string } }>;
  liveCells?: () => Promise<any[]>;
  ownsProject?: () => boolean;
  observeOnly?: boolean;
  execution?: Partial<typeof import('./execution.js').executionLimits>;
  // Optional live in-memory hooks from a running RhoService; when absent (cold CLI),
  // WorkLayersService reads persisted JSON/files on disk directly without starting any process.
  readConversations?: () => Promise<GraphConversation[]>;
  readNotesBuffer?: () => Promise<{ text: string; modifiedAt: number | null; source?: string; dirty?: boolean; version?: string | number } | null>;
  readKernelCells?: () => Promise<any[] | null>;
  commandLimits?: { terminal?: number; output?: number; console?: number };
  readTerminalCommands?: () => Promise<TerminalCommandRecord[] | null>;
  readConsoleCommands?: () => Promise<ConsoleCommandRecord[] | null>;
  readExternalHarness?: (ownedSourceIds: ReadonlySet<string>) => Promise<GraphTurn[]>;
  readMcpSessions?: (input: {
    ownedSourceIds: ReadonlySet<string>;
    existingSessions: ReadonlyArray<{ id: string; producer: string; sessionId: string }>;
    ownedConversationPrincipals: ReadonlySet<string>;
    kernelCells: readonly any[];
    notesText: string;
  }) => Promise<GraphTurn[]>;
  readOpenNotes?: () => Promise<OpenAnnotationSummary[]>;
  readOpenNoteThread?: (annotationId: string) => Promise<ColdAnnotationThread | null>;
  readFigureIndex?: () => Promise<FigureAssetIndex>;
  readCapturedNotesText?: (resource: { id: string; version: string }) => Promise<string | null>;
  readAgentLabels?: () => Promise<Record<string, string>>;
  readProjectPrincipals?: () => Promise<Array<{ id: string; kind?: string; projectId?: string; label?: string; client?: unknown; conversationId?: string; added?: unknown }>>;
  notebookNames?: () => Promise<Record<string, string>>;
  readPersonPerspective?: () => PersonPerspectiveInput | null;
}

export interface ProjectGraphProjection {
  observationIssues?: string[];
  revision: string;
  turns: GraphTurn[];
  files: GraphFile[];
  cells: KernelCellFiles[];
  scriptAst: Record<string, ScriptAstSummary>;
  notesText: string;
  notesModifiedAt: number | null;
  claims: ReturnType<HotWorkGraph['claimSummary']>[];
  perspective?: PerspectiveSummary;
  agentDigest?: string;
  filesTruncated?: boolean;
  truncatedDirs?: string[];
}

interface ProjectCacheEntry {
  store: WorkGraphSqliteStore;
  ledger: ClaimsLedgerStore;
  listings: Map<string, DirectoryListing>;
  watch: ProjectWatch;
  fileHashCache: Map<string, { sig: string; sha256: string }>;
  tableProfileCache: Map<string, { sig: string; profile: TableProfile | null }>;
  workbookProfileCache: Map<string, { sig: string; profile: WorkbookProfile | null }>;
  hot: HotWorkGraph | null;
  projection: ProjectGraphProjection | null;
  fingerprint: string;
  coldConvStatSig: string;
  coldConvs: GraphConversation[];
  lastNativeDiscoveryAt: number;
  knownNativeFiles: NativeSessionFileEntry[];
  evictTimer?: ReturnType<typeof setTimeout>;
}

export class WorkLayersService {
  private pending = new Map<string, Promise<void>>();
  private entries = new Map<string, ProjectCacheEntry>();
  private nativeSources: NativeSessionSources;

  constructor(private options: { ledgerLimits?: LedgerLimits; nativeSources?: NativeSessionSources; findingLimits?: Partial<typeof findingLimits> } & GraphWatchOptions = {}) {
    this.nativeSources = options.nativeSources ?? {};
  }

  private getEntry(projectId: string, projectRoot: string, directory = '.rho/rho'): ProjectCacheEntry {
    let entry = this.entries.get(projectId);
    if (entry && entry.ledger.filePath !== path.join(projectRoot, directory, 'claims-ledger.json')) {
      this.closeProject(projectId);
      entry = undefined;
    }
    if (!entry) {
      entry = {
        store: new WorkGraphSqliteStore(projectRoot),
        ledger: new ClaimsLedgerStore(projectRoot, this.options.ledgerLimits, directory),
        listings: new Map(),
        watch: new ProjectWatch(projectId, this.options),
        fileHashCache: new Map(),
        tableProfileCache: new Map(),
        workbookProfileCache: new Map(),
        hot: null,
        projection: null,
        fingerprint: '',
        coldConvStatSig: '',
        coldConvs: [],
        lastNativeDiscoveryAt: 0,
        knownNativeFiles: [],
      };
      this.entries.set(projectId, entry);
    }
    this.bumpEviction(projectId, entry);
    return entry;
  }

  private bumpEviction(projectId: string, entry: ProjectCacheEntry): void {
    if (entry.evictTimer) clearTimeout(entry.evictTimer);
    entry.evictTimer = setTimeout(() => {
      entry.hot = null;
      entry.projection = null;
      entry.listings.clear();
      entry.watch.reset();
      entry.coldConvs = [];
      entry.coldConvStatSig = '';
    }, HOT_GRAPH_IDLE_MS);
    entry.evictTimer.unref?.();
  }

  invalidate(projectId: string): void {
    const entry = this.entries.get(projectId);
    if (entry) {
      entry.fingerprint = '';
      entry.listings.clear();
      entry.watch.reset();
      entry.fileHashCache.clear();
      entry.tableProfileCache.clear();
      entry.workbookProfileCache.clear();
      entry.lastNativeDiscoveryAt = 0;
    }
  }

  closeProject(projectId: string): void {
    const entry = this.entries.get(projectId);
    if (!entry) return;
    if (entry.evictTimer) clearTimeout(entry.evictTimer);
    entry.watch.reset(true);
    entry.store.close();
    this.entries.delete(projectId);
  }

  close(): void {
    for (const entry of this.entries.values()) {
      if (entry.evictTimer) clearTimeout(entry.evictTimer);
      entry.watch.reset(true);
      entry.store.close();
    }
    this.entries.clear();
  }

  async syncProject(project: GraphProjectRef, ports: LiveProjectPorts = {}) {
    // Background digests and turn-settled callbacks also enter here, outside HTTP dispatch.
    const previous = this.pending.get(project.id) ?? Promise.resolve();
    const read = previous.then(() => this.syncOnce(project, ports, 1, true));
    const tail = read.then(() => {}, () => {});
    this.pending.set(project.id, tail);
    try { return await read; }
    finally { if (this.pending.get(project.id) === tail) this.pending.delete(project.id); }
  }

  private async syncOnce(
    project: GraphProjectRef,
    ports: LiveProjectPorts,
    retries: number,
    canPublish: boolean,
  ): Promise<{ hot: HotWorkGraph; projection: ProjectGraphProjection; store: WorkGraphSqliteStore; l2Hit: boolean }> {
    const { deriveNotesLedger } = await import('./notes-ledger.js');
    const nowMs = Date.now();
    const entry = this.getEntry(project.id, project.root, ports.metadata?.rho);
    const store = entry.store;

    // 1. Read Rho-owned conversations (live in-memory or stat-cached cold JSON)
    let ownedConvs: GraphConversation[];
    if (ports.readConversations) {
      ownedConvs = await ports.readConversations();
    } else {
      const { names, sig } = await statColdRhoConversations(project.root, ports.metadata?.rho);
      if (sig === entry.coldConvStatSig && (sig === '' || entry.coldConvs.length > 0)) {
        ownedConvs = entry.coldConvs;
      } else {
        ownedConvs = await readColdRhoConversations(project.root, names, ports.metadata?.rho);
        entry.coldConvStatSig = sig;
        entry.coldConvs = ownedConvs;
      }
    }
    // The worker reads committed history itself. Overlay only a live turn,
    // keeping the stat-cached cold records immutable.
    for (const change of ports.liveTurns?.() ?? []) {
      ownedConvs = ownedConvs.map(conversation => conversation.id !== change.conversationId ? conversation : {
        ...conversation, turns: conversation.turns.map(turn => turn.id === change.turn.id ? change.turn : turn),
      });
    }
    // These indexes live for one project read. Use the Agent owner's
    // producer-qualified ID for native files, Harness and parent references.
    const continued = new Map<string, string>();
    const trashed = new Set<string>();
    for (const c of ownedConvs) {
      if (!c.producer || !c.sessionId) continue;
      const id = externalSessionId(c.producer, c.sessionId);
      if (c.trashed) trashed.add(id);
      else continued.set(id, c.id);
    }
    const ownedSourceIds = new Set([...continued.keys(), ...trashed]);

    // 2. Discover & incrementally tail-read native Claude Code / Codex / Antigravity transcripts into SQLite WAL.
    // Include spawned worker subagent rollouts so they stay collapsed inside their parent work line yet remain
    // drillable with full file-touch provenance (internal Guardian approval-classifier rollouts stay excluded).
    let nativeFiles: NativeSessionFileEntry[];
    if (nowMs - entry.lastNativeDiscoveryAt >= 1500 || entry.fingerprint === '') {
      nativeFiles = listNativeSessionFiles(project.root, this.nativeSources, { includeSubagents: true }).entries;
      entry.knownNativeFiles = nativeFiles;
      entry.lastNativeDiscoveryAt = nowMs;
    } else {
      const refreshed: NativeSessionFileEntry[] = [];
      for (const kf of entry.knownNativeFiles) {
        const statPath = kf.file.startsWith('opencode-sqlite:')
          ? kf.file.slice('opencode-sqlite:'.length).replace(/#v[12]:[^#]+$/, '')
          : kf.file;
        const st = await fs.stat(statPath).catch(() => null);
        if (st) refreshed.push({ ...kf, inode: Number(st.ino || 0), size: st.size, mtimeMs: st.mtimeMs });
      }
      nativeFiles = refreshed;
    }
    const activeSourceKeys = new Set<string>();
    const parentBySource = new Map<string, string>();

    for (const nf of nativeFiles) {
      const sourceKey = nf.summary.id;
      if (ownedSourceIds.has(sourceKey)) continue;
      if (nf.summary.parentSessionId) {
        const parent = externalSessionId(nf.producer, nf.summary.parentSessionId);
        if (trashed.has(parent)) continue;
        if (nf.summary.subagent) parentBySource.set(sourceKey, continued.get(parent) ?? parent);
      }
      activeSourceKeys.add(sourceKey);
      const prevCursor = store.getCursor(sourceKey);
      const prevInode = prevCursor ? Number(prevCursor.inode) : null;
      if (
        prevCursor
        && prevInode === nf.inode
        && prevCursor.byteOffset === nf.size
        && Math.abs(prevCursor.mtimeMs - nf.mtimeMs) < 1
      ) {
        continue;
      }

      const prevTurns = prevCursor && prevInode === nf.inode ? store.getTurnsForSource(sourceKey) : [];
      // If `prevCursor.byteOffset < nf.size`, `safeByteOffset` either sits at EOF of completed turns
      // or at the byte start of the single trailing unfinished turn.
      const completedPrefixCount = prevTurns.length > 0 && prevTurns.at(-1)?.state !== 'completed'
        ? prevTurns.length - 1
        : prevTurns.length;

      const inc = await readNativeSessionIncremental({
        file: nf.file,
        producer: nf.producer,
        scope: project,
        inode: prevInode,
        byteOffset: prevCursor?.byteOffset ?? 0,
      });
      if (inc.unchanged) continue;

      const startOrdinal = inc.reset ? 0 : completedPrefixCount;
      // Renumber newly read turns so their IDs remain sequential (`turn-1`, `turn-2`, ...)
      const numberedTurns = inc.turns.map((t, idx) => ({
        ...t,
        id: `turn-${startOrdinal + idx + 1}`,
      }));

      const syntheticRead = {
        session: {
          ...nf.summary,
          turns: startOrdinal + numberedTurns.length,
          omittedTurns: 0,
          sourceCursor: inc.safeByteOffset,
          observedAt: new Date(nowMs).toISOString(),
        },
        first: startOrdinal,
        turns: numberedTurns,
      };
      const converted = externalWork(syntheticRead as any, project);
      const turnRows: NormalizedTurnRow[] = converted.map((gt, idx) => {
        const ord = startOrdinal + idx;
        const turnPk = `${sourceKey}/${gt.turn.id}`;
        const replyText = gt.turn.steps.filter(s => s.kind === 'text' && s.text).map(s => s.text!).join('\n');
        return {
          turnPk,
          sourceKey,
          conversationId: gt.conversationId,
          conversationTitle: gt.conversationTitle,
          agent: gt.agent,
          turnId: gt.turn.id,
          ordinal: ord,
          sentAt: Date.parse(gt.turn.sentAt) || nowMs,
          endedAt: gt.turn.endedAt ? Date.parse(gt.turn.endedAt) || null : null,
          state: gt.turn.state,
          promptText: redactSecrets(gt.turn.text),
          replyText: redactSecrets(replyText),
          turnJson: JSON.stringify(gt),
        };
      });

      store.upsertSessionIncremental(
        {
          sourceKey,
          producer: nf.producer,
          sessionId: nf.sessionId,
          filePath: nf.file,
          inode: String(inc.inode),
          byteOffset: inc.safeByteOffset,
          mtimeMs: nf.mtimeMs,
          title: nf.summary.title,
          state: nf.summary.state,
          lastAt: nf.summary.lastAt,
          updatedAt: nowMs,
        },
        turnRows,
        startOrdinal,
      );
    }
    store.pruneMissingSources(activeSourceKeys);

    // 3. Read project files, notes buffer/file, kernel cells, and terminal commands
    const current = () => this.entries.get(project.id) === entry && (ports.currentEpoch?.() ?? true);
    const snapshot = () => entry.ledger.snapshot(limit => store.legacyClaims(limit), ports.claims);
    const ledger = snapshot();
    const sameLedger = () => current() && snapshot().token === ledger.token;
    const paths = project.sources?.length ? new ProjectPaths(project.root, project.sources.map(s => ({ id: s.id, root: s.root, name: s.id }))) : undefined;
    const observeNotes = () => ports.readNotesBuffer ? ports.readNotesBuffer() : peekDocument(project.root, projectNotesPath, { paths });
    const notes = await observeNotes().catch(() => undefined);
    const notesText = notes?.text ?? '';
    const notesModifiedAt = notes?.modifiedAt ?? null;

    const references = new Set(linksOf(notesText));
    for (const row of ledger.rows) {
      for (const ref of Object.keys(JSON.parse(row.boundResourcesJson))) references.add(ref);
    }
    const walk = await entry.watch.read(project, entry.listings, [...references]);
    const walkedFiles = walk.files;
    const cellsRead = await (async () => await ports.readKernelCells?.() ?? (await readKernelHistory(project.root)).cells)()
      .catch(() => null);
    const rawCells = cellsRead ?? [];
    const harnessTurns = ports.readExternalHarness ? await ports.readExternalHarness(ownedSourceIds) : [];
    const ownedConversationPrincipals = new Set<string>(
      ownedConvs.map(c => c.principal).filter((v): v is string => typeof v === 'string' && v.length > 0),
    );
    const existingForMcp: Array<{ id: string; producer: string; sessionId: string }> = [
      ...nativeFiles.filter(nf => !ownedSourceIds.has(nf.summary.id)).map(nf => ({
        id: nf.summary.id,
        producer: nf.producer,
        sessionId: nf.sessionId,
      })),
      ...harnessTurns.map(gt => ({
        id: gt.conversationId,
        producer: gt.turn.by,
        sessionId: gt.sessionId ?? gt.conversationId,
      })),
    ];
    const mcpTurns = ports.readMcpSessions
      ? await ports.readMcpSessions({
          ownedSourceIds,
          existingSessions: existingForMcp,
          ownedConversationPrincipals,
          kernelCells: rawCells,
          notesText,
        }).catch(() => [])
      : [];
    const agentLabels = ports.readAgentLabels ? await ports.readAgentLabels() : {};
    const principalName = (p: string) => p === 'browser:local' ? 'You' : p === 'operator' ? 'Operator' : (agentLabels[p] ?? p.replace(/^agent:/, 'Agent '));
    const history = await commandHistory(project.root, ports, principalName);
    const observationIssues = history.issues;
    if (!cellsRead) observationIssues.push('Kernel history unavailable.');
    if (!current()) observationIssues.push('Workspace changed during observation.');
    if (notes === undefined) observationIssues.push('Project notes unavailable.');
    const nbNames = ports.notebookNames ? await ports.notebookNames() : {};
    const openNotes = ports.readOpenNotes
      ? await ports.readOpenNotes()
      : await readOpenAnnotationSummaries(project.root);
    const emptyFigureIndex: FigureAssetIndex = { schema: 'rho.figure-index/1', changeMarker: 0, entries: [] };
    const figureIndex = ports.readFigureIndex
      ? await ports.readFigureIndex().catch(() => emptyFigureIndex)
      : await readFigureIndexCold(project.root, ports.figuresMetadata).catch(() => emptyFigureIndex);
    const pendingOperations = await readColdManagedOperations(project.root, observationIssues, ports.metadata);

    const turnInputs = { ownedConvs, parentBySource, harnessTurns, mcpTurns, rawCells, nbNames, history };
    const personPerspective = ports.readPersonPerspective ? ports.readPersonPerspective() : null;
    const fingerprint = graphFingerprint(turnInputs, {
      project, notes, walk, agentLabels, openNotes, figureIndex, personPerspective, pendingOperations,
      cursors: store.listCursors(), ledgerToken: ledger.token,
    });

    if (!observationIssues.length && entry.hot && entry.projection && entry.fingerprint === fingerprint && !store.rebuiltOnOpen) {
      return { hot: entry.hot, projection: entry.projection, store, l2Hit: true };
    }
    store.rebuiltOnOpen = false;

    // 4. Parse supported script declarations (cached by content SHA-256 in SQLite)
    const scriptAst = new Map<string, ScriptAstSummary>();
    const checkedScripts = new Map<string, ScriptAstSummary & { contentSha256: string }>();
    const limits = { ...findingLimits, ...this.options.findingLimits };
    const checkedLinks = /\[check\s/.test(notesText) ? new Set(linksOf(notesText)) : null;
    for (const wf of walkedFiles) {
      if (detectScriptLanguage(wf.path)) {
        const parsed = await parseProjectScriptFile(wf.absPath, wf.path, project, store);
        if (parsed && (parsed.staticReads.length || parsed.staticWrites.length)) {
          scriptAst.set(wf.path, { staticReads: parsed.staticReads, staticWrites: parsed.staticWrites });
          if (checkedLinks?.has(wf.path)) checkedScripts.set(wf.path, parsed);
        }
      }
    }

    const mergedWithTerminal = mergeGraphTurns(turnInputs, store.getAllNormalizedTurns(), principalName, nowMs);

    const covered = new Set(walkedFiles.map(w => w.path));
    for (const cache of [entry.fileHashCache, entry.tableProfileCache, entry.workbookProfileCache]) {
      for (const key of cache.keys()) if (!covered.has(key)) cache.delete(key);
    }
    const graphFiles: GraphFile[] = walkedFiles.map(({ absPath: _abs, changeKey: _changeKey, ...gf }) => gf);
    const cellFiles: KernelCellFiles[] = rawCells.map((c: any) => ({
      cellId: c.cellId,
      ...(c.placeId ? { placeId: c.placeId } : {}),
      files: c.files,
      observedFiles: c.observedFiles,
      saved: c.saved,
    }));

    // 6. Build behaviour graph -> preliminary touches -> reconcile notes ledger -> build WorkLayers -> build HotWorkGraph
    const rawGraph = foldVersions(buildWorkGraph({
      turns: mergedWithTerminal,
      files: graphFiles,
      project,
      kindOf: classifyFileKind,
      cells: cellFiles,
      scriptAst,
      now: nowMs,
    }));

    // Preliminary pass for exact maker touches & historical captured versions
    const prelimLayers = buildWorkLayers({
      turns: mergedWithTerminal,
      graph: rawGraph,
      project,
      meanings: [],
      scriptAst,
      now: nowMs,
    });

    const makersByPath = new Map<string, MakerTouchCandidate[]>();
    let latestNotesStep: { stepId: string | null; turn: string | null; at: number } | null = null;
    for (const t of prelimLayers.touches) {
      const wn = prelimLayers.nodes.get(t.work);
      if (t.makes && t.path === projectNotesPath) {
        if (!latestNotesStep || t.at >= latestNotesStep.at) {
          latestNotesStep = { stepId: wn?.level === 'step' ? wn.id : null, turn: wn?.turn ?? null, at: t.at };
        }
        continue;
      }
      if (!t.makes) continue;
      makersByPath.set(t.path, [
        ...(makersByPath.get(t.path) ?? []),
        {
          stepId: t.work,
          title: wn?.title ?? t.work,
          path: t.path,
          at: t.at,
          verb: t.verb,
          basis: t.basis,
          turn: wn?.turn,
        },
      ]);
    }

    // Collect historical captured versions (including project-notes.md text snapshots via Files owner reader)
    const keptByPath = new Map<string, KeptVersion[]>();
    const notesVersions: NotesVersion[] = [];
    const readCapturedNotesText = async (resource: { id: string; version: string }): Promise<string | null> => {
      if (ports.readCapturedNotesText) return ports.readCapturedNotesText(resource);
      return readCapturedText(project.root, resource);
    };
    for (const gt of mergedWithTerminal) {
      const turnKey = `${gt.conversationId}/${gt.turn.id}`;
      for (const rec of gt.turn.evidence?.records ?? []) {
        for (const snap of rec.snapshots ?? []) {
          const obsAt = Date.parse(snap.observedAt);
          if (!Number.isFinite(obsAt)) continue;
          keptByPath.set(rec.path, [...(keptByPath.get(rec.path) ?? []), { at: obsAt, resource: snap.resource, turn: turnKey }]);
          if (rec.path === projectNotesPath && snap.resource?.id && snap.resource?.version) {
            const snapText = await readCapturedNotesText(snap.resource);
            if (snapText !== null) {
              notesVersions.push({
                text: snapText,
                at: obsAt,
                turn: turnKey,
                conversationId: gt.conversationId,
                resource: snap.resource,
              });
            }
          }
        }
      }
    }

    // Collect durable content-digest baselines from claims-ledger.json & captured turn evidence
    // so Track-2 partial-propagation detection survives equalized mtimes (e.g. git checkout/tar).
    const recordedBaselines: RecordedDigestBaseline[] = [];
    const baselineTrackedPaths = new Set<string>();
    const isSha256 = (s: unknown): s is string => typeof s === 'string' && /^[a-f0-9]{64}$/.test(s);
    for (const row of ledger.rows) {
      try {
        const parsed = JSON.parse(row.boundResourcesJson);
        if (!parsed || typeof parsed !== 'object') continue;
        const files = new Map<string, string>();
        for (const [rel, val] of Object.entries(parsed as Record<string, any>)) {
          const sha = isSha256(val?.sha256) ? val.sha256
            : isSha256(val?.kept?.resource?.version) ? val.kept.resource.version
            : isSha256(val?.resource?.version) ? val.resource.version
            : null;
          if (sha) {
            files.set(rel, sha);
            baselineTrackedPaths.add(rel);
          }
        }
        if (files.size >= 2) recordedBaselines.push({ files, label: `claim:${row.claimId}`, at: row.substantiveAt });
      } catch { /* malformed entry ignored */ }
    }
    for (const gt of mergedWithTerminal) {
      const files = new Map<string, string>();
      for (const rec of gt.turn.evidence?.records ?? []) {
        const lastSnap = rec.snapshots?.at(-1);
        const sha = lastSnap?.resource?.version;
        if (isSha256(sha)) {
          files.set(rec.path, sha);
          baselineTrackedPaths.add(rec.path);
        }
      }
      if (files.size >= 2) {
        const at = Date.parse(String(gt.turn.endedAt ?? gt.turn.sentAt ?? ''));
        recordedBaselines.push({ files, label: `turn:${gt.conversationId}/${gt.turn.id}`, at: Number.isFinite(at) ? at : 0 });
      }
    }
    // Also hash open STANCE=protect anchored files so LegibilityAudit can detect protected-anchor drift.
    for (const n of openNotes) {
      if ((n.stance ?? n.suggestedStance) === 'protect' && n.path) {
        baselineTrackedPaths.add(n.path.replace(/^\.?\//, ''));
      }
    }

    // Only hash declared inputs of explicitly checked outputs, within a separate
    // byte allowance. Do not treat a static read as a recorded execution.
    let inputBytes = limits.totalBytes;
    const declaredInputs = new Set<string>();
    for (const script of checkedScripts.values()) {
      if (script.staticWrites.some(p => checkedLinks?.has(p))) {
        for (const p of script.staticReads.slice(0, limits.inputs)) declaredInputs.add(p);
      }
    }
    const diskModifiedMap = new Map<string, number>();
    const diskSigMap = new Map<string, string>();
    const contentHashMap = new Map<string, string>();
    const knownFiles = new Set<string>();
    const tableProfiles = new Map<string, TableProfile>();
    const workbookProfiles = new Map<string, WorkbookProfile>();
    const MAX_PROFILED_TABLES = 64;
    const MAX_PROFILED_WORKBOOKS = 64;
    let profiledTables = 0;
    let profiledWorkbooks = 0;
    for (const wf of walkedFiles) {
      knownFiles.add(wf.path);
      const ms = wf.modifiedAt ? Date.parse(wf.modifiedAt) : NaN;
      if (Number.isFinite(ms)) diskModifiedMap.set(wf.path, ms);
      const diskSig = `${wf.bytes}:${wf.modifiedAt ?? ''}`;
      diskSigMap.set(wf.path, diskSig);
      const sig = diskSig + ':' + wf.changeKey;
      const lower = wf.path.toLowerCase();
      if (profiledTables < MAX_PROFILED_TABLES && (lower.endsWith('.csv') || lower.endsWith('.tsv') || lower.endsWith('.tab'))) {
        profiledTables++;
        const cached = entry.tableProfileCache.get(wf.path);
        if (cached && cached.sig === sig) {
          if (cached.profile) tableProfiles.set(wf.path, cached.profile);
        } else {
          const prof = await profileTabularFile(wf.absPath, wf.path);
          entry.tableProfileCache.set(wf.path, { sig, profile: prof });
          if (prof) tableProfiles.set(wf.path, prof);
        }
      } else if (profiledWorkbooks < MAX_PROFILED_WORKBOOKS && lower.endsWith('.xlsx')) {
        profiledWorkbooks++;
        const cached = entry.workbookProfileCache.get(wf.path);
        if (cached && cached.sig === sig) {
          if (cached.profile) workbookProfiles.set(wf.path, cached.profile);
        } else {
          const wb = await profileXlsxFile(wf.absPath, wf.path);
          entry.workbookProfileCache.set(wf.path, { sig, profile: wb });
          if (wb) workbookProfiles.set(wf.path, wb);
        }
      }
      // Compute bounded content SHA-256 on demand for files mentioned in project-notes.md,
      // referenced in durable digest baselines, or anchored by STANCE=protect notes.
      const baseName = path.basename(wf.path);
      const input = declaredInputs.has(wf.path) && wf.bytes <= inputBytes;
      if (input) inputBytes -= wf.bytes;
      const shouldHash = wf.path !== projectNotesPath && wf.bytes <= MAX_CLAIM_HASH_BYTES && (
        input || baselineTrackedPaths.has(wf.path)
        || (Boolean(notesText) && (notesText.includes(wf.path) || notesText.includes(baseName)))
      );
      if (shouldHash) {
        const cached = entry.fileHashCache.get(wf.path);
        if (cached && cached.sig === sig) {
          contentHashMap.set(wf.path, cached.sha256);
        } else {
          try {
            const bytes = await fs.readFile(wf.absPath);
            const sha256 = createHash('sha256').update(bytes).digest('hex');
            entry.fileHashCache.set(wf.path, { sig, sha256 });
            contentHashMap.set(wf.path, sha256);
          } catch { /* unreadable file falls back to diskSig */ }
        }
      }
    }

    const checks = checkedLinks ? findingChecks(project, notesText, checkedScripts, contentHashMap, limits) : null;
    const reconciled = deriveNotesLedger({
      declaredInputs: checks?.inputs,
      inputLimit: limits.inputs,
      notesText,
      notesModifiedAt,
      versions: notesVersions,
      keptOf: p => keptByPath.get(p) ?? [],
      changedAt: p => diskModifiedMap.get(p) ?? null,
      diskSigOf: p => diskSigMap.get(p) ?? null,
      contentHashOf: p => contentHashMap.get(p) ?? null,
      knownFiles,
      makersByPath,
      latestNotesStep,
      now: nowMs,
    }, ledger.rows);

    if (ledger.issue) {
      for (const trace of reconciled.traces.values()) for (const file of trace.files) {
        if (!file.later) { file.later = 'unverified'; file.boundSha256 = null; }
      }
    }
    const finalLayers = buildWorkLayers({
      turns: mergedWithTerminal,
      graph: rawGraph,
      project,
      meanings: reconciled.meanings,
      traces: reconciled.traces,
      claimIds: reconciled.claimIds,
      scriptAst,
      projectFiles: graphFiles,
      now: nowMs,
    });

    await checks?.apply(finalLayers.claims);
    const proposal = entry.ledger.propose(ledger, reconciled.upserts);
    if (proposal.issue) observationIssues.push(proposal.issue);
    const unchanged = async () => {
      const bound = new Set(reconciled.upserts.flatMap(row => Object.keys(JSON.parse(row.boundResourcesJson))));
      const relevant = walkedFiles.filter(f => bound.has(f.path) || checkedScripts.has(f.path));
      const stable = await mapBounded(relevant, WALK_STAT_CONCURRENCY, async f => {
        const stat = await fs.lstat(f.absPath).catch(() => null);
        return stat?.isFile() && stat.size === f.bytes && stat.mtime.toISOString() === f.modifiedAt &&
          [stat.dev, stat.ino, stat.ctimeMs].join(':') === f.changeKey;
      });
      if (!stable.every(Boolean)) return false;
      const unseen = [...bound].filter(p => !knownFiles.has(p));
      const absent = await mapBounded(unseen, WALK_STAT_CONCURRENCY, async p => {
        try {
          const file = paths ? (await paths.resolve(p, true)).file : await confined(project.root, p, true);
          return !(await fs.lstat(file)).isFile();
        } catch (e) { return (e as NodeJS.ErrnoException).code === 'ENOENT'; }
      });
      return absent.every(Boolean) && JSON.stringify(await observeNotes()) === JSON.stringify(notes);
    };
    let result: string | undefined;
    if (proposal.bytes && canPublish && notes !== undefined && current()) {
      result = await entry.ledger.publish(proposal.bytes, ports, unchanged, sameLedger);
    } else if (proposal.bytes || !ledger.issue && !sameLedger()) result = 'conflict';
    if (result === 'published' || result === 'conflict') {
      // Recorded baselines were derived from the old snapshot. Never relabel
      // that result with the new digest, even after our own successful commit.
      if (current() && (result === 'published' || retries > 0)) {
        if (result === 'conflict') this.invalidate(project.id);
        return this.syncOnce(project, ports, retries - Number(result === 'conflict'), result === 'conflict');
      }
      observationIssues.push('Claim history unconfirmed. Inputs changed during observation.');
    } else if (result) observationIssues.push(result);
    if (!current() && !observationIssues.length) observationIssues.push('Workspace changed during observation.');
    if (ports.currentEpoch) {
      const stable = await mapBounded(walkedFiles, WALK_STAT_CONCURRENCY, async f => {
        const st = await fs.lstat(f.absPath).catch(() => null);
        if (!st?.isFile() || st.size !== f.bytes || st.mtime.toISOString() !== f.modifiedAt ||
          [st.dev, st.ino, st.ctimeMs].join(':') !== f.changeKey) return false;
        const expected = contentHashMap.get(f.path);
        if (!expected) return true;
        const bytes = await fs.readFile(f.absPath).catch(() => null);
        return !!bytes && createHash('sha256').update(bytes).digest('hex') === expected;
      });
      if (!stable.every(Boolean) || !await unchanged() ||
          !ports.readConversations && (await statColdRhoConversations(project.root, ports.metadata?.rho)).sig !== entry.coldConvStatSig) {
        this.invalidate(project.id);
        if (retries <= 0 || !current()) throw new Fault('conflict', 'Inputs changed during graph computation. Read again.');
        return this.syncOnce(project, ports, retries - 1, canPublish);
      }
    }
    const postFingerprint = observationIssues.length ? contentSignature([fingerprint, observationIssues]) : fingerprint;
    const claimsRevisionSig = finalLayers.claims
      .map(c => `${c.id}:${c.substantiveAt ?? ''}:${(c.trace?.files ?? []).map(f => `${f.path}=${f.later || 'ok'}`).join(',')}`)
      .join('|');
    const projectName = project.name ?? path.basename(project.root);
    const notesTotalLines = notesText ? notesText.replace(/\r\n/g, '\n').split('\n').length : 0;
    const checkSig = checks ? contentSignature(finalLayers.claims.map(c => c.consistency ?? null)) : '';
    const hot = new HotWorkGraph(
      project.id,
      projectName,
      finalLayers,
      `${postFingerprint}\0${claimsRevisionSig}${checkSig}`,
      {
        root: project.root,
        workspace: project.workspace,
        sources: project.sources,
      },
      {
        openNotes,
        figureRevisions: figureIndex.entries,
        notesTotalLines,
        pendingOperations,
        tableProfiles,
        workbookProfiles,
        scriptAst,
        diskModifiedMs: diskModifiedMap,
        artifactDigests: contentHashMap,
        recordedBaselines,
        personPerspective,
        filesTruncated: walk.filesTruncated,
        truncatedDirs: walk.truncatedDirs,
      },
    );
    const projection: ProjectGraphProjection = {
      ...(observationIssues.length ? { observationIssues } : {}),
      revision: hot.revision,
      turns: mergedWithTerminal,
      files: graphFiles,
      cells: cellFiles,
      scriptAst: Object.fromEntries(scriptAst.entries()),
      notesText,
      notesModifiedAt,
      claims: finalLayers.claims.map(c => ({ ...hot.claimSummary(c), ...(c.consistency ? { consistency: c.consistency } : {}) })),
      perspective: hot.perspective,
      agentDigest: hot.formatDigest(DEFAULT_DIGEST_TOKENS, openNotes, undefined, observationIssues),
      ...(walk.filesTruncated ? { filesTruncated: true, truncatedDirs: walk.truncatedDirs } : {}),
    };

    if (!observationIssues.length) {
      entry.hot = hot;
      entry.projection = projection;
      entry.fingerprint = postFingerprint;
    }
    return { hot, projection, store, l2Hit: false };
  }

  async read(
    project: GraphProjectRef,
    input: GraphReadInput = {},
    ports: LiveProjectPorts = {},
  ): Promise<Record<string, unknown>> {
    const { hot, store, projection } = await this.syncProject(project, ports);
    let coldNote: ColdAnnotationThread | null = null;
    if (input.nodeId) {
      const candidateNoteId = input.nodeId.startsWith('note:')
        ? input.nodeId.slice(5)
        : (hot.openNotes.some(n => n.annotationId === input.nodeId) ? input.nodeId : null);
      if (candidateNoteId) {
        coldNote = ports.readOpenNoteThread
          ? await ports.readOpenNoteThread(candidateNoteId)
          : await readAnnotationThreadCold(project.root, candidateNoteId);
      }
    }
    const result: Record<string, unknown> = { ...hot.read(input, (q, lim) => store.searchColdTurns(q, lim), coldNote),
      ...(projection.observationIssues ? { observationIssues: projection.observationIssues } : {}) };
    // Caller-specific overlays must never enter the shared hot graph or search index.
    const extras: Record<string, unknown> = {};
    if (ports.execution && result.mode === 'support' && !input.before) {
      const target = input.path?.replace(/^\.\//, '') ?? (result.claim as { consistency?: { table?: string } } | null)?.consistency?.table;
      if (target && projection.files.some(f => f.path === target)) {
        const { executionSupport, executionLimits } = await import('./execution.js');
        extras.execution = await executionSupport(project, target, new Set(projection.files.map(f => f.path)),
          { ...executionLimits, ...ports.execution }, ports.metadata);
      }
    }
    if (input.entity && result.mode === 'support') {
      const beforeMs = input.before ? Date.parse(input.before) : Infinity;
      const cutoff = Number.isFinite(beforeMs) ? beforeMs : Infinity;
      if (ports.canReadFigures === false) {
        extras.entityFigures = { authorized: false, hits: [], reason: 'Caller grant does not include figure.read.' };
      } else {
        const hits = await findFiguresByEntityCold(project.root, ports.figuresMetadata ?? fileMetadata, {
          keys: input.entity.keys,
          keyColumn: input.entity.keyColumn,
          resource: input.entity.resource,
          namespace: input.entity.namespace,
          beforeMs: cutoff,
        });
        extras.entityFigures = { authorized: true, query: input.entity, hits };
        if (hits.length > 0) result.found = true;
      }
    }
    return Object.keys(extras).length ? { ...result, ...extras } : result;
  }

  async projection(
    project: GraphProjectRef,
    ports: LiveProjectPorts = {},
  ): Promise<ProjectGraphProjection> {
    const { projection } = await this.syncProject(project, ports);
    return projection;
  }

  async digest(
    project: GraphProjectRef,
    maxTokens = DEFAULT_DIGEST_TOKENS,
    ports: LiveProjectPorts = {},
    preseededRefs?: Readonly<Record<string, string>>,
  ): Promise<{
    digest: string;
    revision: string;
    tokens: number;
    hasPriorWork: boolean;
    openStickyNotes: number;
    pendingManagedOps: number;
    notesTotalLines: number;
    observationIssues?: string[];
  }> {
    const { hot, projection } = await this.syncProject(project, ports);
    const openNotes = hot.openNotes;
    const rootNode = hot.layers.nodes.get(hot.layers.root);
    const hasCompletedOrClaimedLine = (rootNode?.children ?? []).some(id => {
      const l = hot.layers.nodes.get(id);
      return Boolean(l && (!l.quiet || !l.running || l.steps > 0));
    });
    const hasPriorWork = Boolean(
      hasCompletedOrClaimedLine
      || (rootNode?.steps ?? 0) > 0
      || hot.layers.claims.length > 0
      || openNotes.length > 0
      || hot.pendingOperations.length > 0
      || hot.perspective.legibility.partialPropagationRisks.length > 0
      || hot.perspective.legibility.viewDrift.length > 0
      || hot.workbookProfiles.size >= 2
      || [...hot.workbookProfiles.values()].some(wb => wb.sheetCount >= 2),
    );
    const text = hot.formatDigest(maxTokens, openNotes, preseededRefs, projection.observationIssues);
    const { estimateTokens } = await import('./hot-graph.js');
    return {
      ...(projection.observationIssues ? { observationIssues: projection.observationIssues } : {}),
      digest: text,
      revision: hot.revision,
      tokens: estimateTokens(text),
      hasPriorWork,
      openStickyNotes: openNotes.length,
      pendingManagedOps: hot.pendingOperations.length,
      notesTotalLines: hot.notesTotalLines,
    };
  }
}
