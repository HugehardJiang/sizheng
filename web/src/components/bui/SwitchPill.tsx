import { motion } from 'motion/react';
import { type ButtonHTMLAttributes, type MouseEvent, useId, useRef } from 'react';
import { flushSync } from 'react-dom';
import { prefersReducedMotion, SPRING_PILL } from '../../lib/motion';
import { cn } from '../../lib/utils';

export interface SwitchPillProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  label?: string;
  description?: string;
  disabled?: boolean;
  size?: 'sm' | 'md';
  className?: string;
  id?: string;
}

/** Spring-driven monochrome boolean switch pill. */
export function SwitchPill({
  checked,
  onCheckedChange,
  label,
  description,
  disabled = false,
  size = 'md',
  className,
  id,
}: SwitchPillProps) {
  const autoId = useId();
  const controlId = id ?? autoId;

  const trackSize = size === 'sm' ? 'h-5 w-9' : 'h-6 w-11';
  const thumbSize = size === 'sm' ? 'size-3.5' : 'size-4.5';
  const thumbX = size === 'sm' ? (checked ? 16 : 2) : checked ? 22 : 3;

  const toggle = (
    <button
      id={controlId}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label && !description ? undefined : label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        'relative inline-flex shrink-0 cursor-pointer items-center rounded-full border transition-colors duration-150 ease-out',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-zinc-950',
        'disabled:pointer-events-none disabled:opacity-50',
        trackSize,
        checked
          ? 'border-zinc-900 bg-zinc-900 dark:border-zinc-100 dark:bg-zinc-100'
          : 'border-zinc-200 bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800',
        !label && className,
      )}
    >
      <motion.span
        aria-hidden="true"
        animate={{ x: thumbX }}
        initial={false}
        transition={SPRING_PILL}
        className={cn(
          'pointer-events-none block rounded-full shadow-xs',
          thumbSize,
          checked ? 'bg-white dark:bg-zinc-950' : 'bg-white dark:bg-zinc-200',
        )}
      />
    </button>
  );

  if (!label) return toggle;

  return (
    <div className={cn('flex items-center justify-between gap-3', className)}>
      <label htmlFor={controlId} className="min-w-0 flex-1 cursor-pointer select-none">
        <span className="block text-sm font-medium text-zinc-950 dark:text-zinc-50">{label}</span>
        {description && (
          <span className="mt-0.5 block text-xs text-zinc-500 dark:text-zinc-400">
            {description}
          </span>
        )}
      </label>
      {toggle}
    </div>
  );
}

/* -------------------------------------------------------------------------- */
/*  ThemeSwitch (BUI SwitchButton with WAAPI sun/moon morph + circle reveal)  */
/* -------------------------------------------------------------------------- */

export interface ThemeSwitchProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  size?: 'sm' | 'default' | 'lg';
  showLabel?: boolean;
  theme: 'light' | 'dark';
  onThemeChange: (theme: 'light' | 'dark') => void;
  reveal?: boolean;
}

const SIZES = {
  sm: { button: 'h-8 gap-1.5 px-2.5 text-xs', square: 'w-8', icon: 15 },
  default: { button: 'h-9 gap-2 px-3 text-sm', square: 'w-9', icon: 16 },
  lg: { button: 'h-10 gap-2 px-3.5 text-sm', square: 'w-10', icon: 18 },
};

const EASE_OUT = 'cubic-bezier(0.23, 1, 0.32, 1)';
const EASE_IN_OUT = 'cubic-bezier(0.65, 0, 0.35, 1)';
const EASE_REVEAL = 'cubic-bezier(0.4, 0, 0.2, 1)';
const REVEAL_ATTR = 'data-theme-reveal';
const ANIMATED_PROPS = ['opacity', 'scale', 'translate', 'filter'] as const;

const RAYS = [0, 45, 90, 135, 180, 225, 270, 315].map((deg) => {
  const rad = (deg * Math.PI) / 180;
  const at = (r: number) => ({
    x: Number((12 + r * Math.cos(rad)).toFixed(2)),
    y: Number((12 + r * Math.sin(rad)).toFixed(2)),
  });
  return { deg, from: at(7.5), to: at(10) };
});

function snapshotParts(elements: Element[]): Map<Element, Keyframe> {
  const map = new Map<Element, Keyframe>();
  for (const el of elements) {
    const style = getComputedStyle(el);
    const frame: Keyframe = { offset: 0 };
    for (const prop of ANIMATED_PROPS) {
      frame[prop] = style.getPropertyValue(prop);
    }
    map.set(el, frame);
    for (const anim of el.getAnimations()) {
      anim.cancel();
    }
  }
  return map;
}

function timingFor(el: Element, toDark: boolean): KeyframeAnimationOptions {
  const { part, index = '0' } = (el as HTMLElement | SVGElement).dataset;
  const i = Number(index);
  switch (part) {
    case 'ray':
      return {
        delay: toDark ? i * 18 : 140 + i * 22,
        duration: 260,
        easing: EASE_OUT,
      };
    case 'bite':
      return { delay: toDark ? 60 : 0, duration: 380, easing: EASE_IN_OUT };
    case 'disc':
      return { delay: toDark ? 40 : 0, duration: 380, easing: EASE_OUT };
    default:
      return { duration: 240, easing: EASE_OUT };
  }
}

function morphSnapshot(from: Map<Element, Keyframe>, toDark: boolean) {
  if (prefersReducedMotion()) return;
  for (const [el, frame] of from) {
    if (typeof el.animate === 'function') {
      el.animate([frame, {}], { ...timingFor(el, toDark), fill: 'backwards' });
    }
  }
}

