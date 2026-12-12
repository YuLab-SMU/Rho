import fs from 'node:fs';
import path from 'node:path';
import Database from 'better-sqlite3';

// Disposable derived L1 index at <projectRoot>/.rho/cache/work-graph.sqlite.
// Holds only recomputable caches (session cursors, normalized turns, FTS5 index, script ASTs).
// Durable claim provenance lives separately at <projectRoot>/.rho/rho/claims-ledger.json;
// `claim_birth_ledger` methods remain only for legacy migration and direct unit-test backends.

export const WORK_GRAPH_SCHEMA_VERSION = 200;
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
  language: 'r' | 'python';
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
  private db: Database.Database;
  readonly sqliteVersion: string;
  rebuiltOnOpen = false;

  constructor(projectRoot: string) {
    const cacheDir = path.join(projectRoot, '.rho', 'cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    this.dbPath = path.join(cacheDir, 'work-graph.sqlite');
    const opened = this.openOrRecover();
    this.db = opened.db;
    this.sqliteVersion = opened.version;
  }

  private openOrRecover(): { db: Database.Database; version: string } {
    const removeFiles = () => {
      for (const suffix of ['', '-wal', '-shm']) {
        try { fs.rmSync(this.dbPath + suffix, { force: true }); } catch { /* ignore */ }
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
      removeFiles();
    }
    const initDb = (allowRetry: boolean): { db: Database.Database; version: string } => {
      let db: Database.Database | null = null;
      try {
        db = new Database(this.dbPath);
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
            DROP TABLE IF EXISTS claim_birth_ledger;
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
        if (!allowRetry || (err instanceof Error && err.message.includes('below minimum required 3.54.0'))) throw err;
        this.rebuiltOnOpen = true;
        removeFiles();
        return initDb(false);
      }
    };
    return initDb(true);
  }

  private ensureHealthy(): void {
    if (!this.db.open || !fs.existsSync(this.dbPath)) {
      try { this.db.close(); } catch { /* ignore */ }
      this.rebuiltOnOpen = true;
      const opened = this.openOrRecover();
      this.db = opened.db;
    }
  }

  getCursor(sourceKey: string): SessionCursorRow | null {
    this.ensureHealthy();
    const row = this.db.prepare(`
      SELECT source_key AS sourceKey, producer, session_id AS sessionId, file_path AS filePath,
             inode, byte_offset AS byteOffset, mtime_ms AS mtimeMs, title, state, last_at AS lastAt, updated_at AS updatedAt
      FROM session_cursors WHERE source_key = ?
    `).get(sourceKey) as SessionCursorRow | undefined;
    return row ?? null;
  }

  listCursors(): SessionCursorRow[] {
    this.ensureHealthy();
    return this.db.prepare(`
      SELECT source_key AS sourceKey, producer, session_id AS sessionId, file_path AS filePath,
             inode, byte_offset AS byteOffset, mtime_ms AS mtimeMs, title, state, last_at AS lastAt, updated_at AS updatedAt
      FROM session_cursors
    `).all() as SessionCursorRow[];
  }

  upsertSessionIncremental(cursor: SessionCursorRow, turns: readonly NormalizedTurnRow[], replaceFromOrdinal: number): void {
    this.ensureHealthy();
    const tx = this.db.transaction(() => {
      const stalePks = this.db.prepare(
        'SELECT turn_pk FROM normalized_turns WHERE source_key = ? AND ordinal >= ?',
      ).all(cursor.sourceKey, replaceFromOrdinal) as Array<{ turn_pk: string }>;
      if (stalePks.length) {
        const delTurn = this.db.prepare('DELETE FROM normalized_turns WHERE turn_pk = ?');
        const delFts = this.db.prepare('DELETE FROM turns_fts WHERE turn_pk = ?');
        for (const { turn_pk } of stalePks) {
          delTurn.run(turn_pk);
          delFts.run(turn_pk);
        }
      }
      this.db.prepare(`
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

      const insTurn = this.db.prepare(`
        INSERT OR REPLACE INTO normalized_turns
          (turn_pk, source_key, conversation_id, conversation_title, agent, turn_id, ordinal, sent_at, ended_at, state, prompt_text, reply_text, turn_json)
        VALUES
          (@turnPk, @sourceKey, @conversationId, @conversationTitle, @agent, @turnId, @ordinal, @sentAt, @endedAt, @state, @promptText, @replyText, @turnJson)
      `);
      const delFtsOne = this.db.prepare('DELETE FROM turns_fts WHERE turn_pk = ?');
      const insFts = this.db.prepare(`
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
    this.ensureHealthy();
    const existing = this.db.prepare('SELECT source_key FROM session_cursors').all() as Array<{ source_key: string }>;
    const toRemove = existing.map(r => r.source_key).filter(k => !activeSourceKeys.has(k));
    if (!toRemove.length) return;
    const tx = this.db.transaction(() => {
      const selPks = this.db.prepare('SELECT turn_pk FROM normalized_turns WHERE source_key = ?');
      const delFts = this.db.prepare('DELETE FROM turns_fts WHERE turn_pk = ?');
      const delTurns = this.db.prepare('DELETE FROM normalized_turns WHERE source_key = ?');
      const delCursor = this.db.prepare('DELETE FROM session_cursors WHERE source_key = ?');
      for (const key of toRemove) {
        for (const r of selPks.all(key) as Array<{ turn_pk: string }>) delFts.run(r.turn_pk);
        delTurns.run(key);
        delCursor.run(key);
      }
    });
    tx();
  }

  getAllNormalizedTurns(): NormalizedTurnRow[] {
    this.ensureHealthy();
    return this.db.prepare(`
      SELECT turn_pk AS turnPk, source_key AS sourceKey, conversation_id AS conversationId,
             conversation_title AS conversationTitle, agent, turn_id AS turnId, ordinal,
             sent_at AS sentAt, ended_at AS endedAt, state, prompt_text AS promptText,
             reply_text AS replyText, turn_json AS turnJson
      FROM normalized_turns
      ORDER BY sent_at ASC, ordinal ASC
    `).all() as NormalizedTurnRow[];
  }

  getTurnsForSource(sourceKey: string): NormalizedTurnRow[] {
    this.ensureHealthy();
    return this.db.prepare(`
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
    this.ensureHealthy();
    const row = this.db.prepare(`
      SELECT content_sha256 AS contentSha256, language, static_reads_json AS readsJson,
             static_writes_json AS writesJson, parsed_at AS parsedAt
      FROM script_ast_lineage WHERE content_sha256 = ?
    `).get(contentSha256) as { contentSha256: string; language: 'r' | 'python'; readsJson: string; writesJson: string; parsedAt: number } | undefined;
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
    this.ensureHealthy();
    this.db.prepare(`
      INSERT OR REPLACE INTO script_ast_lineage (content_sha256, language, static_reads_json, static_writes_json, parsed_at)
      VALUES (?, ?, ?, ?, ?)
    `).run(row.contentSha256, row.language, JSON.stringify(row.staticReads), JSON.stringify(row.staticWrites), row.parsedAt);
  }

  listClaimLedger(): ClaimLedgerRow[] {
    this.ensureHealthy();
    return this.db.prepare(`
      SELECT anchor_hash AS anchorHash, line_key AS lineKey, claim_id AS claimId, kind,
             exact_quote AS exactQuote, prefix_quote AS prefixQuote, suffix_quote AS suffixQuote,
             substantive_sig AS substantiveSig, first_seen_at AS firstSeenAt,
             first_seen_turn AS firstSeenTurn, first_seen_step AS firstSeenStep,
             substantive_at AS substantiveAt, substantive_turn AS substantiveTurn,
             substantive_step AS substantiveStep, bound_resources_json AS boundResourcesJson,
             last_line AS lastLine, updated_at AS updatedAt
      FROM claim_birth_ledger
    `).all() as ClaimLedgerRow[];
  }

  upsertClaimLedger(rows: readonly ClaimLedgerRow[]): void {
    if (!rows.length) return;
    this.ensureHealthy();
    const stmt = this.db.prepare(`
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
    const tx = this.db.transaction(() => {
      for (const row of rows) stmt.run(row);
    });
    tx();
  }

  searchColdTurns(query: string, limit = 30): Array<{ turnPk: string; conversationId: string; conversationTitle: string }> {
    this.ensureHealthy();
    const q = query.trim();
    if (!q) return [];
    const codePoints = [...q];
    if (codePoints.length >= 3) {
      const escapedFts = '"' + q.replace(/"/g, '""') + '"';
      try {
        return this.db.prepare(`
          SELECT turn_pk AS turnPk, conversation_id AS conversationId, conversation_title AS conversationTitle
          FROM turns_fts WHERE turns_fts MATCH ? LIMIT ?
        `).all(escapedFts, limit) as Array<{ turnPk: string; conversationId: string; conversationTitle: string }>;
      } catch { /* fall through to LIKE */ }
    }
    const likePattern = '%' + q.replace(/[\\%_]/g, m => '\\' + m) + '%';
    return this.db.prepare(`
      SELECT turn_pk AS turnPk, conversation_id AS conversationId, conversation_title AS conversationTitle
      FROM normalized_turns
      WHERE conversation_title LIKE ? ESCAPE '\\' OR prompt_text LIKE ? ESCAPE '\\' OR reply_text LIKE ? ESCAPE '\\'
      ORDER BY sent_at DESC
      LIMIT ?
    `).all(likePattern, likePattern, likePattern, limit) as Array<{ turnPk: string; conversationId: string; conversationTitle: string }>;
  }

  close(): void {
    try { this.db.close(); } catch { /* ignore */ }
  }
}
