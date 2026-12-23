import { metadata } from '../../storage/metadata.js';
import path from 'node:path';
import { Fault, requireThat } from '@rho-workspace/plugin-contracts';
import { type ServicePorts, type ProjectCall } from '../context.js';
import { runContext } from '../facts.js';

export async function contextCreate(this: ServicePorts, { principal, b, p, owners, requests }: ProjectCall) {
  const facts = b.run ? { run: await runContext(p, requests, principal, b.run.operationId) } : {};
  const result = await owners.need('agent').createContext(b, principal.id, facts);
  await this.emit(p, 'context.changed', result.contextId, principal.id);
  return result;
}

export async function contextRead(this: ServicePorts, { principal, b, p, owners, routing }: ProjectCall) {
  if (await routing.feedbackInitialized()) {
    const targetId = await this.feedback(p, owners).contextTarget(b.contextId);
    if (targetId) {
      const binding = (await metadata(p).readJson<any[]>(path.join(await this.dataDir(p), 'bindings.json'), [])).find((x) => x.id === targetId);
      requireThat(binding?.principal === principal.id, 'scope', 'This context belongs to the original business binding.');
      throw new Fault('condition', 'Use feedback.read with the original delivery and fetch ID to retain its exact receipt.');
    }
  }
  const result = await owners.need('agent').readContext(b.contextId, principal.id);
  await this.emit(p, 'context.changed', result.contextId, principal.id);
  if (result.principal !== principal.id) await this.emit(p, 'context.changed', result.contextId, result.principal);
  return result;
}
