// Source-only migration rehearsal. There is deliberately no service, CLI,
// environment variable or package setting that upgrades a registered folder.
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicBytes, atomicJson, confined, digest, readJson, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import { exportInlineKernelState } from '@rho-workspace/plugin-kernel';
import { lease } from '../state.js';
import { requireWal, type StoreLimits } from './policy.js';
import { volume } from './volume.js';
import { activity, events, notebook, RecordLayout, type Format, stages, stageOf } from './layout.js';
import { ProjectStore } from './store.js';

export type Sandbox = { root: string; token: string };
type Source = { name: string; bytes: number; sha256: string };
type Plan = { format: Format; files: Source[]; projectId: string; version?: number };
const database = 'records.sqlite', temporary = 'loading.sqlite';
const exists = (file: string) => fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
const move = async (source: string, target: string) => {
  await fs.mkdir(path.dirname(target), { mode: 0o700, recursive: true });
  requireThat(!await exists(target), 'conflict', 'The destination appeared during migration. Keep both copies.');
  await fs.rename(source, target);
  if (process.platform !== 'win32') for (const folder of new Set([path.dirname(source), path.dirname(target)])) {
    const dir = await fs.open(folder, 'r');
    try { await dir.sync(); } finally { await dir.close(); }
  }
};
export async function createSandbox(): Promise<Sandbox> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-record-lab-')));
  const token = randomUUID();
  await atomicJson(path.join(root, '.preview'), { token, root });
  await stateDirectory(root, '.rho/rho');
  return { root, token };
}
async function location({ root, token }: Sandbox) {
  const temp = await fs.realpath(tmpdir());
  requireThat(path.dirname(root) === temp && /^rho-record-lab-[a-zA-Z0-9]+$/.test(path.basename(root))
    && root === await fs.realpath(root), 'scope', 'Use a newly created storage rehearsal directory.');
  const mark = await readJson<Sandbox>(await confined(root, '.preview'));
  requireThat(mark.root === root && token && mark.token === token, 'scope', 'Unknown storage rehearsal.');
  const dir = await confined(root, '.rho'), db = await confined(root, '.rho/db', true);
  const legacy = await confined(dir, 'rho', true);
  const marker = await exists(legacy);
  if (marker?.isFile()) {
    const header = await readJson<{ format: Format; preview: string }>(legacy);
    requireThat(header.preview === token && stages.includes(header.format), 'unavailable', 'Unknown record format. Upgrade the reader.');
  }
  requireThat(await volume(dir) === 'local' && (!await exists(db) || await volume(db) === 'local'),
    'unavailable', 'The WAL rehearsal requires a verified local volume. Attach network folders as project sources.');
  requireWal();
  return { dir, db, legacy };
}
async function sources(dir: string, format: Format) {
  const files: Source[] = [];
  async function walk(prefix: string) {
    const directory = await confined(dir, prefix, true);
    if (!await exists(directory)) return;
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      const name = prefix + '/' + item.name;
      requireThat(!item.isSymbolicLink(), 'scope', 'Rehearsal records cannot be links.');
      if (item.isDirectory()) {
        if (!/\/(?:outputs|plots|leases|remote-leases|checkpoints|runs|snapshots|pre-restore|terminal-output|versions)$/.test(name)) await walk(name);
        continue;
      }
      if (stageOf(name) > format) continue;
      const file = await confined(dir, name);
      const stat = await fs.lstat(file);
      requireThat(stat.isFile() && stat.nlink === 1 && stat.size <= 64 * 1024 * 1024, 'limit', 'Expected a bounded private record file.');
      files.push({ name, bytes: stat.size, sha256: digest(await fs.readFile(file)) });
    }
  }
  await walk('rho');
  await walk('plugins');
  return files.sort((a, b) => a.name.localeCompare(b.name));
}
async function checkSource(dir: string, row: Source) {
  const data = await fs.readFile(await confined(dir, row.name));
  requireThat(data.length === row.bytes && digest(data) === row.sha256, 'conflict', 'The project changed during migration. Keep both copies.', { name: row.name });
  return data;
}
async function planFor(root: string, dir: string, format: Format): Promise<Plan> {
  requireThat(stages.includes(format), 'invalid', 'Unknown migration stage.');
  const files = await sources(dir, format);
  const stats = await fs.statfs(dir);
  requireThat(stats.bavail * stats.bsize > files.reduce((n, f) => n + f.bytes * 3, 16 * 1024 * 1024),
    'limit', 'Insufficient free space for a checked copy and WAL.');
  if (format >= 2) await exportInlineKernelState(root);
  return { format, files, projectId: digest(root).slice(0, 32) };
}
export async function plan(sandbox: Sandbox, format: Format = 4) {
  const { dir } = await location(sandbox);
  const release = await lease(dir);
  try { return await planFor(sandbox.root, dir, format); } finally { await release(); }
}
export type Point = 'planned' | 'loaded' | 'verified' | 'published' | 'moved' | 'marker';
export async function upgrade(sandbox: Sandbox, format: Format = 4, reached: (point: Point) => void = () => {}) {
  const { dir, db, legacy } = await location(sandbox);
  const release = await lease(dir);
  try {
    await stateDirectory(dir, 'db');
    const file = path.join(db, database), journal = await confined(db, 'migration.json', true);
    const retained = await confined(db, 'original', true);
    const complete = await confined(db, 'complete.json', true);
    requireThat(!await exists(complete), 'conflict', 'This rehearsal already completed.');
    let entry: Plan;
    if (!await exists(file)) {
      entry = await planFor(sandbox.root, dir, format);
      await atomicJson(journal, entry);
      reached('planned');
      const staging = path.join(db, temporary);
      for (const ext of ['', '-shm', '-wal', '.open', '-journal']) await fs.rm(await confined(db, temporary + ext, true), { force: true });
      const opts = { file: staging, format, nonce: release.nonce };
      const store = await ProjectStore.open({ ...opts, create: true });
      try {
        const records = new RecordLayout(store, entry.projectId);
        for (const row of entry.files) await records.import(row.name, await checkSource(dir, row));
        const log = await readJson<any>(path.join(dir, events), { cursor: 0, events: [] });
        const logActivity = await readJson<any>(path.join(dir, activity), { cursor: 0 });
        await store.seed(log.cursor, log.events, logActivity.cursor);
        reached('loaded');
      } finally { await store.close(); }
      const verify = await ProjectStore.open(opts);
      try {
        const records = new RecordLayout(verify, entry.projectId);
        for (const row of entry.files) records.verify(row.name, await checkSource(dir, row));
        entry.version = verify.revision().version;
      } finally { await verify.close(); }
      await atomicJson(journal, entry);
      reached('verified');
      await move(staging, file);
      reached('published');
    } else {
      entry = await readJson<Plan>(journal);
      requireThat(entry.format === format && Array.isArray(entry.files) && Number.isSafeInteger(entry.version), 'storage', 'Unknown migration journal.');
      const verify = await ProjectStore.open({ file, format, nonce: release.nonce });
      try { requireThat(verify.revision().version === entry.version, 'conflict', 'The unpublished database changed.'); }
      finally { await verify.close(); }
    }
    await stateDirectory(db, 'original');
    const oldRoot = path.join(retained, 'rho');
    if (format >= 2 && await exists(oldRoot)) {
      requireThat(!(await exists(legacy))?.isDirectory(), 'conflict', 'An older writer reopened the project. Keep both versions and compare them.');
    }
    for (const row of entry.files) {
      requireThat(stageOf(row.name) <= format, 'invalid', 'Invalid source inventory.');
      const backup = await confined(retained, row.name, true);
      const saved = await exists(backup);
      await checkSource(saved ? retained : dir, row);
      if (saved && (format === 1 || !row.name.startsWith('rho/')))
        requireThat(!await exists(await confined(dir, row.name, true)), 'conflict', 'Both versions of a record exist. Keep both.');
    }
    if (!await exists(oldRoot)) {
      requireThat(JSON.stringify(await sources(dir, format)) === JSON.stringify(entry.files), 'conflict', 'The source inventory changed. Replan on a fresh copy.');
      if (format >= 2) await move(legacy, oldRoot);
    }
    for (const row of entry.files) {
      if (format >= 2 && row.name.startsWith('rho/')) continue;
      const target = await confined(retained, row.name, true);
      if (!await exists(target)) await move(await confined(dir, row.name), target);
    }
    reached('moved');
    if (format >= 2 && !await exists(legacy)) await atomicJson(legacy, { format, preview: sandbox.token });
    reached('marker');
    await atomicJson(complete, { format, version: entry.version });
    return entry;
  } finally { await release(); }
}

