import { uiText } from './i18n/messages.js';
import { useEffect, useMemo, useState } from 'react';
import type { WorkspaceSnapshot } from '../src/browser.js';
import {
  slugifyTemplateId, type TemplateSidePanel, type WorkspaceTemplateDefaults,
  type WorkspaceTemplateInput,
} from '../src/layout-template-model.js';
import { compositionName, processConversation } from './canvas.js';
import { Icon } from './icons.js';
import { TemplateMiniPreview } from './layout-mini.js';
import { extractCurrentWorkspaceTemplate, type InstalledExtSummary } from './layout-templates-ui.js';
import type { ThemeMode, ThemePreset } from './theme.js';

export function useLayoutSave({
  open, activeCompositionId, snapshot, installedExtensions, currentTheme, busy, onSave,
}: {
  open: boolean;
  activeCompositionId?: string | null;
  snapshot: WorkspaceSnapshot | null;
  installedExtensions: ReadonlyArray<InstalledExtSummary>;
  currentTheme: { preset: ThemePreset; mode: ThemeMode };
  busy: boolean;
  onSave: (template: WorkspaceTemplateInput, andSetDefault: boolean) => Promise<void>;
}) {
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

  useEffect(() => {
    if (!open) return;
    const preferred =
      (activeCompositionId && manualWorkspaces.some(c => c.compositionId === activeCompositionId) ? activeCompositionId : '')
      || manualWorkspaces[0]?.compositionId
      || '';
    setSourceWorkspaceId(preferred);
    if (preferred && snapshot) {
      const prefComp = manualWorkspaces.find(c => c.compositionId === preferred);
      const wsTitle = compositionName(preferred, snapshot.project.id, prefComp?.title);
      const cleanName = /^(Untitled workspace|未命名工作区)/i.test(wsTitle) ? uiText('My Workbench') : wsTitle;
      setSaveName(cleanName);
      setSaveId(slugifyTemplateId(cleanName, 'my-workbench'));
      setSaveIdTouched(false);
      setSaveDescription(uiText('Reusable Studio workspace layout saved from my current panes.'));
    }
  }, [open, activeCompositionId, manualWorkspaces, snapshot]);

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

  const disabled = busy || !extractedPreview || !saveName.trim();
  function save(asDefault: boolean) {
    if (extractedPreview && !disabled) void onSave(extractedPreview.template, asDefault);
  }

  function renderSave() {
    return (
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
                          {compositionName(c.compositionId, snapshot.project.id, c.title)} ({c.views.length})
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
                    disabled={disabled}
                    onClick={() => save(false)}
                  >
                    <Icon name="bookmark" size={14} />
                    <span>{uiText('Save to library')}</span>
                  </button>
                  <button
                    type="button"
                    disabled={disabled}
                    onClick={() => save(true)}
                  >
                    {uiText('Save & set as default')}
                  </button>
                </div>
              </aside>
            </div>
          </>
        )}
      </div>
    );
  }
  return { hasWorkspace: !!selectedComposition, renderSave };
}
