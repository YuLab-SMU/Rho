import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { fileSessions, groupMarkers, sessionTimeline, type FileEvent, type SessionFile } from '../src/graph/file-sessions.js';
import type { Touch, WorkLayers, WorkNode } from '../src/work-layers.js';
import { Icon } from './icons.js';
import { uiText } from './i18n/messages.js';
import { clock } from './timeline-kinds.js';
import { dayOf, fileIcon, outcomes, fileAction, touchLabel, plural, stepName } from './graph-text.js';
import { kindOf } from './sources.js';
import './graph-connections.css';

const linkKind = (t: Touch) => t.basis === 'named' || t.verb === 'named' ? 'named'
  : t.basis === 'observed' ? 'observed' : 'reported';
const issue = (node: WorkNode) => node.level === 'step' && node.failed > 0;
const result = (node: WorkNode) => outcomes[node.outcome ?? ''] ?? (issue(node) ? uiText("Failed") : '');
const preview = (node: WorkNode) => {
  const output = issue(node) && node.record?.output?.text;
  return (output && output.trim().split('\n', 1)[0]) || stepName(node);
};
const timestamp = (at: number) => <time title={dayOf(at) + ' · ' + clock(at, true) + '.' + String(new Date(at).getMilliseconds()).padStart(3, '0')}>
  {clock(at, true)}<span>.{String(new Date(at).getMilliseconds()).padStart(3, '0')}</span>
</time>;
const number = (index: number) => String(index + 1).padStart(2, '0');

const OpenMap = createContext<(button: HTMLButtonElement, path?: string) => void>(() => {});

// Both entry points share a bookmark scoped to the graph grant. Keep the
// canvas mounted at its original size and zoom while inspecting the file.
export function FileMapHost({ children, layers, onReveal }: {
  children: ReactNode; layers: WorkLayers; onReveal: (id: string) => void;
}) {
  const [show, setShow] = useState(false);
  const [path, setPath] = useState<string>();
  const [chosen, setChosen] = useState<string>();
  const opener = useRef<HTMLButtonElement>(null);
  const back = useRef<HTMLButtonElement>(null);
  const files = useMemo(() => show ? fileSessions(layers) : [], [show, layers]);
  const file = path === undefined ? files[0] : files.find(f => f.path === path);
  useLayoutEffect(() => {
    if (file && path === undefined) setPath(file.path);
  }, [file, path]);
  useLayoutEffect(() => {
    if (show) back.current?.focus({ preventScroll: true });
    else if (opener.current) {
      opener.current.focus({ preventScroll: true });
      opener.current = null;
    }
  }, [show]);

  function select(next?: string) {
    if (next !== path) setChosen(undefined);
    setPath(next);
  }
  function close() { setShow(false); }
  return <OpenMap.Provider value={(button, initial) => {
    opener.current = button;
    if (initial) select(initial);
    setShow(true);
  }}>
    <div className="fc-base" inert={show}>{children}</div>
    {show && <section className="fc-dialog" aria-labelledby="fc-title" onKeyDown={e => {
      if (e.key === 'Escape' && !e.nativeEvent.isComposing) { e.stopPropagation(); close(); }
    }}>
      <header>
        <button ref={back} type="button" className="fc-return" onClick={close}>
          <Icon name="back" size={16} /><span id="fc-title">{uiText("File map")}</span>
        </button>
        <select aria-label={uiText("Choose a file to trace")} title={file?.path} value={file?.path ?? path ?? ''} onChange={e => select(e.target.value)}>
          {!file && <option value={path} disabled>{path}</option>}
          {files.map(f => <option key={f.path} value={f.path}>{f.path} · {plural(f.sessions.length, 'session')}</option>)}
        </select>
        <button type="button" aria-label={uiText("Close")} className="icon-button" onClick={close}><Icon name="close" size={16} /></button>
      </header>
      {file ? <FileTrace key={file.path} file={file} chosen={chosen} setChosen={setChosen} reveal={id => { close(); onReveal(id); }} />
        : <p role="status">{uiText("No records remain for this path. Choose another file.")}</p>}
    </section>}
  </OpenMap.Provider>;
}

export function ConnectionsButton({ layers, path }: { layers: WorkLayers; path?: string }) {
  const open = useContext(OpenMap);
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
  if (!count) return null;
  return <button type="button" className={path ? 'fc-file-link' : 'small-button graph-connections-btn'}
    title={uiText("See which sessions refer to the same file")} onClick={e => open(e.currentTarget, path)}>
    <Icon name="graph" size={14} />
    {path ? uiText("File map") + " · " + plural(count, "session") : uiText("File map")}
  </button>;
}

