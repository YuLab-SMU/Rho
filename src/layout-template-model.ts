// Pure declarative workspace layout templates (`rho.workspace-template/1`).
// Safe in both Node and browser environments: contains zero filesystem, DOM,
// or plugin runtime imports, and strictly forbids executable code or private
// project bindings (document IDs, file paths, resource digests, terminal IDs).

export const WORKSPACE_TEMPLATE_FORMAT = 'rho.workspace-template/1' as const;
export const DEFAULT_SHIPPED_TEMPLATE_ID = 'workbench' as const;

export const layoutTemplateLimits = {
  maxTemplates: 64,
  maxTemplateBytes: 65536,
  maxNodes: 64,
  maxTags: 12,
  maxRecipeBytes: 16384,
  maxMarkets: 8,
  maxMarketBytes: 262144,
  maxMarketEntries: 64,
  marketTimeoutMs: 10000,
} as const;

export const ALLOWED_TEMPLATE_COMPONENTS = new Set([
  'rho.files',
  'rho.sources',
  'rho.notebook',
  'rho.variables',
  'rho.plots',
  'rho.sessions',
  'rho.flow',
  'rho.servers',
  'rho.console',
  'rho.agent-activity',
  'rho.extension.html',
]);

export const KERNEL_TEMPLATE_COMPONENTS = new Set([
  'rho.notebook',
  'rho.variables',
  'rho.plots',
  'rho.sessions',
  'rho.flow',
  'rho.servers',
]);

export type TemplateSidePanel = 'agent' | 'notes' | 'none';
export type TemplateThemePreset = 'ink' | 'sage' | 'warm-paper' | 'graphite' | 'obsidian';
export type TemplateThemeMode = 'system' | 'light' | 'dark';
export type TemplateStudioMode = 'split' | 'time';

export interface WorkspaceTemplatePresentation {
  mode: 'tabs' | 'split';
  axis?: 'horizontal' | 'vertical';
  weights?: number[];
}

export interface WorkspaceTemplateNode {
  id: string;
  kind: 'group' | 'view';
  children?: string[];
  presentation?: WorkspaceTemplatePresentation;
  component?: string;
  version?: string;
  props?: Record<string, unknown>;
}

export interface WorkspaceTemplateDefaults {
  sidePanel?: TemplateSidePanel;
  themePreset?: TemplateThemePreset;
  themeMode?: TemplateThemeMode;
  studioMode?: TemplateStudioMode;
}

export interface WorkspaceTemplatePluginRef {
  id: string;
  title?: string;
  source?: string;
  marketUrl?: string;
}

export interface WorkspaceTemplateMarketOrigin {
  id: string;
  title: string;
  url: string;
  digest: string;
}

export interface WorkspaceTemplateInput {
  format: typeof WORKSPACE_TEMPLATE_FORMAT;
  id: string;
  name: string;
  description: string;
  version?: string;
  author?: string;
  tags?: string[];
  clonedFrom?: { id: string; version?: string };
  recipe?: string;
  recommendedPlugins?: WorkspaceTemplatePluginRef[];
  defaults?: WorkspaceTemplateDefaults;
  rootId: string;
  nodes: WorkspaceTemplateNode[];
}

export interface WorkspaceTemplate extends WorkspaceTemplateInput {
  source: 'shipped' | 'user' | 'market';
  createdAt?: string;
  updatedAt?: string;
  market?: WorkspaceTemplateMarketOrigin;
}

export interface LayoutMarket {
  id: string;
  url: string;
  title: string;
  revision: number;
  digest: string;
  fetchedAt: string;
  checkedAt: string;
  error: string | null;
  templates: WorkspaceTemplate[];
}

const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9._-]{0,63}$/;
const NODE_ID_RE = /^[A-Za-z0-9._:@-]{1,128}$/;
const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9._-]{0,95}$/;
const VALID_SIDE_PANELS = new Set<TemplateSidePanel>(['agent', 'notes', 'none']);
const VALID_THEME_PRESETS = new Set<TemplateThemePreset>(['ink', 'sage', 'warm-paper', 'graphite', 'obsidian']);
const VALID_THEME_MODES = new Set<TemplateThemeMode>(['system', 'light', 'dark']);
const VALID_STUDIO_MODES = new Set<TemplateStudioMode>(['split', 'time']);
const VALID_SOURCE_KINDS = new Set(['data', 'code', 'results', 'notes', 'reports', 'workflows', 'references', 'environment']);

export function slugifyTemplateId(raw: string, fallback = 'my-layout'): string {
  const cleaned = raw
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^[^a-z0-9]+/, '')
    .replace(/-+/g, '-')
    .replace(/[-._]+$/, '')
    .slice(0, 64);
  return cleaned && TEMPLATE_ID_RE.test(cleaned) ? cleaned : fallback;
}

