// Transport-only reconciliation: no Node filesystem, connection file or DOM.
import type { RhoInput, RhoOutput } from './contracts/contract.generated.js';

// Old clients keep the complete response by default.
export type FullSnapshotInput = RhoInput<'observation.snapshot'> & { knownCatalogDigest?: never; parts?: never; after?: never };
export type FullSnapshot = Extract<RhoOutput<'observation.snapshot'>, { catalog: unknown }>;
// Local refresh hints are independent of the observation resume point and
// must never be sent as resource versions.
export type WorkspaceSnapshot = FullSnapshot & { workspaceCursor?: number; externalCursor?: number;
  kernelCursor?: number; refreshBase?: number; refreshes?: Record<string, number> };

// These local counters survive coalescing and advance on a resnapshot even
// when the service cursor has not moved. They are never resource versions.
export function refreshKey(snapshot: WorkspaceSnapshot | null | undefined, ...types: string[]) {
  if (!snapshot) return 0;
  return Math.max(snapshot.refreshBase ?? snapshot.cursor, snapshot.refreshes?.['capability.changed'] ?? 0,
    ...types.map(type => snapshot.refreshes?.[type] ?? 0));
}
export const operationEvents = ['operation.accepted', 'operation.delivery', 'operation.cancel-requested', 'operation.observed'];
export const graphEvents = [...operationEvents, 'conversation.changed', 'kernel.changed', 'console.changed',
  'document.changed', 'notes.changed', 'resource.changed', 'project.files.changed', 'project.sources.changed', 'annotation.changed', 'external'];
export interface ConversationDelta {
  baseVersion?: number; structureRevision?: number; seq?: number;
  projectId: string; conversationId: string; turnId: string; index: number;
  offset: number; text: string; at: string; id?: string;
}
type ObservationEvent = { cursor?: number; type: string; subject?: string };
export interface ObservationTransport<T extends { cursor: number }> {
  snapshot(signal?: AbortSignal, previous?: T, event?: ObservationEvent): Promise<T>;
  events(after: number, signal?: AbortSignal): AsyncIterable<ObservationEvent>;
}
export const observationLimits = { maxReconnects: 8, reconnectDelayMs: 250, maxBufferedEventBytes: 65536 };
export class ObservationClient<T extends { cursor: number }> {
  limits: typeof observationLimits;
  constructor(public transport: ObservationTransport<T>, limits: Partial<typeof observationLimits> = {}) { this.limits = { ...observationLimits, ...limits }; }
  async *observe(signal?: AbortSignal): AsyncGenerator<T> {
    let reconnects = 0;
    while (!signal?.aborted) {
      try {
        let snapshot = await this.transport.snapshot(signal);
        // The budget counts failures in a row: a tab open for days reconnects after each drop.
        reconnects = 0;
        yield snapshot;
        for await (const event of this.transport.events(snapshot.cursor, signal)) {
          if (signal?.aborted) return;
          if (event.type === 'gap') break;
          if (event.cursor !== undefined && event.cursor <= snapshot.cursor) continue;
          snapshot = await this.transport.snapshot(signal, snapshot, event); yield snapshot;
        }
      } catch (error: any) {
        if (signal?.aborted) return;
        if (error?.fatal || reconnects >= this.limits.maxReconnects) throw error;
      }
      if (reconnects++ >= this.limits.maxReconnects) throw new Error('Observation reconnect budget reached; owner state is retained. Reconnect explicitly.');
      if (this.limits.reconnectDelayMs) await new Promise(resolve => setTimeout(resolve, this.limits.reconnectDelayMs));
    }
  }
}
// Read bursts share a trailing observation. Cancellation releases the timer
// when the view closes, including while the service is unreachable.
function waitForRead(ms: number, signal?: AbortSignal) {
  return new Promise<void>(resolve => {
    function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve(); }
    const timer = setTimeout(done, ms);
    signal?.addEventListener('abort', done, { once: true });
  });
}

