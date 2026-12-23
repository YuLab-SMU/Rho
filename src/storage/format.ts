import fs from 'node:fs/promises';
import path from 'node:path';
import { confined, readJson, requireThat } from '@rho-workspace/plugin-contracts';
import { upgradeProjectReader } from '../project-format.js';
import { requireWal, recovery } from './policy.js';
import { volume } from './volume.js';

export const current = 4;
export const marker = { storage: 'rho-sqlite', format: current, minimumRhoVersion: '0.5.34' };
export const exists = (file: string) => fs.lstat(file).catch(e => { if (e.code !== 'ENOENT') throw e; });
export type Target = { root: string; id?: string; token?: string };
export async function paths({ root, token }: Target) {
  const dir = await confined(root, '.rho', true), db = await confined(root, '.rho/db', true);
  const legacy = await confined(root, '.rho/rho', true);
  const old = await exists(legacy);
  let signature: string | undefined;
  if (old && !old.isDirectory()) {
    requireThat(old.isFile() && old.nlink === 1 && old.size <= 4096, 'unavailable', upgradeProjectReader);
    const header = await readJson<any>(legacy).catch(() => null);
    if (token !== undefined) {
      requireThat(header?.preview === token && [1, 2, 3, 4].includes(header.format), 'unavailable', upgradeProjectReader);
    } else {
      requireThat(header?.storage === marker.storage && header.format === current &&
        header.minimumRhoVersion === marker.minimumRhoVersion && /^[a-f0-9]{64}$/.test(header.signature),
        'unavailable', upgradeProjectReader);
      signature = header.signature;
    }
  }
  return { dir, db, legacy, signature };
}

// Check all three prerequisites before creating even a lock or .rho folder.
// Recheck the marker under the project lease before doing any migration.
export async function preflight(root: string, rollingBack = false) {
  requireThat(root === await fs.realpath(root) && (await fs.stat(root)).isDirectory(), 'scope', 'Open the original project folder.');
  const result = await paths({ root });
  const { dir, db, signature } = result;
  const folder = await exists(dir), store = await exists(db);
  requireThat((!folder || folder.isDirectory()) && (!store || store.isDirectory()), 'storage', recovery);
  const local = async (folder: string) => requireThat(await volume(folder) === 'local',
    'unavailable', 'Keep the project on a verified local volume. Attach network folders as project sources.');
  await local(root);
  if (folder && (await fs.stat(root)).dev !== folder.dev) await local(dir);
  if (store && store.dev !== folder?.dev) await local(db);
  requireWal();
  if (store || signature) {
    requireThat(store, 'storage', recovery);
    const journal = await exists(await confined(db, 'migration.json', true));
    requireThat(journal?.isFile() && journal.nlink === 1 || !signature && !(await fs.readdir(db)).length,
      'storage', recovery);
    if (await exists(await confined(db, 'complete.json', true))) requireThat(signature || rollingBack, 'storage', recovery);
    requireThat(rollingBack || !await exists(path.join(db, 'rollback.json')), 'conflict', 'Finish the interrupted rollback with rho storage rollback.');
  }
  return result;
}
