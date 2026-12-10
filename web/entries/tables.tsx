import { useCallback, useMemo, useRef, useState } from 'react';
import {
  TableCardBody,
  TableView,
  tableEntry,
  tableForms,
  type TableColumnOverlay,
  type TablePlannedColumn,
  type TableRowDisposition,
  type TableRowNoteMark,
} from '@rho-workspace/plugin-tables/ui';
import { describeAnchor, projectTableNote, rowSignature } from '@rho-workspace/plugin-annotations/ui';
import type { FrameBodyProps, UiContribution, UiViewProps } from '../../src/ui-contract.js';
import { sharedSelection } from './selection.js';
import { useActiveFigureSelection } from '../figure-link.js';
import { useStudioCollab } from '../studio-collab.js';
import {
  StickyNoteCard,
  StickyNoteComposer,
  ViewNotesHeaderPill,
  useFloatingStickyNotes,
  type StickyAnchorSpot,
  type StickyProvenance,
} from '../sticky-notes.js';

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
  const author = first ? agentInfo(first.author).name : 'Note';
  const body = String(first?.draft?.text ?? '').replace(/\s+/g, ' ').trim();
  return body ? `${author}: ${body.length > 84 ? body.slice(0, 82) + '…' : body}` : author;
}

function Table(props: UiViewProps) {
  const linkedFigure = useActiveFigureSelection();
  const collab = useStudioCollab();
  const ref = props.view.bindings.data as { id?: string; version?: string } | undefined;
  const resource = props.snapshot.resources.find(r => r.id === ref?.id && r.version === ref?.version);
  const tablePath = resource?.path ?? null;
  const canAnnotate = props.snapshot.catalog.operations.some(o => o.method === 'annotation.create' && o.state === 'available' && o.authorized);

  const [tableData, setTableData] = useState<{ columns: string[]; entityKey: string | null; total: number; rows: Record<string, unknown>[] }>({
    columns: [],
    entityKey: null,
    total: 0,
    rows: [],
  });
  const [composer, setComposer] = useState<{ anchor: Record<string, unknown>; label: string; spot: StickyAnchorSpot | null } | null>(null);
  const sticky = useFloatingStickyNotes();
  const focusSeq = useRef(0);
  const [focusTarget, setFocusTarget] = useState<{ column?: string; rowIndex?: number; rowIndices?: number[]; seq: number } | null>(null);

  const onTableData = useCallback((info: { columns: string[]; entityKey: string | null; total: number; rows: Record<string, unknown>[] }) => {
    setTableData(info);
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
            ? 'Projected from an earlier version · cell values changed'
            : 'Projected from an earlier version · values unchanged',
          diffs: proj.valueDiffs,
        };
      } else if (proj.state === 'filtered-out') {
        provenance = { state: 'filtered-out', summary: 'Anchored rows are not in the currently loaded rows' };
      } else if (proj.state === 'missing') {
        provenance = { state: 'missing', summary: 'Anchored column is not present in this version' };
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
        ? `Filtering ${f.column} ${fmtOp(f.op)} ${f.value ?? ''}`.trim()
        : s
          ? `Sorting ${s.column} ${s.direction}`
          : l.label;
      const shortLocus = f
        ? `${fmtOp(f.op)} ${f.value ?? ''}`.trim()
        : s
          ? (s.direction === 'asc' ? '↑' : '↓')
          : 'Inspecting';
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
        return `${l.agentName} scanned ${l.locus.matchedRows.toLocaleString()} / ${l.locus.totalRows.toLocaleString()} rows`;
      }
      if (l.locus.rowRange) {
        return `${l.agentName} inspecting rows ${l.locus.rowRange[0] + 1}–${l.locus.rowRange[1]}`;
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

  const onOpenColumnNote = useCallback((column: string, rect?: DOMRect) => {
    const match = tableThreads.find(t =>
      t.thread.status !== 'resolved'
      && (t.projection.target === 'columns' || t.projection.target === 'filter')
      && t.projection.matchedColumns.includes(column),
    ) ?? tableThreads.find(t => t.projection.matchedColumns.includes(column));
    if (match) {
      setComposer(null);
      sticky.toggleNote(match.thread.annotationId, spotFromRect(rect, 'below'));
    }
  }, [tableThreads, sticky]);

  const onOpenRowNote = useCallback((annotationId: string, rect?: DOMRect) => {
    setComposer(null);
    sticky.toggleNote(annotationId, spotFromRect(rect, 'right'));
  }, [sticky]);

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
        : `Row ${s.index + 1}`,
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
      label: label || 'Selected rows',
      spot: spotFromRect(rect, 'right'),
    });
  }, [ref?.id, ref?.version, tablePath, canAnnotate, tableData.columns, tableData.entityKey]);

  const activeNoteIds = useMemo(() => new Set(sticky.visibleEntries.map(e => e.id)), [sticky.visibleEntries]);

  return (
    <div className="rho-sticky-layer">
      <div className="rho-sticky-main">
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
        />
      </div>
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
          onCreated={created => {
            const spot = composer.spot;
            setComposer(null);
            sticky.openNoteAt(created.annotationId, spot);
          }}
          onCancel={() => setComposer(null)}
        />
      )}
      {sticky.visibleEntries.map((entry, idx) => {
        const found = tableThreads.find(t => t.thread.annotationId === entry.id);
        if (!found) return null;
        return (
          <StickyNoteCard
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
export const entry: UiContribution = { ...tableEntry, entryVersion: '0.1-draft', packageVersion: '0.5.1', propsSchema: { type: 'object', properties: { title: { type: 'string' } } }, commands: [], View: Table, forms: tableForms, Body };
