// Local-stateDir exclusive restore lock and crash-recovery intent journal.
// Deliberately lives under `<stateDir>/locks` and `<stateDir>/journals` (local disk),
// never inside `<projectRoot>/.rho/` (which may be on NFS/Lustre where lockfiles fail).
import * as fs from 'node:fs/promises';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { atomicJson, readJson, requireThat } from '@rho-workspace/plugin-contracts';

export interface RestoreJournalRecord {
  schemaVersion: 1;
  state: 'applying';
  projectId: string;
  projectRoot: string;
  archiveSource: string;
  workspaceEpoch: number;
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
