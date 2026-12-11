import type { CSSProperties } from 'react';
import NumberFlow, { type Format } from '@number-flow/react';

const canUseNumberFlow = typeof window !== 'undefined' && typeof customElements !== 'undefined';

const rollTiming = {
  duration: 360,
  easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
};

const fadeTiming = {
  duration: 180,
  easing: 'ease-out',
};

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
 * Per-digit vertical rolling number powered by NumberFlow.
 * Only changing digits scroll up/down while unchanged digits stay locked in place.
 * Automatically honors prefers-reduced-motion and renders tabular numerals.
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
  if (!canUseNumberFlow) {
    const formatted = new Intl.NumberFormat(locales, format).format(value);
    return (
      <span className={'rho-rolling-num' + (className ? ' ' + className : '')} style={style}>
        {prefix}{formatted}{suffix}
      </span>
    );
  }
  return (
    <NumberFlow
      value={value}
      format={format}
      prefix={prefix}
      suffix={suffix}
      locales={locales}
      className={'rho-rolling-num' + (className ? ' ' + className : '')}
      style={style}
      transformTiming={rollTiming}
      spinTiming={rollTiming}
      opacityTiming={fadeTiming}
      respectMotionPreference
    />
  );
}
