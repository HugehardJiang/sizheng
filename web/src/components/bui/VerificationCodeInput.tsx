import { Check, LoaderCircle } from 'lucide-react';
import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { cn } from '../../lib/utils';

export type VerificationVerifyResult = boolean | { ok: boolean; error?: string };

export interface VerificationCodeInputProps {
  length?: number;
  masked?: boolean;
  autoFocus?: boolean;
  label?: string;
  headerLeft?: React.ReactNode;
  headerAction?: React.ReactNode;
  idleText?: React.ReactNode;
  checkingText?: React.ReactNode;
  successLabel?: React.ReactNode;
  successText?: React.ReactNode;
  defaultErrorText?: string;
  cooldownSec?: number;
  cooldownTotalSec?: number;
  onVerify: (code: string) => Promise<VerificationVerifyResult> | VerificationVerifyResult;
  onSuccess?: (code: string) => void;
  className?: string;
}

type VerifyStatus = 'idle' | 'checking' | 'error' | 'success';

const BUI_EASE: [number, number, number, number] = [0.23, 1, 0.32, 1];
const NON_DIGIT_RE = /\D/g;

const ACTION_BTN_CLASS = cn(
  'relative flex h-6 shrink-0 items-center rounded-md px-2 text-[12px] font-medium text-neutral-900 transition-[background-color,opacity] duration-150 after:absolute after:inset-x-0 after:-inset-y-2.5 hover:bg-neutral-900/5 dark:text-neutral-50 dark:hover:bg-white/10',
  'outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 dark:focus-visible:ring-white',
);

const FADE_IN = { opacity: 1 };
const FADE_OUT = { opacity: 0 };
const NOTE_TRANSITION = { duration: 0.2, ease: BUI_EASE };

const DIGIT_EXIT_VARIANTS = {
  exit: (delay: number) => ({
    opacity: 0,
    transition: {
      duration: delay > 0 ? 0.15 : 0,
      delay,
    },
  }),
};

interface DigitSlotProps {
  digit: string;
  masked: boolean;
  index: number;
  length: number;
  status: VerifyStatus;
  active: boolean;
  caret: boolean;
  divider: boolean;
  enterDelay: number | null;
  exitDelay: number;
  pillWidth: number;
  slotWidth: number;
  slotHeight: number;
  gap: number;
  dividerWidth: number;
}

interface SlotMetrics {
  slotWidth: number;
  slotHeight: number;
  gap: number;
  dividerWidth: number;
}

function getInitialSlotMetrics(length: number): SlotMetrics {
  return length > 6
    ? { slotWidth: 26, slotHeight: 42, gap: 4, dividerWidth: 11 }
    : { slotWidth: 36, slotHeight: 48, gap: 5, dividerWidth: 14 };
}

function computeSlotMetrics(boxWidth: number, length: number, dividerIndex: number): SlotMetrics {
  const usable = Math.max(180, boxWidth - 24);
  const gap =
    length > 6 ? (boxWidth < 310 ? 3.5 : boxWidth < 360 ? 4.5 : 6) : boxWidth < 300 ? 4.5 : 6;
  const dividerWidth =
    dividerIndex > 0
      ? length > 6
        ? boxWidth < 310
          ? 10
          : boxWidth < 360
            ? 13
            : 16
        : boxWidth < 300
          ? 12
          : 18
      : 0;
  const minSlot = length > 6 ? 21 : 28;
  const maxSlot = length > 6 ? 36 : 44;
  const nonSlot = (length - 1) * gap + (dividerIndex > 0 ? dividerWidth + gap : 0);
  const slotWidth = Math.min(maxSlot, Math.max(minSlot, Math.floor((usable - nonSlot) / length)));
  const maxSlotH = boxWidth < 300 ? 44 : boxWidth < 360 ? 48 : 52;
  const slotHeight = Math.min(maxSlotH, Math.max(38, Math.round(slotWidth * 1.42)));
  return { slotWidth, slotHeight, gap, dividerWidth };
}

function slotRadius(index: number, total: number, isSuccess: boolean, baseRadius: string): string {
  if (!isSuccess) return baseRadius;
  if (total === 1) return '20px';
  if (index === 0) return '20px 0 0 20px';
  if (index === total - 1) return '0 20px 20px 0';
  return '0';
}

