import type { WorkspaceSnapshot } from './browser.js';

export type Entry = WorkspaceSnapshot['resources'][number];
export type Ref = Pick<Entry, 'id' | 'version'>;
export const fileRef = ({ id, version }: Ref) => ({ id, version });

export function reviewPath(item: Entry) {
  const origin = item.provenance as { originalPath?: string; restoredFrom?: { path?: string } };
  return origin?.originalPath ?? origin?.restoredFrom?.path ?? item.path;
}

export function observed(item: Entry) {
  const at = (item.coverage as { observedAt?: string })?.observedAt;
  return at ? Date.parse(at) : NaN;
}

// Only timed observations can establish an order. Keep exact references to
// two distinct captures at one path, never order by registry position or mtime.
export function observations(entries: Entry[]) {
  const byPath = new Map<string, Entry[]>();
  for (const item of entries) {
    if (!Number.isFinite(observed(item)) || item.availability !== 'available') continue;
    // A lexical view of retained bytes is not another observation of the file.
    if ((item.provenance as { observation?: { kind?: string } }).observation?.kind === 'resource') continue;
    const path = reviewPath(item);
    const group = byPath.get(path) ?? [];
    group.push(item);
    byPath.set(path, group);
  }
  for (const [path, group] of byPath) {
    const versions = new Set<string>();
    byPath.set(path, group.sort((a, b) => observed(b) - observed(a)).filter(item => {
      if (versions.has(item.version)) return false;
      versions.add(item.version);
      return true;
    }));
  }
  return byPath;
}
