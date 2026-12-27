import { uiText } from './i18n/messages.js';
import type { ReactNode } from 'react';
import { regions, type Region } from '../src/shell-layout.js';
import { templateToPreviewComposition, type WorkspaceTemplateInput } from '../src/layout-template-model.js';
import { Icon, type IconName } from './icons.js';

function componentIcon(component: string): IconName {
  if (component === 'rho.files' || component === 'rho.sources') return 'folder';
  if (component === 'rho.notebook') return 'code';
  if (component === 'rho.variables') return 'list';
  if (component === 'rho.plots') return 'chart';
  if (component === 'rho.sessions') return 'monitor';
  if (component === 'rho.flow') return 'workflow';
  if (component === 'rho.servers') return 'server';
  if (component === 'rho.console') return 'prompt';
  if (component === 'rho.agent-activity') return 'spark';
  if (component === 'rho.extension.html') return 'plugins';
  return 'layout';
}

function componentShortLabel(component: string, rawTitle: string): string {
  if (rawTitle === 'Files') return uiText('Files');
  if (rawTitle === 'Notebook') return uiText('Notebook');
  if (rawTitle === 'Console') return uiText('Console');
  if (rawTitle === 'Commands') return uiText('Commands');
  if (rawTitle === 'Variables') return uiText('Variables');
  if (rawTitle === 'Plots') return uiText('Plots');
  if (rawTitle === 'Sessions') return uiText('Sessions');
  if (rawTitle === 'Data flow') return uiText('Data flow');
  if (rawTitle === 'Servers') return uiText('Servers');
  if (rawTitle === 'Agent Activity') return uiText('Agent Activity');
  if (rawTitle) return rawTitle;
  return component.replace(/^rho\./, '');
}

function paneAccentClass(component: string): string {
  if (component === 'rho.notebook') return ' pane-accent-notebook';
  if (component === 'rho.plots') return ' pane-accent-plots';
  if (component === 'rho.files' || component === 'rho.sources') return ' pane-accent-files';
  if (component === 'rho.extension.html') return ' pane-accent-plugin';
  return '';
}

export function TemplateMiniPreview({
  template,
  compact = false,
}: {
  template: WorkspaceTemplateInput;
  compact?: boolean;
}) {
  const preview = templateToPreviewComposition(template);
  const root = regions(preview as never);
  const views = new Map(preview.views.map(v => [v.id, v]));
  const sidePanel = template.defaults?.sidePanel;

  const draw = (region: Region): ReactNode => {
    if (region.kind === 'split') {
      return (
        <span className={'tpl-mini-split ' + region.axis}>
          {region.children.map((child, idx) => (
            <span key={child.id} style={{ flexGrow: region.weights[idx] ?? 1 }}>
              {draw(child)}
            </span>
          ))}
        </span>
      );
    }
    const shown = region.views.flatMap(id => views.get(id) ?? []);
    const first = shown[0];
    const comp = first ? String(first.component) : '';
    const title = first ? componentShortLabel(comp, String(first.props?.title ?? '')) : '';
    return (
      <span className={'tpl-mini-pane' + paneAccentClass(comp)}>
        {!compact && (
          <span className="tpl-mini-tabs">
            {shown.slice(0, 4).map((v, idx) => (
              <i key={v.id} className={idx === 0 ? 'on' : undefined} />
            ))}
          </span>
        )}
        {first && (
          <span className="tpl-mini-face" title={title}>
            <Icon name={componentIcon(comp)} size={compact ? 10 : 10} />
            {!compact && <span>{title}</span>}
          </span>
        )}
        {!compact && shown.length > 1 && <small>+{shown.length - 1}</small>}
      </span>
    );
  };

  return (
    <span className={'tpl-mini-canvas' + (compact ? ' compact' : '') + (!root ? ' is-empty' : '')} aria-hidden="true">
      <span className="tpl-mini-stage">
        {root ? draw(root) : <span className="tpl-mini-empty-label">{compact ? '' : uiText('Empty canvas')}</span>}
      </span>
      {(sidePanel === 'agent' || sidePanel === 'notes') && (
        <span className={'tpl-mini-side ' + sidePanel} title={sidePanel === 'agent' ? 'Agent' : uiText('Notes')}>
          <Icon name={sidePanel === 'agent' ? 'chat' : 'document'} size={compact ? 9 : 11} />
        </span>
      )}
    </span>
  );
}
