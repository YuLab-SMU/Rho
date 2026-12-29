import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { fileSessions, type FileEvent, type SessionFile } from '../src/graph/file-sessions.js';
import type { Touch, WorkLayers } from '../src/work-layers.js';
import { Icon } from './icons.js';
import { uiText } from './i18n/messages.js';
import { clock } from './timeline-kinds.js';
import { dayOf, fileIcon, outcomes, fileAction, touchLabel, plural } from './graph-text.js';
import { kindOf } from './sources.js';
import './graph-connections.css';

const linkKind = (t: Touch) => t.basis === 'named' || t.verb === 'named' ? 'named'
  : t.basis === 'observed' ? 'observed' : 'reported';


export function ConnectionsButton({ layers, path, onReveal }: {
  layers: WorkLayers; path?: string; onReveal: (id: string) => void;
}) {
  const [show, setShow] = useState(false);
  const count = useMemo(() => {
    if (!path) return layers.touches.some(t => layers.nodes.get(t.work)?.conversationId) ? 1 : 0;
    const ids = new Set<string>();
    for (const t of layers.touches) {
      if (t.path !== path) continue;
      const id = layers.nodes.get(t.work)?.conversationId;
      if (id) ids.add(id);
    }
    return ids.size;
  }, [layers, path]);
  const files = useMemo(() => show ? fileSessions(layers) : [], [show, layers]);
  if (!count && !show) return null;
  return <>
    <button type="button" className={path ? 'fc-file-link' : 'small-button graph-connections-btn'}
      aria-haspopup="dialog" title={uiText("See which sessions refer to the same file")} onClick={() => setShow(true)}>
      <Icon name="graph" size={14} />
      {path ? uiText("File map") + " · " + plural(count, "session") : uiText("File map")}
    </button>
    {show && createPortal(<FileMap files={files} initial={path ?? files[0]?.path ?? ''}
      onClose={() => setShow(false)} onReveal={onReveal} />, document.body)}
  </>;
}

