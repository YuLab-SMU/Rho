import { useEffect, useMemo, useRef, useState } from 'react';
import type { BrowserClient } from '../src/browser.js';
import type { KernelPlacesOutput, RhoOutput } from '../src/contracts/contract.generated.js';
import { uiLocale, uiText } from './i18n/messages.js';
import { Icon } from './icons.js';
import { AnchoredPopover } from './ui/index.js';

export type KernelPlace = KernelPlacesOutput['places'][number];
export type KernelPlacesUse = KernelPlacesOutput['use'];
export type EnvHealth = 'online' | 'offline' | 'unchecked';

export interface KernelEnvironmentsState {
  enabled: boolean;
  places: readonly KernelPlace[];
  use: KernelPlacesUse;
  canManage?: boolean;
  canCheck?: boolean;
  localBrowser?: boolean;
  refresh(): void;
}

type Turn = RhoOutput<'conversation.read'>['turns'][number];

const storageKey = (projectId: string, conversationId: string | null) =>
  `rho.conversation.env.v1:${projectId}:${conversationId ?? 'new'}`;

export function loadConversationEnv(projectId: string, conversationId: string | null): string | null {
  try {
    const raw = localStorage.getItem(storageKey(projectId, conversationId));
    return raw && /^[a-z][a-z0-9-]{0,31}$/.test(raw) ? raw : null;
  } catch {
    return null;
  }
}

export function saveConversationEnv(projectId: string, conversationId: string | null, placeId: string | null) {
  try {
    const key = storageKey(projectId, conversationId);
    if (!placeId) localStorage.removeItem(key);
    else localStorage.setItem(key, placeId);
  } catch { /* ignore storage errors */ }
}

export function envHeartbeatAt(place: KernelPlace): string | null {
  return place.lastHeartbeatAt ?? (place.check?.ok ? place.check.at : null);
}

export function envHealth(place: KernelPlace): EnvHealth {
  if (place.check) return place.check.ok ? 'online' : 'offline';
  return envHeartbeatAt(place) ? 'online' : 'unchecked';
}

export function formatHeartbeatAge(iso: string | null | undefined, nowMs: number): string {
  if (!iso) return uiText("No heartbeat");
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return uiText("No heartbeat");
  const diff = Math.max(0, nowMs - ms);
  if (diff < 45_000) return uiText("just now");
  const mins = Math.floor(diff / 60_000);
  if (mins < 60) return uiText("{0}m ago", mins);
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return uiText("{0}h ago", hrs);
  const days = Math.floor(hrs / 24);
  return uiText("{0}d ago", days);
}

function defaultBadgeFor(placeId: string, use: KernelPlacesUse): string | null {
  if (use.r === placeId && use.python === placeId) return uiText("Default");
  if (use.r === placeId) return uiText("R default");
  if (use.python === placeId) return uiText("Python default");
  return null;
}

export function defaultPlaceIdOf(use: KernelPlacesUse): string {
  if (use.r === use.python) return use.r;
  return use.python !== 'local' ? use.python : use.r;
}

const HOST_ERROR_RE = /ssh:|operation timed out|connection refused|connection closed|connection reset|could not resolve hostname|no route to host|unreachable|cannot reach|host key verification|hoploom|disconnected|not connected|lost connection/i;

export interface DetectedHostFailure {
  key: string;
  placeId: string;
  label: string;
  problem: string;
  lastHeartbeatAt: string | null;
  fromOfflinePlace: boolean;
  retryPrompt?: string;
}

