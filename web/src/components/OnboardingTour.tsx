import { ArrowRight, CheckCircle2, Sparkles, X } from 'lucide-react';
import { motion } from 'motion/react';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { EASE_OUT, FOCUS_RING, prefersReducedMotion } from '../lib/motion';
import { cn } from '../lib/utils';
import { playSoftClick } from '../utils/sound';
import { Button } from './bui';

export type TourStepId =
  | 'cloze-toggle'
  | 'cloze-reveal'
  | 'start-practice'
  | 'practice-answer'
  | 'practice-feedback'
  | 'open-radar'
  | 'radar-opened';

export interface OnboardingTourProps {
  open: boolean;
  step: TourStepId;
  soundEnabled: boolean;
  onAdvance: () => void;
  onSkip: () => void;
  onComplete: () => void;
}

interface TourStepConfig {
  stepNum: number;
  selector: string;
  title: string;
  description: string;
  actionHint?: string;
  manualNextLabel?: string;
  padding: number;
  radius: number;
  noScroll?: boolean;
  noDimBackdrop?: boolean;
}

interface RectBox {
  top: number;
  left: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

const TOTAL_USER_STEPS = 5;

const TOUR_STEPS: Record<TourStepId, TourStepConfig> = {
  'cloze-toggle': {
    stepNum: 1,
    selector: '[data-tour="cloze-toggle"]',
    title: '开启挖空自测',
    description: '先背核心要点，再刷题效率翻倍。点一下高亮按钮，把关键词盖住自测。',
    actionHint: '直接点击上方高亮按钮',
    padding: 6,
    radius: 12,
  },
  'cloze-reveal': {
    stepNum: 2,
    selector: '[data-tour="first-cloze"]',
    title: '点开遮罩核对关键词',
    description: '先在心里默背被遮住的内容，再点击高亮的粒子遮罩核对原文。',
    actionHint: '点一下高亮粒子遮罩试试',
    padding: 6,
    radius: 8,
  },
  'start-practice': {
    stepNum: 3,
    selector: '[data-tour="start-practice"]',
    title: '趁热打铁刷本节题',
    description: '要点记熟后直接点这里刷本节配套题目，巩固刚刚背过的考点。',
    actionHint: '点击高亮按钮进入刷题',
    padding: 6,
    radius: 12,
  },
  'practice-answer': {
    stepNum: 4,
    selector: '[data-tour="practice-options"]',
    title: '实操试答 1 道题',
    description: '随便点选一个选项体验即时反馈——引导期间试答不会写入正式成绩和错题本。',
    actionHint: '点选任意选项查看即时解析',
    padding: 8,
    radius: 16,
  },
  'practice-feedback': {
    stepNum: 4,
    selector: '[data-tour="practice-feedback"]',
    title: '即时解析与错题闭环',
    description:
      '答完立即显示考点精讲与原笔记定位；正式刷题答错会自动收进「错题复习」，连续答对 2 次才会移出。',
    manualNextLabel: '下一步',
    padding: 8,
    radius: 16,
  },
  'open-radar': {
    stepNum: 5,
    selector: '[data-tour="radar-btn"]',
    title: '打开学习雷达',
    description: '点一下顶栏「学习雷达」，随时查看全局掌握度、薄弱章节，并一键跳转复习。',
    actionHint: '点击顶栏高亮图标',
    padding: 6,
    radius: 10,
    noScroll: true,
  },
  'radar-opened': {
    stepNum: 5,
    selector: '[data-tour="radar-panel"]',
    title: '实操完成，开始备考！',
    description:
      '顶部可随时切换「学习刷题 / 全真模考 / 错题复习」，右上角「备份与设置」支持导出数据或重温本教程。',
    manualNextLabel: '开始备考',
    padding: 0,
    radius: 16,
    noScroll: true,
    noDimBackdrop: true,
  },
};

function readViewportSize(): { vw: number; vh: number } {
  return {
    vw: typeof window !== 'undefined' ? window.innerWidth : 1280,
    vh: typeof window !== 'undefined' ? window.innerHeight : 800,
  };
}

function viewportsEqual(a: { vw: number; vh: number }, b: { vw: number; vh: number }): boolean {
  return a.vw === b.vw && a.vh === b.vh;
}

function rectsEqual(a: RectBox | null, b: RectBox | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (
    Math.abs(a.top - b.top) <= 0.5 &&
    Math.abs(a.left - b.left) <= 0.5 &&
    Math.abs(a.right - b.right) <= 0.5 &&
    Math.abs(a.bottom - b.bottom) <= 0.5
  );
}

function readElementRect(el: HTMLElement): RectBox | null {
  const r = el.getBoundingClientRect();
  if (r.width <= 0 || r.height <= 0) return null;
  return {
    top: r.top,
    left: r.left,
    right: r.right,
    bottom: r.bottom,
    width: r.width,
    height: r.height,
  };
}

function scrollTargetIntoView(el: HTMLElement) {
  const rect = el.getBoundingClientRect();
  const vh = window.innerHeight;
  const headerGuard = 72;
  const bottomGuard = 180;
  if (rect.top >= headerGuard && rect.bottom <= vh - bottomGuard) return;

  const targetTop =
    rect.height > vh * 0.45
      ? window.scrollY + rect.top - headerGuard - 12
      : window.scrollY +
        rect.top -
        Math.max(headerGuard + 12, (vh - bottomGuard - rect.height) / 2);

  window.scrollTo({
    top: Math.max(0, Math.round(targetTop)),
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  });
}

const OnboardingTourOverlay: React.FC<{
  step: TourStepId;
  soundEnabled: boolean;
  onAdvance: () => void;
  onSkip: () => void;
  onComplete: () => void;
}> = ({ step, soundEnabled, onAdvance, onSkip, onComplete }) => {
  const maskId = useId();
  const config = TOUR_STEPS[step];
  const popoverRef = useRef<HTMLDivElement>(null);

  const [targetRect, setTargetRect] = useState<RectBox | null>(null);
  const [viewport, setViewport] = useState<{ vw: number; vh: number }>(() => readViewportSize());
  const [popoverSize, setPopoverSize] = useState<{ width: number; height: number }>({
    width: 340,
    height: 190,
  });
  const [fallbackReady, setFallbackReady] = useState(false);
  const [nudgeTick, setNudgeTick] = useState(0);

  // Measure target rect + track resize/scroll/layout settle using rAF & ResizeObserver only
  useEffect(() => {
    let cancelled = false;
    let targetEl: HTMLElement | null = null;
    let resizeObs: ResizeObserver | null = null;
    let waitRaf = 0;
    let settleRaf = 0;
    let scrolledOnce = false;

    const measure = () => {
      if (cancelled) return;
      const nextViewport = readViewportSize();
      setViewport((prev) => (viewportsEqual(prev, nextViewport) ? prev : nextViewport));

      const found =
        targetEl && targetEl.isConnected
          ? targetEl
          : document.querySelector<HTMLElement>(config.selector);
      if (found) {
        targetEl = found;
        const box = readElementRect(found);
        setTargetRect((prev) => (rectsEqual(prev, box) ? prev : box));
      } else {
        targetEl = null;
        setTargetRect((prev) => (prev === null ? prev : null));
      }

      if (popoverRef.current) {
        const pr = popoverRef.current.getBoundingClientRect();
        if (pr.width > 0 && pr.height > 0) {
          setPopoverSize((prev) =>
            Math.abs(prev.width - pr.width) > 1 || Math.abs(prev.height - pr.height) > 1
              ? { width: pr.width, height: pr.height }
              : prev,
          );
        }
      }
    };

    const attachTargetObservers = (el: HTMLElement) => {
      if (typeof ResizeObserver !== 'undefined') {
        resizeObs = new ResizeObserver(measure);
        resizeObs.observe(el);
        if (popoverRef.current) {
          resizeObs.observe(popoverRef.current);
        }
      }
      if (!scrolledOnce && !config.noScroll) {
        scrolledOnce = true;
        scrollTargetIntoView(el);
      }
      // Re-measure across ~320ms while smooth scroll / Framer transitions settle
      const startTs = performance.now();
      const follow = (now: number) => {
        if (cancelled) return;
        measure();
        if (now - startTs < 320) {
          settleRaf = window.requestAnimationFrame(follow);
        }
      };
      settleRaf = window.requestAnimationFrame(follow);
    };

    let attempts = 0;
    const locate = () => {
      if (cancelled) return;
      const el = document.querySelector<HTMLElement>(config.selector);
      if (el) {
        const box = readElementRect(el);
        if (box) {
          targetEl = el;
          setTargetRect((prev) => (rectsEqual(prev, box) ? prev : box));
          setFallbackReady(false);
          attachTargetObservers(el);
          return;
        }
      }
      attempts += 1;
      if (attempts < 40) {
        waitRaf = window.requestAnimationFrame(locate);
      } else {
        setTargetRect((prev) => (prev === null ? prev : null));
      }
    };

    waitRaf = window.requestAnimationFrame(locate);

    const fallbackTimer = window.setTimeout(() => {
      if (!cancelled && !targetEl) {
        setFallbackReady(true);
      }
    }, 650);

    const onScrollOrResize = () => measure();
    window.addEventListener('scroll', onScrollOrResize, { passive: true, capture: true });
    window.addEventListener('resize', onScrollOrResize, { passive: true });

    return () => {
      cancelled = true;
      window.cancelAnimationFrame(waitRaf);
      window.cancelAnimationFrame(settleRaf);
      window.clearTimeout(fallbackTimer);
      resizeObs?.disconnect();
      window.removeEventListener('scroll', onScrollOrResize, true);
      window.removeEventListener('resize', onScrollOrResize);
    };
  }, [step, config.selector, config.noScroll]);

  // Esc skips tour (except radar-opened where Drawer's own Esc closes & completes tour)
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      if (step === 'radar-opened') return;
      e.preventDefault();
      e.stopPropagation();
      playSoftClick(soundEnabled);
      onSkip();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [step, soundEnabled, onSkip]);

