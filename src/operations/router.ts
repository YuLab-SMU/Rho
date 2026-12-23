import path from 'node:path';
import { readJson, requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../browser-access.js';
import { Capabilities } from '../capabilities.js';
import { Discovery } from '../discovery.js';
import { Interactions } from '../interactions.js';
import { Requests } from '../requests.js';
import { TaskRouting } from '../task-routing.js';
import { Workspace } from '../workspace.js';
import { operationRules } from './definitions.js';
import { handlers } from './handlers.js';
import type { ProjectCall, ServiceCall, ServicePorts } from './context.js';

export async function executeOperation(host: ServicePorts, call: ServiceCall): Promise<unknown> {
  const { method, b, principal, contractRef } = call;
  const rule = operationRules[method];
  if (rule.stage === 'service') return handlers[rule.handler].call(host, call);
  if (method === 'extension.list' && !b.projectId) {
    requireThat(principal.id === 'operator' || principal.id === localBrowserId, 'scope', 'A project-scoped caller must supply its project.');
    return host.extensions.list();
  }

  const p = await host.state.project(b.projectId, principal);
  const owners = host.plugins.project(p.root, p.id);
  const requests = new Requests(p, host.bridge, (type, subject) => host.emit(p, type, subject), host.config, owners);
  const workspace = new Workspace(p, owners, host.config.workspace, host.config.interactions, host.extensions);
  const interactions = new Interactions(p, owners, host.config.interactions);
  const routing = new TaskRouting(p, host.config.capabilityLimits?.maxReceipts, host.config.maxRetainedMetadataBytes);
  const capabilities = new Capabilities(host.plugins, p);
  const ctx: ProjectCall = { ...call, p, owners, requests, workspace, interactions, routing, capabilities };
  const run = () => handlers[rule.handler].call(host, ctx);

  if (rule.stage === 'project') return run();
  if (contractRef || method === 'capability.index' || method === 'capability.resolve') {
    const bindings = await readJson<any[]>(path.join(await host.dataDir(p), 'bindings.json'), []);
    ctx.reader = new Discovery(host.plugins, p, principal, await routing.read(), bindings);
    if (contractRef) {
      requireThat(/^[a-f0-9]{64}$/.test(contractRef), 'invalid', 'Malformed selected contract reference.');
      await ctx.reader.assertContract(method, contractRef);
    }
  }
  if (rule.stage === 'contract') return run();

  // Indirect access through views and context must respect the same selection.
  const selected = ctx.selection = await capabilities.state();
  for (const [port, probe] of Object.entries({ documents: 'document.read', files: 'resource.read', tables: 'data.page', charts: 'data.plot', media: 'media.describe', objects: 'object.read', annotations: 'annotation.read' })) {
    if (!await capabilities.isAvailable(probe, selected)) (owners as any)[port] = undefined;
  }
  if (rule.stage === 'available') {
    // A redelivered native request is checked against its original identity,
    // even if the provider has since been disabled.
    const retained = (method === 'action.submit' || method === 'requirements.prepare') &&
      await requests.lookup(principal, b.operationId).then(() => true, error => {
        if (error.code === 'ENOENT') return false;
        throw error;
      });
    if (!retained) await capabilities.assertAvailable(method, principal);
  }
  return run();
}
