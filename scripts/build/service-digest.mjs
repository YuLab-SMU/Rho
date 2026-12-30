import { createHash } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';

// The service is emitted as individual modules. Rebuilding an imported module
// can leave every entry point byte-for-byte identical. Vite owns dist/web.
export async function serviceDigest(dist) {
  const hash = createHash('sha256');
  async function visit(prefix) {
    const entries = await readdir(path.join(dist, prefix), { withFileTypes: true });
    for (const entry of entries.sort((a, b) => a.name < b.name ? -1 : a.name > b.name ? 1 : 0)) {
      const name = prefix + entry.name;
      if (entry.isDirectory() && name !== 'web') await visit(name + '/');
      if (!entry.isFile() || !/\.[cm]?js$/.test(name)) continue;
      hash.update(name + '\0').update(await readFile(path.join(dist, name))).update('\0');
    }
  }
  await visit('');
  return hash.digest('hex');
}
