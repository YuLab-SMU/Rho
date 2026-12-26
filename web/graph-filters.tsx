import { uiLocale, uiText } from './i18n/messages.js';
import { type GraphNode, buildWorkGraph } from '../src/work-graph.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { useState, useMemo } from 'react';
import { type ProjectFiles, kindOf } from './sources.js';
import { useGraphProjection } from './use-graph-projection.js';
import { useTurns } from './work-turns.js';
import { useTerminalTurns } from './terminal-turns.js';
import { useNotebookTurns } from './kernel-turns.js';
import { useEventMarks } from './timeline-events.js';
import { withoutGraphMarks } from '../src/timeline-events.js';
import { clock } from './timeline-kinds.js';
import { personPrincipal } from '../src/terminal-work.js';
import { plural } from './graph-text.js';
import { Icon } from './icons.js';
import { Timeline } from './timeline.js';

// A native permission the Agent waits on, answered where the step it asks about is drawn. The
// same choice as the Agent panel's; the answer goes to the Agent's own permission request.
export function Choice({ waiting, client, projectId }: { waiting: NonNullable<GraphNode['waiting']>; client: BrowserClient; projectId: string }) {
  const [sending, setSending] = useState(''), [problem, setProblem] = useState('');
  function choose(optionId: string) {
    setSending(optionId); setProblem('');
    client.call('conversation.permission', { projectId, conversationId: waiting.conversationId, turnId: waiting.turn, permissionId: waiting.permission, optionId })
      .catch(error => { setSending(''); setProblem(error instanceof Error ? error.message : uiText("Rho couldn't send that choice — try again.")); });
  }
  return <section className="turn-permission graph-choice" role="group" aria-label={uiText("Agent permission")}>
    <p className="permission-caption"><span aria-hidden="true" />{uiText("Needs your choice")}</p>
    <p className="permission-title">{waiting.title}</p>
    <div>{waiting.options.map(option => <button key={option.id} className="small-button" disabled={!!sending} onClick={() => choose(option.id)}>{option.name}</button>)}</div>
    {problem && <p className="inline-error" role="alert">{problem}</p>}
  </section>;
}

// The Overview's glance at the same record: the timeline without its controls, and the way to
// the Graph. It reads the conversations as the Graph does, and shows nothing until they are read.
export function WorkStrip({ client, snapshot, files, onOpen, onConversations }: { initialResource?: {id:string;version:string}|null; client: BrowserClient; snapshot: WorkspaceSnapshot; files: ProjectFiles; onOpen: () => void; onConversations: () => void }) {
  const serverProj = useGraphProjection(client, snapshot, false);
  const useFallback = !serverProj.supported;
  const fallbackSnapshot = useMemo(() => (useFallback ? snapshot : { ...snapshot, conversations: [] }), [useFallback, snapshot]);
  const { turns: messages, loading: fallbackLoading } = useTurns(client, fallbackSnapshot);
  const terminalTurns = useTerminalTurns(client, fallbackSnapshot, messages);
  const notebook = useNotebookTurns(client, fallbackSnapshot, terminalTurns);
  const turns = serverProj.supported ? serverProj.turns : notebook.turns;
  const loading = serverProj.supported ? serverProj.loading : (fallbackLoading || notebook.loading);
  const { marks: allMarks } = useEventMarks(client, snapshot, turns);
  const marks = useMemo(() => withoutGraphMarks(allMarks, turns), [allMarks, turns]);
  const stripFiles = useMemo(() => (serverProj.supported && serverProj.files.length ? serverProj.files : files.files.map(f => ({ path: f.path, bytes: f.bytes, modifiedAt: f.modifiedAt, category: f.category }))), [serverProj.supported, serverProj.files, files.files]);
  const graph = useMemo(() => buildWorkGraph({
    turns,
    files: stripFiles,
    project: snapshot.project,
    kindOf,
    ...(serverProj.supported ? { cells: serverProj.cells, scriptAst: serverProj.scriptAst } : {}),
    now: Date.now(),
  }), [turns, stripFiles, snapshot.project, serverProj.supported, serverProj.revision]);
  if (loading) return null;
  if (!graph.events.length && !marks.length) return null;
  const files_ = graph.nodes.filter(n => n.kind === 'file' && n.events.some(e => e.action === 'edit' || e.action === 'write' || e.action === 'changed')).length;
  const last = Math.max(graph.events.at(-1)?.at ?? 0, marks.at(-1)?.at ?? 0), days = Math.round((new Date().setHours(0, 0, 0, 0) - new Date(last).setHours(0, 0, 0, 0)) / 864e5);
  const lastWords = (days === 0 ? uiText("today") : days === 1 ? uiText("yesterday") : new Date(last).toLocaleDateString(uiLocale(), { month: 'short', day: 'numeric', ...(new Date(last).getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) })) + ' at ' + clock(last);
  const conversations = new Set(turns.filter(t => !t.terminal && !t.person).map(t => t.conversationId)).size, yours = marks.some(m => m.who === 'person') || turns.some(t => t.person || (t.terminal && t.turn.by === personPrincipal));
  const staleCount = serverProj.claims.filter(c => c.stale).length;
  const title = !graph.events.length ? uiText("What you did") : yours ? uiText("What you and the Agent did") : uiText("What the Agent did");
  return <section className="project-section work-strip" aria-labelledby="work-strip-title">
    {/* Questions and commands are counted by the kinds under the heading; the line keeps the rest. */}
    <div className="section-heading"><div><h2 id="work-strip-title">{title}</h2>
      <p className="work-strip-line">{conversations > 0 && <><button className="text-button" onClick={onConversations}>{conversations} {conversations === 1 ? uiText("conversation") : uiText("conversations")}</button> · {files_} {files_ === 1 ? uiText("file") : uiText("files")} {uiText("changed ·")} </>}{staleCount > 0 && <><button className="text-button work-strip-stale" onClick={onOpen}>{plural(staleCount, 'stale claim')}</button> · </>}{uiText("last")} {lastWords}</p></div>
      {graph.events.length > 0 && <button className="text-button" onClick={onOpen}>{uiText("Open the Graph")} <Icon name="chevron" size={12} /></button>}</div>
    <Timeline graph={graph} marks={marks} cursor={null} playing={false} running={false} speed={1} onSpeed={() => undefined} onCursor={() => undefined} onPlay={() => undefined} compact />
  </section>;
}