  const handleOutsideGuardClick = useCallback(() => {
    playSoftClick(soundEnabled);
    setNudgeTick((n) => n + 1);
  }, [soundEnabled]);

  const hole = useMemo(() => {
    if (!targetRect) return null;
    const pad = config.padding;
    const left = Math.max(4, targetRect.left - pad);
    const top = Math.max(4, targetRect.top - pad);
    const right = Math.min(viewport.vw - 4, targetRect.right + pad);
    const bottom = Math.min(viewport.vh - 4, targetRect.bottom + pad);
    return {
      left,
      top,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
      radius: config.radius,
    };
  }, [targetRect, config.padding, config.radius, viewport.vw, viewport.vh]);

  const popoverStyle = useMemo<React.CSSProperties>(() => {
    const margin = 12;
    const maxW = Math.min(352, viewport.vw - margin * 2);

    if (step === 'radar-opened') {
      if (viewport.vw < 640) {
        return {
          width: maxW,
          left: margin,
          bottom: margin,
        };
      }
      return {
        width: 360,
        left: 24,
        bottom: 24,
      };
    }

    if (!hole) {
      return {
        width: maxW,
        left: Math.max(margin, (viewport.vw - maxW) / 2),
        bottom: 20,
      };
    }

    const popW = Math.min(maxW, popoverSize.width || maxW);
    const popH = popoverSize.height || 185;
    const gap = 14;

    const spaceBelow = viewport.vh - hole.bottom;
    const spaceAbove = hole.top;

    let top: number;
    if (spaceBelow >= popH + gap + margin) {
      top = hole.bottom + gap;
    } else if (spaceAbove >= popH + gap + margin) {
      top = hole.top - popH - gap;
    } else if (spaceBelow >= spaceAbove) {
      top = Math.max(margin, viewport.vh - popH - margin);
    } else {
      top = margin;
    }

    const preferredLeft =
      step === 'open-radar' ? hole.right - popW : hole.left + hole.width / 2 - popW / 2;
    const left = Math.max(margin, Math.min(preferredLeft, viewport.vw - popW - margin));

    return {
      width: maxW,
      top: Math.round(top),
      left: Math.round(left),
    };
  }, [step, hole, viewport.vw, viewport.vh, popoverSize.width, popoverSize.height]);

