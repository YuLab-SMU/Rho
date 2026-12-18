import type { CSSProperties } from 'react';
import type { Format } from '@number-flow/react';

export interface RollingNumberProps {
  value: number;
  format?: Format;
  prefix?: string;
  suffix?: string;
  locales?: Intl.LocalesArgument;
  className?: string;
  style?: CSSProperties;
}

/**
 * Tabular numeric readout that stays immediately legible and accessible without
 * shadow-DOM digit overlaps or empty textContent during layout transitions.
 */
export function RollingNumber({
  value,
  format,
  prefix,
  suffix,
  locales = 'en-US',
  className,
  style,
}: RollingNumberProps) {
  if (!Number.isFinite(value)) return null;
  const formatted = new Intl.NumberFormat(locales, format).format(value);
  return (
    <span className={'rho-rolling-num' + (className ? ' ' + className : '')} style={{ fontVariantNumeric: 'tabular-nums', ...style }}>
      {prefix}{formatted}{suffix}
    </span>
  );
}
