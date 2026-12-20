import type { CSSProperties } from 'react';

export const EASE_OUT = [0.23, 1, 0.32, 1] as const;
export const EASE_OUT_CSS = 'cubic-bezier(0.23, 1, 0.32, 1)';
export const EASE_IN_OUT = [0.65, 0, 0.35, 1] as const;

/** Critically damped spring for sliding tab pills & selection indicators. */
export const SPRING_PILL = { type: 'spring', stiffness: 420, damping: 38 } as const;

/** Critically damped settle spring for layout / height transitions. */
export const SPRING_SETTLE = { type: 'spring', duration: 0.38, bounce: 0 } as const;

export const TRANSITION_FAST = { duration: 0.15, ease: EASE_OUT } as const;
export const TRANSITION_ENTER = { duration: 0.3, ease: EASE_OUT } as const;

/** Focus ring classes matching BUI keyboard-only ring contract. */
export const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-zinc-500 dark:focus-visible:ring-offset-zinc-950';

export const FOCUS_RING_INSET =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 focus-visible:ring-inset dark:focus-visible:ring-zinc-500';

/** Inline style for one step of a `.bui-enter` stagger cascade. */
export function enterStyle(index: number, delayMs = 0): CSSProperties {
  return {
    '--enter-index': index,
    '--enter-delay': `${delayMs}ms`,
  } as CSSProperties;
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