  const isLastStep = step === 'radar-opened';
  const showSpotlight = Boolean(hole && !config.noDimBackdrop);
  const showPopover = Boolean(hole || fallbackReady || step === 'radar-opened');

  if (!showPopover && !showSpotlight) {
    return null;
  }

  return createPortal(
    <div
      data-tour-overlay={step}
      className="pointer-events-none fixed inset-0 z-[58]"
      aria-live="polite"
    >
      {/* Visual SVG dimming mask with transparent spotlight cutout */}
      {showSpotlight && hole && (
        <svg
          aria-hidden="true"
          className="pointer-events-none fixed inset-0 z-[58] h-full w-full fill-zinc-950/60 dark:fill-black/75"
        >
          <defs>
            <mask id={maskId}>
              <rect x="0" y="0" width="100%" height="100%" fill="white" />
              <rect
                x={hole.left}
                y={hole.top}
                width={hole.width}
                height={hole.height}
                rx={hole.radius}
                ry={hole.radius}
                fill="black"
              />
            </mask>
          </defs>
          <rect x="0" y="0" width="100%" height="100%" mask={`url(#${maskId})`} />
        </svg>
      )}

      {/* Four click-blocking guards surrounding the cutout so clicks inside pass natively */}
      {showSpotlight && hole && (
        <>
          <div
            aria-hidden="true"
            onClick={handleOutsideGuardClick}
            className="pointer-events-auto fixed left-0 right-0 top-0 z-[58]"
            style={{ height: hole.top }}
          />
          <div
            aria-hidden="true"
            onClick={handleOutsideGuardClick}
            className="pointer-events-auto fixed bottom-0 left-0 right-0 z-[58]"
            style={{ top: hole.bottom }}
          />
          <div
            aria-hidden="true"
            onClick={handleOutsideGuardClick}
            className="pointer-events-auto fixed left-0 z-[58]"
            style={{ top: hole.top, width: hole.left, height: hole.height }}
          />
          <div
            aria-hidden="true"
            onClick={handleOutsideGuardClick}
            className="pointer-events-auto fixed right-0 z-[58]"
            style={{ top: hole.top, left: hole.right, height: hole.height }}
          />
        </>
      )}

      {/* Highlight ring around target */}
      {showSpotlight && hole && (
        <div
          key={`ring-${step}-${nudgeTick}`}
          aria-hidden="true"
          className={cn(
            'pointer-events-none fixed z-[59] ring-2 ring-white shadow-[0_0_0_4px_rgba(255,255,255,0.22)] transition-[top,left,width,height] duration-200 ease-out dark:ring-zinc-100',
            nudgeTick > 0 && 'animate-pulse',
          )}
          style={{
            top: hole.top,
            left: hole.left,
            width: hole.width,
            height: hole.height,
            borderRadius: hole.radius,
          }}
        />
      )}

      {/* Coachmark Popover */}
      {showPopover && (
        <motion.div
          ref={popoverRef}
          role="dialog"
          aria-modal="false"
          aria-label={`新手实操引导第 ${config.stepNum} 步：${config.title}`}
          key={step}
          initial={{ opacity: 0, y: 8, scale: 0.98 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          transition={{ duration: 0.2, ease: EASE_OUT }}
          style={popoverStyle}
          className="pointer-events-auto fixed z-[60] rounded-2xl border border-zinc-200 bg-white p-4 text-zinc-950 shadow-2xl ring-1 ring-black/5 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-50 dark:ring-white/10"
        >
          {/* Step Progress Strip + Skip */}
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <div className="flex items-center gap-1">
                {Array.from({ length: TOTAL_USER_STEPS }, (_, idx) => {
                  const num = idx + 1;
                  const active = num === config.stepNum;
                  const done = num < config.stepNum;
                  return (
                    <span
                      key={num}
                      aria-hidden="true"
                      className={cn(
                        'h-1.5 rounded-full transition-all duration-200',
                        active
                          ? 'w-5 bg-zinc-950 dark:bg-zinc-50'
                          : done
                            ? 'w-2 bg-emerald-500 dark:bg-emerald-400'
                            : 'w-1.5 bg-zinc-200 dark:bg-zinc-700',
                      )}
                    />
                  );
                })}
              </div>
              <span className="text-[11px] font-medium tabular-nums text-zinc-500 dark:text-zinc-400">
                步骤 {config.stepNum}/{TOTAL_USER_STEPS}
              </span>
            </div>

            {!isLastStep && (
              <button
                type="button"
                onClick={() => {
                  playSoftClick(soundEnabled);
                  onSkip();
                }}
                aria-label="跳过新手引导"
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                  FOCUS_RING,
                )}
              >
                <span>跳过引导</span>
                <X aria-hidden="true" className="size-3" />
              </button>
            )}
          </div>

          {/* Title & Instructions */}
          <div className="mt-2.5 space-y-1.5">
            <h3 className="flex items-center gap-1.5 text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
              {isLastStep ? (
                <CheckCircle2 aria-hidden="true" className="size-4 shrink-0 text-emerald-500" />
              ) : (
                <Sparkles
                  aria-hidden="true"
                  className="size-4 shrink-0 text-zinc-700 dark:text-zinc-300"
                />
              )}
              <span>{config.title}</span>
            </h3>
            <p className="text-xs leading-5 text-zinc-600 dark:text-zinc-300">
              {config.description}
            </p>
          </div>

          {/* Action Bar */}
          <div className="mt-3.5 flex items-center justify-between gap-2">
            {config.manualNextLabel ? (
              <div className="flex w-full items-center justify-end gap-2">
                <Button
                  variant="default"
                  size="sm"
                  onClick={() => {
                    playSoftClick(soundEnabled);
                    if (isLastStep) onComplete();
                    else onAdvance();
                  }}
                  className="gap-1.5"
                >
                  <span>{config.manualNextLabel}</span>
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </Button>
              </div>
            ) : (
              <>
                <span
                  className={cn(
                    'inline-flex items-center gap-1.5 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-[11px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200',
                    nudgeTick > 0 && 'border-zinc-950 bg-zinc-100 dark:border-zinc-100',
                  )}
                >
                  <span
                    aria-hidden="true"
                    className="size-1.5 animate-pulse rounded-full bg-emerald-500"
                  />
                  <span>{config.actionHint}</span>
                </span>
                {fallbackReady && !hole && (
                  <Button variant="outline" size="xs" onClick={onAdvance}>
                    继续
                  </Button>
                )}
              </>
            )}
          </div>
        </motion.div>
      )}
    </div>,
    document.body,
  );
};

export const OnboardingTour: React.FC<OnboardingTourProps> = ({
  open,
  step,
  soundEnabled,
  onAdvance,
  onSkip,
  onComplete,
}) => {
  if (!open || typeof document === 'undefined') return null;

  return (
    <OnboardingTourOverlay
      step={step}
      soundEnabled={soundEnabled}
      onAdvance={onAdvance}
      onSkip={onSkip}
      onComplete={onComplete}
    />
  );
};
