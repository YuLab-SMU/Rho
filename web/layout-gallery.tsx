import { uiText } from './i18n/messages.js';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ChangeEvent } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import {
  slugifyTemplateId,
  validateWorkspaceTemplateData,
  type LayoutMarket,
  type TemplateSidePanel,
  type WorkspaceTemplate,
  type WorkspaceTemplateDefaults,
  type WorkspaceTemplateInput,
} from '../src/layout-template-model.js';
import { compositionName, processConversation } from './canvas.js';
import { trapTab } from './home.js';
import { Icon } from './icons.js';
import { TemplateMiniPreview } from './layout-mini.js';
import {
  buildAgentCustomizePrompt,
  displayTemplateDescription,
  displayTemplateTitle,
  downloadTextFile,
  extractCurrentWorkspaceTemplate,
  fetchLayoutTemplates,
  generateTemplateRecipeMarkdown,
  OFFICIAL_LAYOUT_GALLERY_URL,
  serializeShareableTemplate,
  type InstalledExtSummary,
} from './layout-templates-ui.js';
import type { ThemeMode, ThemePreset } from './theme.js';
import './layout-gallery.css';

export type LayoutGalleryTab = 'library' | 'save' | 'import' | 'community';

export function LayoutGalleryDialog({
  open,
  initialTab = 'library',
  client,
  snapshot,
  activeCompositionId,
  installedExtensions,
  currentTheme,
  canManage,
  onApplyTemplate,
  onCreateFromTemplate,
  onClose,
}: {
  open: boolean;
  initialTab?: LayoutGalleryTab;
  client: BrowserClient;
  snapshot: WorkspaceSnapshot | null;
  activeCompositionId?: string | null;
  installedExtensions: ReadonlyArray<InstalledExtSummary>;
  currentTheme: { preset: ThemePreset; mode: ThemeMode };
  canManage: boolean;
  onApplyTemplate: (template: WorkspaceTemplateInput) => Promise<void> | void;
  onCreateFromTemplate: (template: WorkspaceTemplateInput) => Promise<void> | void;
  onClose: () => void;
}) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const bodyRef = useRef<HTMLDivElement>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [tab, setTab] = useState<LayoutGalleryTab>(initialTab);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [statusNote, setStatusNote] = useState('');
  const [templates, setTemplates] = useState<WorkspaceTemplate[]>([]);
  const [markets, setMarkets] = useState<LayoutMarket[]>([]);
  const [defaultTemplateId, setDefaultTemplateId] = useState('workbench');
  const [autoApplyDefault, setAutoApplyDefault] = useState(true);
  const [busyKey, setBusyKey] = useState<string | null>(null);

  // Share / Recipe detail sheet
  const [sharing, setSharing] = useState<{ template: WorkspaceTemplate; json: string; recipe: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

  // Save current workspace form
  const manualWorkspaces = useMemo(
    () => (snapshot?.compositions ?? []).filter(c => !processConversation(c.compositionId)),
    [snapshot],
  );
  const [sourceWorkspaceId, setSourceWorkspaceId] = useState('');
  const [saveName, setSaveName] = useState('');
  const [saveId, setSaveId] = useState('');
  const [saveIdTouched, setSaveIdTouched] = useState(false);
  const [saveDescription, setSaveDescription] = useState('');
  const [saveAuthor, setSaveAuthor] = useState('');
  const [saveTags, setSaveTags] = useState('');
  const [saveSidePanel, setSaveSidePanel] = useState<TemplateSidePanel>('none');
  const [saveIncludeTheme, setSaveIncludeTheme] = useState(false);
  const [saveRecipeNotes, setSaveRecipeNotes] = useState('');

  // Import form
  const [importRaw, setImportRaw] = useState('');
  const [importCustomId, setImportCustomId] = useState('');
  const [importOverwrite, setImportOverwrite] = useState(false);

  // Community market form
  const [marketUrl, setMarketUrl] = useState('');

  useEffect(() => {
    if (!open) return;
    setTab(initialTab);
    setSharing(null);
    setError('');
    setStatusNote('');
  }, [open, initialTab]);

  useEffect(() => {
    if (bodyRef.current) bodyRef.current.scrollTop = 0;
  }, [tab, sharing]);

  useEffect(() => {
    if (!open) return;
    const preferred =
      (activeCompositionId && manualWorkspaces.some(c => c.compositionId === activeCompositionId) ? activeCompositionId : '')
      || manualWorkspaces[0]?.compositionId
      || '';
    setSourceWorkspaceId(preferred);
    if (preferred && snapshot) {
      const wsTitle = compositionName(preferred, snapshot.project.id);
      const cleanName = /^(Untitled workspace|未命名工作区)/i.test(wsTitle) ? uiText('My Workbench') : wsTitle;
      setSaveName(cleanName);
      setSaveId(slugifyTemplateId(cleanName, 'my-workbench'));
      setSaveIdTouched(false);
      setSaveDescription(uiText('Reusable Studio workspace layout saved from my current panes.'));
    }
  }, [open, activeCompositionId, manualWorkspaces, snapshot]);

  async function refresh() {
    setLoading(true);
    setError('');
    try {
      const list = await fetchLayoutTemplates(client, true);
      setTemplates(list.templates);
      setMarkets(list.markets);
      setDefaultTemplateId(list.defaultTemplateId);
      setAutoApplyDefault(list.autoApplyDefault);
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText('Could not load workspace layouts.'));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (open) void refresh();
  }, [open, client]);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open && !dialog.open) {
      dialog.showModal();
      dialog.addEventListener('keydown', trapTab);
      return () => {
        dialog.removeEventListener('keydown', trapTab);
        if (dialog.open) dialog.close();
      };
    }
    if (!open && dialog.open) dialog.close();
  }, [open]);

  const selectedComposition = useMemo(
    () => manualWorkspaces.find(c => c.compositionId === sourceWorkspaceId) ?? manualWorkspaces[0] ?? null,
    [manualWorkspaces, sourceWorkspaceId],
  );

  const extractedPreview = useMemo(() => {
    if (!selectedComposition) return null;
    const defaults: WorkspaceTemplateDefaults = {
      ...(saveSidePanel !== 'none' ? { sidePanel: saveSidePanel } : {}),
      ...(saveIncludeTheme ? { themePreset: currentTheme.preset, themeMode: currentTheme.mode } : {}),
    };
    return extractCurrentWorkspaceTemplate(selectedComposition, {
      id: saveId || slugifyTemplateId(saveName, 'custom-layout'),
      name: saveName || 'Custom Workspace',
      description: saveDescription || 'Reusable Studio workspace layout.',
      author: saveAuthor || undefined,
      tags: saveTags.split(/[,，]/).map(s => s.trim()).filter(Boolean),
      defaults,
      recipe: saveRecipeNotes || undefined,
      installedExtensions,
    });
  }, [
    selectedComposition,
    saveId,
    saveName,
    saveDescription,
    saveAuthor,
    saveTags,
    saveSidePanel,
    saveIncludeTheme,
    currentTheme.preset,
    currentTheme.mode,
    saveRecipeNotes,
    installedExtensions,
  ]);

  const parsedImport = useMemo(() => {
    const trimmed = importRaw.trim();
    if (!trimmed) return null;
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed) && importCustomId.trim()) {
        return validateWorkspaceTemplateData({ ...parsed, id: importCustomId.trim() });
      }
      return validateWorkspaceTemplateData(parsed);
    } catch {
      return { ok: false as const, error: uiText('Paste valid JSON exported from Rho or a shared .rho-layout.json file.') };
    }
  }, [importRaw, importCustomId]);

  const installedIds = useMemo(() => new Set(installedExtensions.filter(e => e.enabled).map(e => e.id)), [installedExtensions]);

  function flashCopy(key: string, text: string) {
    navigator.clipboard.writeText(text).then(() => {
      setCopiedKey(key);
      setTimeout(() => setCopiedKey(prev => (prev === key ? null : prev)), 1600);
    }, () => {
      setError(uiText('Could not copy to clipboard.'));
    });
  }

  async function runAction(key: string, fn: () => Promise<void>) {
    if (busyKey) return;
    setBusyKey(key);
    setError('');
    setStatusNote('');
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  }

  async function handleSetDefault(nextId: string, nextAuto = autoApplyDefault) {
    await runAction('default:' + nextId, async () => {
      const res = await client.call('layout.template.manage', {
        action: 'setDefault',
        defaultTemplateId: nextId,
        autoApplyDefault: nextAuto,
      });
      setDefaultTemplateId(res.defaultTemplateId ?? nextId);
      setAutoApplyDefault(res.autoApplyDefault ?? nextAuto);
      setStatusNote(uiText('Default workspace layout updated.'));
    });
  }

  async function handleClone(template: WorkspaceTemplate) {
    await runAction('clone:' + template.id, async () => {
      const sourceId = template.source === 'market' && template.market
        ? `market:${template.market.id}:${template.id}`
        : template.id;
      const res = await client.call('layout.template.manage', { action: 'clone', sourceId });
      await refresh();
      setStatusNote(uiText('Saved personal copy "{0}".', res.template?.name ?? template.name));
    });
  }

  async function handleDelete(template: WorkspaceTemplate) {
    await runAction('delete:' + template.id, async () => {
      await client.call('layout.template.manage', { action: 'delete', id: template.id });
      await refresh();
      setStatusNote(uiText('Deleted personal layout "{0}".', template.name));
    });
  }

  async function handleOpenShare(template: WorkspaceTemplate) {
    setError('');
    setStatusNote('');
    const json = serializeShareableTemplate(template);
    const recipe = generateTemplateRecipeMarkdown(template);
    setSharing({ template, json, recipe });
  }

  async function handleSaveCurrent(andSetDefault: boolean) {
    if (!extractedPreview) return;
    await runAction('save-current', async () => {
      const overwrite = templates.some(t => t.source === 'user' && t.id === extractedPreview.template.id);
      const saved = await client.call('layout.template.manage', {
        action: 'save',
        template: extractedPreview.template as never,
        overwrite,
      });
      if (andSetDefault && saved.template?.id) {
        await client.call('layout.template.manage', {
          action: 'setDefault',
          defaultTemplateId: saved.template.id,
          autoApplyDefault,
        });
      }
      await refresh();
      setStatusNote(uiText('Saved layout "{0}" to your library.', saved.template?.name ?? extractedPreview.template.name));
      setTab('library');
    });
  }

  async function handleImport(andApply: boolean) {
    const raw = importRaw.trim();
    if (!raw) return;
    await runAction('import', async () => {
      const res = await client.call('layout.template.manage', {
        action: 'import',
        raw,
        ...(importCustomId.trim() ? { newId: importCustomId.trim() } : {}),
        overwrite: importOverwrite,
      });
      await refresh();
      if (andApply && res.template) {
        await onApplyTemplate(res.template as WorkspaceTemplate);
        onClose();
        return;
      }
      setImportRaw('');
      setImportCustomId('');
      setStatusNote(uiText('Imported layout "{0}" to your library.', res.template?.name ?? ''));
      setTab('library');
    });
  }

  function handleImportFile(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    if (!file) return;
    file.text().then(text => {
      setImportRaw(text);
      setError('');
    }, () => {
      setError(uiText('Could not read the selected layout file.'));
    });
    event.target.value = '';
  }

  async function handleAddMarket(url: string) {
    const trimmed = url.trim();
    if (!trimmed) return;
    await runAction('market-add', async () => {
      const res = await client.call('layout.template.market', { action: 'add', url: trimmed });
      setMarkets(res.markets as LayoutMarket[]);
      setMarketUrl('');
      setStatusNote(uiText('Layout gallery added.'));
    });
  }

  async function handleMarketAction(market: LayoutMarket, action: 'refresh' | 'remove') {
    await runAction(`market-${action}:${market.id}`, async () => {
      const res = await client.call('layout.template.market', {
        action,
        id: market.id,
        expectedRevision: market.revision,
      });
      setMarkets(res.markets as LayoutMarket[]);
      setStatusNote(action === 'refresh' ? uiText('Layout gallery refreshed.') : uiText('Layout gallery removed.'));
    });
  }

  const shippedTemplates = templates.filter(t => t.source === 'shipped');
  const userTemplates = templates.filter(t => t.source === 'user');
  const defaultTemplate = templates.find(t => t.id === defaultTemplateId)
    ?? markets.flatMap(m => m.templates).find(t => t.id === defaultTemplateId)
    ?? shippedTemplates[0];

  const renderCard = (template: WorkspaceTemplate, keyPrefix = '') => {
    const isDefault = template.id === defaultTemplateId;
    const paneCount = template.nodes.filter(n => n.kind === 'view').length;
    const missingPlugins = (template.recommendedPlugins ?? []).filter(p => !installedIds.has(p.id));
    return (
      <article key={keyPrefix + template.id} className={'gallery-card' + (isDefault ? ' is-default' : '')}>
        <div className="gallery-card-preview">
          <TemplateMiniPreview template={template} />
        </div>
        <div className="gallery-card-body">
          <div className="gallery-card-head">
            <strong>{displayTemplateTitle(template)}</strong>
            <div className="gallery-card-badges">
              {isDefault && <span className="tpl-badge default">{uiText('Default')}</span>}
              {template.source === 'shipped' && <span className="tpl-badge shipped">{uiText('Built-in')}</span>}
              {template.source === 'user' && <span className="tpl-badge personal">{uiText('Personal')}</span>}
              {template.source === 'market' && <span className="tpl-badge community">{uiText('Community')}</span>}
            </div>
          </div>
          <p className="gallery-card-desc">{displayTemplateDescription(template)}</p>
          <div className="gallery-card-meta">
            <span>{paneCount === 0 ? uiText('Empty canvas') : uiText('{0} panes', paneCount)}</span>
            {template.defaults?.sidePanel && template.defaults.sidePanel !== 'none' && (
              <span>· {template.defaults.sidePanel === 'agent' ? uiText('Agent panel') : uiText('Project notes')}</span>
            )}
            {template.defaults?.themePreset && <span>· {template.defaults.themePreset}</span>}
            {template.author && template.source !== 'shipped' && <span>· {template.author}</span>}
            {template.clonedFrom && <span>· {uiText('Based on {0}', template.clonedFrom.id)}</span>}
          </div>
          {missingPlugins.length > 0 && (
            <p className="gallery-card-plugin-note">
              <Icon name="plugins" size={12} />
              <span>{uiText('Optional plugin not installed: {0} (skipped safely on apply)', missingPlugins.map(p => p.title ?? p.id).join(', '))}</span>
            </p>
          )}
        </div>
        <div className="gallery-card-actions">
          <button
            type="button"
            className="primary"
            disabled={!!busyKey}
            onClick={() => void runAction('apply:' + template.id, async () => {
              await onApplyTemplate(template);
              onClose();
            })}
          >
            {uiText('Apply')}
          </button>
          <button
            type="button"
            disabled={!!busyKey}
            onClick={() => void runAction('new:' + template.id, async () => {
              await onCreateFromTemplate(template);
              onClose();
            })}
          >
            {uiText('New workspace')}
          </button>
          {canManage && !isDefault && template.source !== 'market' && (
            <button
              type="button"
              disabled={!!busyKey}
              onClick={() => void handleSetDefault(template.id)}
            >
              {uiText('Set default')}
            </button>
          )}
          {canManage && (
            <button
              type="button"
              disabled={!!busyKey}
              title={template.source === 'market' ? uiText('Save a personal copy into your library') : uiText('Duplicate as a personal editable layout')}
              onClick={() => void handleClone(template)}
            >
              <Icon name="copy" size={13} />
              <span>{template.source === 'market' ? uiText('Save copy') : uiText('Duplicate')}</span>
            </button>
          )}
          <button
            type="button"
            disabled={!!busyKey}
            onClick={() => void handleOpenShare(template)}
          >
            <Icon name="arrow-up-right" size={13} />
            <span>{uiText('Share')}</span>
          </button>
          {canManage && template.source === 'user' && (
            <button
              type="button"
              className="danger-ghost"
              disabled={!!busyKey}
              aria-label={uiText('Delete {0}', template.name)}
              onClick={() => void handleDelete(template)}
            >
              <Icon name="trash" size={13} />
            </button>
          )}
        </div>
      </article>
    );
  };

  if (!open) return null;

  return (
    <dialog
      ref={dialogRef}
      className="layout-gallery-dialog"
      aria-labelledby="layout-gallery-title"
      onCancel={event => {
        event.preventDefault();
        if (sharing) setSharing(null);
        else onClose();
      }}
      onClick={event => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="layout-gallery-shell">
        <header className="layout-gallery-header">
          <div className="layout-gallery-heading">
            <span className="layout-gallery-icon" aria-hidden="true"><Icon name="layout" size={18} /></span>
            <div>
              <h2 id="layout-gallery-title">{sharing ? uiText('Share layout · {0}', displayTemplateTitle(sharing.template)) : uiText('Workspace layouts')}</h2>
              <p>
                {sharing
                  ? uiText('Declarative JSON + RECIPE.md pack — zero executable scripts, zero private project paths.')
                  : uiText('Switch presets, configure the default starter workspace, or share and import layouts.')}
              </p>
            </div>
          </div>
          <button
            type="button"
            className="icon-button"
            aria-label={uiText('Close')}
            onClick={() => (sharing ? setSharing(null) : onClose())}
          >
            <Icon name="close" size={18} />
          </button>
        </header>

        {!sharing && (
          <nav className="layout-gallery-tabs" role="tablist" aria-label={uiText('Layout sections')}>
            <button type="button" role="tab" aria-selected={tab === 'library'} className={tab === 'library' ? 'active' : ''} onClick={() => { setError(''); setStatusNote(''); setTab('library'); }}>
              <Icon name="grid" size={14} />
              <span>{uiText('Library')}</span>
              <small>{templates.length}</small>
            </button>
            {canManage && (
              <button type="button" role="tab" aria-selected={tab === 'save'} className={tab === 'save' ? 'active' : ''} onClick={() => { setError(''); setStatusNote(''); setTab('save'); }}>
                <Icon name="bookmark" size={14} />
                <span>{uiText('Save current')}</span>
              </button>
            )}
            {canManage && (
              <button type="button" role="tab" aria-selected={tab === 'import'} className={tab === 'import' ? 'active' : ''} onClick={() => { setError(''); setStatusNote(''); setTab('import'); }}>
                <Icon name="download" size={14} />
                <span>{uiText('Import')}</span>
              </button>
            )}
            <button type="button" role="tab" aria-selected={tab === 'community'} className={tab === 'community' ? 'active' : ''} onClick={() => { setError(''); setStatusNote(''); setTab('community'); }}>
              <Icon name="globe" size={14} />
              <span>{uiText('Community')}</span>
              {markets.length > 0 && <small>{markets.reduce((sum, m) => sum + m.templates.length, 0)}</small>}
            </button>
          </nav>
        )}

        {(error || statusNote) && (
          <div className={'layout-gallery-banner ' + (error ? 'error' : 'ok')} role={error ? 'alert' : 'status'}>
            <Icon name={error ? 'info' : 'check'} size={15} />
            <span>{error || statusNote}</span>
            <button type="button" className="icon-button" aria-label={uiText('Dismiss')} onClick={() => { setError(''); setStatusNote(''); }}>
              <Icon name="close" size={13} />
            </button>
          </div>
        )}

        <div ref={bodyRef} className="layout-gallery-body">
          {sharing ? (
            <div className="layout-share-view">
              <div className="layout-share-top">
                <div className="layout-share-preview">
                  <TemplateMiniPreview template={sharing.template} />
                </div>
                <div className="layout-share-summary">
                  <strong>{displayTemplateTitle(sharing.template)}</strong>
                  <p>{displayTemplateDescription(sharing.template)}</p>
                  <div className="layout-share-buttons">
                    <button type="button" className="primary" onClick={() => flashCopy('json', sharing.json)}>
                      <Icon name={copiedKey === 'json' ? 'check' : 'copy'} size={14} />
                      <span>{copiedKey === 'json' ? uiText('Copied JSON') : uiText('Copy layout JSON')}</span>
                    </button>
                    <button type="button" onClick={() => downloadTextFile(`${sharing.template.id}.rho-layout.json`, sharing.json, 'application/json')}>
                      <Icon name="download" size={14} />
                      <span>{uiText('Download .rho-layout.json')}</span>
                    </button>
                    <button type="button" onClick={() => downloadTextFile(`${sharing.template.id}-RECIPE.md`, sharing.recipe, 'text/markdown;charset=utf-8')}>
                      <Icon name="document" size={14} />
                      <span>{uiText('Download RECIPE.md')}</span>
                    </button>
                  </div>
                </div>
              </div>

              <section className="layout-share-box">
                <div className="layout-share-box-head">
                  <strong>{uiText('Customize with your Agent')}</strong>
                  <button
                    type="button"
                    className="small-button"
                    onClick={() => flashCopy('prompt', buildAgentCustomizePrompt(sharing.template))}
                  >
                    <Icon name={copiedKey === 'prompt' ? 'check' : 'copy'} size={13} />
                    <span>{copiedKey === 'prompt' ? uiText('Copied') : uiText('Copy prompt')}</span>
                  </button>
                </div>
                <code className="layout-share-prompt">{buildAgentCustomizePrompt(sharing.template)}</code>
              </section>

              <section className="layout-share-box">
                <div className="layout-share-box-head">
                  <strong>RECIPE.md</strong>
                  <button type="button" className="small-button" onClick={() => flashCopy('recipe', sharing.recipe)}>
                    <Icon name={copiedKey === 'recipe' ? 'check' : 'copy'} size={13} />
                    <span>{copiedKey === 'recipe' ? uiText('Copied') : uiText('Copy Markdown')}</span>
                  </button>
                </div>
                <pre className="layout-share-code">{sharing.recipe}</pre>
              </section>

              <details className="layout-share-details">
                <summary>{uiText('Inspect declarative layout JSON')}</summary>
                <pre className="layout-share-code">{sharing.json}</pre>
              </details>

              <div className="layout-share-foot">
                <button type="button" onClick={() => setSharing(null)}>
                  <Icon name="back" size={14} />
                  <span>{uiText('Back to layouts')}</span>
                </button>
              </div>
            </div>
          ) : tab === 'library' ? (
            <div className="layout-library-view">
              <section className="layout-default-strip">
                <div className="layout-default-copy">
                  <strong>{uiText('Default starter workspace: {0}', defaultTemplate ? displayTemplateTitle(defaultTemplate) : defaultTemplateId)}</strong>
                  <small>{uiText('Applied automatically when opening Studio in a brand-new project with no workspace yet.')}</small>
                </div>
                {canManage && (
                  <label className="layout-auto-toggle">
                    <input
                      type="checkbox"
                      checked={autoApplyDefault}
                      disabled={!!busyKey}
                      onChange={e => void handleSetDefault(defaultTemplateId, e.target.checked)}
                    />
                    <span>{uiText('Auto-open on fresh projects')}</span>
                  </label>
                )}
              </section>

              {loading && !templates.length && <p className="layout-muted-note">{uiText('Loading workspace layouts…')}</p>}

              <section className="layout-section">
                <div className="layout-section-head">
                  <h3>{uiText('Built-in starter layouts')}</h3>
                  <small>{uiText('Read-only defaults that stay updated with Rho. Duplicate any layout to customize it.')}</small>
                </div>
                <div className="gallery-grid">
                  {shippedTemplates.map(t => renderCard(t, 'shipped:'))}
                </div>
              </section>

              <section className="layout-section">
                <div className="layout-section-head">
                  <h3>{uiText('Personal layouts')}</h3>
                  <small>{uiText('Saved in your Rho state folder and shared across all your projects.')}</small>
                </div>
                {userTemplates.length > 0 ? (
                  <div className="gallery-grid">
                    {userTemplates.map(t => renderCard(t, 'user:'))}
                  </div>
                ) : (
                  <div className="layout-empty-box">
                    <p>{uiText('No personal layouts saved yet. Save your current Studio arrangement, duplicate a built-in layout, or import one shared by someone else.')}</p>
                    {canManage && (
                      <div className="layout-empty-actions">
                        {selectedComposition && (
                          <button type="button" className="primary" onClick={() => setTab('save')}>
                            <Icon name="bookmark" size={14} /><span>{uiText('Save current layout')}</span>
                          </button>
                        )}
                        <button type="button" onClick={() => setTab('import')}>
                          <Icon name="download" size={14} /><span>{uiText('Import layout')}</span>
                        </button>
                      </div>
                    )}
                  </div>
                )}
              </section>
            </div>
          ) : tab === 'save' ? (
            <div className="layout-save-view">
              {!selectedComposition ? (
                <div className="layout-empty-box">
                  <p>{uiText('Open or arrange a personal workspace in Studio first, then save it here as a reusable template.')}</p>
                </div>
              ) : (
                <>
                  <div className="layout-save-grid">
                    <div className="layout-save-form">
                      {manualWorkspaces.length > 1 && snapshot && (
                        <label className="layout-field">
                          <span>{uiText('Source workspace')}</span>
                          <select value={sourceWorkspaceId} onChange={e => setSourceWorkspaceId(e.target.value)}>
                            {manualWorkspaces.map(c => (
                              <option key={c.compositionId} value={c.compositionId}>
                                {compositionName(c.compositionId, snapshot.project.id)} ({c.views.length})
                              </option>
                            ))}
                          </select>
                        </label>
                      )}
                      <label className="layout-field">
                        <span>{uiText('Layout name')}</span>
                        <input
                          type="text"
                          value={saveName}
                          maxLength={80}
                          placeholder={uiText('e.g. RNA-seq Workbench')}
                          onChange={e => {
                            const val = e.target.value;
                            setSaveName(val);
                            if (!saveIdTouched) setSaveId(slugifyTemplateId(val, 'my-layout'));
                          }}
                        />
                      </label>
                      <label className="layout-field">
                        <span>{uiText('Template ID')}</span>
                        <input
                          type="text"
                          value={saveId}
                          maxLength={64}
                          placeholder="my-workbench"
                          onChange={e => {
                            setSaveIdTouched(true);
                            setSaveId(e.target.value);
                          }}
                        />
                      </label>
                      <label className="layout-field">
                        <span>{uiText('Description')}</span>
                        <input
                          type="text"
                          value={saveDescription}
                          maxLength={400}
                          placeholder={uiText('What workflow does this layout fit?')}
                          onChange={e => setSaveDescription(e.target.value)}
                        />
                      </label>
                      <div className="layout-field-row">
                        <label className="layout-field">
                          <span>{uiText('Author (optional)')}</span>
                          <input type="text" value={saveAuthor} maxLength={80} placeholder={uiText('Your name or lab')} onChange={e => setSaveAuthor(e.target.value)} />
                        </label>
                        <label className="layout-field">
                          <span>{uiText('Tags (optional)')}</span>
                          <input type="text" value={saveTags} placeholder="r, plots, qc" onChange={e => setSaveTags(e.target.value)} />
                        </label>
                      </div>
                      <div className="layout-field-row">
                        <label className="layout-field">
                          <span>{uiText('Default side panel')}</span>
                          <select value={saveSidePanel} onChange={e => setSaveSidePanel(e.target.value as TemplateSidePanel)}>
                            <option value="none">{uiText('Keep closed')}</option>
                            <option value="agent">{uiText('Open Agent panel')}</option>
                            <option value="notes">{uiText('Open Project notes')}</option>
                          </select>
                        </label>
                        <label className="layout-checkbox-field">
                          <input type="checkbox" checked={saveIncludeTheme} onChange={e => setSaveIncludeTheme(e.target.checked)} />
                          <span>{uiText('Include current theme ({0})', currentTheme.preset)}</span>
                        </label>
                      </div>
                      <label className="layout-field">
                        <span>{uiText('Recipe notes for sharing (optional)')}</span>
                        <textarea
                          rows={3}
                          value={saveRecipeNotes}
                          placeholder={uiText('Explain how you use this workspace so colleagues or Agents can adapt it…')}
                          onChange={e => setSaveRecipeNotes(e.target.value)}
                        />
                      </label>
                    </div>

                    <aside className="layout-save-preview-col">
                      <div className="layout-preview-card">
                        <div className="layout-preview-label">{uiText('Shareable preview')}</div>
                        {extractedPreview && <TemplateMiniPreview template={extractedPreview.template} />}
                        {extractedPreview && (
                          <div className="layout-scrub-summary">
                            <p>
                              <Icon name="check" size={13} />
                              <span>{uiText('{0} reusable panes preserved', extractedPreview.keptViews)}</span>
                            </p>
                            {extractedPreview.omittedFileViews > 0 && (
                              <p className="muted">
                                <Icon name="lock" size={13} />
                                <span>{uiText('{0} project-specific file views scrubbed for privacy', extractedPreview.omittedFileViews)}</span>
                              </p>
                            )}
                            {extractedPreview.recommendedPlugins.length > 0 && (
                              <p className="muted">
                                <Icon name="plugins" size={13} />
                                <span>{uiText('Optional plugins noted: {0}', extractedPreview.recommendedPlugins.map(p => p.title ?? p.id).join(', '))}</span>
                              </p>
                            )}
                          </div>
                        )}
                      </div>
                      <div className="layout-save-actions">
                        <button
                          type="button"
                          className="primary"
                          disabled={!!busyKey || !extractedPreview || !saveName.trim()}
                          onClick={() => void handleSaveCurrent(false)}
                        >
                          <Icon name="bookmark" size={14} />
                          <span>{uiText('Save to library')}</span>
                        </button>
                        <button
                          type="button"
                          disabled={!!busyKey || !extractedPreview || !saveName.trim()}
                          onClick={() => void handleSaveCurrent(true)}
                        >
                          {uiText('Save & set as default')}
                        </button>
                      </div>
                    </aside>
                  </div>
                </>
              )}
            </div>
          ) : tab === 'import' ? (
            <div className="layout-import-view">
              <div className="layout-import-toolbar">
                <input
                  ref={fileInputRef}
                  type="file"
                  accept=".json,.rho-layout.json,application/json"
                  className="visually-hidden"
                  onChange={handleImportFile}
                />
                <button type="button" onClick={() => fileInputRef.current?.click()}>
                  <Icon name="folder" size={14} />
                  <span>{uiText('Choose .rho-layout.json file…')}</span>
                </button>
                <span className="layout-trust-pill">
                  <Icon name="lock" size={12} />
                  <span>{uiText('Declarative JSON only · No executable code')}</span>
                </span>
              </div>

              <label className="layout-field">
                <span>{uiText('Layout JSON')}</span>
                <textarea
                  rows={8}
                  value={importRaw}
                  placeholder={'{\n  "format": "rho.workspace-template/1",\n  "id": "my-shared-layout",\n  ...\n}'}
                  onChange={e => setImportRaw(e.target.value)}
                />
              </label>

              <div className="layout-field-row">
                <label className="layout-field">
                  <span>{uiText('Override ID (optional)')}</span>
                  <input
                    type="text"
                    value={importCustomId}
                    maxLength={64}
                    placeholder={uiText('Leave blank to keep the file ID')}
                    onChange={e => setImportCustomId(e.target.value)}
                  />
                </label>
                <label className="layout-checkbox-field">
                  <input type="checkbox" checked={importOverwrite} onChange={e => setImportOverwrite(e.target.checked)} />
                  <span>{uiText('Replace existing personal layout with same ID')}</span>
                </label>
              </div>

              {parsedImport && (
                parsedImport.ok ? (
                  <div className="layout-import-preview valid">
                    <div className="layout-import-preview-thumb">
                      <TemplateMiniPreview template={parsedImport.template} />
                    </div>
                    <div className="layout-import-preview-info">
                      <strong>{parsedImport.template.name}</strong>
                      <p>{parsedImport.template.description}</p>
                      <small>
                        {uiText('ID: {0} · {1} panes', parsedImport.template.id, parsedImport.template.nodes.filter(n => n.kind === 'view').length)}
                      </small>
                    </div>
                  </div>
                ) : (
                  <p className="layout-import-error" role="alert">{parsedImport.error}</p>
                )
              )}

              <div className="layout-import-actions">
                <button
                  type="button"
                  className="primary"
                  disabled={!!busyKey || !parsedImport?.ok}
                  onClick={() => void handleImport(true)}
                >
                  {uiText('Import & apply now')}
                </button>
                <button
                  type="button"
                  disabled={!!busyKey || !parsedImport?.ok}
                  onClick={() => void handleImport(false)}
                >
                  {uiText('Save to library')}
                </button>
              </div>
            </div>
          ) : (
            <div className="layout-community-view">
              {canManage && (
                <section className="layout-market-add">
                  <div className="layout-market-add-row">
                    <input
                      type="url"
                      value={marketUrl}
                      placeholder="https://raw.githubusercontent.com/.../layouts.json"
                      aria-label={uiText('Community layout gallery URL')}
                      onChange={e => setMarketUrl(e.target.value)}
                    />
                    <button
                      type="button"
                      className="primary"
                      disabled={!!busyKey || !marketUrl.trim()}
                      onClick={() => void handleAddMarket(marketUrl)}
                    >
                      <Icon name="plus" size={14} />
                      <span>{uiText('Add gallery')}</span>
                    </button>
                  </div>
                  <div className="layout-market-hints">
                    <small>{uiText('Subscribes to a static HTTPS JSON index (apiVersion: 1). Listing never makes background requests.')}</small>
                    {!markets.some(m => m.url === OFFICIAL_LAYOUT_GALLERY_URL) && (
                      <button
                        type="button"
                        className="text-button"
                        disabled={!!busyKey}
                        onClick={() => void handleAddMarket(OFFICIAL_LAYOUT_GALLERY_URL)}
                      >
                        {uiText('Add YuLab starter gallery')}
                      </button>
                    )}
                  </div>
                </section>
              )}

              {markets.length === 0 ? (
                <div className="layout-empty-box">
                  <p>{uiText('No community layout galleries configured yet. Add a static HTTPS layouts.json index from your lab or GitHub to browse and apply shared Studio arrangements.')}</p>
                </div>
              ) : (
                markets.map(market => (
                  <section key={market.id} className="layout-section">
                    <div className="layout-market-head">
                      <div>
                        <h3>{market.title}</h3>
                        <small title={market.url}>{market.url}</small>
                      </div>
                      {canManage && (
                        <div className="layout-market-actions">
                          <button type="button" disabled={!!busyKey} onClick={() => void handleMarketAction(market, 'refresh')}>
                            <Icon name="refresh" size={13} />
                            <span>{uiText('Refresh')}</span>
                          </button>
                          <button type="button" className="danger-ghost" disabled={!!busyKey} onClick={() => void handleMarketAction(market, 'remove')}>
                            <Icon name="trash" size={13} />
                            <span>{uiText('Remove')}</span>
                          </button>
                        </div>
                      )}
                    </div>
                    {market.error && <p className="layout-import-error" role="alert">{market.error}</p>}
                    <div className="gallery-grid">
                      {market.templates.map(t => renderCard(t, `market:${market.id}:`))}
                    </div>
                  </section>
                ))
              )}
            </div>
          )}
        </div>
      </div>
    </dialog>
  );
}
