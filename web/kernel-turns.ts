import { useEffect, useMemo, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { notebookWork } from '../src/kernel-work.js';
import { notebookNames } from './explore.js';
import { terminalName } from './terminal-turns.js';
import type { EventMark } from '../src/timeline-events.js';
import type { GraphTurn } from '../src/work-graph.js';

type Cell = RhoOutput<'kernel.read'>['cells'][number];
export const notebookReadLimits = { cells: 500 };

export function useNotebookRecords(client: BrowserClient, snapshot: WorkspaceSnapshot, enabled: boolean) {
  const available = enabled && snapshot.catalog.operations.some(o => o.method === 'kernel.read' && o.state === 'available' && o.authorized);
  const [project, setProject] = useState(snapshot.project.id);
  const [state, setState] = useState<{ cells: Cell[]; omitted: number; loading: boolean; problem: string }>({ cells: [], omitted: 0, loading: available, problem: '' });
  useEffect(() => {
    if (!available || project !== snapshot.project.id) {
      setProject(snapshot.project.id);
      setState({ cells: [], omitted: 0, loading: available, problem: '' });
      return;
    }
    let live = true;
    setState(previous => ({ ...previous, loading: true, problem: '' }));
    client.call('kernel.read', { projectId: snapshot.project.id, limit: notebookReadLimits.cells }).then(read => {
      if (live) setState({ cells: read.cells, omitted: read.omitted, loading: false, problem: '' });
    }, error => {
      if (live) setState(previous => ({ ...previous, loading: false, problem: error instanceof Error ? error.message : 'The Notebook work could not be read.' }));
    });
    return () => { live = false; };
  }, [available, client, snapshot.cursor, snapshot.project.id, project]);
  return available && project === snapshot.project.id ? state : { cells: [], omitted: 0, loading: available, problem: '' };
}

// The kernel keeps the person's Notebook cells outside Agent conversations. Read
// that record and expose the same presentation turns the Graph already consumes.
export function useNotebookTurns(client: BrowserClient, snapshot: WorkspaceSnapshot, turns: GraphTurn[]) {
  const state = useNotebookRecords(client, snapshot, true);
  const owners = useMemo(() => (snapshot.conversations ?? []).map(c => ({ conversationId: c.conversationId, principal: c.principal ?? null })), [snapshot.conversations]);
  const principalName = terminalName(snapshot);
  const notebookTurns = useMemo(() => notebookWork(state.cells, notebookNames(snapshot.compositions), {
    includeExternal: true,
    existingTurns: turns,
    owners,
    principalName,
  }), [state.cells, snapshot.compositions, turns, owners, snapshot.agents]);
  return { turns: [...turns, ...notebookTurns], loading: state.loading, problem: state.problem, omitted: state.omitted };
}

// Once a Notebook cell is represented as a Graph step, its plugin timeline mark is
// the same fact and must not be drawn a second time below the graph.
export function withoutGraphNotebookMarks(marks: readonly EventMark[], turns: readonly GraphTurn[]) {
  const cells = new Set(turns.flatMap(t => t.kernelCells ?? []));
  return marks.filter(mark => !(mark.source === 'kernel.events' && cells.has(mark.key.slice('kernel.events:'.length))));
}
