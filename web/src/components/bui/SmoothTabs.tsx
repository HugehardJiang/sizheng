import type { LucideIcon } from 'lucide-react';
import { type AnimationPlaybackControls, animate, useMotionValue } from 'motion/react';
import {
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
} from 'react';
import { EASE_OUT, SPRING_PILL, prefersReducedMotion } from '../../lib/motion';
import { cn } from '../../lib/utils';

export interface SmoothTabItem {
  id: string;
  title: string;
  icon?: LucideIcon;
  badge?: string | number;
  badgeTone?: 'default' | 'danger';
  content?: ReactNode;
}

export interface SmoothTabsProps {
  items: SmoothTabItem[];
  defaultTabId?: string;
  value?: string;
  onChange?: (tabId: string) => void;
  className?: string;
  tablistClassName?: string;
  tabClassName?: string;
  activeColor?: string;
  activeTextColor?: string;
  label?: string;
  /** Set true when items provide `content` and panels should render beneath the pill track. */
  renderPanels?: boolean;
}

const RUBBER_BAND = 0.35;
const SWIPE_VELOCITY = 0.11;
const AXIS_LOCK = 6;
const VELOCITY_WINDOW = 100;
const NEIGHBOUR_OPACITY = 0.35;

interface TabRect {
  left: number;
  width: number;
  top: number;
  height: number;
}

interface Drag {
  pointerId: number;
  startX: number;
  startY: number;
  startProgress: number;
  axis: 'x' | 'y' | null;
  width: number;
  samples: { x: number; t: number }[];
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, min: number, max: number) => Math.min(Math.max(v, min), max);

function indicatorRect(rects: TabRect[], progress: number): TabRect | null {
  const last = rects.length - 1;
  if (last < 0) return null;
  const p = clamp(progress, 0, last);
  const i = Math.min(Math.floor(p), Math.max(last - 1, 0));
  const a = rects[i];
  const b = rects[Math.min(i + 1, last)];
  const t = p - i;
  let left = lerp(a.left, b.left, t);
  let width = lerp(a.width, b.width, t);
  const top = lerp(a.top, b.top, t);
  const height = lerp(a.height, b.height, t);
  const over = progress < 0 ? -progress : progress - last;
  if (over > 0) {
    const squash = width * Math.min(over, 0.5) * 0.4;
    width -= squash;
    if (progress > last) left += squash;
  }
  return { left, width, top, height };
}

function rubberBand(raw: number, last: number): number {
  if (raw < 0) return raw * RUBBER_BAND;
  if (raw > last) return last + (raw - last) * RUBBER_BAND;
  return raw;
}

