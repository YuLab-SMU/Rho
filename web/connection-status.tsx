import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { BrowserClient, WorkspaceSnapshot } from '../src/browser.js';
import {
  buildConnectSummary,
  type ConnectedExternalAgent,
  type ConnectSummary,
  type ExternalSessionItem,
} from '../src/connection-activity.js';
import { agentDisplayName, brandOf, ProviderMark } from './brand-marks.js';
import { getLanguage, useLanguage } from './i18n/index.js';
import { Icon } from './icons.js';
import { visibleInterval } from './visible-interval.js';

export type ConnectionPhase = 'connecting' | 'live' | 'offline';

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

export function useConnectSummary(
  snapshot: WorkspaceSnapshot | null,
  externalSessions: readonly ExternalSessionItem[] = [],
): ConnectSummary {
  const [tick, setTick] = useState(() => Date.now());
  const summary = useMemo(
    () => buildConnectSummary({
      agents: snapshot?.agents ?? [],
      activity: snapshot?.activity?.entries ?? [],
      externalSessions,
      documents: snapshot?.documents ?? [],
      resources: snapshot?.resources ?? [],
      now: tick,
      resolveBrand: brandOf,
      resolveName: agentDisplayName,
    }),
    [snapshot?.agents, snapshot?.activity?.entries, snapshot?.documents, snapshot?.resources, externalSessions, tick],
  );
  useEffect(() => {
    if (summary.nextDecayAt === null) return;
    const wait = Math.max(1000, summary.nextDecayAt - Date.now() + 250);
    const timer = setTimeout(() => setTick(Date.now()), Math.min(wait, 60_000));
    return () => clearTimeout(timer);
  }, [summary.nextDecayAt]);
  useEffect(() => {
    if (!summary.activeCount && !summary.operations.length) return;
    return visibleInterval(() => setTick(Date.now()), 15_000);
  }, [summary.activeCount, summary.operations.length]);
  return summary;
}

function triggerTooltip(phase: ConnectionPhase, connectionNote: string, summary: ConnectSummary): string {
  const { t } = getLanguage();
  const parts: string[] = [phase === 'live' ? t.connected : phase === 'offline' ? t.unreachable : t.connecting];
  if (summary.badgeAgents.length > 0) {
    const listed = summary.badgeAgents.slice(0, 5).map(a => `${a.name} (${a.operating && a.detail || stateWord(a)})`).join(', ');
    const more = summary.badgeAgents.length > 5 ? t.moreAgents(summary.badgeAgents.length - 5) : '';
    parts.push(t.agentList(listed + more));
  }
  if (connectionNote) parts.push(connectionNote);
  return parts.join(' · ');
}

function stateWord(agent: ConnectedExternalAgent): string {
  const { t } = getLanguage();
  if (agent.state === 'operating') return t.operating;
  if (agent.state === 'rejected') return t.refused;
  if (agent.state === 'open') return t.openState;
  if (agent.state === 'connected') return t.connected;
  if (agent.state === 'waiting') return t.waitingState;
  return t.ended;
}

/**
 * Unified Connection & External Agents trigger:
 * - Quiet state (0 external Agents): clean single-line `Connected` + signal icon.
 * - Single Agent: crisp card with Agent logo, live/idle badge, and full-width latest action.
 * - Multi-Agent (2+): clean 2-row card with live count on Row 1 and spacious per-Agent icon strip on Row 2.
 * - Compact topbar pill (when sidebar is hidden): sleek single-line icon stack + status.
 */
