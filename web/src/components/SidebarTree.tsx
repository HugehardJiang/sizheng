import { CheckCircle2, ChevronRight, Eye, EyeOff, Folder, FolderOpen } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import React, { useEffect, useId, useMemo, useRef, useState } from 'react';
import { EASE_OUT, FOCUS_RING_INSET } from '../lib/motion';
import { cn } from '../lib/utils';
import type { BankFilter, BankMeta, ChapterMeta, Question, QuestionRecord } from '../types';
import { resolveExcludedSectionSet } from '../utils/examGenerator';
import { Card, Drawer, ShareSheetSelect, type ShareSheetOption, SwitchPill } from './bui';

interface SidebarTreeProps {
  chapters: ChapterMeta[];
  banks: BankMeta[];
  activeBank: BankFilter;
  onChangeBank: (bank: BankFilter) => void;
  dedupeEnabled?: boolean;
  onToggleDedupe?: () => void;
  rawAllCount?: number;
  dedupedAllCount?: number;
  questionsBySection: Map<string, Question[]>;
  records: Record<string, QuestionRecord>;
  selectedSectionId: string;
  onSelectSection: (sectionId: string) => void;
  excludedChapterIds?: readonly string[];
  excludedSectionIds?: readonly string[];
  onToggleExcludeChapter?: (chapterId: string) => void;
  onToggleExcludeSection?: (sectionId: string) => void;
  onResetExcludedChapters?: () => void;
}

const INDENT = 12;

function useTreeArrowKeys() {
  const ref = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      const list = ref.current;
      if (
        !list?.contains(document.activeElement) ||
        (event.key !== 'ArrowDown' && event.key !== 'ArrowUp')
      ) {
        return;
      }
      const rows = Array.from(list.querySelectorAll<HTMLElement>('[data-tree-row]'));
      const at = rows.indexOf(document.activeElement as HTMLElement);
      const next = rows[at + (event.key === 'ArrowDown' ? 1 : -1)];
      if (next) {
        event.preventDefault();
        next.focus();
      }
    };

    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, []);

  return ref;
}

