import {
  BarChart3,
  Bookmark,
  Brain,
  CheckCircle2,
  Eye,
  EyeOff,
  Flame,
  History,
  Play,
  RotateCcw,
  Shuffle,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import { FOCUS_RING, enterStyle } from '../lib/motion';
import { cn } from '../lib/utils';
import type {
  BankMeta,
  ChapterMeta,
  DisputedQuestionInfo,
  Question,
  QuestionRecord,
  QuestionTelemetryStat,
  QuestionVote,
  SectionNote,
  TelemetryAnswerMeta,
  WrongBookMode,
} from '../types';
import { resolveExcludedSectionSet, shuffleArray } from '../utils/examGenerator';
import { computeWeakSections, getMatchedNotePoints } from '../utils/questionUtils';
import { getWrongBookCooldownRemainingMs, isDueForEbbinghaus } from '../utils/storage';
import type { GradedState } from './practice/PracticeFeedback';
import { PracticeView } from './PracticeView';
import { ReviewQuestionCard } from './review/ReviewQuestionCard';
import { Badge, Button, Card, EmptyState, FloatingButtonGroup, HoldButton } from './bui';

interface ReviewModuleProps {
  banks: BankMeta[];
  chapters: ChapterMeta[];
  questions: Question[];
  notesMap: Record<string, SectionNote>;
  telemetryMap?: Record<string, QuestionTelemetryStat>;
  questionVotes?: Record<string, QuestionVote>;
  telemetryEnabled?: boolean;
  records: Record<string, QuestionRecord>;
  wrongBookMode: WrongBookMode;
  onChangeWrongBookMode: (mode: WrongBookMode) => void;
  soundEnabled: boolean;
  autoAdvance: boolean;
  onToggleAutoAdvance: () => void;
  onCelebrate: () => void;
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
  onRemoveFromWrongBook: (questionId: string, options?: { silent?: boolean }) => void;
  onReturnToWrongBook: (questionId: string) => void;
  excludedChapterIds?: readonly string[];
  excludedSectionIds?: readonly string[];
  onResetExcludedChapters?: () => void;
  onDrillActiveChange?: (active: boolean) => void;
  disputedMap?: Record<string, DisputedQuestionInfo>;
  renderFeedbackAction?: (question: Question) => React.ReactNode;
  renderFeedbackFooter?: (question: Question) => React.ReactNode;
}

type ReviewSubTab = 'wrong' | 'special' | 'bookmarks';
type WrongBookView = 'active' | 'mastered';
type MultiScope = 'all' | '5opts' | string;

export const ReviewModule: React.FC<ReviewModuleProps> = React.memo(
  ({
    banks,
    chapters,
    questions,
    notesMap,
    telemetryMap,
    questionVotes,
    telemetryEnabled = true,
    records,
    wrongBookMode,
    onChangeWrongBookMode,
    soundEnabled,
    autoAdvance,
    onToggleAutoAdvance,
    onCelebrate,
    onRecordAnswer,
    onTelemetryAnswer,
    onVoteQuestion,
    onToggleBookmark,
    onRemoveFromWrongBook,
    onReturnToWrongBook,
    excludedChapterIds,
    excludedSectionIds,
    onDrillActiveChange,
    disputedMap,
    renderFeedbackAction,
    renderFeedbackFooter,
  }) => {
    const [subTab, setSubTab] = useState<ReviewSubTab>('wrong');
    const [wrongView, setWrongView] = useState<WrongBookView>('active');
    const [includeExcluded, setIncludeExcluded] = useState(false);
    const [chapterFilter, setChapterFilter] = useState<string>('all');
    const [bookmarkChapterFilter, setBookmarkChapterFilter] = useState<string>('all');
    const [bookmarkShowAnswers, setBookmarkShowAnswers] = useState(true);
    const [wrongShowAnswers, setWrongShowAnswers] = useState(true);
    const [multiScope, setMultiScope] = useState<MultiScope>('all');

    const excludedSectionSet = useMemo(
      () => resolveExcludedSectionSet(chapters, excludedChapterIds, excludedSectionIds),
      [chapters, excludedChapterIds, excludedSectionIds],
    );

    const hiddenWrongCount = useMemo(() => {
      if (excludedSectionSet.size === 0 || includeExcluded) return 0;
      let count = 0;
      for (const q of questions) {
        if (excludedSectionSet.has(q.sectionId) && records[q.id]?.inWrongBook) {
          count += 1;
        }
      }
      return count;
    }, [questions, records, excludedSectionSet, includeExcluded]);

    const scopedQuestions = useMemo(() => {
      if (excludedSectionSet.size === 0 || includeExcluded) return questions;
      return questions.filter((q) => !excludedSectionSet.has(q.sectionId));
    }, [questions, excludedSectionSet, includeExcluded]);

    const scopedChapters = useMemo(() => {
      if (excludedSectionSet.size === 0 || includeExcluded) return chapters;
      return chapters.filter((ch) =>
        ch.sections.length === 0
          ? true
          : ch.sections.some((s) => !excludedSectionSet.has(s.id)),
      );
    }, [chapters, excludedSectionSet, includeExcluded]);

    const [drillSession, setDrillSession] = useState<{
      title: string;
      wrongBookMode: boolean;
      source: 'practice' | 'wrong_book' | 'ebbinghaus' | 'multi_drill' | 'judge_drill' | 'bookmark';
      questions: Question[];
    } | null>(null);

    useEffect(() => {
      onDrillActiveChange?.(Boolean(drillSession));
      return () => onDrillActiveChange?.(false);
    }, [drillSession, onDrillActiveChange]);

    const wrongQuestions = useMemo(() => {
      return scopedQuestions
        .filter((q) => {
          if (!records[q.id]?.inWrongBook) return false;
          if (chapterFilter !== 'all' && q.chapterId !== chapterFilter) return false;
          return true;
        })
        .sort((a, b) => (records[b.id]?.wrongCount ?? 0) - (records[a.id]?.wrongCount ?? 0));
    }, [scopedQuestions, records, chapterFilter]);

    const masteredWrongQuestions = useMemo(() => {
      return scopedQuestions
        .filter((q) => {
          const rec = records[q.id];
          if (!rec || rec.wrongCount <= 0 || rec.inWrongBook) return false;
          if (chapterFilter !== 'all' && q.chapterId !== chapterFilter) return false;
          return true;
        })
        .sort((a, b) => {
          const wa = records[a.id]?.wrongCount ?? 0;
          const wb = records[b.id]?.wrongCount ?? 0;
          if (wb !== wa) return wb - wa;
          return (records[b.id]?.lastWrongAt ?? 0) - (records[a.id]?.lastWrongAt ?? 0);
        });
    }, [scopedQuestions, records, chapterFilter]);

    const allHistoricalWrongQuestions = useMemo(() => {
      return scopedQuestions
        .filter((q) => {
          const rec = records[q.id];
          if (!rec || rec.wrongCount <= 0) return false;
          if (chapterFilter !== 'all' && q.chapterId !== chapterFilter) return false;
          return true;
        })
        .sort((a, b) => {
          const actA = records[a.id]?.inWrongBook ? 1 : 0;
          const actB = records[b.id]?.inWrongBook ? 1 : 0;
          if (actB !== actA) return actB - actA;
          return (records[b.id]?.wrongCount ?? 0) - (records[a.id]?.wrongCount ?? 0);
        });
    }, [scopedQuestions, records, chapterFilter]);

    const redListQuestions = useMemo(
      () =>
        scopedQuestions
          .filter((q) => (records[q.id]?.wrongCount ?? 0) >= 2 && records[q.id]?.inWrongBook)
          .sort((a, b) => (records[b.id]?.wrongCount ?? 0) - (records[a.id]?.wrongCount ?? 0)),
      [scopedQuestions, records],
    );

    const weakSections = useMemo(
      () => computeWeakSections(scopedChapters, scopedQuestions, records).slice(0, 3),
      [scopedChapters, scopedQuestions, records],
    );

    const [nowTs, setNowTs] = useState(() => Date.now());
    useEffect(() => {
      const id = window.setInterval(() => setNowTs(Date.now()), 30000);
      return () => window.clearInterval(id);
    }, []);

    const dueEbbinghaus = useMemo(() => {
      return scopedQuestions.filter((q) => isDueForEbbinghaus(records[q.id], nowTs));
    }, [scopedQuestions, records, nowTs]);

    const allMultipleQuestions = useMemo(
      () => scopedQuestions.filter((q) => q.type === 'multiple'),
      [scopedQuestions],
    );

    const fiveOptMultipleCount = useMemo(
      () => allMultipleQuestions.filter((q) => q.options.length === 5).length,
      [allMultipleQuestions],
    );

    const multiScopeItems = useMemo(() => {
      const items: { id: MultiScope; title: string }[] = [
        { id: 'all', title: `全部题库 (${allMultipleQuestions.length}题)` },
      ];
      for (const b of banks) {
        const cnt = allMultipleQuestions.filter((q) => q.bankId === b.id).length;
        if (cnt > 0) {
          const shortName = b.name.split('·')[0] || b.name;
          items.push({ id: b.id, title: `${shortName} (${cnt}题)` });
        }
      }
      if (fiveOptMultipleCount > 0) {
        items.push({ id: '5opts', title: `仅五选项 (${fiveOptMultipleCount}题)` });
      }
      return items;
    }, [banks, allMultipleQuestions, fiveOptMultipleCount]);

    const effectiveMultiScope = useMemo<MultiScope>(
      () => (multiScopeItems.some((it) => it.id === multiScope) ? multiScope : 'all'),
      [multiScopeItems, multiScope],
    );

    const multiPool = useMemo(() => {
      return allMultipleQuestions.filter((q) => {
        if (effectiveMultiScope === 'all') return true;
        if (effectiveMultiScope === '5opts') return q.options.length === 5;
        return q.bankId === effectiveMultiScope;
      });
    }, [allMultipleQuestions, effectiveMultiScope]);

    const judgePool = useMemo(
      () => scopedQuestions.filter((q) => q.type === 'judge'),
      [scopedQuestions],
    );

    const hardestTelemetryPool = useMemo(() => {
      if (!telemetryMap) return [];
      return scopedQuestions
        .filter((q) => Boolean(telemetryMap[q.id]))
        .sort((a, b) => {
          const sa = telemetryMap[a.id]!;
          const sb = telemetryMap[b.id]!;
          if (sa.accuracy !== sb.accuracy) return sa.accuracy - sb.accuracy;
          return sb.n - sa.n;
        })
        .slice(0, 50);
    }, [scopedQuestions, telemetryMap]);

    const bookmarkedQuestions = useMemo(
      () => scopedQuestions.filter((q) => records[q.id]?.bookmarked),
      [scopedQuestions, records],
    );

    const bookmarkedChapterIds = useMemo(() => {
      const ids = new Set<string>();
      for (const q of bookmarkedQuestions) ids.add(q.chapterId);
      return ids;
    }, [bookmarkedQuestions]);

    const filteredBookmarkedQuestions = useMemo(() => {
      if (bookmarkChapterFilter === 'all') return bookmarkedQuestions;
      return bookmarkedQuestions.filter((q) => q.chapterId === bookmarkChapterFilter);
    }, [bookmarkedQuestions, bookmarkChapterFilter]);

    const getNoteHeadings = (q: Question): string[] => {
      const secNote = notesMap[q.sectionId];
      if (!secNote) return [];
      return getMatchedNotePoints(q, secNote).map((p) => p.heading);
    };

    const handleClearWrongBook = () => {
      for (const q of wrongQuestions) {
        onRemoveFromWrongBook(q.id, { silent: true });
      }
    };

    if (drillSession) {
      return (
        <div className="mx-auto max-w-3xl px-4 py-6 sm:px-6">
          <PracticeView
            title={drillSession.title}
            questions={drillSession.questions}
            records={records}
            notesMap={notesMap}
            telemetryMap={telemetryMap}
            questionVotes={questionVotes}
            telemetryEnabled={telemetryEnabled}
            disputedMap={disputedMap}
            renderFeedbackAction={renderFeedbackAction}
            renderFeedbackFooter={renderFeedbackFooter}
            source={drillSession.source}
            wrongBookMode={drillSession.wrongBookMode}
            soundEnabled={soundEnabled}
            autoAdvance={autoAdvance}
            onToggleAutoAdvance={onToggleAutoAdvance}
            onCelebrate={onCelebrate}
            onRecordAnswer={onRecordAnswer}
            onTelemetryAnswer={onTelemetryAnswer}
            onVoteQuestion={onVoteQuestion}
            onToggleBookmark={onToggleBookmark}
            onMarkWrongMastered={onRemoveFromWrongBook}
            onExit={() => {
              setDrillSession(null);
              setNowTs(Date.now());
            }}
          />
        </div>
      );
    }

    const subTabs = [
      {
        id: 'wrong',
        title: '错题本',
        icon: RotateCcw,
        badge: wrongQuestions.length || undefined,
        badgeTone: dueEbbinghaus.length > 0 ? ('danger' as const) : ('default' as const),
      },
      { id: 'special', title: '专项突击', icon: Flame },
      {
        id: 'bookmarks',
        title: '收藏夹',
        icon: Bookmark,
        badge: bookmarkedQuestions.length || undefined,
      },
    ];

    return (
      <div className="mx-auto max-w-5xl space-y-5 px-2.5 py-4 sm:px-6 sm:py-5">
        <div className="space-y-5">
          <div className="min-w-0 space-y-5">
            {/* Sub-navigation FloatingButtonGroup */}
            <div
              className="bui-enter flex items-center justify-between gap-3"
              style={enterStyle(0)}
            >
              <FloatingButtonGroup
                items={subTabs}
                value={subTab}
                onChange={(id) => setSubTab(id as ReviewSubTab)}
                label="复习模块切换"
                className="w-full sm:w-auto"
                tablistClassName="w-full justify-between sm:w-auto"
                tabClassName="flex-1 justify-center px-2 py-1.5 text-xs sm:flex-none sm:px-3"
              />
            </div>

            {subTab === 'wrong' && (
              <div className="space-y-4">
                {/* Weakness Diagnosis & Red-List Card */}
                {(weakSections.length > 0 || redListQuestions.length > 0) && (
                  <Card radius="2xl" className="bui-enter p-3.5 sm:p-5" style={enterStyle(1)}>
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                          薄弱诊断与考前红榜
                        </h3>
                        <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                          基于答题正确率识别最需巩固的小节，点击卡片直接开始突击。
                        </p>
                      </div>

                      {redListQuestions.length > 0 && (
                        <Button
                          variant="destructive"
                          size="sm"
                          onClick={() =>
                            setDrillSession({
                              title: '考前红榜突击（错 ≥ 2 次顽固题）',
                              wrongBookMode: true,
                              source: 'wrong_book',
                              questions: [...redListQuestions],
                            })
                          }
                          className="rounded-full"
                        >
                          <Flame aria-hidden="true" className="size-3.5 fill-current" />
                          <span>考前红榜突击</span>
                          <span className="rounded-full bg-white/20 px-1.5 py-0.2 text-[10px] font-semibold tabular-nums">
                            {redListQuestions.length}
                          </span>
                        </Button>
                      )}
                    </div>

                    {weakSections.length > 0 && (
                      <div className="mt-4 grid gap-2.5 sm:grid-cols-3">
                        {weakSections.map((ws) => (
                          <button
                            key={ws.sectionId}
                            type="button"
                            onClick={() => {
                              const pool = questions.filter(
                                (q) =>
                                  q.sectionId === ws.sectionId &&
                                  (records[q.id]?.inWrongBook ||
                                    records[q.id]?.lastResult !== 'correct'),
                              );
                              setDrillSession({
                                title: `薄弱小节突击 · ${ws.sectionTitle}`,
                                wrongBookMode: true,
                                source: 'wrong_book',
                                questions:
                                  pool.length > 0
                                    ? pool
                                    : questions.filter((q) => q.sectionId === ws.sectionId),
                              });
                            }}
                            className={cn(
                              'flex flex-col justify-between rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 text-left transition-colors duration-150 ease-out hover:border-zinc-300 hover:bg-zinc-100/80 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-zinc-700 dark:hover:bg-zinc-900',
                              FOCUS_RING,
                            )}
                          >
                            <div className="flex items-start justify-between gap-2">
                              <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                                {ws.chapterTitle}
                              </span>
                              <Badge variant={ws.accuracy < 60 ? 'danger' : 'warning'} size="sm">
                                {ws.accuracy}%
                              </Badge>
                            </div>
                            <div className="mt-1.5 truncate text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                              {ws.sectionTitle.replace(/^第[一二三]节\s+/, '')}
                            </div>
                            <div className="mt-1 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                              已练 {ws.attempted} 题 · 错题 {ws.wrongCount}
                            </div>
                          </button>
                        ))}
                      </div>
                    )}
                  </Card>
                )}

                {/* Filter, Tier Switch & Action Toolbar Card */}
                <Card radius="2xl" className="bui-enter space-y-3 p-4" style={enterStyle(2)}>
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div
                      role="tablist"
                      aria-label="错题分类切换"
                      className="inline-flex rounded-xl border border-zinc-200 bg-zinc-100/80 p-1 dark:border-zinc-800 dark:bg-zinc-900/80"
                    >
                      <button
                        type="button"
                        role="tab"
                        aria-selected={wrongView === 'active'}
                        onClick={() => setWrongView('active')}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors duration-150',
                          wrongView === 'active'
                            ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-950 dark:text-zinc-50'
                            : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                          FOCUS_RING,
                        )}
                      >
                        <span>待攻克</span>
                        <span className="bui-mono rounded-full bg-zinc-100 px-1.5 py-0.2 text-[10px] font-semibold text-zinc-700 tabular-nums dark:bg-zinc-800 dark:text-zinc-300">
                          {wrongQuestions.length}
                        </span>
                      </button>
                      <button
                        type="button"
                        role="tab"
                        aria-selected={wrongView === 'mastered'}
                        onClick={() => setWrongView('mastered')}
                        className={cn(
                          'inline-flex items-center gap-1.5 rounded-lg px-3 py-1 text-xs font-medium transition-colors duration-150',
                          wrongView === 'mastered'
                            ? 'bg-white text-zinc-950 shadow-xs dark:bg-zinc-950 dark:text-zinc-50'
                            : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                          FOCUS_RING,
                        )}
                      >
                        <span>已掌握 · 曾错</span>
                        <span className="bui-mono rounded-full bg-emerald-50 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-700 tabular-nums dark:bg-emerald-500/15 dark:text-emerald-300">
                          {masteredWrongQuestions.length}
                        </span>
                      </button>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                        归档方式
                      </span>
                      <div
                        role="group"
                        aria-label="错题归档方式"
                        className="inline-flex rounded-lg border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-900"
                      >
                        <button
                          type="button"
                          aria-pressed={wrongBookMode === 'spaced'}
                          onClick={() => onChangeWrongBookMode('spaced')}
                          className={cn(
                            'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors duration-150',
                            wrongBookMode === 'spaced'
                              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                              : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                            FOCUS_RING,
                          )}
                        >
                          自动归档
                        </button>
                        <button
                          type="button"
                          aria-pressed={wrongBookMode === 'manual'}
                          onClick={() => onChangeWrongBookMode('manual')}
                          className={cn(
                            'rounded-md px-2.5 py-1 text-[11px] font-medium transition-colors duration-150',
                            wrongBookMode === 'manual'
                              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900'
                              : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                            FOCUS_RING,
                          )}
                        >
                          手动掌握
                        </button>
                      </div>
                    </div>
                  </div>

                  <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {wrongBookMode === 'spaced'
                      ? '自动归档：做错过的问题永不删除；跨 30 分钟连对 2 次将转入「已掌握」，考前可随时全量复盘。'
                      : '手动掌握：已进入「待攻克」的错题绝不自动转出，需由你手动点击「标为已掌握」归档。'}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-zinc-200/70 pt-3 dark:border-zinc-800/80">
                    <div className="flex flex-wrap items-center gap-2">
                      <select
                        aria-label="按章节筛选错题"
                        value={chapterFilter}
                        onChange={(e) => setChapterFilter(e.target.value)}
                        className={cn(
                          'h-8 rounded-lg border border-zinc-200 bg-white px-3 text-xs font-medium text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100',
                          FOCUS_RING,
                        )}
                      >
                        <option value="all">全部章节</option>
                        {scopedChapters.map((ch) => (
                          <option key={ch.id} value={ch.id}>
                            {ch.title} {ch.index > 0 ? ch.subtitle : ''}
                          </option>
                        ))}
                      </select>

                      {excludedSectionSet.size > 0 && (
                        <button
                          type="button"
                          onClick={() => setIncludeExcluded((prev) => !prev)}
                          className={cn(
                            'inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 text-[11px] font-medium transition-colors',
                            includeExcluded
                              ? 'border-zinc-300 bg-zinc-100 text-zinc-800 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200'
                              : 'border-amber-200/90 bg-amber-50/70 text-amber-800 hover:bg-amber-100/70 dark:border-amber-500/30 dark:bg-amber-500/10 dark:text-amber-200',
                            FOCUS_RING,
                          )}
                        >
                          {includeExcluded ? (
                            <span>正在含屏蔽小节（点此隐藏）</span>
                          ) : (
                            <span>
                              已隐藏 {excludedSectionSet.size} 个屏蔽小节
                              {hiddenWrongCount > 0 ? `（${hiddenWrongCount} 错题）` : ''} · 临时显示
                            </span>
                          )}
                        </button>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() => setWrongShowAnswers((prev) => !prev)}
                        className="gap-1.5"
                      >
                        {wrongShowAnswers ? (
                          <EyeOff aria-hidden="true" className="size-3.5" />
                        ) : (
                          <Eye aria-hidden="true" className="size-3.5" />
                        )}
                        <span>{wrongShowAnswers ? '隐藏自测' : '答案直显'}</span>
                      </Button>

                      {dueEbbinghaus.length > 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            setDrillSession({
                              title: '艾宾浩斯到期复习',
                              wrongBookMode: true,
                              source: 'ebbinghaus',
                              questions: shuffleArray(dueEbbinghaus),
                            })
                          }
                        >
                          <Brain aria-hidden="true" className="size-3.5" />
                          <span>艾宾浩斯到期复习</span>
                          <Badge variant="danger" size="sm">
                            {dueEbbinghaus.length}
                          </Badge>
                        </Button>
                      )}

                      {wrongView === 'active' ? (
                        <>
                          <Button
                            size="sm"
                            disabled={wrongQuestions.length === 0}
                            onClick={() =>
                              setDrillSession({
                                title:
                                  wrongBookMode === 'spaced'
                                    ? '待攻克错题重刷（跨 30 分钟连对 2 次归档）'
                                    : '待攻克错题重刷（手动掌握模式）',
                                wrongBookMode: true,
                                source: 'wrong_book',
                                questions: [...wrongQuestions],
                              })
                            }
                          >
                            <Play aria-hidden="true" className="size-3.5 fill-current" />
                            <span>重刷待攻克 ({wrongQuestions.length})</span>
                          </Button>

                          {masteredWrongQuestions.length > 0 && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setDrillSession({
                                  title: '全部历史错题大复盘（含已掌握）',
                                  wrongBookMode: true,
                                  source: 'wrong_book',
                                  questions: [...allHistoricalWrongQuestions],
                                })
                              }
                            >
                              <History aria-hidden="true" className="size-3.5" />
                              <span>复盘全部历史 ({allHistoricalWrongQuestions.length})</span>
                            </Button>
                          )}

                          {wrongQuestions.length > 0 && (
                            <HoldButton
                              variant="neutral"
                              holdDuration={1000}
                              holdingLabel="继续按住归档…"
                              completeLabel="已转入已掌握"
                              onHoldComplete={handleClearWrongBook}
                              className="h-8 min-w-32 px-3 text-xs"
                            >
                              全部标为已掌握
                            </HoldButton>
                          )}
                        </>
                      ) : (
                        <>
                          <Button
                            size="sm"
                            disabled={masteredWrongQuestions.length === 0}
                            onClick={() =>
                              setDrillSession({
                                title: '已掌握历史错题复盘',
                                wrongBookMode: true,
                                source: 'wrong_book',
                                questions: [...masteredWrongQuestions],
                              })
                            }
                          >
                            <Play aria-hidden="true" className="size-3.5 fill-current" />
                            <span>复盘已掌握错题 ({masteredWrongQuestions.length})</span>
                          </Button>

                          {wrongQuestions.length > 0 && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() =>
                                setDrillSession({
                                  title: '全部历史错题大复盘（待攻克 + 已掌握）',
                                  wrongBookMode: true,
                                  source: 'wrong_book',
                                  questions: [...allHistoricalWrongQuestions],
                                })
                              }
                            >
                              <History aria-hidden="true" className="size-3.5" />
                              <span>复盘全部历史 ({allHistoricalWrongQuestions.length})</span>
                            </Button>
                          )}
                        </>
                      )}
                    </div>
                  </div>
                </Card>

                {/* Wrong Questions List or EmptyState */}
                {wrongView === 'active' ? (
                  wrongQuestions.length === 0 ? (
                    masteredWrongQuestions.length > 0 ? (
                      <EmptyState
                        icon={CheckCircle2}
                        title="当前待攻克已全部拿下"
                        description="你曾做错的题目都安全保存在「已掌握 · 曾错」档案中，考前随时可以一键全量复盘。"
                        action={
                          <Button
                            variant="outline"
                            size="sm"
                            onClick={() => setWrongView('mastered')}
                          >
                            <History aria-hidden="true" className="size-3.5" />
                            <span>查看已掌握历史错题 ({masteredWrongQuestions.length})</span>
                          </Button>
                        }
                      />
                    ) : (
                      <EmptyState
                        icon={CheckCircle2}
                        title="云淡风轻，暂无错题"
                        description="做错的题目会自动收入「待攻克」，跨时段巩固后转入「已掌握」永久保留，绝不丢失。"
                      />
                    )
                  ) : (
                    <div className="space-y-2.5">
                      {wrongQuestions.map((q) => {
                        const rec = records[q.id]!;
                        const isRedList = rec.wrongCount >= 2;
                        const cooldownMs = getWrongBookCooldownRemainingMs(rec, nowTs);
                        const cooldownMin = Math.max(1, Math.ceil(cooldownMs / 60000));
                        return (
                          <ReviewQuestionCard
                            key={q.id}
                            question={q}
                            showAnswer={wrongShowAnswers}
                            notePointHeadings={getNoteHeadings(q)}
                            badges={
                              <>
                                <Badge variant="subtle" size="sm">
                                  {q.type === 'judge'
                                    ? '判断'
                                    : q.type === 'single'
                                      ? '单选'
                                      : '多选'}
                                </Badge>
                                <Badge variant="outline" size="sm">
                                  {q.bankName}
                                </Badge>
                                <Badge variant={isRedList ? 'danger' : 'warning'} size="sm">
                                  {isRedList && (
                                    <Flame aria-hidden="true" className="size-2.5 fill-current" />
                                  )}
                                  <span>
                                    {isRedList ? '红榜 · ' : ''}错 {rec.wrongCount} 次
                                  </span>
                                </Badge>
                                {wrongBookMode === 'manual' ? (
                                  <Badge variant="subtle" size="sm">
                                    手动管理
                                  </Badge>
                                ) : rec.consecutiveCorrect >= 1 ? (
                                  cooldownMs > 0 ? (
                                    <Badge variant="warning" size="sm">
                                      短期记住 · {cooldownMin} 分钟后再对 1 次归档
                                    </Badge>
                                  ) : (
                                    <Badge variant="success" size="sm">
                                      再对 1 次转入已掌握
                                    </Badge>
                                  )
                                ) : (
                                  <Badge variant="outline" size="sm">
                                    跨 30 分钟连对 2 次归档
                                  </Badge>
                                )}
                              </>
                            }
                            actions={
                              <>
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={() =>
                                    setDrillSession({
                                      title: '错题重刷',
                                      wrongBookMode: true,
                                      source: 'wrong_book',
                                      questions: [q],
                                    })
                                  }
                                >
                                  重刷
                                </Button>
                                <Button
                                  variant="outline"
                                  size="xs"
                                  onClick={() => onRemoveFromWrongBook(q.id)}
                                  title="移出待攻克队列（保留在已掌握历史错题档案中）"
                                  className="gap-1 border-emerald-200/90 text-emerald-700 hover:border-emerald-300 hover:bg-emerald-50 dark:border-emerald-500/35 dark:text-emerald-400 dark:hover:bg-emerald-950/40"
                                >
                                  <CheckCircle2 aria-hidden="true" className="size-3" />
                                  <span>标为已掌握</span>
                                </Button>
                              </>
                            }
                          />
                        );
                      })}
                    </div>
                  )
                ) : masteredWrongQuestions.length === 0 ? (
                  <EmptyState
                    icon={History}
                    title="暂无已掌握的历史错题"
                    description="在「待攻克」中跨 30 分钟连对 2 次，或点击「标为已掌握」，错题就会沉淀到这里随时备查。"
                  />
                ) : (
                  <div className="space-y-2.5">
                    {masteredWrongQuestions.map((q) => {
                      const rec = records[q.id]!;
                      return (
                        <ReviewQuestionCard
                          key={q.id}
                          question={q}
                          showAnswer={wrongShowAnswers}
                          notePointHeadings={getNoteHeadings(q)}
                          badges={
                            <>
                              <Badge variant="subtle" size="sm">
                                {q.type === 'judge'
                                  ? '判断'
                                  : q.type === 'single'
                                    ? '单选'
                                    : '多选'}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                {q.bankName}
                              </Badge>
                              <Badge variant="outline" size="sm">
                                曾错 {rec.wrongCount} 次
                              </Badge>
                              <Badge variant="success" size="sm">
                                已掌握
                              </Badge>
                            </>
                          }
                          actions={
                            <>
                              <Button
                                variant="outline"
                                size="xs"
                                onClick={() =>
                                  setDrillSession({
                                    title: '已掌握错题重刷',
                                    wrongBookMode: true,
                                    source: 'wrong_book',
                                    questions: [q],
                                  })
                                }
                              >
                                重刷
                              </Button>
                              <Button
                                variant="ghost"
                                size="xs"
                                onClick={() => onReturnToWrongBook(q.id)}
                                title="重新放回「待攻克」重点巩固"
                                className="h-7 gap-1 px-2 text-zinc-500 hover:text-amber-700 dark:text-zinc-400 dark:hover:text-amber-300"
                              >
                                <RotateCcw aria-hidden="true" className="size-3" />
                                <span className="hidden sm:inline">放回待攻克</span>
                              </Button>
                            </>
                          }
                        />
                      );
                    })}
                  </div>
                )}
              </div>
            )}

            {subTab === 'special' && (
              <div className="grid gap-5 md:grid-cols-2">
                <Card
                  radius="2xl"
                  className="bui-enter flex flex-col justify-between p-6"
                  style={enterStyle(1)}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-base font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                        多选题专项突击
                      </h3>
                      <Badge variant="subtle" size="sm">
                        {multiPool.length} 题
                      </Badge>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                      专攻机考最易失分的漏选/错选题目，支持 A-D 四选项与 A-E 五选项。
                    </p>

                    <div className="mt-4">
                      <FloatingButtonGroup
                        items={multiScopeItems}
                        value={effectiveMultiScope}
                        onChange={(id) => setMultiScope(id as MultiScope)}
                        label="多选题范围"
                        tablistClassName="flex-wrap gap-0.5"
                        tabClassName="px-2.5 py-1.5 text-xs sm:px-3.5 sm:text-[13px]"
                      />
                    </div>
                  </div>

                  <div className="mt-6 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={multiPool.length === 0}
                      onClick={() =>
                        setDrillSession({
                          title: '多选题专项训练',
                          wrongBookMode: false,
                          source: 'multi_drill',
                          questions: [...multiPool],
                        })
                      }
                    >
                      <Play aria-hidden="true" className="size-3.5 fill-current" />
                      <span>顺序开刷 ({multiPool.length})</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={multiPool.length === 0}
                      onClick={() =>
                        setDrillSession({
                          title: '多选题随机突击',
                          wrongBookMode: false,
                          source: 'multi_drill',
                          questions: shuffleArray(multiPool),
                        })
                      }
                    >
                      <Shuffle aria-hidden="true" className="size-3.5" />
                      <span>随机开刷</span>
                    </Button>
                  </div>
                </Card>

                <Card
                  radius="2xl"
                  className="bui-enter flex flex-col justify-between p-6"
                  style={enterStyle(2)}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <h3 className="text-base font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                        概念辨析判断题
                      </h3>
                      <Badge variant="subtle" size="sm">
                        {judgePool.length} 题
                      </Badge>
                    </div>
                    <p className="mt-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                      精选概念辨析判断题，快速排除易混概念干扰（快捷键 1 对 / 2 错）。
                    </p>
                  </div>

                  <div className="mt-6 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={judgePool.length === 0}
                      onClick={() =>
                        setDrillSession({
                          title: '判断题专项训练',
                          wrongBookMode: false,
                          source: 'judge_drill',
                          questions: [...judgePool],
                        })
                      }
                    >
                      <Play aria-hidden="true" className="size-3.5 fill-current" />
                      <span>顺序开刷 ({judgePool.length})</span>
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      disabled={judgePool.length === 0}
                      onClick={() =>
                        setDrillSession({
                          title: '判断题随机快刷',
                          wrongBookMode: false,
                          source: 'judge_drill',
                          questions: shuffleArray(judgePool),
                        })
                      }
                    >
                      <Shuffle aria-hidden="true" className="size-3.5" />
                      <span>随机开刷</span>
                    </Button>
                  </div>
                </Card>

                {hardestTelemetryPool.length >= 5 && (
                  <Card
                    radius="2xl"
                    className="bui-enter flex flex-col justify-between p-6 md:col-span-2"
                    style={enterStyle(3)}
                  >
                    <div>
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                          <BarChart3
                            aria-hidden="true"
                            className="size-4 text-rose-600 dark:text-rose-400"
                          />
                          <h3 className="text-base font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                            全站高频易错榜
                          </h3>
                        </div>
                        <Badge variant="danger" size="sm">
                          Top {hardestTelemetryPool.length} 题
                        </Badge>
                      </div>
                      <p className="mt-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                        基于真实首答数据并经贝叶斯平滑与作答效度过滤，筛选全站正确率最低的高危易错题（按低正确率排序）。
                      </p>
                    </div>

                    <div className="mt-5 flex flex-wrap gap-2">
                      <Button
                        size="sm"
                        onClick={() =>
                          setDrillSession({
                            title: '全站高频易错榜专练',
                            wrongBookMode: false,
                            source: 'practice',
                            questions: [...hardestTelemetryPool],
                          })
                        }
                      >
                        <Play aria-hidden="true" className="size-3.5 fill-current" />
                        <span>按最易错开刷 ({hardestTelemetryPool.length})</span>
                      </Button>
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          setDrillSession({
                            title: '全站易错榜随机突击',
                            wrongBookMode: false,
                            source: 'practice',
                            questions: shuffleArray(hardestTelemetryPool),
                          })
                        }
                      >
                        <Shuffle aria-hidden="true" className="size-3.5" />
                        <span>随机开刷</span>
                      </Button>
                    </div>
                  </Card>
                )}
              </div>
            )}

            {subTab === 'bookmarks' && (
              <div className="space-y-3">
                <Card radius="2xl" className="bui-enter space-y-3 p-4" style={enterStyle(1)}>
                  <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                        收藏题目
                      </span>
                      <Badge variant="subtle" size="sm">
                        {filteredBookmarkedQuestions.length}
                      </Badge>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      <Button
                        variant="outline"
                        size="sm"
                        disabled={bookmarkedQuestions.length === 0}
                        onClick={() => setBookmarkShowAnswers((prev) => !prev)}
                        className="gap-1.5"
                      >
                        {bookmarkShowAnswers ? (
                          <EyeOff aria-hidden="true" className="size-3.5" />
                        ) : (
                          <Eye aria-hidden="true" className="size-3.5" />
                        )}
                        <span>{bookmarkShowAnswers ? '隐藏自测' : '答案直显'}</span>
                      </Button>

                      <Button
                        size="sm"
                        disabled={filteredBookmarkedQuestions.length === 0}
                        onClick={() =>
                          setDrillSession({
                            title: '收藏夹练习',
                            wrongBookMode: false,
                            source: 'bookmark',
                            questions: [...filteredBookmarkedQuestions],
                          })
                        }
                      >
                        <Play aria-hidden="true" className="size-3.5 fill-current" />
                        <span>刷收藏题</span>
                      </Button>

                      <Button
                        variant="outline"
                        size="sm"
                        disabled={filteredBookmarkedQuestions.length < 2}
                        onClick={() =>
                          setDrillSession({
                            title: '收藏夹随机抽练',
                            wrongBookMode: false,
                            source: 'bookmark',
                            questions: shuffleArray(filteredBookmarkedQuestions),
                          })
                        }
                      >
                        <Shuffle aria-hidden="true" className="size-3.5" />
                        <span>随机刷</span>
                      </Button>
                    </div>
                  </div>

                  {bookmarkedChapterIds.size >= 2 && (
                    <div className="flex flex-wrap items-center gap-1.5 border-t border-zinc-200/70 pt-3 dark:border-zinc-800/80">
                      <button
                        type="button"
                        onClick={() => setBookmarkChapterFilter('all')}
                        className={cn(
                          'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors duration-150',
                          bookmarkChapterFilter === 'all'
                            ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                            : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900',
                          FOCUS_RING,
                        )}
                      >
                        全部 ({bookmarkedQuestions.length})
                      </button>
                      {chapters
                        .filter((ch) => bookmarkedChapterIds.has(ch.id))
                        .map((ch) => {
                          const count = bookmarkedQuestions.filter(
                            (q) => q.chapterId === ch.id,
                          ).length;
                          const active = bookmarkChapterFilter === ch.id;
                          return (
                            <button
                              key={ch.id}
                              type="button"
                              onClick={() => setBookmarkChapterFilter(ch.id)}
                              className={cn(
                                'rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors duration-150',
                                active
                                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                                  : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-900',
                                FOCUS_RING,
                              )}
                            >
                              {ch.index === 0 ? '导论' : ch.title} ({count})
                            </button>
                          );
                        })}
                    </div>
                  )}
                </Card>

                {bookmarkedQuestions.length === 0 ? (
                  <EmptyState
                    icon={Bookmark}
                    title="尚未收藏题目"
                    description="刷题时点击右上角书签或按 S 键即可收录到此处。"
                  />
                ) : filteredBookmarkedQuestions.length === 0 ? (
                  <EmptyState
                    icon={Bookmark}
                    title="该章节暂无收藏题目"
                    description="切换「全部」查看其他章节的收藏。"
                  />
                ) : (
                  <div className="space-y-2.5">
                    {filteredBookmarkedQuestions.map((q) => (
                      <ReviewQuestionCard
                        key={q.id}
                        question={q}
                        showAnswer={bookmarkShowAnswers}
                        notePointHeadings={getNoteHeadings(q)}
                        badges={
                          <>
                            <Badge variant="subtle" size="sm">
                              {q.type === 'judge' ? '判断' : q.type === 'single' ? '单选' : '多选'}
                            </Badge>
                            <Badge variant="outline" size="sm">
                              {q.bankName}
                            </Badge>
                          </>
                        }
                        actions={
                          <>
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() =>
                                setDrillSession({
                                  title: '收藏题重刷',
                                  wrongBookMode: false,
                                  source: 'bookmark',
                                  questions: [q],
                                })
                              }
                            >
                              重刷
                            </Button>
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() => onToggleBookmark(q.id)}
                              className="text-zinc-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400"
                            >
                              取消收藏
                            </Button>
                          </>
                        }
                      />
                    ))}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      </div>
    );
  },
);
