// Transport-only reconciliation: no Node filesystem, connection file or DOM.
import type { RhoInput, RhoOutput } from './contracts/contract.generated.js';

// Only an explicit catalog digest opts a caller into partial responses.
export type FullSnapshotInput = RhoInput<'observation.snapshot'> & { knownCatalogDigest?: never };
export type FullSnapshot = Extract<RhoOutput<'observation.snapshot'>, { catalog: unknown }>;
// Local refresh hints are independent of the observation resume point and
// must never be sent as resource versions.
export type WorkspaceSnapshot = FullSnapshot & { workspaceCursor?: number; externalCursor?: number };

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

export function httpObservation(url: string, token: string | undefined, projectId: string, maxBufferedEventBytes = observationLimits.maxBufferedEventBytes, fetcher: typeof fetch = fetch): ObservationTransport<WorkspaceSnapshot> {
  // A tab opened on this machine is authorized by the same-origin request itself; only an
  // explicitly narrowed link carries a credential.
  const headers: Record<string, string> = token ? { authorization: 'Bearer ' + token } : {};
  let nextRead = 0, nextExternal = 0;
  return {
    async snapshot(signal, previous, event) {
      const knownCatalogDigest = previous?.catalogDigest;
      let activityAfter: number | undefined, includeHost: true | undefined;
      if (knownCatalogDigest && event?.type === 'activity.changed' && event.subject === 'document.read') {
        const wait = nextRead - performance.now();
        if (wait > 0) await waitForRead(wait, signal);
        signal?.throwIfAborted();
        const now = performance.now();
        nextRead = now + 1000;
        // Keep observing external files and native state during long bursts.
        activityAfter = previous.cursor;
        if (now >= nextExternal) includeHost = true;
      }
      const response = await fetcher(new URL('/api/v2/observation.snapshot', url), { method: 'POST', credentials: 'omit', headers: { ...headers, 'content-type': 'application/json' }, body: JSON.stringify({ projectId, knownCatalogDigest, activityAfter, includeHost }), signal });
      const envelope: any = await response.json();
      if (!envelope.ok) throw Object.assign(new Error(envelope.error.message), { kind: envelope.error.kind, fatal: ['unauthorized', 'scope', 'origin'].includes(envelope.error.kind) });
      const value: RhoOutput<'observation.snapshot'> = envelope.value;
      if ('refresh' in value) {
        if (!previous || !knownCatalogDigest || value.catalogDigest !== knownCatalogDigest) throw new Error('Observation catalog changed. Resnapshot required.');
        if (value.refresh === 'activity') {
          if (activityAfter === undefined || value.cursor <= activityAfter) throw new Error('Invalid activity interval. Resnapshot required.');
          if (value.host) nextExternal = performance.now() + 5000;
          return {
            ...previous, cursor: value.cursor, agents: value.agents, activity: value.activity,
            workspaceCursor: previous.workspaceCursor ?? previous.cursor,
            externalCursor: value.host ? value.cursor : previous.externalCursor ?? previous.cursor,
            host: value.host ?? previous.host,
          };
        }
        const { refresh, ...workspace } = value;
        nextExternal = performance.now() + 5000;
        return { ...workspace, catalog: previous.catalog };
      }
      nextExternal = performance.now() + 5000;
      return value;
    },
    async *events(after, signal) {
      const response = await fetcher(new URL('/api/v2/events?' + new URLSearchParams({ projectId, after: String(after) }), url), { headers, credentials: 'omit', signal });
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
          if (new TextEncoder().encode(buffer).length > maxBufferedEventBytes) throw new Error('Event buffer limit exceeded; resnapshot required.');
          let end;
          while ((end = buffer.indexOf('\n\n')) >= 0) {
            const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
            const data = frame.split('\n').filter(line => line.startsWith('data: ')).map(line => line.slice(6)).join('\n');
            if (data) yield { ...JSON.parse(data), type: frame.split('\n').find(line => line.startsWith('event: '))?.slice(7) ?? 'invalidated' };
          }
        }
      } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
    }
  };
}
