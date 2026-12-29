import fs from 'node:fs/promises';
import { watch, type FSWatcher } from 'node:fs';
import path from 'node:path';
import { isIgnoredProjectEntry } from '../project-ignore.js';
import { loadProjectIgnoreMatcher, type ProjectIgnoreMatcher } from '../project-ignore-fs.js';
import type { FileKind, GraphFile, PathScope } from '../work-graph.js';
import { detectScriptLanguage } from './ast-lineage.js';

export const MAX_WALK_FILES = 2000;
export const MAX_FILES_PER_DIR = 250;
const MAX_WALK_DEPTH = 6;
export const WALK_STAT_CONCURRENCY = 16;

export function classifyFileKind(relPath: string): FileKind {
  const clean = relPath.replace(/^@[^/]+\//, '');
  const lower = clean.toLowerCase();
  if (lower === 'project-notes.md' || lower.endsWith('.md')) return 'notes';
  if (/\.(?:png|jpe?g|svg|gif|webp|pdf|tiff?)$/i.test(lower)) return 'figures';
  if (detectScriptLanguage(lower) || /\.jl$/i.test(lower)) return 'code';
  if (/^(?:results?|outputs?|tables?|out)\//i.test(lower)) return 'results';
  if (/\.(?:csv|tsv|parquet|feather|rds|rdata|xlsx?|h5|h5ad|hdf5|mtx|json|jsonl)$/i.test(lower)) return 'data';
  return null;
}

export interface ProjectWalkResult {
  files: Array<GraphFile & { absPath: string; changeKey: string }>;
  filesTruncated: boolean;
  truncatedDirs: string[];
  truncationDetails: Array<{ path: string; reason: 'directory' | 'project' | 'depth' | 'unreadable'; limit?: number }>;
}

export async function mapBounded<T, R>(items: readonly T[], concurrency: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const idx = next++;
      out[idx] = await fn(items[idx]!);
    }
  };
  await Promise.all(Array.from({ length: Math.min(concurrency, items.length) }, worker));
  return out;
}

// Listing signatures protect the bounded, sorted names cache independently of native events.
// Oversized listings are still scanned and simply bypass the per-project cache.
const MAX_CACHED_NAMES = 100_000;
export interface DirectoryListing { identity: string; signature: string; dirs: string[]; files: string[] }
const directoryKey = (st: { dev: number; ino: number; mtimeMs: number; ctimeMs: number }) =>
  [st.dev, st.ino, st.mtimeMs, st.ctimeMs].join(':');

export interface GraphWatchOptions {
  maxWatchDirectories?: number;
  reconcileMs?: number;
  onFilesChanged?: (projectId: string) => void;
}

// Watch only directories admitted by the walk, without recursive subscriptions
// into ignored mounts. Events invalidate observations, never establish a write.
export class ProjectWatch {
  private handles = new Map<string, { identity: string; watcher: FSWatcher }>();
  private cached?: { scope: string; at: number; walk: ProjectWalkResult };
  private epoch = 0;
  private notify?: NodeJS.Timeout;
  private disposed = false;
  constructor(private id: string, private options: GraphWatchOptions) {}

  private changed() {
    this.epoch++;
    this.cached = undefined;
    if (this.notify || !this.options.onFilesChanged || this.disposed) return;
    this.notify = setTimeout(() => {
      this.notify = undefined;
      this.options.onFilesChanged?.(this.id);
    }, 150);
    this.notify.unref();
  }
  private attach(dir: string, identity: string) {
    if (this.disposed) return false;
    const old = this.handles.get(dir);
    if (old?.identity === identity) return true;
    if (old) { old.watcher.close(); this.handles.delete(dir); }
    if (this.handles.size >= (this.options.maxWatchDirectories ?? 512)) return false;
    try {
      const watcher = watch(dir, { persistent: false }, (_, name) => {
        if (name && isIgnoredProjectEntry(name)) return;
        this.changed();
      });
      this.handles.set(dir, { identity, watcher });
      watcher.on('error', () => {
        if (this.handles.get(dir)?.watcher !== watcher) return;
        this.handles.delete(dir);
        watcher.close();
        this.changed();
      });
      return true;
    } catch { return false; }
  }

