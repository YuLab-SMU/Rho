import { metadata, transactMetadata } from './storage/metadata.js';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { Ajv } from 'ajv';
import { isNativeTime } from './native-time.js';
import { atomicBytes, atomicJson, canonical, confined, digest, now, readJson, requireThat, type Resource } from '@rho-workspace/plugin-contracts';
import type { ProjectPlugins } from './plugins.js';
import type { Extensions } from './extensions.js';
import type { DocumentState } from '@rho-workspace/plugin-documents';
import { clearRestoreJournal, stashPreRestoreArtifacts, writeRestoreJournal } from './restore-guard.js';
import type { Project } from './state.js';
import { protocol } from './protocol.js';
import { Capabilities } from './capabilities.js';
import { Interactions, interactionLimits } from './interactions.js';
import { Compositions, compositionLimits } from './composition.js';
import { runtimeExtensionProps } from './extension-view.js';
const ajv = new Ajv({ strict: false, allowUnionTypes: true });
// The same timestamp check every published contract uses; an unknown format would be skipped silently.
ajv.addFormat('date-time', { type: 'string', validate: isNativeTime });
// Rho's own form for one action an Agent proposes. The
// action must be registered at that version; the input is the Agent's proposal, which the
// person may edit and which the owner checks when it is submitted.
export const actionFormComponent = { id: 'rho.action', version: '1' };
const actionFormProps = ajv.compile({ type: 'object', additionalProperties: false, required: ['title', 'action', 'actionVersion', 'operationId', 'input'], properties: {
  title: { type: 'string', minLength: 1, maxLength: 80 }, action: { type: 'string', minLength: 1 }, actionVersion: { type: 'string', minLength: 1 },
  operationId: { type: 'string', pattern: '^[A-Za-z0-9._:@-]{1,128}$' }, input: { type: 'object' }, repairOf: { type: 'string', pattern: '^[A-Za-z0-9._:@-]{1,128}$' } } });
const workspaceSchema = { type: 'object', additionalProperties: false, required: ['schemaVersion', 'sourceProjectId', 'acknowledgedAt', 'documents', 'resources', 'compositions', 'selection'], properties: {
  schemaVersion: { enum: [1, 2] }, sourceProjectId: { type: 'string' }, acknowledgedAt: { type: 'string' },
  documents: { type: 'array', maxItems: 64, items: protocol.definitions.document },
  resources: { type: 'array', maxItems: 1024, items: protocol.definitions.resource },
  compositions: { type: 'array', maxItems: 32, items: protocol.definitions.composition },
  selection: { anyOf: [protocol.definitions.selection, { type: 'null' }] }
} };
const validateWorkspace = ajv.compile<any>(workspaceSchema);
const validateWorkspace3 = ajv.compile<any>({ ...workspaceSchema, properties: { ...workspaceSchema.properties, schemaVersion: { const: 3 }, compositions: { type: 'array', maxItems: 32, items: protocol.responses['composition.read'] }, capabilities: { type: 'object' }, interactions: { type: 'array', maxItems: 128 }, annotations: { type: 'array', maxItems: 128 }, contexts: { type: 'array', maxItems: 128 } }, required: [...workspaceSchema.required, 'capabilities', 'interactions', 'annotations', 'contexts'] });
export const workspaceLimits = { ...compositionLimits, maxCompositions: 32, maxMetadataBytes: 32 * 1024 * 1024 };
export interface DirtyDocumentBlocker {
  documentId: string;
  path: string;
  version: number;
  revision?: number;
  dirty: boolean;
  pendingSave: boolean;
  diskDiverged: boolean;
  author?: string;
  acknowledgedAt?: string;
}

export interface PreparedRestore {
  source: string;
  directory: string;
  manifest: any;
  missing: Set<string>;
  artifactBytes: Map<string, Buffer>;
  workspace: any;
  compositionPlan: Array<{ composition: any; current: any | null; conflict: boolean }>;
  preparedAnnotations: { state: any[]; report: any[]; preExistingRetained?: number } | null;
  preparedInteractions: { state: any; report: any[] } | null;
}

export interface WorkspaceRestoreOptions {
  stateDir?: string;
  workspaceEpoch?: number;
  preRestoreBackup?: string;
  clearedCheckpoints?: number;
  stashedDocuments?: number;
  dirtyDocumentsPolicy?: 'reject' | 'stash-and-reset';
  preflight?: PreparedRestore;
  beforeApply?: (prepared: PreparedRestore) => Promise<{
    workspaceEpoch?: number;
    preRestoreBackup?: string;
    clearedCheckpoints?: number;
    stashedDocuments?: number;
  } | void>;
  faultInjectAfter?: 'documents' | 'files' | 'compositions';
}