export function SmoothTabs({
  items,
  defaultTabId,
  value,
  onChange,
  className,
  tablistClassName,
  tabClassName,
  activeColor = 'bg-zinc-900 dark:bg-zinc-100',
  activeTextColor = 'text-white dark:text-zinc-900',
  label = '导航切换',
  renderPanels = false,
}: SmoothTabsProps) {
  const count = items.length;
  const indexOf = (id: string | undefined) =>
    Math.max(
      items.findIndex((item) => item.id === id),
      0,
    );

  const [uncontrolled, setUncontrolled] = useState(() => indexOf(defaultTabId));
  const selected =
    value === undefined ? clamp(uncontrolled, 0, Math.max(count - 1, 0)) : indexOf(value);
  const [initial] = useState(selected);
  const [isWrapped, setIsWrapped] = useState(false);

  const progress = useMotionValue(selected);
  const baseId = useId();
  const tablistRef = useRef<HTMLDivElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const trackRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const panelRefs = useRef<(HTMLDivElement | null)[]>([]);
  const rects = useRef<TabRect[]>([]);
  const size = useRef({ width: 0, height: 0 });
  const anim = useRef<AnimationPlaybackControls | null>(null);
  const target = useRef(selected);
  const drag = useRef<Drag | null>(null);
  const suppressClick = useRef(false);
  const reducedMotion = useRef(false);
  const latest = useRef({ count, items, selected, onChange });

  useLayoutEffect(() => {
    latest.current = { count, items, selected, onChange };
  });

  const paint = useCallback(
    (p: number) => {
      const track = trackRef.current;
      if (track) {
        track.style.transform = `translate3d(${(-p * 100) / count}%, 0, 0)`;
      }
      panelRefs.current.forEach((panel, i) => {
        if (panel) {
          const d = Math.min(Math.abs(p - i), 1);
          panel.style.opacity = String(1 - d * (1 - NEIGHBOUR_OPACITY));
        }
      });
      const overlay = overlayRef.current;
      const r = indicatorRect(rects.current, p);
      if (overlay && r) {
        const right = size.current.width - r.left - r.width;
        const bottom = size.current.height - r.top - r.height;
        overlay.style.clipPath = `inset(${r.top}px ${right}px ${bottom}px ${r.left}px round ${r.height / 2}px)`;
      }
    },
    [count],
  );

  useLayoutEffect(() => {
    const tablist = tablistRef.current;
    if (!tablist) return;
    let alive = true;
    const measure = () => {
      if (!alive) return;
      const overlay = overlayRef.current;
      const box = (overlay ?? tablist).getBoundingClientRect();
      const baseWidth = overlay ? overlay.offsetWidth : tablist.offsetWidth;
      const ratio = box.width / (baseWidth || 1);
      const scale = Math.abs(ratio - 1) < 0.01 ? 1 : ratio;
      size.current = { width: box.width / scale, height: box.height / scale };
      rects.current = tabRefs.current.slice(0, count).map((tab) => {
        const r = tab?.getBoundingClientRect();
        return r
          ? {
              left: (r.left - box.left) / scale,
              width: r.width / scale,
              top: (r.top - box.top) / scale,
              height: r.height / scale,
            }
          : { left: 0, width: 0, top: 0, height: 0 };
      });
      const wrapped = rects.current.some(
        (r, idx) => idx > 0 && Math.abs(r.top - rects.current[0].top) > 2,
      );
      setIsWrapped((prev) => (prev === wrapped ? prev : wrapped));
      paint(progress.get());
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(tablist);
    if (document.fonts?.ready) {
      document.fonts.ready.then(measure).catch(() => undefined);
    }
    return () => {
      alive = false;
      observer.disconnect();
    };
  }, [count, paint, progress, items]);

  useEffect(() => {
    const unsubscribe = progress.on('change', paint);
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    const sync = () => {
      reducedMotion.current = Boolean(query?.matches);
    };
    sync();
    query?.addEventListener('change', sync);
    return () => {
      unsubscribe();
      query?.removeEventListener('change', sync);
      anim.current?.stop();
    };
  }, [paint, progress]);

  const settle = useCallback(
    (index: number, opts: { instant?: boolean; velocity?: number } = {}) => {
      const prevIndex = clamp(Math.round(progress.get()), 0, Math.max(rects.current.length - 1, 0));
      const prevRect = rects.current[prevIndex];
      const nextRect = rects.current[index];
      const crossesRow = Boolean(prevRect && nextRect && Math.abs(prevRect.top - nextRect.top) > 2);
      target.current = index;
      anim.current?.stop();
      anim.current = null;
      if (opts.instant || crossesRow) {
        progress.jump(index);
        return;
      }
      anim.current =
        reducedMotion.current || prefersReducedMotion()
          ? animate(progress, index, { duration: 0.15, ease: EASE_OUT })
          : animate(progress, index, { ...SPRING_PILL, velocity: opts.velocity ?? 0 });
    },
    [progress],
  );

  const select = useCallback(
    (index: number, opts?: { instant?: boolean; velocity?: number }) => {
      const { count: n, items: list, selected: current } = latest.current;
      const next = clamp(index, 0, n - 1);
      settle(next, opts);
      if (next !== current) {
        setUncontrolled(next);
        latest.current.onChange?.(list[next].id);
      }
    },
    [settle],
  );

  useEffect(() => {
    if (selected !== target.current && !drag.current) {
      settle(selected);
    }
  }, [selected, settle]);

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>, i: number) => {
    const keys: Record<string, number> = {
      ArrowRight: (i + 1) % count,
      ArrowLeft: (i - 1 + count) % count,
      Home: 0,
      End: count - 1,
    };
    const next = keys[e.key];
    if (next === undefined) return;
    e.preventDefault();
    tabRefs.current[next]?.focus();
    select(next, { instant: e.repeat });
  };

  const onPointerDown = (e: PointerEvent<HTMLDivElement>) => {
    if (count < 2 || (e.pointerType === 'mouse' && e.button !== 0)) return;
    drag.current = {
      pointerId: e.pointerId,
      startX: e.clientX,
      startY: e.clientY,
      startProgress: progress.get(),
      axis: null,
      width: e.currentTarget.clientWidth || 1,
      samples: [{ x: e.clientX, t: e.timeStamp }],
    };
  };

  const lockAxis = (current: Drag, e: PointerEvent<HTMLDivElement>) => {
    const dx = e.clientX - current.startX;
    const dy = e.clientY - current.startY;
    if (Math.max(Math.abs(dx), Math.abs(dy)) < AXIS_LOCK) return;
    current.axis = Math.abs(dx) > Math.abs(dy) ? 'x' : 'y';
    if (current.axis === 'x') {
      anim.current?.stop();
      current.startProgress = progress.get();
      current.startX = e.clientX;
      current.samples = [{ x: e.clientX, t: e.timeStamp }];
      e.currentTarget.setPointerCapture(e.pointerId);
      e.currentTarget.dataset.dragging = '';
    }
  };

  const onPointerMove = (e: PointerEvent<HTMLDivElement>) => {
    const current = drag.current;
    if (!current || current.pointerId !== e.pointerId) return;
    if (current.axis === null) lockAxis(current, e);
    if (current.axis !== 'x') return;

    current.samples.push({ x: e.clientX, t: e.timeStamp });
    while (current.samples.length > 2 && e.timeStamp - current.samples[0].t > VELOCITY_WINDOW) {
      current.samples.shift();
    }
    const raw = current.startProgress - (e.clientX - current.startX) / current.width;
    progress.set(rubberBand(raw, count - 1));
  };

  const endDrag = (e: PointerEvent<HTMLDivElement>, cancelled: boolean) => {
    const current = drag.current;
    if (!current || current.pointerId !== e.pointerId) return;
    drag.current = null;
    delete e.currentTarget.dataset.dragging;
    if (current.axis !== 'x') return;

    if (!cancelled) {
      suppressClick.current = true;
      window.setTimeout(() => {
        suppressClick.current = false;
      }, 0);
    }
    const first = current.samples[0];
    const vx = (e.clientX - first.x) / Math.max(e.timeStamp - first.t, 1);
    const p = progress.get();
    let next = Math.round(p);
    if (!cancelled && Math.abs(vx) > SWIPE_VELOCITY) {
      next = vx < 0 ? Math.floor(p) + 1 : Math.ceil(p) - 1;
    }
    select(next, { velocity: (-vx * 1000) / current.width });
  };

  const tabId = (i: number) => `${baseId}-tab-${i}`;
  const panelId = (i: number) => `${baseId}-panel-${i}`;
  const hasPanels = renderPanels && items.some((item) => item.content !== undefined);

  return (
    <div className={cn('flex flex-col gap-3', className)}>
      <div
        aria-label={label}
        className={cn(
          'relative inline-flex max-w-full border border-black/[0.08] bg-zinc-100 p-1 dark:border-white/[0.1] dark:bg-zinc-900',
          isWrapped ? 'rounded-2xl' : 'rounded-full',
          tablistClassName,
        )}
        ref={tablistRef}
        role="tablist"
      >
        {items.map((item, i) => {
          const Icon = item.icon;
          const isSelected = i === selected;
          return (
            <button
              aria-controls={hasPanels ? panelId(i) : undefined}
              aria-selected={isSelected}
              className={cn(
                'relative flex shrink-0 cursor-pointer items-center justify-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium sm:px-3.5 sm:text-[13px]',
                'text-zinc-500 transition-colors duration-150 ease-out hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
                'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-zinc-950',
                tabClassName,
              )}
              id={tabId(i)}
              key={item.id}
              onClick={() => select(i)}
              onKeyDown={(e) => handleKeyDown(e, i)}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              role="tab"
              tabIndex={isSelected ? 0 : -1}
              type="button"
            >
              {Icon && <Icon aria-hidden="true" className="size-3.5" />}
              <span className="whitespace-nowrap">{item.title}</span>
              {item.badge !== undefined && (
                <span
                  className={cn(
                    'rounded-full px-1.5 py-0.2 text-[10px] font-semibold tabular-nums',
                    item.badgeTone === 'danger'
                      ? 'bg-rose-500 text-white'
                      : 'bg-zinc-200 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200',
                  )}
                >
                  {item.badge}
                </span>
              )}
            </button>
          );
        })}

        {/* Clipped active pill overlay: exact label contrast at every subpixel of the spring slide */}
        <div
          aria-hidden="true"
          className={cn(
            'pointer-events-none absolute inset-0 flex p-1 will-change-[clip-path]',
            tablistClassName,
            activeColor,
          )}
          ref={overlayRef}
          style={{ clipPath: 'inset(0 100% 0 0)' }}
        >
          {items.map((item) => {
            const Icon = item.icon;
            return (
              <span
                className={cn(
                  'flex shrink-0 items-center justify-center gap-1.5 px-3 py-1.5 text-xs font-medium sm:px-3.5 sm:text-[13px]',
                  activeTextColor,
                  tabClassName,
                )}
                key={item.id}
              >
                {Icon && <Icon className="size-3.5" />}
                <span className="whitespace-nowrap">{item.title}</span>
                {item.badge !== undefined && (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.2 text-[10px] font-semibold tabular-nums',
                      item.badgeTone === 'danger'
                        ? 'bg-rose-500 text-white'
                        : 'bg-white/20 text-white dark:bg-zinc-900/15 dark:text-zinc-900',
                    )}
                  >
                    {item.badge}
                  </span>
                )}
              </span>
            );
          })}
        </div>
      </div>

      {hasPanels && (
        <div
          className="relative touch-pan-y select-none overflow-hidden rounded-2xl border border-zinc-200 bg-white data-dragging:cursor-grabbing dark:border-zinc-800 dark:bg-zinc-950"
          onClickCapture={(e) => {
            if (suppressClick.current) {
              suppressClick.current = false;
              e.preventDefault();
              e.stopPropagation();
            }
          }}
          onLostPointerCapture={(e) => endDrag(e, false)}
          onPointerCancel={(e) => endDrag(e, true)}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={(e) => endDrag(e, false)}
        >
          <div
            className="flex will-change-transform"
            ref={trackRef}
            style={{
              width: `${count * 100}%`,
              transform: `translate3d(${(-initial * 100) / count}%, 0, 0)`,
            }}
          >
            {items.map((item, i) => (
              <div
                aria-labelledby={tabId(i)}
                className="min-h-[200px] p-5 outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 focus-visible:ring-inset"
                id={panelId(i)}
                inert={i !== selected}
                key={item.id}
                ref={(el) => {
                  panelRefs.current[i] = el;
                }}
                role="tabpanel"
                style={{
                  width: `${100 / count}%`,
                  opacity: i === initial ? 1 : NEIGHBOUR_OPACITY,
                }}
                tabIndex={i === selected ? 0 : -1}
              >
                {item.content}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
