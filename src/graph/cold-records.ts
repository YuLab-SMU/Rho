import { confined, Fault, fileMetadata } from '@rho-workspace/plugin-contracts';
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';

import { sessionProducer } from '../session-identity.js';
import { workAgent } from '../external-work.js';
import type { GraphConversation } from './graph-inputs.js';
import type { PendingManagedOperation, TableTransitionSummary } from './graph-read-types.js';
import type { extractTargetedRowChanges } from './table-profile.js';
import {
  isSupportedTabularPath,
  TABLE_PROFILE_LIMITS,
  type TableTransitionTargetSpec,
} from './table-profile-core.js';

export type { TableTransitionSummary };

export const DEFAULT_COLD_SNAPSHOT_MAX_BYTES = TABLE_PROFILE_LIMITS.maxCsvScanBytes;

export type RetainedSnapshotRef =
  | string
  | { id?: string | null; version?: string | null; sha256?: string | null; storage?: string | null };

export interface ReadRetainedSnapshotOptions {
  maxBytes?: number;
  allowTruncatedPrefix?: boolean;
}

export type RetainedSnapshotBytesResult =
  | {
      ok: true;
      bytes: Uint8Array;
      truncated: boolean;
      byteLength: number;
      resourceId?: string;
      version?: string;
      sha256?: string;
    }
  | {
      ok: false;
      reason: 'not-found' | 'exceeds-budget' | 'unreadable' | 'unsafe-path';
    };

export interface ColdBoundResourceHint {
  kept?: { resource?: { id?: string | null; version?: string | null } | null } | null;
  resource?: { id?: string | null; version?: string | null } | null;
  sha256?: string | null;
  version?: string | null;
  storage?: string | null;
}

export interface ColdClaimTransitionInput {
  id: string;
  paths?: readonly string[];
  citedPaths?: readonly string[];
  checkedTargets?: ReadonlyArray<{
    path: string | null;
    keyColumn?: string;
    keyValue?: string;
    fields?: readonly string[];
  }>;
  trace?: {
    files?: ReadonlyArray<{
      path: string;
      kept?: { resource?: { id: string; version: string } } | null;
      boundSha256?: string | null;
      currentSha256?: string | null;
      later?: false | 'kept' | 'written' | 'unverified';
    }>;
  };
  staleFiles?: ReadonlyArray<{
    path: string;
    reason?: string;
    boundResourceUri?: string | null;
    latestResourceUri?: string | null;
  }>;
  fileVersions?: ReadonlyArray<{
    path: string;
    boundSha256: string | null;
    currentSha256: string | null;
  }>;
  boundResources?: Readonly<Record<string, ColdBoundResourceHint | null | undefined>>;
}

export interface ColdCurrentTableHint {
  absPath?: string;
  bytes?: Uint8Array | string;
  truncated?: boolean;
  sha256?: string | null;
  entityKey?: string | readonly string[];
  delimiter?: ',' | '\t' | ';';
}

export interface BuildClaimTableTransitionsOptions {
  projectRoot: string;
  claims: readonly ColdClaimTransitionInput[];
  currentTables?: ReadonlyMap<string, ColdCurrentTableHint> | Readonly<Record<string, ColdCurrentTableHint>>;
  resolveCurrentPath?: (relPath: string) => Promise<string | null>;
  maxBytes?: number;
  maxColumnHighlights?: number;
  maxTargetedRowChanges?: number;
  includeUnchanged?: boolean;
}

const HEX_SHA256_RE = /^[a-f0-9]{64}$/;
const RESOURCE_URI_RE = /^rho:\/\/resources\/([a-f0-9]{64})\/versions\/([a-f0-9]{64})$/;
const MAX_RESOURCES_INDEX_BYTES = 2 * 1024 * 1024;
const MAX_RESTORED_SCAN_DIRS = 256;
const OPEN_NOFOLLOW_FLAGS = fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0);

function isHexSha256(value: unknown): value is string {
  return typeof value === 'string' && HEX_SHA256_RE.test(value);
}

