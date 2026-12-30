import { createHash } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { atomicJson } from '@rho-workspace/plugin-contracts';

const GRANT_BASELINES_REL = path.join('.rho', 'cache', 'grant-baselines.json');
const SKIP_DIRS = new Set(['.rho', '.git', 'node_modules', '__pycache__', '.venv', 'venv', '.cache', '.worktrees']);
const REVIEW_INDEX_NAMES = new Set(['REVIEW-INDEX.md', '交接索引.md']);

export const GRANT_BASELINE_LIMITS = {
  maxFiles: 1024,
  maxScanEntries: 2048,
  maxDepth: 3,
  maxFileBytes: 4 * 1024 * 1024,
  maxGrants: 32,
  maxBudgetMs: 250,
} as const;

interface FileDigestMeta {
  sha: string;
  mtimeMs: number;
}

interface GrantBaselineRecord {
  principalId: string;
  grantedAt: string;
  grantedAtMs: number;
  before: Record<string, string>;
  beforeTruncated?: boolean;
  frozenAfter?: Record<string, string>;
  frozenAtMs?: number;
}

interface GrantBaselineFile {
  schema: 1;
  grants: GrantBaselineRecord[];
}

export async function snapshotWorkspaceDigestsWithMeta(projectRoot: string): Promise<{
  digests: Record<string, string>;
  meta: Record<string, FileDigestMeta>;
  truncated: boolean;
}> {
  const startedAt = Date.now();
  const digests: Record<string, string> = {};
  const meta: Record<string, FileDigestMeta> = {};
  let visited = 0;
  let hashed = 0;
  let truncated = false;

  const walk = async (dir: string, prefix: string, depth: number): Promise<void> => {
    if (depth > GRANT_BASELINE_LIMITS.maxDepth) {
      truncated = true;
      return;
    }
    if (visited >= GRANT_BASELINE_LIMITS.maxScanEntries || hashed >= GRANT_BASELINE_LIMITS.maxFiles || Date.now() - startedAt > GRANT_BASELINE_LIMITS.maxBudgetMs) {
      truncated = true;
      return;
    }
    const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (visited >= GRANT_BASELINE_LIMITS.maxScanEntries || hashed >= GRANT_BASELINE_LIMITS.maxFiles || Date.now() - startedAt > GRANT_BASELINE_LIMITS.maxBudgetMs) {
        truncated = true;
        return;
      }
      visited++;
      if (entry.name.startsWith('.') || SKIP_DIRS.has(entry.name)) continue;
      if (entry.isSymbolicLink()) continue;
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(full, rel, depth + 1);
      } else if (entry.isFile()) {
        const st = await fs.stat(full).catch(() => null);
        if (!st || st.size > GRANT_BASELINE_LIMITS.maxFileBytes) continue;
        const bytes = await fs.readFile(full).catch(() => null);
        if (!bytes) continue;
        const sha = createHash('sha256').update(bytes).digest('hex');
        digests[rel] = sha;
        meta[rel] = { sha, mtimeMs: st.mtimeMs };
        hashed++;
      }
    }
  };

  await walk(projectRoot, '', 0);
  return { digests, meta, truncated };
}

export async function snapshotWorkspaceDigests(projectRoot: string): Promise<Record<string, string>> {
  return (await snapshotWorkspaceDigestsWithMeta(projectRoot)).digests;
}

async function readBaselineStore(filePath: string): Promise<GrantBaselineFile> {
  try {
    const raw = JSON.parse(await fs.readFile(filePath, 'utf8'));
    if (raw && raw.schema === 1 && Array.isArray(raw.grants)) return raw as GrantBaselineFile;
  } catch {}
  return { schema: 1, grants: [] };
}

/**
 * Record the pre-session workspace file digest map when an external Agent session is granted
 * access. Re-granting an existing principal preserves its original pre-grant baseline and
 * unfreezes `frozenAfter` so prior deliverables stay attributed while continuing work.
 * Other concurrent open grants remain unfrozen until their own session disconnects.
 */
export async function captureGrantBaseline(projectRoot: string, principalId: string): Promise<void> {
  try {
    const storePath = path.join(projectRoot, GRANT_BASELINES_REL);
    await fs.mkdir(path.dirname(storePath), { recursive: true });
    const store = await readBaselineStore(storePath);
    const existingIdx = store.grants.findIndex(g => g.principalId === principalId);
    if (existingIdx >= 0) {
      const existing = store.grants[existingIdx]!;
      const reopened: GrantBaselineRecord = {
        principalId: existing.principalId,
        grantedAt: existing.grantedAt,
        grantedAtMs: existing.grantedAtMs || Date.parse(existing.grantedAt) || Date.now(),
        before: existing.before,
        ...(existing.beforeTruncated ? { beforeTruncated: true } : {}),
      };
      const nextGrants = [...store.grants];
      nextGrants[existingIdx] = reopened;
      await atomicJson(storePath, { schema: 1, grants: nextGrants.slice(-GRANT_BASELINE_LIMITS.maxGrants) } satisfies GrantBaselineFile);
      return;
    }
    const { digests, truncated } = await snapshotWorkspaceDigestsWithMeta(projectRoot);
    const nowMs = Date.now();
    const nextGrants = [
      ...store.grants,
      {
        principalId,
        grantedAt: new Date(nowMs).toISOString(),
        grantedAtMs: nowMs,
        before: digests,
        ...(truncated ? { beforeTruncated: true } : {}),
      } satisfies GrantBaselineRecord,
    ].slice(-GRANT_BASELINE_LIMITS.maxGrants);
    await atomicJson(storePath, { schema: 1, grants: nextGrants } satisfies GrantBaselineFile);
  } catch {
    // Best-effort baseline capture; never block session provisioning.
  }
}

