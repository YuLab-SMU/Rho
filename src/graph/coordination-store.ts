import { createHash, randomUUID } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { confined, requireThat } from '@rho-workspace/plugin-contracts';

export const COORDINATION_LIMITS = {
  maxReadBytes: 2 * 1024 * 1024,
  maxEvents: 2500,
  maxWriteBytes: 16 * 1024 * 1024,
  defaultLockTimeoutMs: 5000,
  staleLockMs: 30_000,
  lockPollMs: 18,
} as const;

export type HandoffSourceKind =
  | 'sticky-note'
  | 'conversation-continue'
  | 'conversation-send'
  | 'cli'
  | 'external';

export type HandoffStatus =
  | 'requested'
  | 'accepted'
  | 'busy_held'
  | 'offline'
  | 'claim_expired'
  | 'superseded'
  | 'failed';

export interface HandoffReceipt {
  kind: 'handoff';
  id: string;
  at: string;
  callerId: string;
  sourceKind: HandoffSourceKind;
  sourceRef: string;
  path?: string;
  targetSessionId?: string;
  targetConversationId?: string;
  targetAgent: string;
  status: HandoffStatus;
  heldBy?: string | null;
  reason?: string | null;
  reroutedToSessionId?: string | null;
  reroutedToConversationId?: string | null;
  reroutedToAgent?: string | null;
  noteText?: string | null;
}

export type WriteConflictReason =
  | 'stale_digest'
  | 'unsaved_buffer'
  | 'exists'
  | 'lock_timeout'
  | 'accepted';

export interface WriteReceipt {
  kind: 'write-conflict' | 'write-accepted';
  id: string;
  at: string;
  path: string;
  principalId: string;
  sessionId?: string | null;
  agent?: string | null;
  changeId?: string | null;
  mode?: 'replace' | 'append' | 'document-save';
  expectedDigest: string | null;
  actualDigest: string | null;
  newDigest?: string | null;
  lastWriter?: string | null;
  reason: WriteConflictReason;
  bytes?: number;
}

export type CoordinationEvent = HandoffReceipt | WriteReceipt;

export interface ContestedFileSignal {
  path: string;
  sessions: number;
  writes: number;
  conflicts: number;
  latestDigest: string | null;
  lastWriter: string | null;
  lastAt: string | null;
}

export type GraphLensKind = 'swimlane' | 'lineage' | 'hotspot';

export interface SceneSignals {
  sessionCount: number;
  concurrentOverlapMs: number;
  overlapRatio: number;
  touchedFiles: number;
  contestedFiles: ContestedFileSignal[];
  writeConflicts: number;
  acceptedCasWrites: number;
  blockedHandoffs: number;
  reroutedHandoffs: number;
  claimCount: number;
  staleClaimCount: number;
  workspaceCount: number;
  recommendedLens: GraphLensKind;
  recommendedReason: string;
}

export interface ConditionalWriteInput {
  path: string;
  content: string;
  mode?: 'replace' | 'append';
  expectedDigest: string | null; // 64-hex sha256, 'none'/null (must not exist), or 'any'
  changeId?: string;
  principalId?: string;
  sessionId?: string | null;
  agent?: string | null;
  ensureNewline?: boolean;
  lockTimeoutMs?: number;
  checkDirtyBuffer?: (relPath: string) => Promise<{ dirty: boolean; holder?: string | null } | null>;
}

export type ConditionalWriteResult =
  | {
      ok: true;
      status: 'written' | 'idempotent';
      path: string;
      previousDigest: string | null;
      digest: string;
      bytes: number;
      changeId: string | null;
      receiptId: string;
    }
  | {
      ok: false;
      status: 'conflict';
      reason: Exclude<WriteConflictReason, 'accepted'>;
      path: string;
      expectedDigest: string | null;
      actualDigest: string | null;
      bytes: number | null;
      lastWriter: string | null;
      receiptId: string;
      message: string;
    };

const HEX_64_RE = /^[a-f0-9]{64}$/;
const COORD_REL_DIR = '.rho/coordination';
const COORD_EVENTS_REL = '.rho/coordination/events.jsonl';
const COORD_LOCKS_REL = '.rho/coordination/locks';

export function sha256Bytes(data: Uint8Array | string): string {
  return createHash('sha256').update(data).digest('hex');
}