export function detectHostFailure(
  selectedPlaceId: string,
  places: readonly KernelPlace[],
  lastTurn: Turn | undefined,
): DetectedHostFailure | null {
  const selectedPlace = selectedPlaceId !== 'local' ? places.find(p => p.placeId === selectedPlaceId) : undefined;
  if (selectedPlace && selectedPlace.check && !selectedPlace.check.ok) {
    return {
      key: `offline:${selectedPlace.placeId}:${selectedPlace.check.at}`,
      placeId: selectedPlace.placeId,
      label: selectedPlace.label || selectedPlace.placeId,
      problem: selectedPlace.check.problem || uiText("Cannot reach this host."),
      lastHeartbeatAt: envHeartbeatAt(selectedPlace),
      fromOfflinePlace: true,
      retryPrompt: lastTurn && lastTurn.state === 'failed' ? lastTurn.text : undefined,
    };
  }
  if (!lastTurn || lastTurn.state === 'running') return null;
  const turnEnv = lastTurn.uiContext?.executionEnvironment;
  const targetId = turnEnv?.placeId ?? selectedPlaceId;
  if (!targetId || targetId === 'local') return null;
  const failedKernelStep = [...lastTurn.steps].reverse().find(step => {
    const failed = Boolean((step as { failed?: boolean }).failed)
      || step.outcome === 'rejected'
      || step.outcome === 'unknown'
      || (typeof step.exitCode === 'number' && step.exitCode !== 0);
    if (step.kind === 'error') return Boolean(step.text && HOST_ERROR_RE.test(step.text));
    if (step.kind !== 'tool' || !failed) return false;
    return Boolean(
      (step.operation && /^kernel\.(run|start|place\.)/.test(step.operation))
      || HOST_ERROR_RE.test([step.output?.text, step.detail, step.title].filter(Boolean).join('\n')),
    );
  });
  const turnProblem = lastTurn.state === 'failed'
    ? (lastTurn.result?.message ?? lastTurn.problem ?? '')
    : '';
  const hasTurnHostError = Boolean(turnProblem && HOST_ERROR_RE.test(turnProblem));
  if (!failedKernelStep && !hasTurnHostError) return null;
  const place = places.find(p => p.placeId === targetId);
  const rawReason = (failedKernelStep?.kind === 'error' ? failedKernelStep.text : failedKernelStep?.output?.text)?.trim().split('\n').filter(Boolean).at(-1)
    || turnProblem
    || uiText("The remote execution host did not respond.");
  return {
    key: `turn:${lastTurn.id}:${targetId}`,
    placeId: targetId,
    label: place?.label || turnEnv?.label || targetId,
    problem: rawReason.slice(0, 220),
    lastHeartbeatAt: place ? envHeartbeatAt(place) : (turnEnv?.lastHeartbeatAt ?? null),
    fromOfflinePlace: Boolean(place?.check && !place.check.ok),
    retryPrompt: lastTurn.text,
  };
}

function useMinuteClock(active: boolean) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    setNowMs(Date.now());
    const id = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(id);
  }, [active]);
  return nowMs;
}