function sanitizeViewProps(component: string, raw: Record<string, unknown> | undefined): Record<string, unknown> {
  const src = raw && typeof raw === 'object' ? raw : {};
  const fallbackTitle =
    component === 'rho.files' ? 'Files' :
    component === 'rho.notebook' ? 'Notebook' :
    component === 'rho.variables' ? 'Variables' :
    component === 'rho.plots' ? 'Plots' :
    component === 'rho.sessions' ? 'Sessions' :
    component === 'rho.flow' ? 'Data flow' :
    component === 'rho.servers' ? 'Servers' :
    component === 'rho.console' ? 'Commands' :
    component === 'rho.agent-activity' ? 'Agent Activity' :
    component === 'rho.sources' ? 'Sources' :
    'View';
  const title = typeof src.title === 'string' && src.title.trim() ? src.title.trim().slice(0, 80) : fallbackTitle;
  if (component === 'rho.notebook') {
    const form = src.form === 'console' || src.form === 'notebook' ? src.form : undefined;
    return { title, ...(form ? { form } : {}) };
  }
  if (component === 'rho.console') {
    // Always default to read-only 'commands' unless explicitly kept as 'commands';
    // never store live PTY terminal IDs, and never auto-spawn a shell on template load.
    const form = src.form === 'terminal' ? 'commands' : src.form === 'commands' ? 'commands' : 'commands';
    return { title: title === 'Terminal' ? 'Commands' : title, form };
  }
  if (component === 'rho.sources') {
    const kind = typeof src.kind === 'string' && VALID_SOURCE_KINDS.has(src.kind) ? src.kind : 'data';
    return { title, kind };
  }
  if (component === 'rho.extension.html') {
    const pluginId = typeof src.pluginId === 'string' && PLUGIN_ID_RE.test(src.pluginId) ? src.pluginId : '';
    const entryId = typeof src.entryId === 'string' && PLUGIN_ID_RE.test(src.entryId) ? src.entryId : '';
    return { title, pluginId, entryId };
  }
  return { title };
}