export function normalizeProjectRelPath(raw: string): string {
  const cleaned = String(raw ?? '').replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
  const parts = cleaned.split('/').filter(Boolean);
  requireThat(
    cleaned.length > 0 &&
      !path.isAbsolute(raw) &&
      !cleaned.includes('\0') &&
      parts.length > 0 &&
      !parts.some(p => p === '.' || p === '..' || p === '.rho' || p === '.git'),
    'scope',
    'Write targets must be ordinary project files inside the project folder outside .rho and .git.',
  );
  return parts.join('/');
}

async function resolveProjectRoot(projectRoot: string): Promise<string> {
  return fs.realpath(projectRoot).catch(() => path.resolve(projectRoot));
}

async function ensureDirConfined(root: string, relDir: string): Promise<string> {
  const abs = await confined(root, relDir, true);
  await fs.mkdir(abs, { recursive: true });
  return abs;
}

export async function appendCoordinationEvent(
  projectRoot: string,
  event: CoordinationEvent,
): Promise<CoordinationEvent> {
  const root = await resolveProjectRoot(projectRoot);
  await ensureDirConfined(root, COORD_REL_DIR);
  const file = await confined(root, COORD_EVENTS_REL, true);
  const line = JSON.stringify(event) + '\n';
  await fs.appendFile(file, line, { encoding: 'utf8', mode: 0o644 });
  return event;
}

export async function readCoordinationEvents(
  projectRoot: string,
  options: { maxBytes?: number; limit?: number } = {},
): Promise<{ events: CoordinationEvent[]; truncated: boolean }> {
  const root = await resolveProjectRoot(projectRoot);
  const maxBytes = Math.max(4096, Math.min(options.maxBytes ?? COORDINATION_LIMITS.maxReadBytes, 8 * 1024 * 1024));
  const limit = Math.max(1, Math.min(options.limit ?? COORDINATION_LIMITS.maxEvents, 10_000));
  let file: string;
  try {
    file = await confined(root, COORD_EVENTS_REL, false);
  } catch {
    return { events: [], truncated: false };
  }
  let stat;
  try {
    stat = await fs.lstat(file);
  } catch (err: any) {
    if (err?.code === 'ENOENT') return { events: [], truncated: false };
    throw err;
  }
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size === 0) {
    return { events: [], truncated: false };
  }

  let truncated = false;
  let text = '';
  if (stat.size <= maxBytes) {
    text = await fs.readFile(file, 'utf8').catch(() => '');
  } else {
    truncated = true;
    const fh = await fs.open(file, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW ?? 0));
    try {
      const start = Math.max(0, stat.size - maxBytes);
      const buf = Buffer.allocUnsafe(stat.size - start);
      const { bytesRead } = await fh.read(buf, 0, buf.length, start);
      const raw = buf.subarray(0, bytesRead).toString('utf8');
      const firstNl = raw.indexOf('\n');
      text = firstNl >= 0 ? raw.slice(firstNl + 1) : '';
    } finally {
      await fh.close();
    }
  }

  const parsed: CoordinationEvent[] = [];
  for (const line of text.split('\n')) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    try {
      const obj = JSON.parse(trimmed);
      if (obj && typeof obj === 'object' && typeof obj.id === 'string' && typeof obj.at === 'string') {
        if (obj.kind === 'handoff' || obj.kind === 'write-conflict' || obj.kind === 'write-accepted') {
          parsed.push(obj as CoordinationEvent);
        }
      }
    } catch {
      // Ignore partial or malformed tail line during concurrent append.
    }
  }

  if (parsed.length > limit) {
    truncated = true;
    return { events: parsed.slice(-limit), truncated };
  }
  return { events: parsed, truncated };
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err: any) {
    return err?.code === 'EPERM';
  }
}

