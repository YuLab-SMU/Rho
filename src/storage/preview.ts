// Test-only fixtures exercise each intermediate format and fault boundary.
import fs from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { atomicJson, confined, readJson, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import * as migration from './migration.js';
import { volume } from './volume.js';
import { requireWal } from './policy.js';

export type Sandbox = { root: string; token: string };
export { sources } from './migration.js';
export async function createSandbox(): Promise<Sandbox> {
  const root = await fs.realpath(await fs.mkdtemp(path.join(tmpdir(), 'rho-record-lab-')));
  const token = randomUUID();
  await atomicJson(path.join(root, '.preview'), { token, root });
  await stateDirectory(root, '.rho/rho');
  return { root, token };
}
async function location({ root, token }: Sandbox) {
  const temp = await fs.realpath(tmpdir());
  requireThat(path.dirname(root) === temp && /^rho-record-lab-[a-zA-Z0-9]+$/.test(path.basename(root))
    && root === await fs.realpath(root), 'scope', 'Use a newly created storage rehearsal directory.');
  const mark = await readJson<Sandbox>(await confined(root, '.preview'));
  requireThat(mark.root === root && token && mark.token === token, 'scope', 'Unknown storage rehearsal.');
  requireThat(await volume(root) === 'local', 'unavailable', 'Use a local volume.');
  requireWal();
  return { root, token };
}
function isolate<A extends unknown[], R>(run: (target: Sandbox, ...args: A) => Promise<R>) {
  return async (sandbox: Sandbox, ...args: A) => run(await location(sandbox), ...args);
}
export const checked = isolate(migration.checked);
export const plan = isolate(migration.plan);
export const upgrade = isolate(migration.upgrade);
export const openRecords = isolate(migration.openRecords);
export const inspectRecords = isolate(migration.inspectRecords);
export const exportLegacy = isolate(migration.exportLegacy);
export const materialize = isolate(migration.materialize);
export const rollback = isolate(migration.rollback);
