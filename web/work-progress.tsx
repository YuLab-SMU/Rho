import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { useEffect, useRef, useState } from 'react';
import { SessionProgress } from '@rho-workspace/plugin-agent/ui';
import { Icon, type IconName } from './icons.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { workAgent, workCards } from '../src/external-work.js';

export type Work = RhoOutput<'project.work.read'>;
export interface ProjectWork { work: Work | null; problem: string; reading: boolean; refresh: () => void }
const stateWords: Record<string, string> = { get running() { return uiText("Answering"); }, get completed() { return uiText("Last message answered"); }, get failed() { return uiText("Last message failed"); }, get stopped() { return uiText("Stopped"); }, get unknown() { return uiText("Outcome unknown"); }, get retained() { return uiText("Activity kept"); }, get idle() { return uiText("No messages"); } };
// The project's work as one bounded read, repeated while it is shown: linked Agent sessions,
// the files their tools named and the shared notes. Reading starts no Agent or Host.
export function useProjectWork(client: BrowserClient, snapshot: WorkspaceSnapshot, enabled: boolean, onPresence: (present: boolean) => void): ProjectWork {
  const [work, setWork] = useState<Work | null>(null), [problem, setProblem] = useState(''), [reading, setReading] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null), request = useRef<(() => void) | null>(null);
  useEffect(() => {
    if (!enabled) return;
    let live = true, busy = false, again = false;
    const controller = new AbortController();
    const read = async () => {
      if (busy) { again = true; return; } busy = true; setReading(true);
      try {
        const next = await client.call('project.work.read', { projectId: snapshot.project.id }, controller.signal);
        if (live) { setWork(next); setProblem(''); onPresence(next.sessions.length > 0); }
      } catch (e) { if (live) setProblem(e instanceof Error ? e.message : uiText("Could not read project work.")); }
      finally { busy = false; if (live) { setReading(false); if (again) { again = false; schedule(); } } }
    };
    const schedule = () => { if (!timer.current) timer.current = setTimeout(() => { timer.current = null; void read(); }, 750); };
    request.current = schedule; void read();
    // A session another window runs moves on its own, not with this service's cursor.
    const external = setInterval(() => { if (!document.hidden) schedule(); }, 1500);
    return () => { clearInterval(external); live = false; controller.abort(); if (timer.current) clearTimeout(timer.current); timer.current = null; request.current = null; };
  }, [client, snapshot.project.id, enabled]);
  useEffect(() => { request.current?.(); }, [refreshKey(snapshot, 'conversation.changed', 'document.changed', 'resource.changed')]);
  return { work, problem, reading, refresh: () => request.current?.() };
}

// Work in progress, one card per conversation of an Agent, whichever way Rho came to know it:
// the conversation in the Agent panel, the session the Agent keeps in its own files, the same
// session seen while another window runs it, and its activity kept by the Host are one
// conversation. Each card names its Agent and opens the conversation; none says where it began.
// A conversation of the Agent panel shows here while it answers or waits for a choice; finished
// ones are listed once, on the Agent page.
// boarded: the answer board above shows those conversations as they answer, so only a choice
// waiting in one of them is repeated here.
export function WorkSessions({ state, openConversation, openActivity, boarded = false }: { state: ProjectWork; openConversation: (id: string) => void; openActivity: () => void; boarded?: boolean }) {
  const { work, problem, reading, refresh } = state;
  const shown = workCards(work?.sessions ?? [], boarded);
  if (!shown.length && !problem) return null;
  return <section className="project-section project-work" aria-label={uiText("Project work")}>
    <div className="section-heading"><h2>{uiText("Work progress")}</h2><button className="text-button" disabled={reading} onClick={refresh}>{reading ? uiText("Reading…") : uiText("Refresh")}</button></div>
    {problem && <p role="alert">{problem} {uiText("Retained observations remain below.")}</p>}
    {shown.length > 0 && <div className="work-sessions">{shown.map(({ session, open }) => <article className="work-session" key={session.id}>
      <header><div><h3>{session.title}</h3><p>{stateWords[session.state] ?? session.state}{session.agent ? ' · ' + workAgent(session.agent) : ''}</p></div>
        {open ? <button onClick={() => openConversation(open)}>{uiText("Open conversation")}</button> : session.source === 'native-transcript' ? <button onClick={openActivity}>{uiText("View activity")}</button> : null}</header>
      {session.observation ? <SessionProgress observation={session.observation} />
        : session.source === 'native-transcript' ? <p className="muted">{uiText("Its activity is kept from the Agent’s own record")}{(session.droppedEvents ?? 0) > 0 ? uiText("; {0} events were dropped", session.droppedEvents) : ''}.</p>
        : session.source === 'external-session' ? <p className="muted">{uiText("Messages, tool calls and reported results come from the Agent’s own record.")}</p> : <p className="muted">{uiText("Nothing of this session is kept yet.")}</p>}
      {(session.pendingPermissions ?? 0) > 0 && !session.conversationId && <p role="status">{uiText("Waiting for a permission choice in the window it is running in.")}</p>}
      {session.lastMessage && <details><summary>{uiText("Latest reply")}</summary><p className="external-reply">{session.lastMessage}</p>{(session.omittedMessageChars ?? 0) > 0 && <small>{uiText("Later reply text was not retained.")}</small>}</details>}
    </article>)}</div>}
  </section>;
}

