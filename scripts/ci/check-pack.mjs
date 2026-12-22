import { checkPackBudgets } from './pack-budgets.mjs';
import { fileURLToPath } from 'node:url';
import * as fs from 'node:fs/promises';
const root = new URL('../../', import.meta.url);
const manifest = JSON.parse(await fs.readFile(new URL('package.json', root), 'utf8'));
for (const name of Object.keys(manifest.dependencies).filter(n => n.startsWith('@rho-workspace/plugin-'))) {
  if ((await fs.lstat(new URL('node_modules/' + name, root))).isSymbolicLink()) throw new Error('Development plugin override is linked. Use npm run pack:local -- --core BINARY --core-source REPOSITORY to assemble selected immutable plugin artifacts.');
}
console.log(await checkPackBudgets(fileURLToPath(root)));
