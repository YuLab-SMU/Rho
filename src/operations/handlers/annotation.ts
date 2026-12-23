import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function annotations(this: ServicePorts, { method, principal, b, p, owners }: ProjectCall) {
  const a = owners.need('annotations');
  if (method === 'annotation.read') {
    const before = principal.id.startsWith('agent:') ? (await a.state()).find((t: any) => t.annotationId === b.annotationId) : null;
    const result = await a.read(b.annotationId, principal.id);
    if (principal.id.startsWith('agent:') && before) {
      const prevRead = (before.reads ?? []).find((r: any) => r.principal === principal.id);
      if (!prevRead || prevRead.versionRead < before.version) await this.emit(p, 'annotation.changed', b.annotationId);
    }
    return result;
  }
  if (method === 'annotation.list') return a.list();
  if (method === 'annotation.decide')
    requireThat(principal.kind === 'browser', 'unauthorized', 'Only a browser person records a review decision.');
  const result =
    method === 'annotation.decide'
      ? await a.decide(b, principal.id, true)
      : method === 'annotation.delete'
        ? await a.delete(b, principal.id, principal.kind === 'browser' || principal.id === 'operator')
        : method === 'annotation.create'
          ? await a.create(b, principal.id)
          : method === 'annotation.update'
            ? await a.update(b, principal.id, principal.id === localBrowserId || principal.id === 'operator')
            : await a.reply(b, principal.id);
  await this.emit(p, 'annotation.changed', b.annotationId);
  return result;
}
