import { uiText } from '../i18n/messages.js';
import { tablePath as isTablePath } from '../sources.js';
import { StudioToolsContext } from '../studio-tools-context.js';
import { useContext, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  TableCardBody,
  TableComparison,
  TableView,
  extractTableViewFocusProps,
  focusViewCacheKey,
  normalizeFocusColumns,
  normalizeTableSort,
  tableEntry,
  tableForms,
  tableViewPropsSchema,
  type TableColumnOverlay,
  type TableLoadErrorInfo,
  type TableParseNoteInfo,
  type TablePlannedColumn,
  type TableRowDisposition,
  type TableRowNoteMark,
  type TableSortSpec,
} from '@rho-workspace/plugin-tables/ui';
import { getTableFocusView, setTableFocusView } from '../previews.js';
import { describeAnchor, projectTableNote, rowSignature } from '@rho-workspace/plugin-annotations/ui';
import type { FrameBodyProps, UiContribution, UiViewProps } from '../../src/ui-contract.js';
import { Icon } from '../icons.js';
import { isImeComposing } from '../platform.js';
import { NoteUpdate } from '../note-update.js';
import { InlineTableText } from '../table-inline-text.js';
import { consumeTableCompare, subscribeTableCompare, type TableCompareIntent } from '../table-compare-link.js';
import { sharedSelection } from './selection.js';
import { useActiveFigureSelection } from '../figure-link.js';
import { useStudioCollab } from '../studio-collab.js';
import { AnchoredPopover } from '../ui/index.js';
import {
  StickyNoteCard,
  StickyNoteComposer,
  ViewNotesHeaderPill,
  useFloatingStickyNotes,
  type StickyAnchorSpot,
  type StickyProvenance,
} from '../sticky-notes.js';
import { subscribeStickyFocus } from '../sticky-meta.js';

function resolveColumnName(name: string | undefined, columns: readonly string[]): string | undefined {
  if (!name) return undefined;
  if (columns.includes(name)) return name;
  const lower = name.toLowerCase();
  return columns.find(c => c.toLowerCase() === lower) ?? name;
}

const opSymbols: Record<string, string> = { eq: '=', neq: '≠', lt: '<', lte: '≤', gt: '>', gte: '≥', contains: '~', isNull: 'empty' };
const fmtOp = (op: string) => opSymbols[op] ?? op;

function spotFromRect(rect: DOMRect | undefined, placement: 'right' | 'below' | 'left' = 'right'): StickyAnchorSpot | null {
  if (!rect) return null;
  return { left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom, placement };
}

