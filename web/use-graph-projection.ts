import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import type { GraphFile, GraphTurn, KernelCellFiles, ScriptAstSummary } from '../src/work-graph.js';

export type ServerGraphProjection = RhoOutput<'project.graph.read'>;

export interface ServerClaimSummary {
  id: string;
  lineId: string;
  kind: 'finding' | 'choice';
  text: string;
  ground: 'made' | 'named' | 'none';
  paths: string[];
  writtenStepId: string | null;
  substantiveAt: string | null;
  stale: boolean;
  staleFiles: Array<{
    path: string;
    reason: 'kept' | 'written';
    boundResourceUri: string | null;
    latestResourceUri: string | null;
    changedByStep: {
      stepId: string;
      title: string;
      at: number;
      verb: string;
      basis: string;
    } | null;
  }>;
  quote?: { type: 'TextQuoteSelector'; exact: string; prefix: string; suffix: string };
}

export interface ServerGraphSearchHit {
  id: string;
  kind: 'line' | 'talk' | 'ask' | 'activity' | 'step' | 'file' | 'claim';
  title: string;
  path?: string;
  lineId?: string;
  snippet: string;
  score: number;
  at?: string | null;
}

export interface ServerGraphOverviewSummary {
  revision: string;
  topology: string;
  staleClaims: ServerClaimSummary[];
  openTodos: Array<{ lineId: string; lineTitle: string; text: string }>;
}

export interface BrowserGraphProjectionState {
  supported: boolean;
  graphReadSupported: boolean;
  loading: boolean;
  problem: string;
  revision: string;
  turns: GraphTurn[];
  files: GraphFile[];
  cells: KernelCellFiles[];
  scriptAst: Map<string, ScriptAstSummary>;
  notesText: string;
  claims: ServerClaimSummary[];
  claimsById: Map<string, ServerClaimSummary>;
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
  const graphReadSupported = snapshot.catalog.operations.some(
    o => o.method === 'graph.read' && o.authorized && o.state === 'available',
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

  const claims = useMemo(() => ((current?.claims ?? []) as unknown as ServerClaimSummary[]), [current?.revision]);

  const claimsById = useMemo(() => {
    const map = new Map<string, ServerClaimSummary>();
    for (const c of claims) {
      if (typeof c?.id === 'string') map.set(c.id, c);
    }
    return map;
  }, [claims]);

  return {
    supported,
    graphReadSupported,
    loading: supported && current === null && !problem,
    problem,
    revision: current?.revision ?? '',
    turns: (current?.turns ?? []) as unknown as GraphTurn[],
    files: (current?.files ?? []) as unknown as GraphFile[],
    cells: (current?.cells ?? []) as unknown as KernelCellFiles[],
    scriptAst,
    notesText: current?.notesText ?? '',
    claims,
    claimsById,
  };
}

export async function searchGraphServer(
  client: BrowserClient,
  projectId: string,
  query: string,
  limit = 30,
): Promise<{ hits: ServerGraphSearchHit[]; totalHits: number }> {
  const res = await client.call('graph.read', { projectId, mode: 'search', query, limit } as any) as any;
  return {
    hits: Array.isArray(res?.hits) ? (res.hits as ServerGraphSearchHit[]) : [],
    totalHits: typeof res?.totalHits === 'number' ? res.totalHits : 0,
  };
}

export async function readGraphOverviewServer(
  client: BrowserClient,
  projectId: string,
): Promise<ServerGraphOverviewSummary | null> {
  const res = await client.call('graph.read', { projectId, mode: 'overview', limit: 50 } as any) as any;
  if (!res || typeof res.topology !== 'string') return null;
  return {
    revision: String(res.revision ?? ''),
    topology: String(res.topology),
    staleClaims: Array.isArray(res.staleClaims) ? (res.staleClaims as ServerClaimSummary[]) : [],
    openTodos: Array.isArray(res.openTodos) ? (res.openTodos as Array<{ lineId: string; lineTitle: string; text: string }>) : [],
  };
}
