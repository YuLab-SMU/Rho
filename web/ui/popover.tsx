import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { autoUpdate, computePosition, flip, offset, shift, size, type Placement, type VirtualElement } from '@floating-ui/dom';
import { AnimatePresence } from 'motion/react';
import * as motion from 'motion/react-m';
import { popoverVariants } from './motion.js';
import { isImeComposing } from '../platform.js';

export type AnchorTarget = Element | VirtualElement | null | undefined;

export interface AnchoredPosition {
  x: number;
  y: number;
  placement: Placement;
  transformOrigin: string;
  maxHeight?: number;
  ready: boolean;
}

/**
 * Compute CSS transform-origin so the floating layer expands directly from
 * the anchor button or point, even after flip() or shift() keeps it in view.
 */
export function computeTransformOrigin(
  placement: Placement,
  anchorRect: DOMRect | { left: number; top: number; width: number; height: number; right: number; bottom: number },
  popX: number,
  popY: number,
  popWidth: number,
  popHeight: number,
): string {
  const [side] = placement.split('-') as ['top' | 'bottom' | 'left' | 'right'];
  const anchorCx = anchorRect.left + anchorRect.width / 2;
  const anchorCy = anchorRect.top + anchorRect.height / 2;
  const clamp = (v: number, min: number, max: number) => Math.max(min, Math.min(max, v));
  if (side === 'top' || side === 'bottom') {
    const ox = popWidth > 0 ? clamp(Math.round(anchorCx - popX), 12, Math.max(12, popWidth - 12)) : 0;
    return `${ox}px ${side === 'bottom' ? '0%' : '100%'}`;
  }
  const oy = popHeight > 0 ? clamp(Math.round(anchorCy - popY), 12, Math.max(12, popHeight - 12)) : 0;
  return `${side === 'right' ? '0%' : '100%'} ${oy}px`;
}

export function virtualPoint(x: number, y: number, width = 0, height = 0): VirtualElement {
  return {
    getBoundingClientRect() {
      return {
        x,
        y,
        left: x,
        top: y,
        right: x + width,
        bottom: y + height,
        width,
        height,
        toJSON() { return this; },
      } as DOMRect;
    },
  };
}

export function useAnchoredFloating({
  open,
  anchor,
  floatingRef,
  placement = 'bottom-start',
  sideOffset = 6,
  padding = 12,
  matchWidth = false,
  maxHeightCap = 520,
}: {
  open: boolean;
  anchor: AnchorTarget;
  floatingRef: React.RefObject<HTMLElement | null>;
  placement?: Placement;
  sideOffset?: number;
  padding?: number;
  matchWidth?: boolean;
  maxHeightCap?: number;
}): AnchoredPosition {
  const [pos, setPos] = useState<AnchoredPosition>({
    x: 0,
    y: 0,
    placement,
    transformOrigin: placement.startsWith('top') ? '50% 100%' : '50% 0%',
    ready: false,
  });

  useLayoutEffect(() => {
    const floating = floatingRef.current;
    if (!open || !anchor || !floating) {
      if (!open) setPos(prev => (prev.ready ? { ...prev, ready: false } : prev));
      return;
    }

    let alive = true;
    const update = () => {
      if (!alive || !floatingRef.current) return;
      void computePosition(anchor, floatingRef.current, {
        strategy: 'fixed',
        placement,
        middleware: [
          offset(sideOffset),
          flip({ padding }),
          shift({ padding, crossAxis: true }),
          size({
            padding,
            apply({ availableWidth, availableHeight, rects, elements }) {
              const cappedH = Math.max(120, Math.min(maxHeightCap, Math.floor(availableHeight)));
              elements.floating.style.maxHeight = `${cappedH}px`;
              const viewportW = typeof document !== 'undefined' ? document.documentElement.clientWidth : availableWidth + padding * 2;
              const cappedW = Math.max(200, Math.floor(Math.min(availableWidth, viewportW - padding * 2)));
              elements.floating.style.maxWidth = `${cappedW}px`;
              if (matchWidth && rects.reference.width > 0) {
                elements.floating.style.minWidth = `${Math.round(Math.min(rects.reference.width, cappedW))}px`;
              }
            },
          }),
        ],
      }).then(({ x, y, placement: actual }) => {
        if (!alive || !floatingRef.current) return;
        const anchorRect = anchor.getBoundingClientRect();
        const popW = floatingRef.current.offsetWidth;
        const popH = floatingRef.current.offsetHeight;
        const vw = typeof document !== 'undefined' ? document.documentElement.clientWidth : window.innerWidth;
        const vh = typeof document !== 'undefined' ? document.documentElement.clientHeight : window.innerHeight;
        const clampedX = Math.max(padding, Math.min(Math.max(padding, vw - popW - padding), Math.round(x)));
        const clampedY = Math.max(padding, Math.min(Math.max(padding, vh - popH - padding), Math.round(y)));
        const origin = computeTransformOrigin(actual, anchorRect, clampedX, clampedY, popW, popH);
        setPos({
          x: clampedX,
          y: clampedY,
          placement: actual,
          transformOrigin: origin,
          ready: true,
        });
      });
    };

    if (anchor instanceof Element) {
      return autoUpdate(anchor, floating, update);
    }
    update();
    addEventListener('resize', update);
    addEventListener('scroll', update, true);
    return () => {
      alive = false;
      removeEventListener('resize', update);
      removeEventListener('scroll', update, true);
    };
  }, [open, anchor, placement, sideOffset, padding, matchWidth, maxHeightCap]);

  return pos;
}

