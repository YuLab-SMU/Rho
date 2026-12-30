import { operationRule } from './operations/definitions.js';
import path from 'node:path';
import { atomicJson, canonical, digest, requireThat, stateDirectory } from '@rho-workspace/plugin-contracts';
import { readOpenAnnotationSummaries } from '@rho-workspace/plugin-annotations';
import { ownerMetadata } from './storage/metadata.js';
import { Capabilities, rhoSkillsForOperation, rhoWorkspaceSkill } from './capabilities.js';
import { externalProjectSources, projectKindOf } from './project-paths.js';
import { currentBuildStamp, processBuildStamp } from './build-stamp.js';
import { foundationPaths } from './foundation.js';
import { readCachedUpdate } from './update-check.js';
import { servedOperationSkill } from './skill-registry.js';
import { protocol } from './protocol.js';
import { schemaClosure } from './protocol-discovery.js';
import type { Principal, Project } from './state.js';
import type { Plugins } from './plugins.js';
const size = (v: any) => Buffer.byteLength(JSON.stringify(v)) + 64;
const clipCondition = (text: string, max = 320) => {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const sentence = Math.max(cut.lastIndexOf('. '), cut.lastIndexOf('; '));
  return (sentence > Math.floor(max * 0.5) ? cut.slice(0, sentence + 1) : cut.trimEnd() + '…');
};
const derefSchema = (schema: any, definitions: Record<string, any>, seen = new Set<string>()): any => {
  if (!schema || typeof schema !== 'object') return schema;
  if (typeof schema.$ref === 'string' && schema.$ref.startsWith('#/definitions/')) {
    const name = schema.$ref.slice('#/definitions/'.length);
    if (!seen.has(name) && Object.hasOwn(definitions, name)) {
      seen.add(name);
      return derefSchema(definitions[name], definitions, seen);
    }
  }
  return schema;
};
const compactOutputSchema = (raw: any, definitions: Record<string, any>): Record<string, any> => {
  const resolved = derefSchema(raw, definitions);
  if (!resolved || typeof resolved !== 'object') return { type: 'object' };
  if (resolved.properties && typeof resolved.properties === 'object') {
    const properties: Record<string, Record<string, unknown>> = {};
    for (const [key, prop] of Object.entries(resolved.properties as Record<string, any>)) {
      const child = derefSchema(prop, definitions);
      if (!child || typeof child !== 'object') { properties[key] = {}; continue; }
      if (typeof child.type === 'string' || Array.isArray(child.type)) properties[key] = { type: child.type };
      else if (Array.isArray(child.enum)) properties[key] = { enum: child.enum.slice(0, 8) };
      else if ('const' in child) properties[key] = { const: child.const };
      else if (child.properties) properties[key] = { type: 'object' };
      else if (child.items) properties[key] = { type: 'array' };
      else properties[key] = {};
    }
    const required = Array.isArray(resolved.required) ? resolved.required.filter((k: unknown) => typeof k === 'string' && Object.hasOwn(properties, k)) : undefined;
    return { type: 'object', properties, ...(required?.length ? { required } : {}) };
  }
  if (resolved.type === 'array') {
    const item = derefSchema(resolved.items, definitions);
    const itemType = typeof item?.type === 'string' ? item.type : item?.properties ? 'object' : undefined;
    return { type: 'array', ...(itemType ? { items: { type: itemType } } : {}) };
  }
  if (typeof resolved.type === 'string' || Array.isArray(resolved.type)) return { type: resolved.type };
  return { type: 'object' };
};
const workspaceSkillMethods = new Set([...rhoWorkspaceSkill.requires, 'capability.configure']);

const rhoSummary = 'The project in Rho: its folder\'s entries, managed runs, the views on the person\'s screen and what is selected in them, the task map, and which plugins are on.';
const metadata = new Set(['capability.index', 'capability.resolve', 'binding.activity.append', 'task.routing.put', 'feedback.submit', 'view.observe', 'view.observations.read']);
const OWNER_ALIASES: Record<string, string> = {
  annotation: 'annotations',
  comment: 'annotations',
  comments: 'annotations',
  review: 'annotations',
  reviews: 'annotations',
  note: 'annotations',
  notes: 'annotations',
  feedback: 'annotations',
  document: 'documents',
  figure: 'figures',
  table: 'tables',
  file: 'files',
  skill: 'skills',
  chart: 'charts',
  requirement: 'requirements',
};

