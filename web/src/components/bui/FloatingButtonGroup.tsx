import type { LucideIcon } from 'lucide-react';
import { animate, motion, useMotionValue, useTransform } from 'motion/react';
import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import {
  FOCUS_RING,
  SPRING_LEADING,
  SPRING_TRAILING,
  prefersReducedMotion,
} from '../../lib/motion';
import { cn } from '../../lib/utils';
import { resolveRovingTabIndex } from './motionHelpers';

export interface FloatingButtonItem {
  id: string;
  title: string;
  icon?: LucideIcon;
  badge?: string | number;
  badgeTone?: 'default' | 'danger';
}

export interface FloatingButtonGroupProps {
  items: FloatingButtonItem[];
  value: string;
  onChange: (id: string) => void;
  label?: string;
  size?: 'sm' | 'md';
  className?: string;
  tablistClassName?: string;
  tabClassName?: string;
}

interface ButtonRect {
  left: number;
  right: number;
  top: number;
  height: number;
}

export const FloatingButtonGroup: React.FC<FloatingButtonGroupProps> = ({
  items,
  value,
  onChange,
  label = '选项卡切换',
  size = 'md',
  className,
  tablistClassName,
  tabClassName,
}) => {
  const count = items.length;
  const selectedIndex = Math.max(
    items.findIndex((item) => item.id === value),
    0,
  );
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [ready, setReady] = useState(false);
  const [isWrapped, setIsWrapped] = useState(false);

  const trayRef = useRef<HTMLDivElement>(null);
  const buttonRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const rectsRef = useRef<ButtonRect[]>([]);
  const activeLeftRef = useRef<number | null>(null);
  const activeTopRef = useRef<number | null>(null);
  const didMountRef = useRef(false);
  const allowsWrap = Boolean(tablistClassName?.includes('flex-wrap'));

  const blobLeft = useMotionValue(0);
  const blobRight = useMotionValue(0);
  const blobTop = useMotionValue(0);
  const blobHeight = useMotionValue(0);
  const blobWidth = useTransform([blobLeft, blobRight], ([l, r]: number[]) => Math.max(0, r - l));

  const targetIndex = hoveredIndex !== null ? hoveredIndex : selectedIndex;
  const isHoverPreview = hoveredIndex !== null && hoveredIndex !== selectedIndex;

  const animateToRect = useCallback(
    (rect: ButtonRect, immediate: boolean) => {
      if (immediate || prefersReducedMotion() || activeLeftRef.current === null) {
        blobLeft.jump(rect.left);
        blobRight.jump(rect.right);
        blobTop.jump(rect.top);
        blobHeight.jump(rect.height);
        activeLeftRef.current = rect.left;
        activeTopRef.current = rect.top;
        return;
      }

      const movingRight = rect.left >= activeLeftRef.current;
      const changedRow =
        activeTopRef.current !== null && Math.abs(rect.top - activeTopRef.current) > 2;
      activeLeftRef.current = rect.left;
      activeTopRef.current = rect.top;

      // Leading edge departs faster than trailing edge for elastic stretch-and-gather feel.
      if (changedRow) {
        animate(blobTop, rect.top, SPRING_LEADING);
        animate(blobHeight, rect.height, SPRING_LEADING);
      } else {
        blobTop.jump(rect.top);
        blobHeight.jump(rect.height);
      }
      if (movingRight) {
        animate(blobRight, rect.right, SPRING_LEADING);
        animate(blobLeft, rect.left, SPRING_TRAILING);
      } else {
        animate(blobLeft, rect.left, SPRING_LEADING);
        animate(blobRight, rect.right, SPRING_TRAILING);
      }
    },
    [blobLeft, blobRight, blobTop, blobHeight],
  );

  const measureAndSync = useCallback(
    (immediate: boolean) => {
      const tray = trayRef.current;
      if (!tray) return;
      const nextRects: ButtonRect[] = [];
      let wrapped = false;
      let firstTop: number | null = null;
      for (let i = 0; i < count; i += 1) {
        const el = buttonRefs.current[i];
        if (!el) {
          nextRects.push({ left: 0, right: 0, top: 0, height: 0 });
          continue;
        }
        // offset* values share the tray's padding-box coordinate system, avoiding 1px border drift.
        const top = el.offsetTop;
        const left = el.offsetLeft;
        const height = el.offsetHeight;
        const width = el.offsetWidth;
        if (firstTop === null) {
          firstTop = top;
        } else if (Math.abs(top - firstTop) > 4) {
          wrapped = true;
        }
        nextRects.push({
          left,
          right: left + width,
          top,
          height,
        });
      }
      setIsWrapped(wrapped);
      rectsRef.current = nextRects;
      const targetRect = nextRects[targetIndex];
      if (targetRect && targetRect.right > targetRect.left) {
        animateToRect(targetRect, immediate);
        setReady(true);
      }
    },
    [count, targetIndex, animateToRect],
  );

  useLayoutEffect(() => {
    measureAndSync(activeLeftRef.current === null);
  }, [measureAndSync, items, value]);

  useLayoutEffect(() => {
    const tray = trayRef.current;
    if (!tray || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => {
      measureAndSync(true);
    });
    ro.observe(tray);
    for (let i = 0; i < count; i += 1) {
      const el = buttonRefs.current[i];
      if (el) ro.observe(el);
    }
    return () => ro.disconnect();
  }, [measureAndSync, count]);

  const handleKeyDown = (e: React.KeyboardEvent<HTMLButtonElement>, idx: number) => {
    const nextIdx = resolveRovingTabIndex(e.key, idx, count);
    if (nextIdx === null) return;
    e.preventDefault();
    const nextItem = items[nextIdx];
    if (nextItem) {
      onChange(nextItem.id);
      buttonRefs.current[nextIdx]?.focus();
    }
  };

  useEffect(() => {
    if (!didMountRef.current) {
      didMountRef.current = true;
      return;
    }
    const el = buttonRefs.current[selectedIndex];
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
        block: 'nearest',
        inline: 'nearest',
      });
    }
  }, [selectedIndex]);

  return (
    <div
      className={cn(
        'inline-flex max-w-full border border-black/[0.08] bg-zinc-100/90 shadow-[inset_0_1px_1px_rgba(0,0,0,0.04)] dark:border-white/[0.1] dark:bg-zinc-900/90 dark:shadow-[inset_0_1px_1px_rgba(0,0,0,0.35)]',
        isWrapped ? 'rounded-2xl' : 'rounded-full',
        allowsWrap ? 'overflow-hidden' : 'no-scrollbar overflow-x-auto',
        className,
      )}
    >
      <div
        ref={trayRef}
        role="tablist"
        aria-label={label}
        onPointerLeave={() => setHoveredIndex(null)}
        className={cn(
          'relative inline-flex items-center gap-0.5 p-1',
          allowsWrap ? 'w-full' : 'w-max min-w-full',
          tablistClassName,
        )}
      >
        <motion.span
          aria-hidden="true"
          data-hover={isHoverPreview ? 'true' : undefined}
          className={cn(
            'pointer-events-none absolute top-0 left-0 rounded-full bg-white shadow-[0_1px_3px_rgba(0,0,0,0.10),0_0_0_1px_rgba(0,0,0,0.04)] transition-opacity duration-150 dark:bg-zinc-800 dark:shadow-[0_1px_4px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.08)]',
            ready ? (isHoverPreview ? 'opacity-80' : 'opacity-100') : 'opacity-0',
          )}
          style={{
            x: blobLeft,
            y: blobTop,
            width: blobWidth,
            height: blobHeight,
          }}
        />

        {items.map((item, idx) => {
          const Icon = item.icon;
          const isSelected = idx === selectedIndex;
          const isHighlighted = idx === targetIndex;
          return (
            <button
              key={item.id}
              ref={(el) => {
                buttonRefs.current[idx] = el;
              }}
              type="button"
              role="tab"
              aria-selected={isSelected}
              tabIndex={isSelected ? 0 : -1}
              onClick={() => onChange(item.id)}
              onPointerEnter={(e) => {
                if (e.pointerType === 'mouse' || e.pointerType === 'pen') {
                  setHoveredIndex(idx);
                }
              }}
              onKeyDown={(e) => handleKeyDown(e, idx)}
              className={cn(
                'relative z-10 inline-flex shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full font-medium transition-colors duration-150',
                size === 'sm' ? 'px-2.5 py-1 text-xs' : 'px-3 py-1.5 text-xs sm:text-[13px]',
                isHighlighted
                  ? 'text-zinc-950 dark:text-zinc-50'
                  : 'text-zinc-500 hover:text-zinc-800 dark:text-zinc-400 dark:hover:text-zinc-200',
                FOCUS_RING,
                tabClassName,
              )}
            >
              {Icon && (
                <Icon
                  aria-hidden="true"
                  strokeWidth={isSelected ? 2.1 : 1.75}
                  className={cn(size === 'sm' ? 'size-3.5 shrink-0' : 'size-3.5 shrink-0 sm:size-4')}
                />
              )}
              <span>{item.title}</span>
              {item.badge !== undefined && Number(item.badge) !== 0 && (
                <span
                  className={cn(
                    'inline-flex min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums leading-4',
                    item.badgeTone === 'danger'
                      ? 'bg-rose-500 text-white'
                      : isSelected
                        ? 'bg-zinc-900/10 text-zinc-900 dark:bg-white/15 dark:text-zinc-50'
                        : 'bg-zinc-200/90 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300',
                  )}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}
      </div>
    </div>
  );
};
