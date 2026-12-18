import { useLayoutEffect, useRef, type RefObject } from 'react';
import { durations, easings } from '../ui/motion.js';

type Scene = { order: string[]; visible: string[]; narrow: boolean; suspended: boolean };
const splitTiming = { seconds: durations.slow, ease: easings.inOutSmooth };
const same = (a: string[], b: string[]) => a.length === b.length && a.every((id, i) => id === b[i]);

// Read the old footprint before React removes the split, including any
// divider the person moved. The same owner can expand straight into the stage.
const footprints = new WeakMap<HTMLElement, string>();
export function leavePane(owner: HTMLElement, slot: HTMLElement) {
  const group = slot.closest<HTMLElement>('.shell-pane > .shell-group');
  const stage = group?.closest<HTMLElement>('.shell-stage');
  if (!group || !stage) return;
  const a = stage.getBoundingClientRect(), b = group.getBoundingClientRect();
  footprints.set(owner, [b.top - a.top, a.right - b.right, a.bottom - b.bottom, b.left - a.left].map(n => Math.max(0, n) + 'px').join(' '));
}

// Animate the slots after the owners have moved into place. No second editor,
// deferred selection or exit animation holding on to the previous document.
export function useStudioMotion(stage: RefObject<HTMLElement | null>, order: string[], visible: string[], narrow: boolean, suspended: boolean) {
  const previous = useRef<Scene | null>(null);
  const running = useRef(new Set<Animation>());
  useLayoutEffect(() => {
    const reduced = matchMedia('(prefers-reduced-motion: reduce)');
    const el = stage.current;
    const stop = () => { for (const a of running.current) a.cancel(); running.current.clear(); };
    const resize = (event: Event) => { if ((event.target as Element).closest('.shell-divider')) stop(); };
    reduced.addEventListener('change', stop);
    el?.addEventListener('pointerdown', resize, true);
    el?.addEventListener('keydown', resize, true);
    return () => {
      reduced.removeEventListener('change', stop);
      el?.removeEventListener('pointerdown', resize, true);
      el?.removeEventListener('keydown', resize, true);
      stop();
    };
  }, [stage]);

  useLayoutEffect(() => {
    const box = stage.current, last = previous.current;
    previous.current = { order, visible, narrow, suspended };
    if (suspended || (last && narrow !== last.narrow)) {
      for (const a of running.current) a.cancel();
      return;
    }
    const changedView = !last || !same(visible, last.visible);
    const changedTabs = !last || !same(order, last.order);
    if (last?.suspended || (!changedView && !changedTabs)) return;
    if (!box || !box.animate || document.hidden || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    for (const a of running.current) {
      const target = (a.effect as KeyframeEffect).target;
      if (!target?.isConnected || (target === box && changedView)) a.cancel();
    }
    const enter = (el: HTMLElement, frames: Keyframe | Keyframe[], timing?: { seconds: number; ease: readonly number[] }) => {
      const { seconds, ease } = timing ?? { seconds: durations.normal, ease: easings.outExpo };
      const a = el.animate(Array.isArray(frames) ? frames : [frames, {}], { duration: seconds * 1000, easing: 'cubic-bezier(' + ease.join(',') + ')' });
      running.current.add(a);
      a.onfinish = a.oncancel = () => running.current.delete(a);
    };
    if (!last?.visible.length) {
      if (visible.length) enter(box, { opacity: 0, translate: '0 12px' });
      return;
    }
    // Expose the incoming title only as room opens up for it. Moving
    // existing labels independently can put two names in the same place.
    if (changedTabs && visible.length === last.visible.length) {
      const before = new Set(last.order);
      const additions = Array.from(box.querySelectorAll<HTMLElement>('.shell-tab[data-view-id]'))
        .filter(tab => !before.has(tab.dataset.viewId!))
        .map(tab => {
          const strip = tab.parentElement!;
          const fits = order.length > last.order.length && strip.scrollWidth <= strip.parentElement!.clientWidth;
          return { tab, width: fits ? tab.offsetWidth : 0 };
        });
      for (const { tab, width } of additions) {
        if (width) {
          enter(tab, [
            { opacity: 0, maxWidth: 0, overflow: 'clip' },
            { opacity: 0.1, offset: 0.55 },
            { opacity: 1, maxWidth: width + 'px', overflow: 'clip' },
          ], { seconds: durations.normal, ease: easings.inOutSmooth });
        } else enter(tab, { opacity: 0, translate: '0 6px' }, { seconds: durations.fast, ease: easings.outExpo });
      }
    }
    if (!changedView) return;
    const retained = new Set(last.visible);
    const views = Array.from(box.querySelectorAll<HTMLElement>('.shell-panel > .shell-view'));
    const held = views.filter(view => retained.has(view.dataset.ownerView!));
    if (last.visible.length > 1 && visible.length === 1 && held.length) {
      const margin = footprints.get(held[0]), group = held[0].closest<HTMLElement>('.shell-group');
      if (group && margin) enter(group, { margin }, splitTiming);
    }
    const opening = new Set<HTMLElement>();
    for (const [index, view] of views.entries()) {
      const id = view.dataset.ownerView!;
      if (retained.has(id)) continue;
      // Open a new branch beside its surviving sibling. Grow its share of
      // the split, never scaling text or changing the saved divider weights.
      let branch: HTMLElement | null = null;
      if (visible.length > last.visible.length && held.length) {
        const occupied = (pane: HTMLElement) => held.some(el => pane.contains(el));
        let pane = view.closest<HTMLElement>('.shell-pane');
        while (pane && !occupied(pane)) {
          branch = pane;
          pane = pane.parentElement?.closest<HTMLElement>('.shell-pane') ?? null;
        }
      }
      if (branch) {
        opening.add(branch);
        continue;
      }
      const old = last.visible[index];
      const dir = old && order.indexOf(old) > order.indexOf(id) ? -1 : 1;
      enter(view.parentElement!, { opacity: 0, translate: (dir * 16) + 'px 0' });
    }
    // Lay out the incoming editor at its destination size throughout the
    // reveal. Otherwise it briefly wraps every few characters near zero width.
    const panes = Array.from(opening, pane => ({
      pane,
      content: pane.firstElementChild,
      size: pane.parentElement?.dataset.axis === 'horizontal'
        ? { minWidth: pane.clientWidth + 'px' } : { minHeight: pane.clientHeight + 'px' },
    }));
    for (const { pane, content, size } of panes) {
      if (content instanceof HTMLElement) enter(content, [size, size], splitTiming);
      enter(pane, [{ flexGrow: 0, minWidth: 0, opacity: 0, overflow: 'clip' }, { overflow: 'clip' }], splitTiming);
    }
  });
}