function isSafeRhoRelativePath(relPath: string): boolean {
  if (!relPath || path.isAbsolute(relPath) || relPath.includes('\0') || relPath.includes('\\')) return false;
  const parts = relPath.split('/').filter(Boolean);
  if (parts[0] !== '.rho' || parts.length < 2) return false;
  return !parts.some(seg => seg === '..' || seg === '.');
}

function parseResourceUri(uri: string | null | undefined): { id: string; version: string } | null {
  if (!uri) return null;
  const m = RESOURCE_URI_RE.exec(uri);
  return m ? { id: m[1]!, version: m[2]! } : null;
}

async function readUpTo(handle: fs.FileHandle, buf: Buffer, target: number): Promise<number> {
  let offset = 0;
  while (offset < target) {
    const { bytesRead } = await handle.read(buf, offset, target - offset, offset);
    if (bytesRead <= 0) break;
    offset += bytesRead;
  }
  return offset;
}

async function readBoundedRegularFile(
  absPath: string,
  maxBytes: number,
  options: { allowTruncatedPrefix: boolean; expectedSha256?: string },
): Promise<
  | { ok: true; bytes: Uint8Array; truncated: boolean; byteLength: number; sha256?: string }
  | { ok: false; reason: 'not-found' | 'exceeds-budget' | 'unreadable' | 'unsafe-path' }
> {
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return { ok: false, reason: 'exceeds-budget' };
  let handle: fs.FileHandle | null = null;
  try {
    handle = await fs.open(absPath, OPEN_NOFOLLOW_FLAGS);
    const st = await handle.stat();
    if (!st.isFile()) return { ok: false, reason: 'unreadable' };
    if (st.size > maxBytes) {
      if (!options.allowTruncatedPrefix) return { ok: false, reason: 'exceeds-budget' };
      const buf = Buffer.allocUnsafe(maxBytes);
      const n = await readUpTo(handle, buf, maxBytes);
      return {
        ok: true,
        bytes: buf.subarray(0, n),
        truncated: true,
        byteLength: st.size,
        ...(options.expectedSha256 ? { sha256: options.expectedSha256 } : {}),
      };
    }
    const buf = Buffer.allocUnsafe(st.size);
    const n = await readUpTo(handle, buf, st.size);
    const actual = buf.subarray(0, n);
    const actualSha = createHash('sha256').update(actual).digest('hex');
    if (options.expectedSha256 && actualSha !== options.expectedSha256) {
      return { ok: false, reason: 'unreadable' };
    }
    return { ok: true, bytes: actual, truncated: false, byteLength: actual.byteLength, sha256: actualSha };
  } catch (err: any) {
    if (err?.code === 'ENOENT') return { ok: false, reason: 'not-found' };
    if (err?.code === 'ELOOP') return { ok: false, reason: 'unsafe-path' };
    return { ok: false, reason: 'unreadable' };
  } finally {
    await handle?.close().catch(() => {});
  }
}

interface NormalizedSnapshotQuery {
  ok: true;
  resourceId?: string;
  version?: string;
  sha256?: string;
  storage?: string;
}

function normalizeSnapshotRef(refOrSha: RetainedSnapshotRef): NormalizedSnapshotQuery | { ok: false; reason: 'not-found' | 'unsafe-path' } {
  if (typeof refOrSha === 'string') {
    const trimmed = refOrSha.trim();
    if (!trimmed) return { ok: false, reason: 'not-found' };
    if (isHexSha256(trimmed)) return { ok: true, version: trimmed, sha256: trimmed };
    const uri = parseResourceUri(trimmed);
    if (uri) return { ok: true, resourceId: uri.id, version: uri.version, sha256: uri.version };
    if (isSafeRhoRelativePath(trimmed)) return { ok: true, storage: trimmed };
    return { ok: false, reason: 'unsafe-path' };
  }

  const rawId = refOrSha.id?.trim() || undefined;
  const rawVer = refOrSha.version?.trim() || undefined;
  const rawSha = refOrSha.sha256?.trim() || undefined;
  const rawStorage = refOrSha.storage?.trim() || undefined;

  if (rawId && !isHexSha256(rawId)) return { ok: false, reason: 'unsafe-path' };
  if (rawVer && !isHexSha256(rawVer)) return { ok: false, reason: 'unsafe-path' };
  if (rawSha && !isHexSha256(rawSha)) return { ok: false, reason: 'unsafe-path' };
  if (rawStorage && !isSafeRhoRelativePath(rawStorage)) return { ok: false, reason: 'unsafe-path' };

  const sha = rawSha ?? rawVer;
  if (!rawId && !sha && !rawStorage) return { ok: false, reason: 'not-found' };
  return {
    ok: true,
    ...(rawId ? { resourceId: rawId } : {}),
    ...(rawVer ?? sha ? { version: rawVer ?? sha } : {}),
    ...(sha ? { sha256: sha } : {}),
    ...(rawStorage ? { storage: rawStorage } : {}),
  };
}

