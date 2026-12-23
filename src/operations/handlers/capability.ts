import { type ServicePorts, type ProjectCall } from '../context.js';

export async function capabilityList(this: ServicePorts, { principal, p, capabilities }: ProjectCall) {
  return { ...(await capabilities.catalog(principal)), host: await this.bridge.capability(p.root) };
}

export async function capabilityConfigure(this: ServicePorts, { principal, b, p, capabilities }: ProjectCall) {
  const result = await capabilities.configure(b, principal.id);
  await this.emit(p, 'capability.changed', p.id);
  return result;
}

export async function skillList(this: ServicePorts, { principal, capabilities }: ProjectCall) {
  return capabilities.skills(principal);
}

export async function skillRead(this: ServicePorts, { principal, b, capabilities }: ProjectCall) {
  return capabilities.readSkill(principal, b.skillId, b.expectedDigest);
}

export async function capabilityIndex(this: ServicePorts, { b, reader }: ProjectCall) {
  return reader!.index(b);
}

export async function capabilityResolve(this: ServicePorts, { b, reader }: ProjectCall) {
  return reader!.resolve(b);
}
