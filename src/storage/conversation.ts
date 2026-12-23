import { requireThat, type ProjectRecords, type RecordChange, type StoreResult } from '@rho-workspace/plugin-contracts';
import type { Conversation, Index, Summary } from '../conversations.js';

const header = 'conversation', entries = 'conversation-index', turn = 'turn';
const key = (id: string, position: number) => id + '/' + position;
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
  load(id: string): Conversation | null {
    const meta = this.records.read(header, id)?.body as (Omit<Conversation, 'turns'> & { count: number }) | undefined;
    if (!meta) return null;
    const { count, ...value } = meta;
    const rows = this.records.list(turn, id);
    requireThat(count === rows.length && rows.every((row, i) => row.id === key(id, i)), 'storage', 'Conversation history is incomplete.');
    return { ...value, turns: rows.map(row => row.body as Conversation['turns'][number]) };
  }
  // A live driver can already be finishing while its final evidence and
  // receipt are pending. Read the summary and only the requested rows in
  // one committed snapshot. Older indices can still use the full history.
  page(id: string, range: (version: number, count: number) => [number, number], turnId?: string) {
    return this.snapshot(() => {
      const row = this.records.read(header, id);
      requireThat(row, 'not_found', 'No conversation has that identity in this project.');
      const { count, ...meta } = row.body as Omit<Conversation, 'turns'> & { count: number };
      const summary = this.index().conversations.find(s => s.conversationId === id);
      requireThat(meta.id === id && Number.isSafeInteger(count) && count >= 0, 'storage', 'Invalid conversation header.');
      if (turnId !== undefined || summary?.listed !== 2 || summary.version !== meta.version || summary.turns !== count) {
        const c = this.load(id)!;
        const [start, end] = range(meta.version, count);
        if (turnId === undefined) return { c, start, end, summary: undefined };
        const index = c.turns.findIndex(t => t.id === turnId);
        requireThat(index >= 0, 'not_found', 'No message has that identity in this conversation.');
        return { c, start: index, end: index + 1, summary: undefined };
      }
      const [start, end] = range(meta.version, count);
      const turns: Conversation['turns'] = [];
      for (let i = start; i < end; ++i) {
        const item = this.records.read(turn, key(id, i));
        requireThat(item && item.parent === id, 'storage', 'Conversation history is incomplete.');
        turns.push(item.body as Conversation['turns'][number]);
      }
      return { c: { ...meta, turns }, start, end, summary };
    });
  }
  private change(kind: string, id: string, body: unknown, parent?: string): RecordChange {
    return { kind, id, body, parent, expected: this.records.read(kind, id)?.version ?? null };
  }
  async replaceIndex(index: Index) {
    committed(await this.records.commit({ changes: [this.change(entries, 'all', index)] }));
  }
  async write(c: Conversation, from: number, summary?: Summary, textOnly = false) {
    const { turns, ...metadata } = c;
    const old = this.records.read(header, c.id);
    const previous = old?.body as { count: number; version: number } | undefined;
    requireThat(!previous || previous.version === c.version - 1, 'stale', 'Conversation version changed.');
    const changes: RecordChange[] = [{ kind: header, id: c.id, expected: old?.version ?? null,
      body: { ...metadata, count: turns.length } }];
    for (let i = Math.max(0, Math.min(from, previous?.count ?? 0)); i < Math.max(previous?.count ?? 0, turns.length); ++i)
      changes.push(this.change(turn, key(c.id, i), turns[i] ?? null, c.id));
    if (summary) {
      const index = this.index();
      changes.push(this.change(entries, 'all', { ...index, conversations: [...index.conversations.filter(s => s.conversationId !== c.id), summary] }));
    }
    const saved = committed(await this.records.commit({ changes, ...(summary ? { events: [{ type: 'conversation.changed', principal: 'browser:local', subject: c.id }] } : {}) }));
    if (summary) this.notify?.(saved.cursor, textOnly);
  }
  async delete(id: string, index: Index) {
    const changes = [this.change(header, id, null), this.change(entries, 'all', index)];
    for (const row of this.records.list(turn, id)) changes.push({ kind: turn, id: row.id, expected: row.version, body: null });
    const saved = committed(await this.records.commit({ changes, events: [{ type: 'conversation.changed', principal: 'browser:local', subject: id }] }));
    this.notify?.(saved.cursor);
  }
}