const ANNOTATION_SEARCH_SYNONYMS = /(?:^|[\s,./:_-])(?:annotations?|comments?|reviews?|feedback|sticky|notes?)(?:$|[\s,./:_-])|批注|评论|审阅|便签/i;

const METHOD_PREFIX_ALIASES: Record<string, string> = {
  annotations: 'annotation',
  documents: 'document',
  figures: 'figure',
  tables: 'data',
  files: 'resource',
  charts: 'data',
};

function suggestOperations(requested: string, entries: ReadonlyArray<{ id: string; owner: string }>): { suggestions: string[]; exactMatch: boolean } {
  const lower = requested.trim().toLowerCase();
  if (!lower) return { suggestions: [], exactMatch: false };
  const scored: Array<{ id: string; score: number }> = [];
  const dotIdx = lower.indexOf('.');
  const reqPrefix = dotIdx > 0 ? lower.slice(0, dotIdx) : lower;
  const reqSuffix = dotIdx > 0 ? lower.slice(dotIdx + 1) : '';
  const mappedPrefix = METHOD_PREFIX_ALIASES[reqPrefix];
  const singularPrefix = reqPrefix.endsWith('s') && reqPrefix.length > 2 ? reqPrefix.slice(0, -1) : reqPrefix;

  for (const e of entries) {
    const idLower = e.id.toLowerCase();
    let score = 0;
    if (mappedPrefix && reqSuffix && idLower === `${mappedPrefix}.${reqSuffix}`) score = 100;
    else if (reqSuffix && idLower === `${singularPrefix}.${reqSuffix}`) score = 95;
    else if (mappedPrefix && idLower.startsWith(`${mappedPrefix}.`) && reqSuffix && idLower.includes(reqSuffix)) score = 80;
    else if (reqSuffix && idLower.endsWith(`.${reqSuffix}`) && (e.owner === reqPrefix || e.owner === OWNER_ALIASES[reqPrefix])) score = 75;
    else if (e.owner === reqPrefix || e.owner === OWNER_ALIASES[reqPrefix]) score = 50;
    else if (idLower.includes(lower) || lower.includes(idLower)) score = 40;
    if (score > 0) scored.push({ id: e.id, score });
  }
  scored.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
  return {
    suggestions: scored.map(s => s.id).slice(0, 5),
    exactMatch: (scored[0]?.score ?? 0) >= 95,
  };
}

// Pre-seed selected authorized immutable contracts (+ required skills) into the project+profile
// MCP knowledge cache (`mcp-knowledge-<hash>`) used by `@rho-workspace/plugin-agent/mcp`.
// Preserves full SHA-256 content verification and server-side `assertContract` enforcement.
export async function preseedProjectContracts(
  discovery: Discovery,
  stateDir: string,
  methods: readonly string[],
): Promise<Record<string, string>> {
  const profile = discovery.principal.profile;
  if (!profile || !methods.length) return {};
  const catalog = await discovery.snapshot();
  const directory = await stateDirectory(stateDir, 'mcp-knowledge-' + digest(canonical([discovery.project.id, profile])));
  const seeded: Record<string, string> = {};
  for (const method of methods) {
    const entry = catalog.entries.find(e => e.id === method);
    if (!entry) continue;
    const contractObj = catalog.objects.get(entry.contractRef);
    if (!contractObj) continue;
    const refs = [entry.contractRef, ...(Array.isArray(contractObj.content?.requiredSkillRefs) ? contractObj.content.requiredSkillRefs : [])];
    for (const ref of refs) {
      const obj = catalog.objects.get(ref);
      if (!obj || !/^[a-f0-9]{64}$/.test(ref)) continue;
      await atomicJson(path.join(directory, ref + '.json'), obj).catch(() => {});
    }
    seeded[method] = entry.contractRef;
  }
  return seeded;
}

export interface DiscoveryLiveContext {
  listWorkspaces?: () => Promise<Array<{ compositionId: string; title?: string; purpose?: string; createdBy?: string; author?: string; version: number; views: number }>>;
  activeWorkspaceId?: () => string | null;
}