function SessionLanes({ file, current, pick }: {
  file: SessionFile; current?: FileEvent; pick: (event: FileEvent) => void;
}) {
  const { rows, start, end } = useMemo(() => sessionTimeline(file), [file]);
  const [links, setLinks] = useState(false);
  const plot = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useLayoutEffect(() => {
    const track = plot.current?.querySelector<HTMLElement>('.fc-track');
    if (!track) return;
    const measure = () => setWidth(track.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(track);
    return () => observer.disconnect();
  }, [links, rows[0]?.session.id]);
  useLayoutEffect(() => {
    plot.current?.querySelector('[aria-pressed=true]')?.scrollIntoView({ block: 'nearest' });
  }, [current?.session.id, links]);
  const position = (at: number) => (at - start) / (end - start || 1) * 100 + '%';
  const label = (t: number) => dayOf(start) === dayOf(end) ? clock(t, true) : dayOf(t) + ' ' + clock(t, true);
  const narrow = width < 565;
  const markers = useMemo(() => rows.map(({ records }) => {
    // Keep disk observations on a second baseline when space permits.
    const disk = (e: FileEvent) => linkKind(e.touch) === 'observed' && !issue(e.node);
    const bands = narrow ? [records] : [records.filter(e => !disk(e)), records.filter(disk)];
    const gap = (end - start || 1) * (narrow ? 26 : 12) / Math.max(width, 1);
    return bands.flatMap((band, i) => groupMarkers(band, gap).map(group => ({ group, observed: i === 1 })));
  }), [rows, narrow, start, end, width]);
  const grouped = markers.some(items => items.some(m => m.group.length > 1));
  function marks(row: number) {
    return markers[row].map(({ group, observed }) => {
      const first = group[0], problem = group.find(e => issue(e.node));
      const index = current ? group.indexOf(current) : -1;
      const next = index >= 0 ? group[(index + 1) % group.length] : problem ?? first;
      const text = [group.length > 1 && uiText("{0} records. Select again to cycle.", group.length),
        label(next.at), fileAction(next.touch.verb), result(next.node), preview(next.node)].filter(Boolean).join(' · ');
      return <button type="button" key={first.key} className="fc-mark" tabIndex={-1} data-issue={!!problem}
        data-observation={observed} style={{ left: position(first.at) }}
        aria-current={index >= 0} title={text} aria-label={text} onClick={() => pick(next)}>
        {group.length > 1 ? <i className="grouped">{group.length}</i> : <i className={problem ? 'problem' : linkKind(first.touch)} />}
      </button>;
    });
  }
  return <section className="fc-network" aria-label={uiText("Sessions linked to this path")}>
    <div className="fc-summary">
      <div className="fc-view">
        <button type="button" aria-pressed={!links} onClick={() => setLinks(false)}>{uiText("Timeline")}</button>
        <button type="button" aria-pressed={links} onClick={() => setLinks(true)}>{uiText("Connections")}</button>
      </div>
      <div className={links ? "fc-key edges" : "fc-key"}>
        {!links && grouped && <span>{uiText("Tap a count to cycle. Red includes issues.")}</span>}
        {!links && !grouped && <span><i className="duration"/>{uiText("Turn")}</span>}
        {(links || !grouped) && <><span><i className="named"/>{uiText("Mentioned")}</span>
        <span><i className="observed"/>{uiText("Observed")}</span>
        {file.events.some(e => linkKind(e.touch) === 'reported') && <span><i className="reported"/>{uiText("Reported or declared")}</span>}</>}
        {!links && !grouped && file.events.some(e => issue(e.node)) && <span><i className="problem"/>{uiText("Step issue")}</span>}
      </div>
    </div>
    <div className={'fc-plot' + (links ? ' fc-links' : '')} ref={plot}>
      {links ? <div className="fc-hub" title={file.path}>
        <Icon name={fileIcon(kindOf(file.path))} size={16} /><strong>{file.path.split('/').at(-1)}</strong>
      </div> : <div className="fc-axis">
        <span>{plural(rows.length, 'session')}</span>
        <div>{[0, .25, .5, .75, 1].map(f => <time key={f}>{label(start + (end - start) * f)}</time>)}</div>
      </div>}
      <div className="fc-rows">
        {links && <svg viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true">
          {rows.map(({ session, records }, i) => {
            const hot = current?.session === session;
            const y = (i + .5) / rows.length * 100;
            return <path key={session.id} className={hot ? 'active' : ''} data-kind={linkKind((hot ? current : records[0]).touch)}
              d={`M0 50 C45 50 55 ${y} 100 ${y}`} vectorEffect="non-scaling-stroke" />;
          })}
        </svg>}
        {rows.map(({ session, records, turns }, i) => {
          const hot = current?.session === session;
          return <div key={session.id} className="fc-lane">
            <button className="fc-node" aria-pressed={hot} title={[session.agent, session.title].filter(Boolean).join(' · ')}
              onClick={() => pick(records[0])} type="button">
              <b>{number(i)}</b><strong>{session.title}</strong>
              {session.running && <i aria-label={uiText("Working")} title={uiText("Working")}/>}
              {links && <small>{session.agent} · {plural(records.length, 'record')}</small>}
            </button>
            {!links && <div className="fc-track" data-compact={narrow}>
              {turns.map(t => <i className="fc-turn" key={t.id} style={{ left: position(t.start), right: `calc(100% - ${position(t.end)})` }}
                title={label(t.start) + ' – ' + label(t.end) + ' · ' + t.title} />)}
              {current && <i className="fc-guide" style={{ left: position(current.at) }} />}
              {marks(i)}
            </div>}
          </div>;
        })}
      </div>
    </div>
  </section>;
}

function FileTrace({ file, chosen, setChosen, reveal }: {
  file: SessionFile; chosen?: string; setChosen: (key: string) => void; reveal: (id: string) => void;
}) {
  const { sessions, events } = file;
  const [playing, setPlaying] = useState(false);
  const [issues, setIssues] = useState(false);
  const log = useRef<HTMLOListElement>(null);
  const index = chosen === undefined ? 0 : events.findIndex(e => e.key === chosen);
  const current = events[index];
  const ordinal = useMemo(() => new Map(sessions.map((s, i) => [s, number(i)])), [sessions]);
  const issueList = useMemo(() => {
    const linked = new Map(events.map(e => [e.node.id, e]));
    return sessions.flatMap(s => s.issues.map(step => ({ s, step, event: linked.get(step.id) })))
      .sort((a, b) => a.step.end - b.step.end);
  }, [sessions, events]);
  const observers = useMemo(() => {
    const at = new Map<number, Set<string>>();
    for (const e of events) {
      if (e.touch.basis !== 'observed' || e.touch.source) continue;
      if (!at.has(e.touch.at)) at.set(e.touch.at, new Set());
      at.get(e.touch.at)!.add(e.session.id);
    }
    return at;
  }, [events]);
  function describe(e: FileEvent) {
    if (e.node.level !== 'ask') return preview(e.node);
    if (e.touch.basis !== 'observed' || e.touch.source) return touchLabel(e.touch);
    const count = observers.get(e.touch.at)?.size ?? 0;
    return count > 1 ? uiText("Observed at the same time in {0} sessions", count) : uiText("Writer unknown");
  }
  const showIssues = issues && issueList.length > 0;
  const last = events.length - 1;
  function pick(e: FileEvent) {
    setPlaying(false);
    setIssues(false);
    setChosen(e.key);
  }
  // Retain the event identity when a live projection appends or reorders records.
  const next = index < 0 || index === last ? null : events[index + 1].key;
  const first = events[0].key;
  useEffect(() => {
    if (chosen === undefined) setChosen(first);
  }, [chosen, first, setChosen]);
  useEffect(() => {
    if (!playing) return;
    if (!next) { setPlaying(false); return; }
    const t = setTimeout(() => setChosen(next), 1550);
    return () => clearTimeout(t);
  }, [playing, next, setChosen]);
  useLayoutEffect(() => {
    log.current?.querySelector('[aria-current=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  }, [index, showIssues]);
  return <>
    <SessionLanes file={file} current={showIssues ? undefined : current} pick={pick} />
    <section className="fc-ledger">
      <div className="fc-switch">
        <button type="button" aria-pressed={!showIssues} onClick={() => setIssues(false)}>{uiText("File records")} · {events.length}</button>
        {issueList.length > 0 && <button type="button" aria-pressed={showIssues} onClick={() => { setIssues(true); setPlaying(false); }}>
          {uiText("Session issues")} · {issueList.length}</button>}
      </div>
      {showIssues ? <>
        <p>{uiText("These steps belong to the sessions shown. They may concern other files.")}</p>
        <ol>{issueList.map(({s, step, event}) => <li key={step.id}>
          <button type="button" className="fc-issue" onClick={() => { if (event) pick(event); reveal(step.id); }}>
            {timestamp(step.end)}
            <span title={s.title}><b>{ordinal.get(s)}</b>{s.title}</span>
            <strong>{event ? fileAction(event.touch.verb) : uiText("Path not linked")}</strong>
            <em>{result(step)}</em>
            <small>{preview(step)}</small><Icon name="chevron" size={14} />
          </button>
        </li>)}</ol>
      </> : <>
        <p>{uiText("A path in a command does not prove a read. Changes on disk do not identify the writer.")}</p>
        <ol ref={log}>
          {events.map((e, i) => <li key={e.key}>
            <button type="button" className="fc-event" aria-current={index === i} data-issue={issue(e.node)} onClick={() => pick(e)}>
              {timestamp(e.at)}
              <span title={e.session.title}><b>{ordinal.get(e.session)}</b>{e.session.title}</span>
              <strong>{fileAction(e.touch.verb)}</strong>
              <em>{result(e.node)}</em>
              <small>{describe(e)}</small>
            </button>
          </li>)}
        </ol>
      </>}
    </section>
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
          <strong>{dayOf(current.at)} · {clock(current.at,true)}　{current.session.title}</strong>
          <span>{touchLabel(current.touch)} · {describe(current)}</span>
        </div>
        <button type="button" className="small-button" onClick={() => reveal(current.node.id)}>{uiText("Locate source record")}<Icon name="chevron" size={14} /></button>
      </> : <span>{uiText("Record unavailable. Select another entry.")}</span>}
      {showIssues && <button type="button" className="small-button fc-back" onClick={() => setIssues(false)}>
        <Icon name="back" size={14} />{uiText("Back to file records")}
      </button>}
    </footer>
  </>;
}
