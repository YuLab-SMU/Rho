import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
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

let consolePluginPromise: Promise<typeof import('@rho-workspace/plugin-console') | null> | null = null;
const loadConsolePlugin = () => (consolePluginPromise ??= import('@rho-workspace/plugin-console').catch(() => null));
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
import { externalWork, workAgent } from '../external-work.js';
import { notebookWork } from '../kernel-work.js';
import { consoleCommandWork, terminalWork, type ConsoleCommandRecord, type TerminalCommandRecord, type TerminalOwner } from '../terminal-work.js';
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
import { ClaimsLedgerStore } from './claims-ledger.js';
import { HotWorkGraph, type GraphReadInput, type PendingManagedOperation } from './hot-graph.js';
import { reconcileNotesLedger, type MakerTouchCandidate } from './notes-ledger.js';
import { WorkGraphSqliteStore, type NormalizedTurnRow } from './sqlite-store.js';
import { profileTabularFile, profileXlsxFile, type TableProfile, type WorkbookProfile } from './table-profile.js';
import type { PersonPerspectiveInput, PerspectiveSummary } from '../perspective.js';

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
  if (/\.(?:r|rmd|qmd|py|sh|sql|jl|js|mjs|ts)$/i.test(lower)) return 'code';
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
  // Optional live in-memory hooks from a running RhoService; when absent (cold CLI),
  // WorkLayersService reads persisted JSON/files on disk directly without starting any process.
  readConversations?: () => Promise<Array<{
    id: string;
    title: string;
    agent: string;
    principal: string | null;
    sessionId: string | null;
    trashed: boolean;
    turns: any[];
    observation?: any;
  }>>;
  readNotesBuffer?: () => Promise<{ text: string; modifiedAt: number | null } | null>;
  readKernelCells?: () => Promise<any[] | null>;
  readTerminalCommands?: () => Promise<TerminalCommandRecord[] | null>;
  readConsoleCommands?: () => Promise<ConsoleCommandRecord[] | null>;
  readExternalHarness?: (ownedSessionIds: ReadonlySet<string>) => Promise<GraphTurn[]>;
  readOpenNotes?: () => Promise<OpenAnnotationSummary[]>;
  readOpenNoteThread?: (annotationId: string) => Promise<ColdAnnotationThread | null>;
  readCapturedNotesText?: (resource: { id: string; version: string }) => Promise<string | null>;
  readAgentLabels?: () => Promise<Record<string, string>>;
  notebookNames?: () => Promise<Record<string, string>>;
  readPersonPerspective?: () => PersonPerspectiveInput | null;
}

export interface ProjectGraphProjection {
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

type ColdConvRecord = {
  id: string;
  title: string;
  agent: string;
  principal: string | null;
  sessionId: string | null;
  trashed: boolean;
  turns: any[];
  observation?: any;
};

interface ProjectCacheEntry {
  store: WorkGraphSqliteStore;
  ledger: ClaimsLedgerStore;
  fileHashCache: Map<string, { sig: string; sha256: string }>;
  tableProfileCache: Map<string, { sig: string; profile: TableProfile | null }>;
  workbookProfileCache: Map<string, { sig: string; profile: WorkbookProfile | null }>;
  hot: HotWorkGraph | null;
  projection: ProjectGraphProjection | null;
  fingerprint: string;
  coldConvStatSig: string;
  coldConvs: ColdConvRecord[];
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
export async function readColdManagedOperations(projectRoot: string): Promise<PendingManagedOperation[]> {
  const opsDir = path.join(projectRoot, '.rho', 'rho', 'operations');
  let names: string[];
  try {
    names = (await fs.readdir(opsDir)).filter(n => /^[a-f0-9]{64}\.json$/.test(n)).sort();
  } catch {
    return [];
  }
  if (!names.length) return [];
  const pending: PendingManagedOperation[] = [];
  for (const name of names) {
    const op = await readJsonSafe<any>(path.join(opsDir, name), null);
    if (!op || typeof op.operationId !== 'string') continue;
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
  files: Array<GraphFile & { absPath: string }>;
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

export async function walkProjectFiles(project: PathScope): Promise<ProjectWalkResult> {
  const results: Array<GraphFile & { absPath: string }> = [];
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

  while (queue.length > 0) {
    if (results.length >= MAX_WALK_FILES) {
      markTruncated(queue[0]!.prefix || '.');
      break;
    }
    const { dir, prefix, depth, ignore } = queue.shift()!;
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));

    const fileCandidates: Array<{ absPath: string; relPath: string }> = [];
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      const isDir = entry.isDirectory();
      if (isIgnoredProjectEntry(entry.name, isDir)) continue;
      const relPath = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (ignore(relPath, isDir)) continue;
      const absPath = path.join(dir, entry.name);
      if (isDir) {
        if (depth + 1 > MAX_WALK_DEPTH) {
          markTruncated(relPath);
        } else {
          queue.push({ dir: absPath, prefix: relPath, depth: depth + 1, ignore });
        }
      } else if (entry.isFile()) {
        fileCandidates.push({ absPath, relPath });
      }
    }

    const remainingGlobal = MAX_WALK_FILES - results.length;
    const perDirLimit = Math.min(MAX_FILES_PER_DIR, remainingGlobal);
    if (fileCandidates.length > perDirLimit) {
      markTruncated(prefix || '.');
    }
    const kept = fileCandidates.slice(0, perDirLimit);
    const statted = await mapBounded(kept, WALK_STAT_CONCURRENCY, async item => {
      const st = await fs.stat(item.absPath).catch(() => null);
      if (!st) return null;
      return {
        path: item.relPath,
        absPath: item.absPath,
        bytes: st.size,
        modifiedAt: st.mtime.toISOString(),
        category: classifyFileKind(item.relPath),
      };
    });
    for (const f of statted) if (f) results.push(f);
  }

