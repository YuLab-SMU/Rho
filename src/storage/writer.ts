import { parentPort, workerData } from 'node:worker_threads';
import { existsSync, readFileSync, statSync, readdirSync, unlinkSync, chmodSync, lstatSync, mkdtempSync, rmSync, renameSync } from 'node:fs';
import path from 'node:path';
import { Fault, now, requireThat, type RecordKey, type StoreResult } from '@rho-workspace/plugin-contracts';
import { nodeSqlite, transaction } from '../sqlite.js';
import { applicationId, type WriterJob, type StoreLimits, verify, requireWal, recovery } from './policy.js';

const output = parentPort!;
const { file, lock, nonce, format, create, identity, limits, stopAt } = workerData as {
  file: string; lock: string; nonce: string; format: number; create: boolean; identity?: string; limits: StoreLimits; stopAt?: string;
};
const inject = (point: string) => { if (stopAt === point) process.exit(77); };
const owns = () => requireThat(JSON.parse(readFileSync(lock, 'utf8')).nonce === nonce, 'conflict', 'The project writer lease changed.');
requireWal();
owns();
requireThat(create || existsSync(file), 'storage', recovery);
const db = new (nodeSqlite().DatabaseSync)(file);
db.exec('PRAGMA trusted_schema=OFF; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1500');
// Small cells and turn updates touch several independent B-trees. Keep
// those writes bounded to 1 KiB pages before entering WAL mode.
if (create) db.exec('PRAGMA page_size=1024; PRAGMA auto_vacuum=INCREMENTAL');
else verify(db, format, identity);
requireThat(db.prepare('PRAGMA journal_mode=WAL').get()?.journal_mode === 'wal', 'storage', 'WAL is unavailable on this volume.');
db.exec('PRAGMA synchronous=FULL; PRAGMA fullfsync=ON; PRAGMA wal_autocheckpoint=' + limits.checkpointPages);
const pageSize = Number(db.prepare('PRAGMA page_size').get()!.page_size);
// The WAL can retain its old length after checkpoint. On reuse, shrink
// that spare space below the read-activity trigger. Active frames and
// pinned snapshots remain under SQLite's control.
const checkpointBytes = limits.checkpointPages * pageSize;
db.exec('PRAGMA journal_size_limit=' + Math.floor(Math.min(limits.walBytes, checkpointBytes) / 2));
db.exec('PRAGMA max_page_count=' + Math.max(1, Math.floor(limits.databaseBytes / pageSize)));
if (create) transaction(db, () => {
  db.exec('PRAGMA application_id=' + applicationId + '; PRAGMA user_version=' + format);
  db.exec([
    'CREATE TABLE origin(singleton INTEGER PRIMARY KEY CHECK(singleton=1), migration_id TEXT NOT NULL)',
    'CREATE TABLE revision(singleton INTEGER PRIMARY KEY CHECK(singleton=1), version INTEGER, cursor INTEGER, activity INTEGER)',
    'INSERT INTO revision VALUES(1,0,0,0)',
    'CREATE TABLE record(seq INTEGER PRIMARY KEY, owner TEXT NOT NULL, kind TEXT NOT NULL, id TEXT NOT NULL, parent TEXT, version INTEGER NOT NULL, body TEXT NOT NULL, UNIQUE(owner,kind,id))',
    'CREATE INDEX children ON record(owner,kind,parent,seq)',
    'CREATE TABLE event(cursor INTEGER PRIMARY KEY, type TEXT NOT NULL, subject TEXT NOT NULL, principal TEXT, at TEXT NOT NULL, project_id TEXT)',
    'CREATE TABLE receipt(owner TEXT, change_id TEXT, digest TEXT NOT NULL, result TEXT NOT NULL, at TEXT NOT NULL, PRIMARY KEY(owner,change_id))',
  ].join(';'));
  db.prepare('INSERT INTO origin VALUES(1,?)').run(identity ?? '');
});
verify(db, format, identity);
const clock = db.prepare('SELECT * FROM revision');
const update = db.prepare('UPDATE revision SET version=?,cursor=?,activity=?');
const check = db.prepare('SELECT version FROM record WHERE owner=? AND kind=? AND id=?');
const put = db.prepare('INSERT INTO record(owner,kind,id,parent,version,body) VALUES (?,?,?,?,?,?) ON CONFLICT(owner,kind,id) DO UPDATE SET parent=excluded.parent,version=excluded.version,body=excluded.body');
const remove = db.prepare('DELETE FROM record WHERE owner=? AND kind=? AND id=?');
const emit = db.prepare('INSERT INTO event VALUES(?,?,?,?,?,?)');
const receipt = db.prepare('SELECT digest,result FROM receipt WHERE owner=? AND change_id=?');
const remember = db.prepare('INSERT INTO receipt VALUES(?,?,?,?,?)');
const trimEvents = db.prepare('DELETE FROM event WHERE cursor<=?');
function encoded(value: unknown) {
  const text = JSON.stringify(value);
  requireThat(text !== undefined && Buffer.byteLength(text) <= limits.recordBytes, 'limit', 'Store large content in a file.', { limit: 'recordBytes' });
  return text;
}

