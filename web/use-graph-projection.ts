import { uiText } from './i18n/messages.js';
import { refreshKey, graphEvents } from '../src/observation.js';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { RhoOutput } from '../src/contracts/contract.generated.js';
import { buildWorkGraph, GraphAnalysis, graphScopeKey, type GraphFile, type GraphTurn, type KernelCellFiles, type ScriptAstSummary, type WorkGraph } from '../src/work-graph.js';
import { kindOf, type ProjectFiles } from './sources.js';
import type { PerspectiveSummary } from '../src/perspective.js';
import type { CoordinationEvent, SceneSignals } from '../src/graph/coordination-store.js';
import { computeBrowserGrantFingerprint } from '../src/graph/evidence-deps.js';

// Optional coverage from the local projection. Older servers omit it.
export type ServerGraphProjection = Extract<RhoOutput<'project.graph.read'>, { turns: unknown }> & {
  observationIssues?: string[];
};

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
  consistency?: import('../src/work-layers.js').Claim['consistency'];
  choiceStatus?: import('../src/work-layers.js').Claim['choiceStatus'];
  alternatives?: import('../src/work-layers.js').Claim['alternatives'];
  fileVersions?: import('../src/notes-meaning.js').ClaimFileVersion[];
  staleFiles: Array<{
    path: string;
    reason: 'kept' | 'written' | 'unverified';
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

export interface ServerOverviewStaleClaim {
  id: string;
  lineId: string;
  kind: 'finding' | 'choice';
  preview: string;
  stalePaths: string[];
}

export interface ServerGraphOverviewSummary {
  revision: string;
  topology: string;
  staleClaims: ServerOverviewStaleClaim[];
  staleClaimsTotal: number;
  openTodos: Array<{ lineId: string; lineTitle?: string; text: string }>;
}

export interface BrowserGraphProjectionState {
  grantKey: string;
  supported: boolean;
  graphReadSupported: boolean;
  loading: boolean;
  problem: string;
  revision: string;
  turns: GraphTurn[];
  files: GraphFile[];
  partialFolders: string[] | null;
  truncationDetails?: ServerGraphProjection['truncationDetails'];
  observationIssues: string[];
  cells: KernelCellFiles[];
  scriptAst: Map<string, ScriptAstSummary>;
  notesText: string;
  claims: ServerClaimSummary[];
  claimsById: Map<string, ServerClaimSummary>;
  perspective: PerspectiveSummary | null;
  agentDigest: string;
  coordinationEvents: CoordinationEvent[];
  coordinationTruncated: boolean;
  sceneSignals: SceneSignals | null;
}

// The overview strip and the full graph observe the same inputs. Snapshot
// objects also change on unrelated activity such as selecting a conversation.
export function useWorkGraph(
  snapshot: WorkspaceSnapshot, files: ProjectFiles, projection: BrowserGraphProjectionState, turns: GraphTurn[],
  fold?: (graph: WorkGraph) => WorkGraph,
) {
  const { grantKey, supported, cells, scriptAst } = projection;
  const scope = graphScopeKey(snapshot.project);
  const project = useMemo(() => ({ root: snapshot.project.root, sources: snapshot.project.sources }), [scope]);
  const analysis = useMemo(() => new GraphAnalysis(), [grantKey, project]);
  const graphFiles = useMemo(() => supported && projection.files.length ? projection.files
    : files.files.map(({ path, bytes, modifiedAt, category }) => ({ path, bytes, modifiedAt, category })), [supported, projection.files, files.files]);
  return useMemo(() => {
    const now = Date.now();
    const graph = buildWorkGraph({ turns, files: graphFiles, project, kindOf, analysis, now, ...(supported ? { cells, scriptAst } : {}) });
    return { graph: fold ? fold(graph) : graph, graphFiles, project, analysis, now };
  }, [turns, graphFiles, project, analysis, supported, cells, scriptAst, fold]);
}

const empty: never[] = [];

// The revision also covers non-graph information (e.g. pane visibility).
// Compare only the small wire metadata. Never serialize the turn history.
function retainInputs(previous: ServerGraphProjection, next: ServerGraphProjection) {
  if (next.turns.length === previous.turns.length && next.turns.every((t, i) => t === previous.turns[i])) {
    next.turns = previous.turns;
  }
  for (const key of ['files', 'cells', 'scriptAst', 'claims', 'coordinationEvents', 'sceneSignals'] as const) {
    if (JSON.stringify(previous[key]) === JSON.stringify(next[key])) Object.assign(next, { [key]: previous[key] });
  }
}

// Single-request homogeneous browser graph loader (`project.graph.read`).
// Replaces N+1 `conversation.read` / `agent.sessions.read` / `kernel.read` / `console.terminal.commands`
// pagination waterfalls with one server-computed projection, refreshing on SSE snapshot cursor updates.
export function useGraphProjection(
  client: BrowserClient,
  snapshot: WorkspaceSnapshot,
  agentRunning: boolean,
  poll = true,
): BrowserGraphProjectionState {
  const cursor = refreshKey(snapshot, ...graphEvents);
  const supported = snapshot.catalog.operations.some(
    o => o.method === 'project.graph.read' && o.authorized && o.state === 'available',
  );
  const graphReadSupported = snapshot.catalog.operations.some(
    o => o.method === 'graph.read' && o.authorized && o.state === 'available',
  );
  const grant = useMemo(() => computeBrowserGrantFingerprint(snapshot), [snapshot]);
  const scope = useMemo(() => ({ client, grant, supported }), [client, grant, supported]);
  const [data, setData] = useState<{ scope: typeof scope; value: ServerGraphProjection } | null>(null);
  const [problem, setProblem] = useState('');
  const requestRefreshRef = useRef<((periodic?: boolean) => void) | null>(null);
  const lastCursorRef = useRef<number | undefined>(undefined);

  // Project-scoped request loop: survives SSE cursor updates so an in-flight initial load
  // renders immediately on arrival and reliably drains any coalesced pending refresh.
  useEffect(() => {
    setProblem('');
    setData(null);
    if (!supported) {
      requestRefreshRef.current = null;
      return;
    }
    let alive = true;
    let inFlight = false;
    let pendingRefresh = false;
    let knownRevision: string | undefined;
    let previous: ServerGraphProjection | undefined;
    let turnsByDigest = new Map<string, ServerGraphProjection['turns'][number]>();
    let retryTimer: ReturnType<typeof setTimeout> | undefined;
    const projectId = snapshot.project.id;

    const scheduleRefresh = (periodic = false) => {
      if (!alive) return;
      // Slow reads may span multiple ticks. Only a new cursor warrants
      // another request immediately after the current one settles.
      if (periodic && (inFlight || retryTimer)) return;
      if (inFlight) {
        pendingRefresh = true;
        return;
      }
      if (retryTimer) {
        clearTimeout(retryTimer);
        retryTimer = undefined;
      }
      void load();
    };

    const load = async () => {
      if (!alive) return;
      if (inFlight) {
        pendingRefresh = true;
        return;
      }
      inFlight = true;
      pendingRefresh = false;
      try {
        const value = await client.call('project.graph.read', { projectId, knownRevision, knownTurns: [...turnsByDigest.keys()] });
        if (!alive) return;
        if ('turns' in value) {
          let index = 0;
          const retained = new Map<string, ServerGraphProjection['turns'][number]>();
          const turns = value.turnOrder?.map(key => {
            const turn = turnsByDigest.get(key) ?? value.turns[index++];
            if (!turn) throw Error(uiText("Incomplete graph history."));
            if (retained.size < 4096) retained.set(key, turn);
            return turn;
          }) ?? value.turns;
          if (value.turnOrder && index !== value.turns.length) throw Error(uiText("Unexpected graph history."));
          turnsByDigest = retained;
          knownRevision = value.revision;
          const next = { ...value, turns };
          if (previous) retainInputs(previous, next);
          previous = next;
          setData({ scope, value: next });
        }
        setProblem('');
      } catch (err) {
        if (!alive) return;
        setProblem(err instanceof Error ? err.message : uiText("Work graph projection could not be read."));
      } finally {
        inFlight = false;
        if (alive && pendingRefresh) {
          pendingRefresh = false;
          retryTimer = setTimeout(() => {
            retryTimer = undefined;
            if (alive) void load();
          }, 250);
        }
      }
    };

    requestRefreshRef.current = scheduleRefresh;
    lastCursorRef.current = cursor;
    void load();

    return () => {
      alive = false;
      if (retryTimer) clearTimeout(retryTimer);
      if (requestRefreshRef.current === scheduleRefresh) requestRefreshRef.current = null;
    };
  }, [scope]);

  // Cursor invalidation trigger: pokes the active project loop without tearing down in-flight loads.
  useEffect(() => {
    if (!supported) return;
    if (lastCursorRef.current === cursor) return;
    lastCursorRef.current = cursor;
    requestRefreshRef.current?.();
  }, [supported, cursor]);

  // Periodic refresh while Graph is visible: fast (1.2s) during active turns, gentle (4s)
  // while idle so external CLI `rho file write` conflicts and handoff receipts surface live
  // via cheap `knownRevision` -> `{ unchanged: true }` checks without reloading.
  useEffect(() => {
    if (!supported || !poll) return;
    const intervalMs = agentRunning ? 1200 : 4000;
    const timer = setInterval(() => {
      if (!document.hidden) requestRefreshRef.current?.(true);
    }, intervalMs);
    return () => clearInterval(timer);
  }, [supported, agentRunning, poll]);

  const current = data?.scope === scope ? data.value : null;

  const scriptAst = useMemo(() => {
    const map = new Map<string, ScriptAstSummary>();
    if (current?.scriptAst && typeof current.scriptAst === 'object') {
      for (const [k, v] of Object.entries(current.scriptAst as Record<string, ScriptAstSummary>)) {
        if (v && Array.isArray(v.staticReads) && Array.isArray(v.staticWrites)) map.set(k, v);
      }
    }
    return map;
  }, [current?.scriptAst]);

  const claims = (current?.claims ?? empty) as unknown as ServerClaimSummary[];

  const claimsById = useMemo(() => {
    const map = new Map<string, ServerClaimSummary>();
    for (const c of claims) {
      if (typeof c?.id === 'string') map.set(c.id, c);
    }
    return map;
  }, [claims]);

  return {
    grantKey: grant,
    supported,
    graphReadSupported,
    loading: supported && current === null && !problem,
    problem,
    revision: current?.revision ?? '',
    turns: (current?.turns ?? empty) as unknown as GraphTurn[],
    files: (current?.files ?? empty) as unknown as GraphFile[],
    observationIssues: current?.observationIssues ?? [],
    truncationDetails: current?.truncationDetails,
    partialFolders: current?.filesTruncated ? current.truncatedDirs ?? [] : null,
    cells: (current?.cells ?? empty) as unknown as KernelCellFiles[],
    scriptAst,
    notesText: current?.notesText ?? '',
    claims,
    claimsById,
    perspective: ((current as any)?.perspective ?? null) as PerspectiveSummary | null,
    agentDigest: typeof (current as any)?.agentDigest === 'string' ? (current as any).agentDigest : '',
    coordinationEvents: Array.isArray(current?.coordinationEvents) ? current.coordinationEvents as CoordinationEvent[] : empty,
    coordinationTruncated: Boolean((current as any)?.coordinationTruncated),
    sceneSignals: ((current as any)?.sceneSignals ?? null) as SceneSignals | null,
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
  const rawStale = res.staleClaims;
  const staleItems: ServerOverviewStaleClaim[] = Array.isArray(rawStale)
    ? (rawStale as ServerClaimSummary[]).map(c => ({
        id: c.id,
        lineId: c.lineId,
        kind: c.kind,
        preview: c.text,
        stalePaths: (c.staleFiles ?? []).map(sf => sf.path),
      }))
    : Array.isArray(rawStale?.items)
      ? (rawStale.items as ServerOverviewStaleClaim[])
      : [];
  const staleClaimsTotal = typeof rawStale?.total === 'number' ? rawStale.total : staleItems.length;
  return {
    revision: String(res.revision ?? ''),
    topology: String(res.topology),
    staleClaims: staleItems,
    staleClaimsTotal,
    openTodos: Array.isArray(res.openTodos) ? (res.openTodos as Array<{ lineId: string; lineTitle?: string; text: string }>) : [],
  };
}
