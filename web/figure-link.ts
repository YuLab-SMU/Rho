import { useSyncExternalStore } from 'react';
import type { FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import type { LinkedFigureSelection } from '@rho-workspace/plugin-tables/ui';

// Live browser link store connecting mounted interactive figures (SemanticFigure) with both
// dedicated FigureTablePane views (rho.figure-table) and open CSV TableView panes across
// same-origin browser windows (Monitor 1 <-> Monitor 2 via BroadcastChannel).
// Payloads relayed across windows are strictly bounded (<= 64 KiB, <= 200 rows) to preserve
// responsive brushing without copying large datasets into BroadcastChannel.

const LINK_CHANNEL_NAME = 'rho.workspace.link.v1';
const MAX_RELAY_BYTES = 64 * 1024;
const MAX_RELAY_ROWS = 200;

interface RemoteFigureEntry {
  figureKey: string;
  label: string;
  isAgent: boolean;
  keyColumn: string | null;
  selectedRows: Record<string, unknown>[];
  hasSelection: boolean;
  ownerWindowId: string;
  updatedAt: number;
}

type FigureLinkMessage =
  | { kind: 'figure.state'; from: string; entry: RemoteFigureEntry }
  | { kind: 'figure.unmount'; from: string; figureKey: string }
  | { kind: 'table.select-rows'; from: string; rows: Record<string, unknown>[] }
  | { kind: 'figure.clear'; from: string; figureKey: string }
  | { kind: 'figure.hello'; from: string };

const windowToken = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : Math.random().toString(36).slice(2);

const figures = new Map<string, FigureTableDataset>();
const remoteFigures = new Map<string, RemoteFigureEntry>();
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

function sanitizeRows(rows: ReadonlyArray<Record<string, unknown>>): Record<string, unknown>[] {
  const out: Record<string, unknown>[] = [];
  let budget = MAX_RELAY_BYTES - 1024;
  for (const row of rows) {
    if (out.length >= MAX_RELAY_ROWS) break;
    const clean: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(row)) {
      if (k === '__marks') continue;
      if (v === null || typeof v === 'number' || typeof v === 'boolean') clean[k] = v;
      else if (typeof v === 'string') clean[k] = v.length > 240 ? v.slice(0, 240) : v;
    }
    const cost = JSON.stringify(clean).length + 2;
    if (cost > budget) break;
    budget -= cost;
    out.push(clean);
  }
  return out;
}

function toRemoteEntry(dataset: FigureTableDataset): RemoteFigureEntry {
  const selectedRows = dataset.selectedMarks.size > 0
    ? sanitizeRows(dataset.rows.filter(r => r.__marks.some(m => dataset.selectedMarks.has(m))))
    : [];
  return {
    figureKey: dataset.figureKey,
    label: dataset.label,
    isAgent: !!dataset.selection?.isAgent,
    keyColumn: dataset.keyColumn ?? null,
    selectedRows,
    hasSelection: dataset.selectedMarks.size > 0,
    ownerWindowId: windowToken,
    updatedAt: Date.now(),
  };
}

let channel: BroadcastChannel | null = null;
function postLink(msg: FigureLinkMessage) {
  if (!channel) return;
  try {
    if (JSON.stringify(msg).length > MAX_RELAY_BYTES) return;
    channel.postMessage(msg);
  } catch {}
}

if (typeof BroadcastChannel !== 'undefined') {
  channel = new BroadcastChannel(LINK_CHANNEL_NAME);
  channel.onmessage = ev => {
    const msg = ev.data as FigureLinkMessage | null;
    if (!msg || typeof msg !== 'object' || msg.from === windowToken) return;
    if (msg.kind === 'figure.state' && msg.entry?.figureKey) {
      remoteFigures.set(msg.entry.figureKey, msg.entry);
      if (msg.entry.hasSelection) lastSelectedKey = msg.entry.figureKey;
      else if (lastSelectedKey === msg.entry.figureKey) lastSelectedKey = findAnySelectedKey();
      emit();
    } else if (msg.kind === 'figure.unmount') {
      if (remoteFigures.delete(msg.figureKey)) {
        if (lastSelectedKey === msg.figureKey) lastSelectedKey = findAnySelectedKey();
        emit();
      }
    } else if (msg.kind === 'table.select-rows' && Array.isArray(msg.rows)) {
      for (const fig of figures.values()) {
        fig.selectByRows(msg.rows);
      }
    } else if (msg.kind === 'figure.clear') {
      const fig = figures.get(msg.figureKey);
      if (fig && fig.selectedMarks.size > 0) fig.clear();
    } else if (msg.kind === 'figure.hello') {
      for (const fig of figures.values()) {
        postLink({ kind: 'figure.state', from: windowToken, entry: toRemoteEntry(fig) });
      }
    }
  };
  // Ask already-open windows to re-publish any active figure selections so a newly opened
  // companion window immediately synchronizes.
  postLink({ kind: 'figure.hello', from: windowToken });
  if (typeof window !== 'undefined') {
    window.addEventListener('pagehide', () => {
      for (const key of figures.keys()) {
        postLink({ kind: 'figure.unmount', from: windowToken, figureKey: key });
      }
    });
  }
}

