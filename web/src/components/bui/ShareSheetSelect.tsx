import { Check, ChevronDown, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { FOCUS_RING, SPRING_MORPH, prefersReducedMotion } from '../../lib/motion';
import { cn } from '../../lib/utils';

export interface ShareSheetOption {
  id: string;
  title: string;
  subtitle?: string;
  badge?: string;
  monogram?: string;
  accent?: 'default' | 'emerald';
}

export interface ShareSheetSelectProps {
  title: string;
  options: readonly ShareSheetOption[];
  value: string;
  onChange: (id: string) => void;
  ariaLabel?: string;
  triggerLabel?: React.ReactNode;
  triggerMeta?: React.ReactNode;
  footerNote?: React.ReactNode;
  className?: string;
  triggerClassName?: string;
}

export const ShareSheetSelect: React.FC<ShareSheetSelectProps> = ({
  title,
  options,
  value,
  onChange,
  ariaLabel,
  triggerLabel,
  triggerMeta,
  footerNote,
  className,
  triggerClassName,
}) => {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 80,
    left: 16,
    width: 340,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);
  const selected = options.find((o) => o.id === value) ?? options[0];

  const openSheet = () => {
    const el = triggerRef.current;
    if (el && typeof window !== 'undefined') {
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(360, vw - 24);
      const left = Math.max(12, Math.min(rect.left, vw - width - 12));
      const estimatedH = Math.min(vh - 24, 130 + Math.min(options.length, 6) * 62);
      const top = Math.max(12, Math.min(rect.top, vh - estimatedH - 12));
      setCoords({ top, left, width });
    }
    setOpen(true);
  };

  useEffect(() => {
    if (!open) return undefined;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        setOpen(false);
        triggerRef.current?.focus();
      }
    };
    const onResize = () => {
      setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('resize', onResize);
    };
  }, [open]);

  const reduced = prefersReducedMotion();

  const sheetPortal =
    typeof document !== 'undefined'
      ? createPortal(
          <AnimatePresence>
            {open && (
              <div className="fixed inset-0 z-[70]" role="presentation">
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduced ? 0 : 0.16 }}
                  onClick={() => setOpen(false)}
                  className="fixed inset-0 bg-black/15 backdrop-blur-[1.5px] dark:bg-black/45"
                />

                <motion.div
                  role="dialog"
                  aria-modal="false"
                  aria-label={ariaLabel ?? title}
                  initial={
                    reduced ? { opacity: 0 } : { opacity: 0, scale: 0.9, y: -6, borderRadius: 28 }
                  }
                  animate={
                    reduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0, borderRadius: 24 }
                  }
                  exit={
                    reduced ? { opacity: 0 } : { opacity: 0, scale: 0.92, y: -4, borderRadius: 28 }
                  }
                  transition={reduced ? { duration: 0.1 } : SPRING_MORPH}
                  style={{
                    top: coords.top,
                    left: coords.left,
                    width: coords.width,
                    transformOrigin: 'top left',
                  }}
                  className="fixed flex max-h-[calc(100vh-24px)] flex-col overflow-hidden border border-black/[0.08] bg-white p-3.5 text-zinc-950 shadow-[0_18px_48px_rgba(0,0,0,0.16),0_2px_8px_rgba(0,0,0,0.06)] dark:border-white/[0.12] dark:bg-zinc-900 dark:text-zinc-50 dark:shadow-[0_22px_54px_rgba(0,0,0,0.65)]"
                >
                  {/* Header with per-character staggered title */}
                  <div className="flex shrink-0 items-center justify-between gap-2 pb-2.5">
                    <h2 className="pl-1 text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                      {Array.from(title).map((ch, i) => (
                        <motion.span
                          key={`${ch}-${i}`}
                          initial={
                            reduced ? undefined : { opacity: 0, y: 5, filter: 'blur(3px)' }
                          }
                          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                          transition={
                            reduced ? { duration: 0 } : { duration: 0.2, delay: i * 0.016 }
                          }
                          className="inline-block"
                        >
                          {ch}
                        </motion.span>
                      ))}
                    </h2>

                    <button
                      type="button"
                      aria-label={`关闭${title}`}
                      onClick={() => {
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className={cn(
                        'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-zinc-100 text-zinc-500 transition-colors hover:bg-zinc-200 hover:text-zinc-900 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-zinc-50',
                        FOCUS_RING,
                      )}
                    >
                      <X aria-hidden="true" className="size-3.5" />
                    </button>
                  </div>

                  {/* Scrollable option rows */}
                  <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto py-1 pr-0.5">
                    {options.map((opt, idx) => {
                      const isActive = opt.id === value;
                      const isEmerald = opt.accent === 'emerald';
                      const mono = opt.monogram ?? opt.title.slice(0, 1);
                      const delay = reduced ? 0 : Math.min(0.24, 0.03 + idx * 0.028);

                      return (
                        <motion.button
                          key={opt.id}
                          type="button"
                          initial={
                            reduced ? undefined : { opacity: 0, y: 7, filter: 'blur(3px)' }
                          }
                          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                          transition={reduced ? { duration: 0 } : { ...SPRING_MORPH, delay }}
                          onClick={() => {
                            onChange(opt.id);
                            setOpen(false);
                            triggerRef.current?.focus();
                          }}
                          className={cn(
                            'group flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-2xl border px-3 py-2 text-left transition-colors',
                            isActive
                              ? 'border-zinc-900/15 bg-zinc-100/90 dark:border-white/15 dark:bg-zinc-800/90'
                              : 'border-transparent hover:bg-zinc-50 dark:hover:bg-zinc-800/50',
                            FOCUS_RING,
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={cn(
                                'flex size-8 shrink-0 items-center justify-center rounded-full text-[11px] font-bold',
                                isActive
                                  ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                                  : isEmerald
                                    ? 'bg-emerald-500/15 text-emerald-700 dark:bg-emerald-400/20 dark:text-emerald-300'
                                    : 'bg-zinc-200/80 text-zinc-700 group-hover:bg-zinc-300/70 dark:bg-zinc-800 dark:text-zinc-300',
                              )}
                            >
                              {mono}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="truncate text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                                  {opt.title}
                                </span>
                                {opt.badge && (
                                  <span className="shrink-0 rounded-full bg-zinc-200/80 px-1.5 py-0.2 text-[10px] font-medium text-zinc-600 tabular-nums dark:bg-zinc-700/70 dark:text-zinc-300">
                                    {opt.badge}
                                  </span>
                                )}
                              </div>
                              {opt.subtitle && (
                                <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                                  {opt.subtitle}
                                </p>
                              )}
                            </div>
                          </div>

                          {isActive && (
                            <span className="inline-flex shrink-0 items-center gap-0.5 rounded-full bg-zinc-950 px-2 py-0.5 text-[10px] font-semibold text-white dark:bg-zinc-100 dark:text-zinc-950">
                              <Check aria-hidden="true" className="size-3" />
                              <span>当前</span>
                            </span>
                          )}
                        </motion.button>
                      );
                    })}
                  </div>

                  {/* Footer */}
                  <div className="mt-2 flex shrink-0 items-center justify-between gap-2 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.08]">
                    <span className="pl-1 text-[11px] text-zinc-400 dark:text-zinc-500">
                      {footerNote ?? `共 ${options.length} 项`}
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className={cn(
                        'inline-flex h-7 cursor-pointer items-center rounded-full bg-zinc-950 px-3.5 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-zinc-100 dark:text-zinc-950',
                        FOCUS_RING,
                      )}
                    >
                      完成
                    </button>
                  </div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body,
        )
      : null;

  return (
    <div className={cn('min-w-0', className)}>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={ariaLabel ?? title}
        onClick={() => (open ? setOpen(false) : openSheet())}
        className={cn(
          'flex h-8 w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-black/[0.09] bg-zinc-50/90 px-2.5 text-left text-xs font-medium text-zinc-900 transition-colors duration-150 hover:border-black/[0.16] hover:bg-zinc-100/90 dark:border-white/[0.12] dark:bg-zinc-900 dark:text-zinc-100 dark:hover:border-white/[0.2] dark:hover:bg-zinc-800',
          FOCUS_RING,
          triggerClassName,
        )}
      >
        <span className="min-w-0 flex-1 truncate">{triggerLabel ?? selected?.title}</span>
        <span className="flex shrink-0 items-center gap-1.5">
          {triggerMeta && (
            <span className="text-[11px] font-normal text-zinc-500 tabular-nums dark:text-zinc-400">
              {triggerMeta}
            </span>
          )}
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'size-3.5 text-zinc-400 transition-transform duration-200 dark:text-zinc-500',
              open && 'rotate-180',
            )}
          />
        </span>
      </button>
      {sheetPortal}
    </div>
  );
};
