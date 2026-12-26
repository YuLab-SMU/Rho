import { uiText } from './i18n/messages.js';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { ShellServices } from '../src/ui-contract.js';
import { fileRef, reviewPath, type Entry, type Ref } from '../src/recorded-files.js';
import { tablePath } from './sources.js';

export interface TableCompareIntent {
  projectId: string;
  targetPath: string;
  rightRef: Ref;
  leftRef: Ref;
  leftLabel: string;
  claimId?: string;
  seq: number;
}

type StaleClaim = Parameters<NonNullable<ShellServices['compareStaleClaim']>>[0];

export function staleTable(claim: StaleClaim, snapshot: WorkspaceSnapshot) {
  const file = claim.staleFiles.find(f => tablePath(f.path));
  if (!file) return null;
  const path = file.path;
  const versions = claim.fileVersions?.find(f => f.path === path);
  const before = versions?.boundSha256, after = versions?.currentSha256;
  if (!after) return { path, problem: uiText("The current table could not be verified. Check the file and try again.") };
  if (!before || before === after) return { path, problem: uiText("No distinct earlier table could be verified.") };

  // Prefer the recorded declaration. A matching capture proves content only.
  const bound = parseResourceUri(file.boundResourceUri);
  const matches = snapshot.resources.filter(r => {
    if (r.availability !== 'available' || reviewPath(r) !== path || r.version !== before) return false;
    const origin = (r.provenance as { source?: string }).source;
    // A live registration would recheck the already overwritten source.
    return (r.kind === 'table' && r.path !== path) || (r.kind === 'file' && origin === 'captured-observation');
  });
  const saved = matches.find(r => r.id === bound?.id && r.version === bound.version)
    ?? matches.find(r => r.kind === 'table') ?? matches[0];
  const source = saved ?? versions?.matchingCopy;
  if (!source) return { path, problem: uiText("No matching earlier table is available. Open Graph to inspect the file history.") };
  return { path, before, after, source };
}

export async function comparisonSource(client: BrowserClient, projectId: string, source: Entry | string, expectedDigest: string) {
  if (typeof source === 'string') return client.call('agent.activity.capture', { projectId, path: source, expectedDigest });
  if (source.kind === 'table') return source;
  return client.call('project.tableSnapshot', { projectId, resource: fileRef(source) });
}

const COMPARE_CHANNEL_NAME = 'rho.table-compare.v2';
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

export function consumeTableCompare(projectId: string, targetPath: string, id: string, version: string): TableCompareIntent | null {
  const match = peekTableCompare(projectId, targetPath);
  if (!match?.leftRef || match.rightRef?.id !== id || match.rightRef.version !== version || match.leftRef.version === version) return null;
  pending = null;
  return match;
}

export function subscribeTableCompare(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}
