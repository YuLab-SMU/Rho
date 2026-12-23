// Local-stateDir exclusive restore lock, crash-recovery intent journal,
// disk quiescence sampling, and pre-restore backup staging.
// Locks and journals deliberately live under `<stateDir>/locks` and `<stateDir>/journals` (local disk),
// never inside `<projectRoot>/.rho/` (which may be on NFS/Lustre where lockfiles fail).
import * as fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { atomicJson, confined, readJson, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import { isIgnoredProjectEntry } from './project-ignore.js';

export interface RestoreJournalRecord {
  schemaVersion: 1;
  state: 'applying';
  phase?: 'resetting-runtimes' | 'applying-snapshots';
  projectId: string;
  projectRoot: string;
  archiveSource: string;
  workspaceEpoch: number;
  preRestoreBackup?: string;
  startedAt: string;
  pid: number;
}

const pidAlive = (pid: number): boolean => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    if (process.platform === 'linux') {
      const stat = readFileSync(`/proc/${pid}/stat`, 'utf8');
      if (/\)\s+Z(?:\s|$)/.test(stat)) return false;
    }
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException)?.code === 'EPERM';
  }
};

const safeId = (projectId: string) => projectId.replace(/[^A-Za-z0-9._-]/g, '_');

export function restoreLockPath(stateDir: string, projectId: string): string {
  return path.join(stateDir, 'locks', `restore-${safeId(projectId)}.lock`);
}

export function restoreJournalPath(stateDir: string, projectId: string): string {
  return path.join(stateDir, 'journals', `restore-${safeId(projectId)}.json`);
}

export async function acquireRestoreLock(stateDir: string, projectId: string): Promise<() => Promise<void>> {
  const dir = path.join(stateDir, 'locks');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = restoreLockPath(stateDir, projectId);
  const identity = { pid: process.pid, startedAt: new Date().toISOString(), projectId };
  const readHolder = async () => {
    const current = await fs.readFile(file, 'utf8').then(text => JSON.parse(text) as { pid?: number; startedAt?: string }).catch(() => null);
    if (current?.pid && pidAlive(current.pid)) return current;
    return null;
  };
  const refuse = async (): Promise<never> => {
    const holder = await readHolder();
    requireThat(false, 'conflict', 'Another workspace restore is already in progress for this project.', {
      reason: 'restore_in_progress',
      projectId,
      lockFile: file,
      holder,
    });
    throw new Error('Restore lock is held.');
  };
  let handle;
  try {
    handle = await fs.open(file, 'wx', 0o600);
  } catch {
    if (await readHolder()) return refuse();
    const stale = `${file}.stale-${Date.now()}`;
    await fs.rename(file, stale).catch(() => refuse());
    handle = await fs.open(file, 'wx', 0o600).catch(async () => refuse());
  }
  await handle.writeFile(JSON.stringify(identity) + '\n', 'utf8');
  await handle.sync().catch(() => {});
  return async () => {
    await handle.close().catch(() => {});
    const current = await fs.readFile(file, 'utf8').then(text => JSON.parse(text) as { pid?: number; startedAt?: string }).catch(() => null);
    if (current?.pid === identity.pid && current.startedAt === identity.startedAt) {
      await fs.rm(file, { force: true }).catch(() => {});
    }
  };
}

export async function writeRestoreJournal(stateDir: string, record: RestoreJournalRecord): Promise<string> {
  const dir = path.join(stateDir, 'journals');
  await fs.mkdir(dir, { recursive: true, mode: 0o700 });
  const file = restoreJournalPath(stateDir, record.projectId);
  await atomicJson(file, record);
  return file;
}

export async function clearRestoreJournal(stateDir: string, projectId: string): Promise<void> {
  await fs.rm(restoreJournalPath(stateDir, projectId), { force: true }).catch(() => {});
}

export async function readRestoreJournal(stateDir: string, projectId: string): Promise<RestoreJournalRecord | null> {
  const raw = await readJson<RestoreJournalRecord | null>(restoreJournalPath(stateDir, projectId), null);
  return raw && raw.state === 'applying' && raw.projectId === projectId ? raw : null;
}

export async function listRestoreJournals(stateDir: string): Promise<RestoreJournalRecord[]> {
  const dir = path.join(stateDir, 'journals');
  const names = await fs.readdir(dir).catch(() => [] as string[]);
  const found: RestoreJournalRecord[] = [];
  for (const name of names) {
    if (!/^restore-.*\.json$/.test(name)) continue;
    const rec = await readJson<RestoreJournalRecord | null>(path.join(dir, name), null).catch(() => null);
    if (rec && rec.state === 'applying' && typeof rec.projectId === 'string') found.push(rec);
  }
  return found;
}

export interface DiskSampleEntry {
  mtimeMs: number;
  size: number;
}

export interface DiskSample {
  files: Map<string, DiskSampleEntry>;
  partial: boolean;
}

