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
export const MAX_RELAY_ROWS = 200;

interface RemoteFigureEntry {
  figureKey: string;
  revision?: string;
  label: string;
  isAgent: boolean;
  keyColumn: string | null;
  sourceBinding?: {
    source: string;
    resource?: { id: string; version: string };
    namespace?: string;
    keyColumn: string | null;
  };
  selectedKeys?: string[];
  layer: number;
  marks: string[];
  selectedRows: Record<string, unknown>[];
  hasSelection: boolean;
  ownerWindowId: string;
  updatedAt: number;
}

type EntitySelectPayload = {
  resource?: { id: string; version: string };
  namespace?: string;
  keyColumn?: string;
  keys: string[];
};

type FigureLinkMessage =
  | { kind: 'figure.state'; from: string; entry: RemoteFigureEntry }
  | { kind: 'figure.unmount'; from: string; figureKey: string }
  | { kind: 'table.select-rows'; from: string; rows: Record<string, unknown>[] }
  | { kind: 'table.select-entities'; from: string; query: EntitySelectPayload }
  | { kind: 'figure.clear'; from: string; figureKey: string }
  | { kind: 'table.marks'; from: string; owner: string; figureKey: string; revision?: string; layer: number; marks: string[] }
  | { kind: 'figure.hello'; from: string };

const windowToken = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : Math.random().toString(36).slice(2);