const iconFor = (path: string): IconName => /\.(png|jpe?g|svg|gif|pdf|tiff?|webp)$/i.test(path) ? 'image' : /\.(csv|tsv|xlsx?|parquet|rds|rda|feather)$/i.test(path) ? 'table'
  : /\.(R|r|py|sh|sql|js|ts|jl|Rmd|qmd)$/.test(path) ? 'code' : /\.(md|txt)$/i.test(path) ? 'document' : 'file';
// The files the Agent's tools named, most used first, each with a bar for how often. A tool
// naming a file does not say who wrote it; the file's own bytes and history stay in Files.
export function TouchedFiles({ work, openFile, openActivity }: { work: Work | null; openFile: (path: string) => void; openActivity: () => void }) {
  if (!work || (!work.files.length && !work.omitted.fileReferences)) return null;
  const files = [...work.files].sort((a, b) => b.references.length - a.references.length);
  const most = Math.max(1, ...files.map(file => file.references.length)), omitted = work.omitted.fileReferences;
  return <section className="project-section touched-files" aria-labelledby="touched-title">
    <div className="section-heading"><h2 id="touched-title">{uiText("Files the Agent used")}</h2><span className="touched-unit">{uiText("Tool calls")}</span></div>
    <ul className="touched-list">{files.map((file, i) => {
      const parts = file.path.split('/'), name = parts.pop()!, folder = parts.join('/'), observed = file.state === 'observed';
      const sessions = [...new Set(file.references.map(ref => work.sessions.find(s => s.id === ref.session)?.title ?? ref.session))];
      return <li key={file.path}><button className={'touched-row' + (i === 0 ? ' top' : '')} aria-label={file.path} title={uiText("{0}\nNamed in {1}", file.path, sessions.join(', '))} disabled={!observed} onClick={() => openFile(file.path)}>
        <Icon name={iconFor(name)} size={16} stroke={1.6} />
        <span className="touched-name"><strong>{name}</strong><small>{observed ? folder || uiText("Project folder") : file.state.replaceAll('-', ' ')}</small>
          <i aria-hidden="true" style={{ width: `${Math.max(4, file.references.length / most * 100)}%` }} /></span>
        <span className="touched-count">{file.references.length}</span>
      </button></li>;
    })}</ul>
    {omitted > 0 && <p className="touched-more">{omitted} {uiText("more outside the project or past the limit")}</p>}
    {work.native.state === 'available' && <button className="text-button touched-native" onClick={openActivity}>{uiText("View native activity")} <Icon name="chevron" size={12} /></button>}
  </section>;
}

// The notes the person and the Agent keep together; the editor owns its buffer and history.
export function SharedNotes({ work, openFile }: { work: Work | null; openFile: (path: string) => void }) {
  const path = work?.notes.path ?? 'project-notes.md';
  return <button className="notes-card" aria-label={uiText("Open shared notes")} onClick={() => openFile(path)}>
    <span className="notes-sheet" aria-hidden="true"><i /><i /><i /></span>
    <span className="notes-name"><strong>{uiText("Shared notes")}</strong><small>{path}</small></span>
    <Icon name="chevron" size={14} />
  </button>;
}