  async read(project: PathScope, listings: Map<string, DirectoryListing>, references: string[]) {
    const scope = JSON.stringify([project.root, project.sources, references]);
    const cached = this.cached, start = Date.now();
    if (cached && cached.scope === scope && start - cached.at < (this.options.reconcileMs ?? 5000)) {
      // Renames can precede OS event delivery. Check directory identities and
      // direct evidence on every read, including same-size, same-mtime writes.
      const roots = new Set([project.root, ...(project.sources ?? []).map(s => s.root)]);
      const dirs = await mapBounded([...listings], WALK_STAT_CONCURRENCY, async ([dir, listing]) =>
        await listDirectory(dir, listing, roots.has(dir)) === listing);
      if (dirs.every(Boolean) && cached === this.cached) {
        const refs = new Set(references);
        const critical = cached.walk.files.filter(f => refs.has(f.path) || f.category === 'code' || /(?:^|\/)\.(?:git|rho)ignore$/.test(f.path));
        const stable = await mapBounded(critical, WALK_STAT_CONCURRENCY, async f => {
          const st = await fs.lstat(f.absPath).catch(() => null);
          return st?.isFile() && st.size === f.bytes && st.mtime.toISOString() === f.modifiedAt &&
            [st.dev, st.ino, st.ctimeMs].join(':') === f.changeKey;
        });
        if (stable.every(Boolean) && cached === this.cached) return cached.walk;
      }
    }
    this.cached = undefined;
    const epoch = ++this.epoch;
    let covered = true, observed = 0;
    const watched = new Set<string>();
    const empty: Array<[string, string]> = [];
    const result = await walkProjectFiles(project, listings, references, (dir, identity, emptyLeaf) => {
      observed++;
      // Give populated directories priority. Empty leaves still have their
      // signatures rechecked on every read when watcher slots run out.
      if (emptyLeaf) {
        if (empty.length < (this.options.maxWatchDirectories ?? 512)) empty.push([dir, identity]);
        return;
      }
      watched.add(dir);
      if (!this.attach(dir, identity)) covered = false;
    });
    if (epoch === this.epoch) {
      for (const [dir, { watcher }] of this.handles) if (!watched.has(dir)) {
        watcher.close(); this.handles.delete(dir);
      }
      for (const [dir, identity] of empty) if (this.attach(dir, identity)) watched.add(dir);
      if (covered && observed > 0 && observed === listings.size && this.handles.size === watched.size) {
        this.cached = { scope, at: start, walk: result };
      }
    }
    return result;
  }
  reset(dispose = false) {
    this.disposed ||= dispose;
    this.epoch++;
    this.cached = undefined;
    if (this.notify) clearTimeout(this.notify);
    this.notify = undefined;
    for (const { watcher } of this.handles.values()) watcher.close();
    this.handles.clear();
  }
}

type WatchDirectory = (dir: string, identity: string, emptyLeaf: boolean) => void;
const sameNames = (a: string[], b: string[]) => a.length === b.length && a.every((name, i) => name === b[i]);
async function listDirectory(dir: string, previous: DirectoryListing | undefined, isRoot: boolean): Promise<DirectoryListing | null> {
  const st = await fs.lstat(dir).catch(() => null);
  if (!st?.isDirectory()) return null;
  const signature = directoryKey(st);
  // A new top-level folder or a file at the limit can change coverage
  // before either the directory clock or the watcher catches up. Recheck
  // names in both cases while still reusing a quiet walk's file stats.
  const sameClock = previous?.signature === signature;
  if (!isRoot && sameClock && previous.files.length < MAX_FILES_PER_DIR) return previous;
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => null);
  if (!entries) return null;
  const dirs: string[] = [], files: string[] = [], code: string[] = [];
  for (const item of entries) {
    if (item.isSymbolicLink() || isIgnoredProjectEntry(item.name, item.isDirectory())) continue;
    if (item.isDirectory()) dirs.push(item.name);
    else if (item.isFile()) (detectScriptLanguage(item.name) ? code : files).push(item.name);
  }
  dirs.sort();
  const ordered = code.sort().concat(files.sort());
  if (sameClock && sameNames(previous.dirs, dirs) && sameNames(previous.files, ordered)) return previous;
  return { identity: st.dev + ':' + st.ino, signature, dirs, files: ordered };
}

