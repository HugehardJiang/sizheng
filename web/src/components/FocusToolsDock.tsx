import {
  ArrowUp,
  Check,
  Copy,
  Maximize2,
  Minimize2,
  Pause,
  Play,
  RotateCcw,
  SlidersHorizontal,
  StickyNote,
  Timer,
  Trash2,
  Type,
  X,
  Zap,
  type LucideIcon,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  FONT_SCALE_LABELS,
  POMODORO_PRESETS,
  clearScratchpad,
  copyScratchpad,
  formatMmSs,
  resetPomo,
  selectPomoPreset,
  togglePomoRun,
  updateScratchpad,
  useHasScratchpadText,
  usePomodoroRunning,
  usePomodoroState,
  useScratchpadState,
} from '../hooks/useFocusTools';
import { EASE_OUT, FOCUS_RING, prefersReducedMotion } from '../lib/motion';
import { cn } from '../lib/utils';
import type { FontScale } from '../utils/storage';
import { RollingNumber } from './bui';

const FONT_SCALE_OPTIONS: FontScale[] = ['normal', 'large', 'xlarge'];

interface SharedDockProps {
  zenMode: boolean;
  fontScale: FontScale;
  isSprintActive: boolean;
  onToggleZenMode: () => void;
  onQuickSprint: () => void;
}

export interface LeftFocusDockProps extends SharedDockProps {
  onCycleFontScale: () => void;
}

export interface HeaderToolsPopoverProps extends SharedDockProps {
  onSelectFontScale: (scale: FontScale) => void;
}

interface DockButtonProps {
  icon: LucideIcon;
  label: string;
  active?: boolean;
  isMode?: boolean;
  pressed?: boolean;
  badgeDot?: boolean;
  cornerTag?: string;
  expanded?: boolean;
  onClick: () => void;
}

const DockButton: React.FC<DockButtonProps> = React.memo(
  ({
    icon: Icon,
    label,
    active = false,
    isMode = false,
    pressed,
    badgeDot = false,
    cornerTag,
    expanded,
    onClick,
  }) => {
    const [tipOpen, setTipOpen] = useState(false);

    return (
      <div className="relative flex size-9 shrink-0 items-center justify-center">
        <AnimatePresence initial={false}>
          {active && (
            <motion.span
              aria-hidden="true"
              initial={{ opacity: 0, scale: 0.9 }}
              animate={{ opacity: 1, scale: 1 }}
              exit={{ opacity: 0, scale: 0.9 }}
              transition={{ duration: 0.16, ease: EASE_OUT }}
              className="absolute inset-0 rounded-[10px] bg-zinc-900 dark:bg-zinc-100"
            />
          )}
        </AnimatePresence>

        <button
          type="button"
          aria-label={label}
          aria-pressed={pressed ?? (isMode ? active : undefined)}
          aria-expanded={expanded}
          title={label}
          onClick={onClick}
          onPointerEnter={() => setTipOpen(true)}
          onPointerLeave={() => setTipOpen(false)}
          onFocus={(e) => {
            if (e.currentTarget.matches(':focus-visible')) {
              setTipOpen(true);
            }
          }}
          onBlur={() => setTipOpen(false)}
          className={cn(
            'relative flex size-9 items-center justify-center rounded-[10px] transition-colors duration-150 ease-out',
            active
              ? 'text-white dark:text-zinc-900'
              : 'text-zinc-500 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-50',
            FOCUS_RING,
          )}
        >
          <Icon aria-hidden="true" className="size-[17px]" strokeWidth={1.75} />
          {badgeDot && (
            <span
              aria-hidden="true"
              className={cn(
                'absolute top-1.5 right-1.5 size-1.5 rounded-full',
                active ? 'bg-[#7fa36b] dark:bg-[#5b7a4a]' : 'bg-[#5b7a4a] dark:bg-[#7fa36b]',
              )}
            />
          )}
          {cornerTag && (
            <span
              aria-hidden="true"
              className={cn(
                'bui-mono absolute -right-0.5 -bottom-0.5 rounded px-1 text-[9px] leading-3 font-semibold',
                active
                  ? 'bg-white text-zinc-950 dark:bg-zinc-900 dark:text-white'
                  : 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950',
              )}
            >
              {cornerTag}
            </span>
          )}
        </button>

        <AnimatePresence>
          {tipOpen && (
            <motion.span
              role="tooltip"
              initial={{ opacity: 0, x: -4 }}
              animate={{ opacity: 1, x: 0 }}
              exit={{ opacity: 0, x: -4 }}
              transition={{ duration: 0.14, ease: EASE_OUT }}
              className="pointer-events-none absolute top-1/2 left-full z-30 ml-2.5 flex -translate-y-1/2 items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-950 px-2.5 py-1 text-[11px] font-medium whitespace-nowrap text-white shadow-md dark:border-zinc-700 dark:bg-zinc-100 dark:text-zinc-950"
            >
              <span>{label}</span>
            </motion.span>
          )}
        </AnimatePresence>
      </div>
    );
  },
);