/**
 * Freeze a principal's post-session workspace digest snapshot upon MCP disconnect so later
 * human or sibling edits after the session closed are never misattributed to a finished probe.
 */
export async function freezeGrantBaseline(projectRoot: string, principalId: string): Promise<void> {
  try {
    const storePath = path.join(projectRoot, GRANT_BASELINES_REL);
    const store = await readBaselineStore(storePath);
    const idx = store.grants.findIndex(g => g.principalId === principalId);
    if (idx < 0) return;
    const { digests } = await snapshotWorkspaceDigestsWithMeta(projectRoot);
    const nextGrants = [...store.grants];
    nextGrants[idx] = {
      ...nextGrants[idx]!,
      frozenAfter: digests,
      frozenAtMs: Date.now(),
    };
    await atomicJson(storePath, { schema: 1, grants: nextGrants } satisfies GrantBaselineFile);
  } catch {}
}

export async function unfreezeGrantBaseline(projectRoot: string, principalId: string): Promise<void> {
  try {
    const storePath = path.join(projectRoot, GRANT_BASELINES_REL);
    const store = await readBaselineStore(storePath);
    const idx = store.grants.findIndex(g => g.principalId === principalId);
    if (idx < 0 || !store.grants[idx]?.frozenAfter) return;
    const nextGrants = [...store.grants];
    const { frozenAfter: _fa, frozenAtMs: _fm, ...rest } = nextGrants[idx]!;
    nextGrants[idx] = rest;
    await atomicJson(storePath, { schema: 1, grants: nextGrants } satisfies GrantBaselineFile);
  } catch {}
}

export async function readGrantBaselineDiffs(projectRoot: string): Promise<{
  existingFiles: Set<string>;
  changedByPrincipal: Map<string, string[]>;
}> {
  const { digests: current, meta: currentMeta } = await snapshotWorkspaceDigestsWithMeta(projectRoot).catch(() => ({
    digests: {} as Record<string, string>,
    meta: {} as Record<string, FileDigestMeta>,
    truncated: false,
  }));
  const existingFiles = new Set<string>(Object.keys(current));
  const changedByPrincipal = new Map<string, string[]>();
  const storePath = path.join(projectRoot, GRANT_BASELINES_REL);
  const store = await readBaselineStore(storePath);
  if (!store.grants.length) return { existingFiles, changedByPrincipal };

  // Track digests already settled by earlier frozen sessions so sequential runs do not re-claim them,
  // and detect ambiguous unattributed writes shared across multiple simultaneously open grants.
  const settledDigests = new Set<string>();
  const rawClaimsByPrincipal = new Map<string, Array<{ rel: string; sha: string }>>();
  const claimantsPerFileSha = new Map<string, string[]>();

  for (const g of store.grants) {
    const after = g.frozenAfter ?? current;
    const grantedAtMs = g.grantedAtMs || Date.parse(g.grantedAt) || 0;
    const claims: Array<{ rel: string; sha: string }> = [];
    for (const [rel, sha] of Object.entries(after)) {
      if (REVIEW_INDEX_NAMES.has(rel)) continue;
      if (g.before[rel] === sha) continue;
      const key = `${rel}\0${sha}`;
      if (settledDigests.has(key)) continue;
      if (g.beforeTruncated && !(rel in g.before)) {
        const mtimeMs = currentMeta[rel]?.mtimeMs ?? 0;
        if (mtimeMs > 0 && grantedAtMs > 0 && mtimeMs + 50 < grantedAtMs) continue;
      }
      claims.push({ rel, sha });
      const list = claimantsPerFileSha.get(key) ?? [];
      list.push(g.principalId);
      claimantsPerFileSha.set(key, list);
    }
    rawClaimsByPrincipal.set(g.principalId, claims);
    if (g.frozenAfter) {
      for (const c of claims) settledDigests.add(`${c.rel}\0${c.sha}`);
    }
  }

  // Non-Hiding Soundness: when 2+ overlapping open grants observe the exact same unattributed
  // disk write without an intermediate freeze, a shared path alone cannot identify which grant wrote it.
  for (const [principalId, claims] of rawClaimsByPrincipal.entries()) {
    const unambiguous = claims
      .filter(c => (claimantsPerFileSha.get(`${c.rel}\0${c.sha}`)?.length ?? 0) === 1)
      .map(c => c.rel)
      .sort();
    if (unambiguous.length > 0) {
      changedByPrincipal.set(principalId, unambiguous);
    }
  }
  return { existingFiles, changedByPrincipal };
}
