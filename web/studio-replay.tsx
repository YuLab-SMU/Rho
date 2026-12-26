import { uiText } from './i18n/messages.js';
import { Fragment, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import type { BrowserClient } from '../src/browser.js';
import { visitSummary, recordedOutcome, type ReplayPart, type ReplayUse } from '../src/studio-replay.js';
import { FlowMessage, VisitLines, VisitCounts } from './studio-flow.js';
import { fileStacks } from '../src/shell-layout.js';
import { StackPicker } from './file-stack.js';
import { Snapshot } from './snapshot.js';
import { studioViewId } from './process-context.js';
import { clock } from './timeline-kinds.js';
import { Icon } from './icons.js';
import './studio-replay.css';

interface Replay {
  client: BrowserClient; projectId: string;
  at: number | null; nextMoment?: number; parts: ReplayPart[]; problem: string;
  jump?: { id: string; part?: string };
  pick: (id: string, part: string) => void; pause: () => void; close: () => void;
}
const stamp = (at: number) => <time dateTime={new Date(at).toISOString()}>{clock(at, true)}</time>;


function Detail({ use }: { use: ReplayUse }) {
  return <div className="visit-detail">
    {use.code && <pre className="visit-code">{use.code}</pre>}
    {use.output && <pre>{use.output}</pre>}
    {use.cut && <small>{uiText("Only part of the output was kept.")}</small>}
    {!use.output && !use.cut && <small>{use.status === 'running' ? uiText("Running at this point") : uiText("No output recorded")}</small>}
  </div>;
}

function RecordedStep({ use }: { use: ReplayUse }) {
  const [expanded, setExpanded] = useState(false);
  const id = useId();
  const status = recordedOutcome(use) === 'finished' ? '' : use.status;
  return <div className="visit-step">
    <button className="visit-open" aria-expanded={expanded} aria-controls={id} onClick={() => setExpanded(!expanded)}>
      {use.number != null ? <span className="visit-number">[{use.number}]</span> : <Icon name="prompt" size={13} />}
      <span className="visit-purpose">{use.title}{status && <small> · {status}</small>}</span>
      {stamp(use.at)}<Icon name="chevron" size={13} />
    </button>
    <div id={id} hidden={!expanded}>{expanded && <Detail use={use} />}</div>
  </div>;
}

function Visits({ uses, previous }: { uses: ReplayUse[]; previous?: ReplayUse }) {
  const [past, setPast] = useState<'above' | 'below' | null>(null);
  const toggle = useRef<HTMLButtonElement>(null), id = useId();
  const cells = uses[0]!.kind === 'cell';
  const title = cells ? uiText("Notebook") : uiText("Commands");
  const [open, expand] = useState(cells);
  const history = previous && past;
  const { lines, totals } = visitSummary(uses);
  const back = () => { setPast(null); toggle.current?.focus({ preventScroll: true }); };
  return <section className="visit-panel" aria-label={title} onBlur={e => {
    if (history && !e.currentTarget.contains(e.relatedTarget)) setPast(null);
  }} onKeyDown={e => {
    if (e.key === 'Escape' && history) { e.stopPropagation(); back(); }
  }}>
    <div className="visit-heading">
      <button className="visit-toggle" aria-expanded={open} aria-controls={id} onClick={() => { setPast(null); expand(!open); }}>
        <span className="visit-caption">
          <Icon name="chevron" size={13} /><strong>{title}</strong>
          <small>{cells ? uses.length + ' ' + uiText(uses.length === 1 ? "cell" : "cells") : uses.length}</small>
          <VisitCounts totals={totals} open={open} />
        </span>
        {!open && <VisitLines lines={lines} />}
      </button>
      {previous && open && <button ref={toggle} className="visit-previous" aria-controls={id + '-past'} aria-expanded={!!history}
        onClick={e => {
          const button = e.currentTarget.getBoundingClientRect();
          const box = e.currentTarget.closest('.visit-stream')!.getBoundingClientRect();
          setPast(past ? null : box.bottom - button.bottom < 325 && button.top - box.top > box.bottom - button.bottom ? 'above' : 'below');
        }}><Icon name="restore" size={14} />{history ? uiText("Back to this step") : uiText("Previous use")}</button>}
    </div>
    <div id={id} hidden={!open} className="visit-list">
      <div inert={!!history}>
        {open && uses.map(use => <RecordedStep key={use.key} use={use} />)}
      </div>
      {previous && <div className="visit-overlay" data-position={past} id={id + '-past'} hidden={!history} onClick={back}>
        {history && <aside tabIndex={-1} aria-label={uiText("Previous use")} onClick={e => e.stopPropagation()}>
          <div className="visit-earlier">{stamp(previous.at)} <span>{uiText("Read only")}</span></div>
          <strong>{previous.number != null && '[' + previous.number + '] '}{previous.title}</strong>
          <Detail use={previous} />
        </aside>}
      </div>}
    </div>
  </section>;
}

function Part({ part, pick, selected, preview, playing, latest }: {
  part: ReplayPart; pick: Replay['pick']; selected?: string; preview?: ReactNode; playing: boolean; latest: boolean;
}) {
  const cells = part.uses.filter(use => use.kind === 'cell');
  const commands = part.uses.filter(use => use.kind === 'command');
  const start = Math.min(part.uses[0]?.at ?? Infinity, part.files[0]?.at ?? Infinity);
  if (!Number.isFinite(start)) return null;
  const active = part.uses.some(use => use.status === 'running');
  const activity = active ? (playing ? 'running' : 'paused') : latest && playing ? 'advancing' : undefined;
  return <article className="flow-window visit" data-visit={part.key} data-activity={activity}>
    {stamp(start)}
    <div className="flow-card">
      {!!cells.length && <Visits uses={cells} previous={part.previousCell} />}
      {!!commands.length && <Visits uses={commands} previous={part.previousCommand} />}
      {fileStacks(part.files, file => file.path).map(({ items, suffix }) => {
        const current = items.find(f => f.path === selected);
        const file = current ?? items[0];
        const inspect = (path: string) => pick(studioViewId(path), part.key);
        return <div className="visit-files" key={items[0].path}>
          <Icon name="file" size={14} />
          <button type="button" className="text-button" title={file.path} onClick={() => inspect(file.path)}>
            {file.path.split('/').at(-1)}
          </button>
          {items.length > 1 && <StackPicker suffix={suffix} value={current?.path} pick={inspect}
            files={items.map(f => ({ id: f.path, label: clock(f.at, true) + ' · ' + f.path }))}/>}
          {stamp(file.at)}
        </div>;
      })}
      {preview}
    </div>
  </article>;
}

// Follow the newest entry, never the first occurrence of an editor. A manual
// file selection may look back. Previous use stays inside the same card.
export function StudioReplay({ client, projectId, at, nextMoment, parts, problem, pick, jump, close, pause }: Replay) {
  const list = useRef<HTMLDivElement>(null);
  const owner = jump && parts.findLast(part => (!jump.part || jump.part === part.key) &&
    part.files.some(f => studioViewId(f.path) === jump.id));
  const selected = owner?.files.find(f => studioViewId(f.path) === jump?.id);
  const position = useRef<{ at: number | null; size: number } | null>(null);
  const reading = useRef(false);
  const hold = () => { reading.current = true; pause(); };
  // The mode bar and the agent panel can finish opening after the first
  // paint. Keep the cursor visible until the person starts reading.
  useLayoutEffect(() => {
    const root = list.current!;
    const resize = new ResizeObserver(() => {
      if (!reading.current && root.scrollTop + root.clientHeight < root.scrollHeight - 1)
        root.scrollTop += followDistance(root);
    });
    resize.observe(root);
    return () => resize.disconnect();
  }, []);
  const latest = parts.at(-1);
  const playing = at !== null && nextMoment !== undefined;
  const arriving = playing && latest && !latest.uses.length && !latest.files.length;
  const size = parts.reduce((n, part) => n + part.uses.length + part.files.length, parts.length + (arriving || latest?.message?.answer ? 1 : 0));
  useLayoutEffect(() => {
    const root = list.current;
    if (!root) return;
    const picked = root.querySelector('.visit-inspect');
    const prior = position.current?.at ?? null;
    if (picked) reading.current = true;
    else if (position.current && at === prior && (reading.current || position.current.size === size)) return;
    else reading.current = false;
    position.current = { at, size };
    const backward = at !== null && prior !== null && at < prior;
    const delta = picked ? picked.getBoundingClientRect().top - root.getBoundingClientRect().top - 12
      : followDistance(root);
    if (!picked && !backward && delta <= 1) return;
    const instant = !picked && (prior === null || backward) || matchMedia('(prefers-reduced-motion: reduce)').matches;
    root.scrollBy({ top: delta, behavior: instant ? 'instant' : 'smooth' });
  }, [at, size, jump]);
  return <div className="studio-flow visit-stream" role="region" aria-label={uiText("Work by time")} ref={list}
    onWheel={hold} onTouchMove={hold} onPointerDown={hold} onKeyDownCapture={hold}>
    {parts.map(part => <Fragment key={part.key}>
      {part.message && <FlowMessage message={part.message} />}
      <Part part={part} pick={pick} playing={playing} latest={part === latest} selected={part === owner ? selected?.path : undefined}
        preview={part === owner && selected && <div className="visit-inspect">
          <div><strong>{selected.path}</strong>
            <button className="icon-button" aria-label={uiText("Close preview")} onClick={close}><Icon name="close" size={15} /></button>
          </div>
          {selected.version ? <>
            <small>{uiText("Last capture by this step ·")} {stamp(selected.version.at)}</small>
            <Snapshot key={selected.version.resource.version} client={client} projectId={projectId}
              resource={selected.version.resource} path={selected.path} />
          </> : <p role="status">{uiText("No version of this file was kept by this step.")}</p>}
        </div>} />
    </Fragment>)}
    {arriving && <div className="flow-window visit-next" data-activity="running">
      {stamp(nextMoment)}<span>{uiText("Next recorded step")}</span>
    </div>}
    {problem && <p role="status">{problem}</p>}
  </div>;
}

// A long reply starts at the conclusion. Following the bottom edge would
// land the reader at the last attachment, skipping the entire answer.
function followDistance(root: HTMLElement) {
  const answer = root.querySelector(':scope > [data-answer]:last-child');
  const bottom = root.scrollHeight - root.clientHeight - root.scrollTop;
  return answer ? Math.min(bottom, answer.getBoundingClientRect().top - root.getBoundingClientRect().top - 12) : bottom;
}
