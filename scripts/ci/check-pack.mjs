import * as fs from 'node:fs/promises';
const root = new URL('../../', import.meta.url);
const manifest = JSON.parse(await fs.readFile(new URL('package.json', root), 'utf8'));
for (const name of Object.keys(manifest.dependencies).filter(n => n.startsWith('@rho-workspace/plugin-'))) {
  if ((await fs.lstat(new URL('node_modules/' + name, root))).isSymbolicLink()) throw new Error('Development plugin override is linked. Use npm run pack:local -- --core BINARY --core-source REPOSITORY to assemble selected immutable plugin artifacts.');
}
await fs.access(new URL('dist/cli.js', root));

// Guard against regressions back to un-deduplicated contract serialization.
const ownersDistBytes = (await fs.stat(new URL('dist/contracts/owners.generated.js', root))).size;
if (ownersDistBytes > 600 * 1024) throw new Error(`dist/contracts/owners.generated.js exceeds 600 KiB budget (${ownersDistBytes} bytes).`);
const opsDir = new URL('protocol/operations/', root);
let opsBytes = 0;
for (const name of await fs.readdir(opsDir)) {
  if (name.endsWith('.json')) opsBytes += (await fs.stat(new URL(name, opsDir))).size;
}
if (opsBytes > 1200 * 1024) throw new Error(`protocol/operations/*.json exceeds 1200 KiB budget (${opsBytes} bytes).`);
const contractTypesBytes = (await fs.stat(new URL('src/contracts/contract.generated.ts', root))).size;
if (contractTypesBytes > 400 * 1024) throw new Error(`src/contracts/contract.generated.ts exceeds 400 KiB budget (${contractTypesBytes} bytes).`);

// Guard against regressions back to eager 1.8+ MB main entry chunks (keep Home/initial paint < 450 KiB raw).
const webManifest = JSON.parse(await fs.readFile(new URL('dist/web/.vite/manifest.json', root), 'utf8'));
const entryAsset = webManifest['index.html']?.file;
if (!entryAsset) throw new Error('dist/web/.vite/manifest.json is missing index.html entry.');
const entryBytes = (await fs.stat(new URL('dist/web/' + entryAsset, root))).size;
if (entryBytes > 450 * 1024) throw new Error(`dist/web/${entryAsset} exceeds 450 KiB raw entry budget (${entryBytes} bytes).`);
