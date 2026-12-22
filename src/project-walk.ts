import type { RhoOutput } from './contracts/contract.generated.js';

// Folders that hold installed tools or caches rather than the work itself.
const skipped = new Set(['node_modules', 'renv', 'packrat', '__pycache__', 'venv', '.venv', 'site-library', '.ipynb_checkpoints', '.Rproj.user', '.snakemake', '.nextflow']);
// The protected resource is the local service: a walk reads at most this many folders,
// this deep, and keeps this many files. Past a limit the counts say they are partial.
export const walkLimits = { maxFolders: 48, maxDepth: 5, maxFiles: 4000 };

type Listing = RhoOutput<'project.entries'>;

export async function walkProjectFiles(list: (folder: string) => Promise<Listing>): Promise<Listing> {
  const files: Listing['entries'] = [];
  const queue: Array<{ path: string; depth: number }> = [{ path: '', depth: 0 }];
  const visitedFolders = new Set<string>(['']);
  const seenFiles = new Set<string>();
  let folders = 0, truncated = false;
  while (queue.length) {
    if (folders >= walkLimits.maxFolders) { truncated = true; break; }
    const next = queue.shift()!;
    folders++;
    const listing = await list(next.path);
    if (listing.truncated) truncated = true;
    for (const entry of listing.entries) {
      if (entry.hidden) continue;
      if (entry.kind === 'folder') {
        if (skipped.has(entry.name)) continue;
        if (visitedFolders.has(entry.path)) continue;
        if (next.depth + 1 > walkLimits.maxDepth || entry.path.length > 1024) { truncated = true; continue; }
        visitedFolders.add(entry.path);
        queue.push({ path: entry.path, depth: next.depth + 1 });
      } else {
        if (seenFiles.has(entry.path)) continue;
        if (files.length >= walkLimits.maxFiles) { truncated = true; break; }
        seenFiles.add(entry.path);
        files.push(entry);
      }
    }
  }
  return { path: '', roots: ['.'], total: files.length, entries: files, truncated };
}
