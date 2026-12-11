import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { autoUpdate, computePosition, flip, offset, shift, size } from '@floating-ui/dom';
import { motion } from 'motion/react';
import { Icon, type IconName } from '../icons.js';
import { computeTransformOrigin, popoverVariants, virtualPoint } from '../ui/index.js';

export interface MenuItem { id: string; label: string; icon: IconName; run: () => void; keys?: string }
export type MenuPoint = { x: number; y: number; above?: number };
// Where a menu opens for a control: under it, or above it when the window has no room below.
export const under = (element: Element): MenuPoint => { const box = element.getBoundingClientRect(); return { x: box.left, y: box.bottom + 4, above: box.top - 4 }; };

// A menu over the page, anchored to a control or point via Floating UI, scaling smoothly from its
// trigger origin and kept inside the viewport. A press outside, Escape or Tab closes it; arrows
// step through its buttons; a choice closes it.
export function FloatingMenu({ at, label, anchor, onClose, className, role = 'menu', children }: { at: MenuPoint; label: string; anchor?: Element | null; onClose: (refocus: boolean) => void; className?: string; role?: 'menu' | 'dialog'; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ left: number; top: number; origin: string; ready: boolean }>({
    left: at.x,
    top: at.y,
    origin: '0% 0%',
    ready: false,
  });

  useLayoutEffect(() => {
    const menu = ref.current;
    if (!menu) return;
    const reference = anchor ?? virtualPoint(at.x, at.y);
    let alive = true;
    let focused = false;

    const update = () => {
      if (!alive || !ref.current) return;
      void computePosition(reference, ref.current, {
        strategy: 'fixed',
        placement: 'bottom-start',
        middleware: [
          offset(anchor ? 5 : 2),
          flip({ padding: 8 }),
          shift({ padding: 8 }),
          size({
            padding: 8,
            apply({ availableHeight, elements }) {
              elements.floating.style.maxHeight = `${Math.max(120, Math.floor(availableHeight))}px`;
            },
          }),
        ],
      }).then(({ x, y, placement }) => {
        if (!alive || !ref.current) return;
        const rect = reference.getBoundingClientRect();
        const origin = computeTransformOrigin(placement, rect, x, y, ref.current.offsetWidth, ref.current.offsetHeight);
        setPos({ left: Math.round(x), top: Math.round(y), origin, ready: true });
        if (!focused) {
          focused = true;
          ref.current.querySelector<HTMLElement>('button:not(:disabled)')?.focus({ preventScroll: true });
        }
      });
    };

    if (anchor instanceof Element) {
      return autoUpdate(anchor, menu, update);
    }
    update();
    addEventListener('resize', update);
    return () => { alive = false; removeEventListener('resize', update); };
  }, [anchor, at.x, at.y]);

  useEffect(() => {
    const away = (event: PointerEvent) => { const target = event.target as Node; if (!ref.current?.contains(target) && !anchor?.contains(target)) onClose(false); };
    const gone = () => onClose(false);
    document.addEventListener('pointerdown', away, true); addEventListener('resize', gone); addEventListener('blur', gone);
    return () => { document.removeEventListener('pointerdown', away, true); removeEventListener('resize', gone); removeEventListener('blur', gone); };
  }, [anchor]);

  function key(event: KeyboardEvent<HTMLDivElement>) {
    const items = [...ref.current!.querySelectorAll<HTMLElement>('button:not(:disabled)')], idx = items.indexOf(document.activeElement as HTMLElement);
    const next = { ArrowDown: idx + 1, ArrowUp: idx - 1, Home: 0, End: items.length - 1 }[event.key];
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(true); }
    else if (event.key === 'Tab') onClose(false);
    else if (next !== undefined && items.length) { event.preventDefault(); items[(next + items.length) % items.length].focus(); }
  }

  return createPortal(
    <motion.div
      ref={ref}
      className={'floating-menu' + (className ? ' ' + className : '')}
      role={role}
      aria-label={label}
      variants={popoverVariants}
      initial="hidden"
      animate={pos.ready ? 'visible' : 'hidden'}
      style={{ position: 'fixed', left: pos.left, top: pos.top, transformOrigin: pos.origin }}
      onKeyDown={key}
      onClick={event => { if ((event.target as HTMLElement).closest('button')) onClose(false); }}
    >
      {children}
    </motion.div>,
    document.body,
  );
}

export function MenuItems({ items }: { items: MenuItem[] }) {
  return <>{items.map(item => <button key={item.id} role="menuitem" onClick={item.run}><Icon name={item.icon} size={15} /><span>{item.label}</span>{item.keys && <kbd>{item.keys}</kbd>}</button>)}</>;
}
