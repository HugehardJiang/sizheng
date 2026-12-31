import { BookOpen, Filter, Menu, Minimize2, PenLine, Shuffle, Sparkles } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import type {
  BankFilter,
  BankMeta,
  ChapterMeta,
  DisputedQuestionInfo,
  Question,
  QuestionRecord,
  QuestionTelemetryStat,
  QuestionVote,
  SectionMeta,
  SectionNote,
  TelemetryAnswerMeta,
  TelemetryValueModelMeta,
} from '../types';
import {
  type SectionPracticeBatchOptions,
  type SectionPracticeFilterMode,
  buildQuickSprintQuestions,
  buildSectionPracticeBatch,
  computeChapterValueReadiness,
} from '../utils/questionUtils';
import { resolveExcludedSectionSet } from '../utils/examGenerator';
import { playSoftClick } from '../utils/sound';
import { type DailyStats } from '../utils/storage';
import { DailyMomentumBar } from './DailyMomentumBar';
import { NotesCard } from './NotesCard';
import { PracticeView } from './PracticeView';
import { type GradedState } from './practice/PracticeFeedback';
import { SidebarDrawer, SidebarTree } from './SidebarTree';
import { Button, FloatingButtonGroup, type FloatingButtonItem, InlineAlert } from './bui';

export type PracticeFilterMode = SectionPracticeFilterMode;

interface PracticeBatchSnapshot {
  sourceQuestions: readonly Question[];
  filterMode: PracticeFilterMode;
  shuffleOrder: boolean;
  skipLowApplied: boolean;
  recommendSort: boolean;
  questions: Question[];
  initialQuestionId?: string;
}

function computeInitialQuestionId(
  batch: readonly Question[],
  filterMode: PracticeFilterMode,
  shuffleOrder: boolean,
  savedCursorId: string | undefined,
  records: Record<string, QuestionRecord>,
  preferInstant?: boolean,
): string | undefined {
  if (preferInstant && batch.length > 0) {
    return (batch.find((q) => q.type !== 'multiple') ?? batch[0])?.id;
  }
  if (filterMode !== 'all' || shuffleOrder || batch.length === 0) return undefined;
  if (savedCursorId) {
    const match = batch.find((q) => q.id === savedCursorId);
    if (match && (!records[match.id] || records[match.id].attempts === 0)) {
      return match.id;
    }
  }
  const firstUnattempted = batch.find((q) => !records[q.id] || records[q.id].attempts === 0);
  return firstUnattempted?.id;
}

function createBatchSnapshot(
  sourceQuestions: readonly Question[],
  filterMode: PracticeFilterMode,
  shuffleOrder: boolean,
  savedCursorId: string | undefined,
  records: Record<string, QuestionRecord>,
  preferInstant?: boolean,
  batchOptions?: SectionPracticeBatchOptions,
): PracticeBatchSnapshot {
  const batch = buildSectionPracticeBatch(
    sourceQuestions,
    filterMode,
    shuffleOrder,
    records,
    Math.random,
    batchOptions,
  );
  return {
    sourceQuestions,
    filterMode,
    shuffleOrder,
    skipLowApplied: Boolean(batchOptions?.skipLowValue && batchOptions?.chapterReady),
    recommendSort: Boolean(batchOptions?.recommendSort),
    questions: batch,
    initialQuestionId: computeInitialQuestionId(
      batch,
      filterMode,
      shuffleOrder,
      savedCursorId,
      records,
      preferInstant,
    ),
  };
}

