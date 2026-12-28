import { confined, fileMetadata } from '@rho-workspace/plugin-contracts';
import fs from 'node:fs/promises';
import path from 'node:path';

import { sessionProducer } from '../session-identity.js';
import { workAgent } from '../external-work.js';
import type { GraphConversation } from './graph-inputs.js';
import type { PendingManagedOperation } from './hot-graph.js';

async function readJsonSafe<T>(filePath: string, fallback: T): Promise<T> {
  try {
    const raw = await fs.readFile(filePath, 'utf8');
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

// Pure cold disk inspection of `.rho/rho/operations/*.json` without waking or contacting any Core Host.
// Surfaces unconfirmed or `unknown` managed operations in `<rho_work_state_digest>` and `overview`.
export async function readColdManagedOperations(projectRoot: string, issues?: string[], metadata = fileMetadata): Promise<PendingManagedOperation[]> {
  const warn = () => {
    const message = 'Some operation records could not be read.';
    if (issues && !issues.includes(message)) issues.push(message);
  };
  let opsDir: string, names: string[];
  try {
    opsDir = await confined(projectRoot, metadata.rho + '/operations', true);
    names = (await metadata.names(opsDir)).filter(n => /^[a-f0-9]{64}\.json$/.test(n)).sort();
  } catch (error: any) {
    if (error.code !== 'ENOENT') warn();
    return [];
  }
  if (!names.length) return [];
  const pending: PendingManagedOperation[] = [];
  for (const name of names) {
    const op = await confined(projectRoot, metadata.rho + '/operations/' + name, true).then(file => metadata.readJson<any>(file, null)).catch(() => null);
    if (!op || typeof op.operationId !== 'string') { warn(); continue; }
    const confirmedTerminal = ['completed', 'failed'].includes(op.execution)
      || Boolean(op.native?.terminal)
      || Boolean(op.native?.status?.Finished);
    if (confirmedTerminal) continue;
    const needsRecon = ['answered', 'sending', 'unknown'].includes(op.delivery) || op.execution === 'unknown';
    if (!needsRecon) continue;
    // Cold reads never probe a Core Host socket (a stale `.rho/host.sock` survives SIGKILL),
    // so non-terminal persisted records are always surfaced as `unknown` or `unconfirmed`, never `active`.
    const status = (op.execution === 'unknown' || op.delivery === 'unknown')
      ? 'unknown'
      : 'unconfirmed';
    pending.push({
      operationId: op.operationId,
      action: typeof op.action === 'string' ? op.action : 'managed',
      execution: status,
      delivery: typeof op.delivery === 'string' ? op.delivery : 'unknown',
      ...(typeof op.acceptedAt === 'string' ? { acceptedAt: op.acceptedAt } : {}),
    });
  }
  pending.sort((a, b) => (b.acceptedAt ?? '').localeCompare(a.acceptedAt ?? '') || a.operationId.localeCompare(b.operationId));
  return pending;
}

export async function statColdRhoConversations(projectRoot: string, directory = '.rho/rho'): Promise<{ names: string[]; sig: string }> {
  const convDir = path.join(projectRoot, directory, 'conversations');
  let names: string[];
  try {
    names = (await fs.readdir(convDir)).filter(n => n.startsWith('c-') && n.endsWith('.json')).sort();
  } catch {
    return { names: [], sig: '' };
  }
  const parts: string[] = [];
  for (const name of names) {
    const st = await fs.stat(path.join(convDir, name)).catch(() => null);
    if (st) parts.push(`${name}:${st.size}:${st.mtimeMs}:${st.ino}:${st.ctimeMs}`);
  }
  return { names, sig: parts.join('|') };
}

export async function readColdRhoConversations(projectRoot: string, names: string[], directory = '.rho/rho'): Promise<GraphConversation[]> {
  const convDir = path.join(projectRoot, directory, 'conversations');
  const out: GraphConversation[] = [];
  for (const name of names) {
    const c = await readJsonSafe<any>(path.join(convDir, name), null);
    if (!c || typeof c.id !== 'string' || !Array.isArray(c.turns)) continue;
    const sessionId = c.acpSessionId ?? c.nativeSessionId ?? null;
    const obsTitle = typeof c.observation?.info?.title === 'string' ? c.observation.info.title.trim() : '';
    out.push({
      id: c.id,
      title: obsTitle || c.title || c.id,
      agent: workAgent(c.client ?? 'claude-code'),
      principal: c.principal ?? null,
      sessionId,
      producer: sessionProducer({ client: c.client, sessionId, origin: c.origin }),
      trashed: !!c.trashedAt,
      turns: c.turns,
      observation: c.observation ?? null,
    });
  }
  return out;
}
