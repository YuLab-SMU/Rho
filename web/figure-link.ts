import { useSyncExternalStore } from 'react';
import type { FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import type { LinkedFigureSelection } from '@rho-workspace/plugin-tables/ui';

// Live browser-local link store connecting mounted interactive figures (SemanticFigure) with both
// dedicated FigureTablePane views (rho.figure-table) and already-open CSV TableView panes.
// Keeping this in the shell avoids backend schema churn while enabling instant bidirectional
// brushing between any plot and any Table pane in the same workspace.

const figures = new Map<string, FigureTableDataset>();
const openTables = new Map<string, number>();
const listeners = new Set<() => void>();
let lastSelectedKey: string | null = null;
let version = 0;

function emit() {
  version++;
  for (const fn of listeners) fn();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function figureRefKey(projectId: string, ref: { cellId?: string; plot?: number; sha256?: string }) {
  return projectId + ':' + (ref.sha256 ? 'file:' + ref.sha256 : `${ref.cellId}:${ref.plot}`);
}

export function publishFigure(key: string, dataset: FigureTableDataset | null) {
  if (!dataset) {
    if (!figures.has(key)) return;
    figures.delete(key);
    if (lastSelectedKey === key) {
      lastSelectedKey = [...figures.values()].find(f => f.selectedMarks.size > 0)?.figureKey ?? null;
    }
    emit();
    return;
  }
  figures.set(key, dataset);
  if (dataset.selectedMarks.size > 0) {
    lastSelectedKey = key;
  } else if (lastSelectedKey === key) {
    lastSelectedKey = [...figures.values()].find(f => f.selectedMarks.size > 0)?.figureKey ?? null;
  }
  emit();
}

export function retainFigureTable(key: string): () => void {
  openTables.set(key, (openTables.get(key) ?? 0) + 1);
  emit();
  return () => {
    const next = (openTables.get(key) ?? 1) - 1;
    if (next <= 0) openTables.delete(key); else openTables.set(key, next);
    emit();
  };
}

export function useFigureDataset(key: string): FigureTableDataset | null {
  useSyncExternalStore(subscribe, () => version);
  return figures.get(key) ?? null;
}

export function useFigureTableOpen(key: string): boolean {
  useSyncExternalStore(subscribe, () => version);
  return (openTables.get(key) ?? 0) > 0;
}

// Broadcasts row clicks from an open CSV TableView to every mounted figure whose columns match.
export function selectFiguresFromTableRows(rows: ReadonlyArray<Record<string, unknown>>) {
  for (const fig of figures.values()) {
    fig.selectByRows(rows);
  }
}

let cachedActiveVersion = -1;
let cachedActiveLink: LinkedFigureSelection | null = null;

export function useActiveFigureSelection(): LinkedFigureSelection | null {
  const snap = useSyncExternalStore(subscribe, () => version);
  if (cachedActiveVersion === snap) return cachedActiveLink;
  cachedActiveVersion = snap;
  if (figures.size === 0) {
    cachedActiveLink = null;
    return null;
  }
  const active = (lastSelectedKey ? figures.get(lastSelectedKey) : null)
    ?? [...figures.values()].find(f => f.selectedMarks.size > 0)
    ?? [...figures.values()][0]!;
  const selectedRows = active.selectedMarks.size > 0
    ? active.rows.filter(r => r.__marks.some(m => active.selectedMarks.has(m)))
    : [];
  cachedActiveLink = {
    figureKey: active.figureKey,
    label: active.label,
    isAgent: !!active.selection?.isAgent,
    keyColumn: active.keyColumn,
    selectedRows,
    onSelectFromTable: selectFiguresFromTableRows,
    onClear: active.selectedMarks.size > 0 ? active.clear : undefined,
  };
  return cachedActiveLink;
}