interface StoredResourceEntry {
  id?: string;
  version?: string;
  storage?: string;
}

async function readColdResourceCatalog(resolvedRoot: string): Promise<StoredResourceEntry[]> {
  try {
    const file = await confined(resolvedRoot, '.rho/plugins/resources.json');
    const res = await readBoundedRegularFile(file, MAX_RESOURCES_INDEX_BYTES, { allowTruncatedPrefix: false });
    if (!res.ok) return [];
    const parsed = JSON.parse(Buffer.from(res.bytes).toString('utf8'));
    return Array.isArray(parsed) ? (parsed as StoredResourceEntry[]) : [];
  } catch {
    return [];
  }
}

async function findRestoredStorageBySha(resolvedRoot: string, sha: string): Promise<{ relPath: string; resourceId: string } | null> {
  try {
    const restoredDir = await confined(resolvedRoot, '.rho/plugins/restored');
    const entries = await fs.readdir(restoredDir, { withFileTypes: true });
    let checked = 0;
    for (const ent of entries) {
      if (checked >= MAX_RESTORED_SCAN_DIRS) break;
      if (ent.isSymbolicLink() || !ent.isDirectory() || !isHexSha256(ent.name)) continue;
      checked++;
      const rel = `.rho/plugins/restored/${ent.name}/${sha}`;
      try {
        const file = await confined(resolvedRoot, rel);
        const st = await fs.lstat(file);
        if (st.isFile() && !st.isSymbolicLink()) return { relPath: rel, resourceId: ent.name };
      } catch { /* try next */ }
    }
  } catch { /* directory absent or unreadable */ }
  return null;
}

/**
 * Pure cold, read-only, bounded extraction of retained historical snapshot bytes
 * strictly confined inside `.rho/`. Never creates directories, writes files,
 * initializes writable stores, or follows symlinks.
 */
