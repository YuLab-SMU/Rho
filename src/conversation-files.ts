import * as fs from 'node:fs/promises';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { atomicJson } from '@rho-workspace/plugin-contracts';
import { createHash } from 'node:crypto';
import type { Disk, Turn, FileChange, Conversation } from './conversation-types.js';
import { isIgnoredProjectEntry } from './project-ignore.js';

const isTransientWinWriteError = (error: unknown) =>
  process.platform === 'win32' && ['EPERM', 'EBUSY', 'EACCES'].includes((error as NodeJS.ErrnoException)?.code ?? '');

// Cross-platform process-liveness check for orphaned Agent subprocesses across service restarts.
// Filters Linux zombie (`Z`) states and compares OS process start time against `turnStartedAt`
// when available so recycled PIDs from unrelated later processes do not deadlock conversations.
export function isSameProcessAlive(pid: number, turnStartedAt?: string | null): boolean {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  let alive = false;
  try {
    process.kill(pid, 0);
    alive = true;
  } catch (error) {
    alive = (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
  if (!alive) return false;
  if (process.platform === 'linux') {
    try {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      if (/\)\s+Z(?:\s|$)/.test(stat)) return false;
    } catch {
      return false;
    }
  }
  if (turnStartedAt && process.platform !== 'win32') {
    const turnMs = Date.parse(turnStartedAt);
    if (Number.isFinite(turnMs)) {
      try {
        const res = spawnSync('ps', ['-o', 'lstart=', '-p', String(pid)], {
          encoding: 'utf8',
          stdio: ['ignore', 'pipe', 'ignore'],
          timeout: 1500,
        });
        const lstart = res.status === 0 ? res.stdout.trim() : '';
        if (lstart) {
          const procMs = Date.parse(lstart);
          // Allow 120s tolerance for clock granularity / slow adapter startup after turn record.
          if (Number.isFinite(procMs) && procMs - turnMs > 120_000) return false;
        }
      } catch {
        // Fall through to signal-0 result when `ps` is unavailable.
      }
    }
  }
  return true;
}

export async function writeConversationJson(file: string, value: unknown) {
  for (let attempt = 0; ; attempt++) {
    try {
      await atomicJson(file, value);
      return;
    } catch (error) {
      if (!isTransientWinWriteError(error) || attempt >= 5) throw error;
      await new Promise(resolve => setTimeout(resolve, 15 * (2 ** attempt)));
    }
  }
}
// A file's first bytes and the digest of all of it, the version they belong to.
export async function readHead(file: string, maxBytes: number, maxDigestBytes: number) {
  const handle = await fs.open(file, 'r').catch(() => null);
  if (!handle) return null;
  try {
    if ((await handle.stat()).size > maxDigestBytes) return null;
    const hash = createHash('sha256'), chunk = Buffer.alloc(1024 * 1024), head: Buffer[] = [];
    let bytes = 0, kept = 0;
    for (;;) {
      const { bytesRead } = await handle.read(chunk, 0, chunk.length, bytes);
      if (!bytesRead) break;
      const part = chunk.subarray(0, bytesRead); hash.update(part); bytes += bytesRead;
      if (kept < maxBytes) { const take = part.subarray(0, maxBytes - kept); head.push(Buffer.from(take)); kept += take.length; }
    }
    return { data: Buffer.concat(head), bytes, version: hash.digest('hex') };
  } finally { await handle.close(); }
}
// The project's files, without Rho's own state, Git, or interpreter caches, up to a limit.
export async function disk(root: string, limit: number): Promise<Disk> {
  const files: Disk['files'] = new Map(), folders = [''];
  while (folders.length) {
    const folder = folders.shift()!;
    const names = (await fs.readdir(path.join(root, folder)).catch(() => [] as string[])).filter(name => !isIgnoredProjectEntry(name, false)).sort();
    const stats = await Promise.all(names.map(name => fs.lstat(path.join(root, folder, name)).catch(() => null)));
    for (const [index, stat] of stats.entries()) {
      const relative = (folder ? folder + '/' : '') + names[index];
      if (!stat || stat.isSymbolicLink()) continue;
      if (isIgnoredProjectEntry(names[index]!, stat.isDirectory())) continue;
      if (stat.isDirectory()) folders.push(relative);
      else if (stat.isFile()) {
        if (files.size >= limit) return { files, partial: true };
        files.set(relative, { modified: stat.mtimeMs, bytes: stat.size });
      }
    }
  }
  return { files, partial: false };
}
export function compare(before: Disk, after: Disk, limit: number): NonNullable<Turn['files']> {
  const changed: FileChange[] = [], partial = before.partial || after.partial;
  for (const [file, now] of after.files) {
    const was = before.files.get(file);
    if (!was && partial) continue;
    if (!was || was.modified !== now.modified || was.bytes !== now.bytes) changed.push({ path: file, change: was ? 'modified' : 'added', modifiedAt: new Date(now.modified).toISOString(), bytes: now.bytes });
  }
  if (!partial) for (const file of before.files.keys()) if (!after.files.has(file)) changed.push({ path: file, change: 'removed', modifiedAt: null, bytes: null });
  changed.sort((a, b) => (a.modifiedAt ?? '\uffff').localeCompare(b.modifiedAt ?? '\uffff') || a.path.localeCompare(b.path));
  return { changed: changed.slice(0, limit), omitted: Math.max(0, changed.length - limit), partial };
}
// The processes a Windows process descends from, up to four generations, each read with its start
// time: a process whose id its child names but that started after the child is another process
// that took the id, and the walk ends there. An unreadable process ends it too.
export async function windowsAncestors(pid: number) {
  const script = `$p = ${Math.trunc(pid)}; $child = $null
for ($i = 0; $i -lt 5; $i++) {
  $x = Get-CimInstance Win32_Process -Filter "ProcessId=$p" -ErrorAction SilentlyContinue
  if (-not $x -or ($child -and $x.CreationDate -gt $child.CreationDate)) { break }
  if ($child) { [string]$x.ProcessId }
  $child = $x; $p = $x.ParentProcessId
}`;
  const { execFile } = await import('node:child_process');
  const powershell = path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  return new Promise<number[]>(resolve => execFile(powershell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64')], { timeout: 5000, windowsHide: true },
    (error, out) => resolve(error ? [] : String(out).split(/\s+/).filter(Boolean).map(Number).filter(Number.isSafeInteger))));
}

export function hasNativeSessionChanged(
  watermark: Conversation['nativeWatermark'],
  found: { lastAt: string; bytes?: number; turns?: number } | null | undefined,
  previousEndedAt?: string | null,
): boolean {
  if (!found) return false;
  if (watermark && typeof found.bytes === 'number') {
    if (found.bytes !== watermark.bytes) return true;
    if (typeof found.turns === 'number' && typeof watermark.turns === 'number' && found.turns !== watermark.turns) return true;
    return false;
  }
  return !!previousEndedAt && Date.parse(found.lastAt) > Date.parse(previousEndedAt) + 5000;
}