export class Workspace {
  limits: typeof workspaceLimits;
  constructor(public project: Project, public owners: ProjectPlugins, limits: Partial<typeof workspaceLimits> = {}, public interactions: Partial<typeof interactionLimits> = {}, public extensions?: Extensions) { this.limits = { ...workspaceLimits, ...limits }; }
  private async directory() { return metadata(this.project).directory(this.project.root, 'compositions'); }
  private async file(id: string) { return path.join(await this.directory(), digest(id) + '.json'); }
  async compositions(includeDeleted = false) {
    const d = await this.directory();
    const retained = await Promise.all((await metadata(this.project).names(d)).filter(f => /^[a-f0-9]{64}\.json$/.test(f)).map(f => metadata(this.project).readJson<any>(path.join(d, f))));
    return includeDeleted ? retained : retained.filter(c => !c.deleted);
  }
  async read(id: string) { return metadata(this.project).readJson<any>(await this.file(id)); }
  structured(trustedPresentation?: { authorBindingId: string; basisWitnessId: string }, retainedNotes: any[] = []) { return new Compositions(this.project, (views, retained) => this.validateViews(views, retained, trustedPresentation, retainedNotes), this.limits); }
  async apply(body: any, author: string, kind: 'apply' | 'undo' | 'protect' | 'delete' = 'apply', trustedPresentation?: { authorBindingId: string; basisWitnessId: string }) {
    // Existing receipt must remain readable even at the composition count limit.
    const current = await metadata(this.project).readJson<any>(await this.file(body.compositionId), null);
    requireThat(current || (await this.compositions(true)).length < this.limits.maxCompositions, 'limit', 'Composition retention limit reached. Reuse a retained layout identity to keep its history.');
    const retainedNotes = kind === 'undo' ? (current?.history ?? []).flatMap((h: any) => h.snapshot.nodes.filter((n: any) => n.kind === 'view' && n.component === 'rho.agent-note')) : [];
    return this.structured(trustedPresentation, retainedNotes).transact(body, author, kind);
  }
  async validateViews(views: any[], retained: any[] = [], trustedPresentation?: { authorBindingId: string; basisWitnessId: string }, retainedNotes: any[] = []) {
    const availability: Record<string, unknown> = {};
    for (const view of views) {
      if (view.component === 'rho.extension.html') {
        requireThat(view.version === '1' && runtimeExtensionProps(view.props) && !Object.keys(view.bindings ?? {}).length, 'invalid', 'A runtime HTML plugin view needs component rho.extension.html@1, props { pluginId, expectedDigest, entryId } and no bindings.');
        const props = view.props;
        const retainedView = retained.some(v => v.id === view.id && v.component === view.component && v.version === view.version && canonical(v.props) === canonical(view.props) && canonical(v.bindings) === canonical(view.bindings));
        let unavailable = '';
        try {
          requireThat(!!this.extensions, 'unavailable', 'Runtime HTML plugin views are unavailable in this service build.');
          const plugin = this.extensions!.describe(props.pluginId);
          requireThat(plugin.digest === props.expectedDigest, 'stale', 'The runtime HTML plugin changed. Read extension.describe and reopen the view at its new digest.');
          requireThat(plugin.enabled, 'unavailable', 'The runtime HTML plugin is disabled. Enable it before opening this view.');
          requireThat(plugin.manifest.views.some(entry => entry.id === props.entryId), 'not_found', 'The runtime HTML plugin view entry is not installed.');
        } catch (error) {
          unavailable = error instanceof Error ? error.message : String(error);
          if (!retainedView) throw error;
        }
        availability[view.id] = unavailable ? { state: 'unavailable', reason: unavailable } : { state: 'entry-installed', visibility: 'unobserved' };
        continue;
      }
      if (view.component === 'rho.agent-note' && ![...retained, ...retainedNotes].some(v => v.id === view.id && v.component === view.component && canonical(v.props) === canonical(view.props) && canonical(v.bindings) === canonical(view.bindings))) requireThat(trustedPresentation && view.props.authorBindingId === trustedPresentation.authorBindingId && view.props.basisWitnessId === trustedPresentation.basisWitnessId, 'scope', 'Agent note authorship and basis are written only by the assigned presentation path.');
      if (view.component === actionFormComponent.id) {
        requireThat(view.version === actionFormComponent.version && !Object.keys(view.bindings).length, 'invalid', 'A rho.action view is version "1" and binds nothing; its proposal is in props.');
        requireThat(actionFormProps(view.props), 'invalid', 'A rho.action view needs props { title, action, actionVersion, operationId, input } and optionally repairOf.', { fields: actionFormProps.errors ?? [] });
        const action = this.owners.assembly.catalog.actions.find(a => a.id === view.props.action);
        requireThat(action?.version === view.props.actionVersion, 'invalid', 'The proposed action is not registered at that version; capability.list names the registered actions.', { action: view.props.action, actionVersion: view.props.actionVersion, registered: action?.version ?? null });
        availability[view.id] = { state: 'entry-installed', visibility: 'unobserved' };
        continue;
      }
      const component = this.owners.assembly.catalog.components.find(c => c.id === view.component && c.version === view.version);
      const boundResources: Record<string, Resource> = {};
      for (const [key, binding] of Object.entries<any>(view.bindings)) {
        const retainedBinding = retained.some(v => v.id === view.id && canonical(v.bindings?.[key]) === canonical(binding));
        if (binding.documentId) {
          if (!retainedBinding) {
            if (binding.kind === 'live-document') await this.owners.need('documents').read(binding.documentId);
            else await this.owners.need('documents').snapshot(binding.documentId, binding.version);
          }
          requireThat(binding.kind !== 'live-document' || retainedBinding || !!component, 'invalid', 'Live document bindings require a registered document component.');
          requireThat(!component || (component.bindings as any)[key] === 'document', 'invalid', 'Component binding expects a scientific resource.');
        } else {
          if (!this.owners.files && retainedBinding) continue;
          this.owners.need('files');
          const resource = await this.owners.need('files').resolve(binding);
          boundResources[key] = resource;
          requireThat(!component || (component.bindings as any)[key] === resource.kind, 'invalid', 'Resource kind does not match the registered component binding.', { component: view.component, binding: key, actualKind: resource.kind });
          if (component && view.selection?.length) {
            const data = await this.owners.need('tables').rows(binding);
            requireThat(data.entityKey && view.selection.every((id: string) => data.rows.some(r => r[data.entityKey!] === id)), 'stale', 'View selection requires unique stable entities present in the bound resource.');
          }
        }
      }
      if (component) {
        const validate = ajv.compile(component.propsSchema);
        requireThat(validate(view.props), 'invalid', 'Component properties do not match the registered catalog.', { fields: validate.errors ?? [] });
        requireThat(Object.keys(component.bindings).every(k => k in view.bindings) && Object.keys(view.bindings).every(k => k in component.bindings), 'invalid', 'Component resource bindings do not match its registration.');
        this.owners.assembly.validateComponentBindings(component.id, view.props, boundResources);
      }
      availability[view.id] = this.owners.assembly.viewAvailability(view.component, view.version);
    }
    return availability;
  }
  async put(body: any) {
    const file = await this.file(body.compositionId);
    const current = await metadata(this.project).readJson<any>(file, null);
    requireThat((current?.version ?? 0) === body.expectedVersion, 'stale', 'Composition version changed.', { actualVersion: current?.version ?? 0 });
    requireThat(new Set(body.views.map((v: any) => v.id)).size === body.views.length, 'invalid', 'View identities must be unique in a composition.');
    requireThat(current || (await this.compositions(true)).length < this.limits.maxCompositions, 'limit', 'Composition retention limit reached.', { limit: 'maxCompositions', maximum: this.limits.maxCompositions });
    requireThat(current?.format !== 'rho.composition/1', 'condition', 'Structured compositions require composition.apply; legacy put cannot bypass protection.');
    const availability = await this.validateViews(body.views, current?.views ?? []);
    const result = { compositionId: body.compositionId, version: (current?.version ?? 0) + 1, views: body.views, layout: body.layout, availability, acknowledgedAt: now() };
    await metadata(this.project).atomicJson(file, result); return result;
  }
  async closeView(compositionId: string, viewId: string, expectedVersion: number, changeId?: string, author = 'operator') {
    const c = await this.read(compositionId);
    if (c.format === 'rho.composition/1') return this.structured().transact({ compositionId, expectedVersion, changeId, operations: [{ op: 'remove', id: viewId }] }, author);
    requireThat(c.version === expectedVersion, 'stale', 'Composition version changed.', { actualVersion: c.version });
    requireThat(c.views.some((v: any) => v.id === viewId), 'not_found', 'View is not present in this composition.');
    const result = { ...c, version: c.version + 1, views: c.views.filter((v: any) => v.id !== viewId), availability: { ...c.availability }, acknowledgedAt: now() };
    delete result.availability[viewId];
    await metadata(this.project).atomicJson(await this.file(compositionId), result); return result;
  }
  async collaborationState() {
    const directory = await metadata(this.project).directory(this.project.root);
    const capabilityFile = await metadata(this.project).readJson<any>(path.join(directory, 'capabilities.json'), null);
    const annotations = (await this.owners.retainedAnnotations()).map(({ sourceStatus, ...thread }: any) => thread);
    const contextDir = await confined(this.project.root, metadata(this.project).rho + '/contexts', true);
    const names = await metadata(this.project).names(contextDir).catch(e => { if (e.code === 'ENOENT') return []; throw e; });
    requireThat(names.length <= (this.owners.assembly.config.maxContexts ?? 128), 'limit', 'Context retention budget exceeded.');
    let bytes = 0;
    const contexts = [];
    for (const name of names.filter(n => /^[a-f0-9]{64}\.json$/.test(n))) {
      const file = await confined(contextDir, name, true);
      bytes += (await metadata(this.project).stat(file)).size;
      requireThat(bytes <= this.limits.maxMetadataBytes, 'limit', 'Context export byte budget exceeded.');
      contexts.push({ contextId: name.slice(0, -5), context: await metadata(this.project).readJson(file) });
    }
    return { capabilities: capabilityFile ?? await new Capabilities(this.owners.assembly, this.project).state(), interactions: await new Interactions(this.project, this.owners).list('', true), annotations, contexts, configured: !!capabilityFile };
  }
  async save(format = 2) {
    requireThat([1, 2, 3].includes(format), 'invalid', 'Select archive format 1, 2 or 3.');
    const collaboration = await this.collaborationState();
    const compositions = await this.compositions(true);
    requireThat(format === 3 || !(collaboration.configured || collaboration.interactions.length || collaboration.annotations.length || collaboration.contexts.length || compositions.some(c => c.format)), 'condition', 'Archive format 3 is required to preserve collaboration state; older formats would be lossy.');
    const workspace = { ...(format === 3 ? { capabilities: collaboration.capabilities, interactions: collaboration.interactions, annotations: collaboration.annotations, contexts: collaboration.contexts } : {}), schemaVersion: format, sourceProjectId: this.project.id, acknowledgedAt: now(), documents: await this.owners.retainedDocuments(), resources: (await this.owners.retainedResources()).map(({ storage, ...r }) => r), compositions, selection: await metadata(this.project).readJson(path.join(await metadata(this.project).directory(this.project.root), 'selection.json'), null) };
    requireThat(Buffer.byteLength(JSON.stringify(workspace)) <= this.limits.maxMetadataBytes, 'limit', 'Workspace metadata exceeds the export byte budget; acknowledged owner state is retained.', { limit: 'maxMetadataBytes', maximum: this.limits.maxMetadataBytes });
    await metadata(this.project).atomicJson(path.join(await metadata(this.project).directory(this.project.root), 'workspace.json'), workspace);
    return workspace;
  }
  async export(destination: string, format = 2) {
    const workspace = await this.save(format);
    this.owners.need('files');
    requireThat(!destination.split('/').some(p => ['.rho', '.git'].includes(p)), 'scope', 'Choose an export directory outside internal state.');
    const target = await confined(this.project.root, destination, true);
    const parent = path.dirname(target);
    await fs.mkdir(parent, { recursive: true });
    await confined(this.project.root, path.relative(this.project.root, parent) || '.');
    await fs.mkdir(target, { mode: 0o700 }); // exclusive new directory is the write condition
    await fs.mkdir(path.join(target, 'artifacts'));
    const inventory: { path: string; bytes: number; sha256: string; resource?: string }[] = [];
    await atomicJson(path.join(target, 'workspace.json'), workspace);
    const wb = await fs.readFile(path.join(target, 'workspace.json'));
    inventory.push({ path: 'workspace.json', bytes: wb.length, sha256: digest(wb) });
    for (const resource of workspace.resources) {
      const { data } = await this.owners.need('files').bytes(resource);
      const relative = 'artifacts/' + resource.id + '-' + resource.version;
      await atomicBytes(path.join(target, relative), data);
      inventory.push({ path: relative, bytes: data.length, sha256: digest(data), resource: resource.id });
    }
    await atomicJson(path.join(target, 'manifest.json'), { schemaVersion: format, complete: true, exportedAt: now(), sourceProjectId: this.project.id, inventory, scope: 'Acknowledged drafts, resource bytes/provenance, selections and composition intent. No native execution is replayed.' });
    return { destination, state: 'complete', files: inventory.length, writeCondition: 'new-directory', manifestDigest: digest(await fs.readFile(path.join(target, 'manifest.json'))) };
  }
  // Phase 0: Pure read-only archive, digest, schema and quota preflight.
  // Never mutates disk or stops any runtime so an invalid/corrupt archive cannot harm live work.
  async preflightRestore(source: string): Promise<PreparedRestore> {
    const fileLimits = this.owners.files?.limits ?? { maxResources: 1024, maxFileBytes: 64 * 1024 * 1024, maxArtifactBytes: 512 * 1024 * 1024 };
    requireThat(!source.split('/').some(p => ['.rho', '.git'].includes(p)), 'scope', 'Select an import outside internal owner state.');
    const directory = await confined(this.project.root, source);
    const manifestFile = await confined(directory, 'manifest.json');
    requireThat((await fs.stat(manifestFile)).size <= 1024 * 1024, 'limit', 'Export manifest exceeds byte limit.', { limit: 'maxRequestBytes' });
    const manifest = await readJson<any>(manifestFile);
    requireThat([1, 2, 3].includes(manifest.schemaVersion) && manifest.complete === true && Array.isArray(manifest.inventory) && manifest.inventory.length <= fileLimits.maxResources + 1, 'invalid', 'Unsupported or incomplete export manifest.');
    requireThat(manifest.inventory.every((f: any) => typeof f.path === 'string' && Number.isSafeInteger(f.bytes) && f.bytes >= 0 && /^[a-f0-9]{64}$/.test(f.sha256) && (!f.resource || /^[a-f0-9]{64}$/.test(f.resource))) && new Set(manifest.inventory.map((f: any) => f.path)).size === manifest.inventory.length, 'invalid', 'Invalid or duplicate export inventory entries.');
    requireThat(manifest.inventory.filter((f: any) => f.path === 'workspace.json' && !f.resource).length === 1, 'condition', 'Workspace metadata must be covered by the verified manifest.');
    const missing = new Set<string>();
    const artifactBytes = new Map<string, Buffer>();
    let total = 0;
    for (const file of manifest.inventory) {
      const location = await confined(directory, file.path, true);
      let stat;
      try { stat = await fs.stat(location); } catch (e: any) { if (e.code !== 'ENOENT' || file.path === 'workspace.json') throw e; missing.add(file.path); continue; }
      total += stat.size;
      requireThat(stat.isFile() && stat.size <= (file.path === 'workspace.json' ? this.limits.maxMetadataBytes : fileLimits.maxFileBytes) && total <= fileLimits.maxArtifactBytes + this.limits.maxMetadataBytes, 'limit', 'Restore bytes exceed artifact budgets.', { limit: 'maxArtifactBytes' });
      const bytes = await fs.readFile(location);
      requireThat(bytes.length === file.bytes && digest(bytes) === file.sha256, 'condition', 'An exported file failed byte verification.', { file: file.path });
      if (file.path !== 'workspace.json') artifactBytes.set(file.path, bytes);
    }
    const workspace = await readJson<any>(await confined(directory, 'workspace.json'));
    const validate = manifest.schemaVersion === 3 ? validateWorkspace3 : validateWorkspace;
    requireThat(workspace.schemaVersion === manifest.schemaVersion && validate(workspace), 'invalid', 'Workspace metadata does not match the versioned schemas.', { fields: validate.errors ?? [] });

    // Preflight owner quotas and schemas upfront so write loops cannot fail mid-apply on limits.
    if (this.owners.documents && typeof (this.owners.documents as any).preflightRestore === 'function') {
      await (this.owners.documents as any).preflightRestore(workspace.documents as DocumentState[]);
    }
    if (this.owners.files && typeof (this.owners.files as any).preflightRestore === 'function') {
      const presentResources: Array<{ id: string; version: string; bytes: number }> = [];
      for (const resource of workspace.resources as Resource[]) {
        const entry = manifest.inventory.find((f: any) => f.resource === resource.id && f.sha256 === resource.version);
        if (!entry || missing.has(entry.path)) continue;
        presentResources.push({ id: resource.id, version: resource.version, bytes: artifactBytes.get(entry.path)?.length ?? resource.bytes });
      }
      await (this.owners.files as any).preflightRestore(presentResources);
    }
    // Strip dynamically computed `availability` when comparing compositions so retrying after a
    // partial crash does not misclassify its own previously written composition as a conflict.
    const stripAvailability = (c: any) => {
      if (!c || typeof c !== 'object') return c;
      const { availability: _avail, ...rest } = c;
      return rest;
    };
    const existingCompositions = await this.compositions(true);
    const existingCompIds = new Set(existingCompositions.map((c: any) => c.compositionId));
    let newCompCount = 0;
    const compositionPlan: Array<{ composition: any; current: any | null; conflict: boolean }> = [];
    for (const composition of workspace.compositions) {
      const current = await metadata(this.project).readJson<any>(await this.file(composition.compositionId), null);
      const conflict = Boolean(current && canonical(stripAvailability(current)) !== canonical(stripAvailability(composition)));
      if (!current && !conflict && !existingCompIds.has(composition.compositionId)) {
        existingCompIds.add(composition.compositionId);
        newCompCount++;
      }
      compositionPlan.push({ composition, current, conflict });
    }
    requireThat(existingCompositions.length + newCompCount <= this.limits.maxCompositions, 'limit', 'Composition retention limit reached during restore.', { limit: 'maxCompositions' });

    let preparedAnnotations: { state: any[]; report: any[]; preExistingRetained?: number } | null = null;
    let preparedInteractions: { state: any; report: any[] } | null = null;
    const contextDir = await confined(this.project.root, metadata(this.project).rho + '/contexts', true);
    const existingContextNames = await metadata(this.project).names(contextDir).catch((e: any) => (e.code === 'ENOENT' ? [] as string[] : Promise.reject(e)));
    const existingContextIds = new Set(existingContextNames.filter(n => /^[a-f0-9]{64}\.json$/.test(n)).map(n => n.slice(0, -5)));
    if (workspace.schemaVersion === 3) {
      const imported = workspace.capabilities;
      requireThat(imported?.schemaVersion === 1 && Number.isSafeInteger(imported.version) && imported.version >= 0 && Array.isArray(imported.enabled) && new Set(imported.enabled).size === imported.enabled.length && imported.enabled.every((id: string) => this.owners.assembly.isKnown(id)) && Array.isArray(imported.receipts) && imported.receipts.length <= new Capabilities(this.owners.assembly, this.project).limits.maxReceipts, 'invalid', 'Invalid archived capability state.');
      for (const c of workspace.compositions) if (c.format) {
        this.structured().validate(c);
        requireThat(c.history.length <= this.limits.maxUndo && c.receipts.length <= this.limits.maxReceipts, 'limit', 'Archived composition history exceeds configured retention.');
        for (const history of c.history) this.structured().validate({ ...history.snapshot, format: c.format });
      }
      if (this.owners.annotations) preparedAnnotations = await this.owners.annotations.prepareRestore(workspace.annotations);
      preparedInteractions = await new Interactions(this.project, this.owners, this.interactions).prepareRestore(workspace.interactions);
      requireThat(new Set(workspace.contexts.map((item: any) => item?.contextId)).size === workspace.contexts.length, 'invalid', 'Archived contexts must have unique identities.');
      let newContextCount = 0;
      for (const item of workspace.contexts) {
        requireThat(/^[a-f0-9]{64}$/.test(item?.contextId) && item.context && typeof item.context.principal === 'string' && typeof item.context.projectId === 'string' && ['not-fetched', 'tool-fetched'].includes(item.context.delivery) && Buffer.byteLength(JSON.stringify(item.context)) <= (this.owners.assembly.config.maxContextBytes ?? 1024 * 1024), 'invalid', 'Invalid archived context.');
        if (this.owners.agent && !existingContextIds.has(item.contextId)) {
          existingContextIds.add(item.contextId);
          newContextCount++;
        }
      }
      requireThat(existingContextNames.length + newContextCount <= (this.owners.assembly.config.maxContexts ?? 128), 'limit', 'Context restore retention limit reached.');
    }

    return { source, directory, manifest, missing, artifactBytes, workspace, compositionPlan, preparedAnnotations, preparedInteractions };
  }

