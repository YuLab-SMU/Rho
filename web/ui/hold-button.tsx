import { uiText } from '../i18n/messages.js';
import { useCallback, useEffect, useRef, useState, type ButtonHTMLAttributes, type CSSProperties, type KeyboardEvent, type PointerEvent, type ReactNode } from 'react';

export interface HoldButtonProps extends Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'onClick'> {
  /** Fired once the person holds for the full duration. Releasing early cancels cleanly. */
  onConfirm: () => void;
  /** Required hold time in ms (default 650ms: deliberate enough to prevent misclicks, fast enough to feel crisp). */
  durationMs?: number;
  /** Optional text shown while holding (keeps button width locked to the wider label). */
  holdHint?: string;
  /** Shows a width-locked spinner after confirmation while the async action finishes. */
  loading?: boolean;
  loadingLabel?: string;
  children: ReactNode;
}

/**
 * Tactile long-press confirmation button for destructive or disruptive actions.
 * - Press & hold (pointer or Space/Enter) sweeps a smooth progress fill across the button.
 * - Releasing early drains the bar and gives a subtle spring cancel feedback.
 * - Reaching 100% triggers onConfirm once.
 */
export function HoldButton({
  onConfirm,
  durationMs = 650,
  holdHint,
  loading = false,
  loadingLabel,
  disabled = false,
  className,
  title,
  children,
  style,
  type = 'button',
  ...rest
}: HoldButtonProps) {
  const [holding, setHolding] = useState(false);
  const [progress, setProgress] = useState(0);
  const [aborted, setAborted] = useState(false);
  const rafRef = useRef<number>(0);
  const startRef = useRef<number>(0);
  const activeRef = useRef(false);
  const confirmedRef = useRef(false);
  const abortTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const onConfirmRef = useRef(onConfirm);
  onConfirmRef.current = onConfirm;

  const stop = useCallback((cancelled: boolean) => {
    if (rafRef.current) {
      cancelAnimationFrame(rafRef.current);
      rafRef.current = 0;
    }
    const wasActive = activeRef.current;
    activeRef.current = false;
    setHolding(false);
    setProgress(0);
    if (cancelled && wasActive && !confirmedRef.current) {
      setAborted(true);
      clearTimeout(abortTimerRef.current);
      abortTimerRef.current = setTimeout(() => setAborted(false), 320);
    }
  }, []);

  useEffect(() => () => {
    if (rafRef.current) cancelAnimationFrame(rafRef.current);
    clearTimeout(abortTimerRef.current);
  }, []);

  const begin = useCallback(() => {
    if (disabled || loading || activeRef.current) return;
    clearTimeout(abortTimerRef.current);
    setAborted(false);
    activeRef.current = true;
    confirmedRef.current = false;
    setHolding(true);
    startRef.current = performance.now();

    const tick = (now: number) => {
      if (!activeRef.current) return;
      const ratio = Math.min(1, (now - startRef.current) / Math.max(120, durationMs));
      setProgress(ratio);
      if (ratio >= 1) {
        confirmedRef.current = true;
        activeRef.current = false;
        rafRef.current = 0;
        setHolding(false);
        setProgress(0);
        onConfirmRef.current();
        return;
      }
      rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
  }, [disabled, loading, durationMs]);

  function onPointerDown(event: PointerEvent<HTMLButtonElement>) {
    if (event.button !== 0 || disabled || loading) return;
    event.currentTarget.setPointerCapture?.(event.pointerId);
    begin();
  }

  function onPointerUp(event: PointerEvent<HTMLButtonElement>) {
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
      event.currentTarget.releasePointerCapture(event.pointerId);
    }
    if (activeRef.current) stop(true);
  }

  function onKeyDown(event: KeyboardEvent<HTMLButtonElement>) {
    if ((event.key === ' ' || event.key === 'Enter') && !event.repeat) {
      event.preventDefault();
      begin();
    } else if (event.key === 'Escape' && activeRef.current) {
      event.preventDefault();
      stop(true);
    }
  }

  function onKeyUp(event: KeyboardEvent<HTMLButtonElement>) {
    if (event.key === ' ' || event.key === 'Enter') {
      event.preventDefault();
      if (activeRef.current) stop(true);
    }
  }

  const effectiveTitle = title ?? uiText("Press and hold ({0}s) to confirm", Math.round(durationMs / 100) / 10);

  return (
    <button
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      title={effectiveTitle}
      data-holding={holding ? 'true' : undefined}
      data-aborted={aborted ? 'true' : undefined}
      data-loading={loading ? 'true' : undefined}
      className={
        'rho-hold-btn rho-action-btn' +
        (holding ? ' is-holding' : '') +
        (aborted ? ' is-aborted' : '') +
        (loading ? ' is-loading' : '') +
        (className ? ' ' + className : '')
      }
      style={{ '--hold-progress': String(progress), ...style } as CSSProperties}
      onPointerDown={onPointerDown}
      onPointerUp={onPointerUp}
      onPointerCancel={() => stop(true)}
      onLostPointerCapture={() => { if (activeRef.current) stop(true); }}
      onBlur={() => { if (activeRef.current) stop(true); }}
      onKeyDown={onKeyDown}
      onKeyUp={onKeyUp}
      {...rest}
    >
      <span className="rho-hold-fill" aria-hidden="true" />
      <span className="rho-hold-stack">
        <span
          className={'rho-action-btn-content' + (holding && holdHint ? ' is-hinting' : '')}
          aria-hidden={loading || undefined}
        >
          {children}
        </span>
        {holdHint && (
          <span className="rho-hold-hint" aria-hidden="true">
            {holdHint}
          </span>
        )}
      </span>
      {loading && (
        <span className="rho-action-btn-spinner" aria-hidden="true">
          <span className="rho-spinner" />
        </span>
      )}
      {loading && loadingLabel && <span className="visually-hidden">{loadingLabel}</span>}
    </button>
  );
}