export async function withProjectFileLock<T>(
  projectRoot: string,
  relPath: string,
  run: () => Promise<T>,
  options: { timeoutMs?: number; staleLockMs?: number } = {},
): Promise<T> {
  const root = await resolveProjectRoot(projectRoot);
  const locksDir = await ensureDirConfined(root, COORD_LOCKS_REL);
  const lockDir = path.join(locksDir, sha256Bytes(relPath) + '.lock');
  const ownerFile = path.join(lockDir, 'owner.json');
  const timeoutMs = options.timeoutMs ?? COORDINATION_LIMITS.defaultLockTimeoutMs;
  const staleLockMs = options.staleLockMs ?? COORDINATION_LIMITS.staleLockMs;
  const deadline = Date.now() + timeoutMs;
  const token = randomUUID();

  let acquired = false;
  while (!acquired) {
    try {
      await fs.mkdir(lockDir);
      await fs.writeFile(
        ownerFile,
        JSON.stringify({ token, pid: process.pid, relPath, createdAt: Date.now() }),
        'utf8',
      );
      acquired = true;
    } catch (err: any) {
      if (err?.code !== 'EEXIST') throw err;
      // Check stale lock recovery
      const owner = await fs.readFile(ownerFile, 'utf8').then(t => JSON.parse(t)).catch(() => null);
      const stat = await fs.stat(lockDir).catch(() => null);
      const ageMs = owner?.createdAt ? Date.now() - Number(owner.createdAt) : (stat ? Date.now() - stat.mtimeMs : 0);
      const deadPid = typeof owner?.pid === 'number' && !isProcessAlive(owner.pid);
      if ((deadPid && ageMs > 150) || ageMs > staleLockMs) {
        await fs.rm(lockDir, { recursive: true, force: true }).catch(() => {});
        continue;
      }
      if (Date.now() >= deadline) {
        const timeoutErr = new Error(`Timed out waiting for exclusive file lock on ${relPath} after ${timeoutMs}ms.`);
        (timeoutErr as any).code = 'LOCK_TIMEOUT';
        throw timeoutErr;
      }
      await new Promise(r => setTimeout(r, COORDINATION_LIMITS.lockPollMs + Math.floor(Math.random() * 14)));
    }
  }

  try {
    return await run();
  } finally {
    const current = await fs.readFile(ownerFile, 'utf8').then(t => JSON.parse(t)).catch(() => null);
    if (!current || current.token === token) {
      await fs.rm(lockDir, { recursive: true, force: true }).catch(() => {});
    }
  }
}

async function recordWriteConflict(
  root: string,
  params: {
    path: string;
    principalId: string;
    sessionId: string | null;
    agent: string | null;
    changeId: string | null;
    mode: 'replace' | 'append' | 'document-save';
    expectedDigest: string | null;
    actualDigest: string | null;
    lastWriter: string | null;
    reason: Exclude<WriteConflictReason, 'accepted'>;
    bytes: number | null;
    message: string;
  },
): Promise<Extract<ConditionalWriteResult, { ok: false }>> {
  const receipt: WriteReceipt = {
    kind: 'write-conflict',
    id: 'wc_' + randomUUID().slice(0, 12),
    at: new Date().toISOString(),
    path: params.path,
    principalId: params.principalId,
    sessionId: params.sessionId,
    agent: params.agent,
    changeId: params.changeId,
    mode: params.mode,
    expectedDigest: params.expectedDigest,
    actualDigest: params.actualDigest,
    lastWriter: params.lastWriter,
    reason: params.reason,
    ...(params.bytes !== null ? { bytes: params.bytes } : {}),
  };
  await appendCoordinationEvent(root, receipt).catch(() => {});
  return {
    ok: false,
    status: 'conflict',
    reason: params.reason,
    path: params.path,
    expectedDigest: params.expectedDigest,
    actualDigest: params.actualDigest,
    bytes: params.bytes,
    lastWriter: params.lastWriter,
    receiptId: receipt.id,
    message: params.message,
  };
}

async function atomicWriteTarget(absTarget: string, nextBuf: Buffer): Promise<void> {
  const parentDir = path.dirname(absTarget);
  await fs.mkdir(parentDir, { recursive: true });
  const tmpFile = path.join(parentDir, `.rho-cas-${randomUUID().slice(0, 10)}.tmp`);
  const fh = await fs.open(tmpFile, 'wx', 0o644);
  try {
    await fh.writeFile(nextBuf);
    await fh.sync();
  } finally {
    await fh.close();
  }
  await fs.rename(tmpFile, absTarget);
}

function parseExpectedDigest(raw: string | null | undefined): { expectAny: boolean; expectedDigest: string | null } {
  const cleaned = raw === null || raw === undefined ? '' : String(raw).trim().toLowerCase();
  if (cleaned === 'any') return { expectAny: true, expectedDigest: null };
  if (cleaned === '' || cleaned === 'none') return { expectAny: false, expectedDigest: null };
  requireThat(HEX_64_RE.test(cleaned), 'invalid', 'expectedDigest must be a 64-character lowercase SHA-256 hex string, "none", or "any".');
  return { expectAny: false, expectedDigest: cleaned };
}