function notePreviewText(thread: any, agentInfo: (p: string) => { name: string }): string {
  const first = thread.messages?.[0];
  const author = first ? agentInfo(first.author).name : uiText("Note");
  const body = String(first?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
  return body ? `${author}: ${body.length > 84 ? body.slice(0, 82) + '…' : body}` : author;
}

// Synchronizes non-destructive TableView focusColumns & sort with the shared per-table
// preview store so Overview previews and Studio TableView display the same focused slice.
function useSharedTableFocus(
  projectId: string,
  snapshot: UiViewProps['snapshot'],
  view: UiViewProps['view'],
  resourceId: string | undefined,
  resourceVersion: string | undefined,
  tablePath: string | null,
) {
  const fromProps = useMemo(() => extractTableViewFocusProps(view.props), [view.props]);
  const propsKey = useMemo(() => focusViewCacheKey(fromProps.focusColumns, fromProps.sort), [fromProps.focusColumns, fromProps.sort]);
  const targetKey = `${projectId}:${resourceId ?? ''}:${tablePath ?? ''}`;
  const resolveInitial = useCallback(() => {
    const shared = getTableFocusView(
      {
        project: snapshot.project,
        resources: snapshot.resources,
        compositions: [...(snapshot.compositions ?? []), { compositionId: '__current__', version: 0, views: [view] }],
      },
      {
        path: tablePath ?? '',
        ...(resourceId && resourceVersion ? { resource: { id: resourceId, version: resourceVersion, kind: 'table' } } : {}),
      },
    );
    return {
      focusColumns: shared.focusColumns ?? null,
      sort: shared.sort ?? null,
    };
  }, [snapshot.project, snapshot.resources, snapshot.compositions, view, tablePath, resourceId, resourceVersion]);

  const [focusState, setFocusState] = useState<{ focusColumns: string[] | null; sort: TableSortSpec | null }>(resolveInitial);
  const stateRef = useRef(focusState);
  stateRef.current = focusState;
  const lastTargetRef = useRef(targetKey);
  const lastPropsKeyRef = useRef(propsKey);

  useEffect(() => {
    const targetChanged = lastTargetRef.current !== targetKey;
    const propsChanged = lastPropsKeyRef.current !== propsKey;
    if (!targetChanged && !propsChanged) return;
    lastTargetRef.current = targetKey;
    lastPropsKeyRef.current = propsKey;
    const next = propsChanged
      ? { focusColumns: fromProps.focusColumns ?? null, sort: fromProps.sort ?? null }
      : resolveInitial();
    stateRef.current = next;
    setFocusState(next);
    if (propsChanged && (resourceId || tablePath)) {
      setTableFocusView(projectId, { resourceId, path: tablePath }, next);
    }
  }, [targetKey, propsKey, fromProps.focusColumns, fromProps.sort, resolveInitial, projectId, resourceId, tablePath]);

  const onFocusColumnsChange = useCallback((cols: string[] | undefined) => {
    const next = { focusColumns: normalizeFocusColumns(cols) ?? null, sort: stateRef.current.sort };
    stateRef.current = next;
    setFocusState(next);
    if (resourceId || tablePath) setTableFocusView(projectId, { resourceId, path: tablePath }, next);
  }, [projectId, resourceId, tablePath]);

  const onSortChange = useCallback((sort: TableSortSpec | undefined) => {
    const next = { focusColumns: stateRef.current.focusColumns, sort: normalizeTableSort(sort) ?? null };
    stateRef.current = next;
    setFocusState(next);
    if (resourceId || tablePath) setTableFocusView(projectId, { resourceId, path: tablePath }, next);
  }, [projectId, resourceId, tablePath]);

  return {
    focusColumns: focusState.focusColumns,
    sort: focusState.sort,
    onFocusColumnsChange,
    onSortChange,
  };
}

function Table(props: UiViewProps) {
  const tools = useContext(StudioToolsContext);
  const collab = useStudioCollab();
  const ref = props.view.bindings.data as { id?: string; version?: string } | undefined;
  const resource = props.snapshot.resources.find(r => r.id === ref?.id && r.version === ref?.version);
  const tablePath = (resource?.provenance as { originalPath?: string } | undefined)?.originalPath ?? resource?.path ?? null;
  const sharedFocus = useSharedTableFocus(props.projectId, props.snapshot, props.view, ref?.id, ref?.version, tablePath);
  const canAnnotate = props.snapshot.catalog.operations.some(o => o.method === 'annotation.create' && o.state === 'available' && o.authorized);

  const [tableData, setTableData] = useState<{ columns: string[]; entityKey: string | null; total: number; rows: Record<string, unknown>[]; parseNote?: TableParseNoteInfo | null }>({
    columns: [],
    entityKey: null,
    total: 0,
    rows: [],
    parseNote: null,
  });
  const tableKeyInfo = (resource?.format as { key?: { column?: string; namespace?: string } | null } | undefined)?.key ?? null;
  const linkedFigure = useActiveFigureSelection(props.projectId, {
    ...(ref?.id && ref?.version ? { resource: { id: ref.id, version: ref.version } } : {}),
    ...(tableKeyInfo?.namespace ? { namespace: tableKeyInfo.namespace } : {}),
    ...(tableData.entityKey ?? tableKeyInfo?.column ? { keyColumn: tableData.entityKey ?? tableKeyInfo?.column } : {}),
  });
  const [composer, setComposer] = useState<{ anchor: Record<string, unknown>; label: string; spot: StickyAnchorSpot | null } | null>(null);
  const sticky = useFloatingStickyNotes();
  const focusSeq = useRef(0);
  const [focusTarget, setFocusTarget] = useState<{ column?: string; rowIndex?: number; rowIndices?: number[]; seq: number } | null>(null);
  const [compareOpen, setCompareOpen] = useState(false);
  const [compareBusy, setCompareBusy] = useState(false);
  const [compareError, setCompareError] = useState('');
  const [compareTarget, setCompareTarget] = useState<{ left: { id: string; version: string }; label: string; intent?: TableCompareIntent } | null>(null);
  const [inlineFallback, setInlineFallback] = useState<TableLoadErrorInfo | null>(null);
  const [noteOpen, setNoteOpen] = useState(false);
  const noteBtnRef = useRef<HTMLButtonElement>(null);
  const compareWrapRef = useRef<HTMLDivElement>(null);
  useEffect(() => { setInlineFallback(null); setNoteOpen(false); }, [props.projectId, ref?.id, ref?.version]);
  const [plotOpen, setPlotOpen] = useState(false);
  const [plotX, setPlotX] = useState('');
  const [plotY, setPlotY] = useState('');
  const [plotKey, setPlotKey] = useState('');
  const plotWrapRef = useRef<HTMLDivElement>(null);

  const canCapture = props.snapshot.catalog.operations.some(o => o.method === 'agent.activity.capture' && o.state === 'available' && o.authorized);
  const scatterComp = props.snapshot.catalog.components.find(c => c.id === 'rho.scatter');
  const tableDir = tablePath && tablePath.includes('/') ? tablePath.slice(0, tablePath.lastIndexOf('/')) : '';
  const compareOptions = useMemo(() => {
    if (!ref?.id || !ref?.version) return [] as Array<{ key: string; label: string; meta: string; ref?: { id: string; version: string }; path?: string }>;
    const out: Array<{ key: string; label: string; meta: string; ref?: { id: string; version: string }; path?: string }> = [];
    const seenPaths = new Set<string>();
    const seenSameVersions = new Set<string>([ref.version]);
    const origOf = (r: any) => (r.provenance as { originalPath?: string } | undefined)?.originalPath ?? r.path;
    for (const r of props.snapshot.resources) {
      if (r.kind !== 'table' || r.version === ref.version) continue;
      const rPath = origOf(r);
      if (tablePath && rPath === tablePath) {
        if (seenSameVersions.has(r.version)) continue;
        seenSameVersions.add(r.version);
        out.push({ key: 'res:' + r.id + '@' + r.version, label: uiText("{0} (earlier)", rPath.split('/').at(-1) ?? rPath), meta: uiText("version {0}", r.version.slice(0, 7)), ref: { id: r.id, version: r.version }, path: rPath });
      }
    }
    for (const r of props.snapshot.resources) {
      if (r.kind !== 'table' || (r.id === ref.id && r.version === ref.version)) continue;
      const rPath = origOf(r);
      if (tablePath && rPath === tablePath) continue;
      if (seenPaths.has(rPath)) continue;
      seenPaths.add(rPath);
      out.push({ key: 'res:' + r.id + '@' + r.version, label: rPath.split('/').at(-1) ?? rPath, meta: rPath, ref: { id: r.id, version: r.version }, path: rPath });
    }
    if (canCapture) {
      const files = (props.shell?.projectFiles?.() ?? []).filter(f => isTablePath(f.path) && f.path !== tablePath && !seenPaths.has(f.path));
      files.sort((a, b) => {
        const aSame = tableDir && a.path.startsWith(tableDir + '/') ? 0 : 1;
        const bSame = tableDir && b.path.startsWith(tableDir + '/') ? 0 : 1;
        return aSame - bSame || a.path.localeCompare(b.path);
      });
      for (const f of files.slice(0, 12)) {
        out.push({ key: 'path:' + f.path, label: f.path.split('/').at(-1) ?? f.path, meta: f.path, path: f.path });
      }
    }
    return out;
  }, [props.snapshot.resources, props.shell, ref?.id, ref?.version, tablePath, tableDir, canCapture]);

  const plotCandidates = useMemo(() => {
    const cols = tableData.columns;
    const rows = tableData.rows;
    if (!cols.length || !rows.length) return { numeric: [] as string[], keys: [] as string[] };
    const numeric = cols.filter(c => {
      let count = 0;
      for (const r of rows) {
        const v = r[c];
        if (v === null || v === undefined || v === '') continue;
        if (typeof v === 'number') { if (!Number.isFinite(v)) return false; count++; continue; }
        const s = String(v).trim();
        if (!s || /^(na|nan|null)$/i.test(s)) continue;
        if (/^0\d+$/.test(s) || !Number.isFinite(Number(s))) return false;
        count++;
      }
      return count > 0;
    });
    const keys = tableData.entityKey
      ? [tableData.entityKey]
      : cols.filter(c => {
          const seen = new Set<string>();
          for (const r of rows) {
            const raw = r[c];
            const k = raw === null || raw === undefined ? '' : String(raw).trim();
            if (!k || seen.has(k)) return false;
            seen.add(k);
          }
          return seen.size > 0;
        }).sort((a, b) => Number(numeric.includes(a)) - Number(numeric.includes(b)));
    return { numeric, keys };
  }, [tableData.columns, tableData.rows, tableData.entityKey]);

  const effectivePlotX = plotX && plotCandidates.numeric.includes(plotX) ? plotX : plotCandidates.numeric[0] ?? '';
  const effectivePlotY = plotY && plotCandidates.numeric.includes(plotY) ? plotY : (plotCandidates.numeric.find(c => c !== effectivePlotX) ?? plotCandidates.numeric[1] ?? '');
  const effectivePlotKey = tableData.entityKey ?? (plotKey && plotCandidates.keys.includes(plotKey) ? plotKey : plotCandidates.keys[0] ?? '');
  const canPlot = !!scatterComp && !!props.onOpenBeside && !!ref?.id && !!ref?.version && plotCandidates.numeric.length >= 2 && plotCandidates.keys.length >= 1;

  const startCompareOption = useCallback(async (opt: { label: string; ref?: { id: string; version: string }; path?: string }) => {
    setCompareOpen(false);
    setCompareError('');
    if (opt.ref) {
      setCompareTarget({ left: opt.ref, label: opt.label });
      return;
    }
    if (!opt.path) return;
    setCompareBusy(true);
    try {
      const captured = await props.client.call('agent.activity.capture', { projectId: props.projectId, path: opt.path });
      setCompareTarget({ left: { id: captured.id, version: captured.version }, label: opt.label });
    } catch (e: any) {
      setCompareError(e?.error?.message ?? e?.message ?? uiText("Could not open table for comparison."));
    } finally {
      setCompareBusy(false);
    }
  }, [props.client, props.projectId]);

  useEffect(() => {
    const id = ref?.id, version = ref?.version;
    if (!tablePath || !id || !version) return;
    const applyPending = () => {
      const intent = consumeTableCompare(props.projectId, tablePath, id, version);
      if (!intent) return;
      setCompareError('');
      setCompareTarget({ left: intent.leftRef, label: intent.leftLabel, intent });
    };
    applyPending();
    return subscribeTableCompare(applyPending);
  }, [props.projectId, tablePath, ref?.id, ref?.version]);

  const onTableData = useCallback((info: { columns: string[]; entityKey: string | null; total: number; rows: Record<string, unknown>[]; parseNote?: TableParseNoteInfo | null }) => {
    setTableData(prev => ({ ...info, parseNote: info.parseNote !== undefined ? info.parseNote : prev.parseNote }));
  }, []);

  const matchesTable = useCallback((candidate?: { resource?: { id?: string }; path?: string }) => {
    if (!candidate) return false;
    if (ref?.id && candidate.resource?.id && candidate.resource.id === ref.id) return true;
    if (tablePath && candidate.path && candidate.path === tablePath) return true;
    return false;
  }, [ref?.id, tablePath]);

  const tableLoci = useMemo(
    () => collab.loci.filter(l => l.locus.kind === 'table' && matchesTable({ resource: l.locus.resource, path: l.locus.path })),
    [collab.loci, matchesTable],
  );

  const tableThreads = useMemo(() => {
    if (!ref?.id || !ref?.version) return [];
    const all = props.snapshot.annotations ?? [];
    const out: Array<{
      thread: any;
      projection: ReturnType<typeof projectTableNote>;
      label: string;
      provenance: StickyProvenance | null;
    }> = [];
    for (const raw of all) {
      const t = raw as any;
      if (t.anchor?.kind !== 'table') continue;
      const normCols = Array.isArray(t.anchor.columns)
        ? t.anchor.columns.map((c: string) => resolveColumnName(c, tableData.columns) ?? c)
        : undefined;
      const normFilter = t.anchor.filter?.column
        ? { ...t.anchor.filter, column: resolveColumnName(t.anchor.filter.column, tableData.columns) ?? t.anchor.filter.column }
        : undefined;
      const normalizedThread = (normCols || normFilter)
        ? { ...t, anchor: { ...t.anchor, ...(normCols ? { columns: normCols } : {}), ...(normFilter ? { filter: normFilter } : {}) } }
        : t;
      const proj = projectTableNote(normalizedThread, {
        resource: { id: ref.id, version: ref.version },
        path: tablePath,
        columns: tableData.columns,
        rows: tableData.rows,
        entityKey: tableData.entityKey,
      });
      if (!proj.applies) continue;
      let provenance: StickyProvenance | null = null;
      if (proj.state === 'projected') {
        provenance = {
          state: 'projected',
          summary: proj.valueDiffs.length > 0
            ? uiText("Projected from an earlier version · cell values changed")
            : uiText("Projected from an earlier version · values unchanged"),
          diffs: proj.valueDiffs,
        };
      } else if (proj.state === 'filtered-out') {
        provenance = { state: 'filtered-out', summary: uiText("Anchored rows are not in the currently loaded rows") };
      } else if (proj.state === 'missing') {
        provenance = { state: 'missing', summary: uiText("Anchored column is not present in this version") };
      }
      out.push({ thread: t, projection: proj, label: describeAnchor(normalizedThread), provenance });
    }
    return out;
  }, [props.snapshot.annotations, ref?.id, ref?.version, tablePath, tableData]);

  const columnOverlays = useMemo<TableColumnOverlay[]>(() => {
    const byCol = new Map<string, TableColumnOverlay>();
    const ensure = (col: string) => {
      let cur = byCol.get(col);
      if (!cur) { cur = { column: col }; byCol.set(col, cur); }
      return cur;
    };
    for (const l of tableLoci) {
      const f = l.locus.filter;
      const s = l.locus.sort;
      const targetCols = f?.column
        ? [resolveColumnName(f.column, tableData.columns) ?? f.column]
        : l.locus.columns?.length
          ? l.locus.columns.map(c => resolveColumnName(c, tableData.columns) ?? c)
          : s?.column
            ? [resolveColumnName(s.column, tableData.columns) ?? s.column]
            : [];
      const locusLabel = f
        ? uiText("Filtering {0} {1} {2}", f.column, fmtOp(f.op), f.value ?? '').trim()
        : s
          ? uiText("Sorting {0} {1}", s.column, s.direction)
          : l.label;
      const shortLocus = f
        ? `${fmtOp(f.op)} ${f.value ?? ''}`.trim()
        : s
          ? (s.direction === 'asc' ? '↑' : '↓')
          : uiText("Inspecting");
      for (const col of targetCols) {
        const entry = ensure(col);
        if (!entry.agentName) {
          entry.agentName = l.agentName;
          entry.locusLabel = locusLabel;
          entry.shortLocus = shortLocus;
        }
      }
    }
    for (const { thread, projection } of tableThreads) {
      if (thread.status === 'resolved') continue;
      if (projection.target !== 'columns' && projection.target !== 'filter') continue;
      const isAgent = typeof thread.messages?.[0]?.author === 'string' && thread.messages[0].author.startsWith('agent:');
      const preview = notePreviewText(thread, collab.agentInfo);
      for (const col of projection.matchedColumns) {
        const entry = ensure(col);
        entry.noteCount = (entry.noteCount ?? 0) + 1;
        if (isAgent) entry.hasAgentNote = true;
        if (!entry.notePreview) entry.notePreview = preview;
      }
    }
    return [...byCol.values()];
  }, [tableLoci, tableThreads, tableData.columns, collab.agentInfo]);

  const plannedColumns = useMemo<TablePlannedColumn[]>(() => {
    const out: TablePlannedColumn[] = [];
    for (const p of collab.previews) {
      if (p.kind !== 'table-column' || !p.columnName || !p.headerLabel) continue;
      if (!matchesTable({ resource: p.resource, path: p.path })) continue;
      out.push({
        previewId: p.previewId,
        afterColumn: resolveColumnName(p.afterColumn, tableData.columns),
        columnName: p.columnName,
        headerLabel: p.headerLabel,
        description: p.description,
        agentName: collab.agentInfo(p.principal).name,
      });
    }
    return out;
  }, [collab.previews, collab.agentInfo, matchesTable, tableData.columns]);

  const rowDispositions = useMemo<TableRowDisposition[]>(() => {
    const out: TableRowDisposition[] = [];
    for (const p of collab.previews) {
      if (p.kind !== 'table-rows' || !p.mode || !p.badgeLabel) continue;
      if (!matchesTable({ resource: p.resource, path: p.path })) continue;
      out.push({
        previewId: p.previewId,
        mode: p.mode,
        badgeLabel: p.badgeLabel,
        filter: p.filter
          ? { ...p.filter, column: resolveColumnName(p.filter.column, tableData.columns) ?? p.filter.column }
          : undefined,
        entities: p.entities,
        summary: p.summary,
        agentName: collab.agentInfo(p.principal).name,
      });
    }
    return out;
  }, [collab.previews, collab.agentInfo, matchesTable, tableData.columns]);

  const rowNoteMarks = useMemo<TableRowNoteMark[]>(() => {
    const out: TableRowNoteMark[] = [];
    for (const { thread, projection, label } of tableThreads) {
      if (thread.status === 'resolved') continue;
      if (projection.target !== 'rows' && projection.target !== 'cells') continue;
      if (projection.matchedEntities.length === 0 && projection.matchedRowIndices.length === 0) continue;
      const isAgent = typeof thread.messages?.[0]?.author === 'string' && thread.messages[0].author.startsWith('agent:');
      out.push({
        annotationId: thread.annotationId,
        entities: projection.matchedEntities.length > 0 ? projection.matchedEntities : undefined,
        rowIndices: projection.matchedRowIndices.length > 0 ? projection.matchedRowIndices : undefined,
        isAgent,
        label,
        preview: notePreviewText(thread, collab.agentInfo),
      });
    }
    return out;
  }, [tableThreads, collab.agentInfo]);

  const locusSummary = useMemo(() => {
    for (const l of tableLoci) {
      if (typeof l.locus.matchedRows === 'number' && typeof l.locus.totalRows === 'number') {
        return uiText("{0} scanned {1} / {2} rows", l.agentName, l.locus.matchedRows.toLocaleString(), l.locus.totalRows.toLocaleString());
      }
      if (l.locus.rowRange) {
        return uiText("{0} inspecting rows {1}–{2}", l.agentName, l.locus.rowRange[0] + 1, l.locus.rowRange[1]);
      }
    }
    return null;
  }, [tableLoci]);

  const focusNoteAnchor = useCallback((annotationId: string) => {
    const match = tableThreads.find(t => t.thread.annotationId === annotationId);
    if (!match) return;
    const col = match.projection.matchedColumns[0] ?? (match.projection.matchedRowIndices.length > 0 ? (tableData.entityKey ?? tableData.columns[0]) : undefined);
    const rowIndices = match.projection.matchedRowIndices;
    if (col || rowIndices.length > 0) {
      setFocusTarget({ column: col, rowIndex: rowIndices[0], rowIndices, seq: ++focusSeq.current });
    }
  }, [tableThreads, tableData.entityKey, tableData.columns]);

  useEffect(() => {
    if (!props.active) return;
    return subscribeStickyFocus(req => {
      const match = tableThreads.find(t => t.thread.annotationId === req.annotationId);
      if (!match) return false;
      setComposer(null);
      focusNoteAnchor(req.annotationId);
      requestAnimationFrame(() => {
        const pin = document.querySelector<HTMLElement>('.rho-th-sticky-pin, .rho-row-sticky-pin');
        sticky.openNoteAt(req.annotationId, pin ? spotFromRect(pin.getBoundingClientRect(), 'below') : null);
      });
      return true;
    });
  }, [props.active, tableThreads, focusNoteAnchor, sticky.openNoteAt]);

  const { toggleNote } = sticky;
  const onOpenColumnNote = useCallback((column: string, rect?: DOMRect) => {
    const match = tableThreads.find(t =>
      t.thread.status !== 'resolved'
      && (t.projection.target === 'columns' || t.projection.target === 'filter')
      && t.projection.matchedColumns.includes(column),
    ) ?? tableThreads.find(t => t.projection.matchedColumns.includes(column));
    if (match) {
      setComposer(null);
      toggleNote(match.thread.annotationId, spotFromRect(rect, 'below'));
    }
  }, [tableThreads, toggleNote]);

  const onOpenRowNote = useCallback((annotationId: string, rect?: DOMRect) => {
    setComposer(null);
    toggleNote(annotationId, spotFromRect(rect, 'right'));
  }, [toggleNote]);

  const onAddColumnNote = useCallback((column: string, rect?: DOMRect) => {
    if (!ref?.id || !ref?.version || !canAnnotate) return;
    setComposer({
      anchor: {
        kind: 'table',
        resource: { id: ref.id, version: ref.version },
        ...(tablePath ? { path: tablePath } : {}),
        target: 'columns',
        columns: [column],
      },
      label: column,
      spot: spotFromRect(rect, 'below'),
    });
  }, [ref?.id, ref?.version, tablePath, canAnnotate]);

  const onAddRowNote = useCallback((picked: { entities?: string[]; rowSnapshots: Array<{ index: number; values: Record<string, unknown> }> }, rect?: DOMRect) => {
    if (!ref?.id || !ref?.version || !canAnnotate) return;
    const firstCol = tableData.entityKey ?? tableData.columns[0];
    const entities = picked.entities?.length ? picked.entities : undefined;
    const snapshots = picked.rowSnapshots.slice(0, 20).map(s => ({
      index: s.index,
      signature: rowSignature(s.values, tableData.columns),
      label: firstCol && s.values[firstCol] !== undefined && s.values[firstCol] !== null
        ? String(s.values[firstCol])
        : uiText("Row {0}", s.index + 1),
      values: s.values,
    }));
    const labels = entities ?? snapshots.map(s => s.label);
    const label = labels.length <= 2 ? labels.join(', ') : `${labels.slice(0, 2).join(', ')} +${labels.length - 2}`;
    setComposer({
      anchor: {
        kind: 'table',
        resource: { id: ref.id, version: ref.version },
        ...(tablePath ? { path: tablePath } : {}),
        target: 'rows',
        ...(entities ? { entities } : { rowSnapshots: snapshots }),
      },
      label: label || uiText("Selected rows"),
      spot: spotFromRect(rect, 'right'),
    });
  }, [ref?.id, ref?.version, tablePath, canAnnotate, tableData.columns, tableData.entityKey]);

  const onLoadError = useCallback((error: TableLoadErrorInfo | null) => {
    if (!error) { setInlineFallback(null); return; }
    if (ref?.id && ref.version && tablePath && isTablePath(tablePath) && ['invalid', 'limit', 'condition'].includes(error.kind ?? '')) {
      setInlineFallback(error);
    }
  }, [ref?.id, ref?.version, tablePath]);

  const review = compareTarget?.intent;
  const activeNoteIds = useMemo(() => new Set(sticky.visibleEntries.map(e => e.id)), [sticky.visibleEntries]);

  return (
    <div className="rho-sticky-layer">
      <div className="rho-sticky-main">
        {compareError && <p className="inline-error" role="alert" style={{ margin: '8px 12px' }}>{compareError}</p>}
        {compareTarget && ref?.id && ref?.version ? (
          <TableComparison
            key={JSON.stringify([compareTarget.left, ref.id, ref.version, review?.seq])}
            client={props.client}
            projectId={props.projectId}
            left={compareTarget.left}
            right={{ id: ref.id, version: ref.version }}
            leftLabel={compareTarget.label}
            rightLabel={(tablePath?.split('/').at(-1) ?? String(props.view.props.title ?? uiText("Current"))) + ' · ' + ref.version.slice(0, 8)}
            autoRun
            onClose={() => setCompareTarget(null)}
            renderFooter={review?.claimId && review.rightRef.id === ref.id && review.rightRef.version === ref.version
              && ['document.open', 'document.edit', 'document.save', 'project.graph.read'].every(method =>
                props.snapshot.catalog.operations.some(o => o.method === method && o.state === 'available' && o.authorized))
              ? ({ rowKey, canChoose }) => <NoteUpdate key={rowKey} client={props.client} intent={review} rowKey={rowKey} canChoose={canChoose} />
              : undefined}
          />
        ) : inlineFallback && ref?.id && ref.version && tablePath ? (
          <InlineTableText
            client={props.client}
            projectId={props.projectId}
            path={tablePath}
            resource={{ id: ref.id, version: ref.version }}
            issue={inlineFallback}
            active={props.active}
            headerTarget={props.headerTarget}
            onRetryTable={() => setInlineFallback(null)}
          />
        ) : (
        <TableView
          view={props.view}
          projectId={props.projectId}
          client={props.client}
          active={props.active}
          headerTarget={props.headerTarget}
          renderObservation={props.renderObservation}
          requestFeedback={props.requestFeedback}
          selectable={['interaction.selection.set', 'interaction.selection.read'].every(method => props.snapshot.catalog.operations.some(o => o.method === method && o.state === 'available' && o.authorized))}
          selectionScope={props.selectionScope}
          sharedSelection={sharedSelection(props)}
          linkedFigure={linkedFigure}
          columnOverlays={columnOverlays}
          plannedColumns={plannedColumns}
          rowDispositions={rowDispositions}
          rowNoteMarks={rowNoteMarks}
          locusSummary={locusSummary}
          focusTarget={focusTarget}
          activeNoteIds={activeNoteIds}
          onTableData={onTableData}
          onAddColumnNote={canAnnotate ? onAddColumnNote : undefined}
          onAddRowNote={canAnnotate ? onAddRowNote : undefined}
          onOpenColumnNote={onOpenColumnNote}
          onOpenRowNote={onOpenRowNote}
          onClearPreview={previewId => void collab.clearPreview(previewId)}
          onOpenText={tools && tablePath && isTablePath(tablePath) && ref?.id && ref.version
            ? () => tools.openText({ path: tablePath, resource: { id: ref.id!, version: ref.version! } })
            : undefined}
          onLoadError={onLoadError}
          focusColumns={sharedFocus.focusColumns}
          sort={sharedFocus.sort}
          onFocusColumnsChange={sharedFocus.onFocusColumnsChange}
          onSortChange={sharedFocus.onSortChange}
        />
        )}
      </div>
      {props.active && props.headerTarget && !compareTarget && !inlineFallback && tableData.parseNote && createPortal(
        <>
          <button
            ref={noteBtnRef}
            type="button"
            className={'rho-view-notes-btn' + (noteOpen ? ' open has-open' : '')}
            aria-haspopup="dialog"
            aria-expanded={noteOpen}
            title={uiText("Inspect how this table header and delimiter were parsed")}
            onClick={() => { setCompareOpen(false); setPlotOpen(false); setNoteOpen(v => !v); }}
          >
            <span className="table-note-dot" aria-hidden="true" />
            <span>{uiText("Format note")}</span>
          </button>
          <AnchoredPopover
            open={noteOpen}
            anchor={noteBtnRef.current}
            placement="bottom-end"
            role="dialog"
            label={uiText("Format note")}
            className="rho-view-notes-pop table-note-pop"
            onClose={() => setNoteOpen(false)}
          >
            <div className="rho-view-notes-pop-head">
              <strong>{uiText("Format note")}</strong>
              <span>{tablePath?.split('/').at(-1) ?? uiText("Table")}</span>
            </div>
            <p className="table-note-summary">
              {tableData.parseNote.kind === 'lenient'
                ? (() => {
                    const n = tableData.parseNote;
                    const parts: string[] = [];
                    if (n.relaxedQuotes) {
                      const count = n.quoteIssueRows ?? 1;
                      parts.push(n.quoteIssueLines?.length
                        ? uiText("Lenient quoting applied on {0} (original file unchanged; clean rows kept standard quoting).", uiText("line {0}", n.quoteIssueLines.join(', ')))
                        : count === 1
                          ? uiText("Lenient quoting applied on 1 row (original file unchanged).")
                          : uiText("Lenient quoting applied on {0} rows (original file unchanged).", count));
                    }
                    if (n.raggedRows) {
                      const span = n.minRowFields !== undefined && n.maxRowFields !== undefined && n.minRowFields !== n.maxRowFields
                        ? `${n.minRowFields}–${n.maxRowFields}`
                        : String(n.maxRowFields ?? n.rowFields);
                      parts.push(n.raggedRows === 1
                        ? uiText("1 row differed from the {0}-column header ({1} fields); short cells are blank and extra fields are kept.", n.headerFields, span)
                        : uiText("{0} rows differed from the {1}-column header ({2} fields); short cells are blank and extra fields are kept.", n.raggedRows, n.headerFields, span));
                    }
                    if (n.addedColumn) {
                      parts.push(uiText("Aligned column 1 as “{0}”.", n.addedColumn));
                    }
                    return parts.join(' ');
                  })()
                : tableData.parseNote.kind === 'rowname-header'
                  ? (tableData.parseNote.trimmedLeadingTab
                      ? uiText("Header has {0} fields above {1}-column rows. Aligned column 1 as “{2}” and trimmed a leading tab before “{3}”.",
                          tableData.parseNote.headerFields, tableData.parseNote.rowFields, tableData.parseNote.addedColumn ?? 'row',
                          (tableData.parseNote.rawFirstHeader ?? '').replace(/^\t+/, ''))
                      : uiText("Header has {0} fields above {1}-column rows. Aligned column 1 as “{2}” (R row-name convention).",
                          tableData.parseNote.headerFields, tableData.parseNote.rowFields, tableData.parseNote.addedColumn ?? 'row'))
                  : uiText("Read as tab-delimited text ({0} columns) even though the filename ends in .csv.", tableData.parseNote.rowFields)}
            </p>
            <dl className="table-note-facts">
              <dt>{uiText("Delimiter")}</dt><dd>{tableData.parseNote.delimiter === '\t' ? uiText("Tab") : uiText("Comma")}</dd>
              {tableData.parseNote.rawFirstHeader && <><dt>{uiText("Raw header")}</dt><dd>{JSON.stringify(tableData.parseNote.rawFirstHeader)}</dd></>}
              {tableData.parseNote.quoteIssueLines?.length ? <><dt>{uiText("Quote lines")}</dt><dd>{uiText("line {0}", tableData.parseNote.quoteIssueLines.join(', '))}</dd></> : null}
              {tableData.parseNote.raggedLines?.length ? <><dt>{uiText("Ragged lines")}</dt><dd>{uiText("line {0}", tableData.parseNote.raggedLines.join(', '))}</dd></> : null}
              {ref?.version && <><dt>{uiText("Version")}</dt><dd>{ref.version.slice(0, 12)}</dd></>}
            </dl>
            {tools && tablePath && ref?.id && ref.version && (
              <div className="table-note-actions">
                <button type="button" className="small-button" onClick={() => { setNoteOpen(false); tools.openText({ path: tablePath, resource: { id: ref.id!, version: ref.version! } }); }}>
                  {uiText("Inspect raw text")}
                </button>
              </div>
            )}
          </AnchoredPopover>
        </>,
        props.headerTarget,
      )}
      {props.active && props.headerTarget && !compareTarget && !inlineFallback && tools && tablePath && isTablePath(tablePath) && ref?.id && ref.version && createPortal(
        <button type="button" className="rho-view-notes-btn" title={uiText("Read the exact table version as text")}
          onClick={() => tools.openText({ path: tablePath, resource: { id: ref.id!, version: ref.version! } })}>{uiText("Text")}</button>, props.headerTarget)}
      {props.active && props.headerTarget && !compareTarget && canPlot && createPortal(
        <div ref={plotWrapRef} className="rho-view-notes-wrap">
          <button
            type="button"
            className={'rho-view-notes-btn' + (plotOpen ? ' open has-open' : '')}
            aria-label={uiText("Plot columns")}
            aria-haspopup="dialog"
            aria-expanded={plotOpen}
            title={uiText("Plot two numeric columns from this table beside it")}
            onClick={() => { setCompareOpen(false); setPlotOpen(v => !v); }}
          >
            <Icon name="chart" size={12} />
            <span>{uiText("Plot…")}</span>
          </button>
          <AnchoredPopover
            open={plotOpen}
            anchor={plotWrapRef.current}
            placement="bottom-end"
            role="dialog"
            label={uiText("Plot columns from this table")}
            className="rho-view-notes-pop"
            style={{ width: 260, padding: 10 }}
            onClose={() => setPlotOpen(false)}
          >
              <div className="rho-view-notes-pop-head" style={{ padding: '0 0 8px' }}>
                <strong>{uiText("Scatter plot")}</strong>
                <span>{tablePath?.split('/').at(-1) ?? uiText("Table")}</span>
              </div>
              <form
                style={{ display: 'flex', flexDirection: 'column', gap: 8 }}
                onSubmit={e => {
                  e.preventDefault();
                  if (!scatterComp || !props.onOpenBeside || !ref?.id || !ref?.version || !effectivePlotX || !effectivePlotY) return;
                  props.onOpenBeside({
                    component: 'rho.scatter',
                    version: scatterComp.version,
                    props: {
                      title: `${effectivePlotY} vs ${effectivePlotX}`,
                      x: effectivePlotX,
                      y: effectivePlotY,
                      ...(!tableData.entityKey && effectivePlotKey ? { keyColumn: effectivePlotKey } : {}),
                    },
                    bindings: { data: { id: ref.id, version: ref.version } },
                  });
                  setPlotOpen(false);
                }}
              >
                {!tableData.entityKey && (
                  <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
                    <span>{uiText("Row key")}</span>
                    <select value={effectivePlotKey} onChange={e => setPlotKey(e.target.value)}>
                      {plotCandidates.keys.map(k => <option key={k} value={k}>{k}</option>)}
                    </select>
                  </label>
                )}
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
                  <span>{uiText("X axis")}</span>
                  <select value={effectivePlotX} onChange={e => setPlotX(e.target.value)}>
                    {plotCandidates.numeric.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 3, fontSize: 12 }}>
                  <span>{uiText("Y axis")}</span>
                  <select value={effectivePlotY} onChange={e => setPlotY(e.target.value)}>
                    {plotCandidates.numeric.map(c => <option key={c} value={c}>{c}</option>)}
                  </select>
                </label>
                <button type="submit" className="primary small-button" style={{ marginTop: 4 }}>{uiText("Open scatter plot")}</button>
              </form>
          </AnchoredPopover>
        </div>,
        props.headerTarget,
      )}
      {props.active && props.headerTarget && !compareTarget && !inlineFallback && compareOptions.length > 0 && createPortal(
        <div ref={compareWrapRef} className="rho-view-notes-wrap">
          <button
            type="button"
            className={'rho-view-notes-btn' + (compareOpen ? ' open has-open' : '')}
            aria-label={uiText("Compare table with…")}
            aria-haspopup="menu"
            aria-expanded={compareOpen}
            disabled={compareBusy}
            title={uiText("Compare this table against an earlier version or sibling CSV")}
            onClick={() => { setPlotOpen(false); setCompareOpen(v => !v); }}
          >
            <Icon name="table" size={12} />
            <span>{compareBusy ? uiText("Loading…") : uiText("Compare with…")}</span>
          </button>
          <AnchoredPopover
            open={compareOpen}
            anchor={compareWrapRef.current}
            placement="bottom-end"
            role="menu"
            label={uiText("Compare table with")}
            className="rho-view-notes-pop"
            onClose={() => setCompareOpen(false)}
          >
              <div className="rho-view-notes-pop-head">
                <strong>{uiText("Compare with")}</strong>
                <span>{compareOptions.length}</span>
              </div>
              <ul className="rho-view-notes-list">
                {compareOptions.map(opt => (
                  <li key={opt.key}>
                    <button
                      type="button"
                      role="menuitem"
                      className="rho-view-notes-item"
                      onClick={() => void startCompareOption(opt)}
                    >
                      <span className="rho-view-notes-item-top"><strong>{opt.label}</strong></span>
                      <span className="rho-view-notes-item-text">{opt.meta}</span>
                    </button>
                  </li>
                ))}
              </ul>
          </AnchoredPopover>
        </div>,
        props.headerTarget,
      )}
      <ViewNotesHeaderPill
        headerTarget={props.headerTarget}
        active={props.active}
        threads={tableThreads.map(({ thread, label, projection }) => ({
          thread,
          label,
          state: projection.state,
        }))}
        hasOpenCards={sticky.visibleEntries.length > 0}
        onFoldAll={sticky.foldAll}
        onSelectThread={(annotationId, spot) => {
          setComposer(null);
          focusNoteAnchor(annotationId);
          sticky.openNoteAt(annotationId, spot);
        }}
      />
      {composer && (
        <StickyNoteComposer
          projectId={props.projectId}
          client={props.client}
          anchor={composer.anchor}
          anchorLabel={composer.label}
          spot={composer.spot}
          onCreated={(created, handoff) => {
            const spot = composer.spot;
            setComposer(null);
            sticky.openNoteAt(created.annotationId, spot, handoff);
          }}
          onCancel={() => setComposer(null)}
        />
      )}
      {sticky.visibleEntries.map((entry, idx) => {
        const found = tableThreads.find(t => t.thread.annotationId === entry.id);
        if (!found) return null;
        return (
          <StickyNoteCard
            initialHandoff={entry.initialHandoff}
            key={found.thread.annotationId}
            thread={found.thread}
            projectId={props.projectId}
            client={props.client}
            principalId={props.principalId}
            anchorLabel={found.label}
            currentPath={tablePath}
            provenance={found.provenance}
            spot={entry.spot}
            pinnedOnScreen={entry.pinned}
            stackIndex={idx}
            onTogglePinOnScreen={force => sticky.togglePinOnScreen(found.thread.annotationId, entry.spot, force)}
            onFocusAnchor={() => focusNoteAnchor(found.thread.annotationId)}
            onDeleted={id => sticky.foldNote(id)}
            onClose={() => sticky.foldNote(found.thread.annotationId)}
          />
        );
      })}
    </div>
  );
}
// The item's card, summary and comparison inside Rho's frame, read from the view's table.
function Body({ form, params, view, present, reportHidden }: FrameBodyProps) {
  if (!view) return null;
  return <TableCardBody form={form} params={params} projectId={view.projectId} client={view.client} resource={view.view.bindings.data as { id: string; version: string } | undefined} onParams={present} reportHidden={reportHidden} />;
}
export const entry: UiContribution = { ...tableEntry, entryVersion: '0.1-draft', packageVersion: '0.5.1', propsSchema: tableViewPropsSchema, commands: [], View: Table, forms: tableForms, Body };
