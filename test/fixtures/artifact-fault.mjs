import fs from 'node:fs/promises';
import path from 'node:path';
import { readdirSync } from 'node:fs';
import { atomicJson, canonical, confined, digest, readJson } from '@rho-workspace/plugin-contracts';
import { syncBuiltinESMExports } from 'node:module';
import { Plugins } from '../../dist/plugins.js';
import { Requests } from '../../dist/requests.js';

export async function openProject(root, plugins = ['files']) {
  const assembly = new Plugins({ plugins });
  await assembly.load();
  const project = { root, id: 'test' };
  const owners = assembly.project(root, project.id);
  // Exercise the old reader's rename and fsync cuts on real legacy copies.
  // Only the fixture can select this adapter. Service requests use the store.
  const dir = path.join(root, '.rho/rho/operations');
  const legacy = {
    names: () => readdirSync(dir).filter(name => /^[a-f0-9]{64}\.json$/.test(name)).map(name => path.basename(name, '.json')),
    async read(name, fallback) { return readJson(await confined(dir, name + '.json', true), fallback); },
    async save(run) {
      const id = digest(canonical([run.principal, project.id, run.operationId]));
      const file = await confined(dir, id + '.json', true);
      try { await atomicJson(file, run); }
      catch (error) {
        const saved = await readJson(file, null);
        if (JSON.stringify(saved) !== JSON.stringify(run)) throw error;
        if (process.platform !== 'win32') {
          const folder = await fs.open(dir, 'r');
          try { await folder.sync(); } finally { await folder.close(); }
        }
      }
    },
  };
  return { owners, requests: new Requests(project, {}, {}, owners, legacy) };
}

if (process.argv[2] === 'exit-during-check') {
  const [, , , root, phase] = process.argv;
  const { requests } = await openProject(root);
  const rename = fs.rename;
  let snapshots = 0;
  fs.rename = async (source, target) => {
    const dir = path.basename(path.dirname(target));
    if (dir === 'operations' && phase === 'before') process.exit(42);
    await rename(source, target);
    if (dir === 'snapshots' && phase === 'snapshot-' + (++snapshots)) process.exit(42);
    if (dir === 'operations' && phase === 'after') process.exit(42);
  };
  syncBuiltinESMExports();
  await requests.check({ id: 'operator', methods: [] }, 'run');
  if (phase === 'pre-notify') process.exit(42);
  throw new Error('Failed to reach requested write boundary');
}