interface PomodoroPanelContentProps {
  onClose?: () => void;
  showHeader?: boolean;
}

const PomodoroPanelContent: React.FC<PomodoroPanelContentProps> = ({
  onClose,
  showHeader = true,
}) => {
  const { pomoPresetMin, pomoSecondsLeft, pomoRunning } = usePomodoroState();

  return (
    <div>
      {showHeader && (
        <div className="mb-3 flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <span
              aria-hidden="true"
              className={cn(
                'size-1.5 rounded-full',
                pomoRunning ? 'bg-[#5b7a4a] dark:bg-[#7fa36b]' : 'bg-zinc-400 dark:bg-zinc-600',
              )}
            />
            <span className="text-xs font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
              番茄钟专注计时
            </span>
          </div>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭番茄钟"
              className={cn(
                'flex size-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-500 dark:hover:bg-zinc-900 dark:hover:text-zinc-100',
                FOCUS_RING,
              )}
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>
      )}

      <div className="grid grid-cols-3 gap-1 rounded-xl border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-zinc-900">
        {POMODORO_PRESETS.map((preset) => {
          const selected = pomoPresetMin === preset.minutes;
          return (
            <button
              key={preset.minutes}
              type="button"
              aria-pressed={selected}
              onClick={() => selectPomoPreset(preset.minutes)}
              className={cn(
                'rounded-lg px-1 py-1 text-[10.5px] font-medium transition-colors duration-150',
                selected
                  ? 'bg-zinc-900 text-white shadow-2xs dark:bg-zinc-100 dark:text-zinc-950'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                FOCUS_RING,
              )}
            >
              {preset.label}
            </button>
          );
        })}
      </div>

      <div className="my-3.5 flex flex-col items-center justify-center rounded-xl border border-zinc-200/80 bg-zinc-50/70 py-3 dark:border-zinc-800 dark:bg-zinc-900/50">
        <div className="bui-mono text-3xl font-semibold tracking-tight text-zinc-950 tabular-nums dark:text-white">
          <RollingNumber value={formatMmSs(pomoSecondsLeft)} />
        </div>
        <span className="mt-1 text-[10.5px] text-zinc-500 dark:text-zinc-400">
          {pomoRunning
            ? '保持专注，远离干扰'
            : pomoSecondsLeft === 0
              ? '本轮专注已结束'
              : '点击开始进入专注计时'}
        </span>
      </div>

      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={togglePomoRun}
          className={cn(
            'inline-flex h-8 flex-1 items-center justify-center gap-1.5 rounded-lg bg-zinc-950 px-3 text-xs font-medium text-white transition-colors hover:bg-zinc-800 dark:bg-white dark:text-zinc-950 dark:hover:bg-zinc-200',
            FOCUS_RING,
          )}
        >
          {pomoRunning ? (
            <>
              <Pause aria-hidden="true" className="size-3.5" />
              <span>暂停</span>
            </>
          ) : (
            <>
              <Play aria-hidden="true" className="size-3.5" />
              <span>开始</span>
            </>
          )}
        </button>
        <button
          type="button"
          onClick={resetPomo}
          className={cn(
            'inline-flex h-8 items-center justify-center gap-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900 dark:hover:text-white',
            FOCUS_RING,
          )}
        >
          <RotateCcw aria-hidden="true" className="size-3.5" />
          <span>重置</span>
        </button>
      </div>
    </div>
  );
};

