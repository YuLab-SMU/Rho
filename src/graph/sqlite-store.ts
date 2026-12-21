import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import type Database from 'better-sqlite3';

// Disposable derived L1 index stored in local user cache (`workGraphCachePath(projectRoot)`)
// rather than `<projectRoot>/.rho/cache/` so SQLite WAL/SHM files never sit on shared NFS/Lustre
// mounts. Holds only recomputable caches (session cursors, normalized turns, FTS5 index, script ASTs).
// Durable claim provenance lives separately at `<projectRoot>/.rho/rho/claims-ledger.json`;
// `claim_birth_ledger` methods remain only for legacy migration and direct unit-test backends.
// If native `better-sqlite3` cannot load (e.g. older cluster glibc), degrades cleanly to an
// in-memory Map store instead of crashing the CLI or server.

export function workGraphCacheDir(): string {
  const override = process.env.RHO_CACHE_DIR?.trim();
  if (override) return path.join(path.resolve(override), 'work-graph');
  if (process.platform === 'darwin') return path.join(os.homedir(), 'Library', 'Caches', 'rho', 'work-graph');
  if (process.platform === 'win32') {
    const base = process.env.LOCALAPPDATA?.trim() || path.join(os.homedir(), 'AppData', 'Local');
    return path.join(base, 'rho', 'cache', 'work-graph');
  }
  const xdg = process.env.XDG_CACHE_HOME?.trim() || path.join(os.homedir(), '.cache');
  return path.join(xdg, 'rho', 'work-graph');
}

export function workGraphCachePath(projectRoot: string): string {
  let canonical = path.resolve(projectRoot);
  try { canonical = fs.realpathSync(projectRoot); } catch { /* fall back to resolved path */ }
  const hash = createHash('sha256').update(canonical).digest('hex').slice(0, 24);
  return path.join(workGraphCacheDir(), `${hash}.sqlite`);
}

type BetterSqliteCtor = typeof Database;
let cachedSqliteCtor: BetterSqliteCtor | null | undefined;
function loadBetterSqliteCtor(): BetterSqliteCtor | null {
  if (process.env.RHO_SQLITE_FORCE_MEMORY === '1') return null;
  if (cachedSqliteCtor !== undefined) return cachedSqliteCtor;
  try {
    const mod = createRequire(import.meta.url)('better-sqlite3') as BetterSqliteCtor;
    cachedSqliteCtor = typeof mod === 'function' ? mod : null;
  } catch {
    cachedSqliteCtor = null;
  }
  return cachedSqliteCtor;
}

export const WORK_GRAPH_SCHEMA_VERSION = 202;
const MIN_SQLITE_VERSION: [number, number, number] = [3, 54, 0];

export interface SessionCursorRow {
  sourceKey: string;
  producer: string;
  sessionId: string;
  filePath: string;
  inode: string;
  byteOffset: number;
  mtimeMs: number;
  title: string;
  state: string;
  lastAt: string;
  updatedAt: number;
}

export interface NormalizedTurnRow {
  turnPk: string;
  sourceKey: string;
  conversationId: string;
  conversationTitle: string;
  agent: string;
  turnId: string;
  ordinal: number;
  sentAt: number;
  endedAt: number | null;
  state: string;
  promptText: string;
  replyText: string;
  turnJson: string;
}

export interface ScriptAstRow {
  contentSha256: string;
  language: import('./ast-lineage.js').AstScriptLanguage;
  staticReads: string[];
  staticWrites: string[];
  parsedAt: number;
}

export interface ClaimLedgerRow {
  anchorHash: string;
  lineKey: string;
  claimId: string;
  kind: 'finding' | 'choice';
  exactQuote: string;
  prefixQuote: string;
  suffixQuote: string;
  substantiveSig: string;
  firstSeenAt: number;
  firstSeenTurn: string | null;
  firstSeenStep: string | null;
  substantiveAt: number;
  substantiveTurn: string | null;
  substantiveStep: string | null;
  boundResourcesJson: string;
  lastLine: number;
  updatedAt: number;
}

function parseVersion(v: string): [number, number, number] {
  const parts = v.trim().split('.').map(n => Number.parseInt(n, 10) || 0);
  return [parts[0] ?? 0, parts[1] ?? 0, parts[2] ?? 0];
}

