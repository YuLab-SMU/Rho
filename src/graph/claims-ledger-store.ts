import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { stateDirectory } from '@rho-workspace/plugin-contracts';
import { lease } from '../state.js';
import type { ClaimLedgerRow } from './sqlite-store.js';

export const CLAIMS_LEDGER_SCHEMA_VERSION = 1;
export const MAX_CLAIMS_LEDGER_ENTRIES = 2048;
export interface LedgerLimits { maxEntries?: number; maxBytes?: number; maxReadMs?: number }
export interface ClaimLedgerBackend {
  listClaimLedger(): ClaimLedgerRow[];
  upsertClaimLedger(rows: readonly ClaimLedgerRow[], activeAnchors?: ReadonlySet<string>): void;
}
type Rows = readonly ClaimLedgerRow[];
type Snapshot = { token: string; rows: Rows; missing?: boolean; issue?: string };
type Proposal = { bytes?: string; issue?: string };
export type ClaimRecords = {
  read(): { version: number; body: unknown } | null;
  publish(expected: number | null, body: unknown): Promise<boolean>;
};
type Writer = { claims?: ClaimRecords; observeOnly?: boolean; ownsProject?: () => boolean };
const hash = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
const semanticKey = (rows: Rows) => JSON.stringify([...rows].sort((a, b) => a.anchorHash.localeCompare(b.anchorHash))
  .map(({ updatedAt: _ignored, ...row }) => row));
const unknown = (reason: string): Snapshot => ({ token: reason, rows: [], issue: 'Claim history unknown (' + reason + '). Original ledger left untouched.' });
const object = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

function validRow(row: unknown): row is ClaimLedgerRow {
  if (!object(row) || !row.anchorHash || !row.claimId || (row.kind !== 'finding' && row.kind !== 'choice')) return false;
  if (!['anchorHash', 'lineKey', 'claimId', 'exactQuote', 'prefixQuote', 'suffixQuote', 'substantiveSig', 'boundResourcesJson']
    .every(k => typeof row[k] === 'string')) return false;
  if (!['firstSeenAt', 'substantiveAt', 'lastLine', 'updatedAt'].every(k => Number.isFinite(row[k]))) return false;
  if (!['firstSeenTurn', 'firstSeenStep', 'substantiveTurn', 'substantiveStep'].every(k => row[k] === null || typeof row[k] === 'string')) return false;
  const bindings = JSON.parse(row.boundResourcesJson as string);
  if (!object(bindings)) return false;
  return Object.values(bindings).every(item => {
    if (item === null) return true;
    if (!object(item) || (item.diskSig != null && typeof item.diskSig !== 'string') ||
        (item.sha256 != null && (typeof item.sha256 !== 'string' || !/^[a-f0-9]{64}$/.test(item.sha256)))) return false;
    const pin = 'resource' in item ? item : item.kept;
    return pin == null || (object(pin) && Number.isFinite(pin.at) && object(pin.resource) &&
      typeof pin.resource.id === 'string' && typeof pin.resource.version === 'string');
  });
}

// The PID-based service lease has no authority on a different machine.
function localVolume(root: string) {
  const type = fs.statfsSync(root).type >>> 0;
  if (process.platform === 'darwin') return type === fs.statfsSync('/').type;
  if (process.platform === 'win32') return /^[A-Za-z]:[\\/]/.test(fs.realpathSync.native(root));
  return process.platform === 'linux' && [0xef53, 0x58465342, 0x9123683e, 0x01021994, 0x794c7630, 0x2fc12fc1].includes(type);
}

export class ClaimsLedgerStore {
  readonly filePath: string;
  private readonly maxEntries: number;
  private readonly maxBytes: number;
  private readonly maxReadMs: number;
  constructor(
    private readonly root: string,
    limits: LedgerLimits = {},
    private readonly directory = '.rho/rho',
    readonly projectId?: string,
  ) {
    this.filePath = path.join(root, directory, 'claims-ledger.json');
    this.maxEntries = limits.maxEntries ?? MAX_CLAIMS_LEDGER_ENTRIES;
    this.maxBytes = limits.maxBytes ?? 16 * 1024 * 1024;
    this.maxReadMs = limits.maxReadMs ?? 250;
  }