  return { files: results, filesTruncated, truncatedDirs };
}

async function statColdRhoConversations(projectRoot: string): Promise<{ names: string[]; sig: string }> {
  const convDir = path.join(projectRoot, '.rho', 'rho', 'conversations');
  let names: string[];
  try {
    names = (await fs.readdir(convDir)).filter(n => n.startsWith('c-') && n.endsWith('.json')).sort();
  } catch {
    return { names: [], sig: '' };
  }
  const parts: string[] = [];
  for (const name of names) {
    const st = await fs.stat(path.join(convDir, name)).catch(() => null);
    if (st) parts.push(`${name}:${st.size}:${st.mtimeMs}`);
  }
  return { names, sig: parts.join('|') };
}

async function readColdRhoConversations(projectRoot: string, names?: string[]): Promise<ColdConvRecord[]> {
  const convDir = path.join(projectRoot, '.rho', 'rho', 'conversations');
  let convNames = names;
  if (!convNames) {
    try {
      convNames = (await fs.readdir(convDir)).filter(n => n.startsWith('c-') && n.endsWith('.json')).sort();
    } catch {
      return [];
    }
  }
  const out: ColdConvRecord[] = [];
  for (const name of convNames) {
    const c = await readJsonSafe<any>(path.join(convDir, name), null);
    if (!c || typeof c.id !== 'string' || !Array.isArray(c.turns)) continue;
    const obsTitle = typeof c.observation?.info?.title === 'string' ? c.observation.info.title.trim() : '';
    out.push({
      id: c.id,
      title: obsTitle || c.title || c.id,
      agent: workAgent(c.client ?? 'claude-code'),
      principal: c.principal ?? null,
      sessionId: c.acpSessionId ?? c.nativeSessionId ?? null,
      trashed: !!c.trashedAt,
      turns: c.turns,
      observation: c.observation ?? null,
    });
  }
  return out;
}

export class WorkLayersService {
  private entries = new Map<string, ProjectCacheEntry>();
  private nativeSources: NativeSessionSources;

  constructor(options: { nativeSources?: NativeSessionSources } = {}) {
    this.nativeSources = options.nativeSources ?? {};
  }

  private getEntry(projectId: string, projectRoot: string): ProjectCacheEntry {
    let entry = this.entries.get(projectId);
    if (!entry) {
      entry = {
        store: new WorkGraphSqliteStore(projectRoot),
        ledger: new ClaimsLedgerStore(projectRoot),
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
      entry.coldConvs = [];
      entry.coldConvStatSig = '';
    }, HOT_GRAPH_IDLE_MS);
    entry.evictTimer.unref?.();
  }

  invalidate(projectId: string): void {
    const entry = this.entries.get(projectId);
    if (entry) {
      entry.fingerprint = '';
      entry.lastNativeDiscoveryAt = 0;
    }
  }

