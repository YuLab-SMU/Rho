import * as fs from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { serviceDigest } from './service-digest.mjs';
import { pluginIds } from '../../dist/plugins.js';
import { packageFacts, pluginListing } from '../../dist/plugin-inventory.js';
// A finite, descriptive build inventory. Reduced installations keep this copy
// without importing absent owners. It contributes no operations, Skills or grants.
const plugins = [];
for (const id of pluginIds) {
  const { plugin } = await import('@rho-workspace/plugin-' + id);
  const facts = await packageFacts(plugin.package);
  plugins.push({ id, package: plugin.package, version: plugin.version, packageVersion: facts.version, requires: plugin.requires, presentation: plugin.presentation,
    listing: pluginListing(plugin, facts) });
}
await fs.writeFile(new URL('../../dist/plugin-inventory.json', import.meta.url), JSON.stringify({ schemaVersion: 1, plugins }, null, 2) + '\n');

const repoRoot = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));
const gitShortHead = (cwd) => {
  try {
    const out = execFileSync('git', ['-C', cwd, 'rev-parse', '--short=12', 'HEAD'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    return /^[a-f0-9]{7,40}$/.test(out) ? out : null;
  } catch { return null; }
};
const gitDirty = (cwd) => {
  try {
    const out = execFileSync('git', ['-C', cwd, 'status', '--porcelain'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 2000 }).trim();
    return out.length > 0;
  } catch { return null; }
};
const pluginsRepo = path.resolve(repoRoot, '..', 'Rho-plugins');
const buildInfo = {
  schemaVersion: 1,
  builtAt: new Date().toISOString(),
  serviceSha256: await serviceDigest(path.join(repoRoot, 'dist')),
  gitCommit: gitShortHead(repoRoot),
  gitDirty: gitDirty(repoRoot),
  pluginsCommit: gitShortHead(pluginsRepo),
  plugins: Object.fromEntries(plugins.map(p => [p.id, p.packageVersion ?? p.version])),
};
await fs.writeFile(new URL('../../dist/build-info.json', import.meta.url), JSON.stringify(buildInfo, null, 2) + '\n');
