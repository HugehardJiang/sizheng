import { AlertTriangle, Clock, Compass, Keyboard, PanelRightClose, Sparkles } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import type { ActiveTab, ChapterMeta, Question, QuestionRecord, SectionNote } from '../types';
import { BuugooLogo, RollingNumber } from './bui';

export type StudySubMode = 'notes' | 'practice' | 'sprint';

export interface SessionStats {
  answered: number;
  correct: number;
  streak: number;
}

export interface LearningRadarPanelProps {
  variant: 'sidebar' | 'drawer';
  activeTab: ActiveTab;
  isSearchDrill: boolean;
  studySubMode: StudySubMode;
  sessionStats: SessionStats;
  chapters: ChapterMeta[];
  questions: Question[];
  records: Record<string, QuestionRecord>;
  masteredQuestionsCount: number;
  totalQuestionsCount: number;
  wrongBookCount: number;
  dueReviewCount: number;
  redListCount: number;
  bookmarkCount: number;
  currentNote: SectionNote | undefined;
  masteredPoints: Record<string, boolean>;
  onJumpToWeakSection: (sectionId: string) => void;
  onSelectNotePoint: (pointId: string) => void;
  onCollapse?: () => void;
  onAfterNavigate?: () => void;
}

interface WeakSectionItem {
  sectionId: string;
  title: string;
  accuracyPct: number;
  wrongSum: number;
  inWrongCount: number;
  attempted: number;
  total: number;
}

const SHORTCUT_ITEMS: { keys: string; desc: string }[] = [
  { keys: '1–5', desc: '选择答案' },
  { keys: 'Enter', desc: '提交 / 下一题' },
  { keys: '← / →', desc: '切换题目' },
  { keys: 'S', desc: '收藏本题' },
  { keys: '⌘K', desc: '全局搜题' },
];

