import { type ServicePorts, type ProjectCall } from '../context.js';

export async function objectRead(this: ServicePorts, { b, owners }: ProjectCall) {
  return owners.need('objects').read(b.resource);
}

export async function mediaDescribe(this: ServicePorts, { b, owners }: ProjectCall) {
  return owners.need('media').describe(b.resource);
}

export async function dataPage(this: ServicePorts, { principal, b, owners }: ProjectCall) {
  const page = await owners.need('tables').page(b.resource, b.offset, b.limit, b.sort, b.filter);
  if (principal.id.startsWith('agent:')) {
    const hints = await this.openAnnotationHints(owners, principal.id, { resource: b.resource, path: page.resource?.path });
    if (hints.length) return { ...page, openAnnotations: hints };
  }
  return page;
}

export async function dataPlot(this: ServicePorts, { b, owners }: ProjectCall) {
  return owners.need('charts').plot(b.resource, b.x, b.y, b.maxPoints, b.keyColumn);
}

export async function dataCompare(this: ServicePorts, { b, p, owners }: ProjectCall) {
  const compared = await owners.need('tables').compare(b.left, b.right, b.options);
  await this.emit(p, 'resource.changed', compared.id);
  return compared;
}
