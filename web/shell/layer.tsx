import { pluralSuffix, uiLocale, uiText } from '../i18n/messages.js';
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { WorkspaceSnapshot } from '../../src/browser.js';
import type { DigestLine, ObjectState, QuestionState, RunObject, Screen } from '../../src/expression.js';
import { liveLimits } from '../../src/live-workspace.js';
import { Icon } from '../icons.js';
import { isImeComposing } from '../platform.js';
import type { Live } from './live.js';
import { fileIcon } from './facts.js';

// What Rho adds above the work: one persistent line, at most
// one interruption, a capped digest on return and the recorded evidence on request. Every
// word comes from Screen and the owner records; nothing here decides what moves.
export type Namer = (object: string) => string;
export function namer(live: Live): Namer {
  const name = (object: string): string => {
    const item = live.screen?.objects[object];
    return item?.kind === 'question' ? (uiText("Question about") + " ") + name(item.target) : live.state?.names[object] ?? item?.name ?? object;
  };
  return name;
}
const runWords: Record<string, string> = { get running() { return uiText("running"); }, get completed() { return uiText("completed"); }, get failed() { return uiText("failed"); }, get unknown() { return uiText("outcome unknown"); }, get unobserved() { return uiText("accepted, not seen running yet"); } };
const questionWords: Record<string, string> = { get prepared() { return uiText("prepared, not fetched"); }, get fetched() { return uiText("fetched by the Agent"); }, get responded() { return uiText("answered by the Agent"); } };
// An object's state in the words a reader uses.
export function stateOf(item: ObjectState | undefined): string {
  if (!item) return '';
  if (item.kind === 'run') return runWords[item.state] ?? item.state;
  if (item.kind === 'source') return item.savedVersion !== null && item.savedVersion !== item.version ? uiText("version {0}, unsaved", item.version) : uiText("version {0}", item.version);
  if (item.kind === 'artifact') return item.versions.length === 1 ? uiText("1 version") : uiText("{0} versions", item.versions.length);
  return questionWords[item.state] ?? item.state;
}
// The runs of the source the Agent is on (or the person is looking at), oldest first.
export function chainOf(screen: Screen, focus: string | null): RunObject[] {
  const objects = Object.values(screen.objects);
  const item = focus ? screen.objects[focus] : undefined;
  const source = item?.kind === 'run' ? item.source : item?.kind === 'source' ? item.id
    : item?.kind === 'artifact' ? objects.find((o): o is RunObject => o.kind === 'run' && item.versions.some(v => v.runs.includes(o.run)))?.source : undefined;
  return source ? objects.filter((o): o is RunObject => o.kind === 'run' && o.source === source).sort((a, b) => a.run - b.run) : [];
}