  // Inspect every generation, even across equal-length replacements with restored mtimes.
  // Never consult disposable history when an authoritative file exists but cannot be read.
  snapshot(legacy: (limit: number) => Rows, records?: ClaimRecords): Snapshot {
    const end = performance.now() + this.maxReadMs;
    let fd: number | undefined;
    try {
      const missing = (): Snapshot => {
        const rows = legacy(this.maxEntries + 1);
        if (rows.length > this.maxEntries || Buffer.byteLength(JSON.stringify(rows)) > this.maxBytes) return unknown('legacy limit');
        if (!rows.every(validRow)) return unknown('invalid legacy rows');
        if (performance.now() >= end) return unknown('read deadline');
        return { missing: true, rows, token: 'missing-' + hash(JSON.stringify(rows)) };
      };
      const record = records?.read();
      let bytes: Buffer;
      if (records) {
        if (!record) return missing();
        bytes = Buffer.from(JSON.stringify(record.body));
        if (bytes.length > this.maxBytes) return unknown('byte limit');
      } else {
        for (const item of [path.join(this.root, '.rho'), path.dirname(this.filePath), this.filePath]) {
          const stat = fs.lstatSync(item, { throwIfNoEntry: false });
          if (!stat) return missing();
          if (item === this.filePath ? !stat.isFile() : !stat.isDirectory()) return unknown('unsafe path');
        }
        fd = fs.openSync(this.filePath, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
        const size = fs.fstatSync(fd).size;
        if (size > this.maxBytes) return unknown('byte limit');
        const raw = Buffer.alloc(size + 1);
        let used = 0;
        while (used < raw.length) {
          if (performance.now() >= end) return unknown('read deadline');
          const n = fs.readSync(fd, raw, used, Math.min(raw.length - used, 65536), null);
          if (!n) break;
          used += n;
        }
        if (used !== size) return unknown('length changed');
        bytes = raw.subarray(0, size);
      }
      const data = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
      if (!object(data) || !Number.isInteger(data.schemaVersion)) return unknown('corrupt');
      if (data.schemaVersion !== CLAIMS_LEDGER_SCHEMA_VERSION) return unknown('unsupported version');
      const rows = data.entries;
      if (Array.isArray(rows) && rows.length > this.maxEntries) return unknown('entry limit');
      if (!Array.isArray(rows) || !Number.isFinite(data.updatedAt) || !rows.every(validRow) ||
          new Set(rows.map(r => r.anchorHash)).size !== rows.length) return unknown('corrupt');
      if (performance.now() >= end) return unknown('read deadline');
      return { token: record ? 'record-' + record.version : hash(bytes), rows };
    } catch (error) {
      return unknown(error instanceof SyntaxError || error instanceof TypeError ? 'corrupt' : 'unreadable');
    } finally { if (fd !== undefined) fs.closeSync(fd); }
  }

  // Derivation has no write privilege. Retire oldest inactive rows first, never replace
  // known bindings with a partial active set or drop legacy rows during migration.
  propose(base: Snapshot, changes: Rows, migratedAnchors?: ReadonlyMap<string, string>): Proposal {
    if (base.issue) return { issue: base.issue };
    if (!changes.length && (!base.missing || !base.rows.length)) return {};
    const all = new Map(base.rows.map(r => [r.anchorHash, r]));
    const reverseMigrated = new Map<string, ClaimLedgerRow>();
    if (migratedAnchors) {
      for (const [oldAnchor, newAnchor] of migratedAnchors) {
        const legacyRow = all.get(oldAnchor);
        if (legacyRow && oldAnchor !== newAnchor) {
          reverseMigrated.set(newAnchor, legacyRow);
          all.delete(oldAnchor);
        }
      }
    }
    const active = new Set(changes.map(r => r.anchorHash));
    for (const row of changes) {
      const prev = all.get(row.anchorHash) ?? reverseMigrated.get(row.anchorHash);
      all.set(row.anchorHash, { ...row, firstSeenAt: Math.min(prev?.firstSeenAt ?? Infinity, row.firstSeenAt),
        firstSeenTurn: prev?.firstSeenTurn ?? row.firstSeenTurn, firstSeenStep: prev?.firstSeenStep ?? row.firstSeenStep });
    }
    const entries = [...all.values()].sort((a, b) => Number(active.has(b.anchorHash)) - Number(active.has(a.anchorHash)) || b.updatedAt - a.updatedAt);
    const projectPart = this.projectId ? ',"projectId":' + JSON.stringify(this.projectId) : '';
    const prefix = '{"schemaVersion":' + CLAIMS_LEDGER_SCHEMA_VERSION + projectPart + ',"updatedAt":' + Date.now() + ',"entries":[';
    const suffix = ']}\n';
    let remaining = this.maxBytes - Buffer.byteLength(prefix + suffix);
    const parts: string[] = [];
    for (const entry of entries) {
      const part = JSON.stringify(entry);
      remaining -= Buffer.byteLength(part) + (parts.length ? 1 : 0);
      if (parts.length >= this.maxEntries || remaining < 0) {
        if (active.has(entry.anchorHash) || base.missing && base.rows.length) {
          const existing = new Map(base.rows.map(r => [r.anchorHash, r]));
          const missing = changes.filter(row => existing.get(row.anchorHash)?.substantiveSig !== row.substantiveSig);
          return { issue: 'Claim ledger capacity reached. Existing bindings retained. Uncommitted lines: ' +
            (missing.length ? missing : changes).map(r => r.lastLine).join(', ') + '.' };
        }
        break;
      }
      parts.push(part);
    }
    if (!base.missing && semanticKey(entries.slice(0, parts.length)) === semanticKey(base.rows)) return {};
    return { bytes: prefix + parts.join(',') + suffix };
  }

  async publish(bytes: string, writer: Writer, unchanged: () => Promise<boolean>, sameLedger: () => boolean) {
    const uncommitted = 'Claim changes not persisted. Observation only.';
    if (writer.observeOnly) return uncommitted;
    let release: Awaited<ReturnType<typeof lease>> | undefined;
    let tmp: string | undefined;
    let renamed = false;
    try {
      if (!localVolume(this.root)) return uncommitted;
      const directory = await stateDirectory(this.root, '.rho');
      if (!localVolume(directory)) return uncommitted;
      if (!writer.ownsProject) release = await lease(directory, { recover: false });
      const owns = writer.ownsProject ?? release!.owns;
      if (!owns() || !sameLedger()) return 'conflict';
      if (writer.claims) {
        if (!await unchanged() || !owns()) return 'conflict';
        const expected = writer.claims.read()?.version ?? null;
        if (!sameLedger()) return 'conflict';
        return await writer.claims.publish(expected, JSON.parse(bytes)) ? 'published' : 'conflict';
      }
      const dir = await stateDirectory(this.root, this.directory);
      if (!localVolume(dir)) return uncommitted;
      const file = path.join(dir, '.' + randomUUID() + '.tmp');
      const fd = fs.openSync(file, 'wx', 0o600);
      tmp = file;
      try { fs.writeFileSync(fd, bytes); fs.fsyncSync(fd); } finally { fs.closeSync(fd); }
      // No asynchronous gap between the final generation/lease check and replacement.
      if (!await unchanged() || !sameLedger() || !owns()) return 'conflict';
      fs.renameSync(file, this.filePath);
      renamed = true;
      if (process.platform !== 'win32') {
        const parent = fs.openSync(dir, 'r');
        try { fs.fsyncSync(parent); } finally { fs.closeSync(parent); }
      }
      return 'published';
    } catch {
      return renamed ? 'Claim ledger replaced. Durability unconfirmed.' : uncommitted;
    } finally {
      try { if (!renamed && tmp) fs.rmSync(tmp, { force: true }); }
      finally { await release?.(); }
    }
  }
}
