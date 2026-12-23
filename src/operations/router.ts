import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../browser-access.js';
import { transactMetadata } from '../storage/metadata.js';
import { operationRules } from './definitions.js';
import { handlers } from './handlers.js';
import type { ProjectCall, ServiceCall, ServicePorts } from './context.js';

export async function executeOperation(host: ServicePorts, call: ServiceCall): Promise<unknown> {
  const { method, b, principal, contractRef } = call;
  const rule = operationRules[method];
  if (rule.stage === 'service') {
    const result = await handlers[rule.handler].call(host, call);
    if (rule.handler === 'manageExtensions') host.runtimes.clear();
    return result;
  }
  if (method === 'extension.list' && !b.projectId) {
    requireThat(principal.id === 'operator' || principal.id === localBrowserId, 'scope', 'A project-scoped caller must supply its project.');
    return host.extensions.list();
  }

  const p = await host.state.project(b.projectId, principal);
  const runtime = host.runtimes.get(p);
  const { capabilities, routing, taskMap } = runtime;
  const ctx: ProjectCall = { ...call, p, capabilities, routing, taskMap, ...runtime.base };
  const invoke = () => handlers[rule.handler].call(host, ctx);
  const run = () => 'records' in rule && rule.records === 'batch' ? transactMetadata(p, invoke) : invoke();

  if (rule.stage === 'project') return run();
  if (contractRef || method === 'capability.index' || method === 'capability.resolve') {
    ctx.reader = await runtime.discovery(principal);
    if (contractRef) {
      requireThat(/^[a-f0-9]{64}$/.test(contractRef), 'invalid', 'Malformed selected contract reference.');
      await ctx.reader.assertContract(method, contractRef);
    }
  }
  if (rule.stage === 'contract') return run();

  // Indirect access through views and context must respect the same selection.
  const selected = ctx.selection = await capabilities.state();
  Object.assign(ctx, await runtime.selected(selected));
  if (rule.stage === 'available') {
    // A redelivered native request is checked against its original identity,
    // even if the provider has since been disabled.
    const retained = (method === 'action.submit' || method === 'requirements.prepare') &&
      await ctx.requests.lookup(principal, b.operationId).then(() => true, error => {
        if (error.code === 'ENOENT') return false;
        throw error;
      });
    if (!retained) await capabilities.assertAvailable(method, principal);
  }
  return run();
}
