import { canonical, digest, publicResource, requireThat } from '@rho-workspace/plugin-contracts';
import { conditionalWriteProjectFile } from '../../graph/coordination-store.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function resourceRead(this: ServicePorts, { method, principal, b, owners, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  return owners.need('files').read(b.resource, b.offset, b.maxBytes, b.snapshotCursor, principal.id);
}

export async function resourceList(this: ServicePorts, { principal, b, p, owners, requests }: ProjectCall) {
  if (b.operationId) {
    const result = await requests.artifacts(principal, b.operationId);
    await this.emit(p, 'resource.changed', b.operationId);
    return result;
  }
  const { resources, observationIssues } = await owners.need('files').observeCatalog();
  return {
    resources: resources.map(publicResource),
    integrity: { state: 'not-applicable' },
    domain: { state: 'unchecked' },
    ...(observationIssues ? { observationIssues } : {}),
  };
}

export async function resourceCapture(this: ServicePorts, { b, p, owners }: ProjectCall) {
  const files = owners.need('files');
  let result;
  if (b.document) {
    const snapshot = await owners.need('documents').snapshot(b.document.documentId, b.document.version);
    requireThat(!b.declaration, 'invalid', 'Buffer captures use their document path and text format.');
    result = await files.captureBytes(
      Buffer.from(snapshot.code),
      { path: String(snapshot.source.path), kind: 'file', format: { mimeType: 'text/plain' } },
      snapshot.source,
      b.expectedDigest,
    );
  } else {
    let describe: ((data: Buffer, relative: string) => any) | undefined;
    if (b.infer === true && !b.declaration) {
      const agent = this.plugins.optional('agent');
      const tables = owners.tables ? this.plugins.optional('tables') : undefined;
      const maximum = Math.min(files.limits.maxFileBytes, files.limits.maxCsvSnapshotBytes);
      describe = (data: Buffer, relative: string) => {
        const mimeType = agent?.activityMediaType?.(relative);
        if (mimeType && owners.media) return { path: relative, kind: 'media', format: { mimeType } };
        if (/\.(csv|tsv|tab)$/i.test(relative) && tables?.lexicalCsvDeclaration) {
          try { return tables.lexicalCsvDeclaration(data, relative, maximum); } catch { /* fall back to raw file */ }
        }
        return { path: relative, kind: 'file', format: { mimeType: /\.(R|r|py|md|txt|json|csv|tsv|qmd|Rmd|sh|sql)$/.test(relative) ? 'text/plain' : 'application/octet-stream' } };
      };
    }
    const maxBytes = b.infer === true && !b.declaration && /\.(csv|tsv|tab)$/i.test(String(b.path ?? ''))
      ? Math.min(files.limits.maxFileBytes, files.limits.maxCsvSnapshotBytes)
      : undefined;
    result = await files.capture(b.path, { expectedDigest: b.expectedDigest, declaration: b.declaration, ...(describe ? { describe } : {}), ...(maxBytes ? { maxBytes } : {}) });
  }
  await this.emit(p, 'resource.changed', result.id);
  return result;
}

export async function resourceRegister(this: ServicePorts, { principal, b, p, owners }: ProjectCall) {
  requireThat(
    !b.declaration.path.split('/').some((part: string) => ['.rho', '.git'].includes(part)),
    'scope',
    'Register a project file outside internal state.',
  );
  const registered = publicResource(
    await owners
      .need('files')
      .register(
        b.declaration.path,
        { operationId: 'registration:' + digest(canonical(b.declaration)), registeredBy: principal.id },
        'available',
        {},
        b.declaration,
        b.expectedDigest,
      ),
  );
  await this.emit(p, 'resource.changed', registered.id);
  return registered;
}

export async function resourceWrite(this: ServicePorts, { principal, b, p, owners }: ProjectCall) {
  const checkDirtyBuffer = owners.documents
    ? async (relPath: string) => {
        const d = await owners.documents!.peek(relPath).catch(() => null);
        return d?.dirty ? { dirty: true, holder: 'open-editor-buffer' } : null;
      }
    : undefined;
  const result = await conditionalWriteProjectFile(p.root, {
    path: b.path,
    content: b.content,
    mode: b.mode ?? 'replace',
    expectedDigest: b.expectedDigest ?? null,
    changeId: b.changeId,
    principalId: principal.id,
    sessionId: b.sessionId ?? principal.conversationId ?? null,
    agent: b.agent ?? principal.label ?? null,
    ...(typeof b.ensureNewline === 'boolean' ? { ensureNewline: b.ensureNewline } : {}),
    checkDirtyBuffer,
  });
  await this.emit(p, result.ok ? 'resource.changed' : 'project.files.changed', result.path);
  return result;
}
