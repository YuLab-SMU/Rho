import { Discovery } from '../../discovery.js';
import path from 'node:path';
import { readJson, requireThat } from '@rho-workspace/plugin-contracts';
import { Capabilities } from '../../capabilities.js';
import { localBrowserId } from '../../browser-access.js';
import { readOperation } from '../../operation-request.js';
import { type ServicePorts, type ProjectCall, type ServiceCall } from '../context.js';
import { operationRule } from '../definitions.js';

export async function manageExtensions(this: ServicePorts, { method, principal, b }: ServiceCall): Promise<unknown> {
  requireThat(
    principal.id === 'operator' || principal.id === localBrowserId,
    'scope',
    'Plugin installation and management belong to the person at this machine.',
  );
  if (method === 'extension.market.change') return this.extensions.changeMarket(b);
  return method === 'extension.install'
    ? this.extensions.install(b.source, b.replace, b.expectedDigest, b.market)
    : this.extensions.manage(b.pluginId, b.expectedDigest, b.action);
}

export async function callExtension(this: ServicePorts, { method, principal, b, contractRef, p, routing }: ProjectCall): Promise<unknown> {
  if (contractRef) {
    const reader = new Discovery(
      this.plugins,
      p,
      principal,
      await routing.read(),
      await readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), []),
    );
    await reader.assertContract(method, contractRef);
  }
  if (method === 'extension.list') return this.extensions.list();
  if (method === 'extension.describe') return this.extensions.describe(b.pluginId);
  if (method === 'extension.content') return this.extensions.content(b.pluginId, b.expectedDigest, b.kind, b.entryId);
  if (method === 'extension.read') return this.extensions.read(b.invocationId, principal.id, p.id);
  if (method === 'extension.call')
    return this.extensions.call(
      b,
      principal.id,
      p.root,
      async (target, body, effect) => {
        requireThat(principal.methods.includes(target), 'scope', 'The caller has not been granted this Rho method.');
        requireThat(!body?.projectId || body.projectId === p.id, 'scope', 'A plugin cannot delegate into another project.');
        const request = readOperation(target, { ...body, projectId: p.id });
        requireThat(request.ok, 'invalid', 'Plugin delegated an invalid Rho request.');
        const capabilities = new Capabilities(this.plugins, p);
        const status = (await capabilities.operationStatus(principal, await capabilities.state())).find((op) => op.method === target);
        requireThat(
          effect !== 'read' || (status?.effect ?? operationRule(target)?.effect) === 'read',
          'scope',
          'A read operation cannot delegate a mutating Rho method.',
        );
        const run = () => this.execute(request.request, principal);
        return operationRule(target)?.queue === 'owner' ? run() : this.serial(p.id, run);
      },
      () => this.serial(p.id, () => this.emit(p, 'project.files.changed', p.id)),
    );
}