export function ConnectTrigger({
  phase,
  connectionNote,
  summary,
  open,
  onToggle,
  buttonRef,
  compact = false,
}: {
  phase: ConnectionPhase;
  connectionNote: string;
  summary: ConnectSummary;
  open: boolean;
  onToggle: () => void;
  buttonRef?: RefObject<HTMLButtonElement | null>;
  compact?: boolean;
}) {
  const { t } = useLanguage();
  const tooltip = triggerTooltip(phase, connectionNote, summary);
  const agents = phase === 'live' ? summary.badgeAgents : [];
  const operating = summary.operatingCount > 0;
  const warned = !operating && summary.rejectedCount > 0;
  const tone = phase !== 'live' ? phase : operating ? 'operating' : warned ? 'warn' : 'live';

  // Compact topbar pill (shown when left sidebar is collapsed).
  if (compact) {
    const shown = agents.slice(0, 3);
    const overflow = agents.length - shown.length;
    const label = phase === 'offline' ? t.offline
      : phase === 'connecting' ? t.connecting
        : agents.length === 0 ? t.connected
          : agents.length === 1 ? agents[0]!.name
            : operating ? t.activeCount(summary.operatingCount) : t.agentCount(agents.length);
    return <button
      ref={buttonRef}
      type="button"
      className={'connect-trigger compact ' + tone + (agents.length > 0 ? ' has-agents' : '') + (open ? ' open' : '')}
      aria-label={t.access}
      aria-expanded={open}
      title={tooltip}
      onClick={onToggle}
    >
      {shown.length > 0 ? (
        <span className={'connect-mini-stack' + (shown.length > 1 ? ' multi' : '')} aria-hidden="true">
          {shown.map((a, idx) => (
            <span key={a.key} className={'connect-avatar sm state-' + a.state} style={{ zIndex: shown.length - idx }}>
              <ProviderMark name={a.markName} size={13} />
            </span>
          ))}
          {overflow > 0 && <span className="connect-avatar-more sm">+{overflow}</span>}
        </span>
      ) : (
        <span className={'connect-signal-icon ' + phase} aria-hidden="true">
          <Icon name={phase === 'offline' ? 'offline' : phase === 'connecting' ? 'refresh' : 'signal'} size={14} />
        </span>
      )}
      <span className="connect-compact-meta">
        {tone === 'operating' ? <span className="pulse-dot" aria-hidden="true" /> : <span className={'status-dot ' + tone} aria-hidden="true" />}
        <span className="connect-compact-label">{label}</span>
      </span>
    </button>;
  }

  // Sidebar footer — quiet 0-Agent row (or offline/connecting).
  if (agents.length === 0) {
    return <button
      ref={buttonRef}
      type="button"
      className={'connect-trigger quiet ' + tone + (open ? ' open' : '')}
      aria-label={t.access}
      aria-expanded={open}
      title={tooltip}
      onClick={onToggle}
    >
      <span className="connect-quiet-lead">
        <span className={'status-dot ' + tone} aria-hidden="true" />
        <span>{phase === 'offline' ? t.offline : phase === 'connecting' ? t.connecting : t.connected}</span>
      </span>
      <span className={'connect-signal-icon ' + phase} aria-hidden="true">
        <Icon name={phase === 'offline' ? 'offline' : phase === 'connecting' ? 'refresh' : 'signal'} size={15} />
      </span>
    </button>;
  }

  // Sidebar footer — single external Agent card.
  if (agents.length === 1) {
    const only = agents[0]!;
    const extraCount = only.windowCount + only.sessionCount;
    const subline = only.operating
      ? (summary.headline?.text || only.detail || t.operatingNow)
      : only.state === 'rejected'
        ? (only.detail || t.lastRefused)
        : only.state === 'open'
          ? (only.where ? t.openedIn(only.where) : t.openState)
          : only.detail || t.connected;
    return <button
      ref={buttonRef}
      type="button"
      className={'connect-trigger card single ' + tone + (open ? ' open' : '')}
      aria-label={t.access}
      aria-expanded={open}
      title={tooltip}
      onClick={onToggle}
    >
      <div className="connect-card-head">
        <span className={'connect-avatar md state-' + only.state} aria-hidden="true">
          <ProviderMark name={only.markName} size={15} />
        </span>
        <span className="connect-card-name">
          <strong>{only.name}</strong>
          {extraCount > 1 && <small>×{extraCount}</small>}
        </span>
        <span className={'connect-card-pill ' + tone}>
          {only.operating ? <span className="pulse-dot" aria-hidden="true" /> : <span className={'status-dot ' + tone} aria-hidden="true" />}
          <span>{only.operating ? t.live : stateWord(only)}</span>
        </span>
      </div>
      <div className="connect-card-sub">{subline}</div>
    </button>;
  }

  // Sidebar footer — multi-Agent card: clean status header on Row 1 + spacious per-Agent icon strip on Row 2.
  const shown = agents.slice(0, 5);
  const overflow = agents.length - shown.length;
  const statusHeadline = operating
    ? t.operatingCount(summary.operatingCount)
    : warned
      ? t.refusedCount(summary.rejectedCount)
      : t.connected;
  return <button
    ref={buttonRef}
    type="button"
    className={'connect-trigger card multi ' + tone + (open ? ' open' : '')}
    aria-label={t.access}
    aria-expanded={open}
    title={tooltip}
    onClick={onToggle}
  >
    <div className="connect-card-head">
      <span className="connect-card-status">
        {operating ? <span className="pulse-dot" aria-hidden="true" /> : <span className={'status-dot ' + tone} aria-hidden="true" />}
        <strong>{statusHeadline}</strong>
      </span>
      <span className="connect-card-count">{t.agentCount(agents.length)}</span>
    </div>
    <div className="connect-icon-strip" aria-hidden="true">
      {shown.map(agent => (
        <span
          key={agent.key}
          className={'connect-avatar md state-' + agent.state}
          title={`${agent.name} · ${stateWord(agent)}`}
        >
          <ProviderMark name={agent.markName} size={15} />
        </span>
      ))}
      {overflow > 0 && <span className="connect-avatar-more md">+{overflow}</span>}
    </div>
  </button>;
}

const STATE_TONE: Record<ConnectedExternalAgent['state'], string> = {
  operating: 'operating',
  rejected: 'warn',
  open: 'verified',
  connected: 'verified',
  waiting: 'muted',
  ended: 'ended',
};

/**
 * Enriched, low-clutter External Agents & Recent Operations sections inside the
 * Connection & access drawer: flat hairline rows, zero nested card boxes, and one-click connect.
 */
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
                    {stateWord(agent)}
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
