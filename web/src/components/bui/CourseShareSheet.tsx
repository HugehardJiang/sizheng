import { CalendarDays, Check, ChevronDown, X } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { CourseConfig } from '../../courses';
import { FOCUS_RING, SPRING_MORPH, prefersReducedMotion } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { KnownCourseId } from '../../types';

export interface CourseShareSheetProps {
  activeCourse: KnownCourseId;
  courses: readonly CourseConfig[];
  onCourseChange: (courseId: KnownCourseId) => void;
  countdownLabel?: string;
  onEditExamDate?: () => void;
  className?: string;
}

const SHEET_TITLE = '切换思政科目';

export const CourseShareSheet: React.FC<CourseShareSheetProps> = ({
  activeCourse,
  courses,
  onCourseChange,
  countdownLabel,
  onEditExamDate,
  className,
}) => {
  const [open, setOpen] = useState(false);
  const [coords, setCoords] = useState<{ top: number; left: number; width: number }>({
    top: 56,
    left: 16,
    width: 320,
  });
  const triggerRef = useRef<HTMLButtonElement>(null);

  const currentCourse = courses.find((c) => c.id === activeCourse) ?? courses[0];

  const openSheet = () => {
    const el = triggerRef.current;
    if (el && typeof window !== 'undefined') {
      const rect = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(340, vw - 24);
      const left = Math.max(12, Math.min(rect.left, vw - width - 12));
      const estimatedH = Math.min(vh - 24, 156 + courses.length * 64);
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
                {/* Soft transparent backdrop for outside-click dismissal */}
                <motion.div
                  initial={{ opacity: 0 }}
                  animate={{ opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: reduced ? 0 : 0.16 }}
                  onClick={() => setOpen(false)}
                  className="fixed inset-0 bg-black/15 backdrop-blur-[1.5px] dark:bg-black/45"
                />

                {/* Morphing Share Sheet card */}
                <motion.div
                  role="dialog"
                  aria-modal="false"
                  aria-label="切换思政科目"
                  initial={
                    reduced
                      ? { opacity: 0 }
                      : { opacity: 0, scale: 0.88, y: -6, borderRadius: 28 }
                  }
                  animate={
                    reduced ? { opacity: 1 } : { opacity: 1, scale: 1, y: 0, borderRadius: 24 }
                  }
                  exit={
                    reduced
                      ? { opacity: 0 }
                      : { opacity: 0, scale: 0.9, y: -4, borderRadius: 28 }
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
                  <div className="flex items-center justify-between gap-2 pb-2.5">
                    <h2 className="pl-1 text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                      {Array.from(SHEET_TITLE).map((ch, i) => (
                        <motion.span
                          key={`${ch}-${i}`}
                          initial={
                            reduced
                              ? undefined
                              : { opacity: 0, y: 5, filter: 'blur(3px)' }
                          }
                          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                          transition={
                            reduced ? { duration: 0 } : { duration: 0.22, delay: i * 0.018 }
                          }
                          className="inline-block"
                        >
                          {ch}
                        </motion.span>
                      ))}
                    </h2>

                    <button
                      type="button"
                      aria-label="关闭科目菜单"
                      onClick={() => {
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className={cn(
                        'flex size-7 shrink-0 items-center justify-center rounded-full bg-zinc-100 text-zinc-500 transition-colors hover:bg-zinc-200 hover:text-zinc-900 dark:bg-zinc-800 dark:text-zinc-400 dark:hover:bg-zinc-700 dark:hover:text-zinc-50',
                        FOCUS_RING,
                      )}
                    >
                      <X aria-hidden="true" className="size-3.5" />
                    </button>
                  </div>

                  {/* Course rows */}
                  <div className="space-y-1.5 py-1">
                    {courses.map((course, idx) => {
                      const isActive = course.id === activeCourse;
                      const initialChar = course.shortName.slice(0, 1);
                      return (
                        <motion.button
                          key={course.id}
                          type="button"
                          initial={
                            reduced ? undefined : { opacity: 0, y: 8, filter: 'blur(4px)' }
                          }
                          animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
                          transition={
                            reduced
                              ? { duration: 0 }
                              : { ...SPRING_MORPH, delay: 0.04 + idx * 0.045 }
                          }
                          onClick={() => {
                            onCourseChange(course.id);
                            setOpen(false);
                          }}
                          className={cn(
                            'group flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-2xl border px-3 py-2.5 text-left transition-colors',
                            isActive
                              ? 'border-zinc-900/15 bg-zinc-100/90 dark:border-white/15 dark:bg-zinc-800/90'
                              : 'border-transparent hover:bg-zinc-50 dark:hover:bg-zinc-800/50',
                            FOCUS_RING,
                          )}
                        >
                          <div className="flex min-w-0 items-center gap-2.5">
                            <span
                              className={cn(
                                'flex size-9 shrink-0 items-center justify-center rounded-full text-xs font-bold',
                                isActive
                                  ? 'bg-zinc-950 text-white dark:bg-zinc-100 dark:text-zinc-950'
                                  : 'bg-zinc-200/80 text-zinc-700 group-hover:bg-zinc-300/70 dark:bg-zinc-800 dark:text-zinc-300',
                              )}
                            >
                              {initialChar}
                            </span>
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5">
                                <span className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                                  {course.shortName}
                                </span>
                                <kbd className="bui-mono rounded border border-zinc-200 bg-white px-1 py-0.2 text-[10px] font-medium text-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400">
                                  {course.hotkey}
                                </kbd>
                              </div>
                              <p className="mt-0.5 truncate text-[11px] text-zinc-500 dark:text-zinc-400">
                                {course.name}
                              </p>
                            </div>
                          </div>

                          {isActive ? (
                            <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-zinc-950 px-2 py-0.5 text-[10px] font-semibold text-white dark:bg-zinc-100 dark:text-zinc-950">
                              <Check aria-hidden="true" className="size-3" />
                              <span>当前</span>
                            </span>
                          ) : (
                            <span className="shrink-0 text-[11px] text-zinc-400 group-hover:text-zinc-700 dark:text-zinc-500 dark:group-hover:text-zinc-200">
                              切换
                            </span>
                          )}
                        </motion.button>
                      );
                    })}
                  </div>

                  {/* Footer */}
                  <motion.div
                    initial={reduced ? undefined : { opacity: 0, y: 6 }}
                    animate={{ opacity: 1, y: 0 }}
                    transition={reduced ? { duration: 0 } : { duration: 0.2, delay: 0.1 }}
                    className="mt-2.5 flex items-center justify-between gap-2 border-t border-black/[0.06] pt-2.5 dark:border-white/[0.08]"
                  >
                    {countdownLabel && onEditExamDate ? (
                      <button
                        type="button"
                        onClick={() => {
                          setOpen(false);
                          onEditExamDate();
                        }}
                        className={cn(
                          'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full bg-zinc-100 px-3 text-[11px] font-medium text-zinc-700 tabular-nums transition-colors hover:bg-zinc-200 hover:text-zinc-950 dark:bg-zinc-800 dark:text-zinc-300 dark:hover:bg-zinc-700 dark:hover:text-zinc-50',
                          FOCUS_RING,
                        )}
                      >
                        <CalendarDays aria-hidden="true" className="size-3.5" />
                        <span>{countdownLabel}</span>
                      </button>
                    ) : (
                      <span className="pl-1 text-[11px] text-zinc-400">支持 Alt+1 / Alt+2 快切</span>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setOpen(false);
                        triggerRef.current?.focus();
                      }}
                      className={cn(
                        'inline-flex h-8 cursor-pointer items-center rounded-full bg-zinc-950 px-4 text-xs font-semibold text-white transition-opacity hover:opacity-90 dark:bg-zinc-100 dark:text-zinc-950',
                        FOCUS_RING,
                      )}
                    >
                      完成
                    </button>
                  </motion.div>
                </motion.div>
              </div>
            )}
          </AnimatePresence>,
          document.body,
        )
      : null;

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-haspopup="dialog"
        aria-expanded={open}
        aria-label={`当前科目：${currentCourse?.shortName ?? activeCourse}，点击切换科目`}
        title="点击展开切换马原 / 习概 (Alt+1 / Alt+2)"
        onClick={() => (open ? setOpen(false) : openSheet())}
        className={cn(
          'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 whitespace-nowrap rounded-full border border-black/[0.09] bg-zinc-100/90 px-2.5 text-[11px] font-semibold text-zinc-900 shadow-2xs transition-colors duration-150 hover:bg-zinc-200/80 dark:border-white/[0.12] dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800',
          FOCUS_RING,
          className,
        )}
      >
        <span>{currentCourse?.shortName ?? activeCourse}</span>
        <ChevronDown
          aria-hidden="true"
          className={cn(
            'size-3 text-zinc-500 transition-transform duration-200 dark:text-zinc-400',
            open && 'rotate-180',
          )}
        />
      </button>
      {sheetPortal}
    </>
  );
};