  // Inspects live Documents state for unsaved dirty buffers, crashed pendingSave records,
  // or unacknowledged external disk modifications (ignoring exact idempotent matches to the
  // archive being restored so crash-recovery retries converge cleanly).
  async inspectDirtyDocuments(archivedDocuments: ReadonlyArray<any>): Promise<{ blockers: DirtyDocumentBlocker[]; records: any[] }> {
    const existing = await this.owners.retainedDocuments();
    const archivedById = new Map(archivedDocuments.map((d: any) => [d.id, d]));
    const blockers: DirtyDocumentBlocker[] = [];
    const records: any[] = [];
    const sameDocumentState = (a: any, b: any) =>
      Boolean(
        a && b
        && a.id === b.id
        && a.path === b.path
        && a.version === b.version
        && (a.revision ?? null) === (b.revision ?? null)
        && a.content === b.content
        && !a.pendingSave,
      );
    for (const doc of existing) {
      const archived = archivedById.get(doc.id);
      let diskBytes: Buffer | null = null;
      if (typeof doc.path === 'string' && doc.path && !doc.path.startsWith('@')) {
        const filePath = await confined(this.project.root, doc.path, true).catch(() => null);
        if (filePath) diskBytes = await fs.readFile(filePath).catch(() => null);
      }
      const actualDigest = diskBytes ? digest(diskBytes) : null;
      const hasConflictingDiskFile = diskBytes !== null && actualDigest !== (doc.diskDigest ?? null);
      // Idempotent retry after a mid-restore crash: if the buffer already matches the archive's
      // exact id/path/version/revision/content and has no conflicting modified file on disk,
      // treat it as converged rather than an unsaved pre-restore draft.
      if (sameDocumentState(doc, archived) && !hasConflictingDiskFile) continue;
      const diskDiverged = actualDigest !== (doc.diskDigest ?? null);
      const isDirty = doc.dirty === true;
      const hasPendingSave = Boolean(doc.pendingSave);
      if (isDirty || hasPendingSave || diskDiverged) {
        blockers.push({
          documentId: doc.id,
          path: doc.path,
          version: doc.version,
          ...(typeof doc.revision === 'number' ? { revision: doc.revision } : {}),
          dirty: isDirty,
          pendingSave: hasPendingSave,
          diskDiverged,
          ...(doc.author ? { author: doc.author } : {}),
          ...(doc.acknowledgedAt ? { acknowledgedAt: doc.acknowledgedAt } : {}),
        });
        records.push(doc);
      }
    }
    return { blockers, records };
  }

