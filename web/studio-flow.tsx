import { uiText } from './i18n/messages.js';
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { visitSummary, type ReplayUse } from '../src/studio-replay.js';
import type { StudioMessage } from '../src/studio-chapters.js';
import { studioIds, type StudioFile, type StudioRow, type StudioPlot } from '../src/studio-layout.js';
import { studioViewId } from './process-context.js';
import { MarkdownBlocks } from './markdown.js';
import { markdownBlocks } from '../src/agent-markdown.js';
import { StudioAnswer } from './studio-answer.js';
import { Sheets } from './file-stack.js';
import { Icon } from './icons.js';
import { tablePath } from './sources.js';
import { isStudioPanel, SelectedItems } from './studio-panel.js';
import { clock } from './timeline-kinds.js';
import { Slot, type TabRender } from './shell/regions.js';
import { CellPreview } from './studio-material.js';
import './studio-flow.css';

// Ordinary panes keep their real view ids, including two views of one file.
type Sheet = StudioFile & { viewId?: string };
export type FlowRow = Omit<StudioRow, 'files'> & { files: Sheet[]; position?: number };
const sheetId = (file: Sheet) => file.viewId ?? studioViewId(file.path);
interface WindowRow extends FlowRow {
  id: string; file?: Sheet; near: boolean; folded: boolean;
}
export interface Flow {
  messages: StudioMessage[];
  activity: { cell: ReplayUse[]; command: ReplayUse[] };
  busy?: string;
  working: boolean;
  opening: (file: StudioFile) => boolean;
  following: boolean;
  rows: WindowRow[];
  newest?: boolean;
  from?: number;
  to?: number;
  openInStudio?: (id: string) => void;
  previewPlot?: (plot: StudioPlot) => ReactNode;
  previewFile?: (file: StudioFile) => ReactNode;
  jump?: { id: string };
  available: Set<string>;
  status: (file: StudioFile) => string;
  observe: (keys: Set<string>) => void;
  fold: (key: string) => void;
  pick: (id: string) => void;
  pause: () => void;
}

// Keep one front sheet per stack. Leaving the row or receiving a newer
// batch never resets the sheet the person was reading.
export function useFlowRows(rows: FlowRow[], jump?: { id: string }) {
  const [near, observe] = useState<Set<string> | null>(null);
  const [folded, setFolded] = useState(() => new Set<string>());
  const [front, setFront] = useState(() => new Map<string, string>());
  const windows = useMemo((): WindowRow[] => rows.map((row, i) => {
    const active = jump && row.files.find(f => sheetId(f) === jump.id);
    const file = active ?? row.files.find(f => sheetId(f) === front.get(row.key)) ?? row.files[0];
    const id = file ? sheetId(file) : row.key;
    return { ...row, id, file, near: near?.has(row.key) ?? i < 2, folded: folded.has(row.key) };
  }), [rows, jump, front, near, folded]);
  const requested = jump && windows.find(row => row.id === jump.id);
  const fold = (key: string) => setFolded(prev => {
    const next = new Set(prev);
    if (next.has(key)) next.delete(key); else next.add(key);
    return next;
  });
  useLayoutEffect(() => {
    if (!requested) return;
    if (requested.folded) fold(requested.key);
    if (requested.file && requested.files.length > 1 && front.get(requested.key) !== requested.id) {
      setFront(new Map(front).set(requested.key, requested.id));
    }
  }, [jump, requested?.key, requested?.id]);
  return { rows: windows, observe, fold, jump };
}

type HeaderRef = (key: string) => (element: HTMLDivElement | null) => void;

// Scroll this list only. The surrounding workspace and the Agent panel
// have independent reading positions.
function reveal(list: HTMLElement, row: Element) {
  const rect = row.getBoundingClientRect(), box = list.getBoundingClientRect();
  if (rect.top >= box.top && rect.bottom <= box.bottom) return;
  const delta = rect.top < box.top || rect.height > box.height ? rect.top - box.top - 10 : rect.bottom - box.bottom + 10;
  list.scrollBy({ top: delta, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'instant' : 'smooth' });
}