function composeNextBuffer(
  existingBytes: Buffer | null,
  content: string,
  mode: 'replace' | 'append',
  ensureNewline: boolean,
): Buffer {
  if (mode === 'append' && existingBytes && existingBytes.length > 0) {
    const needSep = ensureNewline && existingBytes[existingBytes.length - 1] !== 0x0a && !content.startsWith('\n');
    const appendBuf = Buffer.from(needSep ? '\n' + content : content, 'utf8');
    requireThat(
      existingBytes.length + appendBuf.length <= COORDINATION_LIMITS.maxWriteBytes,
      'limit',
      `Resulting file exceeds ${COORDINATION_LIMITS.maxWriteBytes} byte limit.`,
    );
    return Buffer.concat([existingBytes, appendBuf]);
  }
  return Buffer.from(content, 'utf8');
}

export async function conditionalWriteProjectFile(
  projectRoot: string,
  input: ConditionalWriteInput,
): Promise<ConditionalWriteResult> {
  const root = await resolveProjectRoot(projectRoot);
  const relPath = normalizeProjectRelPath(input.path);
  const mode = input.mode ?? 'replace';
  const principalId = input.principalId?.trim() || 'cli:local';
  const sessionId = input.sessionId?.trim() || null;
  const agent = input.agent?.trim() || null;
  const changeId = input.changeId?.trim() || null;
  const { expectAny, expectedDigest } = parseExpectedDigest(input.expectedDigest);
  const contentBytes = Buffer.byteLength(input.content, 'utf8');
  requireThat(contentBytes <= COORDINATION_LIMITS.maxWriteBytes, 'limit', `Write payload exceeds ${COORDINATION_LIMITS.maxWriteBytes} byte limit.`);
  const absTarget = await confined(root, relPath, true);

  try {
    return await withProjectFileLock(
      root,
      relPath,
      async () => {
        const prior = await readCoordinationEvents(root, { limit: 1500 });
        const pathWrites = prior.events.filter(
          (e): e is WriteReceipt => (e.kind === 'write-accepted' || e.kind === 'write-conflict') && e.path === relPath,
        );
        if (changeId) {
          const priorOk = [...pathWrites].reverse().find(e => e.kind === 'write-accepted' && e.changeId === changeId);
          if (priorOk && priorOk.newDigest) {
            return {
              ok: true, status: 'idempotent', path: relPath, previousDigest: priorOk.actualDigest,
              digest: priorOk.newDigest, bytes: priorOk.bytes ?? 0, changeId, receiptId: priorOk.id,
            };
          }
        }
        const lastAccepted = [...pathWrites].reverse().find(e => e.kind === 'write-accepted') ?? null;
        const lastWriter = lastAccepted
          ? (lastAccepted.agent ? `${lastAccepted.agent} (${lastAccepted.principalId})` : lastAccepted.principalId)
          : null;

        let existingBytes: Buffer | null = null;
        let actualDigest: string | null = null;
        const stat = await fs.lstat(absTarget).catch((e: any) => (e?.code === 'ENOENT' ? null : Promise.reject(e)));
        if (stat) {
          requireThat(!stat.isSymbolicLink() && stat.isFile(), 'scope', 'Target must be a regular file, not a symlink or directory.');
          requireThat(stat.size <= COORDINATION_LIMITS.maxWriteBytes, 'limit', 'Existing file exceeds conditional write size limit.');
          existingBytes = await fs.readFile(absTarget);
          actualDigest = sha256Bytes(existingBytes);
        }

        const dirty = input.checkDirtyBuffer ? await input.checkDirtyBuffer(relPath).catch(() => null) : null;
        if (dirty?.dirty) {
          const holder = dirty.holder ?? 'unsaved-editor-buffer';
          return recordWriteConflict(root, {
            path: relPath, principalId, sessionId, agent, changeId, mode, expectedDigest, actualDigest,
            lastWriter: holder, reason: 'unsaved_buffer', bytes: existingBytes?.length ?? 0,
            message: `${relPath} has unsaved editor changes (${holder}). Save or coordinate via document.edit instead of overwriting disk.`,
          });
        }

        if (!expectAny && (expectedDigest === null ? actualDigest !== null : actualDigest !== expectedDigest)) {
          const reason: Exclude<WriteConflictReason, 'accepted'> = expectedDigest === null ? 'exists' : 'stale_digest';
          const message = reason === 'exists'
            ? `${relPath} already exists (${actualDigest?.slice(0, 12)}). Re-read and pass --expect-digest ${actualDigest}.`
            : `Version conflict on ${relPath}: expected ${expectedDigest?.slice(0, 12)}, current is ${actualDigest ? actualDigest.slice(0, 12) : 'missing'}${lastWriter ? ` (last written by ${lastWriter})` : ''}. Re-read, merge, and retry.`;
          return recordWriteConflict(root, {
            path: relPath, principalId, sessionId, agent, changeId, mode, expectedDigest, actualDigest,
            lastWriter, reason, bytes: existingBytes?.length ?? 0, message,
          });
        }

        const nextBuf = composeNextBuffer(existingBytes, input.content, mode, input.ensureNewline !== false);
        await atomicWriteTarget(absTarget, nextBuf);
        const newDigest = sha256Bytes(nextBuf);
        const receipt: WriteReceipt = {
          kind: 'write-accepted',
          id: 'wa_' + randomUUID().slice(0, 12),
          at: new Date().toISOString(),
          path: relPath, principalId, sessionId, agent, changeId, mode,
          expectedDigest, actualDigest, newDigest,
          lastWriter: agent ? `${agent} (${principalId})` : principalId,
          reason: 'accepted', bytes: nextBuf.length,
        };
        await appendCoordinationEvent(root, receipt);
        return {
          ok: true, status: 'written', path: relPath, previousDigest: actualDigest,
          digest: newDigest, bytes: nextBuf.length, changeId, receiptId: receipt.id,
        };
      },
      { timeoutMs: input.lockTimeoutMs },
    );
  } catch (err: any) {
    if (err?.code === 'LOCK_TIMEOUT') {
      return recordWriteConflict(root, {
        path: relPath, principalId, sessionId, agent, changeId, mode, expectedDigest,
        actualDigest: null, lastWriter: null, reason: 'lock_timeout', bytes: null, message: err.message,
      });
    }
    throw err;
  }
}

