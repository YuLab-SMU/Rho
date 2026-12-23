import { canonical, digest, requireThat } from '@rho-workspace/plugin-contracts';
import type { ProjectStore } from './store.js';
import type { Operation } from '../requests.js';
import { committed } from './conversation.js';

export type OperationEvent = 'operation.accepted' | 'operation.delivery' | 'operation.observed' | 'operation.cancel-requested';

export class OperationRecords {
  private versions = new WeakMap<Operation, { version: number; identity: string }>();
  private records;
  constructor(private store: ProjectStore, private notify?: (cursor: number) => void) {
    this.records = store.owner('rho');
  }
  names() { return this.store.ids('rho', 'operation').map(id => id + '.json'); }
  read(file: string, fallback?: null): Operation | null {
    const id = file.replace(/\.json$/, '');
    const row = this.records.read('operation', id);
    if (!row) {
      if (fallback === null) return null;
      throw Object.assign(new Error('Request not found.'), { code: 'ENOENT' });
    }
    const run = row.body as Operation;
    requireThat(id === digest(canonical([run.principal, run.projectId, run.operationId])) && typeof run.core?.requestId === 'string' && run.core.requestId,
      'storage', 'Request identity changed. Keep the original record.');
    // Historical native IDs can differ from the application key.
    this.versions.set(run, { version: row.version, identity: canonical(run.core) });
    return run;
  }
  async save(run: Operation, event: OperationEvent | null) {
    requireThat(event || run.delivery === 'sending', 'condition', 'A visible operation update needs a notification.');
    const accepting = event === 'operation.accepted';
    const id = digest(canonical([run.principal, run.projectId, run.operationId]));
    const prior = this.versions.get(run);
    const expected = accepting ? null : prior?.version;
    requireThat((accepting ? id === run.core.requestId : prior?.identity === canonical(run.core)) && expected !== undefined, 'stale', 'Observe the original request before saving.');
    const result = await this.records.commit({
      changes: [{ kind: 'operation', id, expected, body: run }],
      events: event ? [{ type: event, subject: run.operationId }] : [],
      ...(accepting ? {
        receipt: { changeId: 'operation:' + id, digest: run.requestDigest, result: run.core },
      } : {}),
    });
    const saved = committed(result);
    this.versions.set(run, { version: saved.version, identity: canonical(run.core) });
    if (event) this.notify?.(saved.cursor);
  }
}
