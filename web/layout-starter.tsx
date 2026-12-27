import { uiText } from './i18n/messages.js';
import { useEffect, useState, type ReactNode } from 'react';
import type { BrowserClient } from '../src/browser.js';
import { SHIPPED_LAYOUT_TEMPLATES, type WorkspaceTemplate } from '../src/layout-template-model.js';
import { Icon } from './icons.js';
import { TemplateMiniPreview } from './layout-mini.js';
import { displayTemplateDescription, displayTemplateTitle, fetchLayoutTemplates } from './layout-templates-ui.js';
import './layout-gallery.css';

export function StudioStarterEmpty({
  client,
  onApplyTemplate,
  onOpenGallery,
  add,
}: {
  client: BrowserClient;
  onApplyTemplate: (template: WorkspaceTemplate) => Promise<void> | void;
  onOpenGallery: (tab?: 'library' | 'save' | 'import' | 'community') => void;
  add?: ReactNode;
}) {
  const [templates, setTemplates] = useState<WorkspaceTemplate[]>(() => [...SHIPPED_LAYOUT_TEMPLATES]);
  const [defaultId, setDefaultId] = useState<string>('workbench');
  const [applyingId, setApplyingId] = useState<string | null>(null);
  const [showSingleViews, setShowSingleViews] = useState(false);

  useEffect(() => {
    let live = true;
    void fetchLayoutTemplates(client, false).then(state => {
      if (!live) return;
      setTemplates(state.templates);
      setDefaultId(state.defaultTemplateId);
    }).catch(() => {});
    return () => { live = false; };
  }, [client]);

  const starters = templates.filter(t => t.id !== 'blank').slice(0, 6);

  async function pick(template: WorkspaceTemplate) {
    if (applyingId) return;
    setApplyingId(template.id);
    try {
      await onApplyTemplate(template);
    } finally {
      setApplyingId(null);
    }
  }

  return (
    <div className="studio-empty page-empty studio-starter-empty rho-grid-crosshair">
      <div className="starter-header">
        <span className="empty-symbol"><Icon name="layout" size={24} stroke={1.5} /></span>
        <h2>{uiText('Start with a workspace layout')}</h2>
        <p>{uiText('Choose a ready-made layout to open panes immediately, or add individual views below. Layouts never auto-start kernels or shells.')}</p>
      </div>

      <div className="starter-grid" role="list" aria-label={uiText('Starter workspace layouts')}>
        {starters.map(template => {
          const isDefault = template.id === defaultId;
          const busy = applyingId === template.id;
          return (
            <button
              key={template.id}
              type="button"
              role="listitem"
              className={'starter-card' + (isDefault ? ' is-default' : '')}
              disabled={!!applyingId}
              onClick={() => void pick(template)}
            >
              <TemplateMiniPreview template={template} />
              <span className="starter-card-meta">
                <span className="starter-card-title-row">
                  <strong>{displayTemplateTitle(template)}</strong>
                  {isDefault && <span className="tpl-badge default">{uiText('Default')}</span>}
                  {template.source === 'user' && <span className="tpl-badge personal">{uiText('Saved')}</span>}
                </span>
                <small>{busy ? uiText('Applying layout…') : displayTemplateDescription(template)}</small>
              </span>
            </button>
          );
        })}
      </div>

      <div className="starter-actions">
        <button type="button" onClick={() => onOpenGallery('library')}>
          <Icon name="grid" size={15} /><span>{uiText('Browse & share layouts')}</span>
        </button>
        <button type="button" onClick={() => onOpenGallery('import')}>
          <Icon name="download" size={15} /><span>{uiText('Import layout')}</span>
        </button>
        {add && (
          <button
            type="button"
            className="starter-single-toggle"
            aria-expanded={showSingleViews}
            onClick={() => setShowSingleViews(v => !v)}
          >
            <Icon name="plus" size={15} />
            <span>{showSingleViews ? uiText('Hide individual views') : uiText('Or add individual views')}</span>
          </button>
        )}
      </div>

      {add && showSingleViews && (
        <div className="starter-single-add">
          {add}
        </div>
      )}
    </div>
  );
}