export function validateWorkspaceTemplateData(
  raw: unknown,
): { ok: true; template: WorkspaceTemplateInput } | { ok: false; error: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, error: 'Layout template must be a JSON object.' };
  }
  const obj = raw as Record<string, unknown>;
  if (obj.format !== WORKSPACE_TEMPLATE_FORMAT) {
    return { ok: false, error: `Unsupported layout template format. Expected "${WORKSPACE_TEMPLATE_FORMAT}".` };
  }
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!TEMPLATE_ID_RE.test(id)) {
    return { ok: false, error: 'Template id must start with a lowercase letter or digit and use only a-z, 0-9, ".", "_" or "-" (max 64 chars).' };
  }
  const name = typeof obj.name === 'string' ? obj.name.trim() : '';
  if (!name || name.length > 80) {
    return { ok: false, error: 'Template name is required (1–80 characters).' };
  }
  const description = typeof obj.description === 'string' ? obj.description.trim() : '';
  if (!description || description.length > 400) {
    return { ok: false, error: 'Template description is required (1–400 characters).' };
  }
  const version = typeof obj.version === 'string' && obj.version.trim() ? obj.version.trim().slice(0, 32) : undefined;
  const author = typeof obj.author === 'string' && obj.author.trim() ? obj.author.trim().slice(0, 80) : undefined;
  let tags: string[] | undefined;
  if (obj.tags !== undefined) {
    if (!Array.isArray(obj.tags) || obj.tags.length > layoutTemplateLimits.maxTags) {
      return { ok: false, error: `Template tags must be an array of at most ${layoutTemplateLimits.maxTags} items.` };
    }
    const cleaned = [...new Set(obj.tags.map(t => (typeof t === 'string' ? t.trim().slice(0, 32) : '')).filter(Boolean))];
    if (cleaned.length) tags = cleaned;
  }
  let clonedFrom: { id: string; version?: string } | undefined;
  if (obj.clonedFrom !== undefined && obj.clonedFrom !== null) {
    if (typeof obj.clonedFrom !== 'object' || Array.isArray(obj.clonedFrom)) {
      return { ok: false, error: 'clonedFrom must be an object with id.' };
    }
    const cf = obj.clonedFrom as Record<string, unknown>;
    if (typeof cf.id !== 'string' || !TEMPLATE_ID_RE.test(cf.id)) {
      return { ok: false, error: 'clonedFrom.id must be a valid template id.' };
    }
    clonedFrom = {
      id: cf.id,
      ...(typeof cf.version === 'string' && cf.version.trim() ? { version: cf.version.trim().slice(0, 32) } : {}),
    };
  }
  let recipe: string | undefined;
  if (obj.recipe !== undefined && obj.recipe !== null) {
    if (typeof obj.recipe !== 'string') return { ok: false, error: 'Template recipe must be Markdown text.' };
    if (obj.recipe.length > layoutTemplateLimits.maxRecipeBytes) {
      return { ok: false, error: `Template recipe exceeds ${layoutTemplateLimits.maxRecipeBytes} characters.` };
    }
    if (obj.recipe.trim()) recipe = obj.recipe;
  }
  let recommendedPlugins: WorkspaceTemplatePluginRef[] | undefined;
  if (obj.recommendedPlugins !== undefined) {
    if (!Array.isArray(obj.recommendedPlugins) || obj.recommendedPlugins.length > 16) {
      return { ok: false, error: 'recommendedPlugins must be an array of at most 16 plugin references.' };
    }
    const refs: WorkspaceTemplatePluginRef[] = [];
    const seenPlugins = new Set<string>();
    for (const item of obj.recommendedPlugins) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) {
        return { ok: false, error: 'Each recommended plugin must be an object with an id.' };
      }
      const p = item as Record<string, unknown>;
      if (typeof p.id !== 'string' || !PLUGIN_ID_RE.test(p.id)) {
        return { ok: false, error: 'Invalid plugin id in recommendedPlugins.' };
      }
      if (seenPlugins.has(p.id)) continue;
      seenPlugins.add(p.id);
      refs.push({
        id: p.id,
        ...(typeof p.title === 'string' && p.title.trim() ? { title: p.title.trim().slice(0, 80) } : {}),
        ...(typeof p.source === 'string' && p.source.trim() ? { source: p.source.trim().slice(0, 512) } : {}),
        ...(typeof p.marketUrl === 'string' && /^https:\/\//.test(p.marketUrl.trim()) ? { marketUrl: p.marketUrl.trim().slice(0, 512) } : {}),
      });
    }
    if (refs.length) recommendedPlugins = refs;
  }
  let defaults: WorkspaceTemplateDefaults | undefined;
  if (obj.defaults !== undefined && obj.defaults !== null) {
    if (typeof obj.defaults !== 'object' || Array.isArray(obj.defaults)) {
      return { ok: false, error: 'Template defaults must be an object.' };
    }
    const d = obj.defaults as Record<string, unknown>;
    const clean: WorkspaceTemplateDefaults = {};
    if (d.sidePanel !== undefined) {
      if (typeof d.sidePanel !== 'string' || !VALID_SIDE_PANELS.has(d.sidePanel as TemplateSidePanel)) {
        return { ok: false, error: 'defaults.sidePanel must be "agent", "notes", or "none".' };
      }
      clean.sidePanel = d.sidePanel as TemplateSidePanel;
    }
    if (d.themePreset !== undefined) {
      if (typeof d.themePreset !== 'string' || !VALID_THEME_PRESETS.has(d.themePreset as TemplateThemePreset)) {
        return { ok: false, error: 'defaults.themePreset must name a supported Rho theme preset.' };
      }
      clean.themePreset = d.themePreset as TemplateThemePreset;
    }
    if (d.themeMode !== undefined) {
      if (typeof d.themeMode !== 'string' || !VALID_THEME_MODES.has(d.themeMode as TemplateThemeMode)) {
        return { ok: false, error: 'defaults.themeMode must be "system", "light", or "dark".' };
      }
      clean.themeMode = d.themeMode as TemplateThemeMode;
    }
    if (d.studioMode !== undefined) {
      if (typeof d.studioMode !== 'string' || !VALID_STUDIO_MODES.has(d.studioMode as TemplateStudioMode)) {
        return { ok: false, error: 'defaults.studioMode must be "split" or "time".' };
      }
      clean.studioMode = d.studioMode as TemplateStudioMode;
    }
    if (Object.keys(clean).length) defaults = clean;
  }

  const rootId = typeof obj.rootId === 'string' ? obj.rootId : '';
  if (!NODE_ID_RE.test(rootId)) return { ok: false, error: 'rootId must be a valid node identity.' };
  if (!Array.isArray(obj.nodes) || obj.nodes.length === 0 || obj.nodes.length > layoutTemplateLimits.maxNodes) {
    return { ok: false, error: `Template nodes must contain 1–${layoutTemplateLimits.maxNodes} nodes.` };
  }

  const nodeMap = new Map<string, WorkspaceTemplateNode>();
  const cleanNodes: WorkspaceTemplateNode[] = [];
  for (const rawNode of obj.nodes) {
    if (!rawNode || typeof rawNode !== 'object' || Array.isArray(rawNode)) {
      return { ok: false, error: 'Each layout node must be an object.' };
    }
    const n = rawNode as Record<string, unknown>;
    const nid = typeof n.id === 'string' ? n.id : '';
    if (!NODE_ID_RE.test(nid) || nodeMap.has(nid)) {
      return { ok: false, error: 'Every layout node requires a unique stable id.' };
    }
    if (n.kind === 'group') {
      if (!Array.isArray(n.children) || n.children.some(c => typeof c !== 'string' || !NODE_ID_RE.test(c))) {
        return { ok: false, error: `Group "${nid}" must declare an array of child node ids.` };
      }
      const children = n.children as string[];
      if (new Set(children).size !== children.length) {
        return { ok: false, error: `Group "${nid}" contains duplicate child ids.` };
      }
      let presentation: WorkspaceTemplatePresentation | undefined;
      if (n.presentation !== undefined && n.presentation !== null) {
        if (typeof n.presentation !== 'object' || Array.isArray(n.presentation)) {
          return { ok: false, error: `Group "${nid}" presentation must be an object.` };
        }
        const p = n.presentation as Record<string, unknown>;
        if (p.mode === 'tabs') {
          presentation = { mode: 'tabs' };
        } else if (p.mode === 'split') {
          if (p.axis !== 'horizontal' && p.axis !== 'vertical') {
            return { ok: false, error: `Split group "${nid}" requires axis "horizontal" or "vertical".` };
          }
          if (!Array.isArray(p.weights) || p.weights.length !== children.length || !p.weights.every(w => typeof w === 'number' && Number.isFinite(w) && w > 0 && w <= 100)) {
            return { ok: false, error: `Split group "${nid}" weights must be positive numbers matching children count.` };
          }
          presentation = {
            mode: 'split',
            axis: p.axis,
            weights: (p.weights as number[]).map(w => Math.round(w * 1000) / 1000),
          };
        } else {
          return { ok: false, error: `Group "${nid}" presentation.mode must be "tabs" or "split".` };
        }
      }
      const cleanGroup: WorkspaceTemplateNode = { id: nid, kind: 'group', children, ...(presentation ? { presentation } : {}) };
      nodeMap.set(nid, cleanGroup);
      cleanNodes.push(cleanGroup);
    } else if (n.kind === 'view') {
      const comp = typeof n.component === 'string' ? n.component : '';
      if (!ALLOWED_TEMPLATE_COMPONENTS.has(comp)) {
        return { ok: false, error: `View "${nid}" uses unsupported or project-specific component "${comp}".` };
      }
      const ver = typeof n.version === 'string' && n.version.trim() ? n.version.trim() : '1';
      if (ver !== '1') {
        return { ok: false, error: `View "${nid}" component "${comp}" requires version "1".` };
      }
      const sanitized = sanitizeViewProps(comp, n.props as Record<string, unknown> | undefined);
      if (comp === 'rho.extension.html' && (!sanitized.pluginId || !sanitized.entryId)) {
        return { ok: false, error: `Extension view "${nid}" requires valid props.pluginId and props.entryId.` };
      }
      const cleanView: WorkspaceTemplateNode = { id: nid, kind: 'view', component: comp, version: '1', props: sanitized };
      nodeMap.set(nid, cleanView);
      cleanNodes.push(cleanView);
    } else {
      return { ok: false, error: `Node "${nid}" must have kind "group" or "view".` };
    }
  }

  const rootNode = nodeMap.get(rootId);
  if (!rootNode || rootNode.kind !== 'group') {
    return { ok: false, error: 'rootId must reference a group node.' };
  }
  const visited = new Set<string>();
  const walk = (nid: string): string | null => {
    const node = nodeMap.get(nid);
    if (!node) return `Missing child node "${nid}".`;
    if (visited.has(nid)) return `Node "${nid}" has multiple parents or creates a cycle.`;
    visited.add(nid);
    if (node.kind === 'group') {
      for (const child of node.children ?? []) {
        const err = walk(child);
        if (err) return err;
      }
    }
    return null;
  };
  const walkErr = walk(rootId);
  if (walkErr) return { ok: false, error: walkErr };
  if (visited.size !== nodeMap.size) {
    return { ok: false, error: 'Every layout node must be reachable from rootId.' };
  }

  const template: WorkspaceTemplateInput = {
    format: WORKSPACE_TEMPLATE_FORMAT,
    id,
    name,
    description,
    ...(version ? { version } : {}),
    ...(author ? { author } : {}),
    ...(tags ? { tags } : {}),
    ...(clonedFrom ? { clonedFrom } : {}),
    ...(recipe ? { recipe } : {}),
    ...(recommendedPlugins ? { recommendedPlugins } : {}),
    ...(defaults ? { defaults } : {}),
    rootId,
    nodes: cleanNodes,
  };
  return { ok: true, template };
}

