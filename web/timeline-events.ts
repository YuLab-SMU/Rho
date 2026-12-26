import { uiText } from './i18n/messages.js';
import { refreshKey } from '../src/observation.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { eventMarks, type EventMark, type LaneOwner, type SourcedEvent } from '../src/timeline-events.js';
import { agentName } from './agent-now.js';
import { agentDisplayName } from './brand-marks.js';
import type { GraphTurn } from '../src/work-graph.js';

// The protected resources are the service and this tab: each plugin's newest events, read
// again when the project's records move, no more often than readMs.
export const eventLimits = { events: 200, readMs: 1000 };

// The reads plugins name for the timeline, each available and granted to this tab.
export function eventSources(snapshot: WorkspaceSnapshot) {
  return snapshot.catalog.plugins.flatMap(p => p.timeline && snapshot.catalog.operations.some(o => o.method === p.timeline && o.state === 'available' && o.authorized) ? [p.timeline] : []);
}

// What the plugins say was done, as marks in the lanes of whoever did it.
export function useEventMarks(client: BrowserClient, snapshot: WorkspaceSnapshot, turns: GraphTurn[] = []): { marks: EventMark[]; problem: string } {
  const sources = eventSources(snapshot), key = sources.join(',');
  const [events, setEvents] = useState<SourcedEvent[]>([]), [problem, setProblem] = useState('');
  // A read that started earlier than the one shown is not shown; one in flight still lands
  // while the records keep moving.
  const seen = useRef(new Map<string, number>()), last = useRef(0);
  useEffect(() => {
    seen.current = new Map();
    last.current = 0;
    setEvents([]);
  }, [client, snapshot.project.id, key]);
  useEffect(() => {
    if (!sources.length) return;
    const observed = seen.current;
    const wanted = sources.map(source => ({ source, stamp: refreshKey(snapshot, source === 'kernel.events' ? 'kernel.changed' : 'console.changed') }))
      .filter(item => seen.current.get(item.source) !== item.stamp);
    if (!wanted.length) return;
    const timer = setTimeout(() => {
      last.current = Date.now();
      for (const { source, stamp } of wanted) {
        const project = snapshot.project.id;
        seen.current.set(source, stamp);
        client.call(source as 'kernel.events', { projectId: project, limit: eventLimits.events })
          .then(read => {
            if (seen.current !== observed || observed.get(source) !== stamp) return;
            setEvents(old => [...old.filter(e => e.source !== source), ...read.events.map(e => ({ ...e, source }))]);
            setProblem('');
          }, error => {
            if (seen.current !== observed || observed.get(source) !== stamp) return;
            seen.current.delete(source);
            setProblem(error instanceof Error ? error.message : uiText("What was run could not be read."));
          });
      }
    }, Math.max(0, last.current + eventLimits.readMs - Date.now()));
    return () => clearTimeout(timer);
  }, [client, snapshot.project.id, refreshKey(snapshot, 'kernel.changed', 'console.changed'), key]);
  // An Agent the person connected (Claude Code in a terminal, WorkBuddy) has no conversation
  // record of its own here: what it did that no session's record names goes under its name.
  const owners: LaneOwner[] = useMemo(() => [...(snapshot.conversations ?? []).map(c => ({ conversationId: c.conversationId, principal: c.principal, title: c.agentTitle || c.title, agent: agentName(c.client) })),
    ...turns.filter(t => t.external).map(t => ({ conversationId: t.conversationId, principal: null, title: t.conversationTitle, agent: t.agent, eventKeys: (t.kernelCells ?? []).map(id => 'kernel.events:' + id) })),
    ...(snapshot.agents ?? []).filter(a => !a.conversationId).map(a => { const name = agentDisplayName(a.label ?? 'Agent'); return { conversationId: a.principal, principal: a.principal, title: name, agent: name }; })], [snapshot.conversations, snapshot.agents, turns]);
  const marks = useMemo(() => eventMarks(events, owners, Date.now()), [events, owners]);
  return { marks, problem };
}
