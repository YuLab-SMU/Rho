import { canonical, digest, requireThat } from '@rho-workspace/plugin-contracts';
import { KernelRecordIndex } from '@rho-workspace/plugin-kernel';
import { OperationRecords } from './operations.js';
import { ConversationRecords, committed } from './conversation.js';
import type { ProjectStore } from './store.js';

import { activity, conversation, events, index, notebook, operation, ownerOf, stageOf, type Format } from './schema.js';
export { activity, events, index, notebook, ownerOf, stageOf, stages, type Format } from './schema.js';
const unwrap = (data: Uint8Array, name: string) => name.endsWith('.base') ? Buffer.from(data).toString('base64') : JSON.parse(Buffer.from(data).toString('utf8'));
export const checksum = (data: Uint8Array, name: string) => digest(canonical(unwrap(data, name)));
export const journal = (name: string) => name.startsWith('plugins/kernel/history');

type ActivityEntry = Parameters<ProjectStore['activity']>[0] & {
  cursor: number; operationId?: string; [key: string]: unknown;
};

export class RecordLayout {
  readonly conversations;
  readonly operations;
  private notebookCursor = 0;
  get lastNotebookEvent() { return this.notebookCursor; }
  get notebookRecords() {
    if (this.store.format < 2) return;
    const port = this.store.owner('kernel');
    return { ...port, commit: async (batch: Parameters<typeof port.commit>[0]) => {
      const result = await port.commit({ ...batch, events: batch.events?.map(event =>
        ({ ...event, subject: this.projectId, principal: 'browser:local' })) });
      if (result.state === 'committed' && batch.events?.length) {
        this.notebookCursor = result.cursor;
        this.onEvent?.(result.cursor);
      }
      return result;
    } };
  }
  readonly kernel;
  private rho;
  constructor(readonly store: ProjectStore, readonly projectId: string) {
    this.rho = store.owner('rho');
    this.conversations = new ConversationRecords(this.rho, (cursor, textOnly) => this.onEvent?.(cursor, textOnly),
      read => store.snapshot(read));
    if (store.format >= 4) this.operations = new OperationRecords(store, cursor => this.onEvent?.(cursor));
    this.kernel = new KernelRecordIndex(store.owner('kernel'));
  }
  onEvent?: (cursor: number, textOnly?: boolean) => void;
  events() {
    return this.store.snapshot(() => ({ cursor: this.store.revision().cursor, events: this.store.events(this.projectId) }));
  }
  event(cursor: number) {
    const row = this.store.events(this.projectId, cursor - 1)[0];
    requireThat(row?.cursor === cursor, 'event_gap', 'The committed event left the retention window.');
    return row;
  }
  async append(event: { type: string; subject: string; principal?: string }) {
    const { cursor } = committed(await this.rho.commit({ changes: [], events: [event] }));
    return this.event(cursor);
  }
  activity = {
    read: () => this.store.snapshot(() => ({
      cursor: this.store.revision().activity,
      entries: this.rho.list('activity').map(row => row.body as ActivityEntry),
    })),
    append: async (entry: Parameters<ProjectStore['activity']>[0]) => {
      const result = committed(await this.store.activity(entry));
      this.onEvent?.(result.cursor);
      return result;
    },
  };
  async import(name: string, bytes: Uint8Array) {
    const body = unwrap(bytes, name);
    if (name === activity) {
      if (body.entries.length) committed(await this.rho.commit({ changes: body.entries.map((entry: any) =>
        ({ kind: 'activity', id: String(entry.cursor), expected: null, body: entry })) }));
      return;
    }
    if (name === events || journal(name)) return;
    if (name === notebook) {
      // The old file journal describes the exact bytes of the old index. It
      // stays with the backup. Legacy exports start a fresh journal chain.
      const { notebookGeneration: _, ...state } = body;
      return this.kernel.save(state);
    }
    if (name === index) return this.conversations.replaceIndex(body);
    const match = conversation.exec(name);
    if (match) {
      requireThat(body.id === match[1] && Array.isArray(body.turns), 'storage', 'Conversation identity changed.');
      return this.conversations.write(body, 0);
    }
    const run = operation.exec(name);
    if (run) requireThat(run[1] === digest(canonical([body.principal, body.projectId, body.operationId])) &&
      typeof body.requestDigest === 'string' && typeof body.core?.requestId === 'string', 'storage', 'Operation identity changed.');
    const kind = run ? 'operation' : 'metadata';
    committed(await this.store.owner(ownerOf(name)).commit({
      changes: [{ kind, id: run?.[1] ?? name, expected: null, body }],
      ...(run ? { receipt: { changeId: 'operation:' + run[1], digest: body.requestDigest, result: body.core } } : {}),
    }));
  }
  value(name: string): unknown {
    if (name === activity) return this.activity.read();
    if (name === events) return this.events();
    if (name === notebook) return this.kernel.read();
    if (name === index) return this.conversations.index();
    const match = conversation.exec(name);
    if (match) return this.conversations.load(match[1]);
    const run = operation.exec(name);
    if (run) return this.rho.read('operation', run[1])?.body;
    return this.store.owner(ownerOf(name)).read('metadata', name)?.body;
  }
  names(format: Format) {
    const names = [events, activity];
    if (format >= 2 && this.store.owner('kernel').read('notebook', 'index')) names.push(notebook);
    if (format >= 3 && this.rho.read('conversation-index', 'all')) names.push(index);
    for (const row of this.rho.list('conversation')) names.push('rho/conversations/' + row.id + '.json');
    for (const row of this.rho.list('operation')) names.push('rho/operations/' + row.id + '.json');
    for (const owner of ['rho', 'documents', 'annotations', 'files', 'console', 'kernel', 'skills', 'figures', 'agent']) {
      for (const row of this.store.owner(owner).list('metadata')) names.push(row.id);
    }
    for (const name of names) requireThat(stageOf(name) <= format, 'scope', 'Invalid project record path.');
    return names;
  }
  verify(name: string, bytes: Uint8Array) {
    if (journal(name)) return;
    const expected = unwrap(bytes, name);
    if (name === notebook) delete expected.notebookGeneration;
    const run = operation.exec(name);
    if (run) {
      const receipt = this.store.receipt('rho', 'operation:' + run[1]);
      requireThat(receipt && receipt.digest === expected.requestDigest && canonical(receipt.result) === canonical(expected.core),
        'storage', 'Original request receipt did not match.');
    }
    requireThat(digest(canonical(this.value(name))) === digest(canonical(expected)), 'storage', 'Migration readback differs.', { name });
  }
}