interface StudyModuleProps {
  chapters: ChapterMeta[];
  banks: BankMeta[];
  activeBank: BankFilter;
  onChangeBank: (bank: BankFilter) => void;
  dedupeEnabled: boolean;
  onToggleDedupe: () => void;
  rawAllCount: number;
  dedupedAllCount: number;
  questions: Question[];
  allQuestions: Question[];
  notesMap: Record<string, SectionNote>;
  telemetryMap?: Record<string, QuestionTelemetryStat>;
  telemetryValueModel?: TelemetryValueModelMeta;
  telemetryEnabled?: boolean;
  questionVotes?: Record<string, QuestionVote>;
  skipLowValue?: boolean;
  onToggleSkipLowValue?: () => void;
  records: Record<string, QuestionRecord>;
  dailyStats: DailyStats;
  masteredPoints: Record<string, boolean>;
  soundEnabled: boolean;
  autoAdvance: boolean;
  onToggleAutoAdvance: () => void;
  shuffleOptions?: boolean;
  onToggleShuffleOptions?: () => void;
  sectionCursors: Record<string, string>;
  onUpdateSectionCursor: (sectionId: string, questionId: string) => void;
  onCycleDailyGoal: () => void;
  onToggleMasteredPoint: (pointId: string) => void;
  onCelebrate: () => void;
  selectedSectionId: string;
  onSelectSection: (sectionId: string) => void;
  viewMode: 'notes' | 'practice';
  onChangeViewMode: (mode: 'notes' | 'practice') => void;
  highlightPointId: string | null;
  onHighlightPoint: (pointId: string | null) => void;
  onSprintActiveChange?: (active: boolean) => void;
  zenMode?: boolean;
  onExitZenMode?: () => void;
  tourActive?: boolean;
  tourResetNonce?: number;
  onTourClozeModeChange?: (enabled: boolean) => void;
  onTourClozeRevealed?: () => void;
  onRecordAnswer: (
    questionId: string,
    isCorrect: boolean,
    durationSec: number,
    comboAfterAnswer?: number,
  ) => {
    removedFromWrongBook: boolean;
    awaitingSpacedConfirm?: boolean;
    spacedRemainingMin?: number;
    record: QuestionRecord;
  };
  onTelemetryAnswer?: (meta: TelemetryAnswerMeta) => void;
  onVoteQuestion?: (questionId: string, vote: QuestionVote | 'none', graded: GradedState) => void;
  onToggleBookmark: (questionId: string) => void;
  onMarkWrongMastered?: (questionId: string) => void;
  excludedChapterIds?: readonly string[];
  excludedSectionIds?: readonly string[];
  onToggleExcludeChapter?: (chapterId: string) => void;
  onToggleExcludeSection?: (sectionId: string) => void;
  onResetExcludedChapters?: () => void;
  disputedMap?: Record<string, DisputedQuestionInfo>;
  renderFeedbackAction?: (question: Question) => React.ReactNode;
  renderFeedbackFooter?: (question: Question) => React.ReactNode;
}

