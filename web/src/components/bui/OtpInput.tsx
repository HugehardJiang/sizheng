import { Check, LoaderCircle } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { SPRING_BOUNCY, SPRING_SNAPPY, prefersReducedMotion } from '../../lib/motion';
import { cn } from '../../lib/utils';
import { type OtpCellMetrics, computeOtpMetrics, sanitizeOtpValue } from './motionHelpers';

export type OtpVerifyResult = boolean | { ok: boolean; error?: string };

export interface OtpInputProps {
  length?: 6 | 8 | number;
  mode?: 'numeric' | 'alphanumeric';
  masked?: boolean;
  autoFocus?: boolean;
  foldable?: boolean;
  label?: string;
  headerLeft?: React.ReactNode;
  headerAction?: React.ReactNode;
  idleText?: React.ReactNode;
  checkingText?: string;
  successLabel?: string;
  successText?: React.ReactNode;
  defaultErrorText?: string;
  cooldownSec?: number;
  cooldownTotalSec?: number;
  onVerify: (code: string) => Promise<OtpVerifyResult> | OtpVerifyResult;
  onSuccess?: (code: string) => void;
  /** Fired when user pastes a value whose cleaned length does not equal `length` (for variable-length vault fallback). */
  onPasteOverflow?: (cleaned: string) => void;
  className?: string;
}

type OtpStatus = 'idle' | 'checking' | 'invalid' | 'verified';