  // Removes stashed dirty document metadata entries from `.rho/plugins/documents/` ONLY after
  // `stashPreRestoreArtifacts` has durably persisted them under `.rho/rho/pre-restore/<restoreId>/`.
  async resetStashedDocumentBuffers(documentIds: ReadonlyArray<string>): Promise<void> {
    if (!documentIds.length) return;
    const targets = new Set(documentIds);
    const dir = await confined(this.project.root, '.rho/plugins/documents', true);
    const documents = metadata(this.project, 'documents');
    const names = await documents.names(dir).catch((e: any) => (e.code === 'ENOENT' ? [] as string[] : Promise.reject(e)));
    for (const name of names) {
      if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
      const file = await confined(dir, name, true);
      const doc = await documents.readJson<any>(file, null);
      if (doc && targets.has(doc.id)) {
        await documents.remove(file);
        if (documents.handles(file)) await documents.remove(file.slice(0, -5) + '.base');
      }
    }
  }

  async restore(source: string, author: string, options: WorkspaceRestoreOptions = {}) {
    const report = await transactMetadata(this.project, () => this.applyArchive(source, author, options), true);
    await atomicJson(path.join(await metadata(this.project).directory(this.project.root), 'restore-report.json'), report);
    if (options.stateDir) await clearRestoreJournal(options.stateDir, this.project.id);
    return report;
  }

