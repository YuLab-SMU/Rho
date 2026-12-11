import { forwardRef, type ButtonHTMLAttributes, type ReactNode } from 'react';

export interface ActionButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  /** Locks the button's exact dimensions and spins in place without shifting sibling controls. */
  loading?: boolean;
  /** Accessible announcement while loading (kept visually hidden so button width stays constant). */
  loadingLabel?: string;
  children: ReactNode;
}

/**
 * Width-locked async action button:
 * Uses a single-cell inline grid overlap so the label always reserves its exact width/height
 * while an inline spinner fades into the exact center during loading.
 */
export const ActionButton = forwardRef<HTMLButtonElement, ActionButtonProps>(function ActionButton(
  { loading = false, loadingLabel, disabled, className, children, type = 'button', ...rest },
  ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-loading={loading ? 'true' : undefined}
      className={'rho-action-btn' + (loading ? ' is-loading' : '') + (className ? ' ' + className : '')}
      {...rest}
    >
      <span className="rho-action-btn-content" aria-hidden={loading || undefined}>
        {children}
      </span>
      {loading && (
        <span className="rho-action-btn-spinner" aria-hidden="true">
          <span className="rho-spinner" />
        </span>
      )}
      {loading && loadingLabel && <span className="visually-hidden">{loadingLabel}</span>}
    </button>
  );
});
