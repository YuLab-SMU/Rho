import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contract.generated.js';
import type { GraphFile, GraphTurn, KernelCellFiles, ScriptAstSummary } from '../src/work-graph.js';

export type ServerGraphProjection = RhoOutput<'project.graph.read'>;

export interface BrowserGraphProjectionState {
  supported: boolean;
  loading: boolean;
  problem: string;
  revision: string;
  turns: GraphTurn[];
  files: GraphFile[];
  cells: KernelCellFiles[];
  scriptAst: Map<string, ScriptAstSummary>;
  notesText: string;
  claimsById: Map<string, any>;
}

// Single-request homogeneous browser graph loader (`project.graph.read`).
// Replaces N+1 `conversation.read` / `agent.sessions.read` / `kernel.read` / `console.terminal.commands`
// pagination waterfalls with one server-computed projection, refreshing on SSE snapshot cursor updates.
export function useGraphProjection(
  client: BrowserClient,
  snapshot: WorkspaceSnapshot,
  agentRunning: boolean,
): BrowserGraphProjectionState {
  const supported = snapshot.catalog.operations.some(
    o => o.method === 'project.graph.read' && o.authorized && o.state === 'available',
  );
  const [data, setData] = useState<{ projectId: string; value: ServerGraphProjection } | null>(null);
  const [problem, setProblem] = useState('');
  const inFlight = useRef(false);
  const pendingRefresh = useRef(false);

  useEffect(() => {
    if (!supported) return;
    let alive = true;
    const projectId = snapshot.project.id;

    const load = async () => {
      if (!alive) return;
      if (inFlight.current) {
        pendingRefresh.current = true;
        return;
      }
      inFlight.current = true;
      pendingRefresh.current = false;
      try {
        const value = await client.call('project.graph.read', { projectId });
        if (!alive) return;
        setData({ projectId, value });
        setProblem('');
      } catch (err) {
        if (!alive) return;
        setProblem(err instanceof Error ? err.message : 'Work graph projection could not be read.');
      } finally {
        inFlight.current = false;
        if (alive && pendingRefresh.current) {
          pendingRefresh.current = false;
          setTimeout(() => { if (alive) void load(); }, 250);
        }
      }
    };

    void load();
    const timer = agentRunning
      ? setInterval(() => { if (!document.hidden) void load(); }, 1200)
      : undefined;
    return () => {
      alive = false;
      if (timer) clearInterval(timer);
    };
  }, [client, supported, snapshot.project.id, snapshot.cursor, agentRunning]);

  const current = data?.projectId === snapshot.project.id ? data.value : null;

  const scriptAst = useMemo(() => {
    const map = new Map<string, ScriptAstSummary>();
    if (current?.scriptAst && typeof current.scriptAst === 'object') {
      for (const [k, v] of Object.entries(current.scriptAst as Record<string, ScriptAstSummary>)) {
        if (v && Array.isArray(v.staticReads) && Array.isArray(v.staticWrites)) map.set(k, v);
      }
    }
    return map;
  }, [current?.revision]);

  const claimsById = useMemo(() => {
    const map = new Map<string, any>();
    for (const c of (current?.claims ?? []) as any[]) {
      if (typeof c?.id === 'string') map.set(c.id, c);
    }
    return map;
  }, [current?.revision]);

  return {
    supported,
    loading: supported && current === null && !problem,
    problem,
    revision: current?.revision ?? '',
    turns: (current?.turns ?? []) as unknown as GraphTurn[],
    files: (current?.files ?? []) as unknown as GraphFile[],
    cells: (current?.cells ?? []) as unknown as KernelCellFiles[],
    scriptAst,
    notesText: current?.notesText ?? '',
    claimsById,
  };
}
