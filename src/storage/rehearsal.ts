// Only compiled for source checks. No configuration switch or HTTP request
// can turn a registered folder into a rehearsal.
import path from 'node:path';
import { requireThat } from '@rho-workspace/plugin-contracts';
import { RhoService } from '../server.js';
import type { Project } from '../state.js';
import { checked, type Sandbox } from './preview.js';
import { ProjectStore } from './store.js';
import { RecordLayout } from './layout.js';

export function rehearsal(sandbox: Sandbox, config: ConstructorParameters<typeof RhoService>[0],
    limits?: Partial<import('./policy.js').StoreLimits>): RhoService {
  const lab = { ...sandbox };
  return new class extends RhoService {
    protected async canRecover(root: string) { return root === lab.root; }
    protected async checkFormat(root: string) {
      requireThat(root === lab.root, 'scope', 'Only the selected rehearsal folder can open.');
      await checked(lab);
    }
    protected async openRecords(project: Project, nonce: string) {
      const { entry, db } = await checked(lab);
      requireThat(project.root === lab.root && project.id === entry.projectId, 'scope', 'Rehearsal identity changed.');
      const store = await ProjectStore.open({ file: path.join(db, 'records.sqlite'), nonce, format: entry.format, identity: entry.identity, limits });
      try {
        await store.backup();
        return new RecordLayout(store, project.id);
      } catch (err) { await store.close(); throw err; }
    }
  }({ ...config, example: false });
}
