import { ownerMetadata } from './storage/metadata.js';
import { projectCatalog } from './artifact-bindings.js';
import * as fs from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { confined, readJson, requireThat, type PluginDescriptor, type Resource } from '@rho-workspace/plugin-contracts';
import type { Documents, documentLimits } from '@rho-workspace/plugin-documents';
import type { Files, fileLimits, DeclarationValidator } from '@rho-workspace/plugin-files';
import type { Tables, tableLimits } from '@rho-workspace/plugin-tables';
import type { Charts, chartLimits } from '@rho-workspace/plugin-charts';
import type { Media } from '@rho-workspace/plugin-media';
import { ownerContracts } from './contracts/owners.generated.js';
import { packageFacts, pluginListing } from './plugin-inventory.js';
import { validateUiExtension, uiExtensionLimits, type InstalledUiEntry } from './ui-extension.js';
const executionInputSchema = ownerContracts.selected.execution.input as Record<string, unknown>;
import type { executionLimits, Objects } from '@rho-workspace/plugin-r';
import type { Annotations, annotationLimits } from '@rho-workspace/plugin-annotations';
import type { AgentContext } from '@rho-workspace/plugin-agent';
import type { consoleLimits, terminalLimits } from '@rho-workspace/plugin-console';
import type { kernelLimits } from '@rho-workspace/plugin-kernel';
import type { skillsLimits } from '@rho-workspace/plugin-skills';

