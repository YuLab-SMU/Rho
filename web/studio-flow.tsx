import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { StudioMessage } from '../src/studio-chapters.js';
import { studioIds, type StudioFile, type StudioRow } from '../src/studio-layout.js';
import { studioViewId } from './process-context.js';
import { inlineNodes } from './markdown.js';
import { inlineMarkdown } from '../src/agent-markdown.js';
import { Icon } from './icons.js';
import { tablePath } from './sources.js';
import { isStudioPanel, SelectedItems } from './studio-panel.js';
import { clock } from './timeline-kinds.js';
import { Slot, type TabRender } from './shell/regions.js';
import './studio-flow.css';

interface WindowRow extends StudioRow {
  id: string; file?: StudioFile; near: boolean; folded: boolean;
}
export interface Flow {
  messages: StudioMessage[];
  following: boolean;
  rows: WindowRow[];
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
export function useFlowRows(rows: StudioRow[], jump?: { id: string }) {
  const [near, observe] = useState<Set<string> | null>(null);
  const [folded, setFolded] = useState(() => new Set<string>());
  const [front, setFront] = useState(() => new Map<string, string>());
  const windows = useMemo((): WindowRow[] => rows.map((row, i) => {
    const active = jump && row.files.find(f => studioViewId(f.path) === jump.id);
    const file = active ?? row.files.find(f => f.path === front.get(row.key)) ?? row.files[0];
    const id = file ? studioViewId(file.path) : row.key;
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
    if (requested.file && requested.files.length > 1 && front.get(requested.key) !== requested.file.path) {
      setFront(new Map(front).set(requested.key, requested.file.path));
    }
  }, [jump, requested?.key, requested?.file?.path]);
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
  const lastKey = latest && latest.at >= (flow.rows.at(-1)?.first ?? 0) ? latest.key : undefined;
  useLayoutEffect(() => {
    const list = root.current, last = list?.lastElementChild;
    if (flow.following && lastKey && list && last?.matches('.flow-message')) reveal(list, last);
  }, [flow.following, lastKey]);
  const entries = [...flow.rows, ...flow.messages].sort((a, b) =>
    ('at' in a ? a.at : a.first) - ('at' in b ? b.at : b.first) || Number('at' in b) - Number('at' in a));
  return <div ref={root} className="studio-flow" role="region" aria-label="Windows by first appearance"
    onWheel={flow.pause} onTouchMove={flow.pause} onPointerDown={flow.pause} onKeyDownCapture={flow.pause}>
    {entries.map(row => 'at' in row
      ? <FlowMessage key={'message:' + row.key} message={row} />
      : <WindowCard key={row.key} {...{ row, flow, render, headerRef }} />)}
  </div>;
}

export function FlowMessage({ message }: { message: StudioMessage }) {
  const [open, setOpen] = useState(false);
  const words = Array.from(message.text.slice(0, 482));
  const long = words.length > 240;
  return <article className="flow-message" data-prompt={message.prompt || undefined}>
    <time dateTime={new Date(message.at).toISOString()}>{clock(message.at, true)}</time>
    <p><strong>{message.author}</strong>{inlineNodes(inlineMarkdown(open || !long ? message.text : words.slice(0, 240).join('') + '…'))}
      {long && <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? 'Less' : 'More'}</button>}
    </p>
    {message.selection && <SelectedItems selection={message.selection} />}
  </article>;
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
  const title = row.file?.title ?? (row.id === studioIds.console ? 'Commands' : 'Notebook');
  const pick = (file: StudioFile) => {
    if (list) button.current?.focus({ preventScroll: true });
    setList(false);
    flow.pick(studioViewId(file.path));
  };
  return <section ref={card} className="flow-window" data-row={row.key} data-stack={stack || undefined}
    data-current={flow.jump?.id === row.id || undefined} aria-label={title}>
    <time dateTime={new Date(row.first).toISOString()} title={new Date(row.first).toLocaleString()}>{clock(row.first, true)}</time>
    <div className="flow-card">
      <div className="flow-heading">
        <button className="flow-title" aria-expanded={!row.folded} aria-controls={base}
          title={row.file?.path ?? title} onClick={() => { setList(false); flow.fold(row.key); }}>
          <Icon name="chevron" size={13} />
          <span id={base + '-name'}>{ready ? render.title(row.id) : title}</span>
        </button>
        {panel && <span className="flow-interactive"><Icon name="layout" size={13}/>Interactive</span>}
        {panel && ready && <div className="shell-header-slot" ref={headerRef('time:' + row.id)} />}
        {stack && <div className="flow-stack">
          <button ref={button} aria-expanded={list} aria-controls={list ? base + '-files' : undefined} onClick={() => setList(!list)}>
            <svg aria-hidden="true" width="15" height="15" viewBox="0 0 20 20" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
              <path d="m2 6 8-4 8 4-8 4zM2 10l8 4 8-4M2 14l8 4 8-4"/>
            </svg>
            {count} {row.suffix.toUpperCase()} files
          </button>
          <button aria-label="Previous file in stack" disabled={!index} onClick={() => pick(row.files[index - 1]!)}><Icon name="back" size={14}/></button>
          <span>{index + 1} / {count}</span>
          <button aria-label="Next file in stack" disabled={index + 1 === count} onClick={() => pick(row.files[index + 1]!)}><Icon name="chevron" size={14}/></button>
        </div>}
      </div>
      {stack && list && <div id={base + '-files'} className="flow-files" onKeyDown={e => {
        if (e.key === 'Escape') { setList(false); button.current?.focus(); }
      }}>
        {row.files.map(file => <button key={file.path} title={file.path} aria-pressed={file === row.file}
          onClick={() => pick(file)}>{file.title}</button>)}
      </div>}
      <div className="flow-body" id={base} hidden={row.folded} data-kind={panel ? 'panel' : row.file && tablePath(row.file.path) ? 'table' : row.suffix === 'json' ? 'json' : row.file?.role ?? row.id}>
        {ready && !row.folded ? <>
          {!panel && <div className="shell-header-slot" ref={headerRef('time:' + row.id)} />}
          <Slot role="group" key={row.id} container={render.container(row.id)} id={base + '-panel'} labelledBy={base + '-name'} />
        </> : row.near && row.file && !row.folded && <span className="flow-status" role="status">{flow.status(row.file)}</span>}
      </div>
    </div>
  </section>;
}
