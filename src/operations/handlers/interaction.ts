import { metadata } from '../../storage/metadata.js';
import path from 'node:path';
import { now } from '@rho-workspace/plugin-contracts';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function interactionSelectionRead(this: ServicePorts, { principal, b, interactions }: ProjectCall) {
  return interactions.read(b.scope, principal.id);
}

export async function interactionSelectionSet(this: ServicePorts, { principal, b, p, interactions }: ProjectCall) {
  const result = await interactions.set(b, principal.id);
  await this.emit(p, 'interaction.selection.changed', result.key, b.scope.kind === 'shared' ? undefined : principal.id);
  return result;
}

export async function selectionSet(this: ServicePorts, { b, p, owners }: ProjectCall) {
  owners.need('tables');
  const data = await this.workGraph.table(p, 'selection', b);
  const selection = { resource: b.resource, entities: [...new Set(b.entities)], namespace: data.namespace, at: now() };
  await metadata(p).atomicJson(path.join(await this.dataDir(p), 'selection.json'), selection);
  await this.emit(p, 'selection.changed', b.resource.id);
  return selection;
}
