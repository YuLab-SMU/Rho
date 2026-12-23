import { metadata } from '../../storage/metadata.js';
import path from 'node:path';
import { requireThat } from '@rho-workspace/plugin-contracts';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function taskRoutingPut(this: ServicePorts, { principal, b, p, owners, routing, capabilities, selection }: ProjectCall) {
  requireThat(principal.id === 'operator', 'unauthorized', 'Only the existing control plane assigns tasks.');
  requireThat(
    await capabilities.isAvailable('binding.open', selection),
    'unavailable',
    'Enable the selected Agent entry before assigning native task routing.',
  );
  const bindings = await metadata(p).readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), []);
  owners.need('agent');
  if (!(await routing.read())) await new (this.plugins.need('agent').NativeActivity)(p.root, p.id, this.config.agentNativeActivity, metadata(p, 'agent')).initialize();
  const result = await routing.put(b, principal.id, bindings);
  await this.emit(p, 'task.routing.changed', b.taskId);
  return result;
}

export async function taskMap(this: ServicePorts, { method, principal, b, p, taskMap }: ProjectCall) {
  const map = taskMap;
  if (method === 'task.map.read') return map.read();
  // The Agent declares what the task is; people answer for their own screen.
  if (method === 'task.map.declare')
    requireThat(principal.kind !== 'browser', 'unauthorized', 'Only the Agent declares task items and their words.');
  if (method === 'task.map.respond')
    requireThat(principal.kind === 'browser', 'unauthorized', 'Only a person in a browser tab pins, reverts or answers suggestions.');
  const result =
    method === 'task.map.declare'
      ? await map.declare(b, principal.id)
      : method === 'task.map.present'
        ? await map.present(b, principal.id, principal.kind === 'browser')
        : await map.respond(b, principal.id);
  await this.emit(p, 'task.map.changed', p.id);
  return result;
}