export const SHIPPED_LAYOUT_TEMPLATES: readonly WorkspaceTemplate[] = [
  {
    format: WORKSPACE_TEMPLATE_FORMAT,
    id: 'workbench',
    name: 'Data Workbench',
    description: 'Four-pane scientific workspace with Files on the left, Notebook in the center, and Variables above Plots on the right.',
    source: 'shipped',
    version: '1.0.0',
    author: 'Rho',
    tags: ['default', 'workbench', 'r', 'python'],
    defaults: { sidePanel: 'none', studioMode: 'split' },
    rootId: 'root',
    nodes: [
      { id: 'root', kind: 'group', children: ['pane-files', 'pane-main', 'pane-right'], presentation: { mode: 'split', axis: 'horizontal', weights: [20, 48, 32] } },
      { id: 'pane-files', kind: 'group', children: ['view-files'] },
      { id: 'pane-main', kind: 'group', children: ['view-notebook'] },
      { id: 'pane-right', kind: 'group', children: ['pane-vars', 'pane-plots'], presentation: { mode: 'split', axis: 'vertical', weights: [48, 52] } },
      { id: 'pane-vars', kind: 'group', children: ['view-variables'] },
      { id: 'pane-plots', kind: 'group', children: ['view-plots'] },
      { id: 'view-files', kind: 'view', component: 'rho.files', version: '1', props: { title: 'Files' } },
      { id: 'view-notebook', kind: 'view', component: 'rho.notebook', version: '1', props: { title: 'Notebook' } },
      { id: 'view-variables', kind: 'view', component: 'rho.variables', version: '1', props: { title: 'Variables' } },
      { id: 'view-plots', kind: 'view', component: 'rho.plots', version: '1', props: { title: 'Plots' } },
    ],
    recipe: [
      '# Data Workbench',
      '',
      'A classic four-pane scientific workbench designed for first-time orientation and everyday R/Python analysis.',
      '',
      '## Structure',
      '- **Left (20%)**: Project `Files` browser — click any script, table, or figure to open it beside the browser.',
      '- **Center (48%)**: Live `Notebook` with its own isolated R and Python sessions (starts idle until you run a cell).',
      '- **Right-top (32% × 48%)**: `Variables` inspector for live session objects and saved checkpoints.',
      '- **Right-bottom (32% × 52%)**: `Plots` gallery for interactive figures drawn in the session.',
      '',
      '## Notes',
      '- Starts zero background runtimes or PTY shells on open.',
      '- Automatically adapts to narrow viewports without losing saved split proportions.',
    ].join('\n'),
  },
  {
    format: WORKSPACE_TEMPLATE_FORMAT,
    id: 'notebook-plots',
    name: 'Notebook & Plots',
    description: 'Focused two-column exploratory layout pairing an interactive Notebook with live Variables and Plots.',
    source: 'shipped',
    version: '1.0.0',
    author: 'Rho',
    tags: ['interactive', 'plots', 'analysis'],
    defaults: { sidePanel: 'none', studioMode: 'split' },
    rootId: 'root',
    nodes: [
      { id: 'root', kind: 'group', children: ['pane-main', 'pane-right'], presentation: { mode: 'split', axis: 'horizontal', weights: [56, 44] } },
      { id: 'pane-main', kind: 'group', children: ['view-notebook'] },
      { id: 'pane-right', kind: 'group', children: ['pane-vars', 'pane-plots'], presentation: { mode: 'split', axis: 'vertical', weights: [45, 55] } },
      { id: 'pane-vars', kind: 'group', children: ['view-variables'] },
      { id: 'pane-plots', kind: 'group', children: ['view-plots'] },
      { id: 'view-notebook', kind: 'view', component: 'rho.notebook', version: '1', props: { title: 'Notebook' } },
      { id: 'view-variables', kind: 'view', component: 'rho.variables', version: '1', props: { title: 'Variables' } },
      { id: 'view-plots', kind: 'view', component: 'rho.plots', version: '1', props: { title: 'Plots' } },
    ],
    recipe: [
      '# Notebook & Plots',
      '',
      'Maximum room for interactive R and Python cells on the left with Variables and interactive Plots stacked on the right.',
    ].join('\n'),
  },
  {
    format: WORKSPACE_TEMPLATE_FORMAT,
    id: 'files-commands',
    name: 'Files & Commands',
    description: 'Script-first layout with the file explorer on the left, Console on top, and project Commands below.',
    source: 'shipped',
    version: '1.0.0',
    author: 'Rho',
    tags: ['scripts', 'console', 'commands'],
    defaults: { sidePanel: 'none', studioMode: 'split' },
    rootId: 'root',
    nodes: [
      { id: 'root', kind: 'group', children: ['pane-files', 'pane-right'], presentation: { mode: 'split', axis: 'horizontal', weights: [22, 78] } },
      { id: 'pane-files', kind: 'group', children: ['view-files'] },
      { id: 'pane-right', kind: 'group', children: ['pane-top', 'pane-bottom'], presentation: { mode: 'split', axis: 'vertical', weights: [64, 36] } },
      { id: 'pane-top', kind: 'group', children: ['view-notebook'] },
      { id: 'pane-bottom', kind: 'group', children: ['view-console'] },
      { id: 'view-files', kind: 'view', component: 'rho.files', version: '1', props: { title: 'Files' } },
      { id: 'view-notebook', kind: 'view', component: 'rho.notebook', version: '1', props: { title: 'Console', form: 'console' } },
      { id: 'view-console', kind: 'view', component: 'rho.console', version: '1', props: { title: 'Commands', form: 'commands' } },
    ],
    recipe: [
      '# Files & Commands',
      '',
      'File tree on the left, R/Python Console on top-right, and recorded Commands along the bottom.',
      'Click any script in Files to open an editor beside the tree; switch Commands to Terminal whenever you want an interactive shell.',
    ].join('\n'),
  },
  {
    format: WORKSPACE_TEMPLATE_FORMAT,
    id: 'agent-cowork',
    name: 'Agent Co-work',
    description: 'Streamlined Files and Notebook canvas paired with the Agent conversation panel open beside your work.',
    source: 'shipped',
    version: '1.0.0',
    author: 'Rho',
    tags: ['agent', 'collaboration'],
    defaults: { sidePanel: 'agent', studioMode: 'split' },
    rootId: 'root',
    nodes: [
      { id: 'root', kind: 'group', children: ['pane-files', 'pane-main'], presentation: { mode: 'split', axis: 'horizontal', weights: [24, 76] } },
      { id: 'pane-files', kind: 'group', children: ['view-files'] },
      { id: 'pane-main', kind: 'group', children: ['view-notebook'] },
      { id: 'view-files', kind: 'view', component: 'rho.files', version: '1', props: { title: 'Files' } },
      { id: 'view-notebook', kind: 'view', component: 'rho.notebook', version: '1', props: { title: 'Notebook' } },
    ],
    recipe: [
      '# Agent Co-work',
      '',
      'Keeps the Studio canvas uncluttered (Files + Notebook) while opening the Agent panel alongside for collaborative analysis.',
    ].join('\n'),
  },
  {
    format: WORKSPACE_TEMPLATE_FORMAT,
    id: 'blank',
    name: 'Blank Canvas',
    description: 'Empty workspace with no preset panes so you can add views and arrange splits from scratch.',
    source: 'shipped',
    version: '1.0.0',
    author: 'Rho',
    tags: ['minimal', 'blank'],
    defaults: { sidePanel: 'none', studioMode: 'split' },
    rootId: 'root',
    nodes: [
      { id: 'root', kind: 'group', children: [] },
    ],
    recipe: '# Blank Canvas\n\nStarts with an empty workspace so you can place views manually.\n',
  },
];

