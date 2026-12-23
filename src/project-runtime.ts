import { bindRecords, metadata } from './storage/metadata.js';
import path from 'node:path';
import { Capabilities } from './capabilities.js';
import { Discovery } from './discovery.js';
import { Interactions } from './interactions.js';
import type { ServicePorts } from './operations/context.js';
import { ProjectPlugins } from './plugins.js';
import { Presentation } from './presentation.js';
import { Requests } from './requests.js';
import type { Principal, Project } from './state.js';
import { TaskMap } from './task-map.js';
import { TaskRouting } from './task-routing.js';
import { Workspace } from './workspace.js';

const probes = {
  documents: 'document.read', files: 'resource.read', tables: 'data.page', charts: 'data.plot',
  media: 'media.describe', objects: 'object.read', annotations: 'annotation.read',
} as const;

// Only the owner instances are resident. Grants, bindings, routes, selected
// providers and document versions are observed on each request.
export class ProjectRuntime {
  readonly base;
  readonly capabilities;
  readonly routing;
  readonly taskMap;
  private restricted?: { mask: string; services: ProjectRuntime['base'] };

  constructor(private host: ServicePorts, readonly p: Project, readonly limits: string) {
    const config = host.config;
    const records = host.plugins.records.get(p.id);
    if (records) bindRecords(p, records);
    host.plugins.sourceFolders.set(p.id, p.sources ?? []);
    this.capabilities = new Capabilities(host.plugins, p);
    this.routing = new TaskRouting(p, config.capabilityLimits?.maxReceipts, config.maxRetainedMetadataBytes);
    this.taskMap = new TaskMap(p, config.taskMap);
    this.base = this.services(host.plugins.retain(p.root, p.id));
  }

  private services(owners: ProjectPlugins) {
    const { host, p } = this, { config } = host;
    const workspace = new Workspace(p, owners, config.workspace, config.interactions, host.extensions);
    return {
      owners, workspace,
      requests: new Requests(p, host.bridge, (type, subject) => host.emit(p, type, subject), config, owners, host.plugins.records.get(p.id)?.operations),
      interactions: new Interactions(p, owners, config.interactions),
      presentation: new Presentation(p, workspace, config.presentationWitness, config.visibility),
    };
  }

  async selected(selection: Awaited<ReturnType<Capabilities['state']>>) {
    const available = await this.capabilities.availableMethods(selection);
    const disabled = (Object.keys(probes) as (keyof typeof probes)[])
      .filter(port => this.base.owners[port] && !available.has(probes[port]));
    if (!disabled.length) return this.base;
    const mask = disabled.join(',');
    if (this.restricted?.mask === mask) return this.restricted.services;
    // AgentContext and Annotations close over their owner set. Do not mutate
    // the base providers while a different caller is using them.
    const scoped = new ProjectPlugins(this.host.plugins, this.p.root, this.p.id);
    for (const port of disabled) scoped[port] = undefined;
    const services = this.services(scoped);
    this.restricted = { mask, services };
    return services;
  }

  async discovery(principal: Principal) {
    const bindings = await metadata(this.p).readJson<any[]>(path.join(await this.host.dataDir(this.p), 'bindings.json'), []);
    return new Discovery(this.host.plugins, this.p, principal, await this.routing.read(), bindings, this.capabilities);
  }
}

export class ProjectRuntimes {
  private byId = new Map<string, ProjectRuntime>();
  constructor(private host: ServicePorts) {}
  get(p: Project) {
    const found = this.byId.get(p.id);
    const c = this.host.config;
    const limits = JSON.stringify([c.workspace, c.interactions, c.presentationWitness, c.visibility,
      c.taskMap, c.capabilityLimits, c.maxRetainedMetadataBytes]);
    if (found?.p === p && found.limits === limits) return found;
    this.invalidate(p.id);
    const current = new ProjectRuntime(this.host, p, limits);
    this.byId.set(p.id, current);
    return current;
  }
  invalidate(id: string) {
    this.byId.delete(id);
    this.host.plugins.release(id);
  }
  clear() { for (const id of this.byId.keys()) this.invalidate(id); }
}