const DigitSlot: React.FC<DigitSlotProps> = ({
  digit,
  masked,
  index,
  length,
  status,
  active,
  caret,
  divider,
  enterDelay,
  exitDelay,
  pillWidth,
  slotWidth,
  slotHeight,
  gap,
  dividerWidth,
}) => {
  const isSuccess = status === 'success';
  const isCompact = slotWidth <= 29;

  const style: React.CSSProperties = {
    width: isSuccess ? pillWidth / length : slotWidth,
    height: isSuccess ? 40 : slotHeight,
    borderRadius: slotRadius(index, length, isSuccess, isCompact ? '10px' : '12px'),
    marginLeft: isSuccess || index === 0 ? 0 : gap,
    transitionDelay: isSuccess ? '0ms, 0ms, 0ms, 0ms, 180ms, 180ms, 180ms' : undefined,
  };

  return (
    <>
      {divider && (
        <span
          aria-hidden="true"
          className="flex items-center justify-center transition-[width,margin,opacity] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none"
          style={{
            width: isSuccess ? 0 : dividerWidth,
            marginLeft: isSuccess ? 0 : gap,
            opacity: isSuccess ? 0 : 1,
          }}
        >
          <span className="h-px w-2.5 shrink-0 bg-neutral-300 dark:bg-neutral-600" />
        </span>
      )}
      <div
        className={cn(
          'relative flex shrink-0 items-center justify-center overflow-hidden font-medium tabular-nums',
          length <= 6
            ? isCompact
              ? 'text-[20px]'
              : 'text-[22px]'
            : isCompact
              ? 'text-[18px]'
              : 'text-[20px]',
          'transition-[width,height,border-radius,margin,background-color,color,box-shadow] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-[background-color,color,box-shadow]',
          status === 'success'
            ? 'bg-neutral-900 text-white dark:bg-neutral-50 dark:text-neutral-900'
            : status === 'error'
              ? 'bg-red-500/[0.07] text-red-600 ring-1 ring-red-500/30 dark:bg-red-400/10 dark:text-red-400 dark:ring-red-400/30'
              : active
                ? 'bg-white text-neutral-950 ring-[1.5px] ring-neutral-900 shadow-[0_1px_3px_rgb(0_0_0/0.08)] dark:bg-neutral-800 dark:text-neutral-50 dark:ring-neutral-100'
                : digit
                  ? 'bg-neutral-900/[0.055] text-neutral-950 ring-1 ring-neutral-900/[0.08] dark:bg-white/[0.08] dark:text-neutral-50 dark:ring-white/10'
                  : 'bg-neutral-900/[0.035] text-neutral-900 ring-1 ring-transparent dark:bg-white/[0.05] dark:text-neutral-50',
        )}
        style={style}
      >
        <AnimatePresence custom={exitDelay} initial={false}>
          {digit && (
            <motion.span
              key={`${index}-${digit}`}
              animate={{ opacity: isSuccess ? 0 : 1, y: '0%' }}
              className="absolute"
              exit="exit"
              initial={enterDelay !== null ? { opacity: 0, y: '40%' } : false}
              transition={{
                duration: isSuccess ? 0.15 : 0.22,
                ease: BUI_EASE,
                delay: isSuccess ? 0 : (enterDelay ?? 0),
              }}
              variants={DIGIT_EXIT_VARIANTS}
            >
              <span
                className={cn(
                  'block transition-opacity duration-150',
                  status === 'checking' && 'opacity-60',
                )}
              >
                {masked ? '•' : digit}
              </span>
            </motion.span>
          )}
        </AnimatePresence>

        {caret && (
          <motion.span
            animate={{ opacity: [1, 1, 0, 0] }}
            aria-hidden="true"
            className={cn(
              'w-[1.5px] rounded-full bg-neutral-900 dark:bg-neutral-50',
              isCompact ? 'h-5' : 'h-6',
            )}
            transition={{
              duration: 1,
              times: [0, 0.5, 0.5, 1],
              repeat: Number.POSITIVE_INFINITY,
            }}
          />
        )}
      </div>
    </>
  );
};