const SHIPPED_IDS = new Set(SHIPPED_LAYOUT_TEMPLATES.map(t => t.id));

export function isShippedTemplateId(id: string): boolean {
  return SHIPPED_IDS.has(id);
}

// Prunes empty non-root groups and collapses single-child split groups while preserving weights.
function tidyTemplateTree(rootId: string, nodes: WorkspaceTemplateNode[]): { rootId: string; nodes: WorkspaceTemplateNode[] } {
  let list = nodes.map(n => ({
    ...n,
    ...(n.children ? { children: [...n.children] } : {}),
    ...(n.presentation ? { presentation: { ...n.presentation, ...(n.presentation.weights ? { weights: [...n.presentation.weights] } : {}) } } : {}),
  }));
  let root = rootId;
  const byId = () => new Map(list.map(n => [n.id, n]));
  for (let changed = true; changed;) {
    changed = false;
    const map = byId();
    // Drop dangling child references
    for (const node of list) {
      if (node.kind !== 'group' || !node.children) continue;
      const keepIndices = node.children.map((cid, i) => (map.has(cid) ? i : -1)).filter(i => i >= 0);
      if (keepIndices.length !== node.children.length) {
        node.children = keepIndices.map(i => node.children![i]!);
        if (node.presentation?.mode === 'split' && node.presentation.weights) {
          node.presentation.weights = keepIndices.map(i => node.presentation!.weights![i] ?? 1);
        }
        changed = true;
      }
    }
    for (const node of list) {
      if (node.kind !== 'group' || node.id === root) continue;
      const parent = list.find(p => p.kind === 'group' && p.children?.includes(node.id));
      if (!parent) {
        list = list.filter(x => x.id !== node.id);
        changed = true;
        break;
      }
      if (!node.children?.length) {
        const idx = parent.children!.indexOf(node.id);
        parent.children!.splice(idx, 1);
        if (parent.presentation?.mode === 'split' && parent.presentation.weights) {
          parent.presentation.weights.splice(idx, 1);
        }
        list = list.filter(x => x.id !== node.id);
        changed = true;
        break;
      }
      if (node.presentation?.mode === 'split' && node.children.length === 1) {
        const only = node.children[0]!;
        parent.children = parent.children!.map(c => (c === node.id ? only : c));
        list = list.filter(x => x.id !== node.id);
        changed = true;
        break;
      }
    }
    const rootNode = list.find(n => n.id === root);
    if (rootNode && rootNode.presentation?.mode === 'split' && rootNode.children?.length === 1) {
      const only = rootNode.children[0]!;
      const onlyNode = list.find(n => n.id === only);
      if (onlyNode?.kind === 'group') {
        list = list.filter(n => n.id !== root);
        root = only;
        changed = true;
      } else if (onlyNode) {
        delete rootNode.presentation;
        changed = true;
      }
    }
    if (rootNode && rootNode.presentation?.mode === 'split' && (!rootNode.children || rootNode.children.length === 0)) {
      delete rootNode.presentation;
      changed = true;
    }
  }
  const finalMap = new Map(list.map(n => [n.id, n]));
  const reached = new Set<string>();
  const mark = (id: string) => {
    const node = finalMap.get(id);
    if (!node || reached.has(id)) return;
    reached.add(id);
    if (node.kind === 'group') for (const c of node.children ?? []) mark(c);
  };
  mark(root);
  const pruned = list.filter(n => reached.has(n.id));
  if (!pruned.length) return { rootId: 'root', nodes: [{ id: 'root', kind: 'group', children: [] }] };
  return { rootId: root, nodes: pruned };
}

