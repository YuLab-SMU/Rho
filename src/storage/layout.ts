import { canonical, digest, requireThat } from '@rho-workspace/plugin-contracts';
import { KernelRecordIndex } from '@rho-workspace/plugin-kernel';
import { ConversationRecords, committed } from './conversation.js';
import type { ProjectStore } from './store.js';

export const stages = [1, 2, 3, 4] as const;
export type Format = typeof stages[number];
export const notebook = 'plugins/kernel/state.json';
export const activity = 'rho/activity.json', events = 'rho/events.json', index = 'rho/conversations/index.json';
const conversation = /^rho\/conversations\/([a-zA-Z0-9_-]+)\.json$/;
const operation = /^rho\/operations\/([0-9a-f]{64})\.json$/;
export function stageOf(name: string) {
  if (name === events || name === activity) return 1;
  if (name === notebook || /^plugins\/kernel\/history(?:\.pending)?\.json$/.test(name)) return 2;
  if (conversation.test(name)) return 3;
  if (/^rho\/(bindings|previews|selection|capabilities|interactions|task-map|task-routing|presentation|visibility|notes-branches|claims-ledger|feedback|presentation-witness)\.json$/.test(name)
    || /^rho\/(contexts|compositions|operations|evidence-exports)\/[\w.-]+\.json$/.test(name)
    || /^plugins\/(documents\/[\w-]+\.(?:base|json)|annotations\/state\.json|(?:resources|pending-snapshots)\.json|console\/(?:commands|receipts|terminal-commands|retired)\.json|kernel\/(?:places|inspected-figures)\.json|skills\/changes\.json|figures\/[\w-]+\/f-[\w-]+\.json|agent\/(?:delivery|native)\.json)$/.test(name)) return 4;
  return Infinity;
}
export function ownerOf(name: string) {
  if (name.startsWith('rho/')) return 'rho';
  const segment = name.split('/')[1];
  return segment.endsWith('.json') ? 'files' : segment;
}
const unwrap = (data: Uint8Array, name: string) => name.endsWith('.base') ? Buffer.from(data).toString('base64') : JSON.parse(Buffer.from(data).toString('utf8'));
export const checksum = (data: Uint8Array, name: string) => digest(canonical(unwrap(data, name)));
export const journal = (name: string) => name.startsWith('plugins/kernel/history');

export class RecordLayout {
  readonly conversations;
  readonly kernel;
  private rho;
  constructor(readonly store: ProjectStore, readonly projectId: string) {
    this.rho = store.owner('rho');
    this.conversations = new ConversationRecords(this.rho);
    this.kernel = new KernelRecordIndex(store.owner('kernel'));
  }
  onActivity?: (cursor: number) => void;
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
      entries: this.rho.list('activity').map(row => row.body as Record<string, unknown>),
    })),
    append: async (entry: Parameters<ProjectStore['activity']>[0]) => {
      const result = committed(await this.store.activity(entry));
      this.onActivity?.(result.cursor);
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
    if (run) requireThat(run[1] === digest(canonical([body.principal, body.projectId, body.operationId])), 'storage', 'Operation identity changed.');
    const kind = run ? 'operation' : 'metadata';
    committed(await this.store.owner(ownerOf(name)).commit({
      changes: [{ kind, id: run?.[1] ?? name, expected: null, body }],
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
    requireThat(digest(canonical(this.value(name))) === digest(canonical(expected)), 'storage', 'Migration readback differs.', { name });
  }
}
