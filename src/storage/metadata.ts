import { AsyncLocalStorage } from 'node:async_hooks';
import path from 'node:path';
import { fileMetadata, MetadataFiles, requireThat } from '@rho-workspace/plugin-contracts';
import type { Project } from '../state.js';
import { committed } from './conversation.js';
import type { RecordLayout } from './layout.js';
import { operation, ownerOf, stageOf } from './schema.js';

// Background jobs and other services must never inherit a binding by path.
// Only the project object that holds the lease has access to the writer.
const active = new WeakMap<Project, RecordLayout>();
export function bindRecords(project: Project, layout: RecordLayout) { active.set(project, layout); }
export function metadata(project: Project, owner = 'rho') { return ownerMetadata(project.root, active.get(project), owner); }

type Row = { owner: string; name: string; expected: number | null; body: unknown };
type Change = { type: string; subject: string; principal?: string };
type Batch = { layout: RecordLayout; pending: Map<string, Row>; versions: Map<string, number | null>;
  events: Change[]; closed: boolean; restore: boolean };
const requests = new AsyncLocalStorage<Batch>();
function batchFor(layout?: RecordLayout, owner?: string) {
  const batch = requests.getStore();
  if (!batch || batch.closed || batch.layout !== layout) return;
  // Stopping an active runtime during restore is a separate real-world
  // action. Keep its outcome even if the later import fails.
  if (batch.restore && owner && !['documents', 'annotations', 'files', 'rho'].includes(owner)) return;
  return batch;
}
export function stageEvent(p: Project, event: Change) {
  const batch = batchFor(active.get(p));
  if (!batch || batch.restore) return false;
  batch.events.push(event);
  return true;
}
export function storesMetadata(p: Project) { return active.get(p)?.store.format === 4; }
export function hasStagedChanges(p: Project) {
  return Boolean(batchFor(active.get(p))?.pending.size);
}

// Handlers in the project queue prepare plain data. No database lock spans
// an await. A rejected handler discards the staged set, including its events.
export async function transactMetadata<T>(p: Project, run: () => Promise<T>, restore = false): Promise<T> {
  const layout = active.get(p);
  if (!layout || layout.store.format !== 4 || batchFor(layout)) return run();
  const batch: Batch = { layout, pending: new Map(), versions: new Map(), events: [], closed: false, restore };
  try {
    const value = await requests.run(batch, run);
    batch.closed = true;
    if (restore) batch.events.push({ type: 'workspace.restored', subject: p.id });
    if (batch.pending.size || batch.events.length) {
      const result = committed(await layout.store.publishMetadata([...batch.pending.values()], batch.events));
      for (let i = batch.events.length - 1; i >= 0; --i) layout.onEvent?.(result.cursor - i);
    }
    return value;
  } finally {
    batch.closed = true;
    batch.pending.clear();
    batch.versions.clear();
    batch.events.length = 0;
  }
}

export function ownerMetadata(root: string, layout: RecordLayout | undefined, owner: string) {
  if (!layout || layout.store.format < 2) return fileMetadata;
  const { store } = layout;
  const rhoDirectory = '.rho/db/state';
  const identifier = (file: string) => {
    const name = path.relative(path.join(root, '.rho'), file).split(path.sep).join('/');
    requireThat(!path.isAbsolute(name) && !name.split('/').includes('..'), 'scope', 'Expected project metadata.');
    return name.replace(/^db\/state(?=\/|$)/, 'rho');
  };
  // The Agent owns its binding, intent and context documents in the shared
  // application namespace. It may not access unrelated application records.
  const permitted = (name: string) => ownerOf(name) === owner ||
    (owner === 'agent' && /^rho\/(bindings\.json$|previews\.json$|contexts\/)/.test(name));
  const key = (file: string) => {
    const name = identifier(file);
    requireThat(stageOf(name) === 4 && store.format === 4 && permitted(name), 'scope', 'Unexpected metadata owner.');
    return name;
  };
  return new MetadataFiles({
    rhoDirectory,
    handles(file) {
      const name = identifier(file);
      if (store.format < 4 || stageOf(name) !== 4) return false;
      key(file);
      return true;
    },
    names(directory) {
      if (store.format < 4) return [];
      const prefix = identifier(directory) + '/';
      if (prefix === 'rho/operations/' && owner === 'rho') return store.ids('rho', 'operation').map(id => id + '.json');
      const ids = new Set((owner === 'agent' ? ['rho', 'agent'] : [owner]).flatMap(id => store.ids(id, 'metadata')));
      for (const row of batchFor(layout, owner)?.pending.values() ?? []) {
        if (row.body === null) ids.delete(row.name);
        else ids.add(row.name);
      }
      return [...new Set([...ids].filter(id => id.startsWith(prefix) && permitted(id) && stageOf(id) === 4)
        .map(id => id.slice(prefix.length).split('/')[0]))];
    },
    read(file) {
      const id = key(file);
      const run = operation.exec(id);
      if (run) return store.owner('rho').read('operation', run[1])?.body;
      const batch = batchFor(layout, owner);
      const pending = batch?.pending.get(id);
      if (pending) return pending.body === null ? undefined : structuredClone(pending.body);
      const row = store.owner(ownerOf(id)).read('metadata', id);
      if (batch && !batch.versions.has(id)) batch.versions.set(id, row?.version ?? null);
      return row?.body;
    },
    async write(rows) {
      const target = ownerOf(key(rows[0].file));
      const records = store.owner(target);
      const batch = batchFor(layout, owner);
      const changes = rows.map(({ file, value }) => {
        const id = key(file);
        requireThat(!operation.test(id) && ownerOf(id) === target, 'scope', 'A batch must belong to one metadata owner.');
        const expected = batch?.versions.has(id) ? batch.versions.get(id)! : records.read('metadata', id)?.version ?? null;
        return { kind: 'metadata', id, expected, body: value };
      });
      if (batch) {
        for (const { id, expected, body } of changes) {
          batch.versions.set(id, expected);
          batch.pending.set(id, { owner: target, name: id, expected, body: structuredClone(body) });
        }
      } else committed(await records.commit({ changes }));
    },
  });
}
