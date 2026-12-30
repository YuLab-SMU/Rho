import { useEffect, useMemo, useState, type RefObject } from 'react';
import type { WorkspaceSnapshot } from '../src/browser.js';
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

export function useConnectSummary(
  snapshot: WorkspaceSnapshot | null,
  externalSessions: readonly ExternalSessionItem[] = [],
): ConnectSummary {
  const { t } = useLanguage();
  const [tick, setTick] = useState(() => Date.now());
  const summary = useMemo(
    () => buildConnectSummary({
      agents: snapshot?.agents ?? [],
      activity: snapshot?.activity?.entries ?? [],
      externalSessions,
      documents: snapshot?.documents ?? [],
      resources: snapshot?.resources ?? [],
      compositions: snapshot?.compositions ?? [],
      annotations: snapshot?.annotations ?? [],
      taskMap: snapshot?.taskMap ?? null,
      now: Date.now(),
      progressText: t,
      resolveBrand: brandOf,
      resolveName: agentDisplayName,
    }),
    [snapshot?.agents, snapshot?.activity?.entries, snapshot?.documents, snapshot?.resources, snapshot?.compositions, snapshot?.annotations, snapshot?.taskMap, externalSessions, tick, t],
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
    const listed = summary.badgeAgents.slice(0, 5).map(a => `${a.name} (${a.operating && a.detail || agentStateWord(a)})`).join(', ');
    const more = summary.badgeAgents.length > 5 ? t.moreAgents(summary.badgeAgents.length - 5) : '';
    parts.push(t.agentList(listed + more));
  }
  if (connectionNote) parts.push(connectionNote);
  return parts.join(' · ');
}

export function agentStateWord(agent: ConnectedExternalAgent): string {
  const { t } = getLanguage();
  if (agent.state === 'working') return t.workingState;
  if (agent.state === 'idle') return t.idleState;
  if (agent.state === 'connected') return t.connected;
  if (agent.state === 'authorized') return t.authorizedState;
  if (agent.state === 'unknown') return t.unknownState;
  return t.disconnectedState;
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
  const agents = phase === 'live' ? summary.badgeAgents.filter(a => a.online || a.operating || a.recentError) : [];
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
          : agents.length === 1 ? agents[0]!.name + (agents[0]!.activeConnections > 1 ? ' · ' + t.mcpConnections(agents[0]!.activeConnections) : '')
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
      ? (only.taskSummary || summary.headline?.text || only.detail || t.operatingNow)
      : only.recentError
        ? (only.detail || t.lastRefused)
        : only.where
          ? t.openedIn(only.where)
          : only.taskSummary || only.detail || agentStateWord(only);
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
          <span>{only.operating ? t.live : only.recentError ? t.refused : agentStateWord(only)}</span>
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
      : summary.onlineCount > 0
        ? t.connectedCount(summary.onlineCount)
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
          title={`${agent.name} · ${agentStateWord(agent)}`}
        >
          <ProviderMark name={agent.markName} size={15} />
        </span>
      ))}
      {overflow > 0 && <span className="connect-avatar-more md">+{overflow}</span>}
    </div>
  </button>;
}
