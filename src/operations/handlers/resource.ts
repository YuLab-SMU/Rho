import { canonical, digest, publicResource, requireThat } from '@rho-workspace/plugin-contracts';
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
  } else result = await files.capture(b.path, { expectedDigest: b.expectedDigest, declaration: b.declaration });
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
