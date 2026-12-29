import { useEffect, useState } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import type { ConnectedExternalAgent, ConnectSummary } from '../src/connection-activity.js';
import { ProviderMark } from './brand-marks.js';
import { agentStateWord } from './connection-status.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { Icon } from './icons.js';

function relativeTime(iso: string | null, now: number): string {
  if (!iso) return '';
  const { t, locale } = getLanguage();
  const ms = Math.max(0, now - Date.parse(iso));
  if (!Number.isFinite(ms)) return '';
  if (ms < 5_000) return t.now;
  if (ms < 60_000) return t.secondsAgo(Math.floor(ms / 1000));
  if (ms < 3_600_000) return t.minutesAgo(Math.floor(ms / 60_000));
  if (ms < 86_400_000) return t.hoursAgo(Math.floor(ms / 3_600_000));
  return new Date(iso).toLocaleDateString(locale, { month: 'short', day: 'numeric' });
}

const STATE_TONE: Record<ConnectedExternalAgent['state'], string> = {
  operating: 'operating',
  rejected: 'warn',
  open: 'verified',
  connected: 'verified',
  waiting: 'muted',
  ended: 'ended',
};

export function ExternalAgentsSection({
  client,
  snapshot,
  summary,
  linked,
  onOpenSession,
  onOpenFile,
  onOpenAgents,
  onOpenGraph,
}: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  summary: ConnectSummary;
  linked: boolean;
  onOpenSession: (sessionId: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenAgents: () => void;
  onOpenGraph: () => void;
}) {
  const { t } = useLanguage();
  const [now] = useState(() => Date.now());
  const [showAllOps, setShowAllOps] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'loading' | 'copied' | 'error'>('idle');
  const currentNow = Math.max(now, Date.now());

  useEffect(() => {
    setCopyState('idle');
    setShowAllOps(false);
  }, [snapshot.project.id]);

  async function copySetupPrompt() {
    setCopyState('loading');
    try {
      const reply = await client.call('session.instructions', { projectId: snapshot.project.id });
      await navigator.clipboard.writeText(reply.prompt);
      setCopyState('copied');
      setTimeout(() => setCopyState(cur => cur === 'copied' ? 'idle' : cur), 2400);
    } catch {
      setCopyState('error');
    }
  }

  const visibleOps = showAllOps ? summary.operations : summary.operations.slice(0, 6);
  const pillText = summary.operatingCount > 0
    ? t.operatingCount(summary.operatingCount)
    : summary.activeCount > 0
      ? t.connectedCount(summary.activeCount)
      : t.none;
  const pillTone = summary.operatingCount > 0 ? 'operating' : summary.rejectedCount > 0 ? 'warn' : summary.activeCount > 0 ? 'verified' : 'muted';

  return <>
    <section className="context-section connect-section" aria-labelledby="external-agents-heading">
      <div className="connect-section-head">
        <h3 className="caption" id="external-agents-heading">{t.externalAgents}</h3>
        <span className={'connect-count-pill ' + pillTone}>
          {summary.operatingCount > 0 && <span className="pulse-dot" aria-hidden="true" />}
          {pillText}
        </span>
      </div>

      {summary.agents.length > 0 ? (
        <ul className="connect-agent-list" aria-label={t.connectedAgents}>
          {summary.agents.map(agent => {
            const tone = STATE_TONE[agent.state];
            const subParts: string[] = [];
            if (agent.detail) subParts.push(agent.detail);
            else if (agent.sessionTitle) subParts.push(agent.sessionTitle);
            if (agent.windowCount > 1) subParts.push(t.windowCount(agent.windowCount));
            const detailLine = subParts.join(' · ') || t.connected;
            const targetPath = agent.lastTarget?.path;
            return <li key={agent.key} className={'connect-agent-row state-' + agent.state}>
              <span className={'connect-row-icon state-' + agent.state}>
                <ProviderMark name={agent.markName} size={18} />
              </span>
              <div className="connect-row-body">
                <div className="connect-row-top">
                  <strong>{agent.name}</strong>
                  <span className={'connect-row-status ' + tone}>
                    {agent.operating ? <span className="pulse-dot" aria-hidden="true" /> : <span className="status-dot" aria-hidden="true" />}
                    {agentStateWord(agent)}
                  </span>
                </div>
                <p className="connect-row-detail" title={agent.lastMethod ? `${detailLine} (${agent.lastMethod})` : detailLine}>
                  <span>{detailLine}</span>
                  {agent.lastMethod && <> · <code>{agent.lastMethod}</code></>}
                </p>
              </div>
              <div className="connect-row-end">
                {agent.lastAt && <time className="connect-row-time" dateTime={agent.lastAt}>{relativeTime(agent.lastAt, currentNow)}</time>}
                {agent.sessionId ? (
                  <button type="button" className="text-button connect-row-link" onClick={() => onOpenSession(agent.sessionId!)}>{t.open}</button>
                ) : onOpenFile && targetPath ? (
                  <button type="button" className="text-button connect-row-link" title={t.openFileInStudio(targetPath)} onClick={() => onOpenFile(targetPath)}>{t.file}</button>
                ) : null}
              </div>
            </li>;
          })}
        </ul>
      ) : (
        <p className="connect-empty-note">
          {t.noAgents}
        </p>
      )}

      {!linked && (
        <div className="connect-actions-row">
          <button
            type="button"
            className={'small-button' + (summary.activeCount === 0 ? ' primary' : '')}
            disabled={copyState === 'loading'}
            onClick={() => void copySetupPrompt()}
          >
            <Icon name={copyState === 'copied' ? 'check' : 'copy'} size={13} />
            {copyState === 'copied' ? t.copied : copyState === 'error' ? t.copyFailed : t.copyConnect}
          </button>
          <button type="button" className="text-button connect-manage-link" onClick={onOpenAgents}>{t.manageAgents}</button>
        </div>
      )}
    </section>

    {summary.operations.length > 0 && (
      <section className="context-section connect-section" aria-labelledby="external-ops-heading">
        <div className="connect-section-head">
          <h3 className="caption" id="external-ops-heading">{t.recentOps} <span className="connect-ops-count">{summary.operations.length}</span></h3>
          <button type="button" className="text-button connect-manage-link" onClick={onOpenGraph}>{t.openGraph}</button>
        </div>
        <ul className="connect-ops-feed" aria-label={t.agentOps}>
          {visibleOps.map(op => (
            <li key={op.cursor} className={'connect-op-item ' + op.outcome + (op.live ? ' live' : '')}>
              <span className="connect-op-mark" aria-hidden="true">
                <ProviderMark name={op.markName} size={15} />
              </span>
              <div className="connect-op-body">
                <span className="connect-op-title">
                  {onOpenFile && op.target?.path ? (
                    <button type="button" className="text-button connect-op-link" title={t.openFileInStudio(op.target.path)} onClick={() => onOpenFile(op.target!.path!)}>
                      <strong>{op.label}</strong>
                    </button>
                  ) : (
                    <strong>{op.label}</strong>
                  )}
                  {op.outcome === 'rejected' && op.errorKind && <em className="connect-op-err"> ({op.errorKind})</em>}
                </span>
                <span className="connect-op-sub">{op.agentName} · <code title={op.method}>{op.method}</code></span>
              </div>
              <time className="connect-op-time" dateTime={op.at}>{relativeTime(op.at, currentNow)}</time>
            </li>
          ))}
        </ul>
        {summary.operations.length > 6 && (
          <button type="button" className="text-button connect-ops-more" onClick={() => setShowAllOps(v => !v)}>
            {showAllOps ? t.fewer : t.showAll(summary.operations.length)}
          </button>
        )}
      </section>
    )}
  </>;
}
