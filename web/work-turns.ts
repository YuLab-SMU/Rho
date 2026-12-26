import { uiText } from './i18n/messages.js';
import { readWindow, type ConversationPage } from '../src/conversation-window.js';
import { refreshKey } from '../src/observation.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import { externalWork, workSessions, type WorkSession } from '../src/external-work.js';
import { notebookWork } from '../src/kernel-work.js';
import type { GraphTurn } from '../src/work-graph.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { useExternalConversations } from './external-conversations.js';
import { notebookNames } from './explore.js';
import { terminalName } from './terminal-turns.js';
import { visibleInterval } from './visible-interval.js';

// One read model for the Graph, Console, answer board and a session's Studio.
// Reading a native session observes its record; it does not continue it or send a message.
// The answer board and the Console read the newest sessions and their last messages. The Graph
// reads every session whole (`everything`). Studio can request the same paged read for
// just the selected session. The protected resource is the service, which answers at most
// `pageTurns` messages a call and `sessionsAtOnce` sessions at once.
export const turnLimits = { conversations: 6, turns: 8, pageTurns: 50, sessionsAtOnce: 4 };
export function useTurns(client: BrowserClient, snapshot: WorkspaceSnapshot, onlyId?: string, everything = false) {
  const notebookOnly = typeof onlyId === 'string' && onlyId.startsWith('notebook:');
  const outside = useExternalConversations(client, !notebookOnly && snapshot.catalog.operations.some(o => o.method === 'agent.sessions.list' && o.authorized) ? snapshot.project.id : null);
  const all = useMemo(() => workSessions(snapshot.conversations ?? [], outside.sessions), [snapshot.conversations, outside.sessions]);
  const list = useMemo(() => notebookOnly ? [] : onlyId ? all.filter(s => s.id === onlyId) : everything ? all : all.slice(0, turnLimits.conversations), [all, onlyId, everything, notebookOnly]);
  const [reads, setReads] = useState<Record<string, { project: string; version: string; turns: GraphTurn[]; omitted: number; earlier: boolean; page?: ConversationPage }>>({});
  const [notebookRead, setNotebookRead] = useState<{ project: string; id: string; cells: RhoOutput<'kernel.read'>['cells']; omitted: number; loading: boolean; problem: string }>({
    project: '', id: '', cells: [], omitted: 0, loading: notebookOnly, problem: '',
  });
  const [problem, setProblem] = useState('');
  const project = snapshot.project;
  const readsRef = useRef(reads), wanted = useRef({ list, project });
  wanted.current = { list, project };
  const cached = (s: WorkSession) => reads[s.id]?.project === project.id ? reads[s.id] : undefined;

  // Notebook-only Studio replay (`conversation=notebook:...`): read persisted kernel cells
  // directly so projects without ACP/native conversations still support full ProcessStudio replay.
  const kernelAvailable = snapshot.catalog.operations.some(o => o.method === 'kernel.read' && o.state === 'available' && o.authorized);
  useEffect(() => {
    if (!notebookOnly || !onlyId) return;
    if (!kernelAvailable) {
      setNotebookRead({ project: project.id, id: onlyId, cells: [], omitted: 0, loading: false, problem: '' });
      return;
    }
    let live = true;
    setNotebookRead(prev => ({ ...prev, project: project.id, id: onlyId, loading: true, problem: '' }));
    client.call('kernel.read', { projectId: project.id, limit: 500 }).then(read => {
      if (live) setNotebookRead({ project: project.id, id: onlyId, cells: read.cells, omitted: read.omitted, loading: false, problem: '' });
    }, error => {
      if (live) setNotebookRead({ project: project.id, id: onlyId, cells: [], omitted: 0, loading: false, problem: error instanceof Error ? error.message : uiText("Rho couldn't read Notebook cells.") });
    });
    return () => { live = false; };
  }, [notebookOnly, onlyId, kernelAvailable, client, project.id, refreshKey(snapshot, 'kernel.changed')]);

  useEffect(() => {
    if (notebookOnly) return;
    let live = true, busy = false;
    setProblem('');
    const readDue = async () => {
      if (!live || busy) return;
      const { list, project } = wanted.current;
      const due = list.filter(s => {
        const previous = readsRef.current[s.id];
        return previous?.project !== project.id || previous.version !== s.version || (everything && previous.earlier);
      });
      if (!due.length) return;
      busy = true;
      // A whole session is read newest page first until its first message.
      const pages = async <T,>(read: (before?: number) => Promise<{ first: number; turns: T[] }>) => {
        let page = await read(), turns = page.turns;
        while (everything && page.first > 0) { page = await read(page.first); turns = [...page.turns, ...turns]; }
        return { turns, first: page.first };
      };
      const limit = everything ? turnLimits.pageTurns : turnLimits.turns;
      let failed = false;
      for (let i = 0; i < due.length && live; i += turnLimits.sessionsAtOnce) {
        const results = await Promise.allSettled(due.slice(i, i + turnLimits.sessionsAtOnce).map(async s => {
          if (s.external) {
            let session: RhoOutput<'agent.sessions.read'> | undefined;
            const read = await pages(async before => { session = await client.call('agent.sessions.read', { projectId: project.id, session: s.id, limit, ...(before !== undefined ? { before } : {}) }); return { first: session.first, turns: externalWork(session, project) }; });
            return { s, turns: read.turns, earlier: read.first > 0, omitted: read.first + session!.session.omittedTurns };
          }
          if (!everything) {
            const old = readsRef.current[s.id];
            const page = await readWindow(client, project.id, s.id, limit, old?.project === project.id ? old.page : null);
            return { s, page, earlier: page.first > 0, omitted: page.first, turns: page.turns.map(turn => ({ conversationId: s.id, conversationTitle: s.title, agent: s.agent, turn, observation: page.observation })) };
          }
          let observation: GraphTurn['observation'];
          const read = await pages(async before => { const page = await client.call('conversation.read', { projectId: project.id, conversationId: s.id, limit, ...(before !== undefined ? { before } : {}) }); observation ??= page.observation; return page; });
          return { s, turns: read.turns.map(turn => ({ conversationId: s.id, conversationTitle: s.title, agent: s.agent, turn, observation })), earlier: read.first > 0, omitted: read.first };
        }));
        if (!live) break;
        failed ||= results.some(r => r.status === 'rejected');
        const next = { ...readsRef.current };
        for (const r of results) if (r.status === 'fulfilled') { const { s, turns, earlier, omitted } = r.value; next[s.id] = { project: project.id, version: s.version, turns, earlier, omitted, page: 'page' in r.value ? r.value.page : undefined }; }
        readsRef.current = next; setReads(next);
      }
      busy = false;
      if (!live) return;
      setProblem(failed ? uiText("Rho couldn't read some session records — earlier observations stay visible; retrying.") : '');
    };
    // A newer cut does not cancel a read already in flight. Rapid stream updates must
    // still land on screen; one failed source cannot hide the other sessions.
    void readDue();
    const stop = visibleInterval(readDue, 700);
    return () => { live = false; stop(); };
  }, [client, project.id, onlyId, everything, notebookOnly]);

  const notebookTurns = useMemo(() => {
    if (!notebookOnly || !onlyId || notebookRead.project !== project.id || notebookRead.id !== onlyId) return [] as GraphTurn[];
    const projected = notebookWork(notebookRead.cells, notebookNames(snapshot.compositions), {
      includeExternal: true,
      principalName: terminalName(snapshot),
    });
    return onlyId === 'notebook:all' ? projected : projected.filter(t => t.conversationId === onlyId);
  }, [notebookOnly, onlyId, notebookRead, project.id, snapshot]);

  if (notebookOnly && onlyId) {
    const first = notebookTurns[0];
    const last = notebookTurns.at(-1);
    const sessions: WorkSession[] = first ? [{
      id: onlyId,
      title: first.conversationTitle,
      agent: first.agent,
      state: 'idle',
      lastAt: last?.turn.endedAt ?? last?.turn.sentAt ?? '',
      version: String(refreshKey(snapshot, 'kernel.changed')),
    }] : [];
    const loading = notebookRead.loading || notebookRead.project !== project.id || notebookRead.id !== onlyId;
    return { turns: notebookTurns, sessions, problem: notebookRead.problem, loading, earlier: false, omitted: notebookRead.omitted, read: loading ? 0 : 1 };
  }

  const turns = useMemo(() => list.flatMap(s => cached(s)?.turns ?? []), [list, reads, project.id]);
  const omitted = list.reduce((n, s) => n + (cached(s)?.omitted ?? 0), 0) + (onlyId ? 0 : Math.max(0, all.length - list.length) + outside.omitted);
  return { turns, sessions: list, problem: problem || outside.problem, loading: list.length > 0 && !list.some(cached), omitted, earlier: list.some(s => cached(s)?.earlier),
    // How many of the sessions have been read so far.
    read: list.filter(cached).length };
}
