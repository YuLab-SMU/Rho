import { fileMetadata, type MetadataFiles } from '@rho-workspace/plugin-contracts';
import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import {
  readAnnotationThreadCold,
  readOpenAnnotationSummaries,
  type ColdAnnotationThread,
  type OpenAnnotationSummary,
} from '@rho-workspace/plugin-annotations';
import { isIgnoredProjectEntry } from '../project-ignore.js';
import { loadProjectIgnoreMatcher, type ProjectIgnoreMatcher } from '../project-ignore-fs.js';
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
import { sessionProducer } from '../session-identity.js';
import { externalWork, workAgent } from '../external-work.js';
import { linksOf } from '../notes-links.js';
import { notebookWork } from '../kernel-work.js';
import { commandWork, type ConsoleCommandRecord, type TerminalCommandRecord, type TerminalOwner } from '../terminal-work.js';
import {
  buildWorkGraph,
  foldVersions,
  type FileKind,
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
import { DEFAULT_DIGEST_TOKENS, HotWorkGraph, type GraphReadInput, type PendingManagedOperation } from './hot-graph.js';
import type { MakerTouchCandidate } from './notes-ledger.js';
import { WorkGraphSqliteStore, type NormalizedTurnRow } from './sqlite-store.js';
import { profileTabularFile, profileXlsxFile, type TableProfile, type WorkbookProfile } from './table-profile.js';
import type { PersonPerspectiveInput, PerspectiveSummary, RecordedDigestBaseline } from '../perspective.js';

// WorkLayersService:
// Read-only, zero-process-wakeup graph service backing `/api/v2/graph.read`,
// `/api/v2/project.graph.read` (1-request homogeneous browser projection),
// and `rho graph digest`. Combines L1 SQLite WAL incremental tail-seeking with
// L2 `graphology` + `MiniSearch` hot caching (5-minute idle TTL eviction).

export const HOT_GRAPH_IDLE_MS = 5 * 60_000;
export const MAX_WALK_FILES = 2000;
export const MAX_FILES_PER_DIR = 250;
const MAX_WALK_DEPTH = 6;
const WALK_STAT_CONCURRENCY = 16;
const MAX_CLAIM_HASH_BYTES = 64 * 1024 * 1024;

export function classifyFileKind(relPath: string): FileKind {
  const clean = relPath.replace(/^@[^/]+\//, '');
  const lower = clean.toLowerCase();
  if (lower === 'project-notes.md' || lower.endsWith('.md')) return 'notes';
  if (/\.(?:png|jpe?g|svg|gif|webp|pdf|tiff?)$/i.test(lower)) return 'figures';
  if (detectScriptLanguage(lower) || /\.jl$/i.test(lower)) return 'code';
  if (/^(?:results?|outputs?|tables?|out)\//i.test(lower)) return 'results';
  if (/\.(?:csv|tsv|parquet|feather|rds|rdata|xlsx?|h5|h5ad|hdf5|mtx|json|jsonl)$/i.test(lower)) return 'data';
  return null;
}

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

type GraphConversation = {
  id: string;
  title: string;
  agent: string;
  principal: string | null;
  sessionId: string | null;
  // Only a confirmed native session of this producer can shadow a transcript.
  producer?: string | null;
  trashed: boolean;
  turns: any[];
  observation?: any;
};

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

async function readJsonSafe<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// Pure cold disk inspection of `.rho/rho/operations/*.json` without waking or contacting any Core Host.
// Surfaces unconfirmed or `unknown` managed operations in `<rho_work_state_digest>` and `overview`.
export async function readColdManagedOperations(projectRoot: string, issues?: string[], metadata = fileMetadata): Promise<PendingManagedOperation[]> {
  const warn = () => {
    const message = 'Some operation records could not be read.';
    if (issues && !issues.includes(message)) issues.push(message);
  };
  let opsDir: string, names: string[];
  try {
    opsDir = await confined(projectRoot, metadata.rho + '/operations', true);
    names = (await metadata.names(opsDir)).filter(n => /^[a-f0-9]{64}\.json$/.test(n)).sort();
  } catch (error: any) {
    if (error.code !== 'ENOENT') warn();
    return [];
  }
  if (!names.length) return [];
  const pending: PendingManagedOperation[] = [];
  for (const name of names) {
    const op = await confined(projectRoot, metadata.rho + '/operations/' + name, true).then(file => metadata.readJson<any>(file, null)).catch(() => null);
    if (!op || typeof op.operationId !== 'string') { warn(); continue; }
    const confirmedTerminal = ['completed', 'failed'].includes(op.execution)
      || Boolean(op.native?.terminal)
      || Boolean(op.native?.status?.Finished);
    if (confirmedTerminal) continue;
    const needsRecon = ['answered', 'sending', 'unknown'].includes(op.delivery) || op.execution === 'unknown';
    if (!needsRecon) continue;
    // Cold reads never probe a Core Host socket (a stale `.rho/host.sock` survives SIGKILL),
    // so non-terminal persisted records are always surfaced as `unknown` or `unconfirmed`, never `active`.
    const status = (op.execution === 'unknown' || op.delivery === 'unknown')
      ? 'unknown'
      : 'unconfirmed';
    pending.push({
      operationId: op.operationId,
      action: typeof op.action === 'string' ? op.action : 'managed',
      execution: status,
      delivery: typeof op.delivery === 'string' ? op.delivery : 'unknown',
      ...(typeof op.acceptedAt === 'string' ? { acceptedAt: op.acceptedAt } : {}),
    });
  }
  pending.sort((a, b) => (b.acceptedAt ?? '').localeCompare(a.acceptedAt ?? '') || a.operationId.localeCompare(b.operationId));
  return pending;
}

export interface ProjectWalkResult {
  files: Array<GraphFile & { absPath: string; changeKey: string }>;
  filesTruncated: boolean;
  truncatedDirs: string[];
}

async function mapBounded<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

// Listing signatures protect the bounded, sorted names cache independently of native events.
// Oversized listings are still scanned and simply bypass the per-project cache.
const MAX_CACHED_NAMES = 100_000;
interface DirectoryListing { identity: string; signature: string; dirs: string[]; files: string[] }
const directoryKey = (st: { dev: number; ino: number; mtimeMs: number; ctimeMs: number }) =>
  [st.dev, st.ino, st.mtimeMs, st.ctimeMs].join(':');

export interface GraphWatchOptions {
  maxWatchDirectories?: number;
  reconcileMs?: number;
  onFilesChanged?: (projectId: string) => void;
}

// Watch only directories admitted by the walk, without recursive subscriptions
// into ignored mounts. Events invalidate observations, never establish a write.
class ProjectWatch {
  private handles = new Map<string, { identity: string; watcher: FSWatcher }>();
  private cached?: { scope: string; at: number; walk: ProjectWalkResult };
  private epoch = 0;
  private notify?: NodeJS.Timeout;
  private disposed = false;
  constructor(private id: string, private options: GraphWatchOptions) {}

  private changed() {
    this.epoch++;
    this.cached = undefined;
    if (this.notify || !this.options.onFilesChanged || this.disposed) return;
    this.notify = setTimeout(() => {
      this.notify = undefined;
      this.options.onFilesChanged?.(this.id);
    }, 150);
    this.notify.unref();
  }
  private attach(dir: string, identity: string) {
    if (this.disposed) return false;
    const old = this.handles.get(dir);
    if (old?.identity === identity) return true;
    if (old) { old.watcher.close(); this.handles.delete(dir); }
    if (this.handles.size >= (this.options.maxWatchDirectories ?? 512)) return false;
    try {
      const watcher = watch(dir, { persistent: false }, (_, name) => {
        if (name && isIgnoredProjectEntry(name)) return;
        this.changed();
      });
      this.handles.set(dir, { identity, watcher });
      watcher.on('error', () => {
        if (this.handles.get(dir)?.watcher !== watcher) return;
        this.handles.delete(dir);
        watcher.close();
        this.changed();
      });
      return true;
    } catch { return false; }
  }

  async read(project: PathScope, listings: Map<string, DirectoryListing>, references: string[]) {
    const scope = JSON.stringify([project.root, project.sources, references]);
    const cached = this.cached, start = Date.now();
    if (cached && cached.scope === scope && start - cached.at < (this.options.reconcileMs ?? 5000)) {
      // Renames can precede OS event delivery. Check directory identities and
      // direct evidence on every read, including same-size, same-mtime writes.
      const roots = new Set([project.root, ...(project.sources ?? []).map(s => s.root)]);
      const dirs = await mapBounded([...listings], WALK_STAT_CONCURRENCY, async ([dir, listing]) =>
        await listDirectory(dir, listing, roots.has(dir)) === listing);
      if (dirs.every(Boolean) && cached === this.cached) {
        const refs = new Set(references);
        const critical = cached.walk.files.filter(f => refs.has(f.path) || f.category === 'code' || /(?:^|\/)\.(?:git|rho)ignore$/.test(f.path));
        const stable = await mapBounded(critical, WALK_STAT_CONCURRENCY, async f => {
          const st = await fs.lstat(f.absPath).catch(() => null);
          return st?.isFile() && st.size === f.bytes && st.mtime.toISOString() === f.modifiedAt &&
            [st.dev, st.ino, st.ctimeMs].join(':') === f.changeKey;
        });
        if (stable.every(Boolean) && cached === this.cached) return cached.walk;
      }
    }
    this.cached = undefined;
    const epoch = ++this.epoch;
    let covered = true, observed = 0;
    const watched = new Set<string>();
    const empty: Array<[string, string]> = [];
    const result = await walkProjectFiles(project, listings, references, (dir, identity, emptyLeaf) => {
      observed++;
      // Give populated directories priority. Empty leaves still have their
      // signatures rechecked on every read when watcher slots run out.
      if (emptyLeaf) {
        if (empty.length < (this.options.maxWatchDirectories ?? 512)) empty.push([dir, identity]);
        return;
      }
      watched.add(dir);
      if (!this.attach(dir, identity)) covered = false;
    });
    if (epoch === this.epoch) {
      for (const [dir, { watcher }] of this.handles) if (!watched.has(dir)) {
        watcher.close(); this.handles.delete(dir);
      }
      for (const [dir, identity] of empty) if (this.attach(dir, identity)) watched.add(dir);
      if (covered && observed > 0 && observed === listings.size && this.handles.size === watched.size) {
        this.cached = { scope, at: start, walk: result };
      }
    }
    return result;
  }
  reset(dispose = false) {
    this.disposed ||= dispose;
    this.epoch++;
    this.cached = undefined;
    if (this.notify) clearTimeout(this.notify);
    this.notify = undefined;
    for (const { watcher } of this.handles.values()) watcher.close();
    this.handles.clear();
  }
}

type WatchDirectory = (dir: string, identity: string, emptyLeaf: boolean) => void;
const sameNames = (a: string[], b: string[]) => a.length === b.length && a.every((name, i) => name === b[i]);
async function listDirectory(dir: string, previous: DirectoryListing | undefined, isRoot: boolean): Promise<DirectoryListing | null> {
  const st = await fs.lstat(dir).catch(() => null);
  if (!st?.isDirectory()) return null;
  const signature = directoryKey(st);
  // A new top-level folder or a file at the limit can change coverage
  // before either the directory clock or the watcher catches up. Recheck
  // names in both cases while still reusing a quiet walk's file stats.
  const sameClock = previous?.signature === signature;
  if (!isRoot && sameClock && previous.files.length < MAX_FILES_PER_DIR) return previous;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return null;
  const dirs: string[] = [], files: string[] = [], code: string[] = [];
  for (const item of entries) {
    if (item.isSymbolicLink() || isIgnoredProjectEntry(item.name, item.isDirectory())) continue;
    if (item.isDirectory()) dirs.push(item.name);
    else if (item.isFile()) (detectScriptLanguage(item.name) ? code : files).push(item.name);
  }
  dirs.sort();
  const ordered = code.sort().concat(files.sort());
  if (sameClock && sameNames(previous.dirs, dirs) && sameNames(previous.files, ordered)) return previous;
  return { identity: st.dev + ':' + st.ino, signature, dirs, files: ordered };
}

export async function walkProjectFiles(project: PathScope, listings?: Map<string, DirectoryListing>, references: string[] = [], observe?: WatchDirectory): Promise<ProjectWalkResult> {
  const priority = new Map<string, Set<string>>();
  for (const ref of references) {
    let prefix = '';
    for (const part of ref.split('/')) {
      if (!priority.has(prefix)) priority.set(prefix, new Set());
      priority.get(prefix)!.add(part);
      prefix = prefix ? prefix + '/' + part : part;
    }
  }
  const nextListings = new Map<string, DirectoryListing>();
  let cachedNames = 0;
  const results: Array<GraphFile & { absPath: string; changeKey: string }> = [];
  let filesTruncated = false;
  const truncatedDirs: string[] = [];
  const markTruncated = (dirLabel: string) => {
    filesTruncated = true;
    if (truncatedDirs.length < 16 && !truncatedDirs.includes(dirLabel)) truncatedDirs.push(dirLabel);
  };

  const queue: Array<{ dir: string; prefix: string; depth: number; ignore: ProjectIgnoreMatcher }> = [
    { dir: project.root, prefix: '', depth: 0, ignore: await loadProjectIgnoreMatcher(project.root) },
  ];
  for (const src of project.sources ?? []) {
    queue.push({ dir: src.root, prefix: `@${src.id}`, depth: 0, ignore: await loadProjectIgnoreMatcher(src.root) });
  }

  // Resolve sibling directory signatures concurrently, consuming the results
  // in stable breadth-first order. File and directory concurrency stay bounded.
  let cursor = 0;
  while (cursor < queue.length && results.length < MAX_WALK_FILES) {
    const batch = queue.slice(cursor, cursor + WALK_STAT_CONCURRENCY);
    const lists = await mapBounded(batch, WALK_STAT_CONCURRENCY, item =>
      listDirectory(item.dir, listings?.get(item.dir), item.depth === 0));
    for (const listing of lists) {
      if (results.length >= MAX_WALK_FILES) break;
      const { dir, prefix, depth, ignore } = queue[cursor++]!;
      if (!listing) { markTruncated(prefix || '.'); continue; }
      const emptyLeaf = depth > 0 && !listing.files.length && !listing.dirs.length;
      observe?.(dir, listing.identity, emptyLeaf);
      const weight = 1 + listing.files.length + listing.dirs.length;
      if (listings && cachedNames + weight <= MAX_CACHED_NAMES) {
        nextListings.set(dir, listing);
        cachedNames += weight;
      }
      const preferred = priority.get(prefix);
      const rank = (name: string) => preferred?.has(name) ? 0
        : /^(scripts?|src|analysis|results?|outputs?|figures?|notebooks?)$/i.test(name) ? 1 : 2;
      const relative = (name: string) => prefix ? prefix + '/' + name : name;
      for (const name of [...listing.dirs].sort((a, b) => rank(a) - rank(b))) {
        const relPath = relative(name);
        if (ignore(relPath, true)) continue;
        if (depth + 1 > MAX_WALK_DEPTH) markTruncated(relPath);
        else queue.push({ dir: path.join(dir, name), prefix: relPath, depth: depth + 1, ignore });
      }

      const limit = Math.min(MAX_FILES_PER_DIR, MAX_WALK_FILES - results.length);
      const kept: string[] = [];
      const names = preferred?.size ? [...listing.files].sort((a, b) => Number(preferred.has(b)) - Number(preferred.has(a))) : listing.files;
      for (const name of names) {
        if (ignore(relative(name), false)) continue;
        if (kept.length >= limit) { markTruncated(prefix || '.'); break; }
        kept.push(name);
      }
      if (!kept.length) continue;
      const statted = await mapBounded(kept, WALK_STAT_CONCURRENCY, async name => {
        const absPath = path.join(dir, name);
        const st = await fs.lstat(absPath).catch(() => null);
        if (!st?.isFile()) return null;
        const relPath = relative(name);
        return {
          path: relPath, absPath, bytes: st.size, modifiedAt: st.mtime.toISOString(),
          // Replacement and in-place writes can preserve both size and mtime.
          changeKey: [st.dev, st.ino, st.ctimeMs].join(':'),
          category: classifyFileKind(relPath),
        };
      });
      for (const f of statted) if (f) results.push(f); else markTruncated(prefix || '.');
    }
  }
  if (cursor < queue.length) markTruncated(queue[cursor]!.prefix || '.');
  if (listings) {
    listings.clear();
    for (const [dir, listing] of nextListings) listings.set(dir, listing);
  }
  return { files: results, filesTruncated, truncatedDirs };
}

async function statColdRhoConversations(projectRoot: string, directory = '.rho/rho'): Promise<{ names: string[]; sig: string }> {
  const convDir = path.join(projectRoot, directory, 'conversations');
  let names: string[];
  try {
    names = (await fs.readdir(convDir)).filter(n => n.startsWith('c-') && n.endsWith('.json')).sort();
  } catch {
    return { names: [], sig: '' };
  }
  const parts: string[] = [];
  for (const name of names) {
    const st = await fs.stat(path.join(convDir, name)).catch(() => null);
    if (st) parts.push(`${name}:${st.size}:${st.mtimeMs}:${st.ino}:${st.ctimeMs}`);
  }
  return { names, sig: parts.join('|') };
}

async function readColdRhoConversations(projectRoot: string, names?: string[], directory = '.rho/rho'): Promise<GraphConversation[]> {
  const convDir = path.join(projectRoot, directory, 'conversations');
  let convNames = names;
  if (!convNames) {
    try {
      convNames = (await fs.readdir(convDir)).filter(n => n.startsWith('c-') && n.endsWith('.json')).sort();
    } catch {
      return [];
    }
  }
  const out: GraphConversation[] = [];
  for (const name of convNames) {
    const c = await readJsonSafe<any>(path.join(convDir, name), null);
    if (!c || typeof c.id !== 'string' || !Array.isArray(c.turns)) continue;
    const sessionId = c.acpSessionId ?? c.nativeSessionId ?? null;
    const obsTitle = typeof c.observation?.info?.title === 'string' ? c.observation.info.title.trim() : '';
    out.push({
      id: c.id,
      title: obsTitle || c.title || c.id,
      agent: workAgent(c.client ?? 'claude-code'),
      principal: c.principal ?? null,
      sessionId,
      producer: sessionProducer({ client: c.client, sessionId, origin: c.origin }),
      trashed: !!c.trashedAt,
      turns: c.turns,
      observation: c.observation ?? null,
    });
  }
  return out;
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

    // Check fast L2 fingerprint before rebuilding graphology + MiniSearch!
    const cursorSig = store.listCursors().map(c => `${c.sourceKey}:${c.inode}:${c.byteOffset}`).sort().join('|');
    // Text deltas, replaced messages, tool results and renamed conversations
    // can all change the projection without incrementing a structural count.
    const contentSignature = (items: readonly unknown[]) => {
      const hash = createHash('sha256');
      for (const item of items) hash.update(JSON.stringify(item)).update('\0');
      return hash.digest('hex');
    };
    const ownedSig = contentSignature([...ownedConvs.filter(c => !c.trashed), ...parentBySource]);
    const fileSig = contentSignature(walkedFiles);
    const cellSig = contentSignature([nbNames, agentLabels, ...rawCells]);
    const termSig = contentSignature(history.terminal);
    const consoleSig = contentSignature(history.commands);
    const harnessSig = contentSignature(harnessTurns);
    const mcpSig = contentSignature(mcpTurns);
    const pathSig = contentSignature([!!project.workspace, ...(project.sources ?? [])]);
    const personPerspective = ports.readPersonPerspective ? ports.readPersonPerspective() : null;
    const notesSig = contentSignature(openNotes);
    const figureSig = contentSignature([figureIndex.changeMarker, figureIndex.entries]);
    const personSig = contentSignature([personPerspective]);
    const opsSig = contentSignature(pendingOperations);
    const fingerprint = contentSignature([project.root, project.name ?? path.basename(project.root), notes ?? null, walk.filesTruncated, walk.truncatedDirs,
      cursorSig, ownedSig, fileSig, cellSig, termSig, consoleSig, harnessSig, mcpSig, pathSig, notesSig, figureSig, personSig, opsSig, ledger.token]);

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

    // 5. Assemble unified turns across Rho conversations, cached native JSONL turns, Harness, Notebook, and Terminal
    const ownedTurns: GraphTurn[] = [];
    const termOwners: TerminalOwner[] = [];
    for (const c of ownedConvs) {
      if (c.trashed) continue;
      termOwners.push({ conversationId: c.id, principal: c.principal });
      for (const t of c.turns) {
        ownedTurns.push({
          conversationId: c.id,
          conversationTitle: c.title,
          agent: c.agent,
          turn: t,
          observation: c.observation ?? null,
        });
      }
    }

    const cachedNativeRows = store.getAllNormalizedTurns();
    const nativeTurns: GraphTurn[] = [];
    for (const row of cachedNativeRows) {
      try {
        // A parent can be continued or restored while the child's bytes
        // stay unchanged. Rebind even rows written by older cache versions.
        const turn = JSON.parse(row.turnJson) as GraphTurn;
        if (turn.subagent) turn.parentConversationId = parentBySource.get(row.sourceKey);
        nativeTurns.push(turn);
      } catch { /* skip malformed cached row */ }
    }

    const baseTurns = [...ownedTurns, ...nativeTurns, ...harnessTurns, ...mcpTurns];
    const notebookTurns = notebookWork(rawCells as any, nbNames, {
      includeExternal: true,
      existingTurns: baseTurns,
      owners: termOwners,
      principalName,
    });
    const mergedWithTerminal = commandWork(
      commandWork([...baseTurns, ...notebookTurns], history.terminal, termOwners, nowMs),
      history.commands, termOwners, nowMs,
    );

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