// A projection of the existing selected descriptors and public contracts. No
// second capability registry, persisted cache or invalidation daemon is created.
export class Discovery {
  constructor(
    public plugins: Plugins,
    public project: Project,
    public principal: Principal,
    public route: any,
    public bindings: any[],
    private capabilities = new Capabilities(plugins, project),
    private liveContext?: DiscoveryLiveContext,
  ) {}
  role() { return this.principal.kind === 'browser' ? 'browser' : this.principal.profile === 'layered-presentation' ? 'presentation' : this.principal.methods.includes('binding.activity.append') ? 'adapter' : 'business'; }
  async snapshot() {
    const capabilities = this.capabilities, state = await capabilities.state(), role = this.role();
    const caller = this.bindings.find(b => b.principal === this.principal.id && b.attachment?.taskId === this.route?.taskId && b.attachment?.role === role);
    if (role === 'presentation') requireThat(caller && this.route?.presenter?.bindingId === caller.id, 'scope', 'Only the currently assigned presenter may observe its capability projection.');
    const authorizationRef = digest(canonical({ principal: this.principal.id, methods: [...this.principal.methods].sort(), profile: this.principal.profile ?? null, pluginFilter: this.principal.pluginFilter ?? null, project: this.project.id, configuration: state, route: this.route, callerBindingId: caller?.id ?? null }));
    const externalSources = externalProjectSources(this.project).slice(0, 32);
    const [runningStamp, diskStamp] = await Promise.all([processBuildStamp(), currentBuildStamp()]);
    const cachedUpdate = await readCachedUpdate(foundationPaths(), runningStamp.version).catch(() => null);
    const stableScope = {
      projectId: this.project.id,
      taskId: this.route?.taskId ?? null,
      compositionId: this.route?.compositionId ?? null,
      callerBindingId: caller?.id ?? null,
      projectRoot: this.project.root,
      projectKind: projectKindOf(this.project),
      ...(externalSources.length ? { sources: externalSources } : {}),
    };
    const workspaces = this.liveContext?.listWorkspaces
      ? (await this.liveContext.listWorkspaces().catch(() => [])).slice(0, 16)
      : [];
    const activeWorkspaceId = this.liveContext?.activeWorkspaceId?.() ?? null;
    const annMeta = ownerMetadata(this.project.root, this.plugins.records.get(this.project.id), 'annotations');
    const rawOpenAnnotations = await readOpenAnnotationSummaries(this.project.root, annMeta).catch(() => []);
    const scopeHint: Record<string, any> = {
      ...stableScope,
      callerPrincipal: this.principal.id,
      ...(this.principal.label ? { callerLabel: this.principal.label } : {}),
      ...(activeWorkspaceId ? { activeWorkspaceId } : {}),
      ...(workspaces.length ? { workspaces } : {}),
      rhoVersion: runningStamp.version,
      rhoBuildId: runningStamp.buildId,
      ...(runningStamp.gitCommit ? { rhoGitCommit: runningStamp.gitCommit } : {}),
      ...(runningStamp.pluginsCommit ? { pluginsCommit: runningStamp.pluginsCommit } : {}),
      rhoOrigin: runningStamp.origin,
      ...(diskStamp.buildId !== runningStamp.buildId ? { staleBuild: true } : {}),
      ...(cachedUpdate?.updateAvailable ? { updateAvailable: cachedUpdate.latestVersion } : {}),
    };
    const objects = new Map<string, any>(), entries: any[] = [];
    const make = (kind: string, content: any) => { const ref = digest(canonical(content)); objects.set(ref, { ref, kind, content }); return ref; };
    for (const operation of await capabilities.operationStatus(this.principal, state)) {
      if (operation.method.startsWith('session.') || (operation.method.startsWith('project.') && operation.method !== 'project.entries' && operation.method !== 'project.paths')) continue;
      if (!operation.authorized || operation.state !== 'available' || metadata.has(operation.method)) continue;
      if (role === 'presentation' && !['workspace.observe', 'workspace.enhance'].includes(operation.method)) continue;
      if (role !== 'presentation' && ['workspace.observe', 'workspace.enhance'].includes(operation.method)) continue;
      const owner = operation.owner ?? 'rho', descriptor = this.plugins.descriptor(owner);
      let skills = descriptor?.skills ?? [];
      if (role === 'presentation') skills = this.plugins.descriptor('agent')?.skills.filter(s => s.id === 'agent.presentation') ?? [];
      else if (owner === 'agent') skills = skills.filter(s => s.id === (operation.method.startsWith('feedback.') ? 'agent.feedback' : 'agent.workspace'));
      const applicationSkillIds = new Set<string>();
      if (role !== 'presentation') {
        const applicationSkills = [
          ...(workspaceSkillMethods.has(operation.method) ? [rhoWorkspaceSkill] : []),
          ...rhoSkillsForOperation(operation.method),
        ];
        for (const skill of applicationSkills) applicationSkillIds.add(skill.id);
        skills = [...applicationSkills, ...skills].filter((skill, index, all) => all.findIndex(candidate => candidate.id === skill.id) === index);
      }
      const chosenSkills = skills.slice(0, 8);
      const skillRefs = chosenSkills.map(s => {
        const served = servedOperationSkill(s, applicationSkillIds.has(s.id) || owner === 'rho' || !descriptor ? 'rho' : owner);
        if (role === 'presentation') {
          return make('skill', { id: served.id, version: served.version, digest: served.digest, content: served.content, requires: served.requires, example: served.example, failureRecipes: served.failureRecipes, owner: served.owner, name: served.name, kind: served.kind, mutable: served.mutable, source: served.source, access: served.access });
        }
        const intent = typeof (s as any).intent === 'string' && (s as any).intent.trim()
          ? (s as any).intent.replace(/\s+/g, ' ').trim()
          : served.id;
        const uri = `skill://${served.owner}/${served.name}/SKILL.md`;
        const compactContent = `${intent} [skills/get: ${uri}]`;
        return make('skill', {
          id: served.id,
          version: served.version,
          digest: digest(compactContent),
          content: compactContent,
          owner: served.owner,
          name: served.name,
          kind: served.kind,
          mutable: served.mutable,
        });
      });
      const inputSchema = structuredClone(protocol.operations[operation.method]);
      delete inputSchema.properties.projectId; inputSchema.required = inputSchema.required.filter((k: string) => k !== 'projectId');
      if (operation.method === 'resource.read') inputSchema.properties.maxBytes = { ...inputSchema.properties.maxBytes, maximum: this.plugins.config.resources?.maxReadBytes ?? this.plugins.need('files').fileLimits.maxReadBytes };
      const outputSchema = compactOutputSchema(protocol.responses[operation.method], protocol.definitions);
      const definitions = schemaClosure([inputSchema, outputSchema], protocol.definitions);
      const effect = operationRule(operation.method)?.effect;
      requireThat(effect, 'condition', 'The selected application operation needs an explicit effect contract.');
      const rawCondition = protocol.descriptions[operation.method as keyof typeof protocol.descriptions] ?? operation.method;
      const content = {
        method: operation.method,
        owner,
        contractVersion: operation.version ?? '2.0',
        providerVersion: descriptor?.version ?? '0.4.0',
        consumer: 'layered-mcp',
        injectedFields: { projectId: 'authenticated private connection descriptor' },
        inputSchema,
        outputSchema,
        definitions,
        requiredSkillRefs: role === 'presentation' ? skillRefs : [],
        effect,
        conditions: [clipCondition(rawCondition, 220)],
      };
      const contractRef = make('contract', content);
      entries.push({ id: operation.method, owner, summary: Array.from(rawCondition).slice(0, 240).join(''), contractRef, skillRefs });
    }
    const canReadAnnotations = entries.some(e => e.id === 'annotation.read' || e.id === 'annotation.list');
    const readableOpenAnnotations = canReadAnnotations
      ? rawOpenAnnotations.slice(0, 128).map(n => ({
          annotationId: n.annotationId,
          expectedVersion: typeof n.version === 'number' && n.version >= 1 ? n.version : 1,
          anchorSummary: String(n.anchorSummary ?? '').slice(0, 120) || 'project',
          ...(n.path ? { path: String(n.path).slice(0, 256) } : {}),
          preview: String(n.preview ?? '').slice(0, 200),
        }))
      : [];
    if (readableOpenAnnotations.length > 0) {
      scopeHint.openAnnotations = readableOpenAnnotations.slice(0, 8);
    }
    const catalogRef = digest(canonical({ authorizationRef, scopeHint: stableScope, entries }));
    return { catalogRef, authorizationRef, scopeHint, entries, objects, readableOpenAnnotations };
  }
  async index(input: any) {
    requireThat(input.role === this.role(), 'scope', 'Requested role cannot expand the authenticated role.');
    const catalog = await this.snapshot(), q = input.query;
    const openNotes = catalog.readableOpenAnnotations;
    const matchesOpenNoteIdExact = (needle: string) => {
      const low = needle.trim().toLowerCase();
      return Boolean(low && openNotes.some(n => n.annotationId.toLowerCase() === low));
    };
    const matchesOpenNoteSearch = (needle: string) => {
      const low = needle.trim().toLowerCase();
      if (!low) return false;
      return openNotes.some(n =>
        n.annotationId.toLowerCase().includes(low)
        || low.includes(n.annotationId.toLowerCase())
        || (n.path && (n.path.toLowerCase().includes(low) || low.includes(n.path.toLowerCase()))),
      );
    };
    const fitScopeHintForBudget = (baseWithoutEntries: Record<string, any>, minReserveBytes: number): Record<string, any> => {
      if (!Array.isArray(catalog.scopeHint.openAnnotations) || !catalog.scopeHint.openAnnotations.length) {
        return catalog.scopeHint;
      }
      if (size({ ...baseWithoutEntries, scopeHint: catalog.scopeHint }) + minReserveBytes <= q.maxBytes) {
        return catalog.scopeHint;
      }
      for (let count = Math.min(4, catalog.scopeHint.openAnnotations.length - 1); count >= 1; count--) {
        const trimmed = { ...catalog.scopeHint, openAnnotations: catalog.scopeHint.openAnnotations.slice(0, count) };
        if (size({ ...baseWithoutEntries, scopeHint: trimmed }) + minReserveBytes <= q.maxBytes) return trimmed;
      }
      const { openAnnotations: _omitted, ...withoutNotes } = catalog.scopeHint;
      return withoutNotes;
    };
    const rawOwner = typeof q.owner === 'string' ? q.owner.trim() : '';
    const knownOwners = new Set(catalog.entries.map(e => e.owner));
    const effectiveOwner = rawOwner
      ? (knownOwners.has(rawOwner)
          ? rawOwner
          : (OWNER_ALIASES[rawOwner.toLowerCase()] ?? (matchesOpenNoteIdExact(rawOwner) && knownOwners.has('annotations') ? 'annotations' : rawOwner)))
      : '';
    const rawSearch: string = typeof q.search === 'string' ? q.search.trim() : '';
    const searchWantsAnnotations = Boolean(rawSearch && (ANNOTATION_SEARCH_SYNONYMS.test(rawSearch) || matchesOpenNoteSearch(rawSearch)));
    const searchTokens: string[] = rawSearch ? rawSearch.toLowerCase().split(/[\s,;/|]+/).filter(Boolean) : [];
    const entries = catalog.entries.filter(e => {
      if (effectiveOwner && e.owner !== effectiveOwner) return false;
      if (!rawSearch) return true;
      const hay = `${e.id} ${e.owner} ${e.summary}`.toLowerCase();
      if (hay.includes(rawSearch.toLowerCase())) return true;
      if (searchWantsAnnotations && (e.owner === 'annotations' || e.id === 'graph.read' || e.id === 'notes.append')) return true;
      return searchTokens.length > 1 && searchTokens.every((tok: string) => hay.includes(tok) || (ANNOTATION_SEARCH_SYNONYMS.test(tok) && e.owner === 'annotations'));
    });
    if (!q.owner && !q.search) {
      // Each owner says in a line what it is, so an Agent can choose one without listing them all.
      const about = (owner: string) => {
        if (owner === 'rho') return { name: 'Rho', summary: rhoSummary };
        const presentation = (this.plugins.descriptor(owner) as any)?.presentation;
        if (!presentation?.description) return {};
        const first = String(presentation.description).split(/(?<=\.)\s/)[0]!;
        return { name: String(presentation.displayName ?? owner).slice(0, 64), summary: Array.from(first).slice(0, 240).join('') };
      };
      const groups = [...new Set<string>(entries.map(e => e.owner))].sort().map(owner => ({ owner, operations: entries.filter(e => e.owner === owner).length, ...about(owner) }));
      const base = { catalogRef: catalog.catalogRef, authorizationRef: catalog.authorizationRef, groups, entries: [], next: null, complete: true };
      const result = { ...base, scopeHint: fitScopeHintForBudget(base, 0) };
      requireThat(!q.cursor && q.after === 0, 'invalid', 'Owner discovery has no continuation. Select an owner.');
      requireThat(size(result) <= q.maxBytes, 'limit', 'Owner index exceeds this page budget.', { requiredBytes: size(result) });
      return result;
    }
    const pin = digest(canonical([catalog.catalogRef, { ...input, query: { ...q, cursor: null } }]));
    let offset = q.after;
    if (q.cursor) { const [position, identity] = q.cursor.split(':'); requireThat(identity === pin, 'stale', 'Catalog, authorization, scope or query changed.'); offset = Number(position); }
    requireThat(Number.isSafeInteger(offset) && offset >= q.after && offset <= entries.length, 'invalid', 'Catalog page position is invalid.');
    const firstEntryReserve = entries[offset] ? size(entries[offset]) + 96 : 0;
    const basePage = { catalogRef: catalog.catalogRef, authorizationRef: catalog.authorizationRef, entries: [], next: null, complete: true };
    const result: any = { ...basePage, scopeHint: fitScopeHintForBudget(basePage, firstEntryReserve) };
    for (const entry of entries.slice(offset)) {
      const trial = { ...result, entries: [...result.entries, entry], next: (offset + result.entries.length + 1) + ':' + pin, complete: false };
      if (result.entries.length >= q.limit || size(trial) > q.maxBytes) break;
      result.entries.push(entry);
    }
    result.complete = offset + result.entries.length === entries.length;
    if (!result.complete) result.next = (offset + result.entries.length) + ':' + pin;
    requireThat(size(result) <= q.maxBytes && (result.complete || result.entries.length), 'limit', 'A complete catalog entry does not fit this page.', { requiredBytes: size({ ...result, entries: entries.slice(offset, offset + 1) }) });
    return result;
  }
  async resolve(input: any) {
    const catalog = await this.snapshot();
    requireThat(input.catalogRef === catalog.catalogRef, 'stale', 'Catalog or authorization changed. Read the current small index; immutable available bodies can still be reused.');
    const selected = [...new Set<string>(input.selected)], references: string[] = [];
    for (const id of selected) {
      const entry = catalog.entries.find(e => e.id === id);
      if (!entry) {
        const { suggestions, exactMatch } = suggestOperations(id, catalog.entries);
        const hint = suggestions.length
          ? (exactMatch ? ` Did you mean "${suggestions[0]}"?` : ` Did you mean ${suggestions.slice(0, 3).map(s => `"${s}"`).join(' or ')}?`)
          : ` Select operations by their id as the index lists them, such as ${catalog.entries[0]?.id ?? 'project.entries'}.`;
        requireThat(false, 'scope', `${id} is not in this role's current index.${hint}`, { selected: id, ...(suggestions.length ? { suggestions } : {}) });
      }
      for (const ref of [entry.contractRef, ...entry.skillRefs]) if (!references.includes(ref)) references.push(ref);
    }
    // A page's position counts in the bundle's own list, and knownRefs only leave out what the
    // caller holds: a continuation that names the bodies the earlier pages gave is still the same one.
    const known = new Set(input.knownRefs), omittedKnownRefs = references.filter(ref => known.has(ref));
    const bundleRef = digest(canonical([catalog.catalogRef, selected, references])), pin = digest(canonical([this.principal.id, bundleRef]));
    let offset = 0;
    if (input.cursor) { const [position, identity] = input.cursor.split(':'); requireThat(identity === pin, 'stale', 'The selected bundle or authorization changed since that page. Resolve again without its cursor.'); offset = Number(position); }
    requireThat(Number.isSafeInteger(offset) && offset >= 0 && offset <= references.length, 'invalid', 'Resolved page position is invalid.');
    const result: any = { bundleRef, items: [], omittedKnownRefs, next: null, complete: true, requiredBytes: null };
    let at = offset;
    for (; at < references.length; at++) {
      if (known.has(references[at]!)) continue;
      const item = catalog.objects.get(references[at]!), trial = { ...result, items: [...result.items, item], next: (at + 1) + ':' + pin, complete: false };
      if (result.items.length >= 32 || size(trial) > input.maxBytes) break;
      result.items.push(item);
    }
    result.complete = at === references.length;
    if (!result.complete) {
      result.next = at + ':' + pin;
      if (!result.items.length) {
        result.requiredBytes = size({ ...result, items: [catalog.objects.get(references[at]!)], next: (at + 1) + ':' + pin });
        requireThat(result.requiredBytes <= 65536, 'limit', 'One complete contract exceeds the selected 64 KiB profile. Preserve it; execution is unavailable.', { requiredBytes: result.requiredBytes });
      }
    }
    requireThat(size(result) <= input.maxBytes, 'limit', 'Resolved page metadata exceeds maxBytes.');
    return result;
  }
  async assertContract(method: string, ref: string) {
    const entry = (await this.snapshot()).entries.find(e => e.id === method);
    requireThat(entry && entry.contractRef === ref, 'stale', 'Selected contract or authorization changed. Resolve the currently available complete contract before execution.');
  }
}