// A finite application selection, not a discovery service or an arbitrary code
// loader. Only these reviewed package names can be loaded by this application.
const entries = {
  documents: () => import('@rho-workspace/plugin-documents'),
  files: () => import('@rho-workspace/plugin-files'),
  r: () => import('@rho-workspace/plugin-r'),
  requirements: () => import('@rho-workspace/plugin-requirements'),
  tables: () => import('@rho-workspace/plugin-tables'),
  media: () => import('@rho-workspace/plugin-media'),
  charts: () => import('@rho-workspace/plugin-charts'),
  annotations: () => import('@rho-workspace/plugin-annotations'),
  agent: () => import('@rho-workspace/plugin-agent'),
  console: () => import('@rho-workspace/plugin-console'),
  kernel: () => import('@rho-workspace/plugin-kernel'),
  figures: () => import('@rho-workspace/plugin-figures'),
  skills: () => import('@rho-workspace/plugin-skills')
};
export type PluginId = keyof typeof entries;
export const selectedPluginVersions: Record<keyof typeof entries, string> = { documents: '0.4.7', files: '0.5.3', r: '0.4.1', requirements: '0.4.0', tables: '0.5.4', media: '0.4.0', charts: '0.4.1', annotations: '0.5.5', agent: '0.4.34', console: '0.3.0', kernel: '0.5.8', figures: '0.5.2', skills: '0.1.0' };
export const pluginIds = Object.keys(entries) as PluginId[];
type Modules = { [K in PluginId]: Awaited<ReturnType<typeof entries[K]>> };
export interface PluginConfig {
  plugins?: PluginId[];
  documents?: Partial<typeof documentLimits>;
  resources?: Partial<typeof fileLimits & typeof tableLimits & typeof chartLimits>;
  maxRetainedMetadataBytes?: number;
  r?: Partial<typeof executionLimits>;
  annotations?: Partial<typeof annotationLimits>;
  console?: Partial<typeof consoleLimits>;
  // The person's terminals: how many a project keeps and how much output each holds.
  terminal?: Partial<typeof terminalLimits>;
  kernel?: Partial<typeof kernelLimits>;
  skills?: Partial<typeof skillsLimits>;
  capabilityLimits?: { maxReceipts?: number };
  maxContexts?: number; maxBindings?: number; maxActivities?: number; maxContextBytes?: number;
}
const only = (defaults: object, values: object = {}) => Object.fromEntries(Object.entries(values).filter(([k, v]) => k in defaults && v !== undefined));
export class Plugins {
  installedUi: InstalledUiEntry[] = [];
  private modules: Partial<Modules> = {};
  pageVerifier?: import('@rho-workspace/plugin-files').PageVerifier;
  private availability: any[] = [];
  constructor(public config: PluginConfig) {}
  installUi(entries: InstalledUiEntry[], methods: string[]) {
    const extensions = entries.filter(e => e.extension);
    requireThat(extensions.length <= uiExtensionLimits.maxEntries, 'limit', 'UI extension count exceeds maxEntries.', { maximum: uiExtensionLimits.maxEntries });
    const components = new Set(this.descriptors().flatMap(p => (p.components ?? []).map(c => c.id)));
    for (const entry of extensions) {
      const m = entry.extension!;
      validateUiExtension(m);
      requireThat(pluginIds.includes(m.plugin as PluginId) && !components.has(m.component), 'condition', 'UI extension must name an existing capability and a unique component.');
      requireThat(m.requiredOperations.every(method => methods.includes(method)), 'condition', 'UI extension requires an unknown operation.');
      components.add(m.component);
    }
    // The capability descriptor, npm package and view contract each have their
    // own version. Match the browser manifest against the actual package and
    // the declared view once, so catalog and composition receipts agree.
    this.installedUi = entries.filter(entry => {
      const owner = this.availability.find(p => p.id === entry.plugin);
      if (owner?.state !== 'available') return false;
      if (entry.extension) return true;
      return !!entry.packageVersion && entry.package === owner.package && entry.packageVersion === owner.packageVersion
        && this.descriptor(entry.plugin)?.components?.some(c => c.id === entry.component && c.version === entry.version);
    });
  }
  async load() {
    const inventory = await readJson<{ plugins: any[] }>(fileURLToPath(new URL('./plugin-inventory.json', import.meta.url)));
    const selected = this.config.plugins ?? pluginIds;
    requireThat(Array.isArray(selected) && selected.every(id => pluginIds.includes(id)) && new Set(selected).size === selected.length, 'invalid', 'Select unique, known plugin IDs.');
    for (const id of pluginIds) {
      const status: any = {
        ...inventory.plugins.find(p => p.id === id),
        id,
        package: '@rho-workspace/plugin-' + id,
        selected: selected.includes(id),
        packagePresent: false,
        state: 'unavailable',
        reason: 'Plugin is not selected.'
      };
      try { await fs.stat(fileURLToPath(import.meta.resolve(status.package))); status.packagePresent = true; } catch {}
      if (status.selected) {
        try {
          const module = await entries[id]();
          requireThat(module.plugin.id === id && module.plugin.package === status.package && module.plugin.version === selectedPluginVersions[id], 'condition', 'Plugin identity/version does not match this application selection.');
          (this.modules as any)[id] = module;
          status.version = module.plugin.version;
          status.presentation = module.plugin.presentation;
          // The read whose events the timeline draws, when the plugin names one of its own reads.
          const timeline = (module.plugin as { timeline?: string }).timeline;
          if (timeline && module.plugin.operations.some(o => o.method === timeline && o.effect === 'read')) status.timeline = timeline;
          status.requires = [...module.plugin.requires];
          const facts = await packageFacts(status.package);
          if (facts.version) status.packageVersion = facts.version;
          status.listing = pluginListing(module.plugin as PluginDescriptor, facts);
          status.packagePresent = true;
          status.state = 'available'; delete status.reason;
        } catch { status.reason = 'Selected plugin package is missing, incompatible or cannot be loaded.'; }
      }
      this.availability.push(status);
    }
    // Dependencies are selected services, not transitive installation side
    // effects. Removing a provider makes only its dependent entries unavailable.
    let changed = true;
    while (changed) {
      changed = false;
      for (const id of pluginIds) {
        const module = this.modules[id];
        const missing = module?.plugin.requires.filter(dep => !this.modules[dep as PluginId]);
        if (missing?.length) {
          delete this.modules[id]; changed = true;
          Object.assign(this.availability.find(x => x.id === id), { state: 'unavailable', reason: 'Required plugins are unavailable.', missing });
        }
      }
    }
    return this;
  }
  optional<K extends PluginId>(id: K): Modules[K] | undefined { return this.modules[id] as Modules[K] | undefined; }
  // What selected plugins offer the Claude Code sessions this application starts: native
  // skills made from skills they already declare, and hook commands inside their own packages.
  claudeCode() {
    const skills: Array<{ name: string; description: string; content: string }> = [];
    const hooks: Array<{ event: 'PreToolUse' | 'PostToolUse' | 'SessionStart' | 'Stop'; matcher?: string; command: { file: string; args: string[] }; timeoutSeconds?: number }> = [];
    for (const module of Object.values(this.modules)) {
      const plugin = module.plugin as PluginDescriptor & { claudeCode?: { skills?: Array<{ skill: string; name: string; description: string }>; hooks?: Array<{ event: 'PreToolUse' | 'PostToolUse'; matcher: string; entry: string; timeoutSeconds?: number }> } };
      for (const s of plugin.claudeCode?.skills ?? []) {
        const skill = plugin.skills.find(x => x.id === s.skill);
        requireThat(skill, 'invalid', 'A Claude Code skill must name a skill its plugin declares.', { plugin: plugin.id, skill: s.skill });
        skills.push({ name: s.name, description: s.description, content: skill.content });
      }
      for (const h of plugin.claudeCode?.hooks ?? []) {
        requireThat(/^\.\/[a-z0-9-]+$/.test(h.entry), 'invalid', 'A Claude Code hook entry is a named export of its own package.', { plugin: plugin.id });
        hooks.push({ event: h.event, matcher: h.matcher, timeoutSeconds: h.timeoutSeconds, command: { file: process.execPath, args: [fileURLToPath(import.meta.resolve(plugin.package + h.entry.slice(1)))] } });
      }
    }
    return { skills, hooks };
  }
  ids() { return [...pluginIds]; }
  isKnown(id: string): id is PluginId { return pluginIds.includes(id as PluginId); }
  availabilityFor(id: PluginId) { return this.availability.find(entry => entry.id === id); }
  need<K extends PluginId>(id: K): Modules[K] {
    const module = this.optional(id);
    requireThat(module, 'unavailable', 'The selected plugin is unavailable; retained data and original requests are preserved.', { plugin: id, availability: this.availability.find(x => x.id === id) });
    return module;
  }
  get catalog() {
    const descriptors = Object.values(this.modules).map(m => m.plugin as PluginDescriptor);
    const declared = descriptors.flatMap(p => (p.actions ?? []).map(action => ({ ...action, pluginId: p.id })));
    const actions = declared.filter(a => (a.requires ?? []).every(id => this.modules[id as PluginId])).map(a => a.id === 'r.execute' ? { ...a, inputSchema: executionInputSchema } : a);
    const unavailableActions = declared.filter(a => !actions.some(b => b.id === a.id)).map(a => ({ ...a, state: 'unavailable', missing: a.requires.filter(id => !this.modules[id as PluginId]) }));
    return { version: '0.4.0', plugins: this.availability.map(p => ({
      ...p,
      packagePresent: p.packagePresent === true,
      dependenciesSatisfied: p.packagePresent === true && p.state === 'available' && !(p.missing?.length),
      uiRenderable: p.state === 'available' && this.installedUi.some(entry => entry.plugin === p.id)
    })), operations: this.operationDeclarations(), actions, unavailableActions, components: [...descriptors.flatMap(p => (p.components ?? []).map(component => {
      const installed = this.installedUi.find(e => e.component === component.id && e.version === component.version && e.plugin === p.id);
      return { ...component, pluginId: p.id, ...(installed ? { uiPackage: installed.package, uiPackageVersion: installed.packageVersion } : {}) };
    })),
      ...this.installedUi.filter(e => e.extension && this.modules[e.plugin as PluginId]).map(e => ({ id: e.component, version: e.version, owner: e.package!, pluginId: e.plugin, ui: e.entrySha256!, bindings: e.extension!.bindings, propsSchema: e.extension!.propsSchema,
        presentation: { displayName: e.extension!.displayName, description: e.extension!.description }, uiPackage: e.package, uiPackageVersion: e.packageVersion }))], capabilities: [...descriptors.flatMap(p => p.capabilities), ...actions.flatMap(a => a.capabilities ?? [])], skills: descriptors.flatMap(p => p.skills ?? []), ...(this.modules.agent ? { agent: this.modules.agent.plugin.agent } : {}) };
  }
  viewAvailability(component: string, version: string) {
    const declared = this.catalog.components.find(c => c.id === component && c.version === version);
    if (!declared) return { state: 'unavailable', reason: 'Component or requested version is not registered.' };
    const installed = this.installedUi.some(entry => entry.plugin === declared.pluginId && entry.component === component && entry.version === version);
    return installed ? { state: 'entry-installed', visibility: 'unobserved' } : { state: 'unavailable', reason: 'UI entry is not installed in this browser build.' };
  }
  descriptors() { return Object.values(this.modules).map(m => m.plugin as PluginDescriptor); }
  availableIds() { return this.descriptors().map(p => p.id as PluginId); }
  descriptor(id: string) { return this.descriptors().find(p => p.id === id); }
  async nativeAvailability(rscript: string) {
    return Object.fromEntries(await Promise.all((['r', 'requirements'] as const).map(async id => [id, await this.modules[id]?.observeNativeAvailability(rscript)])));
  }
  operationOwner(method: string) {
    const descriptor = this.descriptors().find(p => p.operations?.some(o => o.method === method));
    if (descriptor) return descriptor.id as PluginId;
    const owner = method.startsWith('annotation.') ? 'annotations' : method.startsWith('console.') ? 'console' : method.startsWith('kernel.') ? 'kernel' : method.startsWith('figure.') ? 'figures' : method.startsWith('skills.') ? 'skills' : method.startsWith('document.') ? 'documents' : method.startsWith('requirements.') ? 'requirements' : method === 'action.submit' || method === 'object.read' ? 'r' : method === 'data.plot' ? 'charts' : method.startsWith('data.') || method === 'selection.set' ? 'tables' : method.startsWith('media.') ? 'media' : method.startsWith('feedback.') || method.startsWith('context.') || method.startsWith('binding.') || method.startsWith('workspace.preview.') || method === 'session.grant' ? 'agent' : method.startsWith('resource.') || method === 'artifact.check' || method === 'action.export' ? 'files' : undefined;
    return owner as PluginId | undefined;
  }
  operationDeclarations() { return this.descriptors().flatMap(p => (p.operations ?? []).map(operation => ({ ...operation, owner: p.id }))); }
  skillOwner(id: string) { return this.descriptors().find(p => p.skills?.some(skill => skill.id === id))?.id ?? 'agent'; }
  supports(method: string) {
    if (method === 'action.submit') return this.catalog.actions.some(a => a.id === 'r.execute');
    const owner = this.operationOwner(method);
    return !owner || !!this.modules[owner as PluginId];
  }
  validateComponentBindings(id: string, props: Record<string, unknown>, resources: Record<string, Resource>) {
    this.modules.charts?.validateComponentBindings(id, props, resources);
  }
  sourceFolders = new Map<string, import('./state.js').SourceFolder[]>();
  readonly records = new Map<string, import('./storage/layout.js').RecordLayout>();
  recordsFor(id: string, minimum = 1) {
    const layout = this.records.get(id);
    requireThat(layout && layout.projectId === id && layout.store.format >= minimum, 'storage',
      'Open the project with its record store before accessing saved work.');
    return layout;
  }
  private resident = new Map<string, ProjectPlugins>();
  retain(root: string, id: string) {
    const owners = new ProjectPlugins(this, root, id);
    this.resident.set(id, owners);
    return owners;
  }
  release(id: string) { this.resident.delete(id); }
  project(root: string, id: string) {
    const retained = this.resident.get(id);
    return retained?.root === root ? retained : new ProjectPlugins(this, root, id);
  }
}
export class ProjectPlugins {
  documents?: Documents; files?: Files; tables?: Tables; charts?: Charts; media?: Media; objects?: Objects; agent?: AgentContext; annotations?: Annotations;
  metadata(owner: string) { return ownerMetadata(this.root, this.assembly.records.get(this.projectId), owner); }
  constructor(public assembly: Plugins, public root: string, public projectId: string) {
    const c = assembly.config;
    const documents = assembly.optional('documents'), files = assembly.optional('files'), tables = assembly.optional('tables'), charts = assembly.optional('charts'), media = assembly.optional('media'), r = assembly.optional('r'), agent = assembly.optional('agent'), annotations = assembly.optional('annotations');
    const sources = assembly.sourceFolders.get(projectId), paths = sources?.length && files ? new files.ProjectPaths(root, sources) : undefined;
    if (documents) this.documents = new documents.Documents(root, { maxBufferBytes: 4 * 1024 * 1024, ...c.documents }, paths, this.metadata('documents'));
    if (files) {
      const validators: DeclarationValidator[] = [tables?.declarationValidator, media?.declarationValidator, r?.declarationValidator].filter((v): v is DeclarationValidator => !!v);
      this.files = new files.Files(root, projectId, only(files.fileLimits, c.resources), validators, paths,
        (rows, issues) => projectCatalog(root, projectId, rows, c, issues, this.metadata('rho')),
        assembly.pageVerifier ??= new files.PageVerifier(), this.metadata('files'));
    }
    if (tables && this.files) this.tables = new tables.Tables(this.files, only(tables.tableLimits, c.resources));
    if (charts && this.tables) this.charts = new charts.Charts(this.tables, only(charts.chartLimits, c.resources));
    if (media && this.files) this.media = new media.Media(this.files);
    if (r && this.files) this.objects = new r.Objects(this.files);
    if (annotations) this.annotations = new annotations.Annotations(root, this, c.annotations, this.metadata('annotations'));
    if (agent) this.agent = new agent.AgentContext(root, projectId, this, only(agent.agentLimits, c), assembly.records.get(projectId)?.activity, this.metadata('agent'));
  }
  need<K extends 'documents' | 'files' | 'tables' | 'charts' | 'media' | 'objects' | 'agent' | 'annotations'>(id: K): NonNullable<ProjectPlugins[K]> {
    const owner = this[id];
    requireThat(owner, 'unavailable', 'The capability plugin is unavailable; existing owner state is retained.', { plugin: id });
    return owner as NonNullable<ProjectPlugins[K]>;
  }
  // Bounded observations of persisted metadata when its provider is absent.
  // No write, parsing of native content, installation or runtime recovery occurs.
  async documentSummaries() {
    if (this.documents) return this.documents.summaries();
    return (await this.retainedDocuments()).map(({ id, path, version, revision, diskDigest, dirty, author, acknowledgedAt, content }) => ({ id, path, version, revision, diskDigest, dirty, author, acknowledgedAt, bytes: Buffer.byteLength(content) }));
  }
  async retainedDocuments() {
    if (this.documents) return this.documents.list();
    const dir = await confined(this.root, '.rho/plugins/documents', true);
    let names: string[];
    try { names = (await this.metadata('documents').names(dir)).filter(n => /^[a-f0-9]{64}\.json$/.test(n)); }
    catch (e: any) { if (e.code === 'ENOENT') return []; throw e; }
    const maximum = this.assembly.config.maxRetainedMetadataBytes ?? 32 * 1024 * 1024;
    const maxDocuments = this.assembly.config.documents?.maxDocuments ?? 64;
    requireThat(names.length <= maxDocuments, 'limit', 'Retained document metadata exceeds the observation limit.', { limit: 'maxDocuments', maximum: maxDocuments });
    let total = 0;
    return Promise.all(names.map(async n => {
      const file = await confined(this.root, '.rho/plugins/documents/' + n, true);
      total += (await this.metadata('documents').stat(file)).size;
      requireThat(total <= maximum, 'limit', 'Retained document metadata is too large; owner records are preserved.', { limit: 'maxRetainedMetadataBytes', maximum });
      return this.metadata('documents').readJson<any>(file);
    }));
  }
  async retainedAnnotations() {
    if (this.annotations) return this.annotations.list();
    const file = await confined(this.root, '.rho/plugins/annotations/state.json', true);
    try { requireThat((await this.metadata('annotations').stat(file)).size <= (this.assembly.config.annotations?.maxAnnotationBytes ?? 32 * 1024 * 1024), 'limit', 'Retained annotation metadata exceeds the byte budget.'); }
    catch (e: any) { if (e.code === 'ENOENT') return []; throw e; }
    return (await this.metadata('annotations').readJson<any[]>(file)).map(thread => ({ ...thread, sourceStatus: { state: 'owner-unavailable', snapshot: 'retained' } }));
  }
  async retainedResources(issues?: string[]): Promise<Resource[]> {
    if (this.files && issues) {
      // Snapshot refreshes report presence. Explicit resource.list and
      // resource.read also verify contents within the Files byte budget.
      const view = await this.files.observeCatalog(undefined, 'presence');
      issues.push(...(view.observationIssues ?? []));
      return view.resources;
    }
    if (this.files) return this.files.list();
    const maximum = this.assembly.config.maxRetainedMetadataBytes ?? 32 * 1024 * 1024;
    const file = await confined(this.root, '.rho/plugins/resources.json', true);
    try { requireThat((await this.metadata('files').stat(file)).size <= maximum, 'limit', 'Retained resource metadata is too large.', { limit: 'maxRetainedMetadataBytes', maximum }); }
    catch (e: any) { if (e.code === 'ENOENT') return projectCatalog(this.root, this.projectId, [], this.assembly.config, issues, this.metadata('rho')); throw e; }
    const resources = await this.metadata('files').readJson<Resource[]>(file);
    const maximumResources = this.assembly.config.resources?.maxResources ?? 1024;
    requireThat(resources.length <= maximumResources, 'limit', 'Retained resource metadata exceeds the observation count limit.', { limit: 'maxResources', maximum: maximumResources });
    return projectCatalog(this.root, this.projectId, resources, this.assembly.config, issues, this.metadata('rho'));
  }
}