export async function openRecords(sandbox: Sandbox, limits?: Partial<StoreLimits>) {
  const { dir, db, legacy } = await location(sandbox);
  const entry = await readJson<Plan>(await confined(db, 'migration.json'));
  const finished = await readJson<Plan>(await confined(db, 'complete.json'));
  requireThat(stages.includes(entry.format) && entry.format === finished.format &&
    (entry.format === 1 || (await readJson<Plan>(legacy)).format === entry.format), 'storage', 'Finish migration before opening this project.');
  const release = await lease(dir);
  try {
    const store = await ProjectStore.open({ file: path.join(db, database), nonce: release.nonce, format: entry.format, limits });
    try { await store.backup(); } catch (err) { await store.close(); throw err; }
    return { store, entry, layout: new RecordLayout(store, entry.projectId),
      async close() { try { await store.close(); } finally { await release(); } } };
  } catch (err) { await release(); throw err; }
}

// Export to a new folder. Never copy a live SQLite database file by file.
// Original non-record files (including output pages) keep their relative paths.
export async function exportLegacy(sandbox: Sandbox) {
  const session = await openRecords(sandbox);
  const { root } = sandbox;
  const target = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-legacy-')));
  let complete = false;
  try {
    const { entry, layout } = session;
    const copy = async (source: string, dest: string, skip: (name: string) => boolean) => {
      await fs.cp(source, dest, { recursive: true, force: false,
        filter: async file => {
          const name = path.relative(source, file).split(path.sep).join('/');
          if (skip(name)) return false;
          const s = await fs.lstat(file);
          requireThat(s.isFile() || s.isDirectory(), 'scope', 'Only regular files and folders can enter this export.');
          return true;
        } });
    };
    await copy(root, target, name => ['.preview', '.rho/db', '.rho/service.lock', '.rho/rho'].includes(name) ||
      name.startsWith('.rho/service.lock.') || name === '.rho/plugins/kernel/leases' || name === '.rho/plugins/kernel/remote-leases');
    const dir = await stateDirectory(target, '.rho');
    const source = await confined(root, entry.format >= 2 ? '.rho/db/original/rho' : '.rho/rho');
    await copy(source, path.join(dir, 'rho'), name => stageOf('rho/' + name) <= entry.format);
    for (const name of layout.names(entry.format)) {
      const data = layout.value(name);
      requireThat(data !== null && data !== undefined, 'storage', 'Missing record in legacy export.');
      const file = await confined(dir, name, true);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      if (name.endsWith('.base')) await atomicBytes(file, Buffer.from(String(data), 'base64'));
      else await atomicJson(file, data);
      layout.verify(name, await fs.readFile(file));
    }
    if (entry.format >= 2) await exportInlineKernelState(target);
    complete = true;
    return target;
  } finally {
    await session.close();
    if (!complete) await fs.rm(target, { recursive: true, force: true });
  }
}
export async function rollback(sandbox: Sandbox) {
  const { dir, db, legacy } = await location(sandbox);
  const release = await lease(dir);
  try {
    const entry = await readJson<Plan>(await confined(db, 'migration.json'));
    const complete = await readJson<Plan>(await confined(db, 'complete.json'));
    requireThat(complete.version === entry.version && stages.includes(entry.format), 'storage', 'Missing initial migration version.');
    const store = await ProjectStore.open({ file: path.join(db, database), format: entry.format, nonce: release.nonce });
    try {
      requireThat(store.revision().version === entry.version, 'conflict', 'New records exist. Export to legacy format to preserve them.');
    } finally { await store.close(); }
    const original = await confined(db, 'original');
    for (const row of entry.files) {
      requireThat(stageOf(row.name) <= entry.format, 'storage', 'Invalid backup manifest.');
      await checkSource(original, row);
      if (entry.format === 1 || !row.name.startsWith('rho/'))
        requireThat(!await exists(await confined(dir, row.name, true)), 'conflict', 'An older writer created records. Keep both copies.');
    }
    if (entry.format >= 2) {
      requireThat((await readJson<Plan>(legacy)).format === entry.format, 'conflict', 'The format marker changed.');
      await move(legacy, path.join(db, 'marker'));
      await move(await confined(original, 'rho'), legacy);
    }
    for (const row of entry.files) {
      if (entry.format >= 2 && row.name.startsWith('rho/')) continue;
      await move(await confined(original, row.name), await confined(dir, row.name, true));
    }
    await move(db, path.join(dir, 'rolled-back-' + randomUUID()));
  } finally { await release(); }
}
