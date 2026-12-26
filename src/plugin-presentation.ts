import type { CapabilityCatalog, CapabilityPlugin, EntryPresentation } from './browser.js';

export function pluginPresentation(plugin: CapabilityPlugin) {
  const p = plugin.presentation;
  return {
    ...p,
    displayName: p?.displayName || plugin.id,
    tagline: p?.tagline ?? '',
    category: p?.category ?? '',
    examplePrompts: p?.examplePrompts ?? [],
    viewNote: p?.viewNote ?? '',
    readOnly: p?.readOnly,
    runsCode: p?.runsCode,
  };
}

export function pluginGroups(plugins: CapabilityPlugin[]) {
  const groups = new Map<string, CapabilityPlugin[]>();
  for (const plugin of [...plugins].sort((a, b) => (a.presentation?.categoryOrder ?? Infinity) - (b.presentation?.categoryOrder ?? Infinity) || (a.presentation?.order ?? Infinity) - (b.presentation?.order ?? Infinity))) {
    const category = pluginPresentation(plugin).category;
    if (!groups.has(category)) groups.set(category, []);
    groups.get(category)!.push(plugin);
  }
  return [...groups].map(([category, plugins]) => ({ category, plugins }));
}

export function pluginEntries(catalog: CapabilityCatalog, pluginId: string) {
  const plugin = catalog.plugins.find(p => p.id === pluginId);
  // Keep retained descriptions when an owner is absent, and overlay live state
  // only for the exact method. Display copy is optional; identity never is.
  const methods = new Map<string, { method: string; effect?: string; presentation?: EntryPresentation; state?: string; authorized?: boolean }>();
  for (const operation of [...(plugin?.listing?.operations ?? []), ...catalog.operations.filter(o => o.owner === pluginId)]) {
    methods.set(operation.method, { ...methods.get(operation.method), ...operation });
  }
  const operations = [...methods.values()];
  const actions = [...(catalog.actions ?? []), ...(catalog.unavailableActions ?? [])].filter(a => a.pluginId === pluginId);
  const groups = new Map<string, { displayName: string; identities: string[]; presentations: (EntryPresentation | undefined)[] }>();
  for (const entry of [...operations, ...actions, ...(plugin?.listing?.actions ?? [])]) {
    const identity = 'method' in entry ? entry.method : entry.id;
    const displayName = entry.presentation?.displayName || identity;
    if (!displayName) continue;
    // Several methods can expose one owner-authored human action. A group is
    // read-only only when every declared member is explicitly read-only.
    if (!groups.has(displayName)) groups.set(displayName, { displayName, identities: [], presentations: [] });
    if (identity && !groups.get(displayName)!.identities.includes(identity)) groups.get(displayName)!.identities.push(identity);
    groups.get(displayName)!.presentations.push(entry.presentation);
  }
  const components = new Map<string, CapabilityCatalog['components'][number] | NonNullable<NonNullable<CapabilityPlugin['listing']>['views']>[number]>();
  for (const component of [...(plugin?.listing?.views ?? []), ...catalog.components.filter(c => c.pluginId === pluginId)]) {
    components.set(component.id + '@' + component.version, component);
  }
  return {
    operations,
    actions: [...groups.values()].sort((a, b) => Math.min(...a.presentations.map(p => p?.order ?? Infinity)) - Math.min(...b.presentations.map(p => p?.order ?? Infinity))).map(group => ({
      displayName: group.displayName,
      identities: group.identities,
      description: [...new Set(group.presentations.flatMap(p => p?.description ? [p.description] : []))].join(' '),
      readOnly: group.presentations.every(p => p?.readOnly === true),
      runsCode: group.presentations.some(p => p?.runsCode === true),
    })),
    views: [...components.values()].map(c => ({
      id: c.id, version: c.version, ui: c.ui,
      package: ('uiPackage' in c && c.uiPackage as string | undefined) || plugin?.package,
      packageVersion: ('uiPackageVersion' in c && c.uiPackageVersion as string | undefined) || plugin?.packageVersion,
      bindings: c.bindings ?? {},
      displayName: c.presentation?.displayName || c.id,
      description: c.presentation?.description ?? '',
      readOnly: c.presentation?.readOnly,
      runsCode: c.presentation?.runsCode,
      // The live component's props contract, when the owner is loaded; retained listings carry none.
      propsSchema: 'propsSchema' in c ? c.propsSchema as { required?: string[]; properties?: Record<string, unknown> } | undefined : undefined,
    })),
    skills: plugin?.listing?.skills ?? [],
  };
}

