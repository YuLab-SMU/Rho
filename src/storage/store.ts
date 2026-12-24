import fs from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { Worker } from 'node:worker_threads';
import type { DatabaseSync } from 'node:sqlite';
import { Fault, canonical, confined, digest, requireThat, type ProjectRecords, type StoredRecord, type StoreResult } from '@rho-workspace/plugin-contracts';
import { operationRule } from '../operations/definitions.js';
import { reader, requireWal, recovery, storeLimits, type StoreLimits, type WriterJob } from './policy.js';

type Pending = { resolve: (value: any) => void; reject: (reason: Error) => void };
type Options = {
  file: string; format: number; nonce: string; create?: boolean; identity?: string; limits?: Partial<StoreLimits>;
  stopAt?: string; onCommit?: (cursor: number) => void; today?: () => string;
};
const unknown = () => new Fault('unknown', 'The writer stopped. Reopen records and check the original receipt before deciding how to continue.');
const readerDelayWarning = 'A reader is delaying WAL checkpoint.';
export class ProjectStore {
  private db!: DatabaseSync;
  private worker!: Worker;
  private pending = new Map<number, Pending>();
  private serial = 0;
  private closed = false;
  private cache = new Map<string, { row: StoredRecord; bytes: number }>();
  private used = 0;
  private readonly limits;
  private readonly today;
  private dirty: string;
  private idleTimer?: ReturnType<typeof setTimeout>;
  private backupTimer?: ReturnType<typeof setInterval>;
  private idleRunning = false;
  private backupRunning = false;
  private backupDay?: string;
  private backupVersion = 0;
  warning?: string;
  get format() { return this.options.format; }
  private constructor(private options: Options) {
    this.limits = { ...storeLimits, ...options.limits };
    this.today = options.today ?? (() => new Date().toISOString().slice(0, 10));
    this.dirty = options.file + '.open';
    for (const [name, value] of Object.entries(this.limits))
      requireThat(Number.isSafeInteger(value) && value > 0, 'invalid', 'Invalid storage limit.', { limit: name });
  }
  // The caller has already verified the format and volume and holds the
  // project's service lease. Initialization never creates a missing live DB.
  static async open(options: Options) {
    const instance = new ProjectStore(options);
    await instance.start();
    return instance;
  }
  // Compute workers hold only a short-lived query-only connection. Never
  // start a writer, recover a runtime or create a missing store on a read.
  static async observe(root: string, format: number, immutable = false, identity?: string) {
    const file = await confined(root, '.rho/db/records.sqlite');
    for (const suffix of ['', '-wal', '-shm', '-journal']) {
      const stat = await fs.lstat(file + suffix).catch(e => { if (!suffix || e.code !== 'ENOENT') throw e; });
      requireThat(!stat || stat.isFile() && stat.nlink === 1, 'scope', recovery);
    }
    const view = new ProjectStore({ file, format, nonce: '' });
    view.db = reader(immutable ? pathToFileURL(file).href + '?immutable=1' : file, format, identity);
    return view;
  }
  private async start() {
    const { file, format, create, nonce, stopAt } = this.options;
    requireWal();
    const lock = path.resolve(file, '../../service.lock');
    requireThat(JSON.parse(await fs.readFile(lock, 'utf8')).nonce === nonce, 'conflict', 'Acquire the project lease first.');
    for (const suffix of ['', '-wal', '-shm', '.open', '-journal']) {
      const stat = await fs.lstat(file + suffix).catch(e => { if (e.code !== 'ENOENT') throw e; });
      requireThat(!stat || stat.isFile() && stat.nlink === 1 && !create, 'scope', recovery);
    }
    if (create) await (await fs.open(file, 'wx', 0o600)).close();
    else {
      const open = await fs.stat(this.dirty).catch(e => { if (e.code !== 'ENOENT') throw e; });
      if (open) requireThat(await fs.stat(file + '-wal').then(s => s.size > 0, () => false), 'storage', recovery);
      requireThat(await fs.stat(file).then(s => s.size > 0, () => false), 'storage', recovery);
    }
    const worker = this.worker = new Worker(new URL('./writer.js', import.meta.url), {
      workerData: { file, lock, create, identity: this.options.identity, nonce, format, limits: this.limits, stopAt }, execArgv: [],
    });
    try {
      await new Promise<void>((resolve, reject) => {
        const fail = () => {
          this.closed = true;
          this.stopTimers();
          reject(new Fault('storage', recovery));
          for (const promise of this.pending.values()) promise.reject(unknown());
          this.pending.clear();
        };
        worker.once('error', fail);
        worker.once('exit', fail);
        worker.on('message', message => {
          if (message.ready) return resolve();
          if (message.warning) { this.warning = message.warning; return; }
          const request = this.pending.get(message.id);
          if (!request) return;
          this.pending.delete(message.id);
          if (message.error) {
            const { kind, message: text, details } = message.error;
            request.reject(new Fault(kind, text, details));
          } else {
            request.resolve(message.value);
            if (message.value?.state === 'committed') {
              this.scheduleIdleCheckpoint();
              try { this.options.onCommit?.(message.value.cursor); }
              catch { this.warning = 'Notification failed after commit. Refresh the snapshot.'; }
            }
          }
        });
      });
      this.db = reader(file, format, this.options.identity);
      await fs.writeFile(this.dirty, nonce, { mode: 0o600 });
      this.backupTimer = setInterval(() => { void this.maybeAutoBackup(); }, this.limits.backupCheckMs);
      this.backupTimer.unref();
    } catch (e) { this.stopTimers(); this.db?.close(); await worker.terminate(); throw e; }
  }
  private stopTimers() {
    if (this.idleTimer) { clearTimeout(this.idleTimer); this.idleTimer = undefined; }
    if (this.backupTimer) { clearInterval(this.backupTimer); this.backupTimer = undefined; }
  }
  private scheduleIdleCheckpoint() {
    if (this.closed || !this.worker) return;
    if (this.idleTimer) clearTimeout(this.idleTimer);
    this.idleTimer = setTimeout(() => {
      this.idleTimer = undefined;
      void this.runIdleCheckpoint();
    }, this.limits.idleCheckpointMs);
    this.idleTimer.unref();
  }
  private async runIdleCheckpoint() {
    if (this.closed || !this.worker || this.idleRunning || this.pending.size) return;
    this.idleRunning = true;
    let complete = true;
    try {
      const result = await this.run<{ complete: boolean }>({ op: 'idle-checkpoint' });
      complete = result.complete;
      if (complete && this.warning === readerDelayWarning) this.warning = undefined;
    } catch {
      return;
    } finally {
      this.idleRunning = false;
    }
    if (this.closed) return;
    if (!complete) this.scheduleIdleCheckpoint();
    else void this.maybeAutoBackup();
  }
  private async maybeAutoBackup() {
    if (this.closed || !this.worker || !this.db?.isOpen || this.backupRunning || this.pending.size) return;
    const day = this.today();
    if (day === this.backupDay) return;
    let version: number;
    try { version = this.revision().version; } catch { return; }
    if (version <= this.backupVersion) return;
    this.backupRunning = true;
    try {
      await this.backup(day);
    } catch {
      this.warning = 'Automatic daily backup failed. Run rho storage backup after stopping the service.';
    } finally {
      this.backupRunning = false;
    }
  }
  private async run<T>(job: WriterJob): Promise<T> {
    requireThat(this.worker, 'scope', 'The record view is read-only.');
    requireThat(!this.closed, 'unavailable', 'Reopen the project store.');
    requireThat(job.op === 'close' || this.pending.size < this.limits.pending, 'limit',
      'The project writer queue is full. Pending changes will complete.', { limit: 'pending' });
    requireThat(Buffer.byteLength(JSON.stringify(job)) <= this.limits.transactionBytes, 'limit',
      'The transaction exceeds the writer queue byte budget.', { limit: 'transactionBytes' });
    return new Promise<T>((resolve, reject) => {
      const id = ++this.serial;
      this.pending.set(id, { resolve, reject });
      try { this.worker.postMessage({ id, job }); }
      catch (e) { this.pending.delete(id); reject(e); }
    });
  }
  // All reads run on the private read-only connection. A version is unique
  // across deletion and recreation. Never share mutable values with callers.
  private read(owner: string, kind: string, id: string): StoredRecord | null {
    const key = JSON.stringify([owner, kind, id]);
    const cached = this.cache.get(key);
    if (cached) {
      const current = this.db.prepare('SELECT version FROM record WHERE owner=? AND kind=? AND id=?').get(owner, kind, id);
      if (current?.version === cached.row.version) return structuredClone(cached.row);
      this.cache.delete(key);
      this.used -= cached.bytes;
    }
    const value = this.db.prepare('SELECT parent, version, body FROM record WHERE owner=? AND kind=? AND id=?').get(owner, kind, id);
    if (!value) return null;
    const bytes = Buffer.byteLength(String(value.body));
    const row: StoredRecord = { kind, id, version: Number(value.version), body: JSON.parse(String(value.body)),
      ...(value.parent !== null ? { parent: String(value.parent) } : {}) };
    if (bytes > this.limits.cachedBytes) return row;
    while (this.used + bytes > this.limits.cachedBytes) {
      const [first, old] = this.cache.entries().next().value!;
      this.cache.delete(first);
      this.used -= old.bytes;
    }
    this.cache.set(key, { row, bytes });
    this.used += bytes;
    return structuredClone(row);
  }
  ids(owner: string, kind: string) {
    return this.db.prepare('SELECT id FROM record WHERE owner=? AND kind=? ORDER BY seq')
      .all(owner, kind).map(row => String(row.id));
  }
  owner(owner: string): ProjectRecords {
    requireThat(/^[a-z][a-z0-9-]{0,63}$/.test(owner), 'invalid', 'Expected a registered record owner.');
    return {
      read: (kind, id) => this.read(owner, kind, id),
      list: (kind, parent) => {
        const stmt = this.db.prepare('SELECT id,version,parent,body FROM record WHERE owner=? AND kind=?' +
          (parent === undefined ? '' : ' AND parent=?') + ' ORDER BY seq');
        return stmt.all(owner, kind, ...(parent === undefined ? [] : [parent])).map(row => ({
          kind, id: String(row.id), version: Number(row.version), body: JSON.parse(String(row.body)),
          ...(row.parent !== null ? { parent: String(row.parent) } : {}),
        }));
      },
      commit: batch => this.run<StoreResult>({ op: 'commit', owner, batch }),
    };
  }
  // The application, never a plugin, combines scoped changes and the
  // corresponding invalidations into one durable writer job.
  publishMetadata(updates: { owner: string; name: string; expected: number | null; body: unknown }[],
      events: { type: string; subject: string; principal?: string }[]) {
    requireThat(this.options.format === 4, 'invalid', 'Expected metadata records.');
    return this.run<StoreResult>({
      op: 'commit', owner: 'rho',
      metadata: updates.map(({ owner, name, expected, body }) => ({ owner, change: { kind: 'metadata', id: name, expected, body } })),
      batch: { changes: [], events },
    });
  }
  // A restore can touch multiple metadata owners. The service supplies
  // all versions captured before staging files. Plugins have no such port.
  commitMetadata(changeId: string, updates: { owner: string; name: string; expected: number | null; body: unknown }[], report?: unknown) {
    requireThat(this.options.format === 4 && changeId, 'invalid', 'Use the metadata format and a stable change ID.');
    return this.run<StoreResult>({
      op: 'commit', owner: 'rho',
      metadata: updates.map(({ owner, name, expected, body }) => ({ owner, change: { kind: 'metadata', id: name, expected, body } })),
      batch: { changes: [], events: [{ type: 'workspace.restored', subject: changeId }],
        receipt: { changeId: 'restore:' + changeId, digest: digest(canonical(updates)), result: { changeId, report } } },
    });
  }
  snapshot<T>(read: () => T) {
    this.db.exec('BEGIN');
    try {
      const result = read();
      requireThat(!(result instanceof Promise), 'invalid', 'Record snapshots must finish synchronously.');
      return result;
    } finally { this.db.exec('ROLLBACK'); }
  }
  revision() {
    const row = this.db.prepare('SELECT * FROM revision').get()!;
    return { version: Number(row.version), cursor: Number(row.cursor), activity: Number(row.activity) };
  }
  events(projectId: string, after = 0) {
    return this.db.prepare('SELECT * FROM event WHERE cursor>? ORDER BY cursor').all(after).map(e => {
      return { cursor: Number(e.cursor), type: String(e.type), subject: String(e.subject), at: String(e.at), projectId: e.project_id == null ? projectId : String(e.project_id),
        ...(e.principal === null ? {} : { principal: String(e.principal) }) };
    });
  }
  receipt(owner: string, id: string) {
    const row = this.db.prepare('SELECT digest,result FROM receipt WHERE owner=? AND change_id=?').get(owner, id);
    return row && { digest: String(row.digest), result: JSON.parse(String(row.result)) };
  }
  activity(entry: { principal: string; method: string; at: string; outcome: string }) {
    const read = entry.principal.startsWith('agent:') && operationRule(entry.method)?.effect === 'read';
    return this.run<StoreResult>({ op: 'commit', owner: 'rho', activity: { entry, read },
      batch: { changes: [], events: [{ type: 'activity.changed', subject: entry.method }] } });
  }
  seed(cursor: number, events: unknown[], activity: number) {
    return this.run<void>({ op: 'seed', cursor, events, activity });
  }
  async backup(day?: string) {
    const target = day ?? this.today();
    const version = this.revision().version;
    const name = await this.run<string>({ op: 'backup', day: target });
    this.backupDay = target;
    this.backupVersion = Math.max(this.backupVersion, version);
    return name;
  }
  checkpoint() { return this.run<void>({ op: 'checkpoint' }); }
  async close() {
    this.stopTimers();
    if (this.db?.isOpen) this.db.close();
    this.cache.clear();
    this.used = 0;
    if (this.closed || !this.worker) return;
    const ended = new Promise<void>(resolve => this.worker.once('exit', () => resolve()));
    const closing = this.run<void>({ op: 'close' });
    this.closed = true;
    try { await closing; await fs.rm(this.dirty, { force: true }); }
    finally { await ended; }
  }
}
