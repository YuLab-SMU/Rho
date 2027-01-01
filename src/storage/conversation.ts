import { canonical, digest, requireThat, type ProjectRecords, type RecordChange, type StoreResult } from '@rho-workspace/plugin-contracts';
import { projectedTurn } from '../conversation/retention.js';
import { archiveChanges, clearCandidate, readArchive, removeArchives } from './answer-archive.js';
import type { conversationLimits, Conversation, Index, Summary, Turn } from '../conversation-types.js';
import { countTurns, firstPosition, prefixOf, setPrefix } from './conversation-prefix.js';

const header = 'conversation', entries = 'conversation-index', turn = 'turn', prior = 'conversation-directory';
const key = (id: string, position: number) => id + '/' + position;
// Imported histories can predate the 200-message admission rule. Bound
// index recovery independently and leave larger originals untouched.
const rowLimit = 4096;
const hotRows = 8;
type Position = { id: string; changeId?: string; requestDigest?: string; bytes: number; cost?: number; model?: string; pending?: true };
type Directory = { version: number; last?: Position; checksum: string };
type Header = Omit<Conversation, 'turns'> & { count: number; directory?: Directory };
const unavailable = 'Conversation history is incomplete. Keep the original records and restore a verified copy.';
function position(t: Turn): Position {
  const pending = t.state === 'running' || t.permissions?.some(p => p.state === 'pending') ||
    t.evidence?.records.some(r => r.state === 'pending') || t.descriptions?.some(d => d.state === 'describing');
  return { id: t.id, bytes: Buffer.byteLength(JSON.stringify(t)), ...(pending ? { pending: true } : {}),
    ...(t.changeId !== undefined ? { changeId: t.changeId } : {}),
    ...(t.requestDigest !== undefined ? { requestDigest: t.requestDigest } : {}),
    ...(t.model ? { model: t.model } : {}), ...(typeof t.result?.costUsd === 'number' ? { cost: t.result.costUsd } : {}) };
}
function valid(rows: Position[]) {
  if (!rows.every(r => r && typeof r.id === 'string' && (r.changeId === undefined || typeof r.changeId === 'string') &&
    (r.requestDigest === undefined || typeof r.requestDigest === 'string') && Number.isSafeInteger(r.bytes) && r.bytes > 0)) return false;
  const changes = rows.flatMap(r => r.changeId === undefined ? [] : [r.changeId]);
  return new Set(rows.map(r => r.id)).size === rows.length && new Set(changes).size === changes.length;
}
function seal(rows: Position[], version: number): Directory {
  return { version, ...(rows.length ? { last: rows.at(-1) } : {}), checksum: digest(canonical(rows)) };
}
export function committed(result: StoreResult) {
  requireThat(result.state === 'committed', result.state === 'stale' ? 'stale' : 'conflict',
    'Records changed. Observe the original request before deciding how to continue.');
  return result;
}