export function httpObservation(url: string, token: string | undefined, projectId: string, maxBufferedEventBytes = observationLimits.maxBufferedEventBytes,
  fetcher: typeof fetch = fetch, delta?: (event: ConversationDelta) => void, generation = { value: 0 }): ObservationTransport<WorkspaceSnapshot> {
  // A tab opened on this machine is authorized by the same-origin request itself; only an
  // explicitly narrowed link carries a credential.
  const headers: Record<string, string> = token ? { authorization: 'Bearer ' + token } : {};
  let nextRead = 0, nextExternal = 0;
  return {
    async snapshot(signal, previous, event) {
      const knownCatalogDigest = previous?.catalogDigest;
      let activityAfter: number | undefined, includeHost: true | undefined;
      if (knownCatalogDigest && event?.type === 'activity.changed') {
        const wait = nextRead - performance.now();
        if (wait > 0) await waitForRead(wait, signal);
        signal?.throwIfAborted();
        const now = performance.now();
        nextRead = now + 1000;
        // Keep observing external files and native state during long bursts.
        if (event.subject === 'document.read') activityAfter = previous.cursor;
        if (now >= nextExternal) includeHost = true;
      }
      const after = knownCatalogDigest && activityAfter === undefined ? previous?.cursor : undefined;
      const external = performance.now() >= nextExternal;
      const parts = after !== undefined && external ? ['host'] : undefined;
      const response = await fetcher(new URL('/api/v2/observation.snapshot', url), { method: 'POST', credentials: 'omit', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ projectId, knownCatalogDigest, activityAfter, includeHost, after, parts }), signal });
      const envelope: any = await response.json();
      if (!envelope.ok) throw Object.assign(new Error(envelope.error.message), { kind: envelope.error.kind, fatal: ['unauthorized', 'scope', 'origin'].includes(envelope.error.kind) });
      const value: RhoOutput<'observation.snapshot'> = envelope.value;
      if ('refresh' in value) {
        if (!previous || !knownCatalogDigest || value.catalogDigest !== knownCatalogDigest) throw new Error('Observation catalog changed. Resnapshot required.');
        if (value.refresh === 'parts') {
          const { refresh, changes, ...updated } = value;
          if (after === undefined || value.cursor <= after) throw Error('Invalid observation interval.');
          const refreshes = { ...previous.refreshes };
          const revision = ++generation.value;
          for (const type of changes) refreshes[type] = revision;
          if (external) {
            nextExternal = performance.now() + 5000;
            refreshes.external = revision;
          }
          return { ...previous, ...updated, refreshes, workspaceCursor: undefined,
            externalCursor: external ? value.cursor : previous.externalCursor ?? previous.cursor };
        }
        if (value.refresh === 'activity') {
          if (activityAfter === undefined || value.cursor <= activityAfter) throw new Error('Invalid activity interval. Resnapshot required.');
          if (value.host) nextExternal = performance.now() + 5000;
          return {
            ...previous, refreshes: { ...previous.refreshes, 'activity.changed': ++generation.value,
              ...(value.host ? { external: generation.value } : {}) }, cursor: value.cursor, agents: value.agents, activity: value.activity,
            workspaceCursor: previous.workspaceCursor ?? previous.cursor,
            externalCursor: value.host ? value.cursor : previous.externalCursor ?? previous.cursor,
            host: value.host ?? previous.host,
          };
        }
        const { refresh, ...workspace } = value;
        nextExternal = performance.now() + 5000;
        return { ...workspace, catalog: previous.catalog, refreshBase: ++generation.value };
      }
      nextExternal = performance.now() + 5000;
      return { ...value, refreshBase: ++generation.value };
    },
    async *events(after, signal) {
      const response = await fetcher(new URL('/api/v2/events?' + new URLSearchParams({ projectId, after: String(after), ...(delta ? { conversationDelta: '2' } : {}) }), url), { headers, credentials: 'omit', signal });
      if (!response.ok || !response.body) {
        const result: any = await response.json();
        throw Object.assign(new Error(result.error?.message ?? 'Observation stream unavailable.'), { kind: result.error?.kind, fatal: ['unauthorized', 'scope', 'origin'].includes(result.error?.kind) });
      }
      const reader = response.body.getReader(), decoder = new TextDecoder();
      let buffer = '';
      try {
        for (;;) {
          const chunk = await reader.read(); if (chunk.done) return;
          buffer += decoder.decode(chunk.value, { stream: true });

          let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            if (new TextEncoder().encode(frame).length > maxBufferedEventBytes) throw Error('Event buffer limit exceeded; resnapshot required.');
            const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
            if (!data) continue;
            const type = frame.split('\n').find(line => line.startsWith('event: '))?.slice(7) ?? 'invalidated';
            const payload = JSON.parse(data);
            if (type === 'conversation.delta') {
              if (payload.projectId === projectId) delta?.(payload);
            } else yield { ...payload, type };
          }
          if (new TextEncoder().encode(buffer).length > maxBufferedEventBytes) throw Error('Event buffer limit exceeded; resnapshot required.');
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    }
  };
}
