import fs from 'node:fs';
import path from 'node:path';
import type { ClaimLedgerRow } from './sqlite-store.js';

// Durable claim provenance ledger at <projectRoot>/.rho/rho/claims-ledger.json.
// Separated from disposable `.rho/cache/work-graph.sqlite` so cache deletion, corruption
// recovery or SQLite schema upgrades never erase claim birth timestamps or bound file hashes.
//
// Protected resource: project `.rho/rho/claims-ledger.json` disk & memory footprint.
// Configurable limit: maxEntries (default 2048). When exceeded, oldest inactive (retired)
// entries not present in the current project-notes.md are evicted first.
export const CLAIMS_LEDGER_SCHEMA_VERSION = 1;
export const MAX_CLAIMS_LEDGER_ENTRIES = 2048;

export interface ClaimLedgerBackend {
  listClaimLedger(): ClaimLedgerRow[];
  upsertClaimLedger(rows: readonly ClaimLedgerRow[], activeAnchors?: ReadonlySet<string>): void;
  hasDurableHistory?(): boolean;
}

interface PersistedClaimsLedger {
  schemaVersion: number;
  updatedAt: number;
  entries: ClaimLedgerRow[];
}

function semanticKey(rows: readonly ClaimLedgerRow[]): string {
  return JSON.stringify(
    [...rows]
      .sort((a, b) => a.anchorHash.localeCompare(b.anchorHash))
      .map(({ updatedAt: _ignored, ...rest }) => rest),
  );
}

export class ClaimsLedgerStore implements ClaimLedgerBackend {
  readonly filePath: string;
  private readonly maxEntries: number;
  private cachedMtimeMs = -1;
  private cachedSize = -1;
  private cachedRows: ClaimLedgerRow[] = [];
  private lastPersistedSemantic = '';
  private existedOnDisk = false;
  private migrated = false;

  constructor(private readonly projectRoot: string, options: { maxEntries?: number } = {}) {
    this.filePath = path.join(projectRoot, '.rho', 'rho', 'claims-ledger.json');
    this.maxEntries = options.maxEntries ?? MAX_CLAIMS_LEDGER_ENTRIES;
  }

  hasDurableHistory(): boolean {
    this.loadFromDisk();
    return this.existedOnDisk && this.cachedRows.length > 0;
  }

  // One-time transparent migration from older projects whose claim_birth_ledger lived inside
  // `.rho/cache/work-graph.sqlite`. Safe to call repeatedly; no-op once durable ledger exists.
  migrateLegacyRows(legacyRows: readonly ClaimLedgerRow[]): void {
    if (this.migrated) return;
    this.migrated = true;
    this.loadFromDisk();
    if (this.existedOnDisk || legacyRows.length === 0) return;
    this.upsertClaimLedger(legacyRows);
  }

  private loadFromDisk(): ClaimLedgerRow[] {
    let st: fs.Stats;
    try {
      st = fs.statSync(this.filePath);
    } catch {
      this.existedOnDisk = false;
      this.cachedMtimeMs = -1;
      this.cachedSize = -1;
      this.cachedRows = [];
      this.lastPersistedSemantic = '';
      return this.cachedRows;
    }
    this.existedOnDisk = true;
    if (st.mtimeMs === this.cachedMtimeMs && st.size === this.cachedSize) {
      return this.cachedRows;
    }
    try {
      const raw = fs.readFileSync(this.filePath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<PersistedClaimsLedger>;
      const entries = Array.isArray(parsed?.entries)
        ? parsed.entries.filter((r): r is ClaimLedgerRow => Boolean(r && typeof r.anchorHash === 'string' && typeof r.claimId === 'string'))
        : [];
      this.cachedRows = entries;
      this.cachedMtimeMs = st.mtimeMs;
      this.cachedSize = st.size;
      this.lastPersistedSemantic = semanticKey(entries);
    } catch {
      // Corrupt ledger file: do not invent history; next upsert rewrites cleanly.
      this.cachedRows = [];
      this.cachedMtimeMs = -1;
      this.cachedSize = -1;
      this.lastPersistedSemantic = '';
    }
    return this.cachedRows;
  }

  listClaimLedger(): ClaimLedgerRow[] {
    return this.loadFromDisk().map(r => ({ ...r }));
  }

  upsertClaimLedger(rows: readonly ClaimLedgerRow[], activeAnchors?: ReadonlySet<string>): void {
    if (!rows.length) return;
    const current = this.loadFromDisk();
    const byAnchor = new Map<string, ClaimLedgerRow>(current.map(r => [r.anchorHash, { ...r }]));
    for (const row of rows) {
      const prev = byAnchor.get(row.anchorHash);
      byAnchor.set(row.anchorHash, {
        ...row,
        firstSeenTurn: prev?.firstSeenTurn ?? row.firstSeenTurn,
        firstSeenStep: prev?.firstSeenStep ?? row.firstSeenStep,
      });
    }
    let merged = [...byAnchor.values()];
    if (merged.length > this.maxEntries) {
      const active = activeAnchors ?? new Set(rows.map(r => r.anchorHash));
      const keptActive = merged.filter(r => active.has(r.anchorHash));
      const retired = merged
        .filter(r => !active.has(r.anchorHash))
        .sort((a, b) => b.updatedAt - a.updatedAt);
      const room = Math.max(0, this.maxEntries - keptActive.length);
      merged = [...keptActive, ...retired.slice(0, room)];
    }

    const nextSemantic = semanticKey(merged);
    if (this.existedOnDisk && nextSemantic === this.lastPersistedSemantic) {
      return;
    }

    const dir = path.dirname(this.filePath);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const payload: PersistedClaimsLedger = {
      schemaVersion: CLAIMS_LEDGER_SCHEMA_VERSION,
      updatedAt: Date.now(),
      entries: merged,
    };
    const tmp = `${this.filePath}.${process.pid}.${Math.random().toString(16).slice(2)}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(payload, null, 2) + '\n', { mode: 0o600 });
    fs.renameSync(tmp, this.filePath);
    const st = fs.statSync(this.filePath);
    this.existedOnDisk = true;
    this.cachedRows = merged;
    this.cachedMtimeMs = st.mtimeMs;
    this.cachedSize = st.size;
    this.lastPersistedSemantic = nextSemantic;
  }
}