interface ScratchpadPanelContentProps {
  onClose?: () => void;
  showHeader?: boolean;
}

const ScratchpadPanelContent: React.FC<ScratchpadPanelContentProps> = ({
  onClose,
  showHeader = true,
}) => {
  const { scratchpadText, copiedPad } = useScratchpadState();

  return (
    <div>
      {showHeader && (
        <div className="mb-3 flex items-center justify-between gap-2">
          <span className="text-xs font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
            考前速记便签
          </span>
          {onClose && (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭速记便签"
              className={cn(
                'flex size-6 items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-500 dark:hover:bg-zinc-900 dark:hover:text-zinc-100',
                FOCUS_RING,
              )}
            >
              <X aria-hidden="true" className="size-3.5" />
            </button>
          )}
        </div>
      )}

      <textarea
        value={scratchpadText}
        onChange={(e) => updateScratchpad(e.target.value)}
        placeholder="随手记下易混考点、背诵口诀或错题规律（自动本地保存）…"
        aria-label="速记便签内容"
        rows={5}
        className={cn(
          'w-full resize-none rounded-xl border border-zinc-200 bg-zinc-50/70 p-2.5 text-xs leading-relaxed text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-100 dark:placeholder:text-zinc-500',
          FOCUS_RING,
        )}
      />

      <div className="mt-2.5 flex items-center justify-between gap-2">
        <span className="text-[11px] text-zinc-400 tabular-nums dark:text-zinc-500">
          {scratchpadText.length} 字 · 本地自动保存
        </span>

        <div className="flex items-center gap-1">
          <button
            type="button"
            onClick={copyScratchpad}
            disabled={!scratchpadText}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 text-[11px] font-medium text-zinc-700 transition-colors hover:bg-zinc-50 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900',
              FOCUS_RING,
            )}
          >
            {copiedPad ? (
              <Check aria-hidden="true" className="size-3 text-[#5b7a4a] dark:text-[#7fa36b]" />
            ) : (
              <Copy aria-hidden="true" className="size-3" />
            )}
            <span>{copiedPad ? '已复制' : '复制'}</span>
          </button>

          <button
            type="button"
            onClick={clearScratchpad}
            disabled={!scratchpadText}
            className={cn(
              'inline-flex h-7 items-center gap-1 rounded-md border border-zinc-200 bg-white px-2 text-[11px] font-medium text-zinc-600 transition-colors hover:border-rose-200 hover:bg-rose-50 hover:text-rose-600 disabled:cursor-not-allowed disabled:opacity-45 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-rose-500/30 dark:hover:bg-rose-500/10 dark:hover:text-rose-400',
              FOCUS_RING,
            )}
          >
            <Trash2 aria-hidden="true" className="size-3" />
            <span>清空</span>
          </button>
        </div>
      </div>
    </div>
  );
};

function useDismissOnOutsideAndEscape(
  active: boolean,
  containerRef: React.RefObject<HTMLElement | null>,
  onDismiss: () => void,
) {
  useEffect(() => {
    if (!active) return;

    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onDismiss();
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onDismiss();
      }
    };

    document.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [active, containerRef, onDismiss]);
}

