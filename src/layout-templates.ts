// Service-level persistence for personal workspace layout templates (`<stateDir>/layouts/`)
// and retained community layout gallery indexes (`markets.json`).
// Shipped templates stay read-only; personal copies survive upgrades; all writes are atomic.
import * as fs from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { atomicJson, Fault, requireThat } from '@rho-workspace/plugin-contracts';
import {
  DEFAULT_SHIPPED_TEMPLATE_ID,
  generateTemplateRecipeMarkdown,
  isShippedTemplateId,
  layoutTemplateLimits,
  serializeShareableTemplate,
  SHIPPED_LAYOUT_TEMPLATES,
  slugifyTemplateId,
  validateWorkspaceTemplateData,
  type LayoutMarket,
  type WorkspaceTemplate,
  type WorkspaceTemplateInput,
} from './layout-template-model.js';

export { layoutTemplateLimits } from './layout-template-model.js';

interface LayoutTemplateSettings {
  defaultTemplateId: string;
  autoApplyDefault: boolean;
}

export type LayoutMarketChange =
  | { action: 'add'; url: string }
  | { action: 'refresh' | 'remove'; id: string; expectedRevision: number };

const DEFAULT_SETTINGS: LayoutTemplateSettings = {
  defaultTemplateId: DEFAULT_SHIPPED_TEMPLATE_ID,
  autoApplyDefault: true,
};

const RESERVED_FILES = new Set(['settings.json', 'markets.json']);
const hash = (value: string | Uint8Array) => createHash('sha256').update(value).digest('hex');

function marketIndexUrl(value: string): string {
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Fault('invalid', 'Use an HTTPS layout gallery index URL.');
  }
  const local = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
  requireThat(
    (url.protocol === 'https:' || local) && !url.username && !url.password && !url.search && !url.hash,
    'invalid',
    'Layout gallery indexes need HTTPS without credentials, a query, or a fragment. HTTP is allowed only on localhost.',
  );
  return url.href;
}

export class LayoutTemplates {
  readonly limits: typeof layoutTemplateLimits;
  private userTemplates = new Map<string, WorkspaceTemplate>();
  private settings: LayoutTemplateSettings = { ...DEFAULT_SETTINGS };
  private markets: LayoutMarket[] = [];

  constructor(readonly directory: string, limits: Partial<typeof layoutTemplateLimits> = {}) {
    this.limits = { ...layoutTemplateLimits, ...limits };
  }

  private templateFile(id: string): string {
    requireThat(/^[a-z0-9][a-z0-9._-]{0,63}$/.test(id), 'invalid', 'Invalid layout template id.');
    return path.join(this.directory, `${id}.json`);
  }

  private settingsFile(): string {
    return path.join(this.directory, 'settings.json');
  }

  private marketsFile(): string {
    return path.join(this.directory, 'markets.json');
  }

  async init(): Promise<void> {
    this.userTemplates.clear();
    this.settings = { ...DEFAULT_SETTINGS };
    this.markets = [];

    const entries = await fs.readdir(this.directory, { withFileTypes: true }).catch((error: any) => {
      if (error?.code === 'ENOENT') return [];
      throw error;
    });

    for (const entry of entries) {
      if (!entry.isFile() || !entry.name.endsWith('.json') || RESERVED_FILES.has(entry.name)) continue;
      const file = path.join(this.directory, entry.name);
      try {
        const raw = await fs.readFile(file, 'utf8');
        if (Buffer.byteLength(raw) > this.limits.maxTemplateBytes) continue;
        const parsed = JSON.parse(raw);
        const checked = validateWorkspaceTemplateData(parsed);
        if (!checked.ok || isShippedTemplateId(checked.template.id)) continue;
        const stored: WorkspaceTemplate = {
          ...checked.template,
          source: 'user',
          ...(typeof parsed.createdAt === 'string' ? { createdAt: parsed.createdAt } : {}),
          ...(typeof parsed.updatedAt === 'string' ? { updatedAt: parsed.updatedAt } : {}),
        };
        this.userTemplates.set(stored.id, stored);
      } catch {
        // Ignore malformed template files so a broken personal file never blocks service startup.
      }
    }

    try {
      const rawSettings = JSON.parse(await fs.readFile(this.settingsFile(), 'utf8')) as Partial<LayoutTemplateSettings>;
      if (typeof rawSettings.defaultTemplateId === 'string' && this.findTemplate(rawSettings.defaultTemplateId)) {
        this.settings.defaultTemplateId = rawSettings.defaultTemplateId;
      }
      if (typeof rawSettings.autoApplyDefault === 'boolean') {
        this.settings.autoApplyDefault = rawSettings.autoApplyDefault;
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        // Keep defaults if settings file is unreadable or corrupt.
      }
    }

    try {
      const rawMarkets = JSON.parse(await fs.readFile(this.marketsFile(), 'utf8'));
      if (Array.isArray(rawMarkets)) {
        this.markets = rawMarkets.filter((m): m is LayoutMarket => !!m && typeof m === 'object' && typeof m.id === 'string' && typeof m.url === 'string' && Array.isArray(m.templates));
      }
    } catch (error: any) {
      if (error?.code !== 'ENOENT') {
        // Keep empty markets if file is unreadable or corrupt.
      }
    }
  }