let revealRunning = false;

function revealThemeFrom(button: HTMLElement, apply: () => void) {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => ViewTransition;
    activeViewTransition?: unknown;
  };
  if (
    typeof doc.startViewTransition !== 'function' ||
    prefersReducedMotion() ||
    revealRunning ||
    doc.activeViewTransition
  ) {
    apply();
    return;
  }

  const rect = button.getBoundingClientRect();
  const x = rect.left + rect.width / 2;
  const y = rect.top + rect.height / 2;
  const radius = Math.hypot(
    Math.max(x, window.innerWidth - x),
    Math.max(y, window.innerHeight - y),
  );
  const root = document.documentElement;

  root.setAttribute(REVEAL_ATTR, '');
  revealRunning = true;

  let transition: ViewTransition;
  try {
    transition = doc.startViewTransition(() => flushSync(apply));
  } catch {
    root.removeAttribute(REVEAL_ATTR);
    revealRunning = false;
    apply();
    return;
  }

  transition.ready
    .then(() => {
      root.animate(
        {
          clipPath: [`circle(0px at ${x}px ${y}px)`, `circle(${radius}px at ${x}px ${y}px)`],
        },
        {
          duration: 460,
          easing: EASE_REVEAL,
          pseudoElement: '::view-transition-new(root)',
        },
      );
    })
    .catch(() => undefined);

  transition.finished
    .catch(() => undefined)
    .finally(() => {
      root.removeAttribute(REVEAL_ATTR);
      revealRunning = false;
    });
}

export function ThemeSwitch({
  className,
  size = 'sm',
  showLabel = false,
  theme,
  onThemeChange,
  reveal = true,
  onClick,
  ...props
}: ThemeSwitchProps) {
  const maskId = `${useId()}-moon`;
  const iconRef = useRef<SVGSVGElement>(null);
  const labelRef = useRef<HTMLSpanElement>(null);
  const sizing = SIZES[size];

  const handleClick = (e: MouseEvent<HTMLButtonElement>) => {
    onClick?.(e);
    if (e.defaultPrevented) return;
    const next: 'light' | 'dark' = theme === 'dark' ? 'light' : 'dark';
    const button = e.currentTarget;

    const apply = () => {
      const parts = [
        ...(iconRef.current?.querySelectorAll('[data-part]') ?? []),
        ...(labelRef.current?.querySelectorAll('[data-part]') ?? []),
      ];
      const before = snapshotParts(parts);
      const root = document.documentElement;
      root.classList.toggle('dark', next === 'dark');
      root.style.colorScheme = next;
      const meta = document.querySelector('meta[name="theme-color"]');
      if (meta) meta.setAttribute('content', next === 'dark' ? '#09090B' : '#FFFFFF');
      onThemeChange(next);
      morphSnapshot(before, next === 'dark');
    };

    if (reveal) {
      revealThemeFrom(button, apply);
    } else {
      apply();
    }
  };

  return (
    <button
      aria-label={theme === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
      aria-pressed={theme === 'dark'}
      className={cn(
        'group/switch relative inline-flex shrink-0 cursor-pointer select-none items-center justify-center rounded-lg font-medium',
        'border border-zinc-200 bg-white text-zinc-900',
        'dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100',
        'hover:border-zinc-300 hover:bg-zinc-100/70 dark:hover:border-zinc-700 dark:hover:bg-zinc-900',
        'transition-[background-color,border-color,color] duration-150 ease-out',
        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-zinc-500 dark:focus-visible:ring-offset-zinc-950',
        'disabled:pointer-events-none disabled:opacity-50',
        sizing.button,
        !showLabel && cn(sizing.square, 'px-0'),
        className,
      )}
      type="button"
      {...props}
      onClick={handleClick}
    >
      <svg
        aria-hidden="true"
        className="pointer-events-none shrink-0 overflow-visible"
        fill="none"
        height={sizing.icon}
        ref={iconRef}
        viewBox="0 0 24 24"
        width={sizing.icon}
      >
        <mask id={maskId}>
          <rect fill="white" height="32" width="32" x="-4" y="-4" />
          <circle
            className="translate-x-[10px] -translate-y-[10px] dark:translate-x-0 dark:translate-y-0"
            cx="17"
            cy="7"
            data-part="bite"
            fill="black"
            r="7.5"
          />
        </mask>
        <g mask={`url(#${maskId})`}>
          <circle
            className="origin-[12px_12px] [transform-box:view-box] dark:scale-[1.8]"
            cx="12"
            cy="12"
            data-part="disc"
            fill="currentColor"
            r="4.75"
          />
        </g>
        <g stroke="currentColor" strokeLinecap="round" strokeWidth="2">
          {RAYS.map((ray, index) => (
            <line
              className="origin-[12px_12px] [transform-box:view-box] dark:scale-50 dark:opacity-0"
              data-index={index}
              data-part="ray"
              key={ray.deg}
              x1={ray.from.x}
              x2={ray.to.x}
              y1={ray.from.y}
              y2={ray.to.y}
            />
          ))}
        </g>
      </svg>
      {showLabel && (
        <span aria-hidden="true" className="grid leading-none" ref={labelRef}>
          <span
            className="col-start-1 row-start-1 dark:opacity-0 dark:blur-[3px]"
            data-part="label"
          >
            浅色
          </span>
          <span
            className="col-start-1 row-start-1 opacity-0 blur-[3px] dark:opacity-100 dark:blur-none"
            data-part="label"
          >
            深色
          </span>
        </span>
      )}
    </button>
  );
}
