import type { LucideIcon } from 'lucide-react';
import { AnimatePresence, animate, motion, useMotionValue, useTransform } from 'motion/react';
import React, { useCallback, useLayoutEffect, useRef, useState } from 'react';
import {
  FOCUS_RING,
  SPRING_BOUNCY,
  SPRING_SNAPPY,
  prefersReducedMotion,
} from '../../lib/motion';
import { cn } from '../../lib/utils';
import { computeLiquidLean, resolveRovingTabIndex } from './motionHelpers';

export interface LiquidTabItem {
  id: string;
  title: string;
  icon: LucideIcon;
  badge?: string | number;
  badgeTone?: 'default' | 'danger';
}

export interface LiquidTabBarProps {
  items: LiquidTabItem[];
  value: string;
  onChange: (id: string) => void;
  label?: string;
  size?: 'sm' | 'md';
  className?: string;
}

export const LiquidTabBar: React.FC<LiquidTabBarProps> = ({
  items,
  value,
  onChange,
  label = '模式切换',
  size = 'md',
  className,
}) => {
  const count = items.length;
  const selectedIndex = Math.max(
    items.findIndex((item) => item.id === value),
    0,
  );
  const [ready, setReady] = useState(false);

  const barRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const pillBoundsRef = useRef({ left: 0, right: 0 });
  const hasMeasuredRef = useRef(false);

  const pillX = useMotionValue(0);
  const pillW = useMotionValue(0);
  const leanLeft = useMotionValue(0);
  const leanRight = useMotionValue(0);

  const renderX = useTransform([pillX, leanLeft], ([x, ll]: number[]) => x - ll);
  const renderW = useTransform(
    [pillW, leanLeft, leanRight],
    ([w, ll, lr]: number[]) => Math.max(0, w + ll + lr),
  );

  const syncPill = useCallback(
    (immediate: boolean) => {
      const bar = barRef.current;
      const activeEl = tabRefs.current[selectedIndex];
      if (!bar || !activeEl) return;

      const left = activeEl.offsetLeft;
      const width = activeEl.offsetWidth;
      pillBoundsRef.current = { left, right: left + width };

      if (width <= 0) return;
      if (immediate || !hasMeasuredRef.current || prefersReducedMotion()) {
        pillX.jump(left);
        pillW.jump(width);
      } else {
        animate(pillX, left, SPRING_SNAPPY);
        animate(pillW, width, SPRING_SNAPPY);
      }
      hasMeasuredRef.current = true;
      setReady(true);
    },
    [selectedIndex, pillX, pillW],
  );

  useLayoutEffect(() => {
    syncPill(!hasMeasuredRef.current);
  }, [syncPill, items, value]);

  useLayoutEffect(() => {
    const bar = barRef.current;
    if (!bar || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      // Smoothly track label unfold width changes instead of snapping abruptly.
      syncPill(false);
    });
    ro.observe(bar);
    const activeEl = tabRefs.current[selectedIndex];
    if (activeEl) {
      ro.observe(activeEl);
    }
    return () => ro.disconnect();
  }, [syncPill, selectedIndex, items.length]);

  const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.pointerType !== 'mouse' || prefersReducedMotion()) return;
    const bar = barRef.current;
    if (!bar) return;
    const barRect = bar.getBoundingClientRect();
    const pointerX = e.clientX - barRect.left;
    const { left, right } = pillBoundsRef.current;
    const { leanLeft: ll, leanRight: lr } = computeLiquidLean(pointerX, left, right);
    const maxLeft = Math.max(0, left - 4);
    const maxRight = Math.max(0, barRect.width - right - 4);
    animate(leanLeft, Math.min(ll, maxLeft), SPRING_SNAPPY);
    animate(leanRight, Math.min(lr, maxRight), SPRING_SNAPPY);
  };

  const handlePointerLeave = () => {
    animate(leanLeft, 0, SPRING_SNAPPY);
    animate(leanRight, 0, SPRING_SNAPPY);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const nextIdx = resolveRovingTabIndex(e.key, idx, count);
    if (nextIdx === null) return;
    e.preventDefault();
    const nextItem = items[nextIdx];
    if (nextItem) {
      onChange(nextItem.id);
      tabRefs.current[nextIdx]?.focus();
    }
  };

  const isSm = size === 'sm';

  return (
    <div
      ref={barRef}
      role="tablist"
      aria-label={label}
      onPointerMove={handlePointerMove}
      onPointerLeave={handlePointerLeave}
      className={cn(
        'relative inline-flex items-center gap-0.5 rounded-full bg-white p-1 text-zinc-500 ring-1 ring-black/[0.09] shadow-[0_2px_10px_rgba(0,0,0,0.06)] dark:bg-zinc-900 dark:text-zinc-400 dark:ring-white/[0.14] dark:shadow-[0_8px_22px_rgba(0,0,0,0.5)]',
        className,
      )}
    >
      {/* Active liquid pill: black in light mode, white in dark mode */}
      <motion.span
        aria-hidden="true"
        className={cn(
          'pointer-events-none absolute top-1 bottom-1 left-0 rounded-full bg-zinc-950 shadow-[0_2px_8px_rgba(0,0,0,0.18)] transition-opacity duration-150 dark:bg-white dark:shadow-[0_2px_8px_rgba(0,0,0,0.28)]',
          ready ? 'opacity-100' : 'opacity-0',
        )}
        style={{
          x: renderX,
          width: renderW,
        }}
      />

      {items.map((item, idx) => {
        const Icon = item.icon;
        const isSelected = idx === selectedIndex;
        const showBadge = item.badge !== undefined && Number(item.badge) !== 0;

        return (
          <button
            key={item.id}
            ref={(el) => {
              tabRefs.current[idx] = el;
            }}
            type="button"
            role="tab"
            aria-selected={isSelected}
            aria-label={showBadge ? `${item.title}，${item.badge}` : item.title}
            title={item.title}
            tabIndex={isSelected ? 0 : -1}
            onClick={() => onChange(item.id)}
            onKeyDown={(e) => handleKeyDown(e, idx)}
            className={cn(
              'relative z-10 inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full font-semibold transition-[color,transform] duration-150 active:scale-95',
              isSm ? 'h-7 px-2.5 text-xs' : 'h-8 px-3 text-xs sm:h-9 sm:px-3.5',
              isSelected
                ? 'text-white dark:text-zinc-950'
                : 'text-zinc-500 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
              FOCUS_RING,
            )}
          >
            <span className="relative inline-flex shrink-0 items-center justify-center">
              <Icon
                aria-hidden="true"
                strokeWidth={isSelected ? 2.25 : 1.75}
                className={cn(isSm ? 'size-4' : 'size-[18px]')}
              />
              <AnimatePresence initial={false}>
                {showBadge && (
                  <motion.span
                    key={`${item.id}-badge`}
                    initial={{ scale: 0, opacity: 0 }}
                    animate={{ scale: 1, opacity: 1 }}
                    exit={{ scale: 0, opacity: 0 }}
                    transition={SPRING_BOUNCY}
                    className={cn(
                      'absolute -top-1.5 -right-2 flex min-w-4 items-center justify-center rounded-full px-1 text-[9px] font-bold leading-4 tabular-nums shadow-xs',
                      item.badgeTone === 'danger'
                        ? 'bg-rose-500 text-white'
                        : isSelected
                          ? 'bg-white text-zinc-950 dark:bg-zinc-950 dark:text-white'
                          : 'bg-zinc-950 text-white dark:bg-white dark:text-zinc-950',
                    )}
                  >
                    {item.badge}
                  </motion.span>
                )}
              </AnimatePresence>
            </span>

            <motion.span
              initial={false}
              animate={
                isSelected
                  ? { width: 'auto', opacity: 1, marginLeft: 6, filter: 'blur(0px)' }
                  : { width: 0, opacity: 0, marginLeft: 0, filter: 'blur(3px)' }
              }
              transition={prefersReducedMotion() ? { duration: 0 } : SPRING_SNAPPY}
              className="overflow-hidden whitespace-nowrap"
            >
              {item.title}
            </motion.span>

            {showBadge && <span className="sr-only">, {item.badge}</span>}
          </button>
        );
      })}
    </div>
  );
};
