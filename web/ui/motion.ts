import type { Transition, Variants } from 'motion/react';

/**
 * Shared motion tokens for Rho's browser workbench.
 * Fast-start expo-out curves and critically damped tactile springs keep
 * transitions responsive and never feel sluggish or linear.
 */
export const easings = {
  outExpo: [0.22, 1, 0.36, 1] as const,
  outQuint: [0.19, 1, 0.22, 1] as const,
  inOutSmooth: [0.4, 0, 0.2, 1] as const,
};

export const springs = {
  snappy: { type: 'spring', stiffness: 520, damping: 36, mass: 0.7 } satisfies Transition,
  pill: { type: 'spring', stiffness: 460, damping: 34, mass: 0.65 } satisfies Transition,
  tactile: { type: 'spring', stiffness: 420, damping: 28, mass: 0.8 } satisfies Transition,
  gentle: { type: 'spring', stiffness: 300, damping: 28, mass: 0.9 } satisfies Transition,
  popover: { type: 'spring', stiffness: 540, damping: 36, mass: 0.62 } satisfies Transition,
};

export const durations = {
  instant: 0.1,
  fast: 0.16,
  normal: 0.22,
  slow: 0.3,
} as const;

/** Capped per-item entrance stagger (ms -> s) so large lists never lag. */
export function staggerDelay(index: number, stepSec = 0.026, maxSec = 0.16): number {
  return Math.min(index * stepSec, maxSec);
}

/** Directional slide + subtle wipe for subviews and page-hierarchy transitions. */
export function directionalSlideVariants(distance = 24): Variants {
  return {
    enter: (direction: number) => ({
      opacity: 0,
      x: direction === 0 ? 0 : direction > 0 ? distance : -distance,
      clipPath: direction === 0
        ? 'inset(0% 0% 0% 0%)'
        : direction > 0
          ? 'inset(0% 0% 0% 6%)'
          : 'inset(0% 6% 0% 0%)',
    }),
    center: {
      opacity: 1,
      x: 0,
      clipPath: 'inset(0% 0% 0% 0%)',
      transition: {
        x: { duration: durations.normal, ease: easings.outExpo },
        opacity: { duration: durations.fast, ease: easings.outExpo },
        clipPath: { duration: durations.normal, ease: easings.outExpo },
      },
    },
    exit: (direction: number) => ({
      opacity: 0,
      x: direction === 0 ? 0 : direction > 0 ? -Math.round(distance * 0.6) : Math.round(distance * 0.6),
      transition: {
        x: { duration: durations.fast, ease: easings.outExpo },
        opacity: { duration: durations.instant, ease: 'easeOut' },
      },
    }),
  };
}

/** Popover origin-scale motion (pair with computed transformOrigin pointing at trigger). */
export const popoverVariants: Variants = {
  hidden: {
    opacity: 0,
    scale: 0.93,
  },
  visible: {
    opacity: 1,
    scale: 1,
    transition: {
      opacity: { duration: 0.12, ease: easings.outExpo },
      scale: springs.popover,
    },
  },
  exit: {
    opacity: 0,
    scale: 0.95,
    transition: {
      duration: 0.11,
      ease: easings.outExpo,
    },
  },
};

/** List item entrance + smooth exit (use with AnimatePresence mode="popLayout" + layout). */
export const listRowVariants: Variants = {
  initial: (index: number = 0) => ({
    opacity: 0,
    y: 8,
    transition: { delay: staggerDelay(index) },
  }),
  animate: (index: number = 0) => ({
    opacity: 1,
    y: 0,
    transition: {
      opacity: { duration: durations.fast, ease: easings.outExpo, delay: staggerDelay(index) },
      y: { duration: durations.normal, ease: easings.outExpo, delay: staggerDelay(index) },
    },
  }),
  exit: {
    opacity: 0,
    x: -18,
    scale: 0.985,
    transition: {
      opacity: { duration: 0.14, ease: 'easeOut' },
      x: { duration: 0.18, ease: easings.outExpo },
      scale: { duration: 0.16, ease: easings.outExpo },
    },
  },
};

/** Floating dark-glass HUD / toast enter & exit motion. */
export const hudVariants: Variants = {
  hidden: { opacity: 0, y: 12, scale: 0.96 },
  visible: {
    opacity: 1,
    y: 0,
    scale: 1,
    transition: springs.snappy,
  },
  exit: {
    opacity: 0,
    y: 8,
    scale: 0.97,
    transition: { duration: 0.14, ease: easings.outExpo },
  },
};

/** Subtle press-down scale for interactive chips and cards. */
export const tapMicro = { scale: 0.975 };