function versionAtLeast(actual: [number, number, number], min: [number, number, number]): boolean {
  for (let i = 0; i < 3; i++) {
    if (actual[i]! > min[i]!) return true;
    if (actual[i]! < min[i]!) return false;
  }
  return true;
}

const DDL = `
CREATE TABLE IF NOT EXISTS session_cursors (
  source_key TEXT PRIMARY KEY,
  producer TEXT NOT NULL,
  session_id TEXT NOT NULL,
  file_path TEXT NOT NULL,
  inode TEXT NOT NULL,
  byte_offset INTEGER NOT NULL,
  mtime_ms INTEGER NOT NULL,
  title TEXT NOT NULL,
  state TEXT NOT NULL,
  last_at TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS normalized_turns (
  turn_pk TEXT PRIMARY KEY,
  source_key TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  conversation_title TEXT NOT NULL,
  agent TEXT NOT NULL,
  turn_id TEXT NOT NULL,
  ordinal INTEGER NOT NULL,
  sent_at INTEGER NOT NULL,
  ended_at INTEGER,
  state TEXT NOT NULL,
  prompt_text TEXT NOT NULL,
  reply_text TEXT NOT NULL,
  turn_json TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_turns_source ON normalized_turns(source_key, ordinal);
CREATE INDEX IF NOT EXISTS idx_turns_conv ON normalized_turns(conversation_id, sent_at);

CREATE VIRTUAL TABLE IF NOT EXISTS turns_fts USING fts5(
  turn_pk UNINDEXED,
  conversation_id UNINDEXED,
  conversation_title,
  prompt_text,
  reply_text,
  tokenize = 'trigram'
);

CREATE TABLE IF NOT EXISTS script_ast_lineage (
  content_sha256 TEXT PRIMARY KEY,
  language TEXT NOT NULL,
  static_reads_json TEXT NOT NULL,
  static_writes_json TEXT NOT NULL,
  parsed_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS claim_birth_ledger (
  anchor_hash TEXT PRIMARY KEY,
  line_key TEXT NOT NULL,
  claim_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  exact_quote TEXT NOT NULL,
  prefix_quote TEXT NOT NULL,
  suffix_quote TEXT NOT NULL,
  substantive_sig TEXT NOT NULL,
  first_seen_at INTEGER NOT NULL,
  first_seen_turn TEXT,
  first_seen_step TEXT,
  substantive_at INTEGER NOT NULL,
  substantive_turn TEXT,
  substantive_step TEXT,
  bound_resources_json TEXT NOT NULL,
  last_line INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ledger_line ON claim_birth_ledger(line_key);
`;

export class WorkGraphSqliteStore {
  readonly dbPath: string;
  private db: Database.Database | null;
  readonly sqliteVersion: string;
  readonly degradedInMemory: boolean;
  rebuiltOnOpen = false;
  // In-memory fallback stores used only when native better-sqlite3 cannot load or open.
  private readonly memCursors = new Map<string, SessionCursorRow>();
  private readonly memTurns = new Map<string, NormalizedTurnRow>();
  private readonly memAsts = new Map<string, ScriptAstRow>();
  private readonly memClaims = new Map<string, ClaimLedgerRow>();

  constructor(projectRoot: string) {
    this.dbPath = workGraphCachePath(projectRoot);
    const ctor = loadBetterSqliteCtor();
    if (!ctor) {
      this.db = null;
      this.degradedInMemory = true;
      this.sqliteVersion = 'in-memory-fallback';
      return;
    }
    try {
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
      const opened = this.openOrRecover(ctor);
      this.db = opened.db;
      this.sqliteVersion = opened.version;
      this.degradedInMemory = false;
    } catch (err) {
      if (err instanceof Error && err.message.includes('below minimum required 3.54.0')) throw err;
      this.db = null;
      this.degradedInMemory = true;
      this.sqliteVersion = 'in-memory-fallback';
    }
  }