export function StudioFlow({ flow, render, headerRef }: { flow: Flow; render: TabRender; headerRef: HeaderRef }) {
  const root = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => { if (root.current) root.current.scrollTop = 0; }, [flow.newest, flow.from, flow.to]);
  const keys = JSON.stringify(flow.rows.map(row => row.key));
  // Observe the windows, not the files inside them. A large stack costs
  // one view; distant rows need no document reads or disk captures.
  useEffect(() => {
    const element = root.current!;
    const near = new Set<string>();
    const observer = new IntersectionObserver(entries => {
      for (const entry of entries) {
        const key = (entry.target as HTMLElement).dataset.row!;
        if (entry.isIntersecting) near.add(key); else near.delete(key);
      }
      flow.observe(new Set(near));
    }, { root: element, rootMargin: '100px 0px' });
    for (const row of element.querySelectorAll(':scope > [data-row]')) observer.observe(row);
    return () => observer.disconnect();
  }, [keys, flow.observe]);
  const target = flow.jump && flow.rows.find(row => row.id === flow.jump!.id);
  useLayoutEffect(() => {
    if (!target || target.folded) return;
    const list = root.current!;
    const row = Array.from(list.children).find(el => (el as HTMLElement).dataset.row === target.key);
    if (!row) return;
    reveal(list, row);
  }, [flow.jump, target?.key, target?.folded]);
  const latest = flow.messages.at(-1);
  const lastKey = latest && flow.rows.every(row => row.first <= latest.at) ? latest.key : undefined;
  useLayoutEffect(() => {
    const list = root.current, last = flow.newest ? list?.firstElementChild : list?.lastElementChild;
    if (flow.following && lastKey && list && last?.matches('.flow-message')) reveal(list, last);
  }, [flow.following, flow.newest, lastKey, latest?.answer]);
  const entries = [...flow.rows, ...flow.messages].sort((a, b) =>
    (flow.newest ? -1 : 1) * (('at' in a ? a.at : a.first) - ('at' in b ? b.at : b.first)) || Number('at' in b) - Number('at' in a));
  return <div ref={root} className="studio-flow" role="region" aria-label={uiText("Windows by first appearance")}
    onWheel={flow.pause} onTouchMove={flow.pause} onPointerDown={flow.pause} onKeyDownCapture={flow.pause}>
    {entries.map(row => 'at' in row
      ? <FlowMessage key={'message:' + row.key} message={row} working={flow.working && lastKey === row.key && !flow.busy} />
      : <WindowCard key={row.key} {...{ row, flow, render, headerRef }} />)}
  </div>;
}

export function FlowMessage({ message, working }: { message: StudioMessage; working?: boolean }) {
  const [open, setOpen] = useState(false);
  const blocks = useMemo(() => message.answer ? [] : markdownBlocks(message.text), [message.text, message.answer]);
  const long = message.text.length > 240 || blocks.length > 4;
  return <article className="flow-message" data-answer={message.answer} data-activity={working ? 'running' : undefined} data-prompt={message.prompt || undefined}>
    <time dateTime={new Date(message.at).toISOString()}>{clock(message.at, true)}</time>
    {message.answer ? <StudioAnswer message={message}/> : <div className="flow-words">
      <strong>{message.author === 'You' ? uiText("You") : message.author}</strong>
      <div className={long && !open ? 'flow-excerpt' : undefined}><MarkdownBlocks blocks={blocks}/></div>
      {long && <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? uiText("Less") : uiText("More")}</button>}
    </div>}
    {message.selection && <SelectedItems selection={message.selection} />}
  </article>;
}

type Summary = ReturnType<typeof visitSummary>;
export function VisitCounts({ totals, open }: { totals: Summary['totals']; open: boolean }) {
  return <span className="visit-counts">
    {Object.entries(totals).map(([state, n]) => n > 0 && (state !== 'finished' || !open) &&
      <span key={state} data-outcome={state}>{n} {state}</span>)}
  </span>;
}

export function VisitLines({ lines }: { lines: Summary['lines'] }) {
  return <>{lines.map(({ use, title, count, outcome }) =>
    <span key={use.key} className="visit-brief" data-outcome={outcome}>
      <Icon name={use.kind === 'cell' ? 'code' : use.code ? 'prompt' : 'tool'} size={14} />
      <span title={use.title}>{title}</span>
      {count > 1 && <small>×{count}</small>}
      {outcome !== 'finished' && outcome !== 'running' && <small>{use.status || outcome}</small>}
      <time dateTime={new Date(use.at).toISOString()}>{clock(use.at, true)}</time>
    </span>)}</>;
}