export async function readRetainedSnapshotBytesCold(
  projectRoot: string,
  refOrSha: RetainedSnapshotRef,
  options: ReadRetainedSnapshotOptions = {},
): Promise<RetainedSnapshotBytesResult> {
  const maxBytes = options.maxBytes ?? DEFAULT_COLD_SNAPSHOT_MAX_BYTES;
  if (!Number.isFinite(maxBytes) || maxBytes <= 0) return { ok: false, reason: 'exceeds-budget' };
  const allowTruncatedPrefix = options.allowTruncatedPrefix ?? true;

  const query = normalizeSnapshotRef(refOrSha);
  if (!query.ok) return query;

  const resolvedRoot = await fs.realpath(projectRoot).catch(() => path.resolve(projectRoot));
  const candidates: Array<{ rel: string; resourceId?: string }> = [];
  const addCandidate = (rel: string, resourceId?: string) => {
    if (!candidates.some(c => c.rel === rel)) candidates.push({ rel, resourceId });
  };

  if (query.storage) addCandidate(query.storage, query.resourceId);
  if (query.resourceId && query.sha256) {
    addCandidate(`.rho/plugins/restored/${query.resourceId}/${query.sha256}`, query.resourceId);
    addCandidate(`.rho/plugins/snapshots/${query.sha256}`, query.resourceId);
    addCandidate(`.rho/plugins/snapshots/${query.resourceId}/${query.sha256}`, query.resourceId);
    addCandidate(`.rho/plugins/files/blobs/${query.sha256}`, query.resourceId);
  } else if (query.sha256) {
    addCandidate(`.rho/plugins/snapshots/${query.sha256}`);
    addCandidate(`.rho/plugins/files/blobs/${query.sha256}`);
  }

  let sawUnsafe = false;
  let sawUnreadable = false;
  let sawBudget = false;

  const tryCandidate = async (rel: string, resourceId?: string): Promise<RetainedSnapshotBytesResult | null> => {
    if (!isSafeRhoRelativePath(rel)) {
      sawUnsafe = true;
      return null;
    }
    let abs: string;
    try {
      abs = await confined(resolvedRoot, rel);
    } catch (err: any) {
      if (err instanceof Fault && err.kind === 'scope') sawUnsafe = true;
      else if (err?.code !== 'ENOENT') sawUnreadable = true;
      return null;
    }
    const read = await readBoundedRegularFile(abs, maxBytes, {
      allowTruncatedPrefix,
      expectedSha256: query.sha256,
    });
    if (read.ok) {
      return {
        ok: true,
        bytes: read.bytes,
        truncated: read.truncated,
        byteLength: read.byteLength,
        ...(resourceId ?? query.resourceId ? { resourceId: resourceId ?? query.resourceId } : {}),
        ...(query.version ? { version: query.version } : {}),
        ...(read.sha256 ?? query.sha256 ? { sha256: read.sha256 ?? query.sha256 } : {}),
      };
    }
    if (read.reason === 'unsafe-path') sawUnsafe = true;
    else if (read.reason === 'exceeds-budget') sawBudget = true;
    else if (read.reason === 'unreadable') sawUnreadable = true;
    return null;
  };

  for (const cand of candidates) {
    const hit = await tryCandidate(cand.rel, cand.resourceId);
    if (hit) return hit;
  }

  // Fallback 1: check `.rho/plugins/resources.json` read-only for matching resource storage paths.
  if (query.resourceId || query.sha256) {
    const catalog = await readColdResourceCatalog(resolvedRoot);
    for (const row of catalog) {
      if (typeof row?.storage !== 'string') continue;
      const matchesId = Boolean(query.resourceId && row.id === query.resourceId);
      const matchesSha = Boolean(query.sha256 && row.version === query.sha256);
      if (query.resourceId && query.sha256 ? !(matchesId && matchesSha) : !(matchesId || matchesSha)) continue;
      if (!isSafeRhoRelativePath(row.storage)) {
        sawUnsafe = true;
        continue;
      }
      const hit = await tryCandidate(row.storage, isHexSha256(row.id) ? row.id : query.resourceId);
      if (hit) return hit;
    }
  }

  // Fallback 2: when only sha256 was provided, scan `.rho/plugins/restored/<id>/<sha>` (bounded, symlink-safe).
  if (!query.resourceId && query.sha256) {
    const found = await findRestoredStorageBySha(resolvedRoot, query.sha256);
    if (found) {
      const hit = await tryCandidate(found.relPath, found.resourceId);
      if (hit) return hit;
    }
  }

  if (sawUnsafe) return { ok: false, reason: 'unsafe-path' };
  if (sawBudget) return { ok: false, reason: 'exceeds-budget' };
  if (sawUnreadable) return { ok: false, reason: 'unreadable' };
  return { ok: false, reason: 'not-found' };
}

function unavailableMessage(reason: 'not-found' | 'exceeds-budget' | 'unreadable' | 'unsafe-path'): string {
  if (reason === 'not-found') return 'Retained historical snapshot is missing or was evicted from storage.';
  if (reason === 'exceeds-budget') return 'Retained historical snapshot exceeds the cold-read byte budget.';
  if (reason === 'unsafe-path') return 'Retained historical snapshot path failed containment checks.';
  return 'Retained historical snapshot could not be read or failed integrity verification.';
}

function getCurrentTableHint(
  tables: BuildClaimTableTransitionsOptions['currentTables'],
  relPath: string,
): ColdCurrentTableHint | undefined {
  if (!tables) return undefined;
  return tables instanceof Map
    ? tables.get(relPath)
    : (tables as Readonly<Record<string, ColdCurrentTableHint>>)[relPath];
}

