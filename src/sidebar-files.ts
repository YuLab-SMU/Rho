export const sidebarFileLimits = {
  /** Projects with <= this many categorized files auto-expand small groups (or flatten a single group). */
  tinyTotal: 8,
  /** Show an inline quick-filter input and collapsible folders when a group exceeds this many files. */
  largeGroup: 12,
  /** Initial visible files in a flat or filtered list before "Show more". */
  initialFlatSlice: 12,
  /** Additional files revealed per "Show more" click. */
  sliceStep: 24,
  /** Maximum files rendered inside the sidebar list before routing to the full Files page. */
  maxSidebarSlice: 60,
  /** Initial visible folders in a multi-folder large group before "Show more folders". */
  initialFolderBuckets: 10,
  /** Initial visible files inside one expanded folder bucket. */
  initialFolderFiles: 8,
} as const;

export interface SidebarFileItemLike {
  key: string;
  name: string;
  path: string;
  folder: string;
}

export interface SidebarFolderBucket<T extends SidebarFileItemLike = SidebarFileItemLike> {
  folder: string;
  items: T[];
}

export interface SidebarFilesPlan<Kind extends string> {
  /** Only non-empty groups (plus an explicitly active group if navigated directly). */
  visibleGroups: Kind[];
  /** Total count across non-empty categorized groups. */
  totalGrouped: number;
  /** Flatten a single small group's files directly under Files to eliminate redundant nesting. */
  flattenSingleGroup: Kind | null;
  /** Auto-expand groups by default only when the project is tiny and complete. */
  autoExpandGroups: boolean;
}

export function planSidebarFiles<Kind extends string>(
  order: readonly Kind[],
  counts: Partial<Record<Kind, number>>,
  options: { partial?: boolean; activeKind?: Kind | null } = {},
): SidebarFilesPlan<Kind> {
  const nonEmpty = order.filter(kind => (counts[kind] ?? 0) > 0);
  const totalGrouped = nonEmpty.reduce((sum, kind) => sum + (counts[kind] ?? 0), 0);
  const visibleGroups = options.activeKind && !nonEmpty.includes(options.activeKind)
    ? order.filter(kind => nonEmpty.includes(kind) || kind === options.activeKind)
    : nonEmpty;
  const isTiny = !options.partial && totalGrouped > 0 && totalGrouped <= sidebarFileLimits.tinyTotal;
  const flattenSingleGroup =
    isTiny && nonEmpty.length === 1 && (!options.activeKind || options.activeKind === nonEmpty[0])
      ? nonEmpty[0]!
      : null;
  const autoExpandGroups = isTiny && !flattenSingleGroup;
  return { visibleGroups, totalGrouped, flattenSingleGroup, autoExpandGroups };
}

export function groupSidebarFilesByFolder<T extends SidebarFileItemLike>(
  items: readonly T[],
): SidebarFolderBucket<T>[] {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const bucket = map.get(item.folder);
    if (bucket) bucket.push(item);
    else map.set(item.folder, [item]);
  }
  return [...map.entries()].map(([folder, bucket]) => ({ folder, items: bucket }));
}

export function filterSidebarFiles<T extends SidebarFileItemLike>(
  items: readonly T[],
  query: string,
): T[] {
  const needle = query.trim().toLocaleLowerCase();
  if (!needle) return [...items];
  return items.filter(
    item =>
      item.name.toLocaleLowerCase().includes(needle)
      || item.path.toLocaleLowerCase().includes(needle)
      || item.folder.toLocaleLowerCase().includes(needle),
  );
}
