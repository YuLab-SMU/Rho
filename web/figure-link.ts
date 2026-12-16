import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import type { LinkedFigureSelection } from '@rho-workspace/plugin-tables/ui';

// Live browser link store connecting mounted interactive figures (SemanticFigure) with both
// dedicated FigureTablePane views (rho.figure-table) and open CSV TableView panes across
// same-origin browser windows (Monitor 1 <-> Monitor 2 via BroadcastChannel).
// Payloads relayed across windows are strictly bounded (<= 64 KiB, <= 200 rows) to preserve
// responsive brushing without copying large datasets into BroadcastChannel.

const LINK_CHANNEL_NAME = 'rho.workspace.link.v2:';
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

const channels = new Map<string, BroadcastChannel>();
const projectOf = (key: string) => key.split(':', 1)[0]!;
function postLink(projectId: string, msg: FigureLinkMessage) {
  const channel = channels.get(projectId);
  if (!channel) return;
  try {
    if (new TextEncoder().encode(JSON.stringify(msg)).length > MAX_RELAY_BYTES) return;
    channel.postMessage(msg);
  } catch {}
}

function openLink(projectId: string) {
  if (typeof BroadcastChannel === 'undefined' || channels.has(projectId)) return;
  const channel = new BroadcastChannel(LINK_CHANNEL_NAME + projectId);
  channels.set(projectId, channel);
  channel.onmessage = ev => {
    const msg = ev.data as FigureLinkMessage | null;
    if (!msg || typeof msg !== 'object' || msg.from === windowToken) return;
    if ('figureKey' in msg && projectOf(msg.figureKey) !== projectId) return;
    if (msg.kind === 'figure.state' && msg.entry?.figureKey && projectOf(msg.entry.figureKey) === projectId) {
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
        if (projectOf(fig.figureKey) === projectId) fig.selectByRows(msg.rows);
      }
    } else if (msg.kind === 'figure.clear') {
      const fig = figures.get(msg.figureKey);
      if (fig && fig.selectedMarks.size > 0) fig.clear();
    } else if (msg.kind === 'figure.hello') {
      for (const fig of figures.values()) {
        if (projectOf(fig.figureKey) === projectId) postLink(projectId, { kind: 'figure.state', from: windowToken, entry: toRemoteEntry(fig) });
      }
    }
  };
  // Ask already-open windows to re-publish any active figure selections so a newly opened
  // companion window immediately synchronizes.
  postLink(projectId, { kind: 'figure.hello', from: windowToken });
}

function releaseLink(projectId: string) {
  if (consumers.has(projectId) || [...figures.keys()].some(key => projectOf(key) === projectId)) return;
  channels.get(projectId)?.close();
  channels.delete(projectId);
  for (const key of remoteFigures.keys()) if (projectOf(key) === projectId) remoteFigures.delete(key);
}

if (typeof window !== 'undefined') window.addEventListener('pagehide', () => {
  for (const key of figures.keys()) postLink(projectOf(key), { kind: 'figure.unmount', from: windowToken, figureKey: key });
});

function findAnySelectedKey(): string | null {
  const localSelected = [...figures.values()].find(f => f.selectedMarks.size > 0)?.figureKey;
  if (localSelected) return localSelected;
  return [...remoteFigures.values()].find(f => f.hasSelection)?.figureKey ?? null;
}

export function figureRefKey(projectId: string, ref: { cellId?: string; plot?: number; sha256?: string; path?: string; page?: number }) {
  return projectId + ':' + (ref.sha256 ? 'file:' + ref.sha256 + ':' + (ref.path ?? '') + (ref.page ? ':page:' + ref.page : '') : `${ref.cellId}:${ref.plot}`);
}

export function publishFigure(key: string, dataset: FigureTableDataset | null) {
  const projectId = projectOf(key);
  if (!dataset) {
    if (!figures.has(key)) return;
    figures.delete(key);
    if (lastSelectedKey === key) {
      lastSelectedKey = findAnySelectedKey();
    }
    postLink(projectId, { kind: 'figure.unmount', from: windowToken, figureKey: key });
    releaseLink(projectId);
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
  openLink(projectId);
  postLink(projectId, { kind: 'figure.state', from: windowToken, entry: toRemoteEntry(dataset) });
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
function selectFiguresFromTableRows(projectId: string, rows: ReadonlyArray<Record<string, unknown>>) {
  for (const fig of figures.values()) {
    if (projectOf(fig.figureKey) === projectId) fig.selectByRows(rows);
  }
  const relay = sanitizeRows(rows);
  if (relay.length > 0 || rows.length === 0) {
    postLink(projectId, { kind: 'table.select-rows', from: windowToken, rows: relay });
  }
}

const consumers = new Map<string, number>();

export function useActiveFigureSelection(projectId: string): LinkedFigureSelection | null {
  const snap = useSyncExternalStore(subscribe, () => version);
  useEffect(() => {
    consumers.set(projectId, (consumers.get(projectId) ?? 0) + 1);
    openLink(projectId);
    return () => {
      const count = (consumers.get(projectId) ?? 1) - 1;
      if (count) consumers.set(projectId, count);
      else consumers.delete(projectId);
      releaseLink(projectId);
    };
  }, [projectId]);
  return useMemo(() => {
    const belongs = (f: { figureKey: string }) => projectOf(f.figureKey) === projectId;
    const local = [...figures.values()].filter(belongs);
    const remote = [...remoteFigures.values()].filter(belongs);
    const selected = [...local.filter(f => f.selectedMarks.size), ...remote.filter(f => f.hasSelection)];
    const active = selected.find(f => f.figureKey === lastSelectedKey) ?? selected[0] ?? local[0] ?? remote[0];
    if (!active) return null;
    const onSelectFromTable: LinkedFigureSelection['onSelectFromTable'] = rows => selectFiguresFromTableRows(projectId, rows);
    const { figureKey, label, keyColumn } = active;
    if ('selectedMarks' in active) {
      return { figureKey, label, keyColumn, isAgent: !!active.selection?.isAgent, onSelectFromTable,
        selectedRows: active.rows.filter(row => row.__marks.some(m => active.selectedMarks.has(m))),
        onClear: active.selectedMarks.size ? () => active.clear() : undefined };
    }
    return { figureKey, label, keyColumn, isAgent: active.isAgent, selectedRows: active.selectedRows, onSelectFromTable,
      onClear: active.hasSelection ? () => postLink(projectId, { kind: 'figure.clear', from: windowToken, figureKey }) : undefined };
  }, [snap, projectId]);
}
