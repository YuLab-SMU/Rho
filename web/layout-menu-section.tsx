import { uiText } from './i18n/messages.js';
import { useEffect, useState } from 'react';
import type { BrowserClient } from '../src/browser.js';
import { SHIPPED_LAYOUT_TEMPLATES, type WorkspaceTemplate } from '../src/layout-template-model.js';
import { Icon } from './icons.js';
import { TemplateMiniPreview } from './layout-mini.js';
import { displayTemplateTitle, fetchLayoutTemplates } from './layout-templates-ui.js';
import './layout-gallery.css';

export function StudioLayoutTemplateMenu({
  client,
  canSaveCurrent,
  onApplyTemplate,
  onOpenGallery,
  onClose,
}: {
  client: BrowserClient;
  canSaveCurrent: boolean;
  onApplyTemplate: (template: WorkspaceTemplate) => void;
  onOpenGallery: (tab: 'library' | 'save' | 'import' | 'community') => void;
  onClose: () => void;
}) {
  const [templates, setTemplates] = useState<WorkspaceTemplate[]>(() => [...SHIPPED_LAYOUT_TEMPLATES]);
  const [defaultId, setDefaultId] = useState<string>('workbench');

  useEffect(() => {
    let live = true;
    void fetchLayoutTemplates(client, false).then(state => {
      if (!live) return;
      setTemplates(state.templates);
      setDefaultId(state.defaultTemplateId);
    }).catch(() => {});
    return () => { live = false; };
  }, [client]);

  const quickList = templates.slice(0, 7);

  return (
    <div className="studio-tpl-menu">
      <div className="studio-layout-head">{uiText('Workspace layouts')}</div>
      <div className="studio-tpl-quick-list">
        {quickList.map(template => {
          const isDefault = template.id === defaultId;
          return (
            <button
              key={template.id}
              type="button"
              role="menuitem"
              data-item
              className="studio-tpl-quick-item"
              onClick={() => {
                onClose();
                onApplyTemplate(template);
              }}
            >
              <span className="studio-tpl-quick-thumb">
                <TemplateMiniPreview template={template} compact />
              </span>
              <span className="studio-tpl-quick-label">
                <strong>{displayTemplateTitle(template)}</strong>
                {isDefault && <span className="tpl-badge default">{uiText('Default')}</span>}
                {template.source === 'user' && <span className="tpl-badge personal">{uiText('Saved')}</span>}
              </span>
            </button>
          );
        })}
      </div>
      <div className="studio-layout-sep" role="separator" />
      {canSaveCurrent && (
        <button
          type="button"
          role="menuitem"
          data-item
          className="studio-layout-order"
          onClick={() => {
            onClose();
            onOpenGallery('save');
          }}
        >
          <Icon name="bookmark" size={14} />
          <span>{uiText('Save current layout…')}</span>
        </button>
      )}
      <button
        type="button"
        role="menuitem"
        data-item
        className="studio-layout-order"
        onClick={() => {
          onClose();
          onOpenGallery('library');
        }}
      >
        <Icon name="grid" size={14} />
        <span>{uiText('Manage, import & share…')}</span>
      </button>
    </div>
  );
}