const PomodoroDockItem: React.FC<{
  open: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onClose: () => void;
}> = React.memo(({ open, onToggle, onOpen, onClose }) => {
  const { pomoRunning, pomoSecondsLeft } = usePomodoroState();

  return (
    <div className="relative flex flex-col items-center">
      <DockButton
        icon={Timer}
        label={pomoRunning ? `番茄专注中 ${formatMmSs(pomoSecondsLeft)}` : '番茄钟专注计时器'}
        active={open}
        expanded={open}
        badgeDot={pomoRunning}
        onClick={onToggle}
      />

      <AnimatePresence>
        {pomoRunning && (
          <motion.button
            type="button"
            onClick={onOpen}
            initial={{ opacity: 0, height: 0 }}
            animate={{ opacity: 1, height: 22 }}
            exit={{ opacity: 0, height: 0 }}
            transition={{ duration: 0.16, ease: EASE_OUT }}
            title="点击展开番茄钟控制面板"
            className={cn(
              'mt-0.5 inline-flex items-center gap-1 overflow-hidden rounded-full border border-zinc-200 bg-zinc-50 px-1.5 text-[10px] font-semibold text-zinc-800 tabular-nums dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200',
              FOCUS_RING,
            )}
          >
            <span
              aria-hidden="true"
              className="size-1.5 shrink-0 rounded-full bg-[#5b7a4a] dark:bg-[#7fa36b]"
            />
            <span className="bui-mono">{formatMmSs(pomoSecondsLeft)}</span>
          </motion.button>
        )}
      </AnimatePresence>

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="番茄钟专注计时器"
            initial={{ opacity: 0, x: -6, scale: 0.98 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: -6, scale: 0.98 }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
            className="absolute top-0 left-full z-30 ml-3 max-h-[calc(100vh-5rem)] w-[256px] overflow-y-auto rounded-2xl border border-black/[0.12] bg-white p-4 shadow-lg dark:border-white/[0.14] dark:bg-zinc-950"
          >
            <PomodoroPanelContent onClose={onClose} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

const ScratchpadDockItem: React.FC<{
  open: boolean;
  onToggle: () => void;
  onClose: () => void;
}> = React.memo(({ open, onToggle, onClose }) => {
  const hasScratchpad = useHasScratchpadText();

  return (
    <div className="relative flex flex-col items-center">
      <DockButton
        icon={StickyNote}
        label="考前速记便签"
        active={open}
        expanded={open}
        badgeDot={hasScratchpad}
        onClick={onToggle}
      />

      <AnimatePresence>
        {open && (
          <motion.div
            role="dialog"
            aria-label="考前速记便签"
            initial={{ opacity: 0, x: -6, scale: 0.98 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: -6, scale: 0.98 }}
            transition={{ duration: 0.18, ease: EASE_OUT }}
            className="absolute bottom-0 left-full z-30 ml-3 max-h-[calc(100vh-5rem)] w-[272px] overflow-y-auto rounded-2xl border border-black/[0.12] bg-white p-4 shadow-lg dark:border-white/[0.14] dark:bg-zinc-950"
          >
            <ScratchpadPanelContent onClose={onClose} />
          </motion.div>
        )}
      </AnimatePresence>
    </div>
  );
});

export const LeftFocusDock: React.FC<LeftFocusDockProps> = React.memo(
  ({ zenMode, fontScale, isSprintActive, onToggleZenMode, onCycleFontScale, onQuickSprint }) => {
    const [pomoOpen, setPomoOpen] = useState(false);
    const [scratchpadOpen, setScratchpadOpen] = useState(false);
    const [showScrollTop, setShowScrollTop] = useState<boolean>(
      () => typeof window !== 'undefined' && window.scrollY > 240,
    );
    const dockRef = useRef<HTMLElement | null>(null);

    useEffect(() => {
      let ticking = false;
      const onScroll = () => {
        if (ticking) return;
        ticking = true;
        window.requestAnimationFrame(() => {
          ticking = false;
          const next = window.scrollY > 240;
          setShowScrollTop((prev) => (prev === next ? prev : next));
        });
      };
      window.addEventListener('scroll', onScroll, { passive: true });
      return () => window.removeEventListener('scroll', onScroll);
    }, []);

    const closePopovers = useCallback(() => {
      setPomoOpen(false);
      setScratchpadOpen(false);
    }, []);

    useDismissOnOutsideAndEscape(pomoOpen || scratchpadOpen, dockRef, closePopovers);

    const scrollToTop = useCallback(() => {
      window.scrollTo({
        top: 0,
        behavior: prefersReducedMotion() ? 'auto' : 'smooth',
      });
    }, []);

    const togglePomoPopover = useCallback(() => {
      setScratchpadOpen(false);
      setPomoOpen((v) => !v);
    }, []);

    const openPomoPopover = useCallback(() => {
      setScratchpadOpen(false);
      setPomoOpen(true);
    }, []);

    const closePomoPopover = useCallback(() => setPomoOpen(false), []);

    const toggleScratchpadPopover = useCallback(() => {
      setPomoOpen(false);
      setScratchpadOpen((v) => !v);
    }, []);

    const closeScratchpadPopover = useCallback(() => setScratchpadOpen(false), []);

    const fontMeta = FONT_SCALE_LABELS[fontScale];

    return (
      <aside
        ref={dockRef}
        aria-label="专注学习工具栏"
        className="fixed top-[clamp(148px,26vh,240px)] left-[max(16px,calc(50%-732px))] z-20 hidden flex-col items-center gap-1 rounded-2xl border border-black/[0.12] bg-white/95 p-1.5 shadow-sm backdrop-blur transition-[left,top] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] min-[1500px]:flex dark:border-white/[0.14] dark:bg-zinc-950/95"
      >
        <PomodoroDockItem
          open={pomoOpen}
          onToggle={togglePomoPopover}
          onOpen={openPomoPopover}
          onClose={closePomoPopover}
        />

        <DockButton
          icon={zenMode ? Minimize2 : Maximize2}
          label={zenMode ? '退出极简专注模式' : '极简专注模式'}
          isMode
          active={zenMode}
          pressed={zenMode}
          onClick={onToggleZenMode}
        />

        <DockButton
          icon={Type}
          label={`阅读字号：${fontMeta.label}`}
          active={fontScale !== 'normal'}
          cornerTag={fontScale === 'normal' ? undefined : fontMeta.short}
          onClick={onCycleFontScale}
        />

        <div
          aria-hidden="true"
          className="my-0.5 w-6 border-t border-zinc-200 dark:border-zinc-800"
        />

        <DockButton
          icon={Zap}
          label="3 分钟智能快刷"
          active={isSprintActive}
          onClick={onQuickSprint}
        />

        <ScratchpadDockItem
          open={scratchpadOpen}
          onToggle={toggleScratchpadPopover}
          onClose={closeScratchpadPopover}
        />

        {/* Back to Top (strictly fixed numeric height: 44) */}
        <AnimatePresence>
          {showScrollTop && (
            <motion.div
              initial={{ opacity: 0, height: 0, scale: 0.9, overflow: 'hidden' }}
              animate={{
                opacity: 1,
                height: 44,
                scale: 1,
                transitionEnd: { overflow: 'visible' },
              }}
              exit={{ opacity: 0, height: 0, scale: 0.9, overflow: 'hidden' }}
              transition={{ duration: 0.18, ease: EASE_OUT }}
              className="flex flex-col items-center gap-1"
            >
              <div
                aria-hidden="true"
                className="my-0.5 w-6 border-t border-zinc-200 dark:border-zinc-800"
              />
              <DockButton icon={ArrowUp} label="回到顶部" onClick={scrollToTop} />
            </motion.div>
          )}
        </AnimatePresence>
      </aside>
    );
  },
);

const PomodoroRunningHeaderButton: React.FC<{
  open: boolean;
  onToggle: () => void;
}> = ({ open, onToggle }) => {
  const { pomoSecondsLeft } = usePomodoroState();
  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-label={`学习工具（番茄专注中 ${formatMmSs(pomoSecondsLeft)}）`}
      title="学习工具"
      className={cn(
        'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-200 bg-zinc-50 px-2.5 text-xs font-semibold text-zinc-800 tabular-nums transition-colors duration-150 hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-200 dark:hover:border-zinc-700',
        FOCUS_RING,
      )}
    >
      <span
        aria-hidden="true"
        className="size-1.5 shrink-0 rounded-full bg-[#5b7a4a] dark:bg-[#7fa36b]"
      />
      <Timer aria-hidden="true" className="size-3.5 shrink-0" />
      <span className="bui-mono text-[11px]">{formatMmSs(pomoSecondsLeft)}</span>
    </button>
  );
};

const HeaderToolsTrigger: React.FC<{
  open: boolean;
  zenMode: boolean;
  fontScale: FontScale;
  onToggle: () => void;
}> = React.memo(({ open, zenMode, fontScale, onToggle }) => {
  const pomoRunning = usePomodoroRunning();
  const hasScratchpad = useHasScratchpadText();
  const hasActiveBadge = zenMode || fontScale !== 'normal' || hasScratchpad;

  if (pomoRunning) {
    return <PomodoroRunningHeaderButton open={open} onToggle={onToggle} />;
  }

  return (
    <button
      type="button"
      onClick={onToggle}
      aria-expanded={open}
      aria-label="学习工具"
      title="学习工具（字号 · 专注 · 番茄钟 · 便签）"
      className={cn(
        'relative flex size-8 shrink-0 items-center justify-center whitespace-nowrap rounded-lg border border-transparent text-zinc-600 transition-colors duration-150 ease-out hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-50',
        open && 'bg-zinc-100 text-zinc-950 dark:bg-zinc-900 dark:text-zinc-50',
        FOCUS_RING,
      )}
    >
      <SlidersHorizontal aria-hidden="true" className="size-4 shrink-0" />
      {hasActiveBadge && (
        <span
          aria-hidden="true"
          className="absolute top-1.5 right-1.5 size-1.5 rounded-full bg-[#5b7a4a] dark:bg-[#7fa36b]"
        />
      )}
    </button>
  );
});

export const HeaderToolsPopover: React.FC<HeaderToolsPopoverProps> = React.memo(
  ({ zenMode, fontScale, isSprintActive, onToggleZenMode, onSelectFontScale, onQuickSprint }) => {
    const [open, setOpen] = useState(false);
    const [activeToolTab, setActiveToolTab] = useState<'pomo' | 'pad'>('pomo');
    const containerRef = useRef<HTMLDivElement | null>(null);

    const close = useCallback(() => setOpen(false), []);
    const toggle = useCallback(() => setOpen((v) => !v), []);
    useDismissOnOutsideAndEscape(open, containerRef, close);

    return (
      <div ref={containerRef} className="relative min-[1500px]:hidden">
        <HeaderToolsTrigger open={open} zenMode={zenMode} fontScale={fontScale} onToggle={toggle} />

        <AnimatePresence>
          {open && (
            <motion.div
              role="dialog"
              aria-label="学习工具箱"
              initial={{ opacity: 0, y: -4, scale: 0.98 }}
              animate={{ opacity: 1, y: 0, scale: 1 }}
              exit={{ opacity: 0, y: -4, scale: 0.98 }}
              transition={{ duration: 0.16, ease: EASE_OUT }}
              className="fixed top-14 right-4 z-40 mt-2 max-h-[calc(100vh-5rem)] w-[min(320px,calc(100vw-2rem))] overflow-y-auto rounded-2xl border border-black/[0.12] bg-white p-3.5 shadow-xl sm:absolute sm:top-full sm:right-0 sm:w-[300px] sm:max-w-[calc(100vw-2rem)] dark:border-white/[0.14] dark:bg-zinc-950"
            >
              {/* Quick Settings Row */}
              <div className="space-y-2.5 border-b border-zinc-200 pb-3 dark:border-zinc-800">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                    阅读字号
                  </span>
                  <div className="grid grid-cols-3 gap-1 rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
                    {FONT_SCALE_OPTIONS.map((scale) => {
                      const selected = fontScale === scale;
                      return (
                        <button
                          key={scale}
                          type="button"
                          aria-pressed={selected}
                          onClick={() => onSelectFontScale(scale)}
                          className={cn(
                            'bui-mono rounded-md px-2 py-0.5 text-[11px] font-medium transition-colors duration-150',
                            selected
                              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                              : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                            FOCUS_RING,
                          )}
                        >
                          {FONT_SCALE_LABELS[scale].short}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-1.5">
                  <button
                    type="button"
                    aria-pressed={zenMode}
                    onClick={onToggleZenMode}
                    className={cn(
                      'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors duration-150',
                      zenMode
                        ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                        : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900 dark:hover:text-white',
                      FOCUS_RING,
                    )}
                  >
                    {zenMode ? (
                      <Minimize2 aria-hidden="true" className="size-3.5" />
                    ) : (
                      <Maximize2 aria-hidden="true" className="size-3.5" />
                    )}
                    <span>{zenMode ? '退出专注' : '专注模式'}</span>
                  </button>

                  <button
                    type="button"
                    onClick={() => {
                      onQuickSprint();
                      setOpen(false);
                    }}
                    className={cn(
                      'inline-flex h-8 items-center justify-center gap-1.5 rounded-lg border px-2 text-xs font-medium transition-colors duration-150',
                      isSprintActive
                        ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                        : 'border-zinc-200 bg-white text-zinc-700 hover:bg-zinc-50 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900 dark:hover:text-white',
                      FOCUS_RING,
                    )}
                  >
                    <Zap aria-hidden="true" className="size-3.5" />
                    <span>3分钟快刷</span>
                  </button>
                </div>
              </div>

              {/* Tabbed Detail Panel */}
              <div className="mt-3">
                <div className="mb-3 grid grid-cols-2 gap-1 rounded-xl border border-zinc-200 bg-zinc-50 p-1 dark:border-zinc-800 dark:bg-zinc-900">
                  <button
                    type="button"
                    aria-pressed={activeToolTab === 'pomo'}
                    onClick={() => setActiveToolTab('pomo')}
                    className={cn(
                      'inline-flex items-center justify-center gap-1.5 rounded-lg py-1 text-xs font-medium transition-colors duration-150',
                      activeToolTab === 'pomo'
                        ? 'bg-zinc-900 text-white shadow-2xs dark:bg-zinc-100 dark:text-zinc-950'
                        : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                      FOCUS_RING,
                    )}
                  >
                    <Timer aria-hidden="true" className="size-3.5" />
                    <span>番茄钟</span>
                  </button>

                  <button
                    type="button"
                    aria-pressed={activeToolTab === 'pad'}
                    onClick={() => setActiveToolTab('pad')}
                    className={cn(
                      'inline-flex items-center justify-center gap-1.5 rounded-lg py-1 text-xs font-medium transition-colors duration-150',
                      activeToolTab === 'pad'
                        ? 'bg-zinc-900 text-white shadow-2xs dark:bg-zinc-100 dark:text-zinc-950'
                        : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                      FOCUS_RING,
                    )}
                  >
                    <StickyNote aria-hidden="true" className="size-3.5" />
                    <span>速记便签</span>
                  </button>
                </div>

                {activeToolTab === 'pomo' ? (
                  <PomodoroPanelContent showHeader={false} />
                ) : (
                  <ScratchpadPanelContent showHeader={false} />
                )}
              </div>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    );
  },
);
