import { uiText } from './i18n/messages.js';
import { BrowserApiError, type BrowserClient, type WorkspaceSnapshot } from '../src/browser.js';
import {
  extractTemplateFromComposition,
  generateTemplateRecipeMarkdown,
  materializeTemplate,
  serializeShareableTemplate,
  type LayoutMarket,
  type WorkspaceTemplate,
  type WorkspaceTemplateDefaults,
  type WorkspaceTemplateInput,
  type WorkspaceTemplatePluginRef,
} from '../src/layout-template-model.js';
import { nextWorkspace } from './explore.js';
import { defaultWorkspace } from './canvas.js';

export const OFFICIAL_LAYOUT_GALLERY_URL = 'https://raw.githubusercontent.com/YuLab-SMU/Rho/main/site/market/layouts.json';

export interface LayoutTemplateListState {
  defaultTemplateId: string;
  autoApplyDefault: boolean;
  templates: WorkspaceTemplate[];
  markets: LayoutMarket[];
}

export interface InstalledExtSummary {
  id: string;
  title: string;
  enabled: boolean;
}

export interface ApplyTemplateOutcome {
  compositionId: string;
  version: number;
  previousVersion: number;
  hadViews: boolean;
  template: WorkspaceTemplateInput;
  skippedViews: Array<{ id: string; component: string; reason: string }>;
  missingPlugins: WorkspaceTemplatePluginRef[];
}

// Localizes shipped template titles/descriptions while preserving user-authored copy verbatim.
export function displayTemplateTitle(template: Pick<WorkspaceTemplate, 'id' | 'name' | 'source'>): string {
  if (template.source !== 'shipped') return template.name;
  switch (template.id) {
    case 'workbench': return uiText('Data Workbench');
    case 'notebook-plots': return uiText('Notebook & Plots');
    case 'files-commands': return uiText('Files & Commands');
    case 'agent-cowork': return uiText('Agent Co-work');
    case 'blank': return uiText('Blank Canvas');
    default: return template.name;
  }
}

export function displayTemplateDescription(template: Pick<WorkspaceTemplate, 'id' | 'description' | 'source'>): string {
  if (template.source !== 'shipped') return template.description;
  switch (template.id) {
    case 'workbench': return uiText('Four-pane scientific workspace with Files on the left, Notebook in the center, and Variables above Plots on the right.');
    case 'notebook-plots': return uiText('Focused two-column exploratory layout pairing an interactive Notebook with live Variables and Plots.');
    case 'files-commands': return uiText('Script-first layout with the file explorer on the left, Console on top, and project Commands below.');
    case 'agent-cowork': return uiText('Streamlined Files and Notebook canvas paired with the Agent conversation panel open beside your work.');
    case 'blank': return uiText('Empty workspace with no preset panes so you can add views and arrange splits from scratch.');
    default: return template.description;
  }
}

export async function fetchLayoutTemplates(client: BrowserClient, includeMarkets = true): Promise<LayoutTemplateListState> {
  const result = await client.call('layout.template.list', { includeMarkets });
  return {
    defaultTemplateId: result.defaultTemplateId,
    autoApplyDefault: result.autoApplyDefault,
    templates: result.templates as WorkspaceTemplate[],
    markets: result.markets as LayoutMarket[],
  };
}

async function resolveExtensionDescriptors(
  client: BrowserClient,
  projectId: string,
  template: WorkspaceTemplateInput,
  installedExtensions: ReadonlyArray<InstalledExtSummary>,
) {
  const neededPluginIds = new Set(
    template.nodes
      .filter(n => n.kind === 'view' && n.component === 'rho.extension.html' && typeof n.props?.pluginId === 'string')
      .map(n => String(n.props!.pluginId)),
  );
  if (!neededPluginIds.size) return [];
  const resolved: Array<{ id: string; title?: string; enabled: boolean; digest: string; views?: ReadonlyArray<{ id: string }> }> = [];
  for (const pluginId of neededPluginIds) {
    const known = installedExtensions.find(e => e.id === pluginId);
    if (!known) continue;
    try {
      const desc = await client.call('extension.describe', { projectId, pluginId });
      resolved.push({
        id: desc.id,
        title: desc.title,
        enabled: desc.enabled,
        digest: desc.digest,
        views: desc.manifest?.views?.map(v => ({ id: v.id })),
      });
    } catch {
      // Missing or unreadable extension will be skipped honestly by materializeTemplate.
    }
  }
  return resolved;
}