  closeProject(projectId: string): void {
    const entry = this.entries.get(projectId);
    if (!entry) return;
    if (entry.evictTimer) clearTimeout(entry.evictTimer);
    entry.store.close();
    this.entries.delete(projectId);
  }

  close(): void {
    for (const entry of this.entries.values()) {
      if (entry.evictTimer) clearTimeout(entry.evictTimer);
      entry.store.close();
    }
    this.entries.clear();
  }

  async syncProject(
    project: GraphProjectRef,
    ports: LiveProjectPorts = {},
  ): Promise<{ hot: HotWorkGraph; projection: ProjectGraphProjection; store: WorkGraphSqliteStore; l2Hit: boolean }> {
    const nowMs = Date.now();
    const entry = this.getEntry(project.id, project.root);
    const store = entry.store;

    // 1. Read Rho-owned conversations (live in-memory or stat-cached cold JSON)
    let ownedConvs: ColdConvRecord[];
    if (ports.readConversations) {
      ownedConvs = await ports.readConversations();
    } else {
      const { names, sig } = await statColdRhoConversations(project.root);
      if (sig === entry.coldConvStatSig && (sig === '' || entry.coldConvs.length > 0)) {
        ownedConvs = entry.coldConvs;
      } else {
        ownedConvs = await readColdRhoConversations(project.root, names);
        entry.coldConvStatSig = sig;
        entry.coldConvs = ownedConvs;
      }
    }
    const continuedSessionIds = new Set<string>();
    const continuedBySessionId = new Map<string, string>();
    const trashedSessionIds = new Set<string>();
    for (const c of ownedConvs) {
      if (c.sessionId) {
        if (c.trashed) trashedSessionIds.add(c.sessionId);
        else { continuedSessionIds.add(c.sessionId); continuedBySessionId.set(c.sessionId, c.id); }
      }
    }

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

    for (const nf of nativeFiles) {
      if (continuedSessionIds.has(nf.sessionId) || trashedSessionIds.has(nf.sessionId)) continue;
      if (nf.summary.parentSessionId && trashedSessionIds.has(nf.summary.parentSessionId)) continue;
      const sourceKey = nf.summary.id;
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
      const parentConversationId = nf.summary.subagent && nf.summary.parentSessionId
        ? (continuedBySessionId.get(nf.summary.parentSessionId) ?? externalSessionId(nf.producer, nf.summary.parentSessionId))
        : undefined;
      const converted = externalWork(syntheticRead as any, project).map(gt =>
        nf.summary.subagent
          ? { ...gt, subagent: true, ...(parentConversationId ? { parentConversationId } : {}), ...(nf.summary.agentRole ? { agentRole: nf.summary.agentRole } : {}) }
          : gt,
      );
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
    // Migrate any pre-v2.1 claim_birth_ledger rows from SQLite into durable `.rho/rho/claims-ledger.json`.
    entry.ledger.migrateLegacyRows(store.listClaimLedger());

    const walk = await walkProjectFiles(project);
    const walkedFiles = walk.files;
    let notesText = '';
    let notesModifiedAt: number | null = null;
    if (ports.readNotesBuffer) {
      const notesFromBuffer = await ports.readNotesBuffer();
      if (notesFromBuffer) {
        notesText = notesFromBuffer.text;
        notesModifiedAt = notesFromBuffer.modifiedAt;
      }
    } else {
      const paths = project.sources?.length ? new ProjectPaths(project.root, project.sources.map(s => ({ id: s.id, root: s.root, name: s.id }))) : undefined;
      const peeked = await peekDocument(project.root, projectNotesPath, { paths }).catch(() => null);
      if (peeked) {
        notesText = peeked.text;
        notesModifiedAt = peeked.modifiedAt;
      }
    }

    const rawCells = (ports.readKernelCells ? await ports.readKernelCells() : null)
      ?? (await readKernelHistory(project.root).catch(() => ({ cells: [] }))).cells;
    const terminalCommands = (ports.readTerminalCommands ? await ports.readTerminalCommands() : null)
      ?? (await loadConsolePlugin().then(mod => mod ? mod.readTerminalCommandsCold(project.root) : []).catch(() => []) as unknown as TerminalCommandRecord[]);
    const consoleCommands = (ports.readConsoleCommands ? await ports.readConsoleCommands() : null)
      ?? (await loadConsolePlugin().then(mod => mod ? mod.readConsoleCommandsCold(project.root) : []).catch(() => []) as unknown as ConsoleCommandRecord[]);
    const ownedSessionIds = new Set<string>([...continuedSessionIds, ...trashedSessionIds]);
    const harnessTurns = ports.readExternalHarness ? await ports.readExternalHarness(ownedSessionIds) : [];
    const agentLabels = ports.readAgentLabels ? await ports.readAgentLabels() : {};
    const nbNames = ports.notebookNames ? await ports.notebookNames() : {};
    const openNotes = ports.readOpenNotes
      ? await ports.readOpenNotes()
      : await readOpenAnnotationSummaries(project.root);
    const pendingOperations = await readColdManagedOperations(project.root);

    // Check fast L2 fingerprint before rebuilding graphology + MiniSearch!
    const cursorSig = store.listCursors().map(c => `${c.sourceKey}:${c.inode}:${c.byteOffset}`).sort().join('|');
    const ownedSig = ownedConvs.filter(c => !c.trashed).map(c => `${c.id}:${c.turns.length}:${c.turns.at(-1)?.state ?? ''}:${c.turns.at(-1)?.steps?.length ?? 0}`).join('|');
    const fileSig = walkedFiles.map(f => `${f.path}:${f.bytes}:${f.modifiedAt ?? ''}`).join('|');
    const cellSig = rawCells.map((c: any) => `${c.cellId}:${c.state}:${c.endedAt ?? ''}`).join('|');
    const termSig = `${terminalCommands.length}:${terminalCommands.at(-1)?.commandId ?? ''}:${terminalCommands.at(-1)?.state ?? ''}`;
    const consoleSig = `${consoleCommands.length}:${consoleCommands.at(-1)?.commandId ?? ''}:${consoleCommands.at(-1)?.state ?? ''}:${consoleCommands.at(-1)?.endedAt ?? ''}`;
    const harnessSig = harnessTurns.map(t => `${t.conversationId}/${t.turn.id}:${t.turn.state}:${t.turn.steps.length}`).join('|');
    const pathSig = `${project.workspace ? 'ws' : 'dir'}:${(project.sources ?? []).map(s => `${s.id}=${s.root}`).join(',')}`;
    const personPerspective = ports.readPersonPerspective ? ports.readPersonPerspective() : null;
    const notesSig = openNotes.map(n => `${n.annotationId}:${n.version ?? 0}:${n.handedOff ? 1 : 0}:${n.unread ? 1 : 0}:${n.stance ?? ''}:${n.preview.length}`).sort().join('|');
    const personSig = personPerspective
      ? `${personPerspective.connected ? 1 : 0}:${personPerspective.page ?? ''}:${personPerspective.workspace ?? ''}:${personPerspective.activeViewId ?? ''}:${personPerspective.panes.map(p => `${p.id}=${p.path ?? p.title ?? ''}`).join(',')}`
      : 'none';
    const opsSig = pendingOperations.map(op => `${op.operationId}:${op.execution}:${op.delivery}`).join('|');
    const ledgerSigOf = () => entry.ledger.listClaimLedger().map(r => `${r.anchorHash}:${r.substantiveSig}:${r.substantiveAt}:${r.boundResourcesJson}`).sort().join('|');
    const buildFingerprint = (ledgerSig: string) => [cursorSig, ownedSig, fileSig, cellSig, termSig, consoleSig, harnessSig, pathSig, notesSig, personSig, opsSig, ledgerSig, String(notesText.length), notesText].join('\0');
    const fingerprint = buildFingerprint(ledgerSigOf());

    if (entry.hot && entry.projection && entry.fingerprint === fingerprint && !store.rebuiltOnOpen) {
      return { hot: entry.hot, projection: entry.projection, store, l2Hit: true };
    }
    store.rebuiltOnOpen = false;

    // 4. Parse R & Python script ASTs (cached by content SHA-256 in SQLite)
    const scriptAst = new Map<string, ScriptAstSummary>();
    for (const wf of walkedFiles) {
      if (detectScriptLanguage(wf.path)) {
        const parsed = await parseProjectScriptFile(wf.absPath, wf.path, project, store);
        if (parsed && (parsed.staticReads.length || parsed.staticWrites.length)) {
          scriptAst.set(wf.path, { staticReads: parsed.staticReads, staticWrites: parsed.staticWrites });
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
        nativeTurns.push(JSON.parse(row.turnJson) as GraphTurn);
      } catch { /* skip malformed cached row */ }
    }

    const baseTurns = [...ownedTurns, ...nativeTurns, ...harnessTurns];
    const principalName = (p: string) => p === 'browser:local' ? 'You' : p === 'operator' ? 'Operator' : (agentLabels[p] ?? p.replace(/^agent:/, 'Agent '));
    const notebookTurns = notebookWork(rawCells as any, nbNames, {
      includeExternal: true,
      existingTurns: baseTurns,
      owners: termOwners,
      principalName,
    });
    const mergedWithTerminal = consoleCommandWork(
      terminalWork(
        [...baseTurns, ...notebookTurns],
        terminalCommands,
        termOwners,
        principalName,
        nowMs,
      ),
      consoleCommands,
      termOwners,
      principalName,
      nowMs,
    );

    const graphFiles: GraphFile[] = walkedFiles.map(({ absPath: _abs, ...gf }) => gf);
    const cellFiles: KernelCellFiles[] = rawCells.map((c: any) => ({
      cellId: c.cellId,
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
      const sig = `${wf.bytes}:${wf.modifiedAt ?? ''}`;
      diskSigMap.set(wf.path, sig);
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
      // Compute bounded content SHA-256 on demand for files mentioned in project-notes.md
      // so claim freshness survives cache rebuilds and ignores mtime-only touches.
      const baseName = path.basename(wf.path);
      if (notesText && wf.path !== projectNotesPath && wf.bytes <= MAX_CLAIM_HASH_BYTES && (notesText.includes(wf.path) || notesText.includes(baseName))) {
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

    const reconciled = reconcileNotesLedger({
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
      store: entry.ledger,
      now: nowMs,
    });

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

    const postFingerprint = buildFingerprint(ledgerSigOf());
    const claimsRevisionSig = finalLayers.claims
      .map(c => `${c.id}:${c.substantiveAt ?? ''}:${(c.trace?.files ?? []).map(f => `${f.path}=${f.later || 'ok'}`).join(',')}`)
      .join('|');
    const projectName = project.name ?? path.basename(project.root);
    const notesTotalLines = notesText ? notesText.replace(/\r\n/g, '\n').split('\n').length : 0;
    const hot = new HotWorkGraph(
      project.id,
      projectName,
      finalLayers,
      `${postFingerprint}\0${claimsRevisionSig}`,
      {
        root: project.root,
        workspace: project.workspace,
        sources: project.sources,
      },
      {
        openNotes,
        notesTotalLines,
        pendingOperations,
        tableProfiles,
        workbookProfiles,
        scriptAst,
        diskModifiedMs: diskModifiedMap,
        personPerspective,
        filesTruncated: walk.filesTruncated,
        truncatedDirs: walk.truncatedDirs,
      },
    );
    const projection: ProjectGraphProjection = {
      revision: hot.revision,
      turns: mergedWithTerminal,
      files: graphFiles,
      cells: cellFiles,
      scriptAst: Object.fromEntries(scriptAst.entries()),
      notesText,
      notesModifiedAt,
      claims: finalLayers.claims.map(c => hot.claimSummary(c)),
      perspective: hot.perspective,
      agentDigest: hot.formatDigest(400, openNotes),
      ...(walk.filesTruncated ? { filesTruncated: true, truncatedDirs: walk.truncatedDirs } : {}),
    };

    entry.hot = hot;
    entry.projection = projection;
    entry.fingerprint = postFingerprint;
    return { hot, projection, store, l2Hit: false };
  }

  async read(
    project: GraphProjectRef,
    input: GraphReadInput = {},
    ports: LiveProjectPorts = {},
  ): Promise<Record<string, unknown>> {
    const { hot, store } = await this.syncProject(project, ports);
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
    return hot.read(input, (q, lim) => store.searchColdTurns(q, lim), coldNote);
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
    maxTokens = 350,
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
  }> {
    const { hot } = await this.syncProject(project, ports);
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
    const text = hot.formatDigest(maxTokens, openNotes, preseededRefs);
    const { estimateTokens } = await import('./hot-graph.js');
    return {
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
