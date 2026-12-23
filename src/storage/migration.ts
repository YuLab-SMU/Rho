import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { atomicBytes, atomicJson, confined, digest, readJson, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import { exportInlineKernelState } from '@rho-workspace/plugin-kernel';
import { lease } from '../state.js';
import { storageWarnings } from './warnings.js';
import { recovery, type StoreLimits } from './policy.js';
import { activity, events, notebook, RecordLayout, type Format, stages, stageOf } from './layout.js';
import { ProjectStore } from './store.js';
import { current, exists, marker, paths, preflight, type Target } from './format.js';
type Source = { name: string; bytes: number; sha256: string };
type Plan = { identity: string; format: Format; files: Source[]; projectId: string; version?: number };
const database = 'records.sqlite', temporary = 'loading.sqlite';
const move = async (source: string, target: string) => {
  await fs.mkdir(path.dirname(target), { mode: 0o700, recursive: true });
  requireThat(!await exists(target), 'conflict', 'The destination appeared during migration. Keep both copies.');
  await fs.rename(source, target);
  if (process.platform !== 'win32') for (const folder of new Set([path.dirname(source), path.dirname(target)])) {
    const dir = await fs.open(folder, 'r');
    try { await dir.sync(); } finally { await dir.close(); }
  }
};
export async function sources(dir: string, format: Format) {
  const files: Source[] = [];
  async function walk(prefix: string) {
    const directory = await confined(dir, prefix, true);
    if (!await exists(directory)) return;
    for (const item of await fs.readdir(directory, { withFileTypes: true })) {
      const name = prefix + '/' + item.name;
      // Skip runtime files, including installed packages and their links.
      // Only descend into directories that can own selected records.
      if (item.isDirectory() && !/^(?:rho\/(?:contexts|compositions|operations|evidence-exports|conversations)|plugins\/(?:documents|annotations|console|kernel|skills|agent|figures(?:\/[\w-]+)?))$/.test(name)) continue;
      if (!item.isDirectory() && stageOf(name) > format && !item.isSymbolicLink()) continue;
      requireThat(!item.isSymbolicLink(), 'scope', 'Project records cannot be links.');
      if (item.isDirectory()) { await walk(name); continue; }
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
export async function planFor({ root, id }: Target, dir: string, format: Format): Promise<Plan> {
  requireThat(stages.includes(format), 'invalid', 'Unknown migration stage.');
  const files = await sources(dir, format);
  const stats = await fs.statfs(dir);
  requireThat(stats.bavail * stats.bsize > files.reduce((n, f) => n + f.bytes * 3, 16 * 1024 * 1024),
    'limit', 'Insufficient free space for a checked copy and WAL.');
  if (format >= 2) await exportInlineKernelState(root);
  return { identity: randomUUID(), format, files, projectId: id ?? digest(root).slice(0, 32) };
}
export async function plan(targetProject: Target, format: Format = 4) {
  const { dir } = await paths(targetProject);
  const release = await lease(dir);
  try { return await planFor(targetProject, dir, format); } finally { await release(); }
}
// These files (workspace, restore journal, earlier format records) can
// change without advancing the database revision. Recheck on resume, too.
async function verifyUnmigrated(original: string, state: string, format: Format) {
  async function inventory(root: string, excludeImported: boolean) {
    const files: string[] = [];
    async function walk(dir: string) {
      requireThat((await fs.lstat(dir)).isDirectory(), 'scope', 'Expected a private state directory.');
      for (const name of await fs.readdir(dir)) {
        const file = await confined(dir, name);
        const info = await fs.lstat(file);
        if (info.isDirectory()) { await walk(file); continue; }
        requireThat(info.isFile() && info.nlink === 1, 'scope', 'Expected private state files.');
        const relative = path.relative(root, file).split(path.sep).join('/');
        if (excludeImported && stageOf('rho/' + relative) <= format) continue;
        const hash = createHash('sha256');
        const handle = await fs.open(file, 'r');
        try {
          for await (const part of handle.createReadStream({ autoClose: false })) hash.update(part);
        } finally { await handle.close(); }
        files.push(JSON.stringify([relative, hash.digest('hex')]));
      }
    }
    await walk(root);
    return files.sort().join('\n');
  }
  requireThat(await inventory(original, true) === await inventory(state, false),
    'conflict', 'Project files changed after migration. Keep both copies and export the current state.');
}
export type Point = 'planned' | 'loaded' | 'verified' | 'published' | 'moved' | 'marker';
export async function upgrade(targetProject: Target, format: Format = 4, reached: (point: Point) => void = () => {}) {
  const { dir } = await paths(targetProject);
  const release = await lease(dir);
  try { return await migrateLocked(targetProject, release.nonce, format, reached); }
  finally { await release(); }
}

async function migrateLocked(targetProject: Target, nonce: string, format: Format = current, reached: (point: Point) => void = () => {}) {
  const { dir, db, legacy, signature } = await paths(targetProject);
  requireThat(targetProject.token || format === current, 'invalid', 'Use the current project format.');
  await stateDirectory(dir, 'db');
  const file = await confined(db, database, true), journal = await confined(db, 'migration.json', true);
  const retained = await confined(db, 'original', true);
  const complete = await confined(db, 'complete.json', true);
  requireThat(!await exists(complete), 'conflict', 'Migration already completed.');
  requireThat(!await exists(path.join(db, 'rollback.json')), 'conflict', 'Finish rollback before opening.');
  if (!await exists(file)) {
    if (await exists(journal)) {
      const previous = await readJson<Plan>(journal);
      requireThat(previous.format === format && Array.isArray(previous.files) &&
        /^[a-f0-9-]{36}$/.test(previous.identity), 'storage', recovery);
    }
    requireThat(!signature && !await exists(retained) && !await exists(path.join(db, 'state')), 'storage', recovery);
    await stateDirectory(dir, 'rho');
  }
  let entry: Plan;
  if (await exists(file)) {
    const saved = await readPlan(db, targetProject);
    requireThat(!signature || signature === digest(JSON.stringify(saved)), 'storage', recovery);
    requireThat(saved.format === format && Array.isArray(saved.files) && Number.isSafeInteger(saved.version), 'storage', 'Unknown migration journal.');
    // Before the first move, the files are still authoritative. Preserve
    // the interrupted build and inventory changes made by the old writer.
    if ((!await exists(retained) || !(await fs.readdir(retained)).length) &&
      (await exists(legacy))?.isDirectory() && JSON.stringify(await sources(dir, format)) !== JSON.stringify(saved.files)) {
      const unpublished = await ProjectStore.open({ file, format, nonce, identity: saved.identity });
      try { requireThat(unpublished.revision().version === saved.version, 'conflict', 'The unpublished database changed.'); }
      finally { await unpublished.close(); }
      await move(file, path.join(db, 'superseded-' + randomUUID() + '.sqlite'));
    }
  }
  const resumed = !!await exists(file);
  if (!resumed) {
    entry = await planFor(targetProject, dir, format);
    await atomicJson(journal, entry);
    reached('planned');
    const staging = path.join(db, temporary);
    for (const ext of ['', '-shm', '-wal', '.open', '-journal']) await fs.rm(await confined(db, temporary + ext, true), { force: true });
    const opts = { file: staging, format, nonce, identity: entry.identity };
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
    entry = await readPlan(db, targetProject);
  }
  await stateDirectory(db, 'original');
  const oldRoot = await confined(retained, 'rho', true);
  if (format >= 2 && await exists(oldRoot)) {
    requireThat(!(await exists(legacy))?.isDirectory(), 'conflict', 'An older writer reopened the project. Keep both versions and compare them.');
  }
  let moved = false;
  // The just-verified staging DB reaches this point by atomic rename.
  // Only a resumed publication needs another readback under the new lease.
  if (resumed) {
    const published = await ProjectStore.open({ file, format, nonce, identity: entry.identity });
    try {
      requireThat(published.revision().version === entry.version, 'conflict', 'The unpublished database changed.');
      const records = new RecordLayout(published, entry.projectId);
      for (const row of entry.files) {
        requireThat(stageOf(row.name) <= format, 'invalid', 'Invalid source inventory.');
        const backup = await confined(retained, row.name, true);
        const saved = await exists(backup);
        if (saved) moved = true;
        records.verify(row.name, await checkSource(saved ? retained : dir, row));
        if (saved && (format === 1 || !row.name.startsWith('rho/')))
          requireThat(!await exists(await confined(dir, row.name, true)), 'conflict', 'Both versions of a record exist. Keep both.');
      }
    } finally { await published.close(); }
  }
  if (!await exists(oldRoot) && !moved) {
    requireThat(JSON.stringify(await sources(dir, format)) === JSON.stringify(entry.files), 'conflict', 'The source inventory changed. Replan on a fresh copy.');
    if (format >= 2) await move(legacy, oldRoot);
  }
  for (const row of entry.files) {
    if (format >= 2 && row.name.startsWith('rho/')) continue;
    const target = await confined(retained, row.name, true);
    if (!await exists(target)) await move(await confined(dir, row.name), target);
  }
  // Keep ordinary files and not-yet-migrated records writable without
  // touching the rollback copy or replacing the old reader's stop marker.
  if (format >= 2 && !await exists(await confined(db, 'state', true))) {
    const stage = await confined(db, 'state-' + randomUUID(), true);
    await fs.cp(oldRoot, stage, { recursive: true, force: false, errorOnExist: true,
      filter: async file => {
        const stat = await fs.lstat(file);
        requireThat(stat.isFile() || stat.isDirectory(), 'scope', 'Expected ordinary state files.');
        return stageOf('rho/' + path.relative(oldRoot, file).split(path.sep).join('/')) > format;
      } });
    await move(stage, path.join(db, 'state'));
  }
  if (format >= 2) await verifyUnmigrated(oldRoot, await confined(db, 'state'), format);
  reached('moved');
  const seal = digest(JSON.stringify(entry));
  if (format >= 2 && !await exists(legacy)) await atomicJson(legacy,
    targetProject.token ? { format, preview: targetProject.token } : { ...marker, signature: seal });
  reached('marker');
  await atomicJson(complete, { format, version: entry.version, signature: seal });
  return entry;
}

async function readPlan(db: string, target: Target) {
  const entry = await readJson<Plan>(await confined(db, 'migration.json'));
  requireThat((target.token ? stages.includes(entry.format) : entry.format === current) &&
    typeof entry.projectId === 'string' && entry.projectId && /^[a-f0-9-]{36}$/.test(entry.identity) && Number.isSafeInteger(entry.version) &&
    Array.isArray(entry.files) && entry.files.every(row => typeof row.name === 'string' &&
      stageOf(row.name) <= entry.format && Number.isSafeInteger(row.bytes) && row.bytes >= 0 && /^[a-f0-9]{64}$/.test(row.sha256)),
    'storage', recovery);
  return entry;
}

export async function checked(targetProject: Target) {
  const { dir, db, legacy, signature } = await paths(targetProject);
  const entry = await readPlan(db, targetProject);
  const finished = await readJson<Plan & { signature: string }>(await confined(db, 'complete.json'));
  requireThat(finished.signature === digest(JSON.stringify(entry)) &&
    (targetProject.token || signature === finished.signature), 'storage', recovery);
  requireThat(!await exists(path.join(db, 'rollback.json')), 'conflict', 'Finish the interrupted rollback before opening records.');
  requireThat(stages.includes(entry.format) && entry.format === finished.format && entry.version === finished.version &&
    (entry.format === 1 || (await readJson<Plan>(legacy)).format === entry.format), 'storage', 'Finish migration before opening this project.');
  const state = entry.format === 1 ? legacy : await confined(db, 'state', true);
  requireThat((await exists(state))?.isDirectory(), 'storage', 'Missing project files. Keep the originals and recover from backup.');
  if (entry.format === 1) for (const file of [events, activity]) {
    requireThat(!await exists(await confined(dir, file, true)), 'conflict', 'An older writer created records. Keep both copies.');
  }
  return { entry, dir, db };
}

// Legacy observers keep their file port. A partial migration must never
// fall back to that port, which could report an empty project.
export async function coldRecords(target: Target) {
  const { db, signature } = await paths(target);
  if (!signature && !await exists(db)) return;
  await preflight(target.root);
  return observeRecords(target);
}

// A stopped, checkpointed project can be inspected without creating a WAL or SHM file.
// Never use immutable with a live journal. Reject a writer racing the probe.
export async function observeRecords(targetProject: Target) {
  const { entry, dir, db } = await checked(targetProject);
  const file = await confined(db, database);
  const check = async () => {
    const lock = await exists(path.join(dir, 'service.lock'));
    const stat = await fs.lstat(file);
    requireThat(stat.isFile() && stat.nlink === 1, 'scope', recovery);
    const wal = await exists(file + '-wal'), shm = await exists(file + '-shm');
    const dirty = await exists(file + '.open');
    requireThat(!await exists(file + '-journal') && [wal, shm, dirty].every(s => !s || s.isFile() && s.nlink === 1), 'storage', recovery);
    if (lock) requireThat(dirty && wal && shm, 'conflict', 'Wait for the service to finish opening or closing.');
    else requireThat(!dirty && !wal?.size, 'storage', recovery);
    return { live: !!lock, identity: [stat.dev, stat.ino, stat.mtimeMs, stat.size, lock?.ino].join('/') };
  };
  const before = await check();
  const store = await ProjectStore.observe(targetProject.root, entry.format, !before.live, entry.identity);
  try {
    const after = await check();
    requireThat(before.identity === after.identity, 'conflict', 'Project changed during inspection. Check again.');
    return new RecordLayout(store, targetProject.id ?? entry.projectId);
  } catch (err) { await store.close(); throw err; }
}

export async function inspectRecords(targetProject: Target) {
  const layout = await observeRecords(targetProject);
  try { return layout.store.revision(); } finally { await layout.store.close(); }
}

export async function openProjectRecords(project: { root: string; id: string }, nonce: string, limits?: Partial<StoreLimits>) {
  const { db } = await paths(project);
  if (!await exists(path.join(db, 'complete.json'))) await migrateLocked(project, nonce);
  const { entry } = await checked(project);
  const store = await ProjectStore.open({ file: path.join(db, database), nonce, format: entry.format, identity: entry.identity, limits });
  try {
    await store.backup();
    for (const warning of await storageWarnings(project.root)) process.emitWarning(warning.detail + ' ' + warning.remedy, { code: warning.id });
    return new RecordLayout(store, project.id);
  } catch (err) { await store.close(); throw err; }
}

export async function openRecords(targetProject: Target, limits?: Partial<StoreLimits>) {
  const { dir } = await paths(targetProject);
  const release = await lease(dir);
  try {
    const { entry, db } = await checked(targetProject);
    const store = await ProjectStore.open({ file: path.join(db, database), nonce: release.nonce, format: entry.format, identity: entry.identity, limits });
    try { await store.backup(); } catch (err) { await store.close(); throw err; }
    return { store, entry, layout: new RecordLayout(store, entry.projectId),
      async close() { try { await store.close(); } finally { await release(); } } };
  } catch (err) { await release(); throw err; }
}

// Export to a new folder. Never copy a live SQLite database file by file.
// Original non-record files (including output pages) keep their relative paths.
export async function exportLegacy(targetProject: Target, destination?: string) {
  const session = await openRecords(targetProject);
  try { return await materialize(targetProject, session, destination); } finally { await session.close(); }
}

export async function backupProject(root: string, destination: string) {
  const session = await openRecords({ root });
  try {
    const revision = session.store.revision();
    await session.store.close(); // Keep the lease through checkpoint, copy and readback.
    return await materialize({ root }, session, destination, revision);
  } finally { await session.close(); }
}

export async function materialize(targetProject: Target, session: Awaited<ReturnType<typeof openRecords>>,
    destination?: string, revision?: ReturnType<ProjectStore['revision']>) {
  const { root } = targetProject;
  const parent = destination ? await fs.realpath(path.dirname(destination)) : await fs.realpath(tmpdir());
  const final = destination && path.join(parent, path.basename(destination));
  requireThat(!final || !await exists(final),
    'conflict', 'Choose a new export folder outside the project.');
  requireThat(parent !== root && !parent.startsWith(root + path.sep), 'scope', 'Export outside the source project.');
  const target = await fs.mkdtemp(path.join(parent, 'rho-copy-'));
  let complete = false;
  try {
    const { entry, layout } = session;
    const copy = async (source: string, dest: string, skip: (name: string) => boolean) => {
      if (dest !== target) await fs.mkdir(dest, { mode: 0o700 });
      for (const child of await fs.readdir(source)) await fs.cp(path.join(source, child), path.join(dest, child), {
        recursive: true, force: false, errorOnExist: true, filter: async file => {
          const name = path.relative(source, file).split(path.sep).join('/');
          if (skip(name)) return false;
          const s = await fs.lstat(file);
          requireThat(s.isFile() || s.isDirectory(), 'scope', 'Only regular files and folders can enter this export.');
          return true;
        } });
    };
    await copy(root, target, name => (!!targetProject.token && name === '.preview') ||
      (!revision && (['.rho/db', '.rho/rho'].includes(name) || name.startsWith('.rho/rolled-back-'))) ||
      name.startsWith('.rho/service.lock') || name === '.rho/plugins/kernel/leases' || name === '.rho/plugins/kernel/remote-leases');
    if (revision) {
      await preflight(target);
      const found = await inspectRecords({ root: target });
      requireThat(JSON.stringify(found) === JSON.stringify(revision), 'storage', recovery);
      await move(target, final!);
      complete = true;
      return final!;
    }
    const dir = await stateDirectory(target, '.rho');
    const source = await confined(root, entry.format >= 2 ? '.rho/db/state' : '.rho/rho');
    await copy(source, path.join(dir, 'rho'), name => stageOf('rho/' + name) <= entry.format);
    for (const name of layout.names(entry.format)) {
      const data = layout.value(name);
      requireThat(data !== null && data !== undefined, 'storage', 'Missing record in legacy export.');
      const file = await confined(dir, name, true);
      await fs.mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
      requireThat(!await exists(file), 'conflict', 'A legacy record was recreated outside SQLite. Preserve both versions.');
      if (name.endsWith('.base')) await atomicBytes(file, Buffer.from(String(data), 'base64'));
      else await atomicJson(file, data);
      layout.verify(name, await fs.readFile(file));
    }
    // The published reader expects a cell array. Rehydrate sealed pages
    // on the copy only and leave the source's history and blobs intact.
    const full = await exportInlineKernelState(target);
    if (full) {
      await atomicJson(await confined(dir, notebook), full);
      for (const name of ['history.json', 'history.pending.json'])
        await fs.rm(await confined(dir, 'plugins/kernel/' + name, true), { force: true });
      const reread = await exportInlineKernelState(target);
      requireThat(reread && digest(JSON.stringify(reread)) === digest(JSON.stringify(full)),
        'storage', 'Inline Notebook export did not match the verified output pages.');
    }
    if (final) await move(target, final);
    complete = true;
    return final || target;
  } finally {
    if (!complete) await fs.rm(target, { recursive: true, force: true });
  }
}
export async function rollback(targetProject: Target, reached: (point: 'intent' | 'file' | 'marker' | 'directory') => void = () => {}) {
  const { dir } = await paths(targetProject);
  const release = await lease(dir);
  try {
    const { db, legacy } = await paths(targetProject);
    const entry = await readPlan(db, targetProject);
    const complete = await readJson<Plan & { signature: string }>(await confined(db, 'complete.json'));
    requireThat(complete.signature === digest(JSON.stringify(entry)), 'storage', recovery);
    requireThat(complete.format === entry.format && complete.version === entry.version && stages.includes(entry.format), 'storage', 'Missing initial migration version.');
    const store = await ProjectStore.open({ file: path.join(db, database), format: entry.format, identity: entry.identity, nonce: release.nonce });
    try {
      requireThat(store.revision().version === entry.version, 'conflict', 'New records exist. Export to legacy format to preserve them.');
    } finally { await store.close(); }
    const original = await confined(db, 'original');
    const journal = await confined(db, 'rollback.json', true);
    const signature = digest(JSON.stringify(entry));
    const pending = await readJson<{ signature: string } | null>(journal, null);
    requireThat(!pending || pending.signature === signature, 'conflict', 'The rollback plan changed.');
    const hold = await confined(db, 'marker', true);
    const alreadyMoved = !!await exists(hold);
    if (entry.format >= 2) {
      requireThat(!alreadyMoved || pending, 'conflict', 'Unexpected rollback marker.');
      const header = await readJson<{ format: number; preview: string; storage: string; signature: string }>(alreadyMoved ? hold : legacy);
      requireThat(header.format === entry.format && (targetProject.token ? header.preview === targetProject.token : header.storage === marker.storage && header.signature === signature), 'conflict', 'The format marker changed.');
      if (alreadyMoved && await exists(path.join(original, 'rho')))
        requireThat(!await exists(legacy), 'conflict', 'An older writer reopened the project. Keep both versions.');
    }
    for (const row of entry.files) {
      requireThat(stageOf(row.name) <= entry.format, 'storage', 'Invalid backup manifest.');
      const held = await exists(await confined(original, row.name, true));
      requireThat(held || pending, 'conflict', 'Missing original file. Keep both versions.');
      await checkSource(held ? original : dir, row);
      if (held && (entry.format === 1 || !row.name.startsWith('rho/')))
        requireThat(!await exists(await confined(dir, row.name, true)), 'conflict', 'An older writer created records. Keep both copies.');
    }
    if (entry.format >= 2) {
      const held = await confined(original, 'rho', true);
      await verifyUnmigrated(await exists(held) ? held : legacy, await confined(db, 'state'), entry.format);
    }
    if (!pending) await atomicJson(journal, { signature });
    reached('intent');
    // Leave the barrier in place until every plugin record is back.
    for (const row of entry.files) {
      if (entry.format >= 2 && row.name.startsWith('rho/')) continue;
      const from = await confined(original, row.name, true);
      if (await exists(from)) await move(from, await confined(dir, row.name, true));
      reached('file');
    }
    if (entry.format >= 2) {
      if (!alreadyMoved) await move(legacy, hold);
      reached('marker');
      const source = await confined(original, 'rho', true);
      if (await exists(source)) await move(source, legacy);
      requireThat((await exists(legacy))?.isDirectory(), 'storage', 'Missing original directory.');
      reached('directory');
    }
    await move(db, path.join(dir, 'rolled-back-' + randomUUID()));
  } finally { await release(); }
}