export const OtpInput: React.FC<OtpInputProps> = ({
  length = 6,
  mode = 'numeric',
  masked = false,
  autoFocus = false,
  foldable = true,
  label = '验证码',
  headerLeft,
  headerAction,
  idleText,
  checkingText = '正在校验中…',
  successLabel = '校验通过',
  successText,
  defaultErrorText = '输入无效，请核对后重试',
  cooldownSec = 0,
  cooldownTotalSec = 30,
  onVerify,
  onSuccess,
  onPasteOverflow,
  className,
}) => {
  const inputId = useId();
  const [value, setValue] = useState('');
  const [focused, setFocused] = useState(false);
  const [status, setStatus] = useState<OtpStatus>('idle');
  const [errorText, setErrorText] = useState('');
  const [pastedBatch, setPastedBatch] = useState(false);
  const [shaking, setShaking] = useState(false);
  const shakeTimerRef = useRef<number | null>(null);
  const [metrics, setMetrics] = useState<OtpCellMetrics>(() => computeOtpMetrics(320, length));

  const triggerShake = () => {
    if (shakeTimerRef.current !== null) {
      window.clearTimeout(shakeTimerRef.current);
    }
    setShaking(false);
    window.requestAnimationFrame(() => {
      setShaking(true);
      shakeTimerRef.current = window.setTimeout(() => {
        setShaking(false);
        shakeTimerRef.current = null;
      }, 450);
    });
  };

  useEffect(() => {
    return () => {
      if (shakeTimerRef.current !== null) {
        window.clearTimeout(shakeTimerRef.current);
      }
    };
  }, []);

  const trayRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const verifyingRef = useRef(false);

  useLayoutEffect(() => {
    const tray = trayRef.current;
    if (!tray) return undefined;
    const update = () => {
      const innerW = tray.clientWidth - 10;
      setMetrics(computeOtpMetrics(innerW, length));
    };
    update();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(update);
    ro.observe(tray);
    return () => ro.disconnect();
  }, [length]);

  useEffect(() => {
    if (!autoFocus) return undefined;
    const timer = window.setTimeout(() => {
      inputRef.current?.focus();
    }, 60);
    return () => window.clearTimeout(timer);
  }, [autoFocus]);

  const isFolded = foldable && (status === 'checking' || status === 'verified');
  const isDisabled = status === 'checking' || status === 'verified' || cooldownSec > 0;
  const activeIndex = Math.min(value.length, length - 1);
  const totalCellsW = length * metrics.cellW + Math.max(0, length - 1) * metrics.gap;
  const reduced = prefersReducedMotion();

  const runVerify = async (candidate: string) => {
    if (verifyingRef.current) return;
    verifyingRef.current = true;
    setStatus('checking');
    setErrorText('');

    try {
      const res = await onVerify(candidate);
      const ok = typeof res === 'boolean' ? res : Boolean(res?.ok);
      if (ok) {
        setStatus('verified');
        onSuccess?.(candidate);
      } else {
        setStatus('invalid');
        setErrorText(
          (typeof res === 'object' && res?.error) ? res.error : defaultErrorText,
        );
        triggerShake();
        window.setTimeout(() => {
          inputRef.current?.focus();
        }, 40);
      }
    } catch (err) {
      setStatus('invalid');
      setErrorText(err instanceof Error ? err.message : defaultErrorText);
      triggerShake();
      window.setTimeout(() => {
        inputRef.current?.focus();
      }, 40);
    } finally {
      verifyingRef.current = false;
    }
  };

  const applyValue = (raw: string, fromPaste: boolean) => {
    if (status === 'checking' || status === 'verified' || cooldownSec > 0) return;

    if (fromPaste && onPasteOverflow) {
      const stripped =
        mode === 'numeric' ? raw.replace(/\D/g, '') : raw.replace(/\s+/g, '');
      if (stripped.length > 0 && stripped.length !== length) {
        onPasteOverflow(stripped);
        return;
      }
    }

    const next = sanitizeOtpValue(raw, mode, length);
    if (status === 'invalid') {
      setStatus('idle');
      setErrorText('');
    }
    setPastedBatch(fromPaste && next.length > 1);
    setValue(next);
    if (next.length === length) {
      void runVerify(next);
    }
  };

  const handleClear = () => {
    if (status === 'checking' || status === 'verified') return;
    setValue('');
    setStatus('idle');
    setErrorText('');
    setPastedBatch(false);
    inputRef.current?.focus();
  };

  const cooldownPct =
    cooldownSec > 0 ? Math.min(100, Math.max(0, (cooldownSec / Math.max(1, cooldownTotalSec)) * 100)) : 0;

  return (
    <div className={cn('space-y-2.5', className)}>
      {(headerLeft || headerAction || value.length > 0) && (
        <div className="flex items-center justify-between gap-2 px-0.5">
          <label
            htmlFor={inputId}
            className="text-xs font-medium text-zinc-700 dark:text-zinc-300"
          >
            {headerLeft ?? label}
          </label>
          <div className="flex items-center gap-1.5">
            {headerAction}
            {value.length > 0 && status !== 'checking' && status !== 'verified' && (
              <button
                type="button"
                onClick={handleClear}
                className="cursor-pointer rounded-md px-1.5 py-0.5 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
              >
                清空
              </button>
            )}
          </div>
        </div>
      )}

      {/* Outer elevated capsule tray */}
      <div
        ref={trayRef}
        data-folded={isFolded ? 'true' : undefined}
        data-invalid={status === 'invalid' ? 'true' : undefined}
        onClick={() => {
          if (!isDisabled) inputRef.current?.focus();
        }}
        className={cn(
          'relative flex w-full cursor-text items-center justify-center rounded-[19px] bg-white p-[5px] shadow-[0_0_0_1px_rgba(0,0,0,0.08),0_4px_14px_rgba(0,0,0,0.06)] dark:bg-zinc-900 dark:shadow-[0_0_0_1px_rgba(255,255,255,0.11),0_6px_20px_rgba(0,0,0,0.45)]',
          shaking && 'bui-otp-shake',
        )}
      >
        {/* Transparent native input overlay (16px font avoids iOS zoom) */}
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          inputMode={mode === 'numeric' ? 'numeric' : 'text'}
          autoComplete="one-time-code"
          autoCapitalize="off"
          autoCorrect="off"
          spellCheck={false}
          maxLength={length}
          aria-label={label}
          aria-invalid={status === 'invalid'}
          disabled={isDisabled}
          value={value}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          onChange={(e) => applyValue(e.target.value, false)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && status === 'invalid' && value.length === length) {
              e.preventDefault();
              void runVerify(value);
            }
          }}
          onPaste={(e) => {
            const text = e.clipboardData?.getData('text') ?? '';
            if (!text) return;
            e.preventDefault();
            applyValue(text, true);
          }}
          className="absolute inset-0 z-20 h-full w-full cursor-text bg-transparent text-[16px] text-transparent caret-transparent opacity-0 outline-none disabled:cursor-default"
        />

        {/* Cells row */}
        <div
          className="relative flex items-center justify-center"
          style={{
            width: totalCellsW,
            height: metrics.cellH,
          }}
        >
          {/* Gliding inset focus ring */}
          {!isFolded && (focused || status === 'invalid') && (
            <motion.span
              aria-hidden="true"
              initial={false}
              animate={{
                x: activeIndex * (metrics.cellW + metrics.gap),
              }}
              transition={reduced ? { duration: 0 } : SPRING_SNAPPY}
              style={{
                width: metrics.cellW,
                height: metrics.cellH,
              }}
              className={cn(
                'pointer-events-none absolute top-0 left-0 z-10 rounded-[14px] ring-[1.5px] ring-inset',
                status === 'invalid'
                  ? 'ring-rose-500 dark:ring-rose-400'
                  : 'ring-zinc-950 dark:ring-zinc-100',
              )}
            />
          )}

          {Array.from({ length }).map((_, idx) => {
            const ch = value[idx] ?? '';
            const isActive = !isFolded && focused && idx === activeIndex;
            const foldDelay = reduced
              ? 0
              : isFolded
                ? (length - idx) * 0.012
                : idx * 0.016;
            const isFirst = idx === 0;
            const cellWidth = isFolded ? (isFirst ? totalCellsW : 0) : metrics.cellW;
            const cellMarginLeft = isFolded || isFirst ? 0 : metrics.gap;
            const cellOpacity = isFolded && !isFirst ? 0 : 1;

            return (
              <motion.div
                key={idx}
                initial={false}
                animate={{
                  width: cellWidth,
                  marginLeft: cellMarginLeft,
                  opacity: cellOpacity,
                }}
                transition={
                  reduced
                    ? { duration: 0 }
                    : { ...SPRING_SNAPPY, delay: foldDelay }
                }
                style={{
                  height: metrics.cellH,
                }}
                className={cn(
                  'relative flex shrink-0 items-center justify-center overflow-hidden rounded-[14px] font-semibold tabular-nums transition-colors duration-150',
                  length > 6 ? 'text-[17px]' : 'text-[19px]',
                  status === 'verified' && isFirst
                    ? 'bg-[#179c4c] text-white'
                    : status === 'invalid'
                      ? 'bg-rose-500/[0.08] text-rose-600 dark:bg-rose-400/15 dark:text-rose-400'
                      : ch
                        ? 'bg-zinc-100 text-zinc-950 dark:bg-zinc-800 dark:text-zinc-50'
                        : 'bg-zinc-100/80 text-zinc-900 dark:bg-zinc-800/60 dark:text-zinc-100',
                )}
              >
                {/* Folded checking / verified face inside cell 0 */}
                {isFirst && isFolded ? (
                  <AnimatePresence mode="wait" initial={false}>
                    {status === 'checking' ? (
                      <motion.span
                        key="checking-face"
                        initial={{ opacity: 0, filter: 'blur(3px)', scale: 0.92 }}
                        animate={{ opacity: 1, filter: 'blur(0px)', scale: 1 }}
                        exit={{ opacity: 0, filter: 'blur(3px)', scale: 0.92 }}
                        transition={{ duration: reduced ? 0 : 0.16 }}
                        className="inline-flex items-center gap-2 text-[13px] font-semibold text-zinc-800 dark:text-zinc-100"
                      >
                        <LoaderCircle aria-hidden="true" className="size-4 animate-spin" />
                        <span>{checkingText}</span>
                      </motion.span>
                    ) : (
                      <motion.span
                        key="verified-face"
                        initial={{ opacity: 0, scale: 0.9 }}
                        animate={{ opacity: 1, scale: 1 }}
                        transition={reduced ? { duration: 0 } : SPRING_BOUNCY}
                        className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-white"
                      >
                        <motion.span
                          initial={
                            reduced
                              ? undefined
                              : { filter: 'blur(4px)', scale: 0.4, rotate: -40 }
                          }
                          animate={{ filter: 'blur(0px)', scale: 1, rotate: 0 }}
                          transition={reduced ? { duration: 0 } : SPRING_BOUNCY}
                          className="inline-flex"
                        >
                          <Check aria-hidden="true" strokeWidth={2.5} className="size-4" />
                        </motion.span>
                        <span>{successLabel}</span>
                      </motion.span>
                    )}
                  </AnimatePresence>
                ) : (
                  <>
                    <AnimatePresence initial={false} mode="popLayout">
                      {ch && (
                        <motion.span
                          key={`${idx}-${ch}`}
                          initial={
                            reduced
                              ? { opacity: 1 }
                              : { opacity: 0, filter: 'blur(5px)', scale: 0.55, y: '45%' }
                          }
                          animate={{ opacity: 1, filter: 'blur(0px)', scale: 1, y: '0%' }}
                          exit={
                            reduced
                              ? { opacity: 0 }
                              : { opacity: 0, scale: 0.65, y: '-25%' }
                          }
                          transition={
                            reduced
                              ? { duration: 0 }
                              : {
                                  ...SPRING_SNAPPY,
                                  delay: pastedBatch ? idx * 0.035 : 0,
                                }
                          }
                          className="block leading-none"
                        >
                          {masked ? '•' : ch}
                        </motion.span>
                      )}
                    </AnimatePresence>

                    {isActive && !ch && (
                      <span
                        aria-hidden="true"
                        className="bui-otp-caret h-[18px] w-[2px] rounded-full bg-zinc-950 dark:bg-zinc-50"
                      />
                    )}
                  </>
                )}
              </motion.div>
            );
          })}
        </div>
      </div>

      {/* Cooldown progress bar */}
      {cooldownSec > 0 && (
        <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
          <div
            className="h-full rounded-full bg-amber-500 transition-[width] duration-200"
            style={{ width: `${cooldownPct}%` }}
          />
        </div>
      )}

      {/* Status caption */}
      <div className="min-h-4 px-0.5 text-center text-[11px] leading-relaxed">
        {status === 'invalid' ? (
          <span className="font-medium text-rose-600 dark:text-rose-400">{errorText}</span>
        ) : status === 'verified' ? (
          <span className="font-medium text-emerald-700 dark:text-emerald-400">
            {successText ?? successLabel}
          </span>
        ) : status === 'checking' ? (
          <span className="text-zinc-500 dark:text-zinc-400">{checkingText}</span>
        ) : idleText ? (
          <span className="text-zinc-500 dark:text-zinc-400">{idleText}</span>
        ) : null}
      </div>
    </div>
  );
};
