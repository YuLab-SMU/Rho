import fs from 'node:fs/promises';
import path from 'node:path';
import { syncBuiltinESMExports } from 'node:module';
import { Plugins } from '../../dist/plugins.js';
import { Requests } from '../../dist/requests.js';

export async function openProject(root, plugins = ['files']) {
  const assembly = new Plugins({ plugins });
  await assembly.load();
  const project = { root, id: 'test' };
  const owners = assembly.project(root, project.id);
  return { owners, requests: new Requests(project, {}, async () => {}, {}, owners) };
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