export const LearningRadarPanel: React.FC<LearningRadarPanelProps> = React.memo(
  ({
    variant,
    activeTab,
    isSearchDrill,
    studySubMode,
    sessionStats,
    chapters,
    questions,
    records,
    masteredQuestionsCount,
    totalQuestionsCount,
    wrongBookCount,
    dueReviewCount,
    redListCount,
    bookmarkCount,
    currentNote,
    masteredPoints,
    onJumpToWeakSection,
    onSelectNotePoint,
    onCollapse,
    onAfterNavigate,
  }) => {
    const [observedPointId, setObservedPointId] = useState<string | null>(null);

    const showNotesIndex =
      !isSearchDrill &&
      activeTab === 'study' &&
      studySubMode === 'notes' &&
      Boolean(currentNote && currentNote.points.length > 0);

    // Scroll spy for notes points
    useEffect(() => {
      if (!showNotesIndex || !currentNote || currentNote.points.length === 0) return;

      const elements = currentNote.points
        .map((pt) => ({ id: pt.id, el: document.getElementById(`note-point-${pt.id}`) }))
        .filter((item): item is { id: string; el: HTMLElement } => item.el !== null);

      if (elements.length === 0) return;

      const observer = new IntersectionObserver(
        (entries) => {
          const visible = entries
            .filter((entry) => entry.isIntersecting)
            .sort((a, b) => a.boundingClientRect.top - b.boundingClientRect.top);
          if (visible.length > 0) {
            const targetId = visible[0].target.id.replace(/^note-point-/, '');
            setObservedPointId(targetId);
          }
        },
        { rootMargin: '-88px 0px -55% 0px', threshold: 0.1 },
      );

      for (const item of elements) {
        observer.observe(item.el);
      }

      return () => observer.disconnect();
    }, [showNotesIndex, currentNote]);

    const activeNotePointId = useMemo(() => {
      if (!currentNote || currentNote.points.length === 0) return null;
      if (observedPointId && currentNote.points.some((pt) => pt.id === observedPointId)) {
        return observedPointId;
      }
      return currentNote.points[0].id;
    }, [currentNote, observedPointId]);

    // Compute weak sections Top 2 (or unstarted core sections when zero wrong records exist)
    const { hasWeakSections, spotlightSections } = useMemo(() => {
      const sectionMap = new Map<
        string,
        {
          sectionId: string;
          title: string;
          total: number;
          attempted: number;
          attemptsSum: number;
          correctSum: number;
          wrongSum: number;
          inWrongCount: number;
        }
      >();

      for (const ch of chapters) {
        for (const sec of ch.sections) {
          sectionMap.set(sec.id, {
            sectionId: sec.id,
            title: sec.title,
            total: 0,
            attempted: 0,
            attemptsSum: 0,
            correctSum: 0,
            wrongSum: 0,
            inWrongCount: 0,
          });
        }
      }

      for (const q of questions) {
        const bucket = sectionMap.get(q.sectionId);
        if (!bucket) continue;
        bucket.total += 1;
        const r = records[q.id];
        if (!r || r.attempts === 0) continue;
        bucket.attempted += 1;
        bucket.attemptsSum += r.attempts;
        bucket.correctSum += r.correctCount;
        bucket.wrongSum += r.wrongCount;
        if (r.inWrongBook) bucket.inWrongCount += 1;
      }

      const allBuckets = Array.from(sectionMap.values()).filter((s) => s.total > 0);
      const weakList: WeakSectionItem[] = allBuckets
        .filter((s) => s.wrongSum > 0 || s.inWrongCount > 0)
        .map((s) => ({
          sectionId: s.sectionId,
          title: s.title,
          accuracyPct: s.attemptsSum > 0 ? Math.round((s.correctSum / s.attemptsSum) * 100) : 0,
          wrongSum: s.wrongSum,
          inWrongCount: s.inWrongCount,
          attempted: s.attempted,
          total: s.total,
        }))
        .sort((a, b) => {
          if (a.accuracyPct !== b.accuracyPct) return a.accuracyPct - b.accuracyPct;
          const aWeight = a.inWrongCount * 2 + a.wrongSum;
          const bWeight = b.inWrongCount * 2 + b.wrongSum;
          return bWeight - aWeight;
        })
        .slice(0, 2);

      if (weakList.length > 0) {
        return { hasWeakSections: true, spotlightSections: weakList };
      }

      const starterList: WeakSectionItem[] = allBuckets
        .slice()
        .sort((a, b) => {
          if (a.attempted === 0 && b.attempted > 0) return -1;
          if (b.attempted === 0 && a.attempted > 0) return 1;
          return b.total - a.total;
        })
        .slice(0, 2)
        .map((s) => ({
          sectionId: s.sectionId,
          title: s.title,
          accuracyPct: s.attemptsSum > 0 ? Math.round((s.correctSum / s.attemptsSum) * 100) : 100,
          wrongSum: 0,
          inWrongCount: 0,
          attempted: s.attempted,
          total: s.total,
        }));

      return { hasWeakSections: false, spotlightSections: starterList };
    }, [chapters, questions, records]);

    const sessionAccuracy =
      sessionStats.answered > 0
        ? Math.round((sessionStats.correct / sessionStats.answered) * 100)
        : 0;

    const masteryPct =
      totalQuestionsCount > 0
        ? Math.round((masteredQuestionsCount / totalQuestionsCount) * 100)
        : 0;

    const masteredNoteCount = useMemo(() => {
      if (!currentNote) return 0;
      return currentNote.points.filter((pt) => masteredPoints[pt.id]).length;
    }, [currentNote, masteredPoints]);

    const isPracticeContext =
      isSearchDrill ||
      (activeTab === 'study' && (studySubMode === 'practice' || studySubMode === 'sprint'));
    const isMockContext = !isSearchDrill && activeTab === 'mock';
    const isReviewContext = !isSearchDrill && activeTab === 'review';

    return (
      <div className="flex w-full flex-col gap-3">
        {/* Card 1: Session Pulse & Weak Section Alert */}
        <div className="rounded-2xl border border-black/[0.12] bg-white p-3.5 shadow-2xs dark:border-white/[0.14] dark:bg-zinc-950">
          {variant === 'sidebar' && (
            <div className="mb-3 flex items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <BuugooLogo size={14} />
                <span className="text-xs font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                  学习雷达
                </span>
              </div>
              {onCollapse && (
                <button
                  type="button"
                  onClick={onCollapse}
                  aria-label="收起学习雷达"
                  title="收起右侧学习雷达"
                  className={cn(
                    'flex size-6 items-center justify-center rounded-md text-zinc-400 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-500 dark:hover:bg-zinc-900 dark:hover:text-zinc-100',
                    FOCUS_RING,
                  )}
                >
                  <PanelRightClose aria-hidden="true" className="size-3.5" />
                </button>
              )}
            </div>
          )}

          {/* Live Session Pulse */}
          <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="flex items-center justify-between text-[10.5px] text-zinc-500 dark:text-zinc-400">
              <span>本次刷题脉搏</span>
              {sessionStats.answered > 0 && (
                <span
                  aria-hidden="true"
                  className="size-1.5 rounded-full bg-[#5b7a4a] dark:bg-[#7fa36b]"
                />
              )}
            </div>

            {sessionStats.answered === 0 ? (
              <p className="mt-1.5 text-[11.5px] leading-snug text-zinc-500 dark:text-zinc-400">
                开始刷题记录本次状态
              </p>
            ) : (
              <div className="mt-2 grid grid-cols-3 gap-1.5 text-center">
                <div>
                  <div className="text-[10px] text-zinc-500 dark:text-zinc-400">已刷</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                    <RollingNumber value={sessionStats.answered} />
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-zinc-500 dark:text-zinc-400">正确率</div>
                  <div
                    className={cn(
                      'mt-0.5 text-sm font-semibold tabular-nums',
                      sessionAccuracy >= 80
                        ? 'text-[#5b7a4a] dark:text-[#7fa36b]'
                        : 'text-zinc-950 dark:text-zinc-50',
                    )}
                  >
                    <RollingNumber value={sessionAccuracy} />%
                  </div>
                </div>
                <div>
                  <div className="text-[10px] text-zinc-500 dark:text-zinc-400">连对</div>
                  <div className="mt-0.5 text-sm font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                    <RollingNumber value={sessionStats.streak} />
                  </div>
                </div>
              </div>
            )}
          </div>

          {/* Weak Section Alert Top 2 (or Starter Core Sections) */}
          {spotlightSections.length > 0 && (
            <div className="mt-3 border-t border-zinc-200 pt-3 dark:border-zinc-800">
              <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-700 dark:text-zinc-300">
                {hasWeakSections ? (
                  <AlertTriangle
                    aria-hidden="true"
                    className="size-3 text-rose-500 dark:text-rose-400"
                  />
                ) : (
                  <Sparkles
                    aria-hidden="true"
                    className="size-3 text-[#5b7a4a] dark:text-[#7fa36b]"
                  />
                )}
                <span>{hasWeakSections ? '薄弱小节预警' : '核心小节速刷'}</span>
              </div>

              <div className="mt-2 space-y-1.5">
                {spotlightSections.map((sec) => (
                  <button
                    key={sec.sectionId}
                    type="button"
                    onClick={() => {
                      onJumpToWeakSection(sec.sectionId);
                      onAfterNavigate?.();
                    }}
                    title={`直达 ${sec.title} 刷题`}
                    className={cn(
                      'group flex w-full items-center justify-between gap-2 rounded-lg border border-zinc-200/80 bg-white px-2.5 py-1.5 text-left transition-colors duration-150 hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-700 dark:hover:bg-zinc-900',
                      FOCUS_RING,
                    )}
                  >
                    <span className="min-w-0 flex-1 truncate text-[11px] font-medium text-zinc-800 group-hover:text-zinc-950 dark:text-zinc-200 dark:group-hover:text-white">
                      {sec.title}
                    </span>
                    <span
                      className={cn(
                        'shrink-0 rounded-full px-1.5 py-0.2 text-[10px] font-semibold tabular-nums',
                        hasWeakSections
                          ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                          : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400',
                      )}
                    >
                      {hasWeakSections ? `${sec.accuracyPct}%` : `${sec.total}题`}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Card 2: Context-Aware Helper Card */}
        {showNotesIndex && currentNote ? (
          <div className="rounded-2xl border border-black/[0.12] bg-white p-3.5 shadow-2xs dark:border-white/[0.14] dark:bg-zinc-950">
            <div className="flex items-center justify-between gap-2">
              <span className="text-xs font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                本节考点速跳
              </span>
              <span className="text-[11px] font-medium tabular-nums text-zinc-500 dark:text-zinc-400">
                {masteredNoteCount}/{currentNote.points.length}
              </span>
            </div>

            <nav
              aria-label="本节考点目录"
              className="mt-2.5 max-h-[260px] space-y-0.5 overflow-y-auto pr-0.5"
            >
              {currentNote.points.map((pt) => {
                const isMastered = Boolean(masteredPoints[pt.id]);
                const isCurrent = activeNotePointId === pt.id;
                return (
                  <button
                    key={pt.id}
                    type="button"
                    onClick={() => {
                      setObservedPointId(pt.id);
                      onSelectNotePoint(pt.id);
                      onAfterNavigate?.();
                    }}
                    aria-current={isCurrent ? 'location' : undefined}
                    title={pt.heading}
                    className={cn(
                      'flex w-full items-center gap-2 rounded-lg px-2 py-1.5 text-left text-[11.5px] transition-colors duration-150',
                      isCurrent
                        ? 'bg-zinc-100 font-medium text-zinc-950 dark:bg-zinc-900 dark:text-zinc-50'
                        : 'text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900/60 dark:hover:text-zinc-100',
                      FOCUS_RING,
                    )}
                  >
                    <span
                      aria-hidden="true"
                      className={cn(
                        'size-1.5 shrink-0 rounded-full transition-colors duration-150',
                        isMastered
                          ? 'bg-[#5b7a4a] dark:bg-[#7fa36b]'
                          : isCurrent
                            ? 'bg-zinc-900 dark:bg-zinc-100'
                            : 'bg-zinc-300 dark:bg-zinc-700',
                      )}
                    />
                    <span className="min-w-0 flex-1 truncate">{pt.heading}</span>
                  </button>
                );
              })}
            </nav>
          </div>
        ) : isMockContext ? (
          <div className="rounded-2xl border border-black/[0.12] bg-white p-3.5 shadow-2xs dark:border-white/[0.14] dark:bg-zinc-950">
            <div className="flex items-center gap-1.5">
              <Clock aria-hidden="true" className="size-3.5 text-zinc-500 dark:text-zinc-400" />
              <span className="text-xs font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                实时考场配速建议
              </span>
            </div>

            <div className="mt-2.5 space-y-2 text-[11.5px]">
              <div className="flex items-center justify-between rounded-lg border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-1.5 dark:border-zinc-800 dark:bg-zinc-900/50">
                <span className="text-zinc-500 dark:text-zinc-400">总配速</span>
                <span className="font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                  30分钟/60题 · 30秒/题
                </span>
              </div>
              <div className="flex items-center justify-between px-1">
                <span className="text-zinc-500 dark:text-zinc-400">单选题</span>
                <span className="font-medium tabular-nums text-[#5b7a4a] dark:text-[#7fa36b]">
                  ≤20秒 / 题
                </span>
              </div>
              <div className="flex items-center justify-between px-1">
                <span className="text-zinc-500 dark:text-zinc-400">多选题</span>
                <span className="font-medium tabular-nums text-zinc-900 dark:text-zinc-100">
                  40秒 / 题
                </span>
              </div>
            </div>

            <div className="mt-2.5 border-t border-zinc-200 pt-2.5 text-[11px] leading-relaxed text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              按{' '}
              <kbd className="bui-mono rounded border border-zinc-200 bg-zinc-50 px-1 py-0.2 text-[10px] font-medium text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300">
                F
              </kbd>{' '}
              标记疑难，先保单选稳拿分，交卷前集中复查。
            </div>
          </div>
        ) : isReviewContext ? (
          <div className="rounded-2xl border border-black/[0.12] bg-white p-3.5 shadow-2xs dark:border-white/[0.14] dark:bg-zinc-950">
            <div className="flex items-center gap-1.5">
              <Compass aria-hidden="true" className="size-3.5 text-zinc-500 dark:text-zinc-400" />
              <span className="text-xs font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                抗遗忘记忆分布
              </span>
            </div>

            <div className="mt-2.5 grid grid-cols-2 gap-2">
              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">艾宾浩斯待复习</div>
                <div
                  className={cn(
                    'mt-0.5 text-sm font-semibold tabular-nums',
                    dueReviewCount > 0
                      ? 'text-rose-600 dark:text-rose-400'
                      : 'text-zinc-950 dark:text-zinc-50',
                  )}
                >
                  <RollingNumber value={dueReviewCount} />
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">考前红榜</div>
                <div
                  className={cn(
                    'mt-0.5 text-sm font-semibold tabular-nums',
                    redListCount > 0
                      ? 'text-orange-600 dark:text-orange-400'
                      : 'text-zinc-950 dark:text-zinc-50',
                  )}
                >
                  <RollingNumber value={redListCount} />
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">收藏夹</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                  <RollingNumber value={bookmarkCount} />
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">已掌握</div>
                <div className="mt-0.5 text-sm font-semibold tabular-nums text-[#5b7a4a] dark:text-[#7fa36b]">
                  <RollingNumber value={masteredQuestionsCount} />
                </div>
              </div>
            </div>

            <div className="mt-2.5 flex items-center justify-between border-t border-zinc-200 pt-2 text-[10.5px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
              <span>错题本在练</span>
              <span className="font-semibold tabular-nums text-zinc-900 dark:text-zinc-100">
                {wrongBookCount} 题
              </span>
            </div>
          </div>
        ) : (
          <div className="rounded-2xl border border-black/[0.12] bg-white p-3.5 shadow-2xs dark:border-white/[0.14] dark:bg-zinc-950">
            <div className="flex items-center gap-1.5">
              <Keyboard aria-hidden="true" className="size-3.5 text-zinc-500 dark:text-zinc-400" />
              <span className="text-xs font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                {isPracticeContext ? '刷题快捷键速查' : '快捷键速查'}
              </span>
            </div>

            <ul className="mt-2.5 space-y-1.5 text-[11.5px]">
              {SHORTCUT_ITEMS.map((sc) => (
                <li key={sc.keys} className="flex items-center justify-between gap-2">
                  <span className="text-zinc-500 dark:text-zinc-400">{sc.desc}</span>
                  <kbd className="bui-mono rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-700 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300">
                    {sc.keys}
                  </kbd>
                </li>
              ))}
            </ul>

            <div className="mt-3 border-t border-zinc-200 pt-2.5 dark:border-zinc-800">
              <div className="flex items-center justify-between text-[11px]">
                <span className="text-zinc-500 dark:text-zinc-400">全库总掌握度</span>
                <span className="font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                  {masteredQuestionsCount}/{totalQuestionsCount} · {masteryPct}%
                </span>
              </div>
              <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-900">
                <div
                  className="h-full rounded-full bg-[#5b7a4a] transition-[width] duration-500 ease-[cubic-bezier(0.23,1,0.32,1)] dark:bg-[#7fa36b]"
                  style={{ width: `${masteryPct}%` }}
                />
              </div>
            </div>
          </div>
        )}
      </div>
    );
  },
);