// Whether a failed run is still the current state of its script: a later run of the same
// script that completed replaced it, so it keeps its shape and steps back.
function superseded(screen: Screen, run: RunObject) {
  return run.state === 'failed' && Object.values(screen.objects).some(o => o.kind === 'run' && o.source === run.source && o.run > run.run && o.state === 'completed');
}
const clock = (iso: string) => new Date(iso).toLocaleTimeString(uiLocale(), { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
// A time with its day when that is not today; a span names both days when it crosses one.
const day = (iso: string) => new Date(iso).toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric' });
const sameDay = (a: string, b: string) => new Date(a).toDateString() === new Date(b).toDateString();
const minutes = (ms: number) => { const s = Math.max(0, Math.round(ms / 1000)); return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`; };
const when = (iso: string) => (sameDay(iso, new Date().toISOString()) ? '' : day(iso) + ' ') + clock(iso);
const span = (a: string, b: string) => sameDay(a, b) ? when(a) + ' – ' + clock(b) : `${day(a)} ${clock(a)} – ${day(b)} ${clock(b)}`;
// The Agent's object and its state, one press from the object itself.
function AgentMarker({ live }: { live: Live }) {
  const screen = live.screen!, agent = screen.agent, name = namer(live);
  if (!agent) return null;
  return <button className="shell-agent" data-rho-agent="" title={uiText("The Agent's latest object: {0}", name(agent.object))} onClick={() => live.act({ kind: 'open', target: agent.object })}>
    <span className="visually-hidden">Agent</span>{' '}<span className="shell-agent-object">{name(agent.object)}</span>{' '}<span className="shell-agent-state">{stateOf(screen.objects[agent.object])}{agent.placement === 'pending' ? (" " + uiText("· shows when you pause")) : ''}</span>
  </button>;
}

// What a declared item's state means to Rho, when the Agent gave it a role.
function roleOf(live: Live, id: string) {
  const item = live.map?.items.find(i => i.id === id);
  return item ? live.map!.vocabulary.states[item.state]?.role ?? '' : '';
}
const questionLong: Record<string, string> = { get prepared() { return uiText("Prepared · not fetched by the Agent"); }, get fetched() { return uiText("Fetched by the Agent · no linked response yet"); }, get responded() { return uiText("Answered by the Agent"); } };
// The optional Agent panel: who is working and on what, the items it declared
// in its own words, the person's questions and how far each got, and the recorded calls on
// request. Every line is the Agent's statement or an owner record; nothing is estimated.
// The Agent learns of a question only when the person hands it over: Rho cannot push into the
// Agent's conversation. The request names the context, which is the Agent's to read, so it goes
// to the clipboard rather than onto the page. Same words as the table's own copy button.
function CopyRequest({ contextId, prepare }: { contextId?: string; prepare?: () => Promise<string> }) {
  const [copied, setCopied] = useState(false), [problem, setProblem] = useState('');
  async function copy() {
    setProblem('');
    try {
      const id = contextId ?? await prepare!();
      await navigator.clipboard.writeText(`Answer my question in Rho: read context ${id}. It holds the table version, the rows I asked about and my question. Reply to it with annotation.reply, and link any new result you make.`); setCopied(true);
    } catch { setProblem(uiText("Could not copy. Try again.")); }
  }
  return <><button className="agent-question-copy" onClick={copy}>{copied ? uiText("Copied") : uiText("Copy request for the Agent")}</button>{problem && <span role="alert">{problem}</span>}</>;
}

export function AgentColumn({ live, agents, contexts = [], prepare, principalId, evidence, onEvidence, focusObject, onClose }: { live: Live; agents?: WorkspaceSnapshot['agents']; contexts?: WorkspaceSnapshot['contexts']; prepare?: (annotationId: string) => Promise<string>; principalId?: string; evidence: boolean; onEvidence: () => void; focusObject: string | null; onClose?: () => void }) {
  // Opened calls come into view at the column's top; below 1280 the opened inspector takes focus.
  const record = useRef<HTMLElement>(null), column = useRef<HTMLElement>(null);
  useEffect(() => { if (evidence) record.current?.scrollIntoView({ block: 'start' }); }, [evidence]);
  useEffect(() => { if (onClose) column.current?.focus(); }, [!!onClose]);
  const screen = live.screen, state = live.state, name = namer(live);
  const running = Object.values(screen?.objects ?? {}).find(o => o.kind === 'run' && o.state === 'running');
  const [now, setNow] = useState(Date.now()), [earlier, setEarlier] = useState(false), [dockOpen, setDockOpen] = useState(false);
  useEffect(() => { if (!running) return; const timer = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(timer); }, [!!running]);
  useEffect(() => { if (evidence || running) setDockOpen(true); }, [evidence, !!running]);
  if (!screen || !state) return null;
  // Who: the label given to the Agent's session when it was granted, and its last call as the
  // owner recorded it. The most recently active session speaks for the column.
  const latest = [...(agents ?? [])].sort((a, b) => (a.last?.at ?? '').localeCompare(b.last?.at ?? '')).at(-1);
  const who = latest?.label || Object.values(state.trace.principals).find(p => p.kind === 'agent' && p.name)?.name || uiText("The Agent");
  const lastAt = latest?.last?.at;
  const agentRun = running && live.runs?.find(r => r.operationId === name(running.id) && r.execution === 'active');
  const since = agentRun ? agentRun.startedAt ?? agentRun.acceptedAt : undefined;
  // Newest first: the table's question toggle names the latest one, and so does the top of this list.
  const questions = Object.values(screen.objects).filter((o): o is QuestionState => o.kind === 'question').reverse();
  // The item the person is looking at, or the one the Agent says it is working on, opens up.
  const current = screen.items.find(i => focusObject && (i.artifact?.object === focusObject)) ?? screen.items.find(i => roleOf(live, i.id) === 'working');
  // The files the current item's run declared, as Core recorded them; a check only where Rho verified the bytes.
  const producer = current?.artifact && Object.values(screen.objects).find((o): o is RunObject => o.kind === 'run' && o.run === current.artifact!.run);
  const outputs = producer ? live.runs?.find(r => r.operationId === name(producer.id)) : undefined;
  const referenceFor = (file: string) => outputs?.sourceKey ? Object.values(state.refs).find(ref => ref.artifact === outputs.sourceKey + '/' + file && ref.run === producer?.run) : undefined;
  // The newest question leads; earlier ones fold behind it.
  const shownQuestions = earlier ? questions : questions.slice(0, 1);
  // Nothing to report and not asked for: the conversation above stays the whole panel. The
  // recorded calls are in Graph.
  if (!running && !screen.items.length && !outputs?.declared.length && !questions.length && !evidence) return null;
  const dockSummaryParts = [
    questions.length > 0 ? `${uiText("Your questions")} · ${questions.length}` : '',
    state.evidence.length > 0 ? `${uiText("Recorded calls")} · ${state.evidence.length}` : '',
  ].filter(Boolean);
  const cards = <>
    <section className="agent-card">
      <header className="agent-card-head"><span className={'agent-dot' + (running ? ' running' : '')} aria-hidden="true" /><strong>{who}</strong>
        <span className="agent-card-meta">{running ? uiText("running") + (since ? ' ' + minutes(now - Date.parse(since)) : '') : lastAt ? (uiText("last action") + " ") + when(lastAt) : uiText("no recorded action")}</span>
        {onClose && <button className="icon-button agent-close" aria-label={(uiText("Close") + " ") + who} onClick={onClose}><Icon name="close" size={14} stroke={2} /></button>}</header>
      <AgentMarker live={live} />
      {screen.items.length > 0 && <section className="agent-items" aria-label={uiText("The Agent's notes")}>
        <ol>{screen.items.map(i => {
          const role = roleOf(live, i.id), open = i === current, target = i.artifact?.object;
          // The artifact's name, unless the title already says it.
          const where = target && !i.title.includes(name(target)) ? name(target) : '';
          return <li key={i.id} className={'agent-item ' + (role || 'declared') + (open ? ' current' : '')} data-fact="agent">
            <span className="agent-item-mark" aria-hidden="true" />
            {target ? <button className="agent-item-title" onClick={() => live.act({ kind: 'open', target, run: i.artifact!.run, version: i.artifact!.version })}>{i.title}</button> : <span className="agent-item-title">{i.title}</span>}
            <span className="agent-item-meta">{where}{role === 'done' ? <span className="visually-hidden">{where && ' · '}{i.state}</span> : (where && ' · ') + i.state}</span>
            {open && (i.summary || i.lines?.length) ? <div className="agent-item-body">
              {i.summary && <p>{i.summary}</p>}
              {i.lines?.map((l, k) => <p key={k}>{l.label ? l.label + ': ' : ''}{l.text}{l.judgment ? (" " + uiText("· the Agent's reading")) : ''}</p>)}
            </div> : null}
          </li>;
        })}</ol>
      </section>}
    </section>
    {outputs && outputs.declared.length > 0 && <section className="agent-card agent-outputs" aria-label={(uiText("Outputs of") + " ") + outputs.operationId}>
      <header className="agent-card-head"><strong>{uiText("Outputs")}</strong><span className="agent-card-sub">{outputs.operationId}</span><span className="agent-card-count">{outputs.declared.length}</span></header>
      <ul>{outputs.declared.map(file => {
        const ref = referenceFor(file.path), object = ref ? 'artifact:' + ref.artifact : null;
        const here = !!ref && object === focusObject && screen.views.find(v => v.id === live.active)?.version === ref.version;
        return <li key={file.path} className={here ? 'current' : undefined}>
          <Icon name={fileIcon(file.path)} size={15} stroke={1.8} />
          {object && ref ? <button className="agent-output-name" aria-current={here || undefined} onClick={() => live.act({ kind: 'open', target: object, run: ref.run, version: ref.version })}>{file.path}</button> : <span className="agent-output-name">{file.path}</span>}
          {outputs.integrity === 'verified' && file.present ? <span className="agent-output-check" title={uiText("Bytes verified")}><Icon name="check" size={14} stroke={2} /></span> : !file.present ? <span className="agent-output-state">{uiText("not on disk")}</span> : null}
        </li>;
      })}</ul>
    </section>}
    {questions.length > 0 && <section className="agent-card" aria-label={uiText("Your questions")}>
      <header className="agent-card-head"><strong>{uiText("Your questions")}</strong>{questions.length > 1 && <button className="shell-quiet agent-card-meta" aria-expanded={earlier} onClick={() => setEarlier(v => !v)}>{earlier ? uiText("Newest only") : uiText("{0} earlier", questions.length - 1)}</button>}</header>
      <ul className="agent-questions">{shownQuestions.map(q => <li key={q.id} className={'agent-question ' + q.state}>
        <p data-user-text="">{q.name}</p>
        <button className="shell-link" onClick={() => live.act({ kind: 'open', target: q.target })}>{name(q.target)}</button>
        {(() => {
          // Contexts are listed per browser session, so a question sent from another session
          // shows no context here; it says so in the table's own words instead of "Prepared",
          // and copying prepares this session's context for the question first.
          const context = (contexts as Array<{ contextId?: string; responses?: Array<{ annotationId?: string }> }>).find(c => c.responses?.some(r => 'question:' + r.annotationId === q.id));
          const words = q.state === 'prepared' && !context ? uiText("Question retained · context not confirmed") : questionLong[q.state] ?? q.state;
          const ready = context?.contextId ?? (prepare ? undefined : null);
          return <><span className="agent-question-state">{words}</span>{q.state !== 'responded' && ready !== null && <CopyRequest contextId={ready} prepare={() => prepare!(q.id.slice('question:'.length))} />}</>;
        })()}
      </li>)}</ul>
    </section>}
    <section ref={record} className="agent-card agent-record">
      <button className="shell-quiet agent-record-toggle" aria-expanded={evidence} onClick={onEvidence}>{uiText("Recorded calls")}<span className="agent-card-meta">{state.evidence.length}</span></button>
      {evidence && <Evidence live={live} principalId={principalId} notes={false} />}
    </section>
  </>;
  if (!onClose) {
    return <aside ref={column} className="agent-column agent-column-docked" aria-label={who}>
      <details className="agent-dock" open={dockOpen} onToggle={e => setDockOpen(e.currentTarget.open)}>
        <summary className="agent-dock-bar">
          <span className={'agent-dot' + (running ? ' running' : '')} aria-hidden="true" />
          <strong>{who}</strong>
          {dockSummaryParts.length > 0 && <span className="agent-dock-meta">{dockSummaryParts.join(' · ')}</span>}
          <span className="agent-dock-chev" aria-hidden="true"><Icon name="chevron" size={11} /></span>
        </summary>
        <div className="agent-dock-body">{cards}</div>
      </details>
    </aside>;
  }
  return <aside ref={column} className="agent-column drawer" aria-label={who} data-scroll-region="" tabIndex={0} onKeyDown={event => { if (event.key === 'Escape' && !isImeComposing(event)) { event.stopPropagation(); onClose(); } }}>
    {cards}
  </aside>;
}

type Waiting = { key: string; kind: 'problem' | 'escalation' | 'suggestion'; text: string; object?: string; suggestion?: string };
export function waiting(live: Live): Waiting[] {
  const screen = live.screen, items: Waiting[] = [];
  if (live.problem) items.push({ key: 'problem', kind: 'problem', text: live.problem });
  for (const e of screen?.escalations ?? []) items.push({ key: 'e:' + e.object, kind: 'escalation', object: e.object, text: e.reason });
  for (const s of screen?.suggestions ?? []) items.push({ key: 's:' + s.id, kind: 'suggestion', suggestion: s.id, text: uiText("The Agent arranged a new layout") + (s.merged ? (" " + uiText("· {0} changes combined", s.merged + 1)) : '') });
  return items;
}
// The one interruption: a failure the person waits on, or a layout waiting for their
// decision. More of them are counted, never stacked.
export function Interruption({ live, items, onHide }: { live: Live; items: Waiting[]; onHide: (key: string) => void }) {
  const [index, setIndex] = useState(0), name = namer(live), item = items[Math.min(index, items.length - 1)];
  if (!item) return null;
  return <div className={'shell-interruption ' + item.kind} data-rho-layer="transient" data-rho-interruption="" role={item.kind === 'problem' ? 'alert' : 'status'}>
    {item.object && <button className="shell-link" onClick={() => live.act({ kind: 'open', target: item.object! })}>{name(item.object)}</button>}
    <span className="shell-interruption-text">{item.text}</span>
    {item.suggestion && <><button onClick={() => live.act({ kind: 'accept', suggestion: item.suggestion! })}>{uiText("Open update")}</button><button onClick={() => live.act({ kind: 'dismiss', suggestion: item.suggestion! })}>{uiText("Dismiss")}</button></>}
    {items.length > 1 && <button className="shell-quiet" onClick={() => setIndex(i => (i + 1) % items.length)}>{uiText("Next of")} {items.length}</button>}
    {!item.suggestion && <button className="shell-quiet" aria-label={uiText("Hide until it changes")} onClick={() => onHide(item.key + ':' + item.text)}>{uiText("Hide")}</button>}
  </div>;
}

function line(l: DigestLine) {
  switch (l.kind) {
    case 'source': return l.from === null ? uiText("edited, now version {0}", l.to) : uiText("version {0} → {1}", l.from, l.to);
    case 'run': return [runWords[l.state] ?? l.state, l.verified ? uiText("{0} file{1} verified", l.verified, pluralSuffix(l.verified)) : '', l.firstLine ?? '', l.earlier.length ? uiText("{0} earlier run{1}", l.earlier.length, pluralSuffix(l.earlier.length)) : ''].filter(Boolean).join(' · ');
    case 'artifact': return l.versions === 1 ? uiText("1 new version") : uiText("{0} new versions", l.versions);
    case 'question': return questionWords[l.state] ?? l.state;
    case 'suggestion': return uiText("The Agent arranged a new layout");
    case 'items': return uiText("the Agent's notes changed · {0} now", l.count);
  }
}
// What changed while the person was away, one line per object, at most six lines.
export function Digest({ live }: { live: Live }) {
  const screen = live.screen, name = namer(live), [all, setAll] = useState(false);
  if (!screen?.digest) return null;
  // A layout still waiting for a decision is the interruption's to say; the digest does not repeat it.
  const lines = screen.digest.lines.filter(l => l.kind !== 'suggestion' || !screen.suggestions.length), shown = all ? lines : lines.slice(0, lines.length > 6 ? 5 : 6);
  if (!lines.length) return null;
  return <section className="shell-digest" data-rho-layer="transient" data-rho-digest="" aria-label={uiText("Changes while away")} {...(all ? { 'data-scroll-region': '', tabIndex: 0 } : {})}>
    <header><strong>{uiText("While you were away")}</strong><button className="shell-quiet" onClick={() => live.act({ kind: 'dismiss-digest' })}>{uiText("Dismiss")}</button></header>
    <ul>{shown.map((l, i) => <li key={i}>{'object' in l ? <button className="shell-link" onClick={() => live.act({ kind: 'open', target: l.object })}>{name(l.object)}</button> : null}<span>{line(l)}</span></li>)}</ul>
    {shown.length < lines.length && <button className="shell-quiet" onClick={() => setAll(true)}>{lines.length - shown.length} {uiText("more")}</button>}
  </section>;
}

// The recorded calls behind the screen, with each principal named.
export function Evidence({ live, principalId, notes = true }: { live: Live; principalId?: string; notes?: boolean }) {
  const state = live.state, name = namer(live);
  if (!state) return null;
  const who = (actor: string) => {
    if (principalId && actor === principalId) return uiText("You");
    const p = state.trace.principals[actor];
    // A principal outside the retained trace still says what it is by its id's prefix.
    const kind = p?.kind ?? (actor.startsWith('agent:') ? 'agent' : actor.startsWith('browser:') ? 'browser' : undefined);
    return kind === 'agent' ? (p?.name ?? uiText("The Agent")) : kind === 'browser' ? uiText("Another browser tab") : actor === 'operator' ? 'Rho' : p?.name ?? uiText("Unrecorded principal");
  };
  const today = new Date().toISOString(), ordered = state.evidence.map((f, i) => ({ f, i })).sort((a, b) => (b.f.at ?? '').localeCompare(a.f.at ?? '') || b.i - a.i);
  return <section className="shell-evidence" data-rho-layer="transient" data-rho-evidence="" data-scroll-region="" tabIndex={0} aria-label={uiText("Recorded activity")}>
    {notes && live.screen && live.screen.items.length > 0 && <section aria-label={uiText("The Agent's notes")} className="shell-notes">
      <h3>{uiText("The Agent's notes")}{live.screen.question ? ' · ' + live.screen.question : ''}</h3>
      <ul>{live.screen.items.map(i => <li key={i.id} data-fact="agent">
        <strong>{i.title}</strong><span> · {i.kind} · {i.state}</span>
        {i.artifact && <button className="shell-link" onClick={() => live.act({ kind: 'open', target: i.artifact!.object, run: i.artifact!.run, version: i.artifact!.version })}>{name(i.artifact.object)}</button>}
        {i.summary && <p>{i.summary}</p>}
        {i.lines?.map((l, k) => <p key={k}>{l.label ? l.label + ': ' : ''}{l.text}{l.judgment ? (" " + uiText("· the Agent's reading")) : ''}</p>)}
      </li>)}</ul>
    </section>}
    {state.gap && <p role="status">{uiText("Earlier activity is outside the retained window. No missing calls were reconstructed.")}</p>}
    {/* Newest first by recorded time, 24-hour with seconds; a day that is not today heads its calls. */}
    <ol>{(() => { let shown = ''; return ordered.map(({ f, i }) => {
      const d = f.at && !sameDay(f.at, today) ? day(f.at) : '', head = d !== shown ? (shown = d) : '';
      return <Fragment key={i}>{head && <li className="shell-evidence-day">{head}</li>}<li>
        <time>{f.at ? new Date(f.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23' }) : uiText("Time not recorded")}</time>
        <strong>{who(f.actor)}</strong><span className="shell-evidence-what"><code>{f.op}</code> {f.object ? name(f.object) : uiText("Object not recorded")}{f.outcome === 'rejected' ? (" " + uiText("· refused ({0})", f.reason?.kind ?? uiText("reason not recorded"))) : ''}</span>
      </li></Fragment>;
    }); })()}</ol>
    <p>{uiText("The latest")} {state.evidence.length} {uiText("facts are kept (limit")} {liveLimits.maxEvidence}{uiText("). Calls an adapter refused on its own are not recorded here.")}</p>
  </section>;
}