// The same match drives filtering, the explanation on the card and the preview.
// Search names and descriptions people can actually find in the plugin, avoiding
// accidental matches on schema keys, examples' digests or serialized JSON syntax.
export function pluginMatch(catalog: CapabilityCatalog, plugin: CapabilityPlugin, query: string, translate?: (source: string) => string) {
  const term = query.trim().toLowerCase();
  const matches = (text?: string) => !!text && (text.toLowerCase().includes(term) || !!translate?.(text).toLowerCase().includes(term));
  const p = pluginPresentation(plugin);
  if (!term || matches(p.displayName) || matches(p.tagline)) return { kind: 'Plugin', label: p.displayName };
  const entries = pluginEntries(catalog, plugin.id);
  const view = entries.views.find(v => matches(v.displayName) || matches(v.id))
    ?? entries.views.find(v => matches(v.description) || matches(v.package));
  if (view) return { kind: 'View', label: view.displayName, view };
  for (const action of entries.actions) {
    const id = action.identities.find(matches);
    if (id || matches(action.displayName) || matches(action.description)) {
      return { kind: 'Operation', label: id && id !== action.displayName ? action.displayName + ' · ' + id : action.displayName };
    }
  }
  for (const skill of entries.skills) {
    if ([skill.id, skill.name, skill.presentation?.displayName, skill.presentation?.description, skill.intent].some(matches)) {
      const label = skill.presentation?.displayName || skill.id;
      return { kind: 'Skill', label: matches(skill.id) && label !== skill.id ? label + ' · ' + skill.id : label };
    }
  }
  const native = plugin.listing?.claudeCode;
  const hook = native?.hooks?.find(h => [h.event, h.matcher, h.entry].some(matches));
  if (hook) return { kind: 'Claude Code hook', label: hook.event };
  const skill = native?.skills?.find(s => [s.name, s.skill, s.description].some(matches));
  if (skill) return { kind: 'Claude Code skill', label: '/' + skill.name };
  const tool = plugin.listing?.mcp?.tools.find(t => matches(t.name) || matches(t.description));
  if (tool) return { kind: 'MCP tool', label: tool.name };
  const info = [p.category, p.description, p.viewNote, ...p.examplePrompts, p.developer, p.license, plugin.id, plugin.package].find(matches);
  if (info) return { kind: 'About', label: info };
  return undefined;
}

export function pluginMatches(catalog: CapabilityCatalog, plugin: CapabilityPlugin, query: string) {
  return !!pluginMatch(catalog, plugin, query);
}

// The ways a plugin is reached, each from a declared or installed entry: views in the
// browser, tools an Agent calls over the shared MCP connection, Skills, native Claude
// Code entries, its own MCP server and command-line programs. A plugin with no view of
// its own says so with the owner's note; nothing here is inferred from its name.
export type PluginKind = { kind: 'ui' | 'page' | 'mcp' | 'skills' | 'claude-code' | 'mcp-server' | 'cli'; label: string; count?: number; detail: string };
export function pluginKinds(plugin: CapabilityPlugin, entries: ReturnType<typeof pluginEntries>): PluginKind[] {
  const listing = plugin.listing, note = pluginPresentation(plugin).viewNote, kinds: PluginKind[] = [];
  if (entries.views.length) kinds.push({ kind: 'ui', label: 'UI', count: entries.views.length, detail: entries.views.length === 1 ? 'One view in the browser' : entries.views.length + ' views in the browser' });
  else kinds.push({ kind: 'page', label: note === 'Its own page in each project' ? 'Rho page' : note === 'Inside other views' ? 'In other views' : note?.startsWith('Opens as ') ? 'Studio view' : 'No view', detail: note || 'No view of its own; your Agent uses it' });
  if (entries.operations.length) kinds.push({ kind: 'mcp', label: 'MCP tools', count: entries.operations.length, detail: 'Operations an Agent calls over the shared Rho MCP connection' });
  if (entries.skills.length) kinds.push({ kind: 'skills', label: 'Skills', count: entries.skills.length, detail: 'Instructions an Agent reads before using it' });
  if (listing?.claudeCode) {
    const parts = [...(listing.claudeCode.skills ?? []).map(s => 'Skill /' + s.name), ...(listing.claudeCode.hooks ?? []).map(h => h.event + ' hook')];
    kinds.push({ kind: 'claude-code', label: 'Claude Code', detail: parts.join(', ') || 'Native entries for Claude Code sessions Rho starts' });
  }
  if (listing?.mcp) kinds.push({ kind: 'mcp-server', label: 'MCP server', count: listing.mcp.tools.length, detail: 'Serves Rho to Agents over ' + listing.mcp.transport });
  if (listing?.cli?.length) kinds.push({ kind: 'cli', label: 'CLI', count: listing.cli.length, detail: listing.cli.join(', ') });
  return kinds;
}

// What a view is bound to, from its declared bindings: the shell can then pick a real
// project file of that kind to show the view with.
export type ViewSubject = 'document' | 'markdown' | 'html' | 'table' | 'media' | 'object' | 'draft' | 'none';
export function viewSubject(view: { id: string; bindings: Record<string, string> }): ViewSubject {
  const [key, kind] = Object.entries(view.bindings)[0] ?? [];
  if (!key) return 'none';
  if (key === 'draft') return 'draft';
  if (kind === 'document') return view.id === 'markdown.reader' ? 'markdown' : view.id === 'html.reader' ? 'html' : 'document';
  return kind === 'table' || kind === 'media' || kind === 'object' ? kind : 'none';
}