function commit(job: Extract<WriterJob, { op: 'commit' }>): StoreResult {
  const { owner, batch: { changes, events = [], receipt: request }, activity } = job;
  if (request) {
    const old = receipt.get(owner, request.changeId);
    if (old) return old.digest === request.digest ? { state: 'repeated', result: JSON.parse(String(old.result)) } :
      { state: 'conflict', changeId: request.changeId };
  }
  const rows = job.metadata ?? changes.map(change => ({ owner, change }));
  const stale: RecordKey[] = [], keys = new Set<string>();
  for (const { owner, change: { kind, id, expected } } of rows) {
    const key = JSON.stringify([owner, kind, id]);
    requireThat(kind && id && !keys.has(key), 'invalid', 'Each record must have one identity and one write per commit.');
    keys.add(key);
    if ((check.get(owner, kind, id)?.version ?? null) !== expected) stale.push({ kind, id });
  }
  if (stale.length) return { state: 'stale', records: stale };
  const before = clock.get()!;
  const version = Number(before.version) + 1;
  let cursor = Number(before.cursor), last = Number(before.activity);
  for (const { owner, change: { kind, id, parent, body } } of rows) {
    if (body === null) remove.run(owner, kind, id);
    else put.run(owner, kind, id, parent ?? null, version, encoded(body));
    inject('row');
  }
  if (activity) {
    ++last;
    put.run('rho', 'activity', String(last), null, version, encoded({ ...activity.entry, cursor: last }));
    remove.run('rho', 'activity', String(last - limits.retainActivity));
  }
  for (const event of events) {
    emit.run(++cursor, event.type, event.subject, event.principal ?? null, now(), null);
    inject('event');
  }
  if (events.length) trimEvents.run(cursor - limits.retainEvents);
  if (request) {
    remember.run(owner, request.changeId, request.digest, encoded(request.result), now());
    inject('receipt');
  }
  update.run(version, cursor, last);
  owns();
  inject('before-commit');
  return { state: 'committed', version, cursor };
}