export class ConversationRecords {
  constructor(private records: ProjectRecords, private notify?: (cursor: number, textOnly?: boolean) => void,
    private snapshot: <T>(read: () => T) => T = read => read()) {}
  index(): Index {
    return (this.records.read(entries, 'all')?.body as Index | undefined) ?? { format: 1, conversations: [] };
  }
  private row(id: string, i: number, expected?: Position) {
    const item = this.records.read(turn, key(id, i)), t = item?.body as Turn | undefined;
    requireThat(t && item?.parent === id && (!expected || t.id === expected.id &&
      t.changeId === expected.changeId && t.requestDigest === expected.requestDigest), 'storage', unavailable);
    return t;
  }
  private directory(meta: Header, id: string, repair?: () => void) {
    const { count, version, directory: d } = meta;
    requireThat(meta.id === id && Number.isSafeInteger(count) && count >= 0 && count <= rowLimit, 'storage', unavailable);
    if (d && d.version === version) {
      const older = count > 1 ? this.records.read(prior, id) : null;
      const prefix = older?.parent === id ? older.body : [];
      if (Array.isArray(prefix) && prefix.length === Math.max(0, count - 1)) {
        const rows = d.last ? [...prefix, d.last] : prefix;
        if (rows.length === count && valid(rows) && d.checksum === digest(canonical(rows))) return rows as Position[];
      }
    }
    repair?.();
    // Old or stale header. Read at most one body at a time and never repair
    // on disk as a side effect of a read. The next commit seals the index.
    const rows: Position[] = [];
    for (let i = 0; i < count; i++) rows.push(position(this.row(id, i)));
    requireThat(valid(rows), 'storage', unavailable);
    return rows;
  }
  private select(meta: Header, rows: Position[], start: number, end: number): Conversation {
    const { count: _count, directory: _directory, ...rest } = meta;
    const turns: Turn[] = [];
    for (let i = start; i < end; i++) turns.push(this.row(meta.id, i, rows[i]));
    return { ...rest, turns };
  }
  private suffix(c: Conversation, rows: Position[], offset: number) {
    if (!offset) return c;
    const prior = rows.slice(0, offset);
    const costs = prior.flatMap(r => r.cost === undefined ? [] : [r.cost]);
    setPrefix(c, { count: offset, bytes: prior.reduce((n, r) => n + r.bytes + 1, 0),
      model: prior.findLast(r => r.model)?.model ?? null, costUsd: costs.length ? costs.reduce((n, x) => n + x, 0) : null,
      goal: prefixOf(c)?.goal ?? this.row(c.id, 0, rows[0]).text });
    return c;
  }
  recovery(id: string, stale: boolean) {
    const meta = this.records.read(header, id)?.body as Header | undefined;
    if (!meta) return null;
    const rows = this.directory(meta, id), pending = rows.findIndex(r => r.pending);
    if (pending < 0 && !stale) return null;
    const first = pending < 0 ? Math.max(0, rows.length - 1) : pending;
    return this.suffix(this.select(meta, rows, first, rows.length), rows, first);
  }
  load(id: string, hot = false): Conversation | null {
    const meta = this.records.read(header, id)?.body as Header | undefined;
    if (!meta) return null;
    const rows = this.directory(meta, id);
    const first = hot ? Math.max(0, rows.length - hotRows) : 0;
    return this.suffix(this.select(meta, rows, first, rows.length), rows, first);
  }
  // Keep the live Turn objects, including the resolver of a pending choice.
  window(c: Conversation, hot: boolean) {
    const current = firstPosition(c), first = hot ? Math.max(0, countTurns(c) - hotRows) : 0;
    if (current === first) return c;
    const meta = this.records.read(header, c.id)?.body as Header;
    requireThat(meta?.version === c.version && meta.count === countTurns(c), 'stale', unavailable);
    const rows = this.directory(meta, c.id);
    if (first > current) {
      this.suffix(c, rows, first);
      c.turns.splice(0, first - current);
    } else {
      const older = this.select(meta, rows, first, current);
      c.turns.unshift(...older.turns);
      if (first) this.suffix(c, rows, first);
      else setPrefix(c);
    }
    return c;
  }
  lookup(id: string, changeId: string) {
    const meta = this.records.read(header, id)?.body as Header;
    requireThat(meta, 'not_found', 'No conversation has that identity in this project.');
    const rows = this.directory(meta, id), pos = rows.findIndex(r => r.changeId === changeId);
    if (pos >= 0) return this.row(id, pos, rows[pos]);
    requireThat(rows.every(r => r.changeId !== undefined && r.requestDigest !== undefined), 'storage',
      'Older messages lack request identities. Check the original conversation before continuing. Nothing was sent.');
    return undefined;
  }
  page(id: string, range: (version: number, count: number) => [number, number], turnId?: string, fullAnswer = false) {
    return this.snapshot(() => {
      const meta = this.records.read(header, id)?.body as Header | undefined;
      requireThat(meta, 'not_found', 'No conversation has that identity in this project.');
      const rows = this.directory(meta, id);
      const i = turnId === undefined ? undefined : rows.findIndex(r => r.id === turnId);
      requireThat(i === undefined || i >= 0, 'not_found', 'No message has that identity in this conversation.');
      const [start, end] = i === undefined ? range(meta.version, rows.length) : [i, i + 1];
      const c = this.select(meta, rows, start, end);
      const s = this.index().conversations.find(x => x.conversationId === id);
      const summary = s?.listed === 2 && s.version === meta.version && s.turns === rows.length ? s : undefined;
      // A stale listing needs the last row and aggregates, never the whole transcript.
      const last = Math.max(0, rows.length - 1);
      const fallback = summary ? undefined : this.suffix(this.select(meta, rows, last, rows.length), rows, last);
      const archivedAnswer = fullAnswer && i !== undefined ? readArchive(this.records, id, c.turns[0]!) : undefined;
      return { c, start, end, summary, fallback, archivedAnswer };
    });
  }
  private change(kind: string, id: string, body: unknown, parent?: string): RecordChange {
    return { kind, id, body, parent, expected: this.records.read(kind, id)?.version ?? null };
  }
  async replaceIndex(index: Index) {
    committed(await this.records.commit({ changes: [this.change(entries, 'all', index)] }));
  }
  async write(c: Conversation, from: number, summary?: Summary, textOnly = false, single = false, limits?: typeof conversationLimits) {
    const { turns, ...metadata } = c;
    const old = this.records.read(header, c.id), previous = old?.body as Header | undefined;
    requireThat(!previous || previous.version === c.version - 1, 'stale', 'Conversation version changed.');
    let repaired = false;
    const rows = previous ? this.directory(previous, c.id, () => { repaired = true; }) : [];
    const base = firstPosition(c), count = countTurns(c);
    requireThat(count >= rows.length && base <= rows.length && count <= rowLimit, 'storage', unavailable);
    const first = Math.max(base, Math.min(base + from, rows.length)), changes: RecordChange[] = [];
    for (let i = first; i < count; i++) {
      const t = turns[i - base]!;
      if (single && i !== first && i < rows.length) continue;
      if (single && rows[i]) requireThat(rows[i]!.id === t.id && rows[i]!.changeId === t.changeId &&
        rows[i]!.requestDigest === t.requestDigest, 'storage', unavailable);
      const expected = this.records.read(turn, key(c.id, i));
      requireThat(i < rows.length ? expected?.parent === c.id : !expected, 'storage', unavailable);
      const body = limits ? projectedTurn(t, limits) : t;
      rows[i] = position(body);
      changes.push({ kind: turn, id: key(c.id, i), expected: expected?.version ?? null, body, parent: c.id });
    }
    requireThat(valid(rows) && rows.length === count, 'storage', unavailable);
    // The changing tail travels with the small header. Rewriting all old
    // request identities at every streaming checkpoint amplifies WAL traffic.
    if (count > 1 && (repaired || previous?.count !== count || first < count - 1)) {
      const older = this.records.read(prior, c.id);
      requireThat(!older || older.parent === c.id, 'storage', unavailable);
      changes.push({ kind: prior, id: c.id, parent: c.id, expected: older?.version ?? null, body: rows.slice(0, -1) });
    }
    changes.push({ kind: header, id: c.id, expected: old?.version ?? null,
      body: { ...metadata, count, directory: seal(rows, c.version) } });
    if (summary) {
      const index = this.index();
      changes.push(this.change(entries, 'all', { ...index, conversations: [...index.conversations.filter(s => s.conversationId !== c.id), summary] }));
    }
    const current = turns.at(-1);
    if (limits && current && first === count - 1 && current.keepAnswer && !current.answerArchive && current.state !== 'running') {
      let extra: RecordChange[] = [];
      try { extra = archiveChanges(this.records, c.id, current, limits); }
      catch { current.answerArchive = { state: 'unavailable' }; }
      if (extra.length) changes.push(...extra);
      // The small receipt has its own size in the conversation directory.
      const body = changes[0]!.body as Turn, head = changes.find(r => r.kind === header)!.body as Header;
      const receipt = () => {
        if (current.answerArchive) body.answerArchive = current.answerArchive;
        rows[count - 1] = position(body);
        head.directory = seal(rows, c.version);
      };
      receipt();
      clearCandidate(current);
      if (extra.length) {
        try {
          const saved = committed(await this.records.commit({ changes, events: [{ type: 'conversation.changed', principal: 'browser:local', subject: c.id }] }));
          this.notify?.(saved.cursor);
          return;
        } catch (error: any) {
          current.answerArchive = { state: 'unavailable' };
          // Retry only a known rejected local transaction, never delivery.
          if (error.kind !== 'limit' && error.kind !== 'storage') throw error;
          changes.splice(-extra.length);
          receipt();
        }
      }
    }
    const saved = committed(await this.records.commit({ changes, ...(summary ? { events: [{ type: 'conversation.changed', principal: 'browser:local', subject: c.id }] } : {}) }));
    if (summary) this.notify?.(saved.cursor, textOnly);
  }
  async delete(id: string, index: Index) {
    const changes = [this.change(header, id, null), this.change(entries, 'all', index), ...removeArchives(this.records, id)];
    const meta = this.records.read(header, id)?.body as Header;
    requireThat(meta, 'not_found', unavailable);
    const rows = this.directory(meta, id);
    const older = this.records.read(prior, id);
    if (older) {
      requireThat(older.parent === id, 'storage', unavailable);
      changes.push({ kind: prior, id, expected: older.version, body: null });
    }
    for (const [i, entry] of rows.entries()) {
      this.row(id, i, entry);
      changes.push(this.change(turn, key(id, i), null));
    }
    const saved = committed(await this.records.commit({ changes, events: [{ type: 'conversation.changed', principal: 'browser:local', subject: id }] }));
    this.notify?.(saved.cursor);
  }
}
