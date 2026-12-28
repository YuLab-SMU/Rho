import { useRef, useState, type KeyboardEvent } from 'react';
import type { LocalAppSummary } from '../src/browser.js';
import { uiText } from './i18n/messages.js';
import { Icon } from './icons.js';
import { AnchoredPopover } from './ui/index.js';

export interface AppNavigation {
  localApps?: readonly LocalAppSummary[];
  extensionApps?: ReadonlyArray<{ id: string; title: string; enabled: boolean }>;
  onOpenApp?: (id: string) => void;
  onRestartApp?: (id: string) => void;
  onStopApp?: (id: string) => void;
  onAddApp?: () => void;
  onEditApp?: (app: LocalAppSummary) => void;
  onRemoveApp?: (id: string) => void;
  onOpenExtensionApp?: (pluginId: string) => void;
}

export function ProjectApps({
  current, menuKeyDown,
  localApps,
  extensionApps,
  onOpenApp,
  onRestartApp,
  onStopApp,
  onAddApp,
  onEditApp,
  onRemoveApp,
  onOpenExtensionApp,
}: AppNavigation & { current: string; menuKeyDown: (event: KeyboardEvent<HTMLDivElement>) => void }) {
  const [appMenuId, setAppMenuId] = useState<string | null>(null);
  const appMenuAnchors = useRef(new Map<string, HTMLElement | null>());
  if (!onOpenApp && !onAddApp) return null;
  const apps = localApps ?? [];
  const extApps = (extensionApps ?? []).filter(e => e.enabled);
  const menuApp = appMenuId ? apps.find(a => a.id === appMenuId) ?? null : null;
  return (
    <section className="nav-section nav-apps" aria-labelledby="nav-apps">
      <div className="nav-heading">
        <span className="section-label" id="nav-apps">{uiText("Apps")}</span>
        {onAddApp && (
          <button
            type="button"
            className="icon-button nav-add"
            aria-label={uiText("Add local app")}
            title={uiText("Add local app…")}
            onClick={onAddApp}
          >
            <Icon name="plus" size={15} />
          </button>
        )}
      </div>
      <div role="group" aria-labelledby="nav-apps" className="nav-group">
        {apps.map(app => {
          const active = current === 'app:' + app.id;
          const menuOpen = appMenuId === app.id;
          return (
            <div
              key={app.id}
              className={'nav-app-row' + (menuOpen ? ' menu-open' : '')}
              onContextMenu={event => {
                event.preventDefault();
                setAppMenuId(app.id);
              }}
            >
              <button
                type="button"
                className="nav-row nav-app-btn"
                aria-current={active ? 'page' : undefined}
                title={app.description}
                onClick={() => onOpenApp?.(app.id)}
              >
                <Icon name={app.icon} size={16} />
                <span className="nav-row-name">{app.name}</span>
                {app.status !== 'stopped' && (
                  <span className={'nav-app-dot ' + app.status} aria-hidden="true" />
                )}
              </button>
              <button
                ref={el => { if (el) appMenuAnchors.current.set(app.id, el); else appMenuAnchors.current.delete(app.id); }}
                type="button"
                className="icon-button nav-app-more"
                aria-haspopup="menu"
                aria-expanded={menuOpen}
                aria-label={uiText("App actions for ") + app.name}
                title={uiText("App actions")}
                onClick={event => {
                  event.stopPropagation();
                  setAppMenuId(prev => (prev === app.id ? null : app.id));
                }}
              >
                <Icon name="more-vertical" size={14} />
              </button>
            </div>
          );
        })}
        {extApps.map(ext => (
          <button
            key={'ext:' + ext.id}
            type="button"
            className="nav-row"
            title={ext.title}
            onClick={() => onOpenExtensionApp?.(ext.id)}
          >
            <Icon name="plugins" size={16} />
            <span className="nav-row-name">{ext.title}</span>
          </button>
        ))}
        {apps.length === 0 && extApps.length === 0 && onAddApp && (
          <button type="button" className="nav-row nav-app-empty" onClick={onAddApp}>
            <Icon name="plus" size={15} />
            <span className="nav-row-name">{uiText("Add local web app…")}</span>
          </button>
        )}
      </div>
      {menuApp && (
        <AnchoredPopover
          open
          anchor={appMenuAnchors.current.get(menuApp.id) ?? null}
          placement="bottom-start"
          role="menu"
          label={uiText("App actions for ") + menuApp.name}
          className="nav-ws-pop"
          autoFocusFirst
          onClose={refocus => {
            const id = menuApp.id;
            setAppMenuId(null);
            if (refocus) appMenuAnchors.current.get(id)?.focus({ preventScroll: true });
          }}
          onKeyDown={menuKeyDown}
        >
          <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setAppMenuId(null); onOpenApp?.(menuApp.id); }}>
            <Icon name={menuApp.icon} size={14} /><span>{uiText("Open")}</span>
          </button>
          {menuApp.status === 'running' && onRestartApp && (
            <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setAppMenuId(null); onRestartApp(menuApp.id); }}>
              <Icon name="retry" size={14} /><span>{uiText("Restart")}</span>
            </button>
          )}
          {menuApp.status === 'running' && onStopApp && (
            <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setAppMenuId(null); onStopApp(menuApp.id); }}>
              <Icon name="pause" size={14} /><span>{menuApp.managed ? uiText("Stop") : uiText("Disconnect")}</span>
            </button>
          )}
          {menuApp.kind === 'custom' && onEditApp && (
            <button type="button" role="menuitem" data-item className="nav-ws-pop-item" onClick={() => { setAppMenuId(null); onEditApp(menuApp); }}>
              <Icon name="pencil" size={14} /><span>{uiText("Edit…")}</span>
            </button>
          )}
          {menuApp.kind === 'custom' && onRemoveApp && (
            <>
              <div className="nav-ws-pop-sep" role="separator" />
              <button type="button" role="menuitem" data-item className="nav-ws-pop-item danger" onClick={() => { setAppMenuId(null); onRemoveApp(menuApp.id); }}>
                <Icon name="trash" size={14} /><span>{uiText("Remove")}</span>
              </button>
            </>
          )}
        </AnchoredPopover>
      )}
    </section>
  );
}