export const StudyModule: React.FC<StudyModuleProps> = React.memo(
  ({
    chapters,
    banks,
    activeBank,
    onChangeBank,
    dedupeEnabled,
    onToggleDedupe,
    rawAllCount,
    dedupedAllCount,
    questions,
    allQuestions,
    notesMap,
    telemetryMap,
    telemetryValueModel,
    telemetryEnabled = true,
    questionVotes,
    skipLowValue = false,
    onToggleSkipLowValue,
    records,
    dailyStats,
    masteredPoints,
    soundEnabled,
    autoAdvance,
    onToggleAutoAdvance,
    shuffleOptions = false,
    onToggleShuffleOptions,
    sectionCursors,
    onUpdateSectionCursor,
    onCycleDailyGoal,
    onToggleMasteredPoint,
    onCelebrate,
    selectedSectionId,
    onSelectSection,
    viewMode,
    onChangeViewMode,
    highlightPointId,
    onHighlightPoint,
    onSprintActiveChange,
    zenMode = false,
    onExitZenMode,
    tourActive = false,
    tourResetNonce = 0,
    onTourClozeModeChange,
    onTourClozeRevealed,
    onRecordAnswer,
    onTelemetryAnswer,
    onVoteQuestion,
    onToggleBookmark,
    onMarkWrongMastered,
    excludedChapterIds,
    excludedSectionIds,
    onToggleExcludeChapter,
    onToggleExcludeSection,
    onResetExcludedChapters,
    disputedMap,
    renderFeedbackAction,
    renderFeedbackFooter,
  }) => {
    const excludedSectionSet = useMemo(
      () => resolveExcludedSectionSet(chapters, excludedChapterIds, excludedSectionIds),
      [chapters, excludedChapterIds, excludedSectionIds],
    );
    const curatedBankMeta = useMemo(
      () =>
        banks.find(
          (b) =>
            b.isCurated ||
            b.virtualOnly ||
            b.id.endsWith(':jingxuan') ||
            b.id.endsWith(':curated') ||
            b.id === 'jingxuan' ||
            b.id === 'curated',
        ),
      [banks],
    );
    const [filterMode, setFilterMode] = useState<PracticeFilterMode>('all');
    const [shuffleOrder, setShuffleOrder] = useState(false);
    const [recommendSort, setRecommendSort] = useState(false);
    const [showValueNotice, setShowValueNotice] = useState(false);
    const [mobileTreeOpen, setMobileTreeOpen] = useState(false);
    const [sprintQuestions, setSprintQuestions] = useState<Question[] | null>(null);

    const questionsBySection = useMemo(() => {
      const map = new Map<string, Question[]>();
      for (const q of questions) {
        const list = map.get(q.sectionId);
        if (list) list.push(q);
        else map.set(q.sectionId, [q]);
      }
      return map;
    }, [questions]);

    const orderedSections = useMemo(
      () => chapters.flatMap((ch) => ch.sections.map((sec) => ({ chapter: ch, section: sec }))),
      [chapters],
    );

    const sectionLookup = useMemo(() => {
      const map = new Map<string, { chapter: ChapterMeta; section: SectionMeta; idx: number }>();
      orderedSections.forEach((item, idx) => {
        map.set(item.section.id, { ...item, idx });
      });
      return map;
    }, [orderedSections]);

    const currentInfo = sectionLookup.get(selectedSectionId) ?? { ...orderedSections[0], idx: 0 };

    const nextSectionItem =
      currentInfo.idx + 1 < orderedSections.length ? orderedSections[currentInfo.idx + 1] : null;

    const sectionQuestions = useMemo(
      () => questionsBySection.get(currentInfo.section.id) ?? [],
      [questionsBySection, currentInfo.section.id],
    );

    const chapterQuestions = useMemo(
      () => questions.filter((q) => q.chapterId === currentInfo.chapter.id),
      [questions, currentInfo.chapter.id],
    );

    const chapterReadiness = useMemo(
      () =>
        computeChapterValueReadiness(
          chapterQuestions,
          sectionQuestions,
          telemetryMap,
          telemetryEnabled,
          telemetryValueModel,
        ),
      [chapterQuestions, sectionQuestions, telemetryMap, telemetryEnabled, telemetryValueModel],
    );

    const canFilterLowValue = chapterReadiness.status === 'ready';
    const effectiveSkipLow = Boolean(skipLowValue && canFilterLowValue);
    const canRecommendSort =
      chapterReadiness.status === 'ready' || chapterReadiness.status === 'ready_no_low';

    const batchOptions: SectionPracticeBatchOptions = {
      skipLowValue: effectiveSkipLow,
      recommendSort: recommendSort && canRecommendSort,
      telemetryMap,
      chapterReady: canFilterLowValue,
    };

    const [practiceBatch, setPracticeBatch] = useState<PracticeBatchSnapshot>(() =>
      createBatchSnapshot(
        sectionQuestions,
        'all',
        false,
        sectionCursors[currentInfo.section.id],
        records,
        false,
        batchOptions,
      ),
    );

    if (
      practiceBatch.sourceQuestions !== sectionQuestions ||
      practiceBatch.skipLowApplied !== effectiveSkipLow ||
      practiceBatch.recommendSort !== (recommendSort && canRecommendSort)
    ) {
      setPracticeBatch(
        createBatchSnapshot(
          sectionQuestions,
          filterMode,
          shuffleOrder,
          sectionCursors[currentInfo.section.id],
          records,
          false,
          batchOptions,
        ),
      );
    }

    const counts = useMemo(() => {
      let unanswered = 0;
      let judge = 0;
      let single = 0;
      let multiple = 0;
      let wrong = 0;
      for (const q of sectionQuestions) {
        const rec = records[q.id];
        if (!rec || rec.attempts === 0) unanswered += 1;
        if (q.type === 'judge') judge += 1;
        else if (q.type === 'single') single += 1;
        else multiple += 1;
        if (rec?.inWrongBook) wrong += 1;
      }
      return { unanswered, judge, single, multiple, wrong };
    }, [sectionQuestions, records]);

    const practiceQuestions = practiceBatch.questions;
    const initialQuestionId = practiceBatch.initialQuestionId;

    const refreshPracticeBatch = (
      nextFilter: PracticeFilterMode = filterMode,
      nextShuffle: boolean = shuffleOrder,
      preferInstant = false,
      nextRecommend: boolean = recommendSort,
    ) => {
      setPracticeBatch(
        createBatchSnapshot(
          sectionQuestions,
          nextFilter,
          nextShuffle,
          sectionCursors[currentInfo.section.id],
          records,
          preferInstant,
          {
            skipLowValue: effectiveSkipLow,
            recommendSort: nextRecommend && canRecommendSort,
            telemetryMap,
            chapterReady: canFilterLowValue,
          },
        ),
      );
    };

    const handleSelectSection = (secId: string) => {
      onSelectSection(secId);
      setSprintQuestions(null);
      onSprintActiveChange?.(false);
      onHighlightPoint(null);
      onChangeViewMode('notes');
      setFilterMode('all');
      setShowValueNotice(false);
      setMobileTreeOpen(false);
      const nextSource = questionsBySection.get(secId) ?? [];
      setPracticeBatch(
        createBatchSnapshot(
          nextSource,
          'all',
          shuffleOrder,
          sectionCursors[secId],
          records,
          false,
          batchOptions,
        ),
      );
    };

    const handleChangeFilterMode = (nextMode: PracticeFilterMode) => {
      setFilterMode(nextMode);
      refreshPracticeBatch(nextMode, shuffleOrder);
    };

    const handleToggleShuffle = () => {
      const nextShuffle = !shuffleOrder;
      setShuffleOrder(nextShuffle);
      if (nextShuffle && recommendSort) setRecommendSort(false);
      refreshPracticeBatch(filterMode, nextShuffle, false, nextShuffle ? false : recommendSort);
    };

    const handleClickSkipLowValue = () => {
      playSoftClick(soundEnabled);
      if (chapterReadiness.status === 'offline' || chapterReadiness.status === 'insufficient') {
        setShowValueNotice(true);
        return;
      }
      if (chapterReadiness.status === 'ready_no_low' && !skipLowValue) {
        setShowValueNotice(true);
      }
      onToggleSkipLowValue?.();
    };

    const handleClickRecommendSort = () => {
      playSoftClick(soundEnabled);
      if (!canRecommendSort) {
        setShowValueNotice(true);
        return;
      }
      const nextRec = !recommendSort;
      setRecommendSort(nextRec);
      const nextShuffle = nextRec ? false : shuffleOrder;
      if (nextRec && shuffleOrder) setShuffleOrder(false);
      refreshPracticeBatch(filterMode, nextShuffle, false, nextRec);
    };

    const handleJumpToNote = (sectionId: string, pointId?: string) => {
      if (sectionId && sectionId !== currentInfo.section.id) {
        onSelectSection(sectionId);
      }
      setSprintQuestions(null);
      onSprintActiveChange?.(false);
      onChangeViewMode('notes');
      onHighlightPoint(pointId ?? null);
    };

    const handleQuickSprint = () => {
      const scopedPool =
        excludedSectionSet.size > 0
          ? allQuestions.filter((q) => !excludedSectionSet.has(q.sectionId))
          : allQuestions;
      if (scopedPool.length === 0) return;
      setSprintQuestions(
        buildQuickSprintQuestions(scopedPool, records, Date.now(), 10, telemetryMap),
      );
      onSprintActiveChange?.(true);
    };

    const filterChips: { id: PracticeFilterMode; label: string; count: number }[] = [
      { id: 'all', label: '全部', count: sectionQuestions.length },
      ...(counts.unanswered > 0 && counts.unanswered < sectionQuestions.length
        ? [{ id: 'unanswered' as const, label: '未做', count: counts.unanswered }]
        : []),
      ...(counts.multiple > 0
        ? [{ id: 'multiple' as const, label: '多选', count: counts.multiple }]
        : []),
      ...(counts.judge > 0 ? [{ id: 'judge' as const, label: '判断', count: counts.judge }] : []),
      ...(counts.wrong > 0 ? [{ id: 'wrong' as const, label: '错题', count: counts.wrong }] : []),
    ];

    const modeTabs: FloatingButtonItem[] = useMemo(() => {
      const items: FloatingButtonItem[] = [{ id: 'notes', title: '背诵要点', icon: BookOpen }];
      if (sectionQuestions.length > 0) {
        items.push({
          id: 'practice',
          title: '刷题练习',
          icon: PenLine,
          badge: sectionQuestions.length,
        });
      }
      return items;
    }, [sectionQuestions.length]);

    const activeViewMode = sectionQuestions.length === 0 ? 'notes' : viewMode;

    return (
      <div className="mx-auto max-w-[1380px] space-y-4 px-2.5 py-4 sm:px-6 sm:py-5">
        {!zenMode && (
          <DailyMomentumBar
            stats={dailyStats}
            onCycleGoal={onCycleDailyGoal}
            onQuickSprint={handleQuickSprint}
          />
        )}

        {sprintQuestions ? (
          <div className="mx-auto max-w-3xl">
            <PracticeView
              title="3 分钟智能快刷（精选 10 题）"
              questions={sprintQuestions}
              records={records}
              notesMap={notesMap}
              telemetryMap={telemetryMap}
              questionVotes={questionVotes}
              telemetryEnabled={telemetryEnabled}
              disputedMap={disputedMap}
              renderFeedbackAction={renderFeedbackAction}
              renderFeedbackFooter={renderFeedbackFooter}
              source="practice"
              soundEnabled={soundEnabled}
              autoAdvance={autoAdvance}
              onToggleAutoAdvance={onToggleAutoAdvance}
              shuffleOptions={shuffleOptions && !tourActive}
              onToggleShuffleOptions={onToggleShuffleOptions}
              onJumpToNote={handleJumpToNote}
              onCelebrate={onCelebrate}
              onRecordAnswer={onRecordAnswer}
              onTelemetryAnswer={onTelemetryAnswer}
              onVoteQuestion={onVoteQuestion}
              onToggleBookmark={onToggleBookmark}
              onMarkWrongMastered={onMarkWrongMastered}
              exitLabel="返回章节学习"
              onExit={() => {
                setSprintQuestions(null);
                onSprintActiveChange?.(false);
              }}
            />
          </div>
        ) : (
          <>
            {zenMode && (
              <div className="mx-auto flex max-w-3xl items-center justify-between gap-3 rounded-full border border-black/[0.1] bg-zinc-50/90 px-3.5 py-1.5 text-xs dark:border-white/[0.12] dark:bg-zinc-900/70">
                <span className="flex min-w-0 items-center gap-2 text-zinc-600 dark:text-zinc-300">
                  <span
                    aria-hidden="true"
                    className="size-1.5 shrink-0 rounded-full bg-[#5b7a4a] dark:bg-[#7fa36b]"
                  />
                  <span className="truncate font-medium">
                    专注模式 · {currentInfo.chapter.title} · {currentInfo.section.title}
                  </span>
                </span>
                {onExitZenMode && (
                  <button
                    type="button"
                    onClick={onExitZenMode}
                    className={cn(
                      'inline-flex shrink-0 items-center gap-1 rounded-full border border-zinc-200 bg-white px-2.5 py-0.5 text-[11px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:text-zinc-950 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:text-white',
                      FOCUS_RING,
                    )}
                  >
                    <Minimize2 aria-hidden="true" className="size-3" />
                    <span>退出专注</span>
                  </button>
                )}
              </div>
            )}

            {/* Mobile Drawer Trigger */}
            {!zenMode && (
              <div className="flex items-center justify-between gap-2 lg:hidden">
                <div className="flex shrink-0 items-center gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => setMobileTreeOpen(true)}
                    className="h-8 shrink-0 touch-manipulation gap-1.5"
                  >
                    <Menu aria-hidden="true" className="size-3.5" />
                    <span>目录</span>
                  </Button>
                  {activeBank === 'all' && curatedBankMeta && (
                    <button
                      type="button"
                      onClick={() => onChangeBank(curatedBankMeta.id)}
                      className={cn(
                        'inline-flex h-8 shrink-0 touch-manipulation items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-2.5 text-[11px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-100',
                        FOCUS_RING,
                      )}
                    >
                      <span
                        aria-hidden="true"
                        className="size-1.5 shrink-0 rounded-full bg-emerald-500 dark:bg-emerald-400"
                      />
                      <span>精选库</span>
                    </button>
                  )}
                </div>
                <span className="min-w-0 truncate text-xs text-zinc-500 dark:text-zinc-400">
                  {currentInfo.chapter.title} · {currentInfo.section.title}
                </span>
              </div>
            )}

            {/* Mobile BUI Drawer */}
            <SidebarDrawer
              open={mobileTreeOpen}
              onClose={() => setMobileTreeOpen(false)}
              chapters={chapters}
              banks={banks}
              activeBank={activeBank}
              onChangeBank={onChangeBank}
              dedupeEnabled={dedupeEnabled}
              onToggleDedupe={onToggleDedupe}
              rawAllCount={rawAllCount}
              dedupedAllCount={dedupedAllCount}
              questionsBySection={questionsBySection}
              records={records}
              selectedSectionId={currentInfo.section.id}
              onSelectSection={handleSelectSection}
              excludedChapterIds={excludedChapterIds}
              excludedSectionIds={excludedSectionIds}
              onToggleExcludeChapter={onToggleExcludeChapter}
              onToggleExcludeSection={onToggleExcludeSection}
              onResetExcludedChapters={onResetExcludedChapters}
            />

            <div
              className={
                zenMode
                  ? 'mx-auto max-w-3xl'
                  : 'grid grid-cols-1 gap-5 lg:grid-cols-[264px_minmax(0,1fr)] min-[1380px]:grid-cols-[272px_minmax(0,1fr)]'
              }
            >
              {/* Desktop Sidebar */}
              {!zenMode && (
                <div className="hidden lg:sticky lg:top-20 lg:block lg:h-[calc(100vh-6.5rem)]">
                  <SidebarTree
                    chapters={chapters}
                    banks={banks}
                    activeBank={activeBank}
                    onChangeBank={onChangeBank}
                    dedupeEnabled={dedupeEnabled}
                    onToggleDedupe={onToggleDedupe}
                    rawAllCount={rawAllCount}
                    dedupedAllCount={dedupedAllCount}
                    questionsBySection={questionsBySection}
                    records={records}
                    selectedSectionId={currentInfo.section.id}
                    onSelectSection={handleSelectSection}
                    excludedChapterIds={excludedChapterIds}
                    excludedSectionIds={excludedSectionIds}
                    onToggleExcludeChapter={onToggleExcludeChapter}
                    onToggleExcludeSection={onToggleExcludeSection}
                    onResetExcludedChapters={onResetExcludedChapters}
                  />
                </div>
              )}

              {/* Main Focus Area: 1 Mode at a Time */}
              <div className="min-w-0 space-y-4">
                {excludedSectionSet.has(currentInfo.section.id) && (
                  <InlineAlert
                    tone="info"
                    title="本节当前已屏蔽（不会出现在模考与智能快刷中）"
                    description="你仍可在此正常浏览背诵要点或单独练习本节题目。"
                    action={
                      onToggleExcludeSection ? (
                        <Button
                          variant="outline"
                          size="xs"
                          onClick={() => onToggleExcludeSection(currentInfo.section.id)}
                        >
                          取消屏蔽本节
                        </Button>
                      ) : undefined
                    }
                  />
                )}
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                  <div className="flex w-full flex-wrap items-center gap-2 sm:w-auto">
                    <FloatingButtonGroup
                      items={modeTabs}
                      value={activeViewMode}
                      label="学习模式"
                      tablistClassName="w-full sm:w-auto"
                      tabClassName="flex-1 justify-center sm:flex-initial"
                      onChange={(id) => {
                        const nextView = id as 'notes' | 'practice';
                        onHighlightPoint(null);
                        if (nextView === 'practice' && activeViewMode !== 'practice') {
                          refreshPracticeBatch(filterMode, shuffleOrder);
                        }
                        onChangeViewMode(nextView);
                      }}
                    />

                    {activeViewMode === 'practice' && sectionQuestions.length > 0 && (
                      <Button
                        variant={skipLowValue && canFilterLowValue ? 'default' : 'outline'}
                        size="pill"
                        aria-pressed={skipLowValue && canFilterLowValue}
                        onClick={handleClickSkipLowValue}
                        className="h-8 shrink-0 gap-1.5 px-3 text-xs"
                      >
                        <Filter aria-hidden="true" className="size-3" />
                        <span>跳过低价值题</span>
                        {chapterReadiness.status === 'ready' ? (
                          <span className="bui-mono text-[10px] opacity-80">
                            {skipLowValue
                              ? `已省${chapterReadiness.sectionLowValueCount}`
                              : chapterReadiness.sectionLowValueCount > 0
                                ? `可省${chapterReadiness.sectionLowValueCount}`
                                : `本章-${chapterReadiness.chapterLowValueCount}`}
                          </span>
                        ) : (
                          <span className="text-[10px] opacity-70">
                            {chapterReadiness.status === 'ready_no_low' ? '暂无低质' : '数据积累中'}
                          </span>
                        )}
                      </Button>
                    )}
                  </div>

                  {activeViewMode === 'practice' && sectionQuestions.length > 0 && (
                    <div className="no-scrollbar flex w-full flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5 sm:w-auto sm:flex-wrap sm:overflow-visible sm:pb-0">
                      {filterChips.map((chip) => {
                        const active = filterMode === chip.id;
                        return (
                          <button
                            key={chip.id}
                            type="button"
                            aria-pressed={active}
                            onClick={() => handleChangeFilterMode(chip.id)}
                            className={cn(
                              'shrink-0 rounded-full px-3 py-1 text-xs font-medium tabular-nums transition-colors duration-150',
                              active
                                ? 'bg-zinc-900 text-zinc-50 dark:bg-zinc-100 dark:text-zinc-900'
                                : 'border border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-50 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100',
                              FOCUS_RING,
                            )}
                          >
                            {chip.label} {chip.count}
                          </button>
                        );
                      })}

                      <Button
                        variant={recommendSort && canRecommendSort ? 'default' : 'outline'}
                        size="pill"
                        aria-pressed={recommendSort && canRecommendSort}
                        onClick={handleClickRecommendSort}
                        className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                      >
                        <Sparkles aria-hidden="true" className="size-3" />
                        <span>好题优先</span>
                      </Button>

                      <Button
                        variant={shuffleOrder ? 'default' : 'outline'}
                        size="pill"
                        aria-pressed={shuffleOrder}
                        onClick={handleToggleShuffle}
                        className="h-7 shrink-0 gap-1 px-2.5 text-xs"
                      >
                        <Shuffle aria-hidden="true" className="size-3" />
                        <span>随机</span>
                      </Button>
                    </div>
                  )}
                </div>

                {showValueNotice && (
                  <InlineAlert
                    tone="info"
                    title={
                      chapterReadiness.status === 'offline'
                        ? '尚未连接遥测，暂未生成题目价值列表'
                        : chapterReadiness.status === 'insufficient'
                          ? '数据不足，尚未生成当前章节的题目价值列表'
                          : '本章节暂无低价值题需要跳过'
                    }
                    description={
                      chapterReadiness.status === 'offline'
                        ? '当前处于离线或未连接遥测服务环境。刷题后仍可在解析卡中点击「绝世好题 / 垃圾题」本地标记，联网且群体样本充足后将自动生成章节价值榜。'
                        : chapterReadiness.status === 'insufficient'
                          ? `当前章节已达标 ${chapterReadiness.chapterReadyCount}/${chapterReadiness.chapterRequiredCount} 题（单题需至少 ${chapterReadiness.minAnswers} 人有效首答或 ${chapterReadiness.minVotes} 条有效质量评价）。建议先正常刷题并在解析下方点击「绝世好题 / 垃圾题」，样本达标后即可开启智能过滤与推荐。`
                          : `本章节已达标 ${chapterReadiness.chapterReadyCount}/${chapterReadiness.chapterTotalCount} 题，暂未发现低价值水题/错题（含 ${chapterReadiness.chapterGemCount} 道高价值好题），已为你保留开关偏好。`
                    }
                    action={
                      <Button variant="ghost" size="xs" onClick={() => setShowValueNotice(false)}>
                        知道了
                      </Button>
                    }
                  />
                )}

                {activeViewMode === 'notes' ? (
                  <NotesCard
                    key={`${currentInfo.section.id}-${tourResetNonce}`}
                    chapterTitle={currentInfo.chapter.title}
                    section={currentInfo.section}
                    note={notesMap[currentInfo.section.id]}
                    totalQuestions={sectionQuestions.length}
                    masteredPoints={masteredPoints}
                    soundEnabled={soundEnabled}
                    highlightPointId={highlightPointId}
                    onToggleMasteredPoint={onToggleMasteredPoint}
                    onClozeModeChange={onTourClozeModeChange}
                    onClozeRevealed={onTourClozeRevealed}
                    onStartPractice={() => {
                      setFilterMode('all');
                      refreshPracticeBatch('all', tourActive ? false : shuffleOrder, tourActive);
                      onHighlightPoint(null);
                      onChangeViewMode('practice');
                    }}
                  />
                ) : (
                  <PracticeView
                    key={`study-practice-${tourResetNonce}`}
                    title={`${currentInfo.chapter.title} · ${currentInfo.section.title}`}
                    questions={practiceQuestions}
                    records={records}
                    notesMap={notesMap}
                    telemetryMap={telemetryMap}
                    questionVotes={questionVotes}
                    telemetryEnabled={telemetryEnabled}
                    disputedMap={disputedMap}
                    renderFeedbackAction={renderFeedbackAction}
                    renderFeedbackFooter={renderFeedbackFooter}
                    source="practice"
                    wrongBookMode={filterMode === 'wrong'}
                    soundEnabled={soundEnabled}
                    autoAdvance={autoAdvance && !tourActive}
                    onToggleAutoAdvance={onToggleAutoAdvance}
                    shuffleOptions={shuffleOptions && !tourActive}
                    onToggleShuffleOptions={onToggleShuffleOptions}
                    initialQuestionId={initialQuestionId}
                    onIndexChange={(qid) => {
                      if (!tourActive) onUpdateSectionCursor(currentInfo.section.id, qid);
                    }}
                    onJumpToNote={handleJumpToNote}
                    onCelebrate={onCelebrate}
                    onNextSection={
                      nextSectionItem
                        ? () => handleSelectSection(nextSectionItem.section.id)
                        : undefined
                    }
                    nextSectionLabel={
                      nextSectionItem ? `下一节：${nextSectionItem.section.title}` : undefined
                    }
                    onRecordAnswer={onRecordAnswer}
                    onTelemetryAnswer={onTelemetryAnswer}
                    onVoteQuestion={onVoteQuestion}
                    onToggleBookmark={onToggleBookmark}
                    onMarkWrongMastered={onMarkWrongMastered}
                    exitLabel={
                      effectiveSkipLow && practiceQuestions.length === 0
                        ? '关闭低价值过滤'
                        : '回看笔记'
                    }
                    onExit={
                      effectiveSkipLow && practiceQuestions.length === 0
                        ? () => onToggleSkipLowValue?.()
                        : () => onChangeViewMode('notes')
                    }
                  />
                )}
              </div>
            </div>
          </>
        )}
      </div>
    );
  },
);