function collectClaimTablePaths(claim: ColdClaimTransitionInput): string[] {
  const seen = new Set<string>();
  const add = (p: string | null | undefined) => {
    if (p && isSupportedTabularPath(p)) seen.add(p);
  };
  for (const p of claim.citedPaths ?? []) add(p);
  for (const ct of claim.checkedTargets ?? []) add(ct.path);
  for (const tf of claim.trace?.files ?? []) add(tf.path);
  for (const sf of claim.staleFiles ?? []) add(sf.path);
  for (const fv of claim.fileVersions ?? []) add(fv.path);
  for (const p of Object.keys(claim.boundResources ?? {})) add(p);
  if (!claim.citedPaths) {
    for (const p of claim.paths ?? []) add(p);
  }
  return [...seen];
}

function resolveClaimBinding(claim: ColdClaimTransitionInput, tablePath: string) {
  const tf = claim.trace?.files?.find(f => f.path === tablePath);
  const br = claim.boundResources?.[tablePath] ?? undefined;
  const sf = claim.staleFiles?.find(f => f.path === tablePath);
  const fv = claim.fileVersions?.find(f => f.path === tablePath);
  const parsedUri = parseResourceUri(sf?.boundResourceUri);

  const resourceId = tf?.kept?.resource?.id
    ?? br?.kept?.resource?.id
    ?? br?.resource?.id
    ?? parsedUri?.id
    ?? undefined;
  const boundVersion = tf?.kept?.resource?.version
    ?? br?.kept?.resource?.version
    ?? br?.resource?.version
    ?? br?.version
    ?? parsedUri?.version
    ?? undefined;
  const boundSha256 = tf?.boundSha256
    ?? br?.sha256
    ?? fv?.boundSha256
    ?? (isHexSha256(boundVersion) ? boundVersion : undefined)
    ?? undefined;
  const storage = br?.storage ?? undefined;
  const currentSha256Hint = tf?.currentSha256 ?? fv?.currentSha256 ?? undefined;
  const markedStale = Boolean(tf?.later || sf);

  return { resourceId, boundVersion, boundSha256, storage, currentSha256Hint, markedStale };
}

function extractTargetsForTable(claim: ColdClaimTransitionInput, tablePath: string): TableTransitionTargetSpec[] {
  const byScope = new Map<string, { keyColumn?: string; rowKeys: string[]; columns: string[] }>();
  for (const ct of claim.checkedTargets ?? []) {
    if ((ct.path !== null && ct.path !== tablePath) || !ct.keyValue) continue;
    const cols: string[] = [];
    for (const f of ct.fields ?? []) {
      if (f && !f.startsWith('@') && !cols.includes(f)) cols.push(f);
    }
    const bucketKey = `${ct.keyColumn ?? ''}\0${cols.join('\u001f')}`;
    let bucket = byScope.get(bucketKey);
    if (!bucket) {
      bucket = { ...(ct.keyColumn ? { keyColumn: ct.keyColumn } : {}), rowKeys: [], columns: cols };
      byScope.set(bucketKey, bucket);
    }
    if (!bucket.rowKeys.includes(ct.keyValue)) bucket.rowKeys.push(ct.keyValue);
  }
  return [...byScope.values()];
}

/**
 * Pure cold, read-only, deduplicated two-version table transition builder across claims.
 * Automatically computes `TableTransitionSummary` for any cited/bound CSV/TSV/TAB whose
 * bound historical digest differs from the current file — even with ZERO `[check]` assertions —
 * caching per `(path, boundKey, currentSha256)` within the call.
 */