function FileMap({ files, initial, onClose, onReveal }: {
  files: SessionFile[]; initial: string; onClose: () => void; onReveal: (id: string) => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [path, setPath] = useState(initial);
  const file = files.find(f => f.path === path);
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  function close() {
    dialog.current?.close();
    onClose();
  }

  return <dialog className="fc-dialog" ref={dialog} aria-labelledby="fc-title"
    onKeyDown={e => e.stopPropagation()} onCancel={e => { e.preventDefault(); close(); }}>
    <header>
      <h2 id="fc-title"><Icon name="graph" size={19} />{uiText("File map")}</h2>
      <select aria-label={uiText("Choose a file to trace")} value={path} onChange={e => setPath(e.target.value)}>
        {!file && <option value={path} disabled>{path}</option>}
        {files.map(f => <option key={f.path} value={f.path}>{f.path} · {plural(f.sessions.length, 'session')}</option>)}
      </select>
      <button type="button" aria-label={uiText("Close")} className="icon-button" onClick={close}><Icon name="close" size={17} /></button>
    </header>
    {file ? <FileTrace key={path} file={file} reveal={id => { close(); onReveal(id); }} />
      : <p role="status">{uiText("No records remain for this path. Choose another file.")}</p>}
  </dialog>;
}

// At most four labels around the file at once. The log stays complete and
// stepping to a different session brings its group into the same frame.
const places = [
  [], [[50, 18]], [[22, 23], [78, 77]], [[50, 16], [78, 78], [22, 78]],
  [[22, 19], [78, 19], [78, 81], [22, 81]],
];

function FileTrace({ file, reveal }: { file: SessionFile; reveal: (id: string) => void }) {
  const { sessions, events, path } = file;
  const [chosen, setChosen] = useState(() => events[0].key);
  const [playing, setPlaying] = useState(false);
  const [issues, setIssues] = useState(false);
  const log = useRef<HTMLOListElement>(null);
  const index = events.findIndex(e => e.key === chosen);
  const current = events[index];
  const ordinal = useMemo(() => new Map(sessions.map((s, i) => [s, i])), [sessions]);
  const active = current ? ordinal.get(current.session)! : 0;
  const offset = Math.floor(active / 4) * 4;
  const group = sessions.slice(offset, offset + 4);
  const issueList = useMemo(() => sessions.flatMap(s => s.issues.map(step => ({ s, step }))).sort((a, b) => a.step.end - b.step.end), [sessions]);
  const showIssues = issues && issueList.length > 0;
  const last = events.length - 1;
  function pick(e: FileEvent) {
    setPlaying(false);
    setIssues(false);
    setChosen(e.key);
  }
  // Retain the event identity when a live projection appends or reorders records.
  const next = index < 0 || index === last ? null : events[index + 1].key;
  useEffect(() => {
    if (!playing) return;
    if (!next) { setPlaying(false); return; }
    const t = setTimeout(() => setChosen(next), 1550);
    return () => clearTimeout(t);
  }, [playing, next]);
  useLayoutEffect(() => {
    const row = log.current?.querySelector<HTMLElement>('[aria-current=true]');
    row?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [index, showIssues]);
  const basename = path.slice(path.lastIndexOf('/') + 1);
  const directory = path.slice(0, path.lastIndexOf('/') + 1);
  return <>
    <div className="fc-content">
      <section className="fc-network" aria-label={uiText("Sessions linked to this path")}>
        <div className="fc-summary">
          <strong>{plural(sessions.length, 'session')} · {plural(events.length, 'record')}</strong>
          {sessions.length > 4 && <span className="fc-pager">
            <button className="icon-button" disabled={!offset} aria-label={uiText("Previous sessions")}
              onClick={() => pick(events.find(e => e.session === sessions[offset - 4])!)}><Icon name="back" size={13} /></button>
            {offset + 1}–{offset + group.length} / {sessions.length}
            <button className="icon-button" disabled={offset + 4 >= sessions.length} aria-label={uiText("Next sessions")}
              onClick={() => pick(events.find(e => e.session === sessions[offset + 4])!)}><Icon name="chevron" size={13} /></button>
          </span>}
        </div>
        <div className="fc-plot">
          <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
            {group.map((s, i) => {
              const [x, y] = places[group.length][i];
              const d = `M 50 50 Q ${(50 + x) / 2 + (50 - y) * 0.25} ${(50 + y) / 2 + (x - 50) * 0.25} ${x} ${y}`;
              const hot = !showIssues && current?.session === s;
              const record = hot ? current : events.find(e => e.session === s)!;
              return <g key={s.id} data-kind={linkKind(record.touch)} className={hot ? 'active' : ''}>
                <path d={d} vectorEffect="non-scaling-stroke" />
                {hot && <path key={chosen} d={d} className="fc-pulse" vectorEffect="non-scaling-stroke" />}
              </g>;
            })}
          </svg>
          <div className="fc-hub" title={path}>
            <Icon name={fileIcon(kindOf(path))} size={22} />
            <strong>{basename}</strong>
            {directory && <span>{directory}</span>}
          </div>
          {group.map((s, i) => {
            const [x, y] = places[group.length][i];
            const records = events.filter(e => e.session === s);
            const hot = !showIssues && current?.session === s;

            return <button key={s.id} className="fc-node" type="button" aria-pressed={hot}
              title={s.title} onClick={() => pick(records[0])} style={{ left: x + '%', top: y + '%' }}>
              <span><b>{String(offset + i + 1).padStart(2, '0')}</b>{s.agent || uiText("Session")}{s.running && <i aria-label={uiText("Working")}/>}</span>
              <strong>{s.title}</strong>
              <small>{records.length === 1 ? fileAction(records[0].touch.verb) : plural(records.length, 'record')}</small>
            </button>;
          })}
        </div>
        <div className="fc-key">
          <span><i/>{uiText("Observed")}</span><span><i className="named"/>{uiText("Mentioned")}</span>
          <span><i className="reported"/>{uiText("Reported or declared")}</span>
        </div>
      </section>
      <section className="fc-ledger">
        <div className="fc-switch">
          <button type="button" aria-pressed={!showIssues} onClick={() => setIssues(false)}>{uiText("File records")} · {events.length}</button>
          {issueList.length > 0 && <button type="button" aria-pressed={showIssues} onClick={() => { setIssues(true); setPlaying(false); }}>
            {uiText("Session issues")} · {issueList.length}</button>}
        </div>
        {showIssues ? <>
          <p>{uiText("These steps belong to the sessions shown. They may concern other files.")}</p>
          <ol>{issueList.map(({s,step}) => <li key={step.id}>
            <button className="fc-issue" type="button" onClick={() => reveal(step.id)}>
              <span><time>{clock(step.end,true)}</time> {outcomes[step.outcome ?? ''] ?? uiText("Failed")} · {step.record?.tool ?? step.title}</span>
              <small>{String(ordinal.get(s)! + 1).padStart(2, '0')} · {s.title}</small><Icon name="chevron" size={14} />
            </button>
          </li>)}</ol>
        </> : <>
          <p>{uiText("A path in a command does not prove a read. Changes on disk do not identify the writer.")}</p>
          <ol ref={log}>
            {events.map((e,i) => <li key={e.key}>
              <button type="button" className="fc-event" aria-current={index === i} onClick={() => pick(e)}>
                <b>{String(ordinal.get(e.session)! + 1).padStart(2, '0')}</b>
                <strong>{fileAction(e.touch.verb)}</strong>
                <time title={dayOf(e.touch.at)}>{clock(e.touch.at,true)}</time>
                <small>{e.session.title}</small>
              </button>
            </li>)}
          </ol>
        </>}
      </section>
    </div>
    <footer className={showIssues ? "fc-issues-open" : undefined}>
      <div className="fc-transport">
        <button type="button" className="icon-button" aria-label={uiText("Previous record")} disabled={index <= 0} onClick={() => pick(events[index - 1])}>
          <Icon name="back" size={15} /></button>
        <button type="button" className="icon-button fc-play" aria-label={playing ? uiText("Pause") : uiText("Play file records")} disabled={!last}
          onClick={() => {
            setIssues(false);
            if (!playing && (index === last || index < 0)) setChosen(events[0].key);
            setPlaying(!playing);
          }}><Icon name={playing ? 'pause' : 'run'} size={16} /></button>
        <button type="button" className="icon-button" aria-label={uiText("Next record")} disabled={index === last} onClick={() => pick(events[index + 1])}>
          <Icon name="chevron" size={15} /></button>
        <span>{index + 1} / {events.length}</span>
      </div>
      {current ? <>
        <div className="fc-caption" aria-live="polite">
          <strong>{dayOf(current.touch.at)} · {clock(current.touch.at,true)}　{current.session.title}</strong>
          <span>{touchLabel(current.touch)} · {current.node.title}</span>
        </div>
        <button type="button" className="small-button" onClick={() => reveal(current.node.id)}>{uiText("Locate source record")}<Icon name="chevron" size={14} /></button>
      </> : <span>{uiText("Record unavailable. Select another entry.")}</span>}
      {showIssues && <button type="button" className="small-button fc-back" onClick={() => setIssues(false)}>
        <Icon name="back" size={14} />{uiText("Back to file records")}
      </button>}
    </footer>
  </>;
}