export interface CompositionLike {
  compositionId?: string;
  rootId?: string;
  nodes?: Array<{
    id: string;
    kind: 'group' | 'view';
    children?: string[];
    presentation?: { mode?: string; axis?: string; weights?: number[] };
    component?: string;
    version?: string;
    props?: Record<string, unknown>;
    bindings?: Record<string, unknown>;
  }>;
}

export interface ExtractedTemplateResult {
  template: WorkspaceTemplateInput;
  keptViews: number;
  omittedFileViews: number;
  recommendedPlugins: WorkspaceTemplatePluginRef[];
}

// Extracts a reusable, privacy-scrubbed layout template from an existing Studio composition.
// Project-specific file bindings (documents, tables, figures, variables) are stripped so
// exported layouts never leak private paths, document IDs, or resource hashes.
export function extractTemplateFromComposition(
  composition: CompositionLike,
  meta: {
    id: string;
    name: string;
    description: string;
    author?: string;
    tags?: string[];
    defaults?: WorkspaceTemplateDefaults;
    recipe?: string;
    pluginTitles?: Record<string, string>;
  },
): ExtractedTemplateResult {
  const sourceNodes = composition.nodes ?? [];
  const keptNodes: WorkspaceTemplateNode[] = [];
  const recommendedMap = new Map<string, WorkspaceTemplatePluginRef>();
  let keptViews = 0;
  let omittedFileViews = 0;

  for (const node of sourceNodes) {
    if (node.kind === 'group') {
      const pres = node.presentation;
      let presentation: WorkspaceTemplatePresentation | undefined;
      if (pres?.mode === 'split' && (pres.axis === 'horizontal' || pres.axis === 'vertical')) {
        const count = node.children?.length ?? 0;
        const weights = Array.isArray(pres.weights) && pres.weights.length === count
          ? pres.weights.map(w => (Number.isFinite(w) && w > 0 ? Math.round(w * 1000) / 1000 : 1))
          : Array.from({ length: count }, () => 1);
        presentation = { mode: 'split', axis: pres.axis, weights };
      } else if (pres?.mode === 'tabs') {
        presentation = { mode: 'tabs' };
      }
      keptNodes.push({
        id: node.id,
        kind: 'group',
        children: [...(node.children ?? [])],
        ...(presentation ? { presentation } : {}),
      });
      continue;
    }
    const comp = node.component ?? '';
    if (!ALLOWED_TEMPLATE_COMPONENTS.has(comp)) {
      omittedFileViews++;
      continue;
    }
    const sanitized = sanitizeViewProps(comp, node.props);
    if (comp === 'rho.extension.html') {
      const pluginId = String(sanitized.pluginId ?? '');
      const entryId = String(sanitized.entryId ?? '');
      if (!pluginId || !entryId) {
        omittedFileViews++;
        continue;
      }
      if (!recommendedMap.has(pluginId)) {
        recommendedMap.set(pluginId, {
          id: pluginId,
          ...(meta.pluginTitles?.[pluginId] ? { title: meta.pluginTitles[pluginId] } : {}),
        });
      }
    }
    keptNodes.push({ id: node.id, kind: 'view', component: comp, version: '1', props: sanitized });
    keptViews++;
  }

  const tidied = tidyTemplateTree(composition.rootId || 'root', keptNodes);
  const recommendedPlugins = [...recommendedMap.values()];
  const candidate: WorkspaceTemplateInput = {
    format: WORKSPACE_TEMPLATE_FORMAT,
    id: slugifyTemplateId(meta.id, 'custom-layout'),
    name: meta.name.trim().slice(0, 80) || 'Custom Workspace',
    description: meta.description.trim().slice(0, 400) || 'Saved Studio workspace layout.',
    version: '1.0.0',
    ...(meta.author?.trim() ? { author: meta.author.trim().slice(0, 80) } : {}),
    ...(meta.tags?.length ? { tags: [...new Set(meta.tags.map(t => t.trim().slice(0, 32)).filter(Boolean))].slice(0, layoutTemplateLimits.maxTags) } : {}),
    ...(recommendedPlugins.length ? { recommendedPlugins } : {}),
    ...(meta.defaults && Object.keys(meta.defaults).length ? { defaults: meta.defaults } : {}),
    ...(meta.recipe?.trim() ? { recipe: meta.recipe.trim().slice(0, layoutTemplateLimits.maxRecipeBytes) } : {}),
    rootId: tidied.rootId,
    nodes: tidied.nodes,
  };
  const checked = validateWorkspaceTemplateData(candidate);
  const template = checked.ok ? checked.template : {
    format: WORKSPACE_TEMPLATE_FORMAT,
    id: candidate.id,
    name: candidate.name,
    description: candidate.description,
    version: '1.0.0',
    rootId: 'root',
    nodes: [{ id: 'root', kind: 'group', children: [] }] as WorkspaceTemplateNode[],
  };
  return { template, keptViews, omittedFileViews, recommendedPlugins };
}