export function ConversationEnvPicker({
  client,
  projectId,
  environments,
  selectedPlaceId,
  isManualOverride,
  disabled,
  open,
  onOpenChange,
  onSelect,
  onOpenServers,
}: {
  client: BrowserClient;
  projectId: string;
  environments: KernelEnvironmentsState;
  selectedPlaceId: string;
  isManualOverride: boolean;
  disabled?: boolean;
  open: boolean;
  onOpenChange: (next: boolean) => void;
  onSelect: (placeId: string, manual: boolean) => void;
  onOpenServers?: () => void;
}) {
  const triggerRef = useRef<HTMLButtonElement>(null);
  const nowMs = useMinuteClock(open || environments.places.length > 0);
  const [checkingIds, setCheckingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [checkingAll, setCheckingAll] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [confirmRemoveId, setConfirmRemoveId] = useState<string | null>(null);
  const [error, setError] = useState('');

  useEffect(() => {
    if (!open) {
      setConfirmRemoveId(null);
      setError('');
    }
  }, [open]);

  const activePlace = useMemo(
    () => (selectedPlaceId !== 'local' ? environments.places.find(p => p.placeId === selectedPlaceId) : undefined),
    [environments.places, selectedPlaceId],
  );
  const activeHealth: EnvHealth = activePlace ? envHealth(activePlace) : 'online';
  const activeLabel = activePlace ? (activePlace.label || activePlace.placeId) : uiText("This machine");
  const chipLabel = activePlace ? activeLabel : uiText("Local");
  const activeHeartbeat = activePlace ? envHeartbeatAt(activePlace) : null;
  const activeTooltip = activePlace
    ? `${activeLabel} (${activePlace.destination}) · ${activeHealth === 'online' ? uiText("Online") : activeHealth === 'offline' ? uiText("Offline") : uiText("Not checked")}${activeHeartbeat ? ` · ${uiText("Last heartbeat")}: ${new Date(activeHeartbeat).toLocaleString(uiLocale())}` : ''}`
    : uiText("Execution environment: This machine (Online)");

  async function checkOne(placeId: string) {
    setError('');
    setCheckingIds(prev => new Set([...prev, placeId]));
    try {
      await client.call('kernel.place.check', { projectId, placeId });
      environments.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("Could not check this environment."));
    } finally {
      setCheckingIds(prev => {
        const next = new Set(prev);
        next.delete(placeId);
        return next;
      });
    }
  }

  async function checkAll() {
    if (!environments.places.length || checkingAll) return;
    setError('');
    setCheckingAll(true);
    const ids = environments.places.map(p => p.placeId);
    setCheckingIds(new Set(ids));
    try {
      await Promise.allSettled(ids.map(placeId => client.call('kernel.place.check', { projectId, placeId })));
      environments.refresh();
    } finally {
      setCheckingAll(false);
      setCheckingIds(new Set());
    }
  }

  async function setDefault(placeId: string) {
    setError('');
    setBusyAction(`default:${placeId}`);
    try {
      await client.call('kernel.place.set', { projectId, use: { r: placeId, python: placeId } });
      environments.refresh();
      // If user sets default while currently matching project default, keep following default cleanly.
      onSelect(placeId, false);
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("Could not update the default environment."));
    } finally {
      setBusyAction(null);
    }
  }

  async function removePlace(placeId: string) {
    setError('');
    setBusyAction(`remove:${placeId}`);
    try {
      await client.call('kernel.place.set', { projectId, remove: placeId, force: true });
      setConfirmRemoveId(null);
      if (selectedPlaceId === placeId) onSelect('local', false);
      environments.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : uiText("Could not remove this environment."));
    } finally {
      setBusyAction(null);
    }
  }

  const localDefaultBadge = defaultBadgeFor('local', environments.use);
  const localIsBothDefault = environments.use.r === 'local' && environments.use.python === 'local';

  return <>
    <button
      ref={triggerRef}
      type="button"
      className={'composer-env-btn is-' + activeHealth + (open ? ' is-open' : '') + (isManualOverride ? ' is-manual' : '')}
      disabled={disabled}
      aria-haspopup="dialog"
      aria-expanded={open}
      aria-label={uiText("Execution environment: {0}", activeLabel)}
      title={activeTooltip}
      onClick={() => onOpenChange(!open)}
    >
      <span className={'composer-env-dot is-' + activeHealth} aria-hidden="true" />
      <Icon name={activePlace ? 'server' : 'monitor'} size={13} />
      <span className="composer-env-label">{chipLabel}</span>
      {activeHealth === 'offline' && <span className="composer-env-offline-tag">{uiText("Offline")}</span>}
      <span className="composer-env-chev" aria-hidden="true"><Icon name="chevron" size={10} /></span>
    </button>
    <AnchoredPopover
      open={open}
      anchor={triggerRef.current}
      placement="top-start"
      sideOffset={8}
      maxHeightCap={460}
      role="dialog"
      label={uiText("Switch execution environment")}
      className="env-pop"
      onClose={refocus => {
        onOpenChange(false);
        if (refocus) triggerRef.current?.focus({ preventScroll: true });
      }}
    >
      <div className="env-pop-head">
        <div className="env-pop-title">
          <strong>{uiText("Execution environment")}</strong>
          <span>{uiText("Choose where this conversation runs code")}</span>
        </div>
        {environments.places.length > 0 && environments.canCheck && (
          <button
            type="button"
            className="env-pop-head-btn"
            disabled={checkingAll}
            onClick={() => void checkAll()}
            title={uiText("Check reachability of all registered environments")}
          >
            <Icon name="refresh" size={12} />
            <span>{checkingAll ? uiText("Checking…") : uiText("Check all")}</span>
          </button>
        )}
      </div>
      {error && <p className="env-pop-error" role="alert">{error}</p>}
      <div className="env-pop-list" role="listbox" aria-label={uiText("Registered environments")}>
        {/* Local machine is always registered and available */}
        <div className={'env-pop-item' + (selectedPlaceId === 'local' ? ' is-selected' : '')}>
          <button
            type="button"
            role="option"
            aria-selected={selectedPlaceId === 'local'}
            className="env-pop-main"
            onClick={() => {
              const matchesDefault = environments.use.r === 'local' && environments.use.python === 'local';
              onSelect('local', !matchesDefault);
              onOpenChange(false);
              triggerRef.current?.focus({ preventScroll: true });
            }}
          >
            <span className="env-pop-icon"><Icon name="monitor" size={14} /></span>
            <span className="env-pop-copy">
              <span className="env-pop-name-row">
                <strong>{uiText("This machine")}</strong>
                {localDefaultBadge && <span className="env-badge is-default">{localDefaultBadge}</span>}
                <span className="env-badge is-online">
                  <span className="env-badge-dot" aria-hidden="true" />
                  {uiText("Online")}
                </span>
              </span>
              <span className="env-pop-meta">{uiText("Local R & Python · Always reachable")}</span>
            </span>
            {selectedPlaceId === 'local' && <span className="env-pop-check" aria-hidden="true"><Icon name="check" size={14} /></span>}
          </button>
          {environments.canManage && !localIsBothDefault && (
            <div className="env-pop-actions">
              <button
                type="button"
                className="env-pop-act"
                disabled={busyAction !== null}
                onClick={() => void setDefault('local')}
              >
                {busyAction === 'default:local' ? uiText("Saving…") : uiText("Set as default")}
              </button>
            </div>
          )}
        </div>

        {/* Registered remote environments */}
        {environments.places.map(place => {
          const health = envHealth(place);
          const hb = envHeartbeatAt(place);
          const hbText = formatHeartbeatAge(hb, nowMs);
          const badge = defaultBadgeFor(place.placeId, environments.use);
          const isBothDefault = environments.use.r === place.placeId && environments.use.python === place.placeId;
          const isSelected = selectedPlaceId === place.placeId;
          const checking = checkingIds.has(place.placeId);
          const confirmingRemove = confirmRemoveId === place.placeId;
          const statusLabel = health === 'online' ? uiText("Online") : health === 'offline' ? uiText("Offline") : uiText("Not checked");

          return <div key={place.placeId} className={'env-pop-item is-' + health + (isSelected ? ' is-selected' : '')}>
            <button
              type="button"
              role="option"
              aria-selected={isSelected}
              className="env-pop-main"
              onClick={() => {
                onSelect(place.placeId, true);
                onOpenChange(false);
                triggerRef.current?.focus({ preventScroll: true });
              }}
            >
              <span className="env-pop-icon"><Icon name="server" size={14} /></span>
              <span className="env-pop-copy">
                <span className="env-pop-name-row">
                  <strong>{place.label || place.placeId}</strong>
                  {badge && <span className="env-badge is-default">{badge}</span>}
                  {place.slurm && <span className="env-badge is-neutral">Slurm</span>}
                  <span className={'env-badge is-' + health}>
                    <span className="env-badge-dot" aria-hidden="true" />
                    {statusLabel}
                  </span>
                </span>
                <span className="env-pop-meta">
                  <span className="env-pop-dest" title={`${place.destination}:${place.folder}`}>
                    {place.destination} · {place.folder}
                  </span>
                  <span className="env-pop-hb" title={hb ? `${uiText("Last heartbeat")}: ${new Date(hb).toLocaleString(uiLocale())}` : uiText("No heartbeat recorded yet")}>
                    <Icon name="clock" size={10} />
                    <span>{hbText}</span>
                  </span>
                </span>
                {health === 'offline' && place.check?.problem && (
                  <span className="env-pop-problem" title={place.check.problem}>{place.check.problem}</span>
                )}
              </span>
              {isSelected && <span className="env-pop-check" aria-hidden="true"><Icon name="check" size={14} /></span>}
            </button>
            <div className="env-pop-actions">
              {environments.canCheck && (
                <button
                  type="button"
                  className="env-pop-act"
                  disabled={checking || busyAction !== null}
                  onClick={() => void checkOne(place.placeId)}
                >
                  {checking ? uiText("Checking…") : uiText("Check")}
                </button>
              )}
              {environments.canManage && !isBothDefault && (
                <button
                  type="button"
                  className="env-pop-act"
                  disabled={busyAction !== null}
                  onClick={() => void setDefault(place.placeId)}
                >
                  {busyAction === `default:${place.placeId}` ? uiText("Saving…") : uiText("Set as default")}
                </button>
              )}
              {environments.canManage && environments.localBrowser && (
                confirmingRemove ? (
                  <span className="env-pop-confirm">
                    <button
                      type="button"
                      className="env-pop-act is-danger"
                      disabled={busyAction !== null}
                      onClick={() => void removePlace(place.placeId)}
                    >
                      {busyAction === `remove:${place.placeId}` ? uiText("Removing…") : uiText("Confirm remove")}
                    </button>
                    <button
                      type="button"
                      className="env-pop-act"
                      disabled={busyAction !== null}
                      onClick={() => setConfirmRemoveId(null)}
                    >
                      {uiText("Cancel")}
                    </button>
                  </span>
                ) : (
                  <button
                    type="button"
                    className={'env-pop-act' + (health === 'offline' ? ' is-danger' : '')}
                    disabled={busyAction !== null}
                    onClick={() => setConfirmRemoveId(place.placeId)}
                  >
                    {uiText("Remove")}
                  </button>
                )
              )}
            </div>
          </div>;
        })}
      </div>
      <div className="env-pop-foot">
        <span className="env-pop-hint">
          {environments.places.length === 0
            ? uiText("Add remote SSH or Hoploom servers in Servers.")
            : uiText("Switches execution target for this conversation.")}
        </span>
        {onOpenServers && (
          <button
            type="button"
            className="env-pop-manage"
            onClick={() => {
              onOpenChange(false);
              onOpenServers();
            }}
          >
            <span>{uiText("Manage environments")}</span>
            <Icon name="arrow-up-right" size={12} />
          </button>
        )}
      </div>
    </AnchoredPopover>
  </>;
}

