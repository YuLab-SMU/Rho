import { randomUUID } from 'node:crypto';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { appendCoordinationEvent } from '../../graph/coordination-store.js';
import { hasStagedChanges } from '../../storage/metadata.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function documentOpen(this: ServicePorts, { principal, b, p, owners, capabilities }: ProjectCall) {
  const d = owners.need('documents');
  const serverIO = remoteDocumentIO(this, principal, p, capabilities);
  const result = await d.open(b.path, principal.id, b.server, serverIO);
  // A local tab may have created the shared buffer or adopted an external
  // edit. Reopening an unchanged buffer must not wake the other tabs.
  if (b.server || principal.id.startsWith('agent:') || hasStagedChanges(p))
    await this.emit(p, 'document.changed', result.id);

  return result;
}

export async function documentRead(this: ServicePorts, { principal, b, owners }: ProjectCall) {
  const d = owners.need('documents');
  let result;
  result = await d.read(b.documentId);
  if (principal.id.startsWith('agent:')) {
    const hints = await this.openAnnotationHints(owners, principal.id, { documentId: b.documentId, path: result?.path });
    if (hints.length) result = { ...result, openAnnotations: hints };
  }

  return result;
}

export async function documentEdit(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall) {
  const d = owners.need('documents');
  let result;
  const change = documentChange(principal, method, b);
  result = await d.edit(b.documentId, b.expectedVersion, b.edits, b.undoGroup, principal.id, change);
  await this.emit(p, 'document.changed', b.documentId);
  return result;
}

export async function documentUndo(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall) {
  const d = owners.need('documents');
  let result;
  const change = documentChange(principal, method, b);
  result = await d.undo(b.documentId, b.expectedVersion, principal.id, change);
  await this.emit(p, 'document.changed', b.documentId);
  return result;
}

export async function documentUndoOwn(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall) {
  const d = owners.need('documents');
  let result;
  const change = documentChange(principal, method, b);
  result = await d.undoOwn(b.documentId, b.expectedVersion, principal.id, change!);
  await this.emit(p, 'document.changed', b.documentId);
  return result;
}

export async function documentRevert(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall) {
  const d = owners.need('documents');
  let result;
  const change = documentChange(principal, method, b);
  result = await d.revert(b.documentId, b.expectedVersion, b.targetChangeId, principal.id, change!);
  await this.emit(p, 'document.changed', b.documentId);
  return result;
}

export async function documentHistory(this: ServicePorts, { b, owners }: ProjectCall) {
  const d = owners.need('documents');
  let result;
  result = await d.history(b.documentId);
  return result;
}

export async function documentChangeRead(this: ServicePorts, { b, owners }: ProjectCall) {
  const d = owners.need('documents');
  let result;
  result = await d.readChange(b.documentId, b.targetChangeId);
  return result;
}

export async function documentSave(this: ServicePorts, { method, principal, b, p, owners, capabilities }: ProjectCall) {
  const d = owners.need('documents');
  const serverIO = remoteDocumentIO(this, principal, p, capabilities);
  const change = documentChange(principal, method, b);
  try {
    const result = await d.save(b.documentId, b.expectedVersion, b.expectedDiskDigest, principal.id, change, serverIO);
    await recordDocumentSaveAccepted(p.root, principal, b, result);
    await this.emit(p, 'document.changed', b.documentId);
    return result;
  } catch (err) {
    await recordDocumentSaveConflict(p.root, principal, b, d, err);
    throw err;
  }
}

export async function documentAbandonSave(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall) {
  const d = owners.need('documents');
  let result;
  const change = documentChange(principal, method, b);
  result = await d.abandonSave(b.documentId, b.expectedVersion, b.pendingRequestDigest, principal.id, change!);
  await this.emit(p, 'document.changed', b.documentId);
  return result;
}

function documentChange(principal: ProjectCall['principal'], method: string, b: ProjectCall['b']) {
  const change = b.changeId === undefined ? undefined : { changeId: b.changeId, expectedRevision: b.expectedRevision };
  if (principal.kind === 'browser' && method === 'document.undo')
    requireThat(false, 'unavailable', 'Browser undo uses document.undoOwn; global undo is not a keyboard action.');
  if (
    principal.kind === 'browser' &&
    ['document.edit', 'document.undoOwn', 'document.revert', 'document.save', 'document.abandonSave'].includes(method)
  )
    requireThat(change, 'invalid', 'Browser document writes require changeId and expectedRevision.');
  return change;
}

function remoteDocumentIO(
  host: ServicePorts,
  principal: ProjectCall['principal'],
  p: ProjectCall['p'],
  capabilities: ProjectCall['capabilities'],
) {
  // A local document grant alone must never confer access to a server.
  const serverIO: import('@rho-workspace/plugin-documents').ServerDocumentIO | undefined =
    principal.id === localBrowserId || principal.id === 'operator'
      ? async (server, file, maximum, write) => {
          await capabilities.assertAvailable('kernel.place.list', principal);
          return host.hosts.kernelFor(p).serverDocument(server, file, maximum, write);
        }
      : undefined;
  return serverIO;
}

async function recordDocumentSaveAccepted(
  projectRoot: string,
  principal: ProjectCall['principal'],
  b: ProjectCall['b'],
  result: { path: string; diskDigest: string | null; content: string },
) {
  const lastWriter = principal.label ? `${principal.label} (${principal.id})` : principal.id;
  await appendCoordinationEvent(projectRoot, {
    kind: 'write-accepted',
    id: 'wa_' + randomUUID().slice(0, 12),
    at: new Date().toISOString(),
    path: result.path,
    principalId: principal.id,
    sessionId: principal.conversationId ?? null,
    agent: principal.label ?? null,
    changeId: b.changeId ?? null,
    mode: 'document-save',
    expectedDigest: b.expectedDiskDigest ?? null,
    actualDigest: b.expectedDiskDigest ?? null,
    newDigest: result.diskDigest ?? null,
    lastWriter,
    reason: 'accepted',
    bytes: Buffer.byteLength(result.content, 'utf8'),
  }).catch(() => {});
}

async function recordDocumentSaveConflict(
  projectRoot: string,
  principal: ProjectCall['principal'],
  b: ProjectCall['b'],
  documents: { read(id: string): Promise<{ path?: string }> },
  err: unknown,
) {
  const fault = err as { kind?: unknown; code?: unknown; details?: Record<string, unknown> } | null;
  const kind = err instanceof Fault
    ? err.kind
    : (typeof fault?.kind === 'string' ? fault.kind : typeof fault?.code === 'string' ? fault.code : '');
  if (kind !== 'conflict' && kind !== 'stale') return;
  const doc = await documents.read(b.documentId).catch(() => null);
  const details = err instanceof Fault ? err.details : fault?.details;
  const actualDigest =
    typeof details?.actualDiskDigest === 'string'
      ? details.actualDiskDigest
      : typeof details?.diskDigest === 'string'
        ? details.diskDigest
        : null;
  await appendCoordinationEvent(projectRoot, {
    kind: 'write-conflict',
    id: 'wc_' + randomUUID().slice(0, 12),
    at: new Date().toISOString(),
    path: doc?.path ?? String(b.documentId),
    principalId: principal.id,
    sessionId: principal.conversationId ?? null,
    agent: principal.label ?? null,
    changeId: b.changeId ?? null,
    mode: 'document-save',
    expectedDigest: b.expectedDiskDigest ?? null,
    actualDigest,
    reason: 'stale_digest',
  }).catch(() => {});
}
