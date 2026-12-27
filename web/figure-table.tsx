import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useState } from 'react';
import type { BrowserClient, ViewDescription } from '../src/browser.js';
import { buildFigureTable, type FigureTableDataset } from '@rho-workspace/plugin-figures/ui';
import { parseRecord } from '@rho-workspace/plugin-figures/record';
import { FigureTableView } from '@rho-workspace/plugin-tables/ui';
import { figureRefKey, retainFigureTable, useFigureDataset } from './figure-link.js';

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

  useEffect(() => retainFigureTable(figureKey), [figureKey]);

  const [fallback, setFallback] = useState<Omit<FigureTableDataset, 'selectMarks' | 'selectByRows' | 'ask' | 'clear'> | null>(null);
  const [fallbackSelected, setFallbackSelected] = useState<Set<string>>(() => new Set());
  const [problem, setProblem] = useState('');

  useEffect(() => {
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
      const built = buildFigureTable(record);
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
    }, error => {
      if (mounted) setProblem(error?.error?.message ?? error?.message ?? uiText("The figure data could not be read."));
    });
    return () => { mounted = false; };
  }, [live, client, projectId, figureKey, ref.revision, ref.sha256, ref.cellId, ref.plot, ref.path, ref.page, label]);

  const activeData = live ?? (fallback ? {
    ...fallback,
    selectedMarks: fallbackSelected,
    selection: fallbackSelected.size > 0 ? { count: fallbackSelected.size, summary: uiText("{0} selected", fallbackSelected.size), isAgent: false } : null,
  } : null);

  const onSelectMarks = useMemo(() => live
    ? live.selectMarks
    : (marks: string[]) => setFallbackSelected(new Set(marks)), [live]);

  const onClear = useMemo(() => live
    ? live.clear
    : () => setFallbackSelected(new Set()), [live]);

  if (!activeData) {
    return <p className="rho-table-none" data-rho-view-state={problem ? 'error' : 'loading'}>
      {problem || uiText("Reading figure data…")}
    </p>;
  }

  return <FigureTableView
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
  />;
}