export function AnchoredPopover({
  open,
  anchor,
  placement = 'bottom-start',
  sideOffset = 6,
  matchWidth = false,
  maxHeightCap = 520,
  role = 'dialog',
  label,
  className,
  portal = true,
  onClose,
  onKeyDown,
  onClick,
  autoFocusFirst = false,
  style,
  children,
}: {
  open: boolean;
  anchor: AnchorTarget;
  placement?: Placement;
  sideOffset?: number;
  matchWidth?: boolean;
  maxHeightCap?: number;
  role?: 'menu' | 'dialog' | 'listbox';
  label: string;
  className?: string;
  portal?: boolean;
  onClose: (refocus: boolean) => void;
  onKeyDown?: (event: KeyboardEvent<HTMLDivElement>) => void;
  onClick?: (event: React.MouseEvent<HTMLDivElement>) => void;
  autoFocusFirst?: boolean;
  style?: CSSProperties;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const pos = useAnchoredFloating({
    open,
    anchor,
    floatingRef: ref,
    placement,
    sideOffset,
    matchWidth,
    maxHeightCap,
  });

  useEffect(() => {
    if (!open) return;
    const onPointer = (event: PointerEvent) => {
      const target = event.target as Node;
      const inAnchor = anchor instanceof Element && anchor.contains(target);
      if (!ref.current?.contains(target) && !inAnchor) onClose(false);
    };
    const onEscape = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented && !isImeComposing(event)) {
        event.preventDefault();
        event.stopPropagation();
        onClose(true);
      }
    };
    document.addEventListener('pointerdown', onPointer, true);
    document.addEventListener('keydown', onEscape, true);
    return () => {
      document.removeEventListener('pointerdown', onPointer, true);
      document.removeEventListener('keydown', onEscape, true);
    };
  }, [open, anchor, onClose]);

  useEffect(() => {
    if (open && pos.ready && autoFocusFirst) {
      ref.current?.querySelector<HTMLElement>('button:not(:disabled), input:not(:disabled), [tabindex="0"]')?.focus({ preventScroll: true });
    }
  }, [open, pos.ready, autoFocusFirst]);

  const content = (
    <AnimatePresence>
      {open && (
        <motion.div
          ref={ref}
          className={'rho-anchored-pop' + (className ? ' ' + className : '')}
          role={role}
          aria-label={label}
          data-placement={pos.placement}
          variants={popoverVariants}
          initial="hidden"
          animate={pos.ready ? 'visible' : 'hidden'}
          exit="exit"
          style={{
            position: 'fixed',
            left: pos.x,
            top: pos.y,
            transformOrigin: pos.transformOrigin,
            ...style,
          }}
          onKeyDown={onKeyDown}
          onClick={onClick}
        >
          {children}
        </motion.div>
      )}
    </AnimatePresence>
  );

  const portalTarget = portal && typeof document !== 'undefined'
    ? (anchor instanceof Element ? (anchor.closest('dialog[open]') ?? document.body) : document.body)
    : null;
  return portalTarget ? createPortal(content, portalTarget) : content;
}

// Small menus that open in place: a press outside closes them, and the arrows step through
// their items without leaving them.
export function useOutside(open: boolean, root: RefObject<HTMLElement | null>, close: () => void) {
  useEffect(() => {
    if (!open) return;
    const away = (event: MouseEvent) => { if (!root.current?.contains(event.target as Node)) close(); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);
}

export function menuKeyDown(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key === 'ArrowDown') { event.preventDefault(); stepFocus(event.currentTarget, document.activeElement, 1); }
  else if (event.key === 'ArrowUp') { event.preventDefault(); stepFocus(event.currentTarget, document.activeElement, -1); }
}

export function stepFocus(menu: HTMLElement, from: Element | null, by: number) {
  const items = [...menu.querySelectorAll<HTMLElement>('[data-item]:not(:disabled)')];
  if (!items.length) return;
  const at = items.indexOf(from as HTMLElement);
  items[at < 0 ? (by > 0 ? 0 : items.length - 1) : (at + by + items.length) % items.length].focus();
}