  private openOrRecover(SqliteCtor: BetterSqliteCtor): { db: Database.Database; version: string } {
    // Cache version changes must never discard an unmigrated claim ledger.
    // Keep one damaged generation for recovery. Contention is not corruption.
    const preserveDamagedCache = () => {
      if (fs.existsSync(this.dbPath + '.invalid')) throw Error('A previous damaged graph cache still needs recovery.');
      for (const suffix of ['', '-wal', '-shm']) {
        if (fs.existsSync(this.dbPath + suffix)) fs.renameSync(this.dbPath + suffix, this.dbPath + '.invalid' + suffix);
      }
    };
    const checkMagicHeader = (): boolean => {
      try {
        const st = fs.statSync(this.dbPath);
        if (st.size === 0) return true;
        if (st.size < 16) return false;
        const fd = fs.openSync(this.dbPath, 'r');
        try {
          const buf = Buffer.alloc(16);
          const n = fs.readSync(fd, buf, 0, 16, 0);
          return n === 16 && buf.toString('utf8') === 'SQLite format 3\0';
        } finally {
          fs.closeSync(fd);
        }
      } catch {
        return true;
      }
    };
    if (!checkMagicHeader()) {
      this.rebuiltOnOpen = true;
      preserveDamagedCache();
    }
    const initDb = (allowRetry: boolean): { db: Database.Database; version: string } => {
      let db: Database.Database | null = null;
      try {
        db = new SqliteCtor(this.dbPath);
        const vRow = db.prepare('SELECT sqlite_version() AS v').get() as { v: string };
        const parsed = parseVersion(vRow.v);
        if (!versionAtLeast(parsed, MIN_SQLITE_VERSION)) {
          db.close();
          throw new Error(`SQLite ${vRow.v} is below minimum required 3.54.0 for FTS5 safety`);
        }
        db.pragma('journal_mode = WAL');
        db.pragma('synchronous = NORMAL');
        db.pragma('foreign_keys = ON');
        db.pragma('busy_timeout = 2500');
        db.pragma('temp_store = MEMORY');

        const userVersion = Number(db.pragma('user_version', { simple: true }) ?? 0);
        if (userVersion !== WORK_GRAPH_SCHEMA_VERSION) {
          if (userVersion !== 0) this.rebuiltOnOpen = true;
          db.exec(`
            DROP TABLE IF EXISTS turns_fts;
            DROP TABLE IF EXISTS normalized_turns;
            DROP TABLE IF EXISTS session_cursors;
            DROP TABLE IF EXISTS script_ast_lineage;
          `);
          db.exec(DDL);
          db.pragma(`user_version = ${WORK_GRAPH_SCHEMA_VERSION}`);
        } else {
          // Verify tables exist and header is readable
          db.prepare('SELECT count(*) FROM session_cursors').get();
          db.exec(DDL);
        }
        return { db, version: vRow.v };
      } catch (err) {
        try { db?.close(); } catch { /* ignore */ }
        if (!allowRetry || !['SQLITE_CORRUPT', 'SQLITE_NOTADB'].includes((err as NodeJS.ErrnoException).code ?? '')) throw err;
        this.rebuiltOnOpen = true;
        preserveDamagedCache();
        return initDb(false);
      }
    };
    return initDb(true);
  }

  private ensureHealthy(): Database.Database | null {
    if (this.degradedInMemory) return null;
    if (!this.db || !this.db.open || !fs.existsSync(this.dbPath)) {
      try { this.db?.close(); } catch { /* ignore */ }
      const ctor = loadBetterSqliteCtor();
      if (!ctor) {
        this.db = null;
        return null;
      }
      fs.mkdirSync(path.dirname(this.dbPath), { recursive: true });
      this.rebuiltOnOpen = true;
      const opened = this.openOrRecover(ctor);
      this.db = opened.db;
    }
    return this.db;
  }

  getCursor(sourceKey: string): SessionCursorRow | null {
    const db = this.ensureHealthy();
    if (!db) return this.memCursors.get(sourceKey) ?? null;
    const row = db.prepare(`
      SELECT source_key AS sourceKey, producer, session_id AS sessionId, file_path AS filePath,
             inode, byte_offset AS byteOffset, mtime_ms AS mtimeMs, title, state, last_at AS lastAt, updated_at AS updatedAt
      FROM session_cursors WHERE source_key = ?
    `).get(sourceKey) as SessionCursorRow | undefined;
    return row ?? null;
  }

  listCursors(): SessionCursorRow[] {
    const db = this.ensureHealthy();
    if (!db) return [...this.memCursors.values()];
    return db.prepare(`
      SELECT source_key AS sourceKey, producer, session_id AS sessionId, file_path AS filePath,
             inode, byte_offset AS byteOffset, mtime_ms AS mtimeMs, title, state, last_at AS lastAt, updated_at AS updatedAt
      FROM session_cursors
    `).all() as SessionCursorRow[];
  }