export function computeSceneSignals(input: {
  sessions: ReadonlyArray<{ id: string; startMs: number; endMs: number }>;
  touchedFiles: ReadonlyArray<{ path: string; sessions: ReadonlySet<string>; writes: number }>;
  events: ReadonlyArray<CoordinationEvent>;
  claimCount: number;
  staleClaimCount: number;
  workspaceCount: number;
}): SceneSignals {
  const { sessions, touchedFiles, events, claimCount, staleClaimCount, workspaceCount } = input;
  // Compute pairwise temporal overlap across distinct sessions.
  const intervals = sessions
    .filter(s => Number.isFinite(s.startMs) && Number.isFinite(s.endMs) && s.endMs >= s.startMs)
    .sort((a, b) => a.startMs - b.startMs);
  let minStart = Infinity, maxEnd = -Infinity;
  for (const iv of intervals) {
    if (iv.startMs < minStart) minStart = iv.startMs;
    if (iv.endMs > maxEnd) maxEnd = iv.endMs;
  }
  // Sweep-line to compute total wall-clock milliseconds where >= 2 sessions were active simultaneously.
  const pts: Array<{ t: number; d: number }> = [];
  for (const iv of intervals) {
    pts.push({ t: iv.startMs, d: 1 }, { t: Math.max(iv.startMs + 1, iv.endMs), d: -1 });
  }
  pts.sort((a, b) => a.t - b.t || a.d - b.d);
  let active = 0, lastT = 0, concurrentOverlapMs = 0;
  for (const p of pts) {
    if (active >= 2 && p.t > lastT) concurrentOverlapMs += p.t - lastT;
    active += p.d;
    lastT = p.t;
  }
  const totalSpanMs = maxEnd > minStart ? maxEnd - minStart : 0;
  const overlapRatio = totalSpanMs > 0 ? Math.min(1, Number((concurrentOverlapMs / totalSpanMs).toFixed(3))) : 0;

  const conflictsByPath = new Map<string, number>();
  const writesByPath = new Map<string, number>();
  const latestDigestByPath = new Map<string, { digest: string | null; writer: string | null; at: string }>();
  const actorsByPath = new Map<string, Set<string>>();

  let writeConflicts = 0;
  let acceptedCasWrites = 0;
  let blockedHandoffs = 0;
  let reroutedHandoffs = 0;

  for (const ev of events) {
    if (ev.kind === 'write-conflict') {
      writeConflicts++;
      conflictsByPath.set(ev.path, (conflictsByPath.get(ev.path) ?? 0) + 1);
      const actor = ev.sessionId || ev.principalId;
      if (!actorsByPath.has(ev.path)) actorsByPath.set(ev.path, new Set());
      actorsByPath.get(ev.path)!.add(actor);
      if (ev.actualDigest && !latestDigestByPath.has(ev.path)) {
        latestDigestByPath.set(ev.path, { digest: ev.actualDigest, writer: ev.lastWriter ?? null, at: ev.at });
      }
    } else if (ev.kind === 'write-accepted') {
      acceptedCasWrites++;
      writesByPath.set(ev.path, (writesByPath.get(ev.path) ?? 0) + 1);
      const actor = ev.sessionId || ev.principalId;
      if (!actorsByPath.has(ev.path)) actorsByPath.set(ev.path, new Set());
      actorsByPath.get(ev.path)!.add(actor);
      latestDigestByPath.set(ev.path, {
        digest: ev.newDigest ?? ev.actualDigest,
        writer: ev.lastWriter ?? ev.agent ?? ev.principalId,
        at: ev.at,
      });
    } else if (ev.kind === 'handoff') {
      if (ev.status === 'busy_held' || ev.status === 'offline' || ev.status === 'claim_expired' || ev.status === 'failed') {
        blockedHandoffs++;
      }
      if (ev.reroutedToSessionId || ev.reroutedToConversationId) {
        reroutedHandoffs++;
      }
    }
  }

  const allPaths = new Map<string, ContestedFileSignal>();
  for (const tf of touchedFiles) {
    const extraActors = actorsByPath.get(tf.path);
    const mergedSessions = new Set<string>(tf.sessions);
    if (extraActors) for (const a of extraActors) mergedSessions.add(a);
    const latest = latestDigestByPath.get(tf.path);
    allPaths.set(tf.path, {
      path: tf.path,
      sessions: mergedSessions.size,
      writes: tf.writes + (writesByPath.get(tf.path) ?? 0),
      conflicts: conflictsByPath.get(tf.path) ?? 0,
      latestDigest: latest?.digest ?? null,
      lastWriter: latest?.writer ?? null,
      lastAt: latest?.at ?? null,
    });
  }
  for (const [p, actors] of actorsByPath) {
    if (allPaths.has(p)) continue;
    const latest = latestDigestByPath.get(p);
    allPaths.set(p, {
      path: p,
      sessions: actors.size,
      writes: writesByPath.get(p) ?? 0,
      conflicts: conflictsByPath.get(p) ?? 0,
      latestDigest: latest?.digest ?? null,
      lastWriter: latest?.writer ?? null,
      lastAt: latest?.at ?? null,
    });
  }

  const contestedFiles = [...allPaths.values()]
    .filter(f => f.sessions >= 2 || f.conflicts > 0)
    .sort((a, b) => (b.conflicts - a.conflicts) || (b.sessions - a.sessions) || (b.writes - a.writes))
    .slice(0, 12);

  let recommendedLens: GraphLensKind = 'lineage';
  let recommendedReason = 'Focused causal lineage of inputs, work, artifacts and claims.';

  if (writeConflicts > 0 || blockedHandoffs > 0 || (intervals.length >= 2 && concurrentOverlapMs > 0)) {
    recommendedLens = 'swimlane';
    const reasons: string[] = [];
    if (intervals.length >= 2 && concurrentOverlapMs > 0) reasons.push(`${intervals.length} overlapping sessions`);
    if (writeConflicts > 0) reasons.push(`${writeConflicts} version conflict${writeConflicts > 1 ? 's' : ''}`);
    if (blockedHandoffs > 0) reasons.push(`${blockedHandoffs} blocked handoff${blockedHandoffs > 1 ? 's' : ''}`);
    recommendedReason = `Parallel activity detected (${reasons.join(', ')}) — swimlane view highlights who edited, who blocked, and who took over.`;
  } else if (workspaceCount >= 2 && allPaths.size >= 14 && claimCount === 0) {
    recommendedLens = 'hotspot';
    recommendedReason = `${allPaths.size} active files across ${workspaceCount} lines — cluster map reveals shared hotspots first.`;
  }

  return {
    sessionCount: Math.max(intervals.length, new Set(events.map(e => (e.kind === 'handoff' ? e.targetSessionId : e.sessionId)).filter(Boolean)).size),
    concurrentOverlapMs,
    overlapRatio,
    touchedFiles: allPaths.size,
    contestedFiles,
    writeConflicts,
    acceptedCasWrites,
    blockedHandoffs,
    reroutedHandoffs,
    claimCount,
    staleClaimCount,
    workspaceCount,
    recommendedLens,
    recommendedReason,
  };
}
