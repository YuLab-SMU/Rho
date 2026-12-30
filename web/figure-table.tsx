import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, ViewDescription } from '../src/browser.js';
import { buildFigureTable, type FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import { parseRecord } from '@rho-workspace/plugin-figures/record';
import { FigureTableView } from '@rho-workspace/plugin-tables/ui';
import { MAX_RELAY_ROWS, figureRefKey, retainFigureTable, useFigureDataset, useRemoteTable, selectRemoteMarks } from './figure-link.js';

interface FigureRefProp {
  revision?: string;
  cellId?: string;
  plot?: number;
  path?: string;
  sha256?: string;
  page?: number;
}

// Studio pane for `rho.figure-table`: renders the real AG Grid Table component bound to an
// interactive figure's data. When the figure is mounted beside it, selection syncs live in both
// directions; after a reload (or if the figure pane is closed), it still reads the figure record
// directly via `figure.read` so the table stays usable.
export function FigureTablePane({ viewId, view, client, projectId, active, headerTarget }: {
  viewId: string;
  view: ViewDescription;
  client: BrowserClient;
  projectId: string;
  active: boolean;
  headerTarget?: HTMLElement | null;
}) {
  const ref = (view.props.figureRef ?? {}) as FigureRefProp;
  const figureKey = typeof view.props.figureKey === 'string' && view.props.figureKey
    ? view.props.figureKey
    : figureRefKey(projectId, ref);
  const label = String(view.props.figureLabel ?? view.props.title ?? uiText("Figure data"));
  const live = useFigureDataset(figureKey);
  const remote = useRemoteTable(figureKey, ref.revision);
  const savedLayer = typeof view.props.figureLayer === 'number' ? view.props.figureLayer : undefined;
  const [detached, remember] = useState<{ key: string; layer: number; marks: string[]; over: boolean; agent: boolean }>();
  const last = detached?.key === figureKey ? detached : null;
  const hadFigure = useRef(false);
  useEffect(() => {
    const returning = live && !hadFigure.current;
    hadFigure.current = !!live;
    if (!returning || live.selectedMarks.size || last?.agent || last?.layer !== live.layer || !last.marks.length) return;
    // A temporarily hidden figure may be remounted with an empty selection.
    // Restore only a still-bound selection made by the person in this pane.
    const missing = new Set(last.marks);
    for (const row of live.rows) {
      for (const mark of row.__marks) missing.delete(mark);
      if (!missing.size) { live.selectMarks(last.marks); break; }
    }
  }, [live, last]);
  // When a tab hides or closes the figure, continue observing the last matching
  // layer. Reusing the original selection here could silently undo later choices.
  useEffect(() => {
    if (live) remember({ key: figureKey, layer: live.layer,
      marks: live.selectedMarks.size <= MAX_RELAY_ROWS ? [...live.selectedMarks] : [],
      over: live.selectedMarks.size > MAX_RELAY_ROWS, agent: !!live.selection?.isAgent });
    else if (remote) remember({ key: figureKey, layer: remote.layer, marks: remote.marks,
      over: remote.hasSelection && !remote.marks.length, agent: remote.isAgent });
  }, [figureKey, live, remote]);
  const layer = remote?.layer ?? last?.layer ?? savedLayer;
  const savedMarks = useMemo(() => Array.isArray(view.props.figureMarks)
    ? view.props.figureMarks.filter((id): id is string => typeof id === 'string') : [], [view.props.figureMarks]);

  useEffect(() => retainFigureTable(figureKey, savedLayer), [figureKey, savedLayer]);

  const [fallback, setFallback] = useState<Omit<FigureTableDataset, 'selectMarks' | 'selectByRows' | 'ask' | 'clear'> | null>(null);
  const [problem, setProblem] = useState('');

  useEffect(() => {
    setFallback(null);
    if (live) { setProblem(''); return; }
    if (!ref.revision && !ref.sha256 && (!ref.cellId || typeof ref.plot !== 'number')) {
      setProblem(uiText("Open the figure to view its linked rows."));
      return;
    }
    let mounted = true;
    setProblem('');
    client.call('figure.read', { projectId, ...ref, form: 'view' }).then(result => {
      if (!mounted) return;
      const record = parseRecord(JSON.stringify(result.record));
      // Older layouts did not persist the layer. Never guess between multiple data sources.
      if (layer === undefined ? record.figure.layers.filter(l => l.bound !== 'none').length > 1
        : !Number.isSafeInteger(layer) || !record.figure.layers[layer]) {
        setProblem(uiText("Select a layer on the figure and reopen its data table."));
        return;
      }
      const built = buildFigureTable(record, layer);
      const fig = (result.figure ?? {}) as { revision?: string; occurrenceId?: string };
      setFallback({
        figureKey,
        ...(fig.revision ? { revision: fig.revision } : {}),
        ...(fig.occurrenceId ? { occurrenceId: fig.occurrenceId } : {}),
        ref: { ...ref, ...(fig.revision ? { revision: fig.revision } : {}) },
        label,
        origin: built.origin,
        layer: built.layer,
        keyColumn: built.keyColumn,
        columns: built.columns,
        rows: built.rows,
        selectedMarks: new Set(),
        selection: null,
      });
    }).catch(error => {
      if (mounted) setProblem(error?.error?.message ?? error?.message ?? uiText("The figure data could not be read."));
    });
    return () => { mounted = false; };
  }, [Boolean(live), layer, client, projectId, figureKey, ref.revision, ref.sha256, ref.cellId, ref.plot, ref.path, ref.page, label]);

  const linked = !live && remote;
  const selected = linked ? linked.marks : last?.marks ?? savedMarks;
  const fallbackSelected = useMemo(() => new Set(selected), [selected]);
  const matching = fallback?.figureKey === figureKey && (layer === undefined || layer === fallback.layer);
  const activeData = live ?? (matching && fallback ? {
    ...fallback,
    selectedMarks: fallbackSelected,
    selection: fallbackSelected.size > 0 ? { count: fallbackSelected.size, summary: uiText("{0} selected", fallbackSelected.size), isAgent: linked ? linked.isAgent : !!last?.agent } : null,
  } : null);

  const onSelectMarks = useMemo(() => live?.selectMarks ?? ((marks: string[]) => {
    if (linked) {
      if (!selectRemoteMarks(linked, marks)) setProblem(uiText("Select up to 200 marks across windows."));
      else setProblem('');
    } else if (fallback) remember({ key: figureKey, layer: fallback.layer, marks, over: false, agent: false });
  }), [live, linked, figureKey, fallback]);
  const onClear = useMemo(() => live?.clear ?? (() => onSelectMarks([])), [live, onSelectMarks]);

  if (!activeData) {
    return <p className="rho-table-none" data-rho-view-state={problem ? 'error' : 'loading'}>
      {problem || uiText("Reading figure data…")}
    </p>;
  }

  const limit = !live && (linked ? linked.hasSelection && !linked.marks.length : last?.over ?? (view.props.figureMarks === null));
  return <>
    {(limit || problem) && <div role="status">{limit ? uiText("Select up to 200 marks across windows.") : problem}</div>}
    <FigureTableView
      key={figureKey + ':' + activeData.layer}
      viewId={viewId}
      figureLabel={activeData.label}
      origin={activeData.origin}
      columns={activeData.columns}
      rows={activeData.rows}
      keyColumn={activeData.keyColumn}
      selectedMarks={activeData.selectedMarks}
      selection={activeData.selection}
      onSelectMarks={onSelectMarks}
      onAsk={live?.ask}
      onClear={onClear}
      active={active}
      headerTarget={headerTarget}
    />
  </>;
}