export const SidebarTree: React.FC<SidebarTreeProps> = React.memo(
  ({
    chapters,
    banks,
    activeBank,
    onChangeBank,
    dedupeEnabled = true,
    onToggleDedupe,
    rawAllCount,
    dedupedAllCount,
    questionsBySection,
    records,
    selectedSectionId,
    onSelectSection,
    excludedChapterIds,
    excludedSectionIds,
    onToggleExcludeChapter,
    onToggleExcludeSection,
    onResetExcludedChapters,
  }) => {
    const excludedSectionSet = useMemo(
      () => resolveExcludedSectionSet(chapters, excludedChapterIds, excludedSectionIds),
      [chapters, excludedChapterIds, excludedSectionIds],
    );
    const [expandedChapters, setExpandedChapters] = useState<Record<string, boolean>>(() => {
      const init: Record<string, boolean> = {};
      for (const ch of chapters) init[ch.id] = true;
      return init;
    });

    const listRef = useTreeArrowKeys();
    const dedupeSwitchId = useId();

    const { sectionStats, chapterStats, totals } = useMemo(() => {
      const secMap = new Map<
        string,
        {
          total: number;
          attempted: number;
          wrongCount: number;
          accuracy: number | null;
          pct: number;
        }
      >();
      const chMap = new Map<string, { total: number; attempted: number; wrongCount: number }>();

      let grandTotal = 0;
      let grandAttempted = 0;
      let grandCorrect = 0;

      for (const ch of chapters) {
        let chTotal = 0;
        let chAttempted = 0;
        let chWrong = 0;

        for (const sec of ch.sections) {
          const qs = questionsBySection.get(sec.id) ?? [];
          let attempted = 0;
          let correct = 0;
          let wrongCount = 0;

          for (const q of qs) {
            const rec = records[q.id];
            if (rec && rec.attempts > 0) {
              attempted += 1;
              if (rec.lastResult === 'correct') correct += 1;
            }
            if (rec?.inWrongBook) wrongCount += 1;
          }
          const total = qs.length;
          const pct = total > 0 ? Math.round((attempted / total) * 100) : 0;
          const accuracy = attempted > 0 ? Math.round((correct / attempted) * 100) : null;
          secMap.set(sec.id, { total, attempted, wrongCount, accuracy, pct });

          chTotal += total;
          chAttempted += attempted;
          chWrong += wrongCount;
          if (!excludedSectionSet.has(sec.id)) {
            grandTotal += total;
            grandAttempted += attempted;
            grandCorrect += correct;
          }
        }

        chMap.set(ch.id, { total: chTotal, attempted: chAttempted, wrongCount: chWrong });
      }

      const overallShare = grandTotal > 0 ? grandAttempted / grandTotal : 0;
      const correctShare = grandTotal > 0 ? grandCorrect / grandTotal : 0;

      return {
        sectionStats: secMap,
        chapterStats: chMap,
        totals: {
          total: grandTotal,
          attempted: grandAttempted,
          overallShare,
          correctShare,
        },
      };
    }, [chapters, questionsBySection, records, excludedSectionSet]);

    const allTotal =
      rawAllCount ??
      banks.filter((b) => !b.virtualOnly).reduce((sum, b) => sum + b.totalCount, 0);
    const curatedBank = banks.find(
      (b) =>
        b.isCurated ||
        b.virtualOnly ||
        b.id.endsWith(':jingxuan') ||
        b.id.endsWith(':curated') ||
        b.id === 'jingxuan' ||
        b.id === 'curated',
    );
    const savedDuplicates =
      rawAllCount !== undefined && dedupedAllCount !== undefined
        ? Math.max(0, rawAllCount - dedupedAllCount)
        : 0;

    const toggleChapter = (chapterId: string) => {
      setExpandedChapters((prev) => ({ ...prev, [chapterId]: !prev[chapterId] }));
    };

    return (
      <aside aria-label="章节与题库目录" className="h-full">
        <Card
          radius="2xl"
          surface="default"
          className="flex h-full flex-col overflow-hidden shadow-[0_1px_2px_rgb(0_0_0/0.03)]"
        >
          {/* Header & Bank Selector */}
          <div className="relative space-y-2.5 p-3">
            <div className="flex items-center justify-between px-0.5 text-xs">
              <span className="font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                章节目录
              </span>
              <span className="tabular-nums text-[11px] text-zinc-500 dark:text-zinc-400">
                {totals.attempted}/{totals.total}
              </span>
            </div>

            {(() => {
              const allCount = dedupeEnabled && dedupedAllCount ? dedupedAllCount : allTotal;
              const bankOptions: ShareSheetOption[] = [
                {
                  id: 'all',
                  title: '全部题库',
                  monogram: '全',
                  subtitle:
                    dedupeEnabled && savedDuplicates > 0
                      ? '已自动合并重复题，覆盖本科目全库'
                      : '覆盖本科目全部题库',
                  badge: `${allCount} 题`,
                },
                ...banks.map((b) => {
                  const isCurated = curatedBank?.id === b.id;
                  return {
                    id: b.id,
                    title: b.name,
                    monogram: isCurated ? '精' : b.name.slice(0, 1),
                    subtitle: b.description || undefined,
                    badge: `${b.totalCount} 题`,
                    accent: isCurated ? ('emerald' as const) : ('default' as const),
                  };
                }),
              ];
              const activeObj = bankOptions.find((o) => o.id === activeBank) ?? bankOptions[0];
              return (
                <ShareSheetSelect
                  title="选择题库"
                  ariaLabel="选择题库"
                  options={bankOptions}
                  value={activeBank}
                  onChange={(id) => onChangeBank(id as BankFilter)}
                  triggerLabel={activeObj?.title ?? '全部题库'}
                  triggerMeta={activeObj?.badge}
                  footerNote={`共 ${bankOptions.length} 个可选范围`}
                />
              );
            })()}

            {curatedBank && activeBank !== curatedBank.id && (
              <button
                type="button"
                onClick={() => onChangeBank(curatedBank.id)}
                className={cn(
                  'flex w-full items-center justify-between gap-2 rounded-lg border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-1.5 text-left text-[11px] text-zinc-600 transition-colors duration-150',
                  'hover:border-zinc-300 hover:bg-zinc-100/80 hover:text-zinc-950 dark:border-zinc-800/80 dark:bg-zinc-900/50 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:bg-zinc-900 dark:hover:text-zinc-100',
                  FOCUS_RING_INSET,
                )}
              >
                <span className="flex min-w-0 items-center gap-1.5">
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-emerald-500 dark:bg-emerald-400"
                  />
                  <span className="truncate">「{curatedBank.name}」· 考前速刷</span>
                </span>
                <span className="shrink-0 tabular-nums text-[10px] text-zinc-400 dark:text-zinc-500">
                  {curatedBank.totalCount}题
                </span>
              </button>
            )}

            {activeBank === 'all' && onToggleDedupe && savedDuplicates > 0 && (
              <div className="flex items-center justify-between gap-2 px-0.5">
                <label
                  htmlFor={dedupeSwitchId}
                  className="cursor-pointer select-none text-[11px] text-zinc-500 dark:text-zinc-400"
                >
                  合并重复题（省去 {savedDuplicates} 道）
                </label>
                <SwitchPill
                  id={dedupeSwitchId}
                  size="sm"
                  checked={dedupeEnabled}
                  onCheckedChange={() => onToggleDedupe()}
                />
              </div>
            )}

            {excludedSectionSet.size > 0 && (
              <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200/80 bg-amber-50/70 px-2.5 py-1.5 text-[11px] text-amber-800 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200">
                <span className="inline-flex min-w-0 items-center gap-1.5 truncate">
                  <EyeOff aria-hidden="true" className="size-3 shrink-0" />
                  <span className="truncate">已屏蔽 {excludedSectionSet.size} 节</span>
                </span>
                {onResetExcludedChapters && (
                  <button
                    type="button"
                    onClick={onResetExcludedChapters}
                    className={cn(
                      'shrink-0 cursor-pointer rounded px-1 font-medium underline-offset-2 hover:underline',
                      FOCUS_RING_INSET,
                    )}
                  >
                    恢复全部
                  </button>
                )}
              </div>
            )}

            {/* Overall mastery hairline edge */}
            <span
              aria-hidden="true"
              className="absolute inset-x-0 bottom-0 flex h-[1.5px] bg-zinc-200/80 dark:bg-zinc-800"
            >
              <span
                className="h-full bg-emerald-500 transition-[width] duration-500 ease-[cubic-bezier(0.23,1,0.32,1)]"
                style={{ width: `${totals.correctShare * 100}%` }}
              />
              <span
                className="h-full bg-zinc-400 transition-[width] duration-500 ease-[cubic-bezier(0.23,1,0.32,1)] dark:bg-zinc-600"
                style={{
                  width: `${Math.max(0, totals.overallShare - totals.correctShare) * 100}%`,
                }}
              />
            </span>
          </div>

          {/* Chapter & Section Tree */}
          <ul ref={listRef} className="min-h-0 flex-1 space-y-0.5 overflow-y-auto px-1.5 py-2.5">
            {chapters.map((ch) => {
              const isExpanded = expandedChapters[ch.id] ?? true;
              const excludedInChapter = ch.sections.filter((s) =>
                excludedSectionSet.has(s.id),
              ).length;
              const isChapterFullyExcluded =
                ch.sections.length > 0 && excludedInChapter === ch.sections.length;
              const isChapterPartial =
                excludedInChapter > 0 && excludedInChapter < ch.sections.length;
              const chStat = chapterStats.get(ch.id) ?? { total: 0, attempted: 0, wrongCount: 0 };

              return (
                <li key={ch.id} className="list-none">
                  <div className="group/ch flex items-center gap-0.5">
                    <button
                      type="button"
                      data-tree-row=""
                      aria-expanded={isExpanded}
                      onClick={() => toggleChapter(ch.id)}
                      className={cn(
                        'flex min-h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg px-2 py-1 text-left text-[12.5px] font-medium transition-colors duration-150',
                        isChapterFullyExcluded
                          ? 'text-zinc-400 opacity-70 hover:bg-zinc-100/70 dark:text-zinc-500 dark:hover:bg-zinc-900/50'
                          : 'text-zinc-800 hover:bg-zinc-100/80 dark:text-zinc-200 dark:hover:bg-zinc-900/70',
                        FOCUS_RING_INSET,
                      )}
                    >
                      <ChevronRight
                        aria-hidden="true"
                        className={cn(
                          'size-3.5 shrink-0 text-zinc-400 transition-transform duration-200 ease-[cubic-bezier(0.23,1,0.32,1)] dark:text-zinc-500',
                          isExpanded && 'rotate-90',
                        )}
                      />
                      {isExpanded ? (
                        <FolderOpen
                          aria-hidden="true"
                          className="size-3.5 shrink-0 fill-zinc-400/15 text-zinc-500 dark:fill-zinc-500/20 dark:text-zinc-400"
                        />
                      ) : (
                        <Folder
                          aria-hidden="true"
                          className="size-3.5 shrink-0 fill-zinc-400/15 text-zinc-500 dark:fill-zinc-500/20 dark:text-zinc-400"
                        />
                      )}
                      <span
                        className={cn(
                          'min-w-0 flex-1 truncate',
                          isChapterFullyExcluded && 'line-through',
                        )}
                      >
                        {ch.title}
                        {ch.index > 0 && ch.subtitle ? ` ${ch.subtitle}` : ''}
                      </span>
                      {isChapterFullyExcluded ? (
                        <span className="shrink-0 rounded bg-amber-100 px-1 py-0.2 text-[9px] font-semibold text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                          屏蔽
                        </span>
                      ) : isChapterPartial ? (
                        <span className="shrink-0 rounded bg-amber-100 px-1 py-0.2 text-[9px] font-semibold text-amber-700 tabular-nums dark:bg-amber-500/20 dark:text-amber-300">
                          屏 {excludedInChapter}/{ch.sections.length}
                        </span>
                      ) : (
                        !isExpanded &&
                        chStat.total > 0 && (
                          <span className="shrink-0 text-[11px] tabular-nums text-zinc-400 dark:text-zinc-500">
                            {chStat.attempted}/{chStat.total}
                          </span>
                        )
                      )}
                    </button>
                    {onToggleExcludeChapter && (
                      <button
                        type="button"
                        onClick={() => onToggleExcludeChapter(ch.id)}
                        aria-label={
                          isChapterFullyExcluded
                            ? `恢复「${ch.title}」全部小节`
                            : `屏蔽「${ch.title}」全部小节`
                        }
                        aria-pressed={isChapterFullyExcluded}
                        title={
                          isChapterFullyExcluded
                            ? '取消屏蔽整章（恢复本章全部小节）'
                            : '一键屏蔽本章全部小节'
                        }
                        className={cn(
                          'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-opacity duration-150',
                          isChapterFullyExcluded || isChapterPartial
                            ? 'text-amber-600 opacity-100 hover:bg-amber-100/80 dark:text-amber-400 dark:hover:bg-amber-500/20'
                            : 'text-zinc-400 opacity-60 hover:bg-zinc-100 hover:text-zinc-700 hover:opacity-100 lg:opacity-0 lg:group-hover/ch:opacity-100 lg:focus-visible:opacity-100 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200',
                          FOCUS_RING_INSET,
                        )}
                      >
                        {isChapterFullyExcluded || isChapterPartial ? (
                          <EyeOff aria-hidden="true" className="size-3.5" />
                        ) : (
                          <Eye aria-hidden="true" className="size-3.5" />
                        )}
                      </button>
                    )}
                  </div>

                  <AnimatePresence initial={false}>
                    {isExpanded && (
                      <motion.ul
                        initial={{ height: 0, opacity: 0 }}
                        animate={{ height: 'auto', opacity: 1 }}
                        exit={{ height: 0, opacity: 0 }}
                        transition={{ duration: 0.25, ease: EASE_OUT }}
                        className="relative overflow-hidden py-0.5"
                      >
                        {/* Indent guide */}
                        <span
                          aria-hidden="true"
                          className="absolute top-0 bottom-1 w-px bg-gradient-to-b from-zinc-200 to-transparent dark:from-zinc-800"
                          style={{ left: 13.5 }}
                        />
                        {ch.sections.map((sec) => {
                          const st = sectionStats.get(sec.id) ?? {
                            total: 0,
                            attempted: 0,
                            wrongCount: 0,
                            accuracy: null,
                            pct: 0,
                          };
                          const active = sec.id === selectedSectionId;
                          const isSecExcluded = excludedSectionSet.has(sec.id);
                          const completed = st.total > 0 && st.pct === 100;

                          return (
                            <li key={sec.id} className="list-none py-0.5">
                              <div className="group/sec flex items-center gap-0.5">
                                <button
                                  type="button"
                                  data-tree-row=""
                                  aria-current={active ? 'page' : undefined}
                                  onClick={() => onSelectSection(sec.id)}
                                  title={
                                    st.accuracy !== null
                                      ? `正确率 ${st.accuracy}%（已刷 ${st.attempted}/${st.total}）`
                                      : undefined
                                  }
                                  style={{ paddingLeft: 10 + INDENT }}
                                  className={cn(
                                    'group relative min-w-0 flex-1 rounded-lg py-1.5 pr-2 text-left transition-colors duration-150',
                                    isSecExcluded && 'opacity-65',
                                    active
                                      ? 'bg-zinc-100 text-zinc-950 ring-1 ring-zinc-300/80 ring-inset dark:bg-zinc-900 dark:text-zinc-50 dark:ring-zinc-700/80'
                                      : 'text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900/50 dark:hover:text-zinc-100',
                                    FOCUS_RING_INSET,
                                  )}
                                >
                                  <div className="flex items-center justify-between gap-2">
                                    <span
                                      className={cn(
                                        'min-w-0 truncate text-xs',
                                        active ? 'font-semibold' : 'font-normal',
                                        isSecExcluded && 'line-through',
                                      )}
                                    >
                                      {sec.title}
                                    </span>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                      {isSecExcluded ? (
                                        <span className="shrink-0 rounded bg-amber-100 px-1 py-0.2 text-[9px] font-semibold text-amber-700 dark:bg-amber-500/20 dark:text-amber-300">
                                          屏蔽
                                        </span>
                                      ) : (
                                        <>
                                          {completed && (
                                            <CheckCircle2
                                              aria-label="已刷完"
                                              className="size-3 text-emerald-600 dark:text-emerald-400"
                                            />
                                          )}
                                          {st.wrongCount > 0 && (
                                            <span
                                              title={`错题 ${st.wrongCount} 道`}
                                              className="size-1.5 rounded-full bg-rose-500"
                                            />
                                          )}
                                        </>
                                      )}
                                      <span className="text-[11px] tabular-nums text-zinc-400 dark:text-zinc-500">
                                        {st.total === 0 ? '—' : `${st.attempted}/${st.total}`}
                                      </span>
                                    </div>
                                  </div>

                                  {st.total > 0 && (
                                    <div className="mt-1.5 h-[2px] w-full overflow-hidden rounded-full bg-zinc-200/80 dark:bg-zinc-800">
                                      <div
                                        className={cn(
                                          'h-full rounded-full transition-[width] duration-500 ease-[cubic-bezier(0.23,1,0.32,1)]',
                                          completed
                                            ? 'bg-emerald-500 dark:bg-emerald-400'
                                            : active
                                              ? 'bg-zinc-900 dark:bg-zinc-200'
                                              : 'bg-zinc-400 dark:bg-zinc-600',
                                        )}
                                        style={{ width: `${st.pct}%` }}
                                      />
                                    </div>
                                  )}
                                </button>
                                {onToggleExcludeSection && (
                                  <button
                                    type="button"
                                    onClick={() => onToggleExcludeSection(sec.id)}
                                    aria-label={
                                      isSecExcluded
                                        ? `恢复「${sec.title}」`
                                        : `屏蔽「${sec.title}」`
                                    }
                                    aria-pressed={isSecExcluded}
                                    title={
                                      isSecExcluded
                                        ? '取消屏蔽本节（重新纳入模考与快刷范围）'
                                        : '屏蔽本节（不考内容，跳过模考与快刷）'
                                    }
                                    className={cn(
                                      'flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md transition-opacity duration-150',
                                      isSecExcluded
                                        ? 'text-amber-600 opacity-100 hover:bg-amber-100/80 dark:text-amber-400 dark:hover:bg-amber-500/20'
                                        : 'text-zinc-400 opacity-50 hover:bg-zinc-100 hover:text-zinc-700 hover:opacity-100 lg:opacity-0 lg:group-hover/sec:opacity-100 lg:focus-visible:opacity-100 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200',
                                      FOCUS_RING_INSET,
                                    )}
                                  >
                                    {isSecExcluded ? (
                                      <EyeOff aria-hidden="true" className="size-3" />
                                    ) : (
                                      <Eye aria-hidden="true" className="size-3" />
                                    )}
                                  </button>
                                )}
                              </div>
                            </li>
                          );
                        })}
                      </motion.ul>
                    )}
                  </AnimatePresence>
                </li>
              );
            })}
          </ul>

          {/* Subtle Footer */}
          <div className="flex h-8 shrink-0 items-center justify-between border-t border-zinc-200 px-3 text-[11px] text-zinc-400 dark:border-zinc-800 dark:text-zinc-500">
            <span>{chapters.length} 章目录</span>
            <span className="hidden items-center gap-1 sm:inline-flex">
              <kbd className="rounded border border-zinc-200 bg-zinc-50 px-1 font-sans text-[10px] dark:border-zinc-700 dark:bg-zinc-900">
                ↑
              </kbd>
              <kbd className="rounded border border-zinc-200 bg-zinc-50 px-1 font-sans text-[10px] dark:border-zinc-700 dark:bg-zinc-900">
                ↓
              </kbd>
              移动
            </span>
          </div>
        </Card>
      </aside>
    );
  },
);

interface SidebarDrawerProps extends SidebarTreeProps {
  open: boolean;
  onClose: () => void;
}

export const SidebarDrawer: React.FC<SidebarDrawerProps> = ({ open, onClose, ...treeProps }) => {
  return (
    <Drawer
      open={open}
      onClose={onClose}
      side="left"
      title="选择章节"
      description="按章节与题库切换学习进度"
      className="p-0"
    >
      <div className="h-full p-3">
        <SidebarTree {...treeProps} />
      </div>
    </Drawer>
  );
};
