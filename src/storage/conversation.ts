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
  constructor(private records: ProjectRecords) {}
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
  private change(kind: string, id: string, body: unknown, parent?: string): RecordChange {
    return { kind, id, body, parent, expected: this.records.read(kind, id)?.version ?? null };
  }
  async replaceIndex(index: Index) {
    committed(await this.records.commit({ changes: [this.change(entries, 'all', index)] }));
  }
  async write(c: Conversation, from: number, summary?: Summary) {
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
    committed(await this.records.commit({ changes, ...(summary ? { events: [{ type: 'conversation.changed', principal: 'browser:local', subject: c.id }] } : {}) }));
  }
  async delete(id: string, index: Index) {
    const changes = [this.change(header, id, null), this.change(entries, 'all', index)];
    for (const row of this.records.list(turn, id)) changes.push({ kind: turn, id: row.id, expected: row.version, body: null });
    committed(await this.records.commit({ changes, events: [{ type: 'conversation.changed', principal: 'browser:local', subject: id }] }));
  }
}
