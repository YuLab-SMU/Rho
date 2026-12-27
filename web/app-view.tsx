import { useEffect, useState } from 'react';
import type { LocalAppSummary } from '../src/browser.js';
import { uiText } from './i18n/messages.js';
import { Icon } from './icons.js';
import { ActionButton } from './ui/index.js';
import './app-view.css';

export function AppView({
  app,
  opening,
  stopping,
  onOpen,
  onStop,
  onEdit,
  onSyncHosts,
  onBackToStudio,
}: {
  app: LocalAppSummary;
  opening: boolean;
  stopping: boolean;
  onOpen: (restart?: boolean) => void;
  onStop: () => void;
  onEdit?: () => void;
  onSyncHosts?: () => void;
  onBackToStudio?: () => void;
}) {
  const [reloadNonce, setReloadNonce] = useState(0);
  const [showLogs, setShowLogs] = useState(false);

  useEffect(() => {
    setReloadNonce(0);
    setShowLogs(false);
  }, [app.id]);

  const status = opening ? 'starting' : app.status;
  const statusLabel =
    status === 'running'
      ? uiText("Running")
      : status === 'starting'
        ? uiText("Starting…")
        : status === 'error'
          ? uiText("Unavailable")
          : uiText("Stopped");

  const sourceHint = app.kind === 'builtin-hoploom'
    ? uiText("Local loopback · OS vault")
    : app.url ?? '';

  return (
    <section className="app-view-shell" aria-label={app.name}>
      <header className="app-view-bar">
        <div className="app-view-identity">
          <span className="app-view-icon" aria-hidden="true">
            <Icon name={app.icon} size={16} />
          </span>
          <h1 className="app-view-title">{app.name}</h1>
          <span className={'app-view-status ' + status}>
            <span className="app-view-status-dot" aria-hidden="true" />
            <span>{statusLabel}</span>
          </span>
          {sourceHint && <span className="app-view-hint" title={sourceHint}>{sourceHint}</span>}
        </div>
        <div className="app-view-actions">
          {app.kind === 'builtin-hoploom' && status === 'running' && onSyncHosts && (
            <button
              type="button"
              className="small-button"
              title={uiText("Refresh Hoploom hosts in Rho Servers & Agent environment picker")}
              onClick={onSyncHosts}
            >
              <Icon name="refresh" size={13} />
              <span>{uiText("Sync hosts")}</span>
            </button>
          )}
          {status === 'running' && app.embedUrl && (
            <button
              type="button"
              className="icon-button"
              aria-label={uiText("Reload app view")}
              title={uiText("Reload app view")}
              onClick={() => setReloadNonce(n => n + 1)}
            >
              <Icon name="refresh" size={15} />
            </button>
          )}
          {(status === 'running' || status === 'error') && (
            <button
              type="button"
              className="small-button"
              disabled={opening || stopping}
              title={uiText("Restart app session")}
              onClick={() => onOpen(true)}
            >
              <Icon name="retry" size={13} />
              <span>{uiText("Restart")}</span>
            </button>
          )}
          {status === 'running' && (
            <ActionButton
              className="small-button"
              loading={stopping}
              loadingLabel={uiText("Stopping…")}
              disabled={opening}
              onClick={onStop}
            >
              <Icon name="pause" size={13} />
              <span>{app.managed ? uiText("Stop") : uiText("Disconnect")}</span>
            </ActionButton>
          )}
          {app.logsTail && (
            <button
              type="button"
              className={'small-button' + (showLogs ? ' active' : '')}
              aria-expanded={showLogs}
              onClick={() => setShowLogs(v => !v)}
            >
              <Icon name="prompt" size={13} />
              <span>{uiText("Logs")}</span>
            </button>
          )}
          {app.kind === 'custom' && onEdit && (
            <button
              type="button"
              className="icon-button"
              aria-label={uiText("Edit app")}
              title={uiText("Edit app")}
              onClick={onEdit}
            >
              <Icon name="pencil" size={14} />
            </button>
          )}
          {onBackToStudio && (
            <button
              type="button"
              className="small-button"
              onClick={onBackToStudio}
            >
              <Icon name="layout" size={13} />
              <span>{uiText("Studio")}</span>
            </button>
          )}
        </div>
      </header>

      <div className="app-view-body">
        {status === 'running' && app.embedUrl ? (
          <iframe
            key={`${app.id}:${app.embedUrl}:${reloadNonce}`}
            className="app-view-frame"
            title={app.name}
            src={app.embedUrl}
          />
        ) : status === 'starting' ? (
          <div className="app-view-state" role="status">
            <span className="loading-dot" aria-hidden="true" />
            <h2>{uiText("Starting {0}…", app.name)}</h2>
            <p>
              {app.kind === 'builtin-hoploom'
                ? uiText("Launching a private local loopback session. Saved credentials remain in your OS vault.")
                : app.command
                  ? uiText("Running the configured command and waiting for {0} to answer…", app.url ?? '')
                  : uiText("Connecting to {0}…", app.url ?? '')}
            </p>
          </div>
        ) : status === 'error' ? (
          <div className="app-view-state is-error" role="alert">
            <span className="empty-symbol"><Icon name="offline" size={24} stroke={1.6} /></span>
            <h2>{uiText("Could not open {0}", app.name)}</h2>
            <p>{app.lastError || app.unavailableReason || uiText("The local app did not respond.")}</p>
            <div className="empty-actions">
              <button type="button" className="primary" disabled={opening} onClick={() => onOpen(true)}>
                <Icon name="retry" size={14} />
                <span>{uiText("Try again")}</span>
              </button>
              {app.kind === 'custom' && onEdit && (
                <button type="button" onClick={onEdit}>
                  <Icon name="pencil" size={14} />
                  <span>{uiText("Edit app")}</span>
                </button>
              )}
            </div>
            {app.logsTail && (
              <pre className="app-view-error-log">{app.logsTail}</pre>
            )}
          </div>
        ) : (
          <div className="app-view-state">
            <span className="empty-symbol"><Icon name={app.icon} size={26} stroke={1.5} /></span>
            <h2>{app.name}</h2>
            <p>{app.description}</p>
            <div className="empty-actions">
              <button type="button" className="primary" disabled={!app.available || opening} onClick={() => onOpen(false)}>
                <Icon name="run" size={14} />
                <span>{uiText("Open app")}</span>
              </button>
              {app.kind === 'custom' && onEdit && (
                <button type="button" onClick={onEdit}>
                  <Icon name="pencil" size={14} />
                  <span>{uiText("Edit app")}</span>
                </button>
              )}
            </div>
          </div>
        )}
      </div>

      {showLogs && app.logsTail && (
        <aside className="app-view-logs" aria-label={uiText("App output log")}>
          <div className="app-view-logs-head">
            <span>{uiText("Process output")}</span>
            <button type="button" className="icon-button" aria-label={uiText("Close logs")} onClick={() => setShowLogs(false)}>
              <Icon name="close" size={14} />
            </button>
          </div>
          <pre>{app.logsTail}</pre>
        </aside>
      )}
    </section>
  );
}