export function EnvFailureBanner({
  client,
  projectId,
  failure,
  environments,
  onSwitchHost,
  onOpenPicker,
  onRetryPrompt,
  onDismiss,
}: {
  client: BrowserClient;
  projectId: string;
  failure: DetectedHostFailure;
  environments: KernelEnvironmentsState;
  onSwitchHost: (placeId: string, manual: boolean) => void;
  onOpenPicker: () => void;
  onRetryPrompt?: (prompt: string) => void;
  onDismiss?: () => void;
}) {
  const [checking, setChecking] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [notice, setNotice] = useState('');
  const nowMs = useMinuteClock(true);

  const healthyAlternatives = useMemo(
    () => environments.places
      .filter(p => p.placeId !== failure.placeId && envHealth(p) !== 'offline')
      .slice(0, 1),
    [environments.places, failure.placeId],
  );
  const registeredPlace = useMemo(
    () => environments.places.find(p => p.placeId === failure.placeId),
    [environments.places, failure.placeId],
  );

  async function retryCheck() {
    if (!registeredPlace || checking) return;
    setChecking(true);
    setNotice('');
    try {
      const res = await client.call('kernel.place.check', { projectId, placeId: failure.placeId });
      environments.refresh();
      if (res.check.ok) setNotice(uiText("{0} is back online.", failure.label));
    } catch (err) {
      setNotice(err instanceof Error ? err.message : uiText("Could not check this host."));
    } finally {
      setChecking(false);
    }
  }

  async function removeStale() {
    if (!registeredPlace || removing) return;
    setRemoving(true);
    setNotice('');
    try {
      await client.call('kernel.place.set', { projectId, remove: failure.placeId, force: true });
      onSwitchHost('local', false);
      environments.refresh();
    } catch (err) {
      setNotice(err instanceof Error ? err.message : uiText("Could not remove this environment."));
    } finally {
      setRemoving(false);
    }
  }

  return <div className="conv-env-recovery" role="alert">
    <div className="conv-env-recovery-head">
      <span className="conv-env-recovery-icon" aria-hidden="true"><Icon name="offline" size={14} /></span>
      <div className="conv-env-recovery-text">
        <strong>{uiText("Host connection failed: {0}", failure.label)}</strong>
        <span className="conv-env-recovery-detail">
          {failure.problem}
          {failure.lastHeartbeatAt && (
            <> · {uiText("Last online {0}", formatHeartbeatAge(failure.lastHeartbeatAt, nowMs))}</>
          )}
        </span>
        {notice && <span className="conv-env-recovery-notice">{notice}</span>}
      </div>
      {onDismiss && !failure.fromOfflinePlace && (
        <button type="button" className="icon-button conv-env-recovery-close" aria-label={uiText("Dismiss host warning")} onClick={onDismiss}>
          <Icon name="close" size={12} />
        </button>
      )}
    </div>
    <div className="conv-env-recovery-actions">
      <button
        type="button"
        className="conv-env-act is-primary"
        onClick={() => {
          onSwitchHost('local', true);
          if (failure.retryPrompt && onRetryPrompt) onRetryPrompt(failure.retryPrompt);
        }}
      >
        <Icon name="monitor" size={12} />
        <span>{uiText("Switch to This machine")}</span>
      </button>
      {healthyAlternatives.map(alt => (
        <button
          key={alt.placeId}
          type="button"
          className="conv-env-act"
          onClick={() => {
            onSwitchHost(alt.placeId, true);
            if (failure.retryPrompt && onRetryPrompt) onRetryPrompt(failure.retryPrompt);
          }}
        >
          <Icon name="server" size={12} />
          <span>{uiText("Switch to {0}", alt.label || alt.placeId)}</span>
        </button>
      ))}
      <button type="button" className="conv-env-act" onClick={onOpenPicker}>
        <span>{uiText("Choose another host…")}</span>
      </button>
      {registeredPlace && environments.canCheck && (
        <button type="button" className="conv-env-act" disabled={checking} onClick={() => void retryCheck()}>
          <Icon name="refresh" size={12} />
          <span>{checking ? uiText("Checking…") : uiText("Retry check")}</span>
        </button>
      )}
      {registeredPlace && failure.fromOfflinePlace && environments.canManage && environments.localBrowser && (
        <button type="button" className="conv-env-act is-danger" disabled={removing} onClick={() => void removeStale()}>
          <Icon name="trash" size={12} />
          <span>{removing ? uiText("Removing…") : uiText("Remove unreachable host")}</span>
        </button>
      )}
    </div>
  </div>;
}
