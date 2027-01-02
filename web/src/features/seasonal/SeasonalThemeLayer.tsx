import { AnimatePresence, motion } from 'motion/react';
import { Eye, EyeOff, Pause, Play, Sparkles, X } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { EASE_OUT, FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import {
  ChristmasCardBanner,
  ChristmasGarland,
  ChristmasSnowglobeIcon,
} from './christmasArt';
import {
  CHRISTMAS_BLESSINGS,
  NEWYEAR_2027_FORTUNES,
  getNewYear2027Countdown,
  pickNextIndex,
} from './fortunes';
import {
  NewYear2027CardBanner,
  NewYear2027Garland,
  NewYear2027LanternIcon,
} from './newYear2027Art';
import { SeasonalCanvas } from './SeasonalCanvas';
import './seasonal.css';

export interface SeasonalThemeLayerProps {
  theme: 'christmas' | 'newyear2027';
  paused?: boolean;
  hideWidget?: boolean;
}

const SeasonalThemeLayer: React.FC<SeasonalThemeLayerProps> = ({
  theme,
  paused = false,
  hideWidget = false,
}) => {
  const [muted, setMuted] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(`sizheng_seasonal_muted_${theme}`) === '1';
    } catch {
      return false;
    }
  });
  const [fxEnabled, setFxEnabled] = useState<boolean>(() => {
    try {
      return sessionStorage.getItem(`sizheng_seasonal_fx_${theme}`) !== '0';
    } catch {
      return true;
    }
  });
  const [panelOpen, setPanelOpen] = useState(false);
  const [burstNonce, setBurstNonce] = useState(0);
  const [fireworkCount, setFireworkCount] = useState(0);
  const [fortuneIdx, setFortuneIdx] = useState<number>(() => {
    const total = theme === 'christmas' ? CHRISTMAS_BLESSINGS.length : NEWYEAR_2027_FORTUNES.length;
    return Math.floor(Date.now() / 60000) % total;
  });
  const [shaking, setShaking] = useState(false);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Sync scoped attribute on <html> and guarantee complete cleanup on unmount/pause/mute
  useEffect(() => {
    const root = document.documentElement;
    if (paused || muted) {
      delete root.dataset.seasonalTheme;
      return;
    }
    root.dataset.seasonalTheme = theme;
    return () => {
      if (root.dataset.seasonalTheme === theme) {
        delete root.dataset.seasonalTheme;
      }
    };
  }, [theme, paused, muted]);

  // Refresh New Year 2027 countdown every 30s when expanded
  useEffect(() => {
    if (theme !== 'newyear2027' || !panelOpen || paused || muted) return;
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, [theme, panelOpen, paused, muted]);

  const handleToggleMuted = (nextMuted: boolean) => {
    setMuted(nextMuted);
    if (nextMuted) setPanelOpen(false);
    try {
      if (nextMuted) sessionStorage.setItem(`sizheng_seasonal_muted_${theme}`, '1');
      else sessionStorage.removeItem(`sizheng_seasonal_muted_${theme}`);
    } catch {
      // Ignore storage errors
    }
  };

  const handleToggleFx = () => {
    setFxEnabled((prev) => {
      const next = !prev;
      try {
        sessionStorage.setItem(`sizheng_seasonal_fx_${theme}`, next ? '1' : '0');
      } catch {
        // Ignore storage errors
      }
      return next;
    });
  };

  const triggerInteractiveBurst = () => {
    setBurstNonce((n) => n + 1);
    if (theme === 'christmas') {
      setShaking(false);
      window.setTimeout(() => setShaking(true), 10);
      window.setTimeout(() => setShaking(false), 620);
    } else {
      setFireworkCount((c) => c + 1);
    }
  };

  const handleDrawNext = () => {
    const total = theme === 'christmas' ? CHRISTMAS_BLESSINGS.length : NEWYEAR_2027_FORTUNES.length;
    setFortuneIdx((cur) => pickNextIndex(cur, total));
    triggerInteractiveBurst();
  };

  if (paused) return null;

  if (muted) {
    if (hideWidget) return null;
    return (
      <button
        type="button"
        onClick={() => handleToggleMuted(false)}
        title={theme === 'christmas' ? '恢复圣诞限定装扮' : '恢复 2027 元旦装扮'}
        aria-label={theme === 'christmas' ? '恢复圣诞限定装扮' : '恢复 2027 元旦装扮'}
        className={cn(
          'fixed right-3 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-[36] flex size-8 items-center justify-center rounded-full border border-zinc-200 bg-white/80 text-zinc-500 opacity-50 shadow-sm backdrop-blur transition-opacity hover:opacity-100 sm:right-5 sm:bottom-16 dark:border-zinc-800 dark:bg-zinc-900/80 dark:text-zinc-400',
          FOCUS_RING,
        )}
      >
        <Eye aria-hidden="true" className="size-3.5" />
      </button>
    );
  }

  const isXmas = theme === 'christmas';
  const xmasBlessing = CHRISTMAS_BLESSINGS[fortuneIdx % CHRISTMAS_BLESSINGS.length];
  const nyFortune = NEWYEAR_2027_FORTUNES[fortuneIdx % NEWYEAR_2027_FORTUNES.length];
  const countdown = getNewYear2027Countdown(nowMs);

  return (
    <>
      <SeasonalCanvas theme={theme} active={fxEnabled} burstNonce={burstNonce} />
      {isXmas ? <ChristmasGarland /> : <NewYear2027Garland />}

      {/* Interactive Floating Festive Widget (auto-hidden during active question drilling) */}
      {!hideWidget && (
        <div className="fixed right-3 bottom-[calc(5.25rem+env(safe-area-inset-bottom))] z-[36] flex flex-col items-end gap-2 sm:right-5 sm:bottom-16">
        <AnimatePresence>
          {panelOpen && (
            <motion.section
              aria-label={isXmas ? '圣诞限定彩蛋' : '2027 元旦限定彩蛋'}
              initial={{ opacity: 0, y: 12, scale: 0.94 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: 10, scale: 0.95 }}
              transition={{ duration: 0.22, ease: EASE_OUT }}
              className={cn(
                'w-[min(320px,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border shadow-2xl backdrop-blur-xl',
                isXmas
                  ? 'border-emerald-900/15 bg-white/95 dark:border-amber-400/20 dark:bg-zinc-950/95'
                  : 'border-red-900/15 bg-white/95 dark:border-amber-500/25 dark:bg-zinc-950/95',
              )}
            >
              {/* Banner */}
              <div className="relative">
                {isXmas ? <ChristmasCardBanner /> : <NewYear2027CardBanner />}
                <button
                  type="button"
                  onClick={() => setPanelOpen(false)}
                  aria-label="收起节日卡片"
                  className="absolute top-2 right-2 flex size-6 items-center justify-center rounded-full bg-black/30 text-white/90 transition-colors hover:bg-black/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white/80"
                >
                  <X aria-hidden="true" className="size-3.5" />
                </button>
              </div>

              <div className="space-y-3 p-3.5">
                {!isXmas && (
                  <div className="flex items-center justify-between gap-2 text-[11px]">
                    <span className="inline-flex items-center rounded-full bg-red-50 px-2.5 py-0.5 font-medium text-red-700 dark:bg-red-950/60 dark:text-amber-300">
                      {countdown.label}
                    </span>
                    <span className="bui-mono text-zinc-500 tabular-nums dark:text-zinc-400">
                      已放 {fireworkCount} 朵
                    </span>
                  </div>
                )}

                {/* Blessing / Fortune Card */}
                <AnimatePresence mode="wait">
                  <motion.div
                    key={fortuneIdx}
                    initial={{ opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={{ opacity: 0, y: -6 }}
                    transition={{ duration: 0.18, ease: EASE_OUT }}
                    className={cn(
                      'rounded-xl border p-3',
                      isXmas
                        ? 'border-emerald-200/70 bg-emerald-50/50 dark:border-emerald-500/20 dark:bg-emerald-950/25'
                        : 'border-amber-200/80 bg-amber-50/50 dark:border-amber-500/25 dark:bg-red-950/25',
                    )}
                  >
                    <div className="flex items-center gap-1.5">
                      <span
                        className={cn(
                          'inline-flex rounded-md px-1.5 py-0.5 text-[10px] font-semibold',
                          isXmas
                            ? 'bg-emerald-700 text-white dark:bg-emerald-500 dark:text-zinc-950'
                            : 'bg-red-700 text-amber-200 dark:bg-amber-400 dark:text-red-950',
                        )}
                      >
                        {isXmas ? xmasBlessing.tag : nyFortune.rank}
                      </span>
                      <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                        {isXmas ? xmasBlessing.title : nyFortune.title}
                      </span>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-600 dark:text-zinc-300">
                      {isXmas ? xmasBlessing.message : nyFortune.message}
                    </p>
                  </motion.div>
                </AnimatePresence>

                {/* Primary Interactive Actions */}
                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={triggerInteractiveBurst}
                    className={cn(
                      'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg text-xs font-medium text-white shadow-sm transition-transform active:scale-95',
                      isXmas
                        ? 'bg-emerald-700 hover:bg-emerald-800 dark:bg-emerald-600 dark:hover:bg-emerald-500'
                        : 'bg-red-700 hover:bg-red-800 dark:bg-red-600 dark:hover:bg-red-500',
                      FOCUS_RING,
                    )}
                  >
                    <Sparkles aria-hidden="true" className="size-3.5" />
                    <span>{isXmas ? '摇一摇飘雪' : '放一朵烟花'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={handleDrawNext}
                    className={cn(
                      'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border text-xs font-medium transition-transform active:scale-95',
                      isXmas
                        ? 'border-emerald-200 bg-white text-emerald-800 hover:bg-emerald-50 dark:border-emerald-500/30 dark:bg-zinc-900 dark:text-emerald-200 dark:hover:bg-emerald-950/40'
                        : 'border-amber-300 bg-amber-50/70 text-amber-900 hover:bg-amber-100/80 dark:border-amber-500/35 dark:bg-zinc-900 dark:text-amber-200 dark:hover:bg-amber-950/40',
                      FOCUS_RING,
                    )}
                  >
                    <span>{isXmas ? '换一句祝福' : '抽 2027 上岸签'}</span>
                  </button>
                </div>

                {/* Personal Preference Controls */}
                <div className="flex items-center justify-between border-t border-zinc-200/70 pt-2 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
                  <button
                    type="button"
                    onClick={handleToggleFx}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
                  >
                    {fxEnabled ? (
                      <Pause aria-hidden="true" className="size-3" />
                    ) : (
                      <Play aria-hidden="true" className="size-3" />
                    )}
                    <span>{fxEnabled ? '暂停飘雪/烟花' : '开启粒子动效'}</span>
                  </button>
                  <button
                    type="button"
                    onClick={() => handleToggleMuted(true)}
                    className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
                  >
                    <EyeOff aria-hidden="true" className="size-3" />
                    <span>暂时隐藏装扮</span>
                  </button>
                </div>
              </div>
            </motion.section>
          )}
        </AnimatePresence>

        {/* Trigger Emblem */}
        <button
          type="button"
          onClick={() => {
            setPanelOpen((v) => !v);
            if (!panelOpen) triggerInteractiveBurst();
          }}
          aria-expanded={panelOpen}
          title={isXmas ? '圣诞限定彩蛋（点击拆祝福）' : '2027 元旦限定彩蛋（点击放烟花）'}
          aria-label={isXmas ? '圣诞限定彩蛋' : '2027 元旦限定彩蛋'}
          className={cn(
            'group flex size-11 items-center justify-center rounded-full border shadow-lg backdrop-blur-md transition-transform duration-150 hover:scale-105 active:scale-95',
            isXmas
              ? 'border-emerald-900/15 bg-white/90 shadow-emerald-900/15 dark:border-amber-400/30 dark:bg-zinc-950/90 dark:shadow-amber-500/15'
              : 'border-red-900/15 bg-white/90 shadow-red-900/15 dark:border-amber-400/35 dark:bg-zinc-950/90 dark:shadow-amber-500/20',
            shaking && 'sz-shake-once',
            FOCUS_RING,
          )}
        >
          {isXmas ? (
            <ChristmasSnowglobeIcon className="size-8" />
          ) : (
            <NewYear2027LanternIcon className="size-8" />
          )}
        </button>
        </div>
      )}
    </>
  );
};

export default SeasonalThemeLayer;