const figures = new Map<string, FigureTableDataset>();
const remoteFigures = new Map<string, RemoteFigureEntry>();
const openTables = new Map<string, Map<symbol, number | undefined>>();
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
  const selectedKeys = dataset.selectedKeys?.slice(0, MAX_RELAY_ROWS);
  return {
    figureKey: dataset.figureKey,
    ...(dataset.revision ? { revision: dataset.revision } : {}),
    label: dataset.label,
    isAgent: !!dataset.selection?.isAgent,
    keyColumn: dataset.keyColumn ?? null,
    ...(dataset.sourceBinding ? { sourceBinding: dataset.sourceBinding } : {}),
    ...(selectedKeys?.length ? { selectedKeys } : {}),
    selectedRows,
    layer: dataset.layer,
    marks: dataset.selectedMarks.size <= MAX_RELAY_ROWS ? [...dataset.selectedMarks] : [],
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
    const bytes = (value: FigureLinkMessage) => new TextEncoder().encode(JSON.stringify(value)).length;
    if (bytes(msg) > MAX_RELAY_BYTES) {
      if (msg.kind !== 'figure.state') return;
      // Preserve layer identity even when a wide row cannot be relayed.
      msg = { ...msg, entry: { ...msg.entry, selectedRows: [], selectedKeys: [] } };
      if (bytes(msg) > MAX_RELAY_BYTES) return;
    }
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
    if ('figureKey' in msg && (typeof msg.figureKey !== 'string' || projectOf(msg.figureKey) !== projectId)) return;
    if (msg.kind === 'figure.state' && typeof msg.entry?.figureKey === 'string' && msg.entry.ownerWindowId === msg.from && projectOf(msg.entry.figureKey) === projectId) {
      remoteFigures.set(msg.entry.figureKey, msg.entry);
      if (msg.entry.hasSelection) lastSelectedKey = msg.entry.figureKey;
      else if (lastSelectedKey === msg.entry.figureKey) lastSelectedKey = findAnySelectedKey();
      emit();
    } else if (msg.kind === 'figure.unmount') {
      if (remoteFigures.get(msg.figureKey)?.ownerWindowId === msg.from && remoteFigures.delete(msg.figureKey)) {
        if (lastSelectedKey === msg.figureKey) lastSelectedKey = findAnySelectedKey();
        emit();
      }
    } else if (msg.kind === 'table.marks' && msg.owner === windowToken) {
      const fig = figures.get(msg.figureKey);
      if (!fig || fig.revision !== msg.revision || fig.layer !== msg.layer ||
          !Array.isArray(msg.marks) || msg.marks.length > MAX_RELAY_ROWS) return;
      if (!msg.marks.length) { fig.clear(); return; }
      const pending = new Set(msg.marks);
      for (const row of fig.rows) {
        for (const mark of row.__marks) pending.delete(mark);
        if (!pending.size) break;
      }
      if (!pending.size) fig.selectMarks(msg.marks);
    } else if (msg.kind === 'table.select-entities' && msg.query && Array.isArray(msg.query.keys)) {
      for (const fig of figures.values()) {
        if (projectOf(fig.figureKey) === projectId) fig.selectByEntityKeys?.(msg.query);
      }
    } else if (msg.kind === 'table.select-rows' && Array.isArray(msg.rows)) {
      for (const fig of figures.values()) {
        if (projectOf(fig.figureKey) === projectId && !fig.sourceBinding?.resource) fig.selectByRows(msg.rows);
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
  if (consumers.has(projectId) || [...openTables.keys()].some(k => projectOf(k) === projectId) || [...figures.keys()].some(key => projectOf(key) === projectId)) return;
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

export function figureRefKey(projectId: string, ref: { revision?: string; cellId?: string; plot?: number; sha256?: string; path?: string; page?: number }) {
  if (ref.revision) return projectId + ':rev:' + ref.revision;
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

export function retainFigureTable(key: string, layer?: number): () => void {
  openLink(projectOf(key));
  const token = Symbol();
  const registered = openTables.get(key) ?? new Map<symbol, number | undefined>();
  registered.set(token, layer);
  openTables.set(key, registered);
  emit();
  return () => {
    registered.delete(token);
    if (!registered.size) openTables.delete(key);
    releaseLink(projectOf(key));
    emit();
  };
}

export function useFigureDataset(key: string): FigureTableDataset | null {
  useSyncExternalStore(subscribe, () => version);
  return figures.get(key) ?? null;
}

export function useRemoteTable(key: string, revision?: string) {
  useSyncExternalStore(subscribe, () => version);
  const entry = remoteFigures.get(key);
  return entry && entry.revision === revision && Number.isSafeInteger(entry.layer) && entry.layer >= 0 &&
    Array.isArray(entry.marks) && entry.marks.length <= MAX_RELAY_ROWS && entry.marks.every(m => typeof m === 'string') ? entry : null;
}

export function selectRemoteMarks(entry: RemoteFigureEntry, marks: string[]) {
  if (marks.length > MAX_RELAY_ROWS || remoteFigures.get(entry.figureKey) !== entry) return false;
  postLink(projectOf(entry.figureKey), {
    kind: 'table.marks', from: windowToken, owner: entry.ownerWindowId, figureKey: entry.figureKey,
    revision: entry.revision, layer: entry.layer, marks,
  });
  return true;
}

export function useLinkedTable(key: string) {
  useSyncExternalStore(subscribe, () => version);
  const retained = openTables.get(key);
  return { linkedTableOpen: !!retained, linkedTableLayer: retained?.values().next().value };
}

// Broadcasts versioned entity-key selections (preferred) or legacy unversioned row clicks from
// an open TableView to mounted figures across same-origin windows. Figures bound to a specific
// resource version only respond to matching versioned entity references.
export function selectFiguresFromEntities(projectId: string, query: EntitySelectPayload) {
  const bounded: EntitySelectPayload = {
    ...(query.resource ? { resource: query.resource } : {}),
    ...(query.namespace ? { namespace: query.namespace } : {}),
    ...(query.keyColumn ? { keyColumn: query.keyColumn } : {}),
    keys: query.keys.slice(0, MAX_RELAY_ROWS),
  };
  for (const fig of figures.values()) {
    if (projectOf(fig.figureKey) === projectId) fig.selectByEntityKeys?.(bounded);
  }
  postLink(projectId, { kind: 'table.select-entities', from: windowToken, query: bounded });
}

function selectFiguresFromTableRows(
  projectId: string,
  rows: ReadonlyArray<Record<string, unknown>>,
  binding?: { resource?: { id: string; version: string }; namespace?: string; keyColumn?: string },
) {
  if (binding?.keyColumn && (binding.resource || binding.namespace)) {
    const keys = [...new Set(rows.map(r => r[binding.keyColumn!]).filter(v => v !== null && v !== undefined).map(String))];
    selectFiguresFromEntities(projectId, {
      ...(binding.resource ? { resource: binding.resource } : {}),
      ...(binding.namespace ? { namespace: binding.namespace } : {}),
      keyColumn: binding.keyColumn,
      keys,
    });
    return;
  }
  for (const fig of figures.values()) {
    if (projectOf(fig.figureKey) !== projectId) continue;
    // Never fall back to heuristic value matching on a figure bound to a specific resource version.
    if (fig.sourceBinding?.resource) continue;
    fig.selectByRows(rows);
  }
  const relay = sanitizeRows(rows);
  if (relay.length > 0 || rows.length === 0) {
    postLink(projectId, { kind: 'table.select-rows', from: windowToken, rows: relay });
  }
}

const consumers = new Map<string, number>();

export interface TableLinkBinding {
  resource?: { id: string; version: string };
  namespace?: string;
  keyColumn?: string;
}

export function useActiveFigureSelection(projectId: string, tableBinding?: TableLinkBinding): LinkedFigureSelection | null {
  const snap = useSyncExternalStore(subscribe, () => version);
  const resId = tableBinding?.resource?.id;
  const resVer = tableBinding?.resource?.version;
  const ns = tableBinding?.namespace;
  const keyCol = tableBinding?.keyColumn;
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
    const binding: TableLinkBinding | undefined = (resId && resVer) || ns || keyCol
      ? { ...(resId && resVer ? { resource: { id: resId, version: resVer } } : {}), ...(ns ? { namespace: ns } : {}), ...(keyCol ? { keyColumn: keyCol } : {}) }
      : undefined;
    const belongs = (f: { figureKey: string; sourceBinding?: { resource?: { id: string; version: string }; namespace?: string } }) => {
      if (projectOf(f.figureKey) !== projectId) return false;
      if (binding?.resource && f.sourceBinding?.resource) {
        if (f.sourceBinding.resource.id !== binding.resource.id || f.sourceBinding.resource.version !== binding.resource.version) return false;
        if (binding.namespace && f.sourceBinding.namespace && f.sourceBinding.namespace !== binding.namespace) return false;
      }
      return true;
    };
    const local = [...figures.values()].filter(belongs);
    const remote = [...remoteFigures.values()].filter(belongs);
    const selected = [...local.filter(f => f.selectedMarks.size), ...remote.filter(f => f.hasSelection)];
    const active = selected.find(f => f.figureKey === lastSelectedKey) ?? selected[0] ?? local[0] ?? remote[0];
    if (!active) return null;
    const onSelectFromTable: LinkedFigureSelection['onSelectFromTable'] = rows => selectFiguresFromTableRows(projectId, rows, binding);
    const { figureKey, label, keyColumn } = active;
    if ('selectedMarks' in active) {
      return { figureKey, label, keyColumn, isAgent: !!active.selection?.isAgent, onSelectFromTable,
        ...(active.selectedKeys?.length ? { selectedKeys: active.selectedKeys } : {}),
        selectedRows: active.rows.filter(row => row.__marks.some(m => active.selectedMarks.has(m))),
        onClear: active.selectedMarks.size ? () => active.clear() : undefined };
    }
    return { figureKey, label, keyColumn, isAgent: active.isAgent, selectedRows: active.selectedRows, onSelectFromTable,
      ...(active.selectedKeys?.length ? { selectedKeys: active.selectedKeys } : {}),
      onClear: active.hasSelection ? () => postLink(projectId, { kind: 'figure.clear', from: windowToken, figureKey }) : undefined };
  }, [snap, projectId, resId, resVer, ns, keyCol]);
}
