import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawnSync } from 'node:child_process';
import { sqliteFeatures, sqlitePolicy, sqliteCode } from '../dist/sqlite.js';
import { WorkGraphSqliteStore } from '../dist/graph/sqlite-store.js';

test('SQLite probe checks linked library, fixed WAL branches and extended error codes', () => {
  assert.equal(sqliteFeatures().version, process.versions.sqlite);
  for (const v of ['3.44.5', '3.45.0', '3.50.6', '3.51.2', 'invalid']) assert.equal(sqlitePolicy(v).wal, false, v);
  for (const v of ['3.44.6', '3.50.7', '3.51.3', '3.54.0']) assert.equal(sqlitePolicy(v).wal, true, v);
  assert.equal(sqlitePolicy('3.53.99').fts, false);
  assert.equal(sqlitePolicy('3.54.0').fts, true);
  for (const [errcode, name] of [[5, 'BUSY'], [6, 'LOCKED'], [11, 'CORRUPT'], [26, 'NOTADB']])
    assert.equal(sqliteCode({ errcode: 256 + errcode }), 'SQLITE_' + name);
});

test('cold search retains Unicode and literal wildcards across replacement, rollback and reopen', t => {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'rho-sqlite-'));
  const original = process.env.RHO_CACHE_DIR;
  process.env.RHO_CACHE_DIR = folder;
  let store = new WorkGraphSqliteStore(folder);
  t.after(() => {
    store.close();
    if (original === undefined) delete process.env.RHO_CACHE_DIR;
    else process.env.RHO_CACHE_DIR = original;
    fs.rmSync(folder, { recursive: true, force: true });
  });
  assert.equal(store.degradedInMemory, false);
  const cursor = { sourceKey: 's', producer: 'a', sessionId: 'b', filePath: 'c', inode: 'd', byteOffset: 1, mtimeMs: 1, title: 't', state: 'done', lastAt: '', updatedAt: 2 };
  const turn = { turnPk: 'k', sourceKey: 's', conversationId: 'b', conversationTitle: '标题', agent: 'a', turnId: 'q', ordinal: 1, sentAt: 2, endedAt: null, state: 'done', promptText: '数据比较', replyText: 'X_10%', turnJson: '{}' };
  store.upsertSessionIncremental(cursor, [turn], 1);
  assert.equal(store.searchColdTurns('数据比较').length, 1);
  assert.equal(store.searchColdTurns('X_10%').length, 1);
  assert.equal(store.searchColdTurns('%10%').length, 0);
  assert.throws(() => store.upsertSessionIncremental(cursor, [{ ...turn, turnJson: null }], 1));
  assert.equal(store.searchColdTurns('数据比较').length, 1);
  store.upsertSessionIncremental(cursor, [{ ...turn, promptText: 'replacement' }], 1);
  store.close();
  store = new WorkGraphSqliteStore(folder);
  assert.equal(store.searchColdTurns('数据比较').length, 0);
  assert.equal(store.searchColdTurns('replacement').length, 1);
  store.pruneMissingSources(new Set());
  assert.equal(store.searchColdTurns('replacement').length, 0);
});

test('only the built-in SQLite load warning is silent', () => {
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', `
    import { nodeSqlite } from './dist/sqlite.js';
    const emit = process.emitWarning;
    nodeSqlite();
    if (process.emitWarning !== emit) process.exit(1);
    process.emitWarning('other feature', 'ExperimentalWarning');
  `], { encoding: 'utf8' });
  assert.equal(result.status, 0);
  assert.match(result.stderr, /ExperimentalWarning: other feature/);
  assert.doesNotMatch(result.stderr, /ExperimentalWarning: SQLite/);
});