  private findTemplate(id: string): WorkspaceTemplate | null {
    const shipped = SHIPPED_LAYOUT_TEMPLATES.find(t => t.id === id);
    if (shipped) return structuredClone(shipped);
    const user = this.userTemplates.get(id);
    if (user) return structuredClone(user);
    // Support both `market:<marketId>:<templateId>` and bare `<templateId>` lookup across markets.
    if (id.startsWith('market:')) {
      const parts = id.split(':');
      if (parts.length >= 3) {
        const mId = parts[1]!;
        const tId = parts.slice(2).join(':');
        const found = this.markets.find(m => m.id === mId)?.templates.find(t => t.id === tId);
        if (found) return structuredClone(found);
      }
    }
    for (const market of this.markets) {
      const found = market.templates.find(t => t.id === id);
      if (found) return structuredClone(found);
    }
    return null;
  }

  list(includeMarkets = true) {
    const userList = [...this.userTemplates.values()].sort((a, b) =>
      (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.name.localeCompare(b.name),
    );
    const templates: WorkspaceTemplate[] = [
      ...SHIPPED_LAYOUT_TEMPLATES.map(t => structuredClone(t)),
      ...userList.map(t => structuredClone(t)),
    ];
    return {
      defaultTemplateId: this.findTemplate(this.settings.defaultTemplateId)
        ? this.settings.defaultTemplateId
        : DEFAULT_SHIPPED_TEMPLATE_ID,
      autoApplyDefault: this.settings.autoApplyDefault,
      templates,
      markets: includeMarkets ? structuredClone(this.markets) : [],
      limits: { ...this.limits },
    };
  }

  private nextCopyId(base: string): string {
    const clean = slugifyTemplateId(base, 'layout');
    const first = `${clean.slice(0, 58)}-copy`;
    if (!isShippedTemplateId(first) && !this.userTemplates.has(first)) return first;
    for (let n = 2; n <= 999; n++) {
      const candidate = `${clean.slice(0, 54)}-copy-${n}`;
      if (!isShippedTemplateId(candidate) && !this.userTemplates.has(candidate)) return candidate;
    }
    throw new Fault('limit', 'Could not allocate a unique copy id for this layout template.');
  }

  async save(input: WorkspaceTemplateInput, overwrite = false): Promise<{ action: 'save'; template: WorkspaceTemplate; recipe: string }> {
    const checked = validateWorkspaceTemplateData(input);
    requireThat(checked.ok, 'invalid', checked.ok ? '' : checked.error);
    const valid = checked.template;
    requireThat(
      !isShippedTemplateId(valid.id),
      'condition',
      `Built-in layout "${valid.id}" is read-only. Clone or save it under a personal id instead.`,
    );
    const existing = this.userTemplates.get(valid.id);
    requireThat(
      !existing || overwrite,
      'conflict',
      `A personal layout template named "${valid.id}" already exists. Choose a different id or pass overwrite: true.`,
    );
    requireThat(
      !!existing || this.userTemplates.size < this.limits.maxTemplates,
      'limit',
      `Personal layout template limit (${this.limits.maxTemplates}) reached. Delete an unused template first.`,
    );
    const nowIso = new Date().toISOString();
    const record: WorkspaceTemplate = {
      ...valid,
      source: 'user',
      createdAt: existing?.createdAt ?? nowIso,
      updatedAt: nowIso,
    };
    const serialized = JSON.stringify(record, null, 2) + '\n';
    requireThat(
      Buffer.byteLength(serialized) <= this.limits.maxTemplateBytes,
      'limit',
      `Layout template exceeds maxTemplateBytes (${this.limits.maxTemplateBytes}).`,
    );
    await fs.mkdir(this.directory, { recursive: true, mode: 0o755 });
    await atomicJson(this.templateFile(record.id), record);
    this.userTemplates.set(record.id, record);
    return {
      action: 'save',
      template: structuredClone(record),
      recipe: generateTemplateRecipeMarkdown(record),
    };
  }

  async clone(sourceId: string, options: { newId?: string; name?: string } = {}): Promise<{ action: 'clone'; template: WorkspaceTemplate; recipe: string }> {
    const source = this.findTemplate(sourceId);
    requireThat(!!source, 'not_found', `Layout template "${sourceId}" was not found.`);
    const targetId = options.newId ? slugifyTemplateId(options.newId, '') : this.nextCopyId(source!.id);
    requireThat(!!targetId && !isShippedTemplateId(targetId), 'invalid', 'Choose a valid non-reserved personal layout id.');
    requireThat(!this.userTemplates.has(targetId), 'conflict', `A personal layout template named "${targetId}" already exists.`);
    const nextName = options.name?.trim() || `${source!.name} (Copy)`;
    const clonedInput: WorkspaceTemplateInput = {
      format: source!.format,
      id: targetId,
      name: nextName.slice(0, 80),
      description: source!.description,
      version: source!.version ?? '1.0.0',
      ...(source!.author ? { author: source!.author } : {}),
      ...(source!.tags ? { tags: [...source!.tags] } : {}),
      clonedFrom: { id: source!.id, ...(source!.version ? { version: source!.version } : {}) },
      ...(source!.recipe ? { recipe: source!.recipe } : {}),
      ...(source!.recommendedPlugins ? { recommendedPlugins: structuredClone(source!.recommendedPlugins) } : {}),
      ...(source!.defaults ? { defaults: structuredClone(source!.defaults) } : {}),
      rootId: source!.rootId,
      nodes: structuredClone(source!.nodes),
    };
    const saved = await this.save(clonedInput, false);
    return { action: 'clone', template: saved.template, recipe: saved.recipe };
  }

  async remove(id: string): Promise<{ action: 'delete'; deletedId: string; defaultTemplateId: string }> {
    requireThat(!isShippedTemplateId(id), 'condition', `Built-in layout "${id}" cannot be deleted.`);
    requireThat(this.userTemplates.has(id), 'not_found', `Personal layout template "${id}" was not found.`);
    await fs.rm(this.templateFile(id), { force: true });
    this.userTemplates.delete(id);
    if (this.settings.defaultTemplateId === id) {
      this.settings.defaultTemplateId = DEFAULT_SHIPPED_TEMPLATE_ID;
      await this.saveSettings();
    }
    return { action: 'delete', deletedId: id, defaultTemplateId: this.settings.defaultTemplateId };
  }

  private async saveSettings() {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o755 });
    await atomicJson(this.settingsFile(), this.settings);
  }

  async setDefault(
    defaultTemplateId: string,
    autoApplyDefault?: boolean,
  ): Promise<{ action: 'setDefault'; defaultTemplateId: string; autoApplyDefault: boolean }> {
    const found = this.findTemplate(defaultTemplateId);
    requireThat(!!found, 'not_found', `Layout template "${defaultTemplateId}" was not found.`);
    this.settings = {
      defaultTemplateId,
      autoApplyDefault: typeof autoApplyDefault === 'boolean' ? autoApplyDefault : this.settings.autoApplyDefault,
    };
    await this.saveSettings();
    return { action: 'setDefault', ...this.settings };
  }

  exportTemplate(id: string): { action: 'export'; template: WorkspaceTemplate; json: string; recipe: string } {
    const found = this.findTemplate(id);
    requireThat(!!found, 'not_found', `Layout template "${id}" was not found.`);
    return {
      action: 'export',
      template: found!,
      json: serializeShareableTemplate(found!),
      recipe: generateTemplateRecipeMarkdown(found!),
    };
  }

  async importTemplate(
    raw: string,
    options: { newId?: string; overwrite?: boolean } = {},
  ): Promise<{ action: 'import'; template: WorkspaceTemplate; recipe: string }> {
    requireThat(
      Buffer.byteLength(raw) <= this.limits.maxTemplateBytes,
      'limit',
      `Imported layout exceeds maxTemplateBytes (${this.limits.maxTemplateBytes}).`,
    );
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Fault('invalid', 'Imported layout is not valid JSON.');
    }
    requireThat(!!parsed && typeof parsed === 'object' && !Array.isArray(parsed), 'invalid', 'Imported layout must be a JSON object.');
    const obj = { ...(parsed as Record<string, unknown>) };
    if (options.newId) {
      obj.id = options.newId;
    } else if (typeof obj.id === 'string' && isShippedTemplateId(obj.id)) {
      obj.clonedFrom = { id: obj.id, ...(typeof obj.version === 'string' ? { version: obj.version } : {}) };
      obj.id = this.nextCopyId(obj.id);
    }
    const saved = await this.save(obj as unknown as WorkspaceTemplateInput, !!options.overwrite);
    return { action: 'import', template: saved.template, recipe: saved.recipe };
  }

  private async saveMarkets(values: LayoutMarket[]) {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o755 });
    await atomicJson(this.marketsFile(), values);
    this.markets = values;
  }

  private async fetchMarket(url: string, marketId: string) {
    const response = await fetch(url, {
      redirect: 'error',
      headers: { accept: 'application/json' },
      signal: AbortSignal.timeout(this.limits.marketTimeoutMs),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Fault('unavailable', `Layout gallery returned HTTP ${response.status}.`);
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    try {
      requireThat(
        Number(response.headers.get('content-length') ?? 0) <= this.limits.maxMarketBytes,
        'limit',
        `Layout gallery index exceeds maxMarketBytes (${this.limits.maxMarketBytes}).`,
      );
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        bytes += chunk.value.byteLength;
        requireThat(
          bytes <= this.limits.maxMarketBytes,
          'limit',
          `Layout gallery index exceeds maxMarketBytes (${this.limits.maxMarketBytes}).`,
        );
        chunks.push(chunk.value);
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const raw = Buffer.concat(chunks);
    let parsed: any;
    try {
      parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(raw));
    } catch {
      throw new Fault('invalid', 'Layout gallery index is not valid UTF-8 JSON.');
    }
    requireThat(
      parsed && typeof parsed === 'object' && parsed.apiVersion === 1 && typeof parsed.title === 'string' && parsed.title.trim().length > 0 && parsed.title.trim().length <= 120 && Array.isArray(parsed.layouts),
      'invalid',
      'Expected a Rho layout gallery index with apiVersion 1, title, and layouts array.',
    );
    requireThat(
      parsed.layouts.length <= this.limits.maxMarketEntries,
      'limit',
      `Layout gallery exceeds maxMarketEntries (${this.limits.maxMarketEntries}).`,
    );
    const indexDigest = hash(raw);
    const title = parsed.title.trim();
    const seen = new Set<string>();
    const templates: WorkspaceTemplate[] = [];
    for (const entry of parsed.layouts) {
      const checked = validateWorkspaceTemplateData(entry);
      requireThat(checked.ok, 'invalid', checked.ok ? '' : `Invalid layout in gallery: ${checked.error}`);
      requireThat(!seen.has(checked.template.id), 'invalid', `Gallery contains duplicate layout id "${checked.template.id}".`);
      seen.add(checked.template.id);
      templates.push({
        ...checked.template,
        source: 'market',
        market: { id: marketId, title, url, digest: indexDigest },
      });
    }
    return { title, templates, digest: indexDigest };
  }

  private async observeMarket(url: string, marketId: string) {
    try {
      return await this.fetchMarket(url, marketId);
    } catch (error: any) {
      if (error instanceof Fault) throw error;
      const reason = error?.name === 'TimeoutError' || error?.name === 'AbortError'
        ? `Layout gallery request exceeded marketTimeoutMs (${this.limits.marketTimeoutMs}).`
        : 'Could not read the layout gallery index. Check its URL and network connection; redirects are not followed.';
      throw new Fault('unavailable', reason);
    }
  }

  async changeMarket(input: LayoutMarketChange): Promise<{ markets: LayoutMarket[] }> {
    if (input.action === 'add') {
      const url = marketIndexUrl(input.url);
      const id = hash(url).slice(0, 24);
      if (this.markets.some(m => m.id === id)) return { markets: structuredClone(this.markets) };
      requireThat(
        this.markets.length < this.limits.maxMarkets,
        'limit',
        `The maxMarkets limit (${this.limits.maxMarkets}) is reached. Remove an existing gallery first.`,
      );
      const observed = await this.observeMarket(url, id);
      const at = new Date().toISOString();
      await this.saveMarkets([
        ...this.markets,
        { id, url, ...observed, revision: 1, fetchedAt: at, checkedAt: at, error: null },
      ]);
      return { markets: structuredClone(this.markets) };
    }
    const current = this.markets.find(m => m.id === input.id);
    requireThat(!!current, 'not_found', 'Layout gallery source is no longer configured.');
    requireThat(current!.revision === input.expectedRevision, 'stale', 'Layout gallery source changed. Refresh the list before changing it.');
    if (input.action === 'remove') {
      await this.saveMarkets(this.markets.filter(m => m.id !== input.id));
    } else {
      const at = new Date().toISOString();
      let next: LayoutMarket;
      try {
        next = {
          ...current!,
          ...(await this.observeMarket(current!.url, current!.id)),
          revision: current!.revision + 1,
          fetchedAt: at,
          checkedAt: at,
          error: null,
        };
      } catch (error: any) {
        next = {
          ...current!,
          revision: current!.revision + 1,
          checkedAt: at,
          error: String(error?.message ?? error).slice(0, 400),
        };
      }
      await this.saveMarkets(this.markets.map(m => (m.id === input.id ? next : m)));
    }
    return { markets: structuredClone(this.markets) };
  }
}
