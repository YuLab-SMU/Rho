import { useEffect, useState } from 'react';
import type { BrowserClient, BrowserRuntimeInfo, WorkspaceSnapshot } from '../src/browser.js';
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
  working: 'operating',
  idle: 'verified',
  connected: 'verified',
  authorized: 'muted',
  unknown: 'warn',
  disconnected: 'ended',
};

function transportLabel(transport: ConnectedExternalAgent['transport']): string | null {
  if (transport === 'mcp-stdio') return 'MCP';
  if (transport === 'cli-oneshot') return 'CLI';
  if (transport === 'native') return 'Native';
  return null;
}

export function ExternalAgentsSection({
  client,
  snapshot,
  summary,
  linked,
  onOpenSession,
  onOpenWorkspace,
  onOpenFile,
  onOpenAgents,
  onOpenGraph,
}: {
  client: BrowserClient;
  snapshot: WorkspaceSnapshot;
  summary: ConnectSummary;
  linked: boolean;
  onOpenSession: (sessionId: string) => void;
  onOpenWorkspace?: (compositionId: string) => void;
  onOpenFile?: (path: string) => void;
  onOpenAgents: () => void;
  onOpenGraph: () => void;
}) {
  const { t } = useLanguage();
  const [now] = useState(() => Date.now());
  const [showAllOps, setShowAllOps] = useState(false);
  const [showTechnical, setShowTechnical] = useState(false);
  const [copyState, setCopyState] = useState<'idle' | 'loading' | 'copied' | 'error'>('idle');
  const [runtime, setRuntime] = useState<BrowserRuntimeInfo | null>(null);
  const currentNow = Math.max(now, Date.now());

  useEffect(() => {
    setCopyState('idle');
    setShowAllOps(false);
    setShowTechnical(false);
  }, [snapshot.project.id]);

  useEffect(() => {
    if (linked) return;
    let live = true;
    const controller = new AbortController();
    client.runtimeInfo(controller.signal).then(
      info => { if (live) setRuntime(info); },
      () => {},
    );
    return () => { live = false; controller.abort(); };
  }, [client, linked]);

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

  const substantiveOps = summary.operations.filter(op => !op.technical);
  const technicalOps = summary.operations.filter(op => op.technical);
  const activeOps = showTechnical || substantiveOps.length === 0 ? summary.operations : substantiveOps;
  const visibleOps = showAllOps ? activeOps : activeOps.slice(0, 6);
  const pillText = summary.operatingCount > 0
    ? t.operatingCount(summary.operatingCount)
    : summary.onlineCount > 0
      ? t.connectedCount(summary.onlineCount)
      : t.none;
  const pillTone = summary.operatingCount > 0 ? 'operating' : summary.rejectedCount > 0 ? 'warn' : summary.onlineCount > 0 ? 'verified' : 'muted';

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
            const tone = agent.recentError && !agent.operating ? 'warn' : STATE_TONE[agent.state];
            const subParts: string[] = [];
            if (agent.taskSummary) subParts.push(agent.taskSummary);
            if (agent.detail && agent.detail !== agent.taskSummary) subParts.push(agent.detail);
            else if (!subParts.length && agent.sessionTitle) subParts.push(agent.sessionTitle);
            if (agent.windowCount > 1) subParts.push(t.mcpConnections(agent.windowCount));
            const detailLine = subParts.join(' · ') || agentStateWord(agent);
            const targetPath = agent.lastTarget?.path;
            const via = transportLabel(agent.transport);
            return <li key={agent.key} className={'connect-agent-row state-' + agent.state}>
              <span className={'connect-row-icon state-' + agent.state}>
                <ProviderMark name={agent.markName} size={18} />
              </span>
              <div className="connect-row-body">
                <div className="connect-row-top">
                  <strong>{agent.name}</strong>
                  {via && <span className="connect-row-via">{via}</span>}
                  <span className={'connect-row-status ' + tone}>
                    {agent.operating ? <span className="pulse-dot" aria-hidden="true" /> : <span className="status-dot" aria-hidden="true" />}
                    {agentStateWord(agent)}
                  </span>
                </div>
                <p className="connect-row-detail" title={agent.lastMethod ? `${detailLine} (${agent.lastMethod})` : detailLine}>
                  <span>{detailLine}</span>
                  {agent.recentError && <> · <em className="connect-op-err">{agent.recentError.errorKind || t.refused}</em></>}
                </p>
              </div>
              <div className="connect-row-end">
                {agent.lastAt && <time className="connect-row-time" dateTime={agent.lastAt}>{relativeTime(agent.lastAt, currentNow)}</time>}
                {agent.activeWorkspaceId && onOpenWorkspace ? (
                  <button type="button" className="text-button connect-row-link" onClick={() => onOpenWorkspace(agent.activeWorkspaceId!)}>{t.workspace}</button>
                ) : agent.sessionId ? (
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
            className={'small-button' + (summary.onlineCount === 0 ? ' primary' : '')}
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
          <h3 className="caption" id="external-ops-heading">{t.recentOps} <span className="connect-ops-count">{activeOps.length}</span></h3>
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
                  ) : op.target?.compositionId && onOpenWorkspace ? (
                    <button type="button" className="text-button connect-op-link" onClick={() => onOpenWorkspace(op.target!.compositionId!)}>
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
        <div className="connect-ops-controls">
          {activeOps.length > 6 && (
            <button type="button" className="text-button connect-ops-more" onClick={() => setShowAllOps(v => !v)}>
              {showAllOps ? t.fewer : t.showAll(activeOps.length)}
            </button>
          )}
          {technicalOps.length > 0 && substantiveOps.length > 0 && (
            <button type="button" className="text-button connect-ops-more" onClick={() => setShowTechnical(v => !v)}>
              {showTechnical ? t.hideTechnical : t.showTechnical(technicalOps.length)}
            </button>
          )}
        </div>
      </section>
    )}

    {runtime && (
      <section className="context-section connect-section connect-runtime-strip" aria-label={t.runtimeLabel}>
        <div className="connect-runtime-line">
          <span>{t.runtimeLabel}</span>
          <code>v{runtime.version} · {runtime.origin}{runtime.gitCommit ? ` · ${runtime.gitCommit.slice(0, 7)}` : ''}</code>
        </div>
        <div className="connect-runtime-sub">
          <code>build {runtime.buildId.slice(0, 8)} · PID {runtime.pid}</code>
          {(runtime.staleBuild || runtime.originMismatch) && (
            <span className="connect-op-err">{runtime.originMismatch ? 'origin mismatch' : 'stale build'}</span>
          )}
        </div>
      </section>
    )}
  </>;
}
