import { forwardRef, useCallback, useRef, type HTMLAttributes, type ReactNode, type WheelEvent } from 'react';

export interface ScrollSnapRailProps extends HTMLAttributes<HTMLDivElement> {
  /** Snap strictness: mandatory always lands on an item; proximity snaps when near one. */
  snap?: 'mandatory' | 'proximity';
  /** Snap alignment for child items inside the rail. */
  align?: 'center' | 'start';
  /** Convert vertical mouse wheel motion into horizontal scrolling when overflowing. */
  wheelHorizontal?: boolean;
  children: ReactNode;
}

/**
 * Horizontal scroll-snap rail with smooth inertia landing and optional wheel-to-horizontal scroll.
 */
export const ScrollSnapRail = forwardRef<HTMLDivElement, ScrollSnapRailProps>(function ScrollSnapRail(
  { snap = 'proximity', align = 'center', wheelHorizontal = true, className, onWheel, children, ...rest },
  forwardedRef,
) {
  const innerRef = useRef<HTMLDivElement | null>(null);
  const setRef = useCallback((node: HTMLDivElement | null) => {
    innerRef.current = node;
    if (typeof forwardedRef === 'function') forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  }, [forwardedRef]);

  function handleWheel(event: WheelEvent<HTMLDivElement>) {
    onWheel?.(event);
    if (!wheelHorizontal || event.defaultPrevented) return;
    const el = innerRef.current;
    if (!el || el.scrollWidth <= el.clientWidth + 2) return;
    if (Math.abs(event.deltaY) > Math.abs(event.deltaX) && event.deltaY !== 0) {
      el.scrollLeft += event.deltaY;
    }
  }

  return (
    <div
      ref={setRef}
      data-snap={snap}
      data-snap-align={align}
      className={'rho-snap-rail' + (className ? ' ' + className : '')}
      onWheel={handleWheel}
      {...rest}
    >
      {children}
    </div>
  );
});