export const VerificationCodeInput: React.FC<VerificationCodeInputProps> = ({
  length = 6,
  masked = false,
  autoFocus = false,
  label = '验证码',
  headerLeft,
  headerAction,
  idleText = '输入完整数字后将自动开始校验',
  checkingText = '正在校验中…',
  successLabel = 'Verified',
  successText = '校验通过',
  defaultErrorText = '校验未通过，请重新输入',
  cooldownSec = 0,
  cooldownTotalSec = 30,
  onVerify,
  onSuccess,
  className,
}) => {
  const uid = useId();
  const [code, setCode] = useState('');
  const [status, setStatus] = useState<VerifyStatus>('idle');
  const [noteState, setNoteState] = useState<{ kind: 'error' | null; text?: string }>({
    kind: null,
  });
  const [focused, setFocused] = useState(false);
  const [entryAnim, setEntryAnim] = useState<{ from: number; stagger: boolean }>({
    from: 0,
    stagger: false,
  });
  const [staggerExit, setStaggerExit] = useState(false);
  const [pillWidth, setPillWidth] = useState(140);
  const [slotMetrics, setSlotMetrics] = useState<SlotMetrics>(() => getInitialSlotMetrics(length));

  const inputRef = useRef<HTMLInputElement>(null);
  const noteRef = useRef<HTMLParagraphElement>(null);
  const boxRef = useRef<HTMLDivElement>(null);
  const slotsRef = useRef<HTMLDivElement>(null);
  const pillLabelRef = useRef<HTMLSpanElement>(null);
  const verifyEpochRef = useRef(0);
  const timersRef = useRef<number[]>([]);

  const isSuccess = status === 'success';
  const isLocked = status === 'checking' || status === 'success' || cooldownSec > 0;
  const dividerIndex = length % 2 === 0 && length > 3 ? length / 2 : 0;

  useLayoutEffect(() => {
    const box = boxRef.current;
    if (!box) return;

    const update = () => {
      const width = box.clientWidth;
      if (width <= 0) return;
      const next = computeSlotMetrics(width, length, dividerIndex);
      setSlotMetrics((prev) =>
        prev.slotWidth === next.slotWidth &&
        prev.slotHeight === next.slotHeight &&
        prev.gap === next.gap &&
        prev.dividerWidth === next.dividerWidth
          ? prev
          : next,
      );
    };

    update();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(update);
    ro.observe(box);
    return () => ro.disconnect();
  }, [length, dividerIndex]);

  useLayoutEffect(() => {
    if (pillLabelRef.current) {
      setPillWidth(Math.max(120, pillLabelRef.current.offsetWidth + 44));
    }
  }, [successLabel]);

  useEffect(() => {
    const refEpoch = verifyEpochRef;
    const timers = timersRef;
    return () => {
      refEpoch.current += 1;
      for (const tid of timers.current) {
        window.clearTimeout(tid);
      }
    };
  }, []);

  const schedule = (fn: () => void, ms: number) => {
    const tid = window.setTimeout(fn, ms);
    timersRef.current.push(tid);
  };

  const clampCaretToEnd = () => {
    const el = inputRef.current;
    if (el && el.selectionStart !== el.value.length) {
      el.setSelectionRange(el.value.length, el.value.length);
    }
  };

  const runVerify = async (candidate: string) => {
    const epoch = ++verifyEpochRef.current;
    setStatus('checking');
    setNoteState({ kind: null });

    let ok: boolean;
    let errorMsg: string | undefined;
    try {
      const rawRes = await onVerify(candidate);
      if (typeof rawRes === 'boolean') {
        ok = rawRes;
      } else {
        ok = rawRes.ok;
        errorMsg = rawRes.error;
      }
    } catch (err) {
      ok = false;
      errorMsg = err instanceof Error ? err.message : undefined;
    }

    if (epoch !== verifyEpochRef.current) return;

    if (ok) {
      setStatus('success');
      noteRef.current?.focus({ preventScroll: true });
      onSuccess?.(candidate);
      return;
    }

    setStatus('error');
    setNoteState({ kind: 'error', text: errorMsg || defaultErrorText });

    const reduced =
      typeof window !== 'undefined' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (!reduced) {
      slotsRef.current?.animate?.(
        [
          { translate: '0' },
          { translate: '-6px' },
          { translate: '5px' },
          { translate: '-3px' },
          { translate: '2px' },
          { translate: '0' },
        ],
        {
          duration: 360,
          easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
        },
      );
    }

    schedule(() => {
      setStaggerExit(true);
      setCode('');
      setStatus('idle');
      inputRef.current?.focus({ preventScroll: true });
    }, 520);
  };

  const activeIndex = Math.min(code.length, length - 1);
  const digits = Array.from({ length }, (_, idx) => code[idx] ?? '');

  let footerNote: { key: string; content: React.ReactNode; isError?: boolean };
  if (status === 'checking') {
    footerNote = {
      key: 'checking',
      content: (
        <>
          <LoaderCircle
            aria-hidden="true"
            className="size-3 shrink-0 animate-spin motion-reduce:animate-none"
          />
          <span className="block min-w-0 truncate">{checkingText}</span>
        </>
      ),
    };
  } else if (status === 'success') {
    footerNote = {
      key: 'success',
      content: (
        <span className="block min-w-0 truncate text-neutral-900 dark:text-neutral-50">
          {successText}
        </span>
      ),
    };
  } else if (noteState.kind === 'error') {
    footerNote = {
      key: `error-${noteState.text ?? ''}`,
      content: <span className="block min-w-0 truncate">{noteState.text || defaultErrorText}</span>,
      isError: true,
    };
  } else {
    footerNote = {
      key: 'idle',
      content: <span className="block min-w-0 truncate">{idleText}</span>,
    };
  }

  return (
    <MotionConfig reducedMotion="user">
      <section
        aria-labelledby={`${uid}-title`}
        className={cn(
          'w-full rounded-[22px] bg-[#efefef] p-1 text-neutral-900 [--tray:#efefef]',
          'dark:bg-[#1c1c1c] dark:text-neutral-50 dark:[--tray:#1c1c1c]',
          className,
        )}
      >
        <header className="flex h-9 items-center gap-2 pr-1.5 pl-3 sm:h-10">
          <h3 className="min-w-0 flex-1 truncate text-[13px] font-medium" id={`${uid}-title`}>
            {headerLeft ?? label}
          </h3>
          {headerAction && (
            <div
              aria-hidden={isSuccess}
              className={cn(ACTION_BTN_CLASS, 'px-0', isSuccess && 'pointer-events-none opacity-0')}
            >
              {headerAction}
            </div>
          )}
        </header>

        <div
          ref={boxRef}
          className={cn(
            'relative flex h-[76px] items-center justify-center overflow-hidden rounded-[18px] bg-white px-2.5 ring-1 ring-black/[0.08] min-[360px]:h-[82px] min-[420px]:h-[94px] sm:px-3.5 dark:bg-neutral-900 dark:ring-white/10',
            'shadow-[0_1px_2px_rgb(0_0_0/0.04),0_6px_20px_-10px_rgb(0_0_0/0.12)]',
            'transition-shadow duration-150 has-[input:focus]:ring-black/[0.14] dark:has-[input:focus]:ring-white/20',
          )}
        >
          <div ref={slotsRef} className="relative flex items-center">
            <span
              aria-hidden="true"
              className={cn(
                'absolute top-1/2 left-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-neutral-900 dark:bg-neutral-50',
                'transition-opacity duration-150',
                isSuccess ? 'opacity-100 delay-200' : 'opacity-0',
              )}
              style={{
                width: pillWidth,
                height: 40,
              }}
            />

            {digits.map((digit, idx) => (
              <DigitSlot
                key={idx}
                active={focused && status === 'idle' && cooldownSec <= 0 && idx === activeIndex}
                caret={focused && status === 'idle' && cooldownSec <= 0 && idx === code.length}
                digit={digit}
                divider={dividerIndex > 0 && idx === dividerIndex}
                dividerWidth={slotMetrics.dividerWidth}
                enterDelay={entryAnim.stagger ? 0.04 * Math.max(0, idx - entryAnim.from) : null}
                exitDelay={staggerExit ? (length - 1 - idx) * 0.03 : 0}
                gap={slotMetrics.gap}
                index={idx}
                length={length}
                masked={masked}
                pillWidth={pillWidth}
                slotHeight={slotMetrics.slotHeight}
                slotWidth={slotMetrics.slotWidth}
                status={status}
              />
            ))}

            <span
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute inset-0 flex items-center justify-center',
                'transition-[opacity,filter] duration-200 ease-out',
                isSuccess
                  ? 'opacity-100 blur-0 delay-300 motion-reduce:delay-0'
                  : 'opacity-0 blur-[2px]',
              )}
            >
              <span
                ref={pillLabelRef}
                className="flex items-center gap-1.5 whitespace-nowrap text-[14px] font-medium text-white dark:text-neutral-900"
              >
                <Check aria-hidden="true" className="size-4" strokeWidth={2.5} />
                {successLabel}
              </span>
            </span>
          </div>

          <input
            ref={inputRef}
            aria-describedby={`${uid}-note`}
            aria-invalid={status === 'error'}
            aria-label={label}
            autoComplete="one-time-code"
            autoFocus={autoFocus}
            className={cn(
              'absolute inset-0 w-full rounded-[18px] bg-transparent text-base text-transparent caret-transparent outline-none selection:bg-transparent',
              isLocked && 'pointer-events-none',
            )}
            disabled={isLocked}
            inputMode="numeric"
            maxLength={length}
            onBlur={() => setFocused(false)}
            onChange={(e) => {
              if (isLocked) return;
              const nextVal = e.target.value.replace(NON_DIGIT_RE, '').slice(0, length);
              const pasted = nextVal.length - code.length > 1;
              setEntryAnim({ from: code.length, stagger: pasted });
              setStaggerExit(false);
              setCode(nextVal);
              if (nextVal.length > 0 && noteState.kind === 'error') {
                setNoteState({ kind: null });
              }
              if (nextVal.length === length) {
                schedule(
                  () => {
                    void runVerify(nextVal);
                  },
                  pasted ? 0.04 * nextVal.length * 1000 + 120 : 0,
                );
              }
            }}
            onFocus={() => {
              setFocused(true);
              clampCaretToEnd();
            }}
            onSelect={clampCaretToEnd}
            pattern="[0-9]*"
            readOnly={isLocked}
            spellCheck={false}
            type="text"
            value={code}
          />
        </div>

        <div className="flex h-8 items-center gap-2 pr-1.5 pl-3 text-[12px]">
          <p
            ref={noteRef}
            aria-live="polite"
            className="relative flex min-w-0 flex-1 items-center outline-none"
            id={`${uid}-note`}
            tabIndex={-1}
          >
            <AnimatePresence initial={false} mode="wait">
              <motion.span
                key={footerNote.key}
                animate={FADE_IN}
                className={cn(
                  'flex w-full min-w-0 items-center gap-1.5 overflow-hidden',
                  footerNote.isError
                    ? 'text-red-600 dark:text-red-400'
                    : 'text-neutral-600 dark:text-neutral-400',
                )}
                exit={FADE_OUT}
                initial={FADE_OUT}
                transition={NOTE_TRANSITION}
              >
                {footerNote.content}
              </motion.span>
            </AnimatePresence>
          </p>

          <AnimatePresence initial={false} mode="popLayout">
            {!isSuccess && cooldownSec > 0 && (
              <motion.span
                key="cooldown"
                animate={FADE_IN}
                className="relative flex h-6 shrink-0 items-center whitespace-nowrap px-2 text-neutral-600 tabular-nums dark:text-neutral-400"
                exit={FADE_OUT}
                initial={FADE_OUT}
                transition={NOTE_TRANSITION}
              >
                冷却 {Math.floor(cooldownSec / 60)}:{String(cooldownSec % 60).padStart(2, '0')}
                <span
                  aria-hidden="true"
                  className="absolute inset-x-2 bottom-0.5 h-px origin-left bg-neutral-900/15 transition-[scale] duration-1000 ease-linear motion-reduce:transition-none dark:bg-white/15"
                  style={{
                    scale: `${Math.min(1, cooldownSec / Math.max(1, cooldownTotalSec))} 1`,
                  }}
                />
              </motion.span>
            )}
          </AnimatePresence>
        </div>
      </section>
    </MotionConfig>
  );
};