export interface MaterializedComposition {
  rootId: string;
  nodes: Array<Record<string, unknown>>;
  skippedViews: Array<{ id: string; component: string; reason: string }>;
  missingPlugins: WorkspaceTemplatePluginRef[];
}

// Materializes a pure template into `composition.apply` nodes for a specific project.
// Generates fresh isolated notebook session identities, skips views whose owner plugins
// are disabled or absent, and never auto-starts kernels or terminals.
export function materializeTemplate(
  template: WorkspaceTemplateInput,
  options: {
    hasKernel: boolean;
    installedExtensions?: ReadonlyArray<{ id: string; title?: string; enabled: boolean; digest: string; views?: ReadonlyArray<{ id: string }> }>;
    randomKey?: () => string;
  },
): MaterializedComposition {
  const nextKey = options.randomKey ?? (() => Math.random().toString(16).slice(2, 10).padEnd(8, '0'));
  const extMap = new Map((options.installedExtensions ?? []).map(e => [e.id, e]));
  const skippedViews: Array<{ id: string; component: string; reason: string }> = [];
  const missingPluginsMap = new Map<string, WorkspaceTemplatePluginRef>();
  const keptTemplateNodes: WorkspaceTemplateNode[] = [];

  for (const node of template.nodes) {
    if (node.kind === 'group') {
      keptTemplateNodes.push(node);
      continue;
    }
    const comp = node.component ?? '';
    if (!options.hasKernel && KERNEL_TEMPLATE_COMPONENTS.has(comp)) {
      skippedViews.push({ id: node.id, component: comp, reason: 'Notebook/kernel plugin is not enabled in this project.' });
      continue;
    }
    if (comp === 'rho.extension.html') {
      const pluginId = String(node.props?.pluginId ?? '');
      const entryId = String(node.props?.entryId ?? '');
      const installed = extMap.get(pluginId);
      const hasEntry = !installed?.views || installed.views.some(v => v.id === entryId);
      if (!installed || !installed.enabled || !hasEntry) {
        const ref = template.recommendedPlugins?.find(p => p.id === pluginId) ?? { id: pluginId };
        missingPluginsMap.set(pluginId, ref);
        skippedViews.push({
          id: node.id,
          component: comp,
          reason: !installed
            ? `Optional plugin "${pluginId}" is not installed.`
            : !installed.enabled
              ? `Optional plugin "${pluginId}" is currently disabled.`
              : `Plugin "${pluginId}" does not expose view "${entryId}".`,
        });
        continue;
      }
      keptTemplateNodes.push({
        ...node,
        props: {
          title: String(node.props?.title ?? installed.title ?? pluginId),
          pluginId,
          expectedDigest: installed.digest,
          entryId,
        },
      });
      continue;
    }
    keptTemplateNodes.push(node);
  }

  const tidied = tidyTemplateTree(template.rootId, keptTemplateNodes);
  let notebookCount = 0;
  const compositionNodes: Array<Record<string, unknown>> = tidied.nodes.map(node => {
    if (node.kind === 'group') {
      return {
        id: node.id,
        kind: 'group',
        children: [...(node.children ?? [])],
        ...(node.presentation ? { presentation: structuredClone(node.presentation) } : {}),
      };
    }
    const comp = node.component!;
    const props: Record<string, unknown> = { ...(node.props ?? {}) };
    let id = node.id;
    if (comp === 'rho.notebook') {
      notebookCount++;
      const key = nextKey().replace(/[^A-Za-z0-9_-]/g, '').slice(0, 8) || String(notebookCount);
      props.notebook = 'nb-' + key;
      if (!props.title) props.title = notebookCount === 1 ? 'Notebook' : `Notebook ${notebookCount}`;
    } else if (comp === 'rho.console') {
      // Never auto-start a live PTY shell when applying a layout template.
      props.form = 'commands';
      delete props.terminal;
    }
    return {
      id,
      kind: 'view',
      component: comp,
      version: node.version ?? '1',
      props,
      bindings: {},
    };
  });

  return {
    rootId: tidied.rootId,
    nodes: compositionNodes,
    skippedViews,
    missingPlugins: [...missingPluginsMap.values()],
  };
}

// Converts a template into a lightweight CompositionSummary-compatible object for MiniLayout previewing.
export function templateToPreviewComposition(template: WorkspaceTemplateInput) {
  const views = template.nodes
    .filter(n => n.kind === 'view')
    .map(n => ({
      id: n.id,
      component: n.component ?? 'rho.files',
      version: n.version ?? '1',
      props: n.props ?? {},
      bindings: {},
    }));
  return {
    compositionId: 'template:' + template.id,
    version: 1,
    rootId: template.rootId,
    nodes: template.nodes.map(n => (n.kind === 'group'
      ? { id: n.id, kind: 'group' as const, children: [...(n.children ?? [])], ...(n.presentation ? { presentation: n.presentation } : {}) }
      : { id: n.id, kind: 'view' as const, component: n.component ?? 'rho.files', version: n.version ?? '1', props: n.props ?? {}, bindings: {} })),
    views,
  };
}