  upsertSessionIncremental(cursor: SessionCursorRow, turns: readonly NormalizedTurnRow[], replaceFromOrdinal: number): void {
    const db = this.ensureHealthy();
    if (!db) {
      for (const [pk, t] of this.memTurns.entries()) {
        if (t.sourceKey === cursor.sourceKey && t.ordinal >= replaceFromOrdinal) this.memTurns.delete(pk);
      }
      this.memCursors.set(cursor.sourceKey, { ...cursor });
      for (const turn of turns) this.memTurns.set(turn.turnPk, { ...turn });
      return;
    }
    const tx = db.transaction(() => {
      const stalePks = db.prepare(
        'SELECT turn_pk FROM normalized_turns WHERE source_key = ? AND ordinal >= ?',
      ).all(cursor.sourceKey, replaceFromOrdinal) as Array<{ turn_pk: string }>;
      if (stalePks.length) {
        const delTurn = db.prepare('DELETE FROM normalized_turns WHERE turn_pk = ?');
        const delFts = db.prepare('DELETE FROM turns_fts WHERE turn_pk = ?');
        for (const { turn_pk } of stalePks) {
          delTurn.run(turn_pk);
          delFts.run(turn_pk);
        }
      }
      db.prepare(`
        INSERT INTO session_cursors (source_key, producer, session_id, file_path, inode, byte_offset, mtime_ms, title, state, last_at, updated_at)
        VALUES (@sourceKey, @producer, @sessionId, @filePath, @inode, @byteOffset, @mtimeMs, @title, @state, @lastAt, @updatedAt)
        ON CONFLICT(source_key) DO UPDATE SET
          producer = excluded.producer,
          session_id = excluded.session_id,
          file_path = excluded.file_path,
          inode = excluded.inode,
          byte_offset = excluded.byte_offset,
          mtime_ms = excluded.mtime_ms,
          title = excluded.title,
          state = excluded.state,
          last_at = excluded.last_at,
          updated_at = excluded.updated_at
      `).run(cursor);

      const insTurn = db.prepare(`
        INSERT OR REPLACE INTO normalized_turns
          (turn_pk, source_key, conversation_id, conversation_title, agent, turn_id, ordinal, sent_at, ended_at, state, prompt_text, reply_text, turn_json)
        VALUES
          (@turnPk, @sourceKey, @conversationId, @conversationTitle, @agent, @turnId, @ordinal, @sentAt, @endedAt, @state, @promptText, @replyText, @turnJson)
      `);
      const delFtsOne = db.prepare('DELETE FROM turns_fts WHERE turn_pk = ?');
      const insFts = db.prepare(`
        INSERT INTO turns_fts (turn_pk, conversation_id, conversation_title, prompt_text, reply_text)
        VALUES (@turnPk, @conversationId, @conversationTitle, @promptText, @replyText)
      `);
      for (const turn of turns) {
        insTurn.run(turn);
        delFtsOne.run(turn.turnPk);
        insFts.run(turn);
      }
    });
    tx();
  }

  pruneMissingSources(activeSourceKeys: ReadonlySet<string>): void {
    const db = this.ensureHealthy();
    if (!db) {
      for (const key of [...this.memCursors.keys()]) {
        if (!activeSourceKeys.has(key)) this.memCursors.delete(key);
      }
      for (const [pk, t] of [...this.memTurns.entries()]) {
        if (!activeSourceKeys.has(t.sourceKey)) this.memTurns.delete(pk);
      }
      return;
    }
    const existing = db.prepare('SELECT source_key FROM session_cursors').all() as Array<{ source_key: string }>;
    const toRemove = existing.map(r => r.source_key).filter(k => !activeSourceKeys.has(k));
    if (!toRemove.length) return;
    const tx = db.transaction(() => {
      const selPks = db.prepare('SELECT turn_pk FROM normalized_turns WHERE source_key = ?');
      const delFts = db.prepare('DELETE FROM turns_fts WHERE turn_pk = ?');
      const delTurns = db.prepare('DELETE FROM normalized_turns WHERE source_key = ?');
      const delCursor = db.prepare('DELETE FROM session_cursors WHERE source_key = ?');
      for (const key of toRemove) {
        for (const r of selPks.all(key) as Array<{ turn_pk: string }>) delFts.run(r.turn_pk);
        delTurns.run(key);
        delCursor.run(key);
      }
    });
    tx();
  }