export async function applyTemplateToWorkspace(
  client: BrowserClient,
  snapshot: WorkspaceSnapshot,
  compositionId: string,
  template: WorkspaceTemplateInput,
  installedExtensions: ReadonlyArray<InstalledExtSummary> = [],
): Promise<ApplyTemplateOutcome> {
  const projectId = snapshot.project.id;
  const hasKernel = snapshot.catalog.plugins.some(p => p.id === 'kernel')
    && snapshot.catalog.operations.some(o => o.method === 'kernel.run' && o.authorized && o.state === 'available');
  const extDescriptors = await resolveExtensionDescriptors(client, projectId, template, installedExtensions);
  const materialized = materializeTemplate(template, {
    hasKernel,
    installedExtensions: extDescriptors,
    randomKey: () => crypto.randomUUID().slice(0, 8),
  });

  const knownInSnapshot = snapshot.compositions.some(c => c.compositionId === compositionId);
  for (let attempt = 0; ; attempt++) {
    const current = attempt === 0 && !knownInSnapshot
      ? null
      : await client.call('composition.read', { projectId, compositionId }).catch(error => {
        if (error instanceof BrowserApiError && error.error.kind === 'not_found') return null;
        throw error;
      }) as { version: number; views?: unknown[]; deleted?: boolean } | null;
    const expectedVersion = current?.version ?? 0;
    const hadViews = !!(current && !current.deleted && Array.isArray(current.views) && current.views.length > 0);
    try {
      const applied = await client.call('composition.apply', {
        projectId,
        compositionId,
        expectedVersion,
        changeId: `tpl-${template.id.slice(0, 24)}-${crypto.randomUUID().slice(0, 8)}`,
        operations: [{ op: 'replace', rootId: materialized.rootId, nodes: materialized.nodes }],
      } as never) as { version: number };
      return {
        compositionId,
        version: applied.version,
        previousVersion: expectedVersion,
        hadViews,
        template,
        skippedViews: materialized.skippedViews,
        missingPlugins: materialized.missingPlugins,
      };
    } catch (error) {
      if (attempt === 0 && error instanceof BrowserApiError && error.error.kind === 'stale') continue;
      throw error;
    }
  }
}

export async function createWorkspaceFromTemplate(
  client: BrowserClient,
  snapshot: WorkspaceSnapshot,
  template: WorkspaceTemplateInput,
  installedExtensions: ReadonlyArray<InstalledExtSummary> = [],
): Promise<ApplyTemplateOutcome> {
  const ids = snapshot.compositions.map(c => c.compositionId);
  const compositionId = ids.includes(defaultWorkspace) ? nextWorkspace(ids) : defaultWorkspace;
  return applyTemplateToWorkspace(client, snapshot, compositionId, template, installedExtensions);
}

// Auto-initializes the default starter workspace ONLY on a brand-new project where
// `workspace` has never been created (or deleted). Never overwrites existing work,
// never races with concurrent writes (`expectedVersion: 0`), and never starts runtimes.
export async function autoSeedDefaultWorkspace(
  client: BrowserClient,
  snapshot: WorkspaceSnapshot,
  installedExtensions: ReadonlyArray<InstalledExtSummary> = [],
): Promise<ApplyTemplateOutcome | null> {
  const projectId = snapshot.project.id;
  if (snapshot.compositions.some(c => c.compositionId === defaultWorkspace)) return null;
  let list: LayoutTemplateListState;
  try {
    list = await fetchLayoutTemplates(client, true);
  } catch {
    return null;
  }
  if (!list.autoApplyDefault) return null;
  const allTemplates = [
    ...list.templates,
    ...list.markets.flatMap(m => m.templates),
  ];
  const chosen = allTemplates.find(t => t.id === list.defaultTemplateId)
    ?? list.templates.find(t => t.id === 'workbench');
  if (!chosen || chosen.id === 'blank') return null;

  const hasKernel = snapshot.catalog.plugins.some(p => p.id === 'kernel')
    && snapshot.catalog.operations.some(o => o.method === 'kernel.run' && o.authorized && o.state === 'available');
  const extDescriptors = await resolveExtensionDescriptors(client, projectId, chosen, installedExtensions);
  const materialized = materializeTemplate(chosen, {
    hasKernel,
    installedExtensions: extDescriptors,
    randomKey: () => crypto.randomUUID().slice(0, 8),
  });
  try {
    // `expectedVersion: 0` succeeds only when `workspace` has never been created (or soft-deleted).
    const applied = await client.call('composition.apply', {
      projectId,
      compositionId: defaultWorkspace,
      expectedVersion: 0,
      changeId: `default-layout-${chosen.id.slice(0, 40)}`,
      operations: [{ op: 'replace', rootId: materialized.rootId, nodes: materialized.nodes }],
    } as never) as { version: number };
    return {
      compositionId: defaultWorkspace,
      version: applied.version,
      previousVersion: 0,
      hadViews: false,
      template: chosen,
      skippedViews: materialized.skippedViews,
      missingPlugins: materialized.missingPlugins,
    };
  } catch (error) {
    // Another tab or caller initialized `workspace` first — keep their layout untouched.
    if (error instanceof BrowserApiError && (error.error.kind === 'stale' || error.error.kind === 'conflict')) return null;
    return null;
  }
}