function backup(day?: string) {
  const stamp = day ?? now().slice(0, 10);
  requireThat(/^\d{4}-\d{2}-\d{2}$/.test(stamp), 'invalid', 'Expected a YYYY-MM-DD backup date.');
  const name = 'backup-' + stamp + '.sqlite';
  const dir = path.dirname(file), target = path.join(dir, name);
  const checkCopy = (path: string) => {
    const stat = lstatSync(path);
    requireThat(stat.isFile() && stat.nlink === 1, 'scope', recovery);
    for (const suffix of ['-wal', '-shm', '-journal'])
      requireThat(!lstatSync(path + suffix, { throwIfNoEntry: false }), 'scope', recovery);
    const copy = new (nodeSqlite().DatabaseSync)(path, { readOnly: true });
    try { verify(copy, format, identity); } finally { copy.close(); }
  };
  if (lstatSync(target, { throwIfNoEntry: false })) checkCopy(target);
  else {
    // Do not publish partial backups when interrupted, or follow an existing
    // link while creating a new file. Only retire old backups after readback.
    const staging = mkdtempSync(path.join(dir, 'backup-tmp-'));
    try {
      const temp = path.join(staging, name);
      db.prepare('VACUUM INTO ?').run(temp);
      chmodSync(temp, 0o600);
      checkCopy(temp);
      owns();
      requireThat(!lstatSync(target, { throwIfNoEntry: false }), 'conflict', 'Backup target changed.');
      renameSync(temp, target);
    } finally { rmSync(staging, { recursive: true, force: true }); }
  }
  const names = readdirSync(dir).filter(f => /^backup-\d{4}-\d{2}-\d{2}\.sqlite$/.test(f)).sort().reverse();
  for (const old of names.slice(limits.backupDays)) unlinkSync(path.join(dir, old));
  return name;
}
function checkpoint() {
  const row = db.prepare('PRAGMA wal_checkpoint(TRUNCATE)').get()!;
  requireThat(!row.busy, 'conflict', 'A reader still holds a snapshot. Keep the WAL with the database.');
}
function idleCheckpoint() {
  const bytes = statSync(file + '-wal', { throwIfNoEntry: false })?.size ?? 0;
  if (!bytes) return { complete: true };
  const row = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()!;
  if (row.busy || row.log !== row.checkpointed) {
    output.postMessage({ warning: 'A reader is delaying WAL checkpoint.' });
    return { complete: false };
  }
  return { complete: true };
}
function execute(job: WriterJob) {
  // When the project itself was deleted, release unlinked handles without
  // recreating the directory or trying to recover an absent lease.
  if (job.op === 'close' && !existsSync(file) && !existsSync(lock)) { db.close(); return; }
  owns();
  if (job.op === 'checkpoint') return checkpoint();
  if (job.op === 'idle-checkpoint') return idleCheckpoint();
  if (job.op === 'close') { try { checkpoint(); } finally { db.close(); } return; }
  if (job.op === 'backup') return backup(job.day);
  if (job.op === 'seed') return transaction(db, () => {
    requireThat(create, 'conflict', 'Seed only an unpublished store.');
    db.exec('DELETE FROM event');
    for (const e of job.events) emit.run(e.cursor, e.type, e.subject, e.principal ?? null, e.at, e.projectId ?? null);
    update.run(clock.get()!.version!, job.cursor, job.activity);
  });
  if (job.op !== 'commit') throw new Fault('invalid', 'Unknown storage request.');
  // Only observational activity has relaxed durability. It cannot carry any
  // record change or receipt. All owner commits run with FULL synchronization.
  const relaxed = job.activity?.read;
  if (relaxed) {
    requireThat(job.owner === 'rho' && !job.batch.receipt && !job.batch.changes.length &&
      job.batch.events?.length === 1 && job.batch.events[0].type === 'activity.changed', 'invalid', 'Only read activity may defer disk synchronization.');
    db.exec('PRAGMA synchronous=NORMAL; PRAGMA wal_autocheckpoint=0');
  }
  try {
    let result!: StoreResult;
    transaction(db, () => { result = commit(job); });
    inject('after-commit');
    return result;
  } finally {
    if (relaxed) db.exec('PRAGMA synchronous=FULL; PRAGMA wal_autocheckpoint=' + limits.checkpointPages);
  }
}

output.on('message', ({ id, job }: { id: number; job: WriterJob }) => {
  try {
    const value = execute(job);
    output.postMessage({ id, value });
    if (job.op === 'commit') {
      const bytes = statSync(file + '-wal', { throwIfNoEntry: false })?.size ?? 0;
      if (bytes >= limits.walBytes || job.activity?.read && bytes >= checkpointBytes) {
        const row = db.prepare('PRAGMA wal_checkpoint(PASSIVE)').get()!;
        if (row.busy || row.log !== row.checkpointed) output.postMessage({ warning: 'A reader is delaying WAL checkpoint.' });
        else if (bytes >= limits.walBytes) db.exec('PRAGMA wal_checkpoint(TRUNCATE)');
      }
    }
  } catch (error) {
    const full = (Number((error as { errcode?: number }).errcode) & 255) === 13;
    const e = error instanceof Fault ? error : new Fault(full ? 'limit' : 'storage',
      full ? 'Database or disk is full. Export the records or free space.' : recovery);
    output.postMessage({ id, error: { kind: e.kind, message: e.message, details: e.details } });
  } finally { if (job.op === 'close') output.close(); }
});
// A crash before the first application write must still leave a WAL.
if (!create && !statSync(file + '-wal', { throwIfNoEntry: false })?.size)
  db.exec('PRAGMA user_version=' + format);
output.postMessage({ ready: true });