function findAnySelectedKey(): string | null {
  const localSelected = [...figures.values()].find(f => f.selectedMarks.size > 0)?.figureKey;
  if (localSelected) return localSelected;
  return [...remoteFigures.values()].find(f => f.hasSelection)?.figureKey ?? null;
}

export function figureRefKey(projectId: string, ref: { cellId?: string; plot?: number; sha256?: string }) {
  return projectId + ':' + (ref.sha256 ? 'file:' + ref.sha256 : `${ref.cellId}:${ref.plot}`);
}

export function publishFigure(key: string, dataset: FigureTableDataset | null) {
  if (!dataset) {
    if (!figures.has(key)) return;
    figures.delete(key);
    if (lastSelectedKey === key) {
      lastSelectedKey = findAnySelectedKey();
    }
    postLink({ kind: 'figure.unmount', from: windowToken, figureKey: key });
    emit();
    return;
  }
  figures.set(key, dataset);
  remoteFigures.delete(key);
  if (dataset.selectedMarks.size > 0) {
    lastSelectedKey = key;
  } else if (lastSelectedKey === key) {
    lastSelectedKey = findAnySelectedKey();
  }
  postLink({ kind: 'figure.state', from: windowToken, entry: toRemoteEntry(dataset) });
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

// Broadcasts row clicks from an open CSV TableView to every mounted figure whose columns match,
// both in this window and across companion windows on the same origin.
export function selectFiguresFromTableRows(rows: ReadonlyArray<Record<string, unknown>>) {
  for (const fig of figures.values()) {
    fig.selectByRows(rows);
  }
  const relay = sanitizeRows(rows);
  if (relay.length > 0 || rows.length === 0) {
    postLink({ kind: 'table.select-rows', from: windowToken, rows: relay });
  }
}

let cachedActiveVersion = -1;
let cachedActiveLink: LinkedFigureSelection | null = null;

export function useActiveFigureSelection(): LinkedFigureSelection | null {
  const snap = useSyncExternalStore(subscribe, () => version);
  if (cachedActiveVersion === snap) return cachedActiveLink;
  cachedActiveVersion = snap;
  if (figures.size === 0 && remoteFigures.size === 0) {
    cachedActiveLink = null;
    return null;
  }

  const localActive = (lastSelectedKey ? figures.get(lastSelectedKey) : null)
    ?? [...figures.values()].find(f => f.selectedMarks.size > 0)
    ?? null;
  const remoteActive = (lastSelectedKey && !localActive ? remoteFigures.get(lastSelectedKey) : null)
    ?? (!localActive ? [...remoteFigures.values()].find(f => f.hasSelection) ?? null : null);

  if (localActive) {
    const selectedRows = localActive.selectedMarks.size > 0
      ? localActive.rows.filter(r => r.__marks.some(m => localActive.selectedMarks.has(m)))
      : [];
    cachedActiveLink = {
      figureKey: localActive.figureKey,
      label: localActive.label,
      isAgent: !!localActive.selection?.isAgent,
      keyColumn: localActive.keyColumn,
      selectedRows,
      onSelectFromTable: selectFiguresFromTableRows,
      onClear: localActive.selectedMarks.size > 0 ? localActive.clear : undefined,
    };
    return cachedActiveLink;
  }

  if (remoteActive) {
    cachedActiveLink = {
      figureKey: remoteActive.figureKey,
      label: remoteActive.label,
      isAgent: remoteActive.isAgent,
      keyColumn: remoteActive.keyColumn,
      selectedRows: remoteActive.selectedRows,
      onSelectFromTable: selectFiguresFromTableRows,
      onClear: remoteActive.hasSelection
        ? () => postLink({ kind: 'figure.clear', from: windowToken, figureKey: remoteActive.figureKey })
        : undefined,
    };
    return cachedActiveLink;
  }

  const fallbackLocal = [...figures.values()][0];
  if (fallbackLocal) {
    cachedActiveLink = {
      figureKey: fallbackLocal.figureKey,
      label: fallbackLocal.label,
      isAgent: !!fallbackLocal.selection?.isAgent,
      keyColumn: fallbackLocal.keyColumn,
      selectedRows: [],
      onSelectFromTable: selectFiguresFromTableRows,
      onClear: undefined,
    };
    return cachedActiveLink;
  }

  const fallbackRemote = [...remoteFigures.values()][0]!;
  cachedActiveLink = {
    figureKey: fallbackRemote.figureKey,
    label: fallbackRemote.label,
    isAgent: fallbackRemote.isAgent,
    keyColumn: fallbackRemote.keyColumn,
    selectedRows: [],
    onSelectFromTable: selectFiguresFromTableRows,
    onClear: undefined,
  };
  return cachedActiveLink;
}
