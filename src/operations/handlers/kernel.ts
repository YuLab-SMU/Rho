import { requireThat } from '@rho-workspace/plugin-contracts';
import { localBrowserId } from '../../browser-access.js';
import { type ServicePorts, type ProjectCall } from '../context.js';

export async function kernelCheckpoint(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  if (b.discard) requireThat(principal.id === localBrowserId, 'unauthorized', 'Only the person at this machine discards a saved checkpoint.');
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.checkpoint(
    {
      language: b.language,
      notebook: b.notebook,
      place: b.place,
      forkTo: b.forkTo,
      fromCheckpointId: b.fromCheckpointId,
      purpose: b.purpose,
      changeId: b.changeId,
      discard: b.discard,
    },
    principal.id,
  );
}

export async function kernelComplete(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.complete({ language: b.language, notebook: b.notebook, line: b.line });
}

export async function kernelEvents(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  return await this.hosts.readKernelEvents(p, b.limit);
}

export async function kernelInspect(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.inspect({
    language: b.language,
    notebook: b.notebook,
    name: b.name,
    path: b.path,
    offset: b.offset,
    limit: b.limit,
    sort: b.sort,
    filter: b.filter,
    picture: b.picture,
    snapshot: b.snapshot,
  });
}

export async function kernelInterrupt(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.interrupt(b.cellId, principal.id);
}

export async function kernelPlaceCheck(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.check(b.placeId, principal.id);
}

export async function kernelPlaceConnection(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId || principal.id === 'operator',
    'unauthorized',
    'Only the local browser or operator manages file connections.',
  );
  await capabilities.assertAvailable('kernel.place.list', principal);
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.connectFiles(b.placeId, b.at, b.connected);
}

export async function kernelPlaceCopy(this: ServicePorts, { method, principal, b, p, owners, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  const value = await host.copy(b.placeId, b.path, principal.id, async (path) => {
    const open = (await owners.documentSummaries()).find((doc) => doc.path === path);
    requireThat(!open?.dirty, 'conflict', `${path} has unsaved changes. Resolve them before updating the local copy.`, { path });
  });
  return value;
}

export async function kernelPlaceList(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.list(b.placeId, b.path ?? '');
}

export async function kernelPlaceSet(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  if (b.place?.slurm !== undefined)
    requireThat(
      principal.id === localBrowserId || principal.id === 'operator',
      'unauthorized',
      'Only the local browser or operator chooses Slurm resources.',
    );
  if (b.force)
    requireThat(
      principal.id === localBrowserId || principal.id === 'operator',
      'unauthorized',
      'Only the local browser or operator force-removes an environment.',
    );
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.setPlace({ place: b.place, remove: b.remove, force: b.force, use: b.use }, principal.id);
}

export async function kernelPlaces(this: ServicePorts, { method, principal, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  return await this.hosts.readPlaces(p);
}

export async function kernelPlot(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.plot(b.cellId, b.plot);
}

export async function kernelRead(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  return await this.hosts.readKernel(p, b.limit, b.cellId);
}

export async function kernelRun(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  if (b.restore === false)
    requireThat(principal.id === localBrowserId, 'unauthorized', 'Only the person at this machine starts a clean session.');
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.run({
    language: b.language,
    code: b.code,
    keepOutput: b.keepOutput,
    purpose: b.purpose,
    notebook: b.notebook,
    replaces: b.replaces,
    changeId: b.changeId,
    by: principal.id,
    waitMs: b.waitMs,
    place: b.place,
    expectedPlaceAt: b.expectedPlaceAt,
    interpreter: b.interpreter,
    restore: b.restore,
  });
}

export async function kernelServerSkill(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.serverSkill(b.server, b.name);
}

export async function kernelServers(this: ServicePorts, { method, principal, p, capabilities }: ProjectCall) {
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.servers();
}

export async function kernelSessionResources(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId || principal.id === 'operator',
    'unauthorized',
    'Only the local browser or operator can sample remote session resources.',
  );
  await capabilities.assertAvailable('kernel.read', principal);
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.resources(b.sessionId);
}

export async function kernelStart(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Only the person at this machine starts a session without a cell. Run a cell to start one.',
  );
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.start({ language: b.language, place: b.place, notebook: b.notebook, restore: b.restore }, principal.id);
}

export async function kernelStop(this: ServicePorts, { method, principal, b, p, capabilities }: ProjectCall) {
  requireThat(
    principal.id === localBrowserId,
    'unauthorized',
    'Only the person at this machine ends a live session. Open Rho in a browser on this machine.',
  );
  await capabilities.assertAvailable(method, principal);
  const host = this.hosts.kernelFor(p);
  return await host.stop(b.sessionId, principal.id, { save: b.save });
}