export function serializeShareableTemplate(template: WorkspaceTemplateInput): string {
  const clean: WorkspaceTemplateInput = {
    format: WORKSPACE_TEMPLATE_FORMAT,
    id: template.id,
    name: template.name,
    description: template.description,
    ...(template.version ? { version: template.version } : {}),
    ...(template.author ? { author: template.author } : {}),
    ...(template.tags?.length ? { tags: template.tags } : {}),
    ...(template.clonedFrom ? { clonedFrom: template.clonedFrom } : {}),
    ...(template.recipe ? { recipe: template.recipe } : {}),
    ...(template.recommendedPlugins?.length ? { recommendedPlugins: template.recommendedPlugins } : {}),
    ...(template.defaults && Object.keys(template.defaults).length ? { defaults: template.defaults } : {}),
    rootId: template.rootId,
    nodes: template.nodes,
  };
  return JSON.stringify(clean, null, 2) + '\n';
}

function describeTreeLines(template: WorkspaceTemplateInput): string[] {
  const byId = new Map(template.nodes.map(n => [n.id, n]));
  const lines: string[] = [];
  const walk = (id: string, depth: number, weightLabel?: string) => {
    const node = byId.get(id);
    if (!node) return;
    const indent = '  '.repeat(depth);
    const prefix = weightLabel ? `(${weightLabel}) ` : '';
    if (node.kind === 'view') {
      const title = String(node.props?.title ?? node.id);
      const form = typeof node.props?.form === 'string' ? `, form: ${node.props.form}` : '';
      lines.push(`${indent}- ${prefix}**${title}** (\`${node.component}\`${form})`);
      return;
    }
    const children = node.children ?? [];
    if (!children.length) {
      lines.push(`${indent}- ${prefix}Empty workspace group`);
      return;
    }
    if (node.presentation?.mode === 'split') {
      const dir = node.presentation.axis === 'vertical' ? 'Vertical split (top → bottom)' : 'Horizontal split (left → right)';
      const weights = node.presentation.weights ?? children.map(() => 1);
      const total = weights.reduce((a, b) => a + b, 0) || 1;
      lines.push(`${indent}- ${prefix}${dir}`);
      children.forEach((cid, i) => {
        const pct = Math.round(((weights[i] ?? 1) / total) * 100);
        walk(cid, depth + 1, `${pct}%`);
      });
    } else if (children.length === 1) {
      walk(children[0]!, depth, weightLabel);
    } else {
      lines.push(`${indent}- ${prefix}Tab group (${children.length} views)`);
      for (const cid of children) walk(cid, depth + 1);
    }
  };
  walk(template.rootId, 0);
  return lines;
}

// Generates a Herdr-inspired RECIPE.md alongside the declarative JSON so people and
// Agents can understand, share, rebuild, or adapt the workspace layout across versions.
export function generateTemplateRecipeMarkdown(template: WorkspaceTemplateInput): string {
  const lines: string[] = [
    `# ${template.name}`,
    '',
    template.description,
    '',
    `> Format: \`${template.format}\` · ID: \`${template.id}\`${template.version ? ` · v${template.version}` : ''}${template.author ? ` · Author: ${template.author}` : ''}`,
    '',
    'This file is both documentation and a build brief: import `layout.json` directly into Rho (**Studio → Layout → Manage layouts → Import** or `rho layout import layout.json`), or hand this `RECIPE.md` to your Agent to rebuild and tailor the arrangement for your workflow.',
    '',
    '## Structure',
    '',
    ...describeTreeLines(template),
    '',
  ];

  if (template.defaults && Object.keys(template.defaults).length) {
    lines.push('## Workspace defaults', '');
    if (template.defaults.sidePanel) lines.push(`- Side panel: \`${template.defaults.sidePanel}\``);
    if (template.defaults.themePreset) lines.push(`- Theme preset: \`${template.defaults.themePreset}\``);
    if (template.defaults.themeMode) lines.push(`- Appearance: \`${template.defaults.themeMode}\``);
    if (template.defaults.studioMode) lines.push(`- Studio mode: \`${template.defaults.studioMode}\``);
    lines.push('');
  }

  if (template.recommendedPlugins?.length) {
    lines.push('## Optional plugins', '');
    for (const plugin of template.recommendedPlugins) {
      lines.push(`- \`${plugin.id}\`${plugin.title ? ` (${plugin.title})` : ''}${plugin.source ? ` — \`${plugin.source}\`` : ''}`);
    }
    lines.push('', 'Plugins are never installed automatically. If a plugin is not installed, Rho skips its panel and opens the rest of the workspace cleanly.', '');
  }

  if (template.recipe?.trim() && !template.recipe.trim().startsWith(`# ${template.name}`)) {
    lines.push('## Author notes', '', template.recipe.trim(), '');
  }

  lines.push(
    '## Privacy & safety',
    '',
    '- Pure declarative JSON: contains no executable JavaScript, no shell commands, and no project file paths, document IDs, or resource digests.',
    '- Applying this template never starts R/Python kernels, Core Hosts, or interactive PTY shells.',
    '- Every layout change is reversible with one click via `composition.undo`.',
    '',
    '## Customize with your Agent',
    '',
    '```text',
    `Read Rho's rho-studio-layout skill, inspect layout template "${template.id}", adjust its panes for my workflow, apply it to my Studio workspace, verify with rho visual shot, and save it as a new personal template.`,
    '```',
    '',
  );
  return lines.join('\n');
}