export function extractCurrentWorkspaceTemplate(
  composition: WorkspaceSnapshot['compositions'][number],
  meta: {
    id: string;
    name: string;
    description: string;
    author?: string;
    tags?: string[];
    defaults?: WorkspaceTemplateDefaults;
    recipe?: string;
    installedExtensions?: ReadonlyArray<InstalledExtSummary>;
  },
) {
  const pluginTitles = Object.fromEntries((meta.installedExtensions ?? []).map(e => [e.id, e.title]));
  return extractTemplateFromComposition(composition as never, { ...meta, pluginTitles });
}

export function downloadTextFile(filename: string, content: string, mime = 'text/plain;charset=utf-8') {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = filename;
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function buildAgentCustomizePrompt(template: WorkspaceTemplateInput): string {
  return `Read Rho's rho-studio-layout skill, inspect layout template "${template.id}" (${template.name}), adjust its panes for my workflow, apply it to my Studio workspace, verify with \`rho visual shot\`, and save it as a new personal template.`;
}

export function applyTemplateUiDefaults(
  template: WorkspaceTemplateInput,
  isAutoSeed: boolean,
  ports: {
    link: boolean;
    openAgent: () => void;
    openNotes: () => void;
    setTheme: (patch: { preset?: 'ink' | 'sage' | 'warm-paper' | 'graphite' | 'obsidian'; mode?: 'system' | 'light' | 'dark' }) => void;
  },
) {
  const d = template.defaults;
  if (!d) return;
  const hashHasPanel = typeof location !== 'undefined' && location.hash.includes('panel=');
  if (d.sidePanel === 'agent' && (!isAutoSeed || !hashHasPanel)) {
    ports.openAgent();
  } else if (d.sidePanel === 'notes' && !ports.link && (!isAutoSeed || !hashHasPanel)) {
    ports.openNotes();
  }
  if (!isAutoSeed && (d.themePreset || d.themeMode)) {
    ports.setTheme({
      ...(d.themePreset ? { preset: d.themePreset } : {}),
      ...(d.themeMode ? { mode: d.themeMode } : {}),
    });
  }
}

export async function runWorkspaceTemplateAction(opts: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  targetCompositionId: string;
  template: WorkspaceTemplateInput;
  createNew: boolean;
  installedExtensions: ReadonlyArray<InstalledExtSummary>;
  isStillCurrent: () => boolean;
  onLayout: (compositionId: string) => void;
  onNotice: (text: string, projectId: string, action?: { label: string; run: () => void }) => void;
  onPlugins: () => void;
  defaultsPorts: Parameters<typeof applyTemplateUiDefaults>[2];
}) {
  const projectId = opts.snapshot.project.id;
  try {
    const outcome = opts.createNew
      ? await createWorkspaceFromTemplate(opts.client, opts.snapshot, opts.template, opts.installedExtensions)
      : await applyTemplateToWorkspace(opts.client, opts.snapshot, opts.targetCompositionId, opts.template, opts.installedExtensions);
    if (!opts.isStillCurrent()) return;
    opts.onLayout(outcome.compositionId);
    applyTemplateUiDefaults(opts.template, false, opts.defaultsPorts);
    const pluginSuffix = outcome.missingPlugins.length
      ? ' ' + uiText('Optional plugins skipped: {0}.', outcome.missingPlugins.map(p => p.title ?? p.id).join(', '))
      : '';
    if (outcome.hadViews && !opts.createNew) {
      const label = displayTemplateTitle({
        ...opts.template,
        source: (opts.template as { source?: 'shipped' | 'user' | 'market' }).source ?? 'user',
      });
      opts.onNotice(uiText('Applied layout "{0}".', label) + pluginSuffix, projectId, {
        label: uiText('Undo'),
        run: () => {
          opts.onNotice('', projectId);
          void opts.client.call('composition.undo', {
            projectId,
            compositionId: outcome.compositionId,
            expectedVersion: outcome.version,
            changeId: 'undo-tpl-' + crypto.randomUUID().slice(0, 8),
          }).catch(err => opts.onNotice(err instanceof Error ? err.message : uiText("Rho couldn't undo that layout change."), projectId));
        },
      });
    } else if (pluginSuffix) {
      opts.onNotice(pluginSuffix.trim(), projectId, {
        label: uiText('Open Plugins'),
        run: () => { opts.onNotice('', projectId); opts.onPlugins(); },
      });
    }
  } catch (err) {
    opts.onNotice(err instanceof Error ? err.message : uiText("Rho couldn't apply that layout."), projectId);
  }
}

export { generateTemplateRecipeMarkdown, serializeShareableTemplate };