export async function buildClaimTableTransitionsCold(
  options: BuildClaimTableTransitionsOptions,
): Promise<Map<string, TableTransitionSummary[]>> {
  const maxBytes = options.maxBytes ?? DEFAULT_COLD_SNAPSHOT_MAX_BYTES;
  const resolvedRoot = await fs.realpath(options.projectRoot).catch(() => path.resolve(options.projectRoot));
  const result = new Map<string, TableTransitionSummary[]>();

  type CurrentRead =
    | { ok: true; bytes: Uint8Array; truncated: boolean; sha256?: string; hint?: ColdCurrentTableHint }
    | { ok: false; reason: string };

  const currentCache = new Map<string, Promise<CurrentRead>>();
  const snapshotCache = new Map<string, Promise<RetainedSnapshotBytesResult>>();
  const baseDiffCache = new Map<string, TableTransitionSummary>();
  const targetedCache = new Map<string, ReturnType<typeof extractTargetedRowChanges>>();

  const readCurrentTable = (relPath: string): Promise<CurrentRead> => {
    let cached = currentCache.get(relPath);
    if (cached) return cached;
    cached = (async (): Promise<CurrentRead> => {
      const hint = getCurrentTableHint(options.currentTables, relPath);
      if (hint?.bytes !== undefined) {
        const bytes = typeof hint.bytes === 'string' ? Buffer.from(hint.bytes, 'utf8') : hint.bytes;
        const truncated = Boolean(hint.truncated) || bytes.byteLength > maxBytes;
        const sha256 = hint.sha256 ?? (!truncated ? createHash('sha256').update(bytes).digest('hex') : undefined);
        return { ok: true, bytes: truncated ? bytes.subarray(0, maxBytes) : bytes, truncated, sha256, hint };
      }
      let abs: string | null = hint?.absPath ?? null;
      if (!abs) {
        if (options.resolveCurrentPath) abs = await options.resolveCurrentPath(relPath).catch(() => null);
        else abs = await confined(resolvedRoot, relPath).catch(() => null);
      }
      if (!abs) return { ok: false, reason: 'Current table file is missing or outside project containment.' };
      const read = await readBoundedRegularFile(abs, maxBytes, { allowTruncatedPrefix: true });
      if (!read.ok) return { ok: false, reason: `Current table file could not be read (${read.reason}).` };
      return { ok: true, bytes: read.bytes, truncated: read.truncated, sha256: hint?.sha256 ?? read.sha256, hint };
    })();
    currentCache.set(relPath, cached);
    return cached;
  };

  const readSnapshotCached = (key: string, ref: RetainedSnapshotRef): Promise<RetainedSnapshotBytesResult> => {
    let cached = snapshotCache.get(key);
    if (!cached) {
      cached = readRetainedSnapshotBytesCold(resolvedRoot, ref, { maxBytes, allowTruncatedPrefix: true });
      snapshotCache.set(key, cached);
    }
    return cached;
  };

  for (const claim of options.claims) {
    const tablePaths = collectClaimTablePaths(claim);
    const claimTransitions: TableTransitionSummary[] = [];

    for (const tablePath of tablePaths) {
      const binding = resolveClaimBinding(claim, tablePath);
      const hasBoundRef = Boolean(binding.resourceId || binding.boundVersion || binding.boundSha256 || binding.storage);
      if (!hasBoundRef && !binding.markedStale) continue;

      const current = await readCurrentTable(tablePath);
      const currentSha = current.ok ? (current.sha256 ?? binding.currentSha256Hint) : binding.currentSha256Hint;
      const boundSha = binding.boundSha256;

      if (boundSha && currentSha && boundSha === currentSha && !binding.markedStale) {
        if (options.includeUnchanged) {
          claimTransitions.push({
            path: tablePath,
            status: 'unchanged',
            ...(binding.boundVersion ? { boundVersion: binding.boundVersion } : {}),
            currentVersion: currentSha,
            boundSha256: boundSha,
            currentSha256: currentSha,
            exact: current.ok ? !current.truncated : false,
            addedColumns: [],
            removedColumns: [],
            columnChanges: [],
            summaryLine: 'Table bytes unchanged.',
          });
        }
        continue;
      }

      if (!current.ok) {
        claimTransitions.push({
          path: tablePath,
          status: 'current-unavailable',
          unavailableReason: current.reason,
          ...(binding.boundVersion ? { boundVersion: binding.boundVersion } : {}),
          ...(boundSha ? { boundSha256: boundSha } : {}),
          exact: false,
          addedColumns: [],
          removedColumns: [],
          columnChanges: [],
          summaryLine: 'Current table unavailable; table transition could not be computed.',
        });
        continue;
      }

      if (!hasBoundRef) {
        claimTransitions.push({
          path: tablePath,
          status: 'historical-snapshot-unavailable',
          historicalSnapshotUnavailable: true,
          unavailableReason: 'No historical snapshot reference was recorded for this claim.',
          ...(currentSha ? { currentVersion: currentSha, currentSha256: currentSha } : {}),
          exact: false,
          addedColumns: [],
          removedColumns: [],
          columnChanges: [],
          summaryLine: 'Historical snapshot unavailable; table transition could not be computed.',
        });
        continue;
      }

      const boundKey = `${binding.resourceId ?? ''}|${binding.boundVersion ?? ''}|${boundSha ?? ''}|${binding.storage ?? ''}`;
      const snap = await readSnapshotCached(boundKey, {
        id: binding.resourceId,
        version: binding.boundVersion,
        sha256: boundSha,
        storage: binding.storage,
      });

      if (!snap.ok) {
        claimTransitions.push({
          path: tablePath,
          status: 'historical-snapshot-unavailable',
          historicalSnapshotUnavailable: true,
          unavailableReason: unavailableMessage(snap.reason),
          ...(binding.boundVersion ? { boundVersion: binding.boundVersion } : {}),
          ...(currentSha ? { currentVersion: currentSha, currentSha256: currentSha } : {}),
          ...(boundSha ? { boundSha256: boundSha } : {}),
          exact: false,
          addedColumns: [],
          removedColumns: [],
          columnChanges: [],
          summaryLine: `Historical snapshot unavailable (${snap.reason}); table transition could not be computed.`,
        });
        continue;
      }

      const { computeTableTransitionSummary, extractTargetedRowChanges } = await import('./table-profile.js');
      const currentCacheKey = currentSha ?? `trunc:${current.bytes.byteLength}`;
      const diffCacheKey = `${tablePath}\0${boundKey}\0${currentCacheKey}`;
      let baseSummary = baseDiffCache.get(diffCacheKey);
      if (!baseSummary) {
        baseSummary = computeTableTransitionSummary(snap.bytes, current.bytes, {
          path: tablePath,
          boundVersion: binding.boundVersion ?? snap.version,
          currentVersion: currentSha,
          boundSha256: boundSha ?? snap.sha256,
          currentSha256: currentSha,
          entityKey: current.hint?.entityKey,
          delimiter: current.hint?.delimiter,
          oldBytesTruncated: snap.truncated,
          newBytesTruncated: current.truncated,
          limits: { maxBytes },
          maxColumnHighlights: options.maxColumnHighlights,
        });
        baseDiffCache.set(diffCacheKey, baseSummary);
      }

      if (baseSummary.status === 'unchanged' && !options.includeUnchanged && !binding.markedStale) {
        continue;
      }

      const targets = extractTargetsForTable(claim, tablePath);
      if (targets.length > 0 && baseSummary.status === 'computed' && !baseSummary.oldTruncated && !baseSummary.newTruncated) {
        const targetKey = `${diffCacheKey}\0${JSON.stringify(targets)}`;
        let targeted = targetedCache.get(targetKey);
        if (!targeted) {
          targeted = extractTargetedRowChanges(snap.bytes, current.bytes, targets, {
            path: tablePath,
            defaultKeyColumn: baseSummary.keyColumn,
            delimiter: current.hint?.delimiter,
            limits: { maxBytes },
            maxTargetedRowChanges: options.maxTargetedRowChanges,
          });
          targetedCache.set(targetKey, targeted);
        }
        claimTransitions.push(
          targeted.changes.length > 0
            ? {
                ...baseSummary,
                targetedRowChanges: targeted.changes,
                ...(targeted.truncated ? { targetedRowChangesTruncated: true } : {}),
              }
            : { ...baseSummary },
        );
      } else {
        claimTransitions.push({ ...baseSummary });
      }
    }

    if (claimTransitions.length > 0) result.set(claim.id, claimTransitions);
  }

  return result;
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

export async function statColdRhoConversations(projectRoot: string, directory = '.rho/rho'): Promise<{ names: string[]; sig: string }> {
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

export async function readColdRhoConversations(projectRoot: string, names: string[], directory = '.rho/rho'): Promise<GraphConversation[]> {
  const convDir = path.join(projectRoot, directory, 'conversations');
  const out: GraphConversation[] = [];
  for (const name of names) {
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
