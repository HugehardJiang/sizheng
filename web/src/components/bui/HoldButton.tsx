import { cva, type VariantProps } from 'class-variance-authority';
import { AlertTriangle, Check, RotateCcw, Trash2, type LucideIcon } from 'lucide-react';
import {
  AnimatePresence,
  type AnimationPlaybackControls,
  animate,
  motion,
  useMotionValue,
  useReducedMotion,
  useTransform,
} from 'motion/react';
import {
  type ButtonHTMLAttributes,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react';
import { EASE_OUT } from '../../lib/motion';
import { cn } from '../../lib/utils';

const holdButtonVariants = cva(
  [
    'group/hold relative inline-flex h-10 min-w-40 cursor-pointer touch-none select-none items-center justify-center overflow-hidden rounded-lg px-4 text-sm font-medium',
    'border [-webkit-touch-callout:none]',
    'transition-[background-color,border-color,color] duration-150 ease-out',
    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-offset-zinc-950',
    'disabled:pointer-events-none disabled:opacity-50',
  ].join(' '),
  {
    variants: {
      variant: {
        danger: [
          'border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100/70',
          'dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-300 dark:hover:bg-rose-500/15',
          'data-complete:border-rose-600 data-complete:bg-rose-600 data-complete:text-white',
          'dark:data-complete:border-rose-500 dark:data-complete:bg-rose-500 dark:data-complete:text-white',
        ].join(' '),
        success: [
          'border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100/70',
          'dark:border-emerald-500/25 dark:bg-emerald-500/10 dark:text-emerald-300 dark:hover:bg-emerald-500/15',
          'data-complete:border-emerald-600 data-complete:bg-emerald-600 data-complete:text-white',
          'dark:data-complete:border-emerald-500 dark:data-complete:bg-emerald-500 dark:data-complete:text-white',
        ].join(' '),
        warning: [
          'border-orange-200 bg-orange-50 text-orange-700 hover:bg-orange-100/70',
          'dark:border-orange-500/25 dark:bg-orange-500/10 dark:text-orange-300 dark:hover:bg-orange-500/15',
          'data-complete:border-orange-600 data-complete:bg-orange-600 data-complete:text-white',
          'dark:data-complete:border-orange-500 dark:data-complete:bg-orange-500 dark:data-complete:text-white',
        ].join(' '),
        neutral: [
          'border-zinc-200 bg-zinc-50 text-zinc-800 hover:bg-zinc-100',
          'dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:bg-zinc-800',
          'data-complete:border-zinc-900 data-complete:bg-zinc-900 data-complete:text-white',
          'dark:data-complete:border-zinc-100 dark:data-complete:bg-zinc-100 dark:data-complete:text-zinc-900',
        ].join(' '),
      },
    },
    defaultVariants: {
      variant: 'danger',
    },
  },
);

type Variant = NonNullable<VariantProps<typeof holdButtonVariants>['variant']>;

const VARIANT_DEFAULTS: Record<
  Variant,
  { icon: LucideIcon; label: string; completeLabel: string }
> = {
  danger: { icon: Trash2, label: '长按确认清空', completeLabel: '已清空' },
  success: { icon: Check, label: '长按确认', completeLabel: '已完成' },
  warning: { icon: AlertTriangle, label: '长按确认重置', completeLabel: '已重置' },
  neutral: { icon: RotateCcw, label: '长按确认操作', completeLabel: '已确认' },
};

export interface HoldButtonProps
  extends
    Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'children'>,
    VariantProps<typeof holdButtonVariants> {
  children?: ReactNode;
  holdDuration?: number;
  holdingLabel?: ReactNode;
  completeLabel?: ReactNode;
  resetAfter?: number;
  onHoldComplete?: () => void;
}

type Phase = 'idle' | 'holding' | 'complete';

const HOLD_KEYS = new Set([' ', 'Enter']);
const LABEL_TRANSITION = { duration: 0.2, ease: EASE_OUT };
const DRAIN_MS = 300;
const LABEL_DELAY_MS = 150;
const POINTER_HIT_SLOP_PX = 16;

function DrawnCheck() {
  return (
    <svg aria-hidden="true" className="size-4" fill="none" viewBox="0 0 16 16">
      <motion.path
        animate={{ pathLength: 1 }}
        d="M3.5 8.5 6.5 11.5 12.5 4.5"
        initial={{ pathLength: 0 }}
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="2"
        transition={{ duration: 0.3, delay: 0.08, ease: EASE_OUT }}
      />
    </svg>
  );
}

export function HoldButton({
  className,
  variant = 'danger',
  holdDuration = 1100,
  holdingLabel = '继续按住确认…',
  completeLabel,
  resetAfter = 1800,
  onHoldComplete,
  children,
  type = 'button',
  disabled,
  onPointerDown,
  onPointerMove,
  onPointerUp,
  onPointerLeave,
  onPointerCancel,
  onLostPointerCapture,
  onKeyDown,
  onKeyUp,
  onBlur,
  ...props
}: HoldButtonProps) {
  const [phase, setPhase] = useState<Phase>('idle');
  const [showHoldingLabel, setShowHoldingLabel] = useState(false);
  const labelTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const phaseRef = useRef<Phase>('idle');
  const activePointerIdRef = useRef<number | null>(null);
  const progress = useMotionValue(0);
  const animationRef = useRef<AnimationPlaybackControls | null>(null);
  const resetRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onHoldCompleteRef = useRef(onHoldComplete);
  const shouldReduceMotion = useReducedMotion();
  const clipPath = useTransform(progress, (p) => `inset(0 ${(1 - p) * 100}% 0 0)`);

  const defaults = VARIANT_DEFAULTS[variant ?? 'danger'];
  const Icon = defaults.icon;

  useEffect(() => {
    onHoldCompleteRef.current = onHoldComplete;
  }, [onHoldComplete]);

  useEffect(
    () => () => {
      animationRef.current?.stop();
      if (labelTimerRef.current) clearTimeout(labelTimerRef.current);
      if (resetRef.current) clearTimeout(resetRef.current);
    },
    [],
  );

  const updatePhase = (next: Phase) => {
    phaseRef.current = next;
    setPhase(next);
    if (labelTimerRef.current) {
      clearTimeout(labelTimerRef.current);
      labelTimerRef.current = null;
    }
    if (next === 'holding') {
      labelTimerRef.current = setTimeout(() => setShowHoldingLabel(true), LABEL_DELAY_MS);
    } else {
      setShowHoldingLabel(false);
    }
  };

  const complete = () => {
    updatePhase('complete');
    onHoldCompleteRef.current?.();
    if (resetAfter > 0) {
      resetRef.current = setTimeout(() => {
        resetRef.current = null;
        progress.set(0);
        updatePhase('idle');
      }, resetAfter);
    }
  };

  const startHold = () => {
    if (phaseRef.current !== 'idle' || disabled) return;
    updatePhase('holding');
    animationRef.current?.stop();
    const remaining = (1 - progress.get()) * holdDuration;
    animationRef.current = animate(progress, 1, {
      duration: remaining / 1000,
      ease: 'linear',
      onComplete: () => {
        if (phaseRef.current === 'holding') complete();
      },
    });
  };

  const endHold = () => {
    if (phaseRef.current !== 'holding') return;
    updatePhase('idle');
    animationRef.current?.stop();
    animationRef.current = animate(progress, 0, {
      duration: shouldReduceMotion ? 0 : (progress.get() * DRAIN_MS) / 1000,
      ease: EASE_OUT,
    });
  };

  const releaseActivePointer = (el: HTMLButtonElement, pointerId: number) => {
    if (typeof el.hasPointerCapture === 'function' && el.hasPointerCapture(pointerId)) {
      try {
        el.releasePointerCapture(pointerId);
      } catch {
        // Ignore if capture was already lost
      }
    }
    activePointerIdRef.current = null;
    endHold();
  };

  const handlePointerDown = (e: PointerEvent<HTMLButtonElement>) => {
    onPointerDown?.(e);
    if (e.button !== 0 || disabled || phaseRef.current !== 'idle') return;
    if (activePointerIdRef.current !== null) return;
    activePointerIdRef.current = e.pointerId;
    if (typeof e.currentTarget.setPointerCapture === 'function') {
      try {
        e.currentTarget.setPointerCapture(e.pointerId);
      } catch {
        // Ignore synthetic pointer events without an active pointer
      }
    }
    startHold();
  };

  const handlePointerMove = (e: PointerEvent<HTMLButtonElement>) => {
    onPointerMove?.(e);
    if (activePointerIdRef.current !== e.pointerId) return;
    const rect = e.currentTarget.getBoundingClientRect();
    const isOutside =
      e.clientX < rect.left - POINTER_HIT_SLOP_PX ||
      e.clientX > rect.right + POINTER_HIT_SLOP_PX ||
      e.clientY < rect.top - POINTER_HIT_SLOP_PX ||
      e.clientY > rect.bottom + POINTER_HIT_SLOP_PX;
    if (isOutside) {
      releaseActivePointer(e.currentTarget, e.pointerId);
    }
  };

  const handleKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    onKeyDown?.(e);
    if (HOLD_KEYS.has(e.key)) {
      e.preventDefault();
      if (!e.repeat) startHold();
    }
  };

  const handleKeyUp = (e: KeyboardEvent<HTMLButtonElement>) => {
    onKeyUp?.(e);
    if (HOLD_KEYS.has(e.key)) endHold();
  };

  let label: ReactNode = children ?? defaults.label;
  if (phase === 'holding' && showHoldingLabel) {
    label = holdingLabel;
  } else if (phase === 'complete') {
    label = completeLabel ?? defaults.completeLabel;
  }

  const labelKey = phase === 'holding' && !showHoldingLabel ? 'idle' : phase;

  return (
    <button
      {...props}
      aria-disabled={phase === 'complete' || undefined}
      className={cn(holdButtonVariants({ variant }), className)}
      data-complete={phase === 'complete' || undefined}
      data-holding={phase === 'holding' || undefined}
      disabled={disabled}
      onBlur={(e) => {
        onBlur?.(e);
        if (activePointerIdRef.current === null) {
          endHold();
        }
      }}
      onKeyDown={handleKeyDown}
      onKeyUp={handleKeyUp}
      onLostPointerCapture={(e) => {
        onLostPointerCapture?.(e);
        if (activePointerIdRef.current === null || activePointerIdRef.current === e.pointerId) {
          activePointerIdRef.current = null;
          endHold();
        }
      }}
      onPointerCancel={(e) => {
        onPointerCancel?.(e);
        if (activePointerIdRef.current === null || activePointerIdRef.current === e.pointerId) {
          releaseActivePointer(e.currentTarget, e.pointerId);
        }
      }}
      onPointerDown={handlePointerDown}
      onPointerLeave={(e) => {
        onPointerLeave?.(e);
        if (activePointerIdRef.current === null) {
          endHold();
        }
      }}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => {
        onPointerUp?.(e);
        if (activePointerIdRef.current === null || activePointerIdRef.current === e.pointerId) {
          releaseActivePointer(e.currentTarget, e.pointerId);
        }
      }}
      type={type}
    >
      <motion.span
        aria-hidden="true"
        className="pointer-events-none absolute inset-0 bg-current/15 transition-opacity duration-150 group-data-complete/hold:opacity-0 dark:bg-current/20"
        style={{ clipPath }}
      />
      <span className="relative flex items-center justify-center overflow-hidden">
        <AnimatePresence initial={false} mode="popLayout">
          <motion.span
            animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
            className="inline-flex items-center gap-1.5 whitespace-nowrap"
            exit={{ opacity: 0, y: -8, filter: 'blur(2px)' }}
            initial={{ opacity: 0, y: 8, filter: 'blur(2px)' }}
            key={labelKey}
            transition={LABEL_TRANSITION}
          >
            {labelKey === 'complete' ? (
              <DrawnCheck />
            ) : (
              <Icon aria-hidden="true" className="size-3.5" />
            )}
            {label}
          </motion.span>
        </AnimatePresence>
      </span>
      <span aria-live="polite" className="sr-only">
        {phase === 'complete' ? (completeLabel ?? defaults.completeLabel) : ''}
      </span>
    </button>
  );
}
