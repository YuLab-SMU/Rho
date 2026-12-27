import { requireThat } from '@rho-workspace/plugin-contracts';
import type { DatabaseSync } from 'node:sqlite';
import { nodeSqlite, sqliteFeatures } from '../sqlite.js';

export const storeLimits = {
  pending: 64, recordBytes: 16 * 1024 * 1024, transactionBytes: 64 * 1024 * 1024,
  databaseBytes: 1024 * 1024 * 1024, walBytes: 16 * 1024 * 1024, checkpointPages: 8192, retainEvents: 256,
  retainActivity: 256, backupDays: 7, cachedBytes: 8 * 1024 * 1024,
  idleCheckpointMs: 15_000, backupCheckMs: 3_600_000,
};
export type StoreLimits = typeof storeLimits;
export const applicationId = 0x52484f31;
export const recovery = 'Project records did not pass verification. Keep the database and its log together and recover from a checked backup.';
export function requireWal() {
  const sqlite = sqliteFeatures();
  requireThat(sqlite.wal, 'unavailable', 'Use a Node build with SQLite 3.51.3 or a fixed 3.50.7 or 3.44.6 branch.', { version: sqlite.version });
}
export function verify(db: DatabaseSync, format: number, identity?: string) {
  requireThat(db.prepare('PRAGMA application_id').get()?.application_id === applicationId &&
    db.prepare('PRAGMA user_version').get()?.user_version === format &&
    db.prepare('PRAGMA quick_check').get()?.quick_check === 'ok' &&
    (!identity || db.prepare('SELECT migration_id FROM origin WHERE singleton=1').get()?.migration_id === identity), 'storage', recovery);
}
export function reader(file: string, format: number, identity?: string) {
  requireWal();
  const db = new (nodeSqlite().DatabaseSync)(file, { readOnly: true });
  try {
    db.exec('PRAGMA trusted_schema=OFF; PRAGMA query_only=ON; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=1500');
    verify(db, format, identity);
    return db;
  } catch (err) { db.close(); throw err; }
}
export type WriterJob =
  | { op: 'commit'; owner: string; batch: import('@rho-workspace/plugin-contracts').StoreCommit;
      // Only the service can attach owners. A plugin commit is always
      // scoped to the owner supplied by ProjectStore.owner().
      metadata?: { owner: string; change: import('@rho-workspace/plugin-contracts').RecordChange }[];
      activity?: { entry: Record<string, unknown>; read: boolean } }
  | { op: 'seed'; cursor: number; events: any[]; activity: number }
  | { op: 'checkpoint' | 'idle-checkpoint' | 'close' }
  | { op: 'backup'; day?: string };
