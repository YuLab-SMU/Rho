import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function skillsChange(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.skillsFor(p);
  return await host.change(
    {
      name: b.name,
      description: b.description,
      body: b.body,
      remove: b.remove,
      reason: b.reason,
      evidence: b.evidence,
      expectedVersion: b.expectedVersion,
      changeId: b.changeId,
    },
    principal.id,
  );
}

export async function skillsList(this: ServicePorts, { method, principal, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.skillsFor(p);
  return await host.list();
}

export async function skillsRead(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.skillsFor(p);
  return await host.read(b.name, b.limit);
}

export async function skillsReview(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.skillsFor(p);
  requireThat(principal.id === localBrowserId, 'unauthorized', 'Only the person at this machine can mark a project skill reviewed.');
  return await host.review(
    { name: b.name, expectedVersion: b.expectedVersion, changeId: b.changeId, reason: b.reason, evidence: b.evidence },
    principal.id,
  );
}

export async function skillsUndo(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.skillsFor(p);
  return await host.undo({ name: b.name, change: b.change, changeId: b.changeId }, principal.id);
}
