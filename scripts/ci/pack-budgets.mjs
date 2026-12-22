import fs from 'node:fs/promises';
import path from 'node:path';
import { gzipSync } from 'node:zlib';

// Include the transitive static imports of the Home entry once per emitted
// file. An import may also occur dynamically, or in more than one chunk.
export async function initialScripts(manifest, read) {
  const seen = new Set(), files = new Set();
  const pending = ['index.html'];
  let raw = 0, gzip = 0, entry = 0;
  while (pending.length) {
    const key = pending.pop();
    if (seen.has(key)) continue;
    seen.add(key);
    const chunk = manifest[key];
    if (!chunk?.file || !/^assets\/[^/\\]+\.m?js$/.test(chunk.file)) throw new Error('Invalid or missing initial script for ' + key);
    pending.push(...(chunk.imports ?? []));
    if (files.has(chunk.file)) continue;
    files.add(chunk.file);
    const bytes = await read(chunk.file);
    if (key === 'index.html') entry = bytes.length;
    raw += bytes.length;
    gzip += gzipSync(bytes).length;
  }
  return { entry, initial: raw, gzip };
}

export function checkSizes(measured, limits) {
  return Object.entries(limits).map(([key, kib]) => {
    const bytes = measured[key];
    if (!Number.isSafeInteger(bytes) || bytes > kib * 1024) throw new Error(`${key} exceeds ${kib} KiB budget (${bytes} bytes).`);
    return `${key}=${(bytes / 1024).toFixed(1)} KiB (limit ${kib})`;
  }).join(', ');
}

export async function checkPackBudgets(root) {
  await fs.access(path.join(root, 'dist/cli.js'));
  const web = path.join(root, 'dist/web');
  const manifest = JSON.parse(await fs.readFile(path.join(web, '.vite/manifest.json'), 'utf8'));
  const scripts = await initialScripts(manifest, name => fs.readFile(path.join(web, name)));
  const opsDir = path.join(root, 'protocol/operations');
  let ops = 0;
  for (const name of await fs.readdir(opsDir)) {
    if (name.endsWith('.json')) ops += (await fs.stat(path.join(opsDir, name))).size;
  }
  const owners = (await fs.stat(path.join(root, 'dist/contracts/owners.generated.js'))).size;
  const types = (await fs.stat(path.join(root, 'src/contracts/contract.generated.ts'))).size;
  return checkSizes({ ...scripts, owners, ops, types }, {
    entry: 450, initial: 750, gzip: 250, owners: 600, ops: 1200, types: 400,
  });
}