  getAllNormalizedTurns(): NormalizedTurnRow[] {
    const db = this.ensureHealthy();
    if (!db) {
      return [...this.memTurns.values()].sort((a, b) => a.sentAt - b.sentAt || a.ordinal - b.ordinal);
    }
    return db.prepare(`
      SELECT turn_pk AS turnPk, source_key AS sourceKey, conversation_id AS conversationId,
             conversation_title AS conversationTitle, agent, turn_id AS turnId, ordinal,
             sent_at AS sentAt, ended_at AS endedAt, state, prompt_text AS promptText,
             reply_text AS replyText, turn_json AS turnJson
      FROM normalized_turns
      ORDER BY sent_at ASC, ordinal ASC
    `).all() as NormalizedTurnRow[];
  }

  getTurnsForSource(sourceKey: string): NormalizedTurnRow[] {
    const db = this.ensureHealthy();
    if (!db) {
      return [...this.memTurns.values()].filter(t => t.sourceKey === sourceKey).sort((a, b) => a.ordinal - b.ordinal);
    }
    return db.prepare(`
      SELECT turn_pk AS turnPk, source_key AS sourceKey, conversation_id AS conversationId,
             conversation_title AS conversationTitle, agent, turn_id AS turnId, ordinal,
             sent_at AS sentAt, ended_at AS endedAt, state, prompt_text AS promptText,
             reply_text AS replyText, turn_json AS turnJson
      FROM normalized_turns
      WHERE source_key = ?
      ORDER BY ordinal ASC
    `).all(sourceKey) as NormalizedTurnRow[];
  }

  getScriptAst(contentSha256: string): ScriptAstRow | null {
    const db = this.ensureHealthy();
    if (!db) return this.memAsts.get(contentSha256) ?? null;
    const row = db.prepare(`
      SELECT content_sha256 AS contentSha256, language, static_reads_json AS readsJson,
             static_writes_json AS writesJson, parsed_at AS parsedAt
      FROM script_ast_lineage WHERE content_sha256 = ?
    `).get(contentSha256) as { contentSha256: string; language: import('./ast-lineage.js').AstScriptLanguage; readsJson: string; writesJson: string; parsedAt: number } | undefined;
    if (!row) return null;
    try {
      return {
        contentSha256: row.contentSha256,
        language: row.language,
        staticReads: JSON.parse(row.readsJson),
        staticWrites: JSON.parse(row.writesJson),
        parsedAt: row.parsedAt,
      };
    } catch {
      return null;
    }
  }

