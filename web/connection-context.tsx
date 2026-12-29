import { lazy, Suspense, type RefObject } from 'react';
import { useLanguage } from './i18n/index.js';
import type { BrowserClient, BrowserConnection, WorkspaceSnapshot } from '../src/browser.js';
import type { useConnectSummary } from './connection-status.js';
import { Icon } from './icons.js';
import { clock, until, type Phase } from './shell-address.js';

const ExternalAgentsSection = lazy(() => import('./external-agents-section.js').then(m => ({ default: m.ExternalAgentsSection })));

export function ConnectionContextSections({
  setContextSlot,
  feedbackContext,
  phase,
  readAt,
  offlineAt,
  connectionNote,
  error,
  reread,
  link,
  openProcesses,
  activeSnapshot,
  client,
  connectSummary,
  disconnectTrigger,
  can,
  cannot,
  linkFolder,
  onOpenSession,
  onOpenWorkspace,
  onOpenFile,
  onOpenAgents,
  onOpenGraph,
  onCloseContext,
  onAskDisconnect,
}: {
  setContextSlot: (el: HTMLDivElement | null) => void;
  feedbackContext: boolean;
  phase: Phase;
  readAt: Date | null;
  offlineAt: Date | null;
  connectionNote: string;
  error: string;
  reread: () => void;
  link: BrowserConnection | null;
  openProcesses: () => void;
  activeSnapshot: WorkspaceSnapshot | null;
  client: BrowserClient;
  connectSummary: ReturnType<typeof useConnectSummary>;
  disconnectTrigger: RefObject<HTMLButtonElement | null>;
  can: string[];
  cannot: string[];
  linkFolder: string;
  onOpenSession: (id: string) => void;
  onOpenWorkspace?: (compositionId: string) => void;
  onOpenFile: (path: string) => void;
  onOpenAgents: () => void;
  onOpenGraph: () => void;
  onCloseContext: () => void;
  onAskDisconnect: (trigger: HTMLElement | null) => void;
}) {
  const { t } = useLanguage();
  return (
    <>
      <div ref={setContextSlot} className="context-slot" />
      {!feedbackContext && (
        <>
          <section className="context-section connect-section" aria-labelledby="connection-heading">
            <h3 className="caption visually-hidden" id="connection-heading">{t.connection}</h3>
            <div className={'connect-service-strip ' + phase}>
              <span className="connect-service-mark" aria-hidden="true">
                <Icon name={phase === 'offline' ? 'offline' : phase === 'live' ? 'signal' : 'refresh'} size={15} />
              </span>
              <div className="connect-service-title">
                <strong>{phase === 'live' ? t.updated : phase === 'offline' ? t.unreachable : t.connecting}</strong>
                <small title={connectionNote}>
                  {phase === 'live' ? (readAt ? t.synced(clock(readAt)) : t.liveUpdates)
                    : phase === 'offline' ? (offlineAt ? t.offlineSince(clock(offlineAt)) : t.notReached)
                    : t.reading}
                </small>
              </div>
              <div className="connect-service-actions">
                <button
                  className={phase === 'offline' ? 'small-button primary' : 'icon-button'}
                  aria-label={phase === 'offline' ? t.reconnect : t.refresh}
                  title={phase === 'offline' ? t.reconnect : t.refresh + ' · ' + connectionNote}
                  onClick={reread}
                >
                  {phase === 'offline' ? t.reconnect : <Icon name="refresh" size={14} />}
                </button>
                {!link && (
                  <button
                    className="icon-button"
                    aria-label={t.manageProcesses}
                    title={t.manageProcesses}
                    onClick={() => { onCloseContext(); openProcesses(); }}
                  >
                    <Icon name="server" size={14} />
                  </button>
                )}
              </div>
            </div>
            {phase === 'offline' && error && <p className="access-problem">{error}</p>}
          </section>
          {activeSnapshot && client && (
            <Suspense fallback={<p className="loading-inline loading-state" role="status">{t.externalAgents}</p>}>
              <ExternalAgentsSection
                client={client}
                snapshot={activeSnapshot}
                summary={connectSummary}
                linked={!!link}
                onOpenSession={onOpenSession}
                onOpenWorkspace={onOpenWorkspace}
                onOpenFile={onOpenFile}
                onOpenAgents={onOpenAgents}
                onOpenGraph={onOpenGraph}
              />
            </Suspense>
          )}
          <section className="context-section connect-section" aria-labelledby="tab-access-heading">
            <h3 className="caption visually-hidden" id="tab-access-heading">{t.thisTab}</h3>
            <details className="access-disclosure" open={!!link}>
              <summary>
                <span className="access-mark" aria-hidden="true"><Icon name={link ? 'link' : 'monitor'} size={14} /></span>
                <div className="access-title">
                  <strong>{link ? t.fromLink : t.machine}</strong>
                  <small>
                    {link
                      ? (link.expiresAt ? t.expires(until(link.expiresAt)) : t.scoped)
                      : t.fullAccess}
                  </small>
                </div>
                <span className="access-disclosure-caret" aria-hidden="true"><Icon name="chevron" size={13} /></span>
              </summary>
              <div className="access-disclosure-body">
                <p className="access-scope" title={link?.root}>
                  <Icon name="folder" size={14} />
                  <span>
                    {link
                      ? (linkFolder ? <><strong>{linkFolder}</strong>{t.subfolders}</> : t.chosenFolder)
                      : t.everyProject}
                  </span>
                </p>
                <ul className="access-can" aria-label={t.tabRights}>
                  {can.map(item => <li key={item}><Icon name="check" size={13} stroke={2.2} /><span>{item}</span></li>)}
                  {cannot.map(item => (
                    <li key={item} className="not">
                      <Icon name="minus" size={13} stroke={2.2} />
                      <span>{item}<span className="visually-hidden">{t.denied}</span></span>
                    </li>
                  ))}
                </ul>
                {link && (
                  <button ref={disconnectTrigger} className="access-leave" onClick={() => onAskDisconnect(disconnectTrigger.current)}>
                    <Icon name="unlink" size={14} />{t.useLocalInstead}
                  </button>
                )}
              </div>
            </details>
          </section>
        </>
      )}
    </>
  );
}