function WindowCard({ row, flow, render, headerRef }: { row: WindowRow; flow: Flow; render: TabRender; headerRef: HeaderRef }) {
  const [list, setList] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLElement>(null);
  useLayoutEffect(() => {
    const row = card.current;
    if (!list || !row?.parentElement) return;
    const files = row.querySelector('.flow-files'), current = files?.querySelector('[aria-pressed=true]');
    if (files && current) {
      const child = current.getBoundingClientRect(), box = files.getBoundingClientRect();
      files.scrollTop += child.top + child.height / 2 - box.top - box.height / 2;
    }
    reveal(row.parentElement, row);
  }, [list]);
  const base = useId(), ready = flow.available.has(row.id);
  const count = row.files.length, stack = count > 1;
  const index = row.file ? row.files.indexOf(row.file) : 0;
  const panel = !!row.file && isStudioPanel(row.file.path);
  const uses = row.file || row.plot || row.cell ? undefined : row.id === studioIds.console ? flow.activity.command : flow.activity.cell;
  const brief = row.folded && uses?.length ? visitSummary(uses) : undefined;
  const opening = row.near && !row.folded && !ready && row.file && flow.opening(row.file);
  const busy = opening || flow.busy === row.id || (flow.working && uses?.some(u => u.status === 'running'));
  const title = row.cell ? (row.cell.language === 'python' ? 'Python' : 'R') + (" " + uiText("· Cell") + " ") + row.cell.number
    : row.plot?.label ?? row.file?.title ?? (row.id === studioIds.console ? uiText("Commands") : uiText("Notebook"));
  const material = row.cell ? 'cell' : row.file?.access ? tablePath(row.file.path) ? 'table' : 'script' : null;
  const pick = (file: Sheet) => {
    if (list) button.current?.focus({ preventScroll: true });
    setList(false);
    flow.pick(sheetId(file));
  };
  return <section ref={card} className="flow-window" data-row={row.key} data-stack={stack || undefined}
    data-current={flow.jump?.id === row.id || undefined} data-activity={busy ? 'running' : undefined} aria-label={title}>
    {row.position ? <span className="flow-position">{String(row.position).padStart(2, '0')}</span>
      : <time dateTime={new Date(row.first).toISOString()} title={new Date(row.first).toLocaleString()}>{clock(row.first, true)}</time>}
    <div className="flow-card">
      <div className="flow-heading">
        <button className="flow-title" aria-expanded={!row.folded} aria-controls={base}
          title={row.file?.path ?? title} onClick={() => { setList(false); flow.fold(row.key); }}>
          <Icon name="chevron" size={13} />
          <span id={base + '-name'}>{row.plot || material ? <>
            <Icon name={row.plot ? 'chart' : material === 'table' ? 'table' : 'code'} size={15}/>
            <span className="flow-plot-label">{title}</span>
          </> : ready ? render.title(row.id) : title}</span>
        </button>
        {brief && <VisitCounts totals={brief.totals} open={false} />}
        {panel && <span className="flow-interactive"><Icon name="layout" size={13}/>{uiText("Interactive")}</span>}
        {panel && ready && <div className="shell-header-slot" ref={headerRef('time:' + row.id)} />}
        {stack && <div className="flow-stack">
          <button ref={button} aria-expanded={list} aria-controls={list ? base + '-files' : undefined} onClick={() => setList(!list)}>
            <Sheets/>
            {count} {row.suffix.toUpperCase()} {uiText("files")}
          </button>
          <button aria-label={uiText("Previous file in stack")} disabled={!index} onClick={() => pick(row.files[index - 1]!)}><Icon name="back" size={14}/></button>
          <span>{index + 1} / {count}</span>
          <button aria-label={uiText("Next file in stack")} disabled={index + 1 === count} onClick={() => pick(row.files[index + 1]!)}><Icon name="chevron" size={14}/></button>
        </div>}
        {flow.openInStudio && <button className="flow-open-studio" type="button" title={uiText("Open in Studio")}
          aria-label={(uiText("Open") + " ") + title + (" " + uiText("in Studio"))} onClick={() => flow.openInStudio?.(row.id)}>
          <Icon name="layout" size={14}/><span>{uiText("Open in Studio")}</span>
        </button>}
      </div>
      {brief && <div className="flow-brief"><VisitLines lines={brief.lines} /></div>}
      {stack && list && <div id={base + '-files'} className="flow-files" onKeyDown={e => {
        if (e.key === 'Escape') { setList(false); button.current?.focus(); }
      }}>
        {row.files.map(file => <button key={sheetId(file)} title={file.path} aria-pressed={file === row.file}
          onClick={() => pick(file)}>{file.title}</button>)}
      </div>}
      {material ? <div className="flow-material" id={base} hidden={row.folded}>
        <button type="button" title={uiText("Open in Studio")} aria-label={(uiText("Open") + " ") + material + (" " + uiText("in Studio ·") + " ") + (row.file?.path ?? title)}
          onClick={() => flow.openInStudio?.(row.id)}>
          {!row.folded && (row.cell ? <CellPreview cell={row.cell}/>
            : row.near && row.file ? flow.previewFile?.(row.file) : <span className="flow-status">{uiText("Reading preview…")}</span>)}
        </button>
      </div> : row.plot ? <div className="flow-plot" id={base} hidden={row.folded}>
        <button type="button" title={uiText("Open plot in Studio")} aria-label={(uiText("Open plot in Studio ·") + " ") + title}
          onClick={() => flow.openInStudio?.(row.id)}
          style={{ aspectRatio: row.plot.width && row.plot.height ? row.plot.width + '/' + row.plot.height : '4/3' }}>
          {row.near && !row.folded && flow.previewPlot?.(row.plot)}
        </button>
      </div> : <div className="flow-body" id={base} hidden={row.folded} data-kind={panel ? 'panel' : row.file && tablePath(row.file.path) ? 'table' : row.suffix === 'json' ? 'json' : row.file?.role ?? row.id}>
        {ready && !row.folded ? <>
          {!panel && <div className="shell-header-slot" ref={headerRef('time:' + row.id)} />}
          <Slot role="group" key={row.id} container={render.container(row.id)} id={base + '-panel'} labelledBy={base + '-name'} />
        </> : row.near && row.file && !row.folded && <span className="flow-status" role="status">{flow.status(row.file)}</span>}
      </div>}
    </div>
  </section>;
}