export async function walkProjectFiles(project: PathScope, listings?: Map<string, DirectoryListing>, references: string[] = [], observe?: WatchDirectory): Promise<ProjectWalkResult> {
  const priority = new Map<string, Set<string>>();
  for (const ref of references) {
    let prefix = '';
    for (const part of ref.split('/')) {
      if (!priority.has(prefix)) priority.set(prefix, new Set());
      priority.get(prefix)!.add(part);
      prefix = prefix ? prefix + '/' + part : part;
    }
  }
  const nextListings = new Map<string, DirectoryListing>();
  let cachedNames = 0;
  const results: Array<GraphFile & { absPath: string; changeKey: string }> = [];
  let filesTruncated = false;
  const truncatedDirs: string[] = [];
  // Keep the first observed cause for each of the same 16 example folders.
  const truncationDetails: ProjectWalkResult['truncationDetails'] = [];
  const markTruncated = (dirLabel: string, reason: typeof truncationDetails[number]['reason'], limit?: number) => {
    filesTruncated = true;
    if (truncatedDirs.length >= 16 || truncatedDirs.includes(dirLabel)) return;
    truncatedDirs.push(dirLabel);
    truncationDetails.push({ path: dirLabel, reason, ...(limit !== undefined ? { limit } : {}) });
  };

  const queue: Array<{ dir: string; prefix: string; depth: number; ignore: ProjectIgnoreMatcher }> = [
    { dir: project.root, prefix: '', depth: 0, ignore: await loadProjectIgnoreMatcher(project.root) },
  ];
  for (const src of project.sources ?? []) {
    queue.push({ dir: src.root, prefix: `@${src.id}`, depth: 0, ignore: await loadProjectIgnoreMatcher(src.root) });
  }

  // Resolve sibling directory signatures concurrently, consuming the results
  // in stable breadth-first order. File and directory concurrency stay bounded.
  let cursor = 0;
  while (cursor < queue.length && results.length < MAX_WALK_FILES) {
    const batch = queue.slice(cursor, cursor + WALK_STAT_CONCURRENCY);
    const lists = await mapBounded(batch, WALK_STAT_CONCURRENCY, item =>
      listDirectory(item.dir, listings?.get(item.dir), item.depth === 0));
    for (const listing of lists) {
      if (results.length >= MAX_WALK_FILES) break;
      const { dir, prefix, depth, ignore } = queue[cursor++]!;
      if (!listing) { markTruncated(prefix || '.', 'unreadable'); continue; }
      const emptyLeaf = depth > 0 && !listing.files.length && !listing.dirs.length;
      observe?.(dir, listing.identity, emptyLeaf);
      const weight = 1 + listing.files.length + listing.dirs.length;
      if (listings && cachedNames + weight <= MAX_CACHED_NAMES) {
        nextListings.set(dir, listing);
        cachedNames += weight;
      }
      const preferred = priority.get(prefix);
      const rank = (name: string) => preferred?.has(name) ? 0
        : /^(scripts?|src|analysis|results?|outputs?|figures?|notebooks?)$/i.test(name) ? 1 : 2;
      const relative = (name: string) => prefix ? prefix + '/' + name : name;
      for (const name of [...listing.dirs].sort((a, b) => rank(a) - rank(b))) {
        const relPath = relative(name);
        if (ignore(relPath, true)) continue;
        if (depth + 1 > MAX_WALK_DEPTH) markTruncated(relPath, 'depth', MAX_WALK_DEPTH);
        else queue.push({ dir: path.join(dir, name), prefix: relPath, depth: depth + 1, ignore });
      }

      const limit = Math.min(MAX_FILES_PER_DIR, MAX_WALK_FILES - results.length);
      const kept: string[] = [];
      const names = preferred?.size ? [...listing.files].sort((a, b) => Number(preferred.has(b)) - Number(preferred.has(a))) : listing.files;
      for (const name of names) {
        if (ignore(relative(name), false)) continue;
        if (kept.length >= limit) {
          if (limit === MAX_FILES_PER_DIR) markTruncated(prefix || '.', 'directory', MAX_FILES_PER_DIR);
          else markTruncated(prefix || '.', 'project', MAX_WALK_FILES);
          break;
        }
        kept.push(name);
      }
      if (!kept.length) continue;
      const statted = await mapBounded(kept, WALK_STAT_CONCURRENCY, async name => {
        const absPath = path.join(dir, name);
        const st = await fs.lstat(absPath).catch(() => null);
        if (!st?.isFile()) return null;
        const relPath = relative(name);
        return {
          path: relPath, absPath, bytes: st.size, modifiedAt: st.mtime.toISOString(),
          // Replacement and in-place writes can preserve both size and mtime.
          changeKey: [st.dev, st.ino, st.ctimeMs].join(':'),
          category: classifyFileKind(relPath),
        };
      });
      for (const f of statted) if (f) results.push(f); else markTruncated(prefix || '.', 'unreadable');
    }
  }
  if (cursor < queue.length) markTruncated(queue[cursor]!.prefix || '.', 'project', MAX_WALK_FILES);
  if (listings) {
    listings.clear();
    for (const [dir, listing] of nextListings) listings.set(dir, listing);
  }
  return { files: results, filesTruncated, truncatedDirs, truncationDetails };
}