// Bounded read-only project disk fingerprint excluding `.rho/`, `.git/`, ignored caches,
// and the restore archive source directory itself so copying an archive into the project
// does not self-trigger a false concurrent-write alarm.
export async function sampleProjectDisk(
  projectRoot: string,
  excludeRelativePrefix?: string,
  limit = 10_000,
): Promise<DiskSample> {
  const normExclude = excludeRelativePrefix
    ? excludeRelativePrefix.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
    : '';
  const files = new Map<string, DiskSampleEntry>();
  const folders = [''];
  while (folders.length) {
    const folder = folders.shift()!;
    const names = (await fs.readdir(path.join(projectRoot, folder)).catch(() => [] as string[]))
      .filter(name => !isIgnoredProjectEntry(name, false))
      .sort();
    const stats = await Promise.all(names.map(name => fs.lstat(path.join(projectRoot, folder, name)).catch(() => null)));
    for (let i = 0; i < names.length; i++) {
      const name = names[i]!;
      const stat = stats[i];
      if (!stat || stat.isSymbolicLink()) continue;
      if (isIgnoredProjectEntry(name, stat.isDirectory())) continue;
      const relative = folder ? `${folder}/${name}` : name;
      if (normExclude && (relative === normExclude || relative.startsWith(normExclude + '/'))) continue;
      if (stat.isDirectory()) {
        folders.push(relative);
      } else if (stat.isFile()) {
        if (files.size >= limit) return { files, partial: true };
        files.set(relative, { mtimeMs: stat.mtimeMs, size: stat.size });
      }
    }
  }
  return { files, partial: false };
}

export function diffDiskSamples(before: DiskSample, after: DiskSample): string[] {
  const mutated: string[] = [];
  for (const [rel, cur] of after.files) {
    const prev = before.files.get(rel);
    if (!prev) {
      if (!before.partial) mutated.push(rel);
      continue;
    }
    if (prev.mtimeMs !== cur.mtimeMs || prev.size !== cur.size) mutated.push(rel);
  }
  if (!after.partial) {
    for (const rel of before.files.keys()) {
      if (!after.files.has(rel)) mutated.push(rel);
    }
  }
  return mutated.sort();
}

// Preserves dirty Documents buffers and pre-restore Kernel checkpoints inside
// `.rho/rho/pre-restore/<restoreId>/` BEFORE Phase 1B resets active slots, so human
// work is never silently discarded while restored workspaces stay free of split-brain state.
export async function stashPreRestoreArtifacts(
  projectRoot: string,
  restoreId: string,
  input: {
    archiveSource: string;
    workspaceEpoch: number;
    directory?: string;
    dirtyDocuments?: Array<{ id: string; path: string; version: number; revision?: number; content: string; dirty: boolean; author?: string; pendingSave?: unknown }>;
    checkpointDirs?: string[];
  },
): Promise<{ backupRelativePath: string; stashedDocuments: number; stashedCheckpoints: number }> {
  const safeRestore = restoreId.replace(/[^A-Za-z0-9._-]/g, '_');
  const backupRelativePath = `${input.directory ?? '.rho/rho'}/pre-restore/${safeRestore}`;
  const backupDir = await stateDirectory(projectRoot, backupRelativePath);
  let stashedDocuments = 0;
  let stashedCheckpoints = 0;

  if (input.dirtyDocuments?.length) {
    const docsDir = path.join(backupDir, 'documents');
    await fs.mkdir(docsDir, { recursive: true, mode: 0o700 });
    for (const doc of input.dirtyDocuments) {
      await atomicJson(path.join(docsDir, `${doc.id}.json`), doc);
      stashedDocuments++;
    }
  }

  if (input.checkpointDirs?.length) {
    const cpOut = path.join(backupDir, 'kernel-checkpoints');
    for (const candidate of input.checkpointDirs) {
      const srcDir = await confined(projectRoot, candidate, true).catch(() => null);
      if (!srcDir) continue;
      const entries = await fs.readdir(srcDir).catch(() => [] as string[]);
      if (!entries.length) continue;
      await fs.mkdir(cpOut, { recursive: true, mode: 0o700 });
      for (const name of entries) {
        const srcPath = path.join(srcDir, name);
        const dstPath = path.join(cpOut, `${path.basename(srcDir)}-${name}`);
        await fs.cp(srcPath, dstPath, { recursive: true }).catch(() => {});
        stashedCheckpoints++;
      }
    }
  }

  await atomicJson(path.join(backupDir, 'manifest.json'), {
    schemaVersion: 1,
    restoreId: safeRestore,
    createdAt: new Date().toISOString(),
    archiveSource: input.archiveSource,
    workspaceEpoch: input.workspaceEpoch,
    stashedDocuments,
    stashedCheckpoints,
  });

  return { backupRelativePath, stashedDocuments, stashedCheckpoints };
}
