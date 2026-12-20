import { AnimatePresence, motion } from 'motion/react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { EASE_OUT, enterStyle, prefersReducedMotion } from '../lib/motion';
import { BuugooBirdArt, StatusPill } from './bui';

interface SplashScreenProps {
  courseName?: string;
  daysLeft: number | null;
  streakDays: number;
  onFinish: () => void;
}

export const SplashScreen: React.FC<SplashScreenProps> = ({
  courseName = '思政备考通',
  daysLeft,
  streakDays,
  onFinish,
}) => {
  const [visible, setVisible] = useState(true);
  const dismissedRef = useRef(false);
  const finishedRef = useRef(false);
  const autoTimerRef = useRef<number | null>(null);
  const exitTimerRef = useRef<number | null>(null);

  const reduced = prefersReducedMotion();

  const complete = useCallback(() => {
    if (finishedRef.current) return;
    finishedRef.current = true;
    try {
      sessionStorage.setItem('sizheng_splash_seen', '1');
    } catch {
      // ignore
    }
    onFinish();
  }, [onFinish]);

  const dismiss = useCallback(() => {
    if (finishedRef.current || dismissedRef.current) return;
    dismissedRef.current = true;
    if (autoTimerRef.current !== null) {
      window.clearTimeout(autoTimerRef.current);
      autoTimerRef.current = null;
    }
    setVisible(false);
    exitTimerRef.current = window.setTimeout(complete, reduced ? 160 : 280);
  }, [complete, reduced]);

  useEffect(() => {
    autoTimerRef.current = window.setTimeout(dismiss, reduced ? 450 : 1650);

    const onKey = (e: KeyboardEvent) => {
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      dismiss();
    };
    window.addEventListener('keydown', onKey);

    return () => {
      window.removeEventListener('keydown', onKey);
      if (autoTimerRef.current !== null) window.clearTimeout(autoTimerRef.current);
    };
  }, [dismiss, reduced]);

  useEffect(() => {
    return () => {
      if (exitTimerRef.current !== null) window.clearTimeout(exitTimerRef.current);
    };
  }, []);

  const statusParts: string[] = [];
  if (daysLeft !== null && daysLeft > 0) {
    statusParts.push(`距机考 ${daysLeft} 天`);
  } else if (daysLeft === 0) {
    statusParts.push('今日机考');
  }
  if (streakDays > 0) {
    statusParts.push(`连续学习第 ${streakDays} 天`);
  } else {
    statusParts.push('从第一题开始');
  }
  const statusLine = statusParts.join(' · ');

  return (
    <AnimatePresence>
      {visible && (
        <motion.div
          role="dialog"
          aria-label="欢迎进入思政备考通"
          onClick={dismiss}
          initial={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? 0.14 : 0.26, ease: EASE_OUT }}
          className="fixed inset-0 z-[60] flex cursor-pointer flex-col items-center justify-center overflow-hidden bg-white px-6 text-zinc-950 select-none dark:bg-zinc-950 dark:text-zinc-50"
        >
          {/* Subtle architectural hairline frame */}
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-4 rounded-3xl border border-black/[0.06] sm:inset-8 dark:border-white/[0.07]"
          />

          <div className="relative z-10 flex max-w-md flex-col items-center text-center">
            {/* Buugoo Cuckoo Bird Art */}
            <div style={enterStyle(0)} className="bui-enter mb-4">
              <BuugooBirdArt />
            </div>

            <h1
              style={enterStyle(1)}
              className="bui-enter text-2xl font-semibold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50"
            >
              {courseName}
            </h1>

            <p
              style={enterStyle(2)}
              className="bui-enter bui-mono mt-2 text-xs tracking-[0.24em] text-zinc-500 uppercase dark:text-zinc-400"
            >
              马原 · 习概 · 期末机考备考系统
            </p>

            <div
              style={enterStyle(3)}
              className="bui-enter mt-5 h-px w-24 bg-zinc-200 dark:bg-zinc-800"
            />

            <div style={enterStyle(4)} className="bui-enter mt-5">
              <StatusPill tone="neutral" dot>
                {statusLine}
              </StatusPill>
            </div>
          </div>

          <div
            style={enterStyle(4, 100)}
            className="bui-enter absolute bottom-8 text-[11px] tracking-widest text-zinc-400 dark:text-zinc-500"
          >
            点击任意处或按任意键进入
          </div>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