  private async applyArchive(source: string, author: string, options: WorkspaceRestoreOptions) {
    // Phase 0: Pure read-only archive, digest, schema and quota preflight BEFORE any gate or runtime stop.
    const prepared = options.preflight ?? await this.preflightRestore(source);

    let effectiveEpoch = options.workspaceEpoch;
    let preRestoreBackup = options.preRestoreBackup;
    let clearedCheckpoints = options.clearedCheckpoints;
    let stashedDocuments = options.stashedDocuments;

    if (options.beforeApply) {
      // Phase 1 (route-coordinated): 5-gate concurrency preflight + runtime/session/checkpoint/buffer reset.
      const phase1 = await options.beforeApply(prepared);
      if (phase1) {
        if (phase1.workspaceEpoch !== undefined) effectiveEpoch = phase1.workspaceEpoch;
        if (phase1.preRestoreBackup !== undefined) preRestoreBackup = phase1.preRestoreBackup;
        if (phase1.clearedCheckpoints !== undefined) clearedCheckpoints = phase1.clearedCheckpoints;
        if (phase1.stashedDocuments !== undefined) stashedDocuments = phase1.stashedDocuments;
      }
    } else {
      // Direct programmatic callers cannot silently bypass the unsaved dirty-buffer hard gate.
      const dirty = await this.inspectDirtyDocuments(prepared.workspace.documents ?? []);
      if (dirty.blockers.length) {
        requireThat(
          options.dirtyDocumentsPolicy === 'stash-and-reset',
          'conflict',
          `Workspace restore refused while ${dirty.blockers.length} document(s) have unsaved changes or disk divergence (${dirty.blockers.map(d => d.path).join(', ')}). Save or resolve them first, or retry with dirtyDocumentsPolicy: "stash-and-reset" to archive them under ${metadata(this.project).rho}/pre-restore/ before restoring.`,
          {
            reason: 'dirty_documents_present',
            action: 'dirtyDocumentsPolicy',
            dirtyDocuments: dirty.blockers,
          },
        );
        const restoreId = `epoch-${effectiveEpoch ?? 0}-${Date.now()}`;
        const stashed = await stashPreRestoreArtifacts(this.project.root, restoreId, {
          directory: metadata(this.project).rho,
          archiveSource: source,
          workspaceEpoch: effectiveEpoch ?? 0,
          dirtyDocuments: dirty.records,
        });
        await this.resetStashedDocumentBuffers(dirty.blockers.map(d => d.documentId));
        preRestoreBackup = stashed.backupRelativePath;
        stashedDocuments = stashed.stashedDocuments;
      }
    }

    const { directory, manifest, missing, artifactBytes, workspace, compositionPlan, preparedAnnotations, preparedInteractions } = prepared;

    // Phase 2: Persist local-stateDir restore intent journal BEFORE the first owner write,
    // apply each owner idempotently, commit restore-report.json, and only then clear the journal.
    if (options.stateDir) {
      await writeRestoreJournal(options.stateDir, {
        schemaVersion: 1,
        state: 'applying',
        phase: 'applying-snapshots',
        projectId: this.project.id,
        projectRoot: this.project.root,
        archiveSource: source,
        workspaceEpoch: effectiveEpoch ?? 0,
        ...(preRestoreBackup ? { preRestoreBackup } : {}),
        startedAt: now(),
        pid: process.pid,
      });
    }

    const report: any = {
      sourceProjectId: workspace.sourceProjectId,
      mode: 'additive-merge',
      phaseOrder: 'two-phase-aligned',
      ...(effectiveEpoch !== undefined ? { workspaceEpoch: effectiveEpoch } : {}),
      ...(preRestoreBackup ? { preRestoreBackup } : {}),
      ...(typeof clearedCheckpoints === 'number' && clearedCheckpoints > 0 ? { clearedCheckpoints } : {}),
      ...(typeof stashedDocuments === 'number' && stashedDocuments > 0 ? { stashedDocuments } : {}),
      documents: [],
      resources: [],
      compositions: [],
      execution: 'not-replayed',
      retainedArchive: source,
      ...(preparedAnnotations && typeof preparedAnnotations.preExistingRetained === 'number'
        ? { preExistingRetained: { annotations: preparedAnnotations.preExistingRetained } }
        : {}),
    };
    for (const doc of workspace.documents as DocumentState[]) report.documents.push(this.owners.documents ? await this.owners.documents.restore(doc, author) : { documentId: doc.id, state: 'unavailable', owner: 'documents' });
    if (options.faultInjectAfter === 'documents') throw new Error('Injected crash after documents restore.');
    for (const resource of workspace.resources as Resource[]) {
      const entry = manifest.inventory.find((f: any) => f.resource === resource.id && f.sha256 === resource.version);
      if (!entry || missing.has(entry.path)) { report.resources.push({ resource: { id: resource.id, version: resource.version }, state: 'missing' }); continue; }
      const data = artifactBytes.get(entry.path) ?? await fs.readFile(await confined(directory, entry.path));
      report.resources.push(this.owners.files ? await this.owners.files.restore(resource, data) : { resource: { id: resource.id, version: resource.version }, state: 'unavailable', owner: 'files' });
    }
    if (options.faultInjectAfter === 'files') throw new Error('Injected crash after files restore.');
    for (const { composition, conflict } of compositionPlan) {
      if (conflict) { report.compositions.push({ compositionId: composition.compositionId, state: 'conflict' }); continue; }
      // Restore references even if a UI entry is missing. Reading or restoring
      // this intent never submits scientific work.
      const availability = Object.fromEntries(composition.views.map((v: any) => [v.id, v.component === actionFormComponent.id ? { state: 'entry-installed', visibility: 'unobserved' } : this.owners.assembly.viewAvailability(v.component, v.version)]));
      await metadata(this.project).atomicJson(await this.file(composition.compositionId), { ...composition, availability });
      report.compositions.push({ compositionId: composition.compositionId, state: 'unavailable', views: composition.views.length });
    }
    if (options.faultInjectAfter === 'compositions') throw new Error('Injected crash after compositions restore.');
    if (workspace.selection) {
      const file = path.join(await metadata(this.project).directory(this.project.root), 'selection.json');
      const current = await metadata(this.project).readJson<any>(file, null);
      if (current && canonical(current) !== canonical(workspace.selection)) report.selection = { state: 'conflict' };
      else {
        try {
          const table = await this.owners.need('tables').rows(workspace.selection.resource);
          requireThat(table.entityKey && workspace.selection.entities.every((id: string) => table.rows.some(r => r[table.entityKey!] === id)), 'stale', 'Restored selection references absent entities.');
          await metadata(this.project).atomicJson(file, workspace.selection); report.selection = { state: 'available' };
        } catch { report.selection = { state: 'unavailable', reference: workspace.selection, reason: 'Referenced resource or entities are unavailable; intent is retained in this report.' }; }
      }
    }
    if (workspace.schemaVersion === 3) {
      const rhoDir = await metadata(this.project).directory(this.project.root);
      const imported = workspace.capabilities;
      const existing = await metadata(this.project).readJson<any>(path.join(rhoDir, 'capabilities.json'), null);
      report.capabilities = { state: existing && canonical(existing) !== canonical(imported) ? 'conflict' : 'available', missing: imported.enabled.filter((id: string) => !this.owners.assembly.descriptor(id)) };
      if (report.capabilities.state === 'available') await metadata(this.project).atomicJson(path.join(rhoDir, 'capabilities.json'), imported);
      // Importing selection never imports credentials, grants, bindings or tasks.
      // Private caller selections are deliberately absent from format 3.
      report.interactions = preparedInteractions!.report;
      await metadata(this.project).atomicJson(path.join(rhoDir, 'interactions.json'), preparedInteractions!.state);
      report.annotations = this.owners.annotations && preparedAnnotations
        ? (typeof (this.owners.annotations as any).commitRestore === 'function'
            ? await (this.owners.annotations as any).commitRestore(preparedAnnotations)
            : await this.owners.annotations.restore(workspace.annotations))
        : workspace.annotations.map((t: any) => ({ annotationId: t.annotationId, state: 'unavailable', owner: 'annotations' }));
      report.contexts = [];
      const writableContextDir = await metadata(this.project).directory(this.project.root, 'contexts');
      for (const item of workspace.contexts) {
        const file = path.join(writableContextDir, item.contextId + '.json'), old = await metadata(this.project).readJson<any>(file, null);
        const state = !this.owners.agent ? 'unavailable' : old && canonical(old) !== canonical(item.context) ? 'conflict' : 'available';
        if (state === 'available' && !old) {
          await metadata(this.project).atomicJson(file, item.context);
        }
        report.contexts.push({ contextId: item.contextId, state });
      }
    }
    return report;
  }
}
