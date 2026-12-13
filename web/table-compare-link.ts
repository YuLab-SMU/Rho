export interface TableCompareIntent {
  projectId: string;
  targetPath: string;
  leftRef?: { id: string; version: string };
  leftPath?: string;
  leftLabel?: string;
  seq: number;
}

const COMPARE_CHANNEL_NAME = 'rho.table-compare.v1';
const windowToken = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID()
  : Math.random().toString(36).slice(2);

let seq = 0;
let pending: TableCompareIntent | null = null;
const listeners = new Set<() => void>();

let channel: BroadcastChannel | null = null;
if (typeof BroadcastChannel !== 'undefined') {
  channel = new BroadcastChannel(COMPARE_CHANNEL_NAME);
  channel.onmessage = ev => {
    const msg = ev.data as { kind?: string; from?: string; intent?: TableCompareIntent } | null;
    if (!msg || msg.from === windowToken || msg.kind !== 'table.compare' || !msg.intent) return;
    seq = Math.max(seq, msg.intent.seq) + 1;
    pending = { ...msg.intent, seq };
    for (const fn of listeners) fn();
  };
}

export function parseResourceUri(uri: string | null | undefined): { id: string; version: string } | null {
  if (!uri) return null;
  const cleaned = uri.replace(/^rho:\/\/resource\//i, '').trim();
  const at = cleaned.indexOf('@');
  if (at <= 0) return null;
  const id = cleaned.slice(0, at);
  const version = cleaned.slice(at + 1);
  if (!/^[a-f0-9]{64}$/i.test(id) || !/^[a-f0-9]{64}$/i.test(version)) return null;
  return { id, version };
}

export function requestTableCompare(intent: Omit<TableCompareIntent, 'seq'>): TableCompareIntent {
  pending = { ...intent, seq: ++seq };
  for (const fn of listeners) fn();
  try { channel?.postMessage({ kind: 'table.compare', from: windowToken, intent: pending }); } catch {}
  return pending;
}

export function peekTableCompare(projectId: string, targetPath: string): TableCompareIntent | null {
  if (!pending) return null;
  if (pending.projectId !== projectId || pending.targetPath !== targetPath) return null;
  return pending;
}

export function consumeTableCompare(projectId: string, targetPath: string): TableCompareIntent | null {
  const match = peekTableCompare(projectId, targetPath);
  if (match) pending = null;
  return match;
}

export function subscribeTableCompare(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
