#!/usr/bin/env node
// Fast (< 200 ms) static preflight catching packaging regressions BEFORE pushing to CI:
//   1. Checks Rho build outputs and bundle/contract size budgets (same budgets as check-pack.mjs,
//      without failing on local development symlink overrides).
//   2. Validates components.json pins are immutable 40-hex commit SHAs.
//   3. If ../Rho-plugins is present, statically verifies every plugin's `package.json` `files`
//      against `Rho-plugins/scripts/pack.mjs`'s runner allowlist and leak guard — catching issues
//      like a new runner script missing from `runners[id]` in < 100 ms locally or in Linux CI.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(fileURLToPath(new URL('../..', import.meta.url)));

async function exists(p) {
  return fs.access(p).then(() => true, () => false);
}

async function walkFiles(dir, prefix = '', out = []) {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === '.git' || entry.name === '.DS_Store') continue;
    const full = path.join(dir, entry.name);
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
    if (entry.isDirectory()) await walkFiles(full, rel, out);
    else if (entry.isFile()) out.push(rel);
  }
  return out;
}

// 1. Validate components.json pins
const components = JSON.parse(await fs.readFile(path.join(root, 'components.json'), 'utf8'));
for (const owner of ['core', 'plugins']) {
  const sha = components?.[owner]?.commit;
  if (typeof sha !== 'string' || !/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error(`components.json ${owner}.commit must be a 40-hex SHA, got: ${JSON.stringify(sha)}`);
  }
}

// 2. Verify built Rho outputs and size budgets (mirrors scripts/ci/check-pack.mjs)
await fs.access(path.join(root, 'dist/cli.js'));
const ownersDistBytes = (await fs.stat(path.join(root, 'dist/contracts/owners.generated.js'))).size;
if (ownersDistBytes > 600 * 1024) {
  throw new Error(`dist/contracts/owners.generated.js exceeds 600 KiB budget (${ownersDistBytes} bytes).`);
}
const opsDir = path.join(root, 'protocol/operations');
let opsBytes = 0;
for (const name of await fs.readdir(opsDir)) {
  if (name.endsWith('.json')) opsBytes += (await fs.stat(path.join(opsDir, name))).size;
}
if (opsBytes > 1200 * 1024) {
  throw new Error(`protocol/operations/*.json exceeds 1200 KiB budget (${opsBytes} bytes).`);
}
const contractTypesBytes = (await fs.stat(path.join(root, 'src/contracts/contract.generated.ts'))).size;
if (contractTypesBytes > 400 * 1024) {
  throw new Error(`src/contracts/contract.generated.ts exceeds 400 KiB budget (${contractTypesBytes} bytes).`);
}
const webManifest = JSON.parse(await fs.readFile(path.join(root, 'dist/web/.vite/manifest.json'), 'utf8'));
const entryAsset = webManifest['index.html']?.file;
if (!entryAsset) throw new Error('dist/web/.vite/manifest.json is missing index.html entry.');
const entryBytes = (await fs.stat(path.join(root, 'dist/web', entryAsset))).size;
if (entryBytes > 450 * 1024) {
  throw new Error(`dist/web/${entryAsset} exceeds 450 KiB raw entry budget (${entryBytes} bytes).`);
}

// 3. Static Rho-plugins pack.mjs allowlist & leak check (when sibling checkout is present)
const pluginsRepo = path.resolve(root, '..', 'Rho-plugins');
const pluginsPackScript = path.join(pluginsRepo, 'scripts/pack.mjs');
let checkedPlugins = 0;
if (await exists(pluginsPackScript)) {
  const packSrc = await fs.readFile(pluginsPackScript, 'utf8');
  const idsMatch = packSrc.match(/const\s+ids\s*=\s*(\[[^\]]+\])/);
  const runnersMatch = packSrc.match(/const\s+runners\s*=\s*(\{[^}]+\})/);
  if (!idsMatch || !runnersMatch) {
    throw new Error('Could not parse ids/runners allowlist from ../Rho-plugins/scripts/pack.mjs');
  }
  const ids = Function(`"use strict"; return (${idsMatch[1]});`)();
  const runners = Function(`"use strict"; return (${runnersMatch[1]});`)();
  const allowedBase = /^(dist\/|skills\/(?:[^/]+\/)*SKILL\.md$|package\.json$|README\.md$|LICENSE$|rho-ui\.json$)/;
  const leakPattern = /DESeq2|airway|apeglm|dexamethasone|real-r-analysis|agent-eval/i;

  for (const id of ['contracts', ...ids]) {
    const folder = path.join(pluginsRepo, id === 'contracts' ? 'packages/contracts' : 'plugins/' + id);
    const manifest = JSON.parse(await fs.readFile(path.join(folder, 'package.json'), 'utf8'));
    const packagedFiles = new Set(['package.json']);
    for (const std of ['README.md', 'LICENSE']) {
      if (await exists(path.join(folder, std))) packagedFiles.add(std);
    }
    for (const entry of manifest.files ?? []) {
      const clean = String(entry).replace(/^\.\//, '').replace(/\/$/, '');
      const full = path.join(folder, clean);
      const stat = await fs.lstat(full).catch(() => null);
      if (!stat) continue;
      if (stat.isDirectory()) {
        for (const rel of await walkFiles(full, clean)) packagedFiles.add(rel);
      } else if (stat.isFile()) {
        packagedFiles.add(clean);
      }
    }
    for (const rel of packagedFiles) {
      const inRunners = runners[id]?.includes(rel);
      if (!inRunners && (!allowedBase.test(rel) || /\.R$/.test(rel))) {
        throw new Error(`Unexpected packaged input in Rho-plugins/${id}: ${rel} (add to runners.${id} in Rho-plugins/scripts/pack.mjs or exclude from package.json files).`);
      }
      if (/^dist\/.*\.(js|json)$/.test(rel) || inRunners) {
        const code = await fs.readFile(path.join(folder, rel), 'utf8');
        if (leakPattern.test(code)) {
          throw new Error(`Project/evaluation code leaked into Rho-plugins/${id}: ${rel}`);
        }
      }
    }
    checkedPlugins++;
  }
}

console.log(
  `check:pack OK — entry=${(entryBytes / 1024).toFixed(1)} KiB (<450), ` +
  `owners=${(ownersDistBytes / 1024).toFixed(1)} KiB (<600), ` +
  `ops=${(opsBytes / 1024).toFixed(1)} KiB (<1200), ` +
  `types=${(contractTypesBytes / 1024).toFixed(1)} KiB (<400)` +
  (checkedPlugins ? `, plugins=${checkedPlugins} verified against pack.mjs` : ''),
);