  putScriptAst(row: ScriptAstRow): void {
    const db = this.ensureHealthy();
    if (!db) {
      this.memAsts.set(row.contentSha256, { ...row });
      return;
    }
    db.prepare(`
      INSERT OR REPLACE INTO script_ast_lineage (content_sha256, language, static_reads_json, static_writes_json, parsed_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(row.contentSha256, row.language, JSON.stringify(row.staticReads), JSON.stringify(row.staticWrites), row.parsedAt);
  }

  legacyClaims(limit: number): ClaimLedgerRow[] {
    if (fs.existsSync(this.dbPath + '.invalid') || this.degradedInMemory && fs.existsSync(this.dbPath)) {
      throw Error('Cannot rule out unmigrated claim history.');
    }
    return this.listClaimLedger(limit);
  }

  listClaimLedger(limit = -1): ClaimLedgerRow[] {
    const db = this.ensureHealthy();
    if (!db) return [...this.memClaims.values()];
    return db.prepare(`
      SELECT anchor_hash AS anchorHash, line_key AS lineKey, claim_id AS claimId, kind,
             exact_quote AS exactQuote, prefix_quote AS prefixQuote, suffix_quote AS suffixQuote,
             substantive_sig AS substantiveSig, first_seen_at AS firstSeenAt,
             first_seen_turn AS firstSeenTurn, first_seen_step AS firstSeenStep,
             substantive_at AS substantiveAt, substantive_turn AS substantiveTurn,
             substantive_step AS substantiveStep, bound_resources_json AS boundResourcesJson,
             last_line AS lastLine, updated_at AS updatedAt
      FROM claim_birth_ledger ORDER BY anchor_hash LIMIT ?
    `).all(limit) as ClaimLedgerRow[];
  }

  upsertClaimLedger(rows: readonly ClaimLedgerRow[]): void {
    if (!rows.length) return;
    const db = this.ensureHealthy();
    if (!db) {
      for (const row of rows) {
        const prev = this.memClaims.get(row.anchorHash);
        this.memClaims.set(row.anchorHash, {
          ...row,
          firstSeenTurn: prev?.firstSeenTurn ?? row.firstSeenTurn,
          firstSeenStep: prev?.firstSeenStep ?? row.firstSeenStep,
        });
      }
      return;
    }
    const stmt = db.prepare(`
      INSERT INTO claim_birth_ledger (
        anchor_hash, line_key, claim_id, kind, exact_quote, prefix_quote, suffix_quote,
        substantive_sig, first_seen_at, first_seen_turn, first_seen_step,
        substantive_at, substantive_turn, substantive_step, bound_resources_json, last_line, updated_at
      ) VALUES (
        @anchorHash, @lineKey, @claimId, @kind, @exactQuote, @prefixQuote, @suffixQuote,
        @substantiveSig, @firstSeenAt, @firstSeenTurn, @firstSeenStep,
        @substantiveAt, @substantiveTurn, @substantiveStep, @boundResourcesJson, @lastLine, @updatedAt
      )
      ON CONFLICT(anchor_hash) DO UPDATE SET
        line_key = excluded.line_key,
        claim_id = excluded.claim_id,
        kind = excluded.kind,
        exact_quote = excluded.exact_quote,
        prefix_quote = excluded.prefix_quote,
        suffix_quote = excluded.suffix_quote,
        substantive_sig = excluded.substantive_sig,
        first_seen_at = excluded.first_seen_at,
        first_seen_turn = COALESCE(claim_birth_ledger.first_seen_turn, excluded.first_seen_turn),
        first_seen_step = COALESCE(claim_birth_ledger.first_seen_step, excluded.first_seen_step),
        substantive_at = excluded.substantive_at,
        substantive_turn = excluded.substantive_turn,
        substantive_step = excluded.substantive_step,
        bound_resources_json = excluded.bound_resources_json,
        last_line = excluded.last_line,
        updated_at = excluded.updated_at
    `);
    const tx = db.transaction(() => {
      for (const row of rows) stmt.run(row);
    });
    tx();
  }

  searchColdTurns(query: string, limit = 30): Array<{ turnPk: string; conversationId: string; conversationTitle: string }> {
    const db = this.ensureHealthy();
    const q = query.trim();
    if (!q) return [];
    if (!db) {
      const needle = q.toLowerCase();
      return [...this.memTurns.values()]
        .filter(t =>
          t.conversationTitle.toLowerCase().includes(needle)
          || t.promptText.toLowerCase().includes(needle)
          || t.replyText.toLowerCase().includes(needle))
        .sort((a, b) => b.sentAt - a.sentAt)
        .slice(0, limit)
        .map(t => ({ turnPk: t.turnPk, conversationId: t.conversationId, conversationTitle: t.conversationTitle }));
    }
    const codePoints = [...q];
    if (codePoints.length >= 3) {
      const escapedFts = '"' + q.replace(/"/g, '""') + '"';
      try {
        return db.prepare(`
          SELECT turn_pk AS turnPk, conversation_id AS conversationId, conversation_title AS conversationTitle
          FROM turns_fts WHERE turns_fts MATCH ? LIMIT ?
        `).all(escapedFts, limit) as Array<{ turnPk: string; conversationId: string; conversationTitle: string }>;
      } catch { /* fall through to LIKE */ }
    }
    const likePattern = '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%';
    return db.prepare(`
      SELECT turn_pk AS turnPk, conversation_id AS conversationId, conversation_title AS conversationTitle
      FROM normalized_turns
      WHERE conversation_title LIKE ? ESCAPE '\\' OR prompt_text LIKE ? ESCAPE '\\' OR reply_text LIKE ? ESCAPE '\\'
      ORDER BY sent_at DESC
      LIMIT ?
    `).all(likePattern, likePattern, likePattern, limit) as Array<{ turnPk: string; conversationId: string; conversationTitle: string }>;
  }

  close(): void {
    try { this.db?.close(); } catch { /* ignore */ }
  }
}
