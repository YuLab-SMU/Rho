import type { DatabaseSync } from 'node:sqlite';

export function sqliteCode(err: unknown) {
  const { errcode, code } = (err ?? {}) as { errcode?: number; code?: string };
  const primary: Record<number, string> = { 5: 'SQLITE_BUSY', 6: 'SQLITE_LOCKED', 11: 'SQLITE_CORRUPT', 26: 'SQLITE_NOTADB' };
  return errcode === undefined ? code : primary[errcode & 255] ?? code;
}

export function sqlitePolicy(version: string) {
  const [major, minor, patch] = version.split('.').map(Number);
  const level = major * 1_000_000 + minor * 1000 + patch;
  return {
    wal: level >= 3_051_003 || (major === 3 && (minor === 50 && patch >= 7 || minor === 44 && patch >= 6)),
    fts: level >= 3_054_000,
  };
}

// Probe the linked library, including system builds without FTS5 or trigram.
let detected: { version: string; wal: boolean; fts: boolean } | undefined;
export function sqliteFeatures() {
  if (detected) return detected;
  const db = new (nodeSqlite().DatabaseSync)(':memory:');
  try {
    const version = String(db.prepare('SELECT sqlite_version() AS v').get()!.v);
    const policy = sqlitePolicy(version);
    if (policy.fts) {
      try { db.exec("CREATE VIRTUAL TABLE probe USING fts5(body, tokenize='trigram')"); }
      catch { policy.fts = false; }
    }
    return detected = { version, ...policy };
  } finally { db.close(); }
}

export function transaction(db: DatabaseSync, body: () => void) {
  db.exec('BEGIN IMMEDIATE');
  try {
    body();
    db.exec('COMMIT');
  } catch (err) {
    if (db.isTransaction) db.exec('ROLLBACK');
    throw err;
  }
}

let sqlite: typeof import('node:sqlite') | undefined;

// Node 22 emits this one warning synchronously at first load. Hooks must
// keep stderr clean. Never mute warnings during a query or across an await.
export function nodeSqlite(): typeof import('node:sqlite') {
  if (sqlite) return sqlite;
  const emit = process.emitWarning;
  try {
    if (process.versions.node.startsWith('22.')) {
      process.emitWarning = function (...args: unknown[]) {
        if (args[0] === 'SQLite is an experimental feature and might change at any time'
            && args[1] === 'ExperimentalWarning') return;
        Reflect.apply(emit, process, args);
      } as typeof emit;
    }
    const module = process.getBuiltinModule('node:sqlite');
    if (!module) throw Error('This Node build does not include SQLite.');
    return sqlite = module as typeof import('node:sqlite');
  } finally {
    process.emitWarning = emit;
  }
}
