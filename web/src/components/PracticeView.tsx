import {
  ArrowLeft,
  ArrowRight,
  Bookmark,
  CheckCircle2,
  FileQuestion,
  Flame,
  SlidersHorizontal,
  Timer,
} from 'lucide-react';
import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { usePaceTimer } from '../hooks/usePaceTimer';
import { useSwipeNavigation } from '../hooks/useSwipeNavigation';
import { FOCUS_RING, FOCUS_RING_INSET } from '../lib/motion';
import { cn } from '../lib/utils';
import type {
  AnswerSource,
  DisputedQuestionInfo,
  Question,
  QuestionRecord,
  QuestionTelemetryStat,
  QuestionVote,
  SectionNote,
  TelemetryAnswerMeta,
} from '../types';
import {
  SINGLE_PACE_LIMIT_SECONDS,
  gradeMultipleChoice,
  isSingleCorrect,
} from '../utils/examGenerator';
import {
  createShuffleSeed,
  getShuffledOptions,
  mapCanonicalKeysToDisplay,
} from '../utils/optionShuffle';
import { playCorrectSound, playMilestoneSound, playWrongSound } from '../utils/sound';
import {
  Badge,
  Button,
  Card,
  Drawer,
  EmptyState,
  RollingNumber,
  StatusPill,
  SwitchPill,
} from './bui';
import { type GradedState, PracticeFeedback } from './practice/PracticeFeedback';
import { PracticeMobileBar } from './practice/PracticeMobileBar';
import { PracticeSummary } from './practice/PracticeSummary';

interface PracticeViewProps {
  title: string;
  subtitle?: string;
  questions: Question[];
  records: Record<string, QuestionRecord>;
  notesMap?: Record<string, SectionNote>;
  telemetryMap?: Record<string, QuestionTelemetryStat>;
  questionVotes?: Record<string, QuestionVote>;
  telemetryEnabled?: boolean;
  disputedMap?: Record<string, DisputedQuestionInfo>;
  renderFeedbackAction?: (question: Question) => React.ReactNode;
  renderFeedbackFooter?: (question: Question) => React.ReactNode;
  source: AnswerSource;
  wrongBookMode?: boolean;
  exitLabel?: string;
  soundEnabled?: boolean;
  autoAdvance?: boolean;
  onToggleAutoAdvance?: () => void;
  shuffleOptions?: boolean;
  onToggleShuffleOptions?: () => void;
  initialQuestionId?: string;
  onIndexChange?: (questionId: string) => void;
  onCelebrate?: () => void;
  onNextSection?: () => void;
  nextSectionLabel?: string;
  onJumpToNote?: (sectionId: string, pointId?: string) => void;
  onTelemetryAnswer?: (meta: TelemetryAnswerMeta) => void;
  onVoteQuestion?: (questionId: string, vote: QuestionVote | 'none', graded: GradedState) => void;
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
  onToggleBookmark: (questionId: string) => void;
  onMarkWrongMastered?: (questionId: string) => void;
  onExit?: () => void;
}

const OPTION_LETTER_INDEX: Record<string, number> = {
  a: 0,
  b: 1,
  c: 2,
  d: 3,
  e: 4,
};

function getInitialIndex(questions: readonly Question[], initialQuestionId?: string): number {
  if (!initialQuestionId) return 0;
  const found = questions.findIndex((q) => q.id === initialQuestionId);
  return found > 0 ? found : 0;
}

const PaceTimerPill: React.FC<{
  activeKey: string | null;
  isInstant: boolean;
  elapsedSecRef: React.MutableRefObject<number>;
}> = React.memo(({ activeKey, isInstant, elapsedSecRef }) => {
  const elapsedSec = usePaceTimer(activeKey);

  useEffect(() => {
    elapsedSecRef.current = elapsedSec;
  }, [elapsedSec, elapsedSecRef]);

  const paceTone = isInstant
    ? elapsedSec > SINGLE_PACE_LIMIT_SECONDS
      ? 'danger'
      : elapsedSec >= 18
        ? 'warning'
        : 'neutral'
    : 'neutral';

  return (
    <StatusPill
      tone={paceTone}
      dot={isInstant && elapsedSec >= 18}
      pulse={isInstant && elapsedSec > SINGLE_PACE_LIMIT_SECONDS}
      icon={<Timer aria-hidden="true" className="size-3" />}
    >
      <RollingNumber value={elapsedSec} />s{isInstant && `/${SINGLE_PACE_LIMIT_SECONDS}s`}
    </StatusPill>
  );
});

const PracticeSession: React.FC<PracticeViewProps> = ({
  title,
  questions,
  records,
  notesMap,
  telemetryMap,
  questionVotes,
  telemetryEnabled = true,
  disputedMap,
  renderFeedbackAction,
  renderFeedbackFooter,
  source,
  wrongBookMode = false,
  exitLabel = '返回',
  soundEnabled = true,
  autoAdvance = false,
  onToggleAutoAdvance,
  shuffleOptions = false,
  onToggleShuffleOptions,
  initialQuestionId,
  onIndexChange,
  onCelebrate,
  onNextSection,
  nextSectionLabel,
  onJumpToNote,
  onTelemetryAnswer,
  onVoteQuestion,
  onRecordAnswer,
  onToggleBookmark,
  onMarkWrongMastered,
  onExit,
}) => {
  const initialIdx = getInitialIndex(questions, initialQuestionId);
  const [currentIndex, setCurrentIndex] = useState(initialIdx);
  const [resumedBannerIdx, setResumedBannerIdx] = useState<number | null>(
    initialIdx > 0 ? initialIdx : null,
  );
  const [draftMultiById, setDraftMultiById] = useState<Record<string, string[]>>({});
  const [gradedMap, setGradedMap] = useState<Record<string, GradedState>>({});
  const [showNavGrid, setShowNavGrid] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [prefsOpen, setPrefsOpen] = useState(false);
  const [finished, setFinished] = useState(false);
  const [combo, setCombo] = useState(0);
  const [floatBadge, setFloatBadge] = useState<{ id: number; text: string } | null>(null);
  const [shuffleSeed, setShuffleSeed] = useState<number>(() => createShuffleSeed());

  const autoAdvanceTimerRef = useRef<number | null>(null);
  const prefsPopoverRef = useRef<HTMLDivElement | null>(null);
  const autoAdvanceSwitchId = useId();
  const shuffleOptionsSwitchId = useId();

  useEffect(() => {
    if (!prefsOpen) return undefined;
    const onPointerDown = (e: MouseEvent) => {
      if (prefsPopoverRef.current && !prefsPopoverRef.current.contains(e.target as Node)) {
        setPrefsOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPrefsOpen(false);
    };
    document.addEventListener('mousedown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('mousedown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [prefsOpen]);

  const currentQuestion = questions[currentIndex];
  const currentGraded = currentQuestion ? gradedMap[currentQuestion.id] : undefined;
  const shuffledView = useMemo(
    () =>
      currentQuestion ? getShuffledOptions(currentQuestion, shuffleOptions, shuffleSeed) : null,
    [currentQuestion, shuffleOptions, shuffleSeed],
  );
  const draftMulti = useMemo(
    () => (currentQuestion ? (draftMultiById[currentQuestion.id] ?? []) : []),
    [currentQuestion, draftMultiById],
  );

  const activeTimerKey = !currentQuestion || currentGraded || finished ? null : currentQuestion.id;
  const elapsedSecRef = useRef(0);
  const shownAtMsRef = useRef<number>(0);
  const optionChangedCountRef = useRef(0);
  const tabHiddenRef = useRef(false);

  useEffect(() => {
    elapsedSecRef.current = 0;
    shownAtMsRef.current = typeof performance !== 'undefined' ? performance.now() : Date.now();
    optionChangedCountRef.current = 0;
    tabHiddenRef.current = typeof document !== 'undefined' && document.visibilityState === 'hidden';
  }, [activeTimerKey]);

  useEffect(() => {
    if (!activeTimerKey || typeof document === 'undefined') return;
    const onVis = () => {
      if (document.visibilityState === 'hidden') tabHiddenRef.current = true;
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [activeTimerKey]);

  useEffect(() => {
    if (currentQuestion && onIndexChange) {
      onIndexChange(currentQuestion.id);
    }
  }, [currentQuestion, onIndexChange]);

  useEffect(() => {
    return () => {
      if (autoAdvanceTimerRef.current !== null) {
        window.clearTimeout(autoAdvanceTimerRef.current);
      }
    };
  }, []);

  const clearAutoAdvance = () => {
    if (autoAdvanceTimerRef.current !== null) {
      window.clearTimeout(autoAdvanceTimerRef.current);
      autoAdvanceTimerRef.current = null;
    }
  };

  const goNext = useCallback(() => {
    clearAutoAdvance();
    setResumedBannerIdx(null);
    if (currentIndex < questions.length - 1) {
      setCurrentIndex((i) => i + 1);
    } else {
      const values = Object.values(gradedMap);
      const done = values.length;
      const ok = values.filter((g) => g.isCorrect).length;
      if (done > 0 && ok / done >= 0.8) {
        playMilestoneSound(soundEnabled);
        onCelebrate?.();
      }
      setFinished(true);
    }
  }, [currentIndex, questions.length, gradedMap, soundEnabled, onCelebrate]);

  const goPrev = useCallback(() => {
    clearAutoAdvance();
    setResumedBannerIdx(null);
    if (currentIndex > 0) {
      setCurrentIndex((i) => i - 1);
    }
  }, [currentIndex]);

  const { onTouchStart, onTouchEnd } = useSwipeNavigation({
    canGoPrev: currentIndex > 0,
    canGoNext: currentIndex < questions.length - 1,
    onPrev: goPrev,
    onNext: goNext,
  });

  const handleGradeFeedback = useCallback(
    (isCorrect: boolean, removedFromWrongBook: boolean, canAutoAdvance: boolean) => {
      if (isCorrect) {
        const nextCombo = combo + 1;
        setCombo(nextCombo);
        setFloatBadge({
          id: Date.now(),
          text: nextCombo >= 3 ? `连击 ×${nextCombo}` : '+1 答对',
        });
        if (removedFromWrongBook || nextCombo === 5 || nextCombo === 10 || nextCombo === 20) {
          playMilestoneSound(soundEnabled);
          onCelebrate?.();
        } else {
          playCorrectSound(nextCombo, soundEnabled);
        }

        if (canAutoAdvance && autoAdvance && currentIndex < questions.length - 1) {
          autoAdvanceTimerRef.current = window.setTimeout(() => {
            autoAdvanceTimerRef.current = null;
            setResumedBannerIdx(null);
            setCurrentIndex((i) => Math.min(i + 1, questions.length - 1));
          }, 550);
        }
        return nextCombo;
      }
      setCombo(0);
      setFloatBadge(null);
      playWrongSound(soundEnabled);
      return 0;
    },
    [combo, soundEnabled, onCelebrate, autoAdvance, currentIndex, questions.length],
  );

  const submitInstant = useCallback(
    (optionKey: string) => {
      if (!currentQuestion || currentQuestion.type === 'multiple' || currentGraded) return;
      const spentSec = elapsedSecRef.current;
      const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const durationMs =
        shownAtMsRef.current > 0
          ? Math.max(0, Math.round(nowMs - shownAtMsRef.current))
          : spentSec * 1000;
      const correct = isSingleCorrect(optionKey, currentQuestion.answer);
      const nextCombo = correct ? combo + 1 : 0;
      const outcome = onRecordAnswer(currentQuestion.id, correct, spentSec, nextCombo);
      onTelemetryAnswer?.({
        questionId: currentQuestion.id,
        selected: [optionKey],
        durationMs,
        attemptNumber: outcome.record.attempts,
        source,
        optionChangedCount: optionChangedCountRef.current,
        tabHidden: tabHiddenRef.current,
      });
      handleGradeFeedback(correct, outcome.removedFromWrongBook, true);
      setGradedMap((prev) => ({
        ...prev,
        [currentQuestion.id]: {
          selected: [optionKey],
          isCorrect: correct,
          durationSec: spentSec,
          removedFromWrongBook: outcome.removedFromWrongBook,
          awaitingSpacedConfirm: outcome.awaitingSpacedConfirm,
          spacedRemainingMin: outcome.spacedRemainingMin,
        },
      }));
    },
    [
      currentQuestion,
      currentGraded,
      combo,
      onRecordAnswer,
      onTelemetryAnswer,
      source,
      handleGradeFeedback,
    ],
  );

  const toggleMultiOption = useCallback(
    (optionKey: string) => {
      if (!currentQuestion || currentQuestion.type !== 'multiple' || currentGraded) return;
      const qid = currentQuestion.id;
      optionChangedCountRef.current += 1;
      setDraftMultiById((prev) => {
        const cur = prev[qid] ?? [];
        const next = cur.includes(optionKey)
          ? cur.filter((k) => k !== optionKey)
          : [...cur, optionKey].sort();
        return { ...prev, [qid]: next };
      });
    },
    [currentQuestion, currentGraded],
  );

  const submitMulti = useCallback(() => {
    if (!currentQuestion || currentQuestion.type !== 'multiple' || currentGraded) return;
    if (draftMulti.length === 0) return;
    const spentSec = elapsedSecRef.current;
    const nowMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const durationMs =
      shownAtMsRef.current > 0
        ? Math.max(0, Math.round(nowMs - shownAtMsRef.current))
        : spentSec * 1000;
    const selectedSorted = [...draftMulti].sort();
    const result = gradeMultipleChoice(draftMulti, currentQuestion.answer);
    const nextCombo = result.isCorrect ? combo + 1 : 0;
    const outcome = onRecordAnswer(currentQuestion.id, result.isCorrect, spentSec, nextCombo);
    onTelemetryAnswer?.({
      questionId: currentQuestion.id,
      selected: selectedSorted,
      durationMs,
      attemptNumber: outcome.record.attempts,
      source,
      optionChangedCount: optionChangedCountRef.current,
      tabHidden: tabHiddenRef.current,
    });
    handleGradeFeedback(result.isCorrect, outcome.removedFromWrongBook, false);
    setGradedMap((prev) => ({
      ...prev,
      [currentQuestion.id]: {
        selected: selectedSorted,
        isCorrect: result.isCorrect,
        durationSec: spentSec,
        removedFromWrongBook: outcome.removedFromWrongBook,
        awaitingSpacedConfirm: outcome.awaitingSpacedConfirm,
        spacedRemainingMin: outcome.spacedRemainingMin,
      },
    }));
  }, [
    currentQuestion,
    currentGraded,
    draftMulti,
    combo,
    onRecordAnswer,
    onTelemetryAnswer,
    source,
    handleGradeFeedback,
  ]);

  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (finished || !currentQuestion) return;
      const target = e.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;

      const lower = e.key.toLowerCase();
      let optionIdx: number | undefined;
      if (['1', '2', '3', '4', '5'].includes(e.key)) {
        optionIdx = Number(e.key) - 1;
      } else if (lower in OPTION_LETTER_INDEX) {
        optionIdx = OPTION_LETTER_INDEX[lower];
      }

      if (optionIdx !== undefined) {
        const opt = shuffledView?.options[optionIdx];
        if (!opt || currentGraded) return;
        e.preventDefault();
        if (currentQuestion.type === 'multiple') {
          toggleMultiOption(opt.canonicalKey);
        } else {
          submitInstant(opt.canonicalKey);
        }
        return;
      }

      if (e.key === 'Enter') {
        e.preventDefault();
        if (currentQuestion.type === 'multiple' && !currentGraded) {
          if (draftMulti.length > 0) submitMulti();
        } else if (currentGraded) {
          goNext();
        }
        return;
      }

      if (e.key === ' ' && currentGraded && tag !== 'BUTTON' && tag !== 'A') {
        e.preventDefault();
        goNext();
        return;
      }

      if (e.key === 'ArrowRight') {
        e.preventDefault();
        if (currentIndex < questions.length - 1) goNext();
        return;
      }
      if (e.key === 'ArrowLeft') {
        e.preventDefault();
        goPrev();
        return;
      }
      if (lower === 's') {
        e.preventDefault();
        onToggleBookmark(currentQuestion.id);
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [
    finished,
    currentQuestion,
    shuffledView,
    currentGraded,
    draftMulti.length,
    currentIndex,
    questions.length,
    submitInstant,
    toggleMultiOption,
    submitMulti,
    goNext,
    goPrev,
    onToggleBookmark,
  ]);

  const gradedValues = Object.values(gradedMap);
  const doneCount = gradedValues.length;
  const correctCount = gradedValues.filter((g) => g.isCorrect).length;
  const graduatedCount = gradedValues.filter((g) => g.removedFromWrongBook).length;

  if (finished) {
    const avgSec =
      doneCount > 0
        ? (gradedValues.reduce((s, g) => s + g.durationSec, 0) / doneCount).toFixed(1)
        : '0.0';
    return (
      <PracticeSummary
        title={title}
        doneCount={doneCount}
        correctCount={correctCount}
        graduatedCount={graduatedCount}
        avgSec={avgSec}
        combo={combo}
        wrongBookMode={wrongBookMode}
        exitLabel={exitLabel}
        onRestart={() => {
          setFinished(false);
          setGradedMap({});
          setDraftMultiById({});
          setCombo(0);
          setCurrentIndex(0);
          setShuffleSeed(createShuffleSeed());
        }}
        onNextSection={onNextSection}
        nextSectionLabel={nextSectionLabel}
        onExit={onExit}
      />
    );
  }

  const qRec = records[currentQuestion.id];
  const isBookmarked = qRec?.bookmarked ?? false;
  const isJudge = currentQuestion.type === 'judge';
  const isSingle = currentQuestion.type === 'single';
  const isInstant = isSingle || isJudge;
  const sectionNote = notesMap ? notesMap[currentQuestion.sectionId] : undefined;

  const sourceLabel =
    currentQuestion.mergedBankNames && currentQuestion.mergedBankNames.length > 1
      ? currentQuestion.mergedBankNames.join(' · ')
      : currentQuestion.bankName;

  return (
    <>
      <Card
        radius="2xl"
        surface="default"
        onTouchStart={onTouchStart}
        onTouchEnd={onTouchEnd}
        className="bui-enter relative mb-24 overflow-hidden sm:mb-0"
      >
        {/* Compact Top Bar */}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-2.5 py-2 sm:px-5 sm:py-2.5 dark:border-zinc-800">
          <div className="flex flex-wrap items-center gap-2">
            {onExit && (
              <Button variant="ghost" size="xs" onClick={onExit} className="gap-1">
                <ArrowLeft aria-hidden="true" className="size-3.5" />
                <span>{exitLabel}</span>
              </Button>
            )}

            {combo >= 2 && (
              <StatusPill
                key={combo}
                tone="warning"
                icon={<Flame aria-hidden="true" className="size-3" />}
                className="animate-combo-pop"
              >
                <RollingNumber value={combo} /> 连击
              </StatusPill>
            )}

            {resumedBannerIdx !== null && (
              <Badge variant="outline" size="sm" className="hidden sm:inline-flex">
                已续刷至第 {resumedBannerIdx + 1} 题
              </Badge>
            )}
          </div>

          <div className="relative flex items-center gap-2">
            {floatBadge && (
              <span
                key={floatBadge.id}
                className="animate-float-up pointer-events-none absolute -top-5 right-16 text-xs font-semibold whitespace-nowrap text-emerald-600 dark:text-emerald-400"
              >
                {floatBadge.text}
              </span>
            )}

            {(onToggleShuffleOptions || onToggleAutoAdvance) && (() => {
              const activePrefCount =
                (onToggleShuffleOptions && shuffleOptions ? 1 : 0) +
                (onToggleAutoAdvance && autoAdvance ? 1 : 0);
              return (
                <div ref={prefsPopoverRef} className="relative">
                  <button
                    type="button"
                    aria-label="刷题偏好设置"
                    aria-expanded={prefsOpen}
                    title="刷题偏好（选项乱序 / 自动连刷）"
                    onClick={() => setPrefsOpen((v) => !v)}
                    className={cn(
                      'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors duration-150',
                      activePrefCount > 0
                        ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                        : 'border-zinc-200 bg-zinc-50 text-zinc-600 hover:border-zinc-300 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-100',
                      FOCUS_RING,
                    )}
                  >
                    <SlidersHorizontal aria-hidden="true" className="size-3 shrink-0" />
                    <span className="hidden sm:inline">偏好</span>
                    {activePrefCount > 0 && (
                      <span
                        className={cn(
                          'inline-flex h-4 min-w-4 items-center justify-center rounded-full px-1 text-[10px] font-semibold tabular-nums',
                          'bg-white/20 text-white dark:bg-zinc-950/15 dark:text-zinc-950',
                        )}
                      >
                        {activePrefCount}
                      </span>
                    )}
                  </button>

                  {prefsOpen && (
                    <div
                      role="dialog"
                      aria-label="刷题偏好设置"
                      className="bui-enter absolute top-full right-0 z-30 mt-2 w-64 space-y-2.5 rounded-2xl border border-zinc-200 bg-white p-3.5 shadow-xl dark:border-zinc-800 dark:bg-zinc-950"
                    >
                      <div className="text-[11px] font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
                        刷题偏好
                      </div>
                      {onToggleShuffleOptions && (
                        <div className="flex items-start justify-between gap-3">
                          <label
                            htmlFor={shuffleOptionsSwitchId}
                            className="cursor-pointer select-none"
                          >
                            <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                              选项乱序
                            </div>
                            <div className="mt-0.5 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                              单选/多选随机排布，防位置记忆
                            </div>
                          </label>
                          <SwitchPill
                            id={shuffleOptionsSwitchId}
                            size="sm"
                            checked={shuffleOptions}
                            onCheckedChange={() => onToggleShuffleOptions()}
                          />
                        </div>
                      )}
                      {onToggleAutoAdvance && (
                        <div className="flex items-start justify-between gap-3 border-t border-zinc-100 pt-2.5 dark:border-zinc-900">
                          <label
                            htmlFor={autoAdvanceSwitchId}
                            className="cursor-pointer select-none"
                          >
                            <div className="text-xs font-medium text-zinc-900 dark:text-zinc-100">
                              自动连刷
                            </div>
                            <div className="mt-0.5 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                              单选/判断答对 0.5 秒自动下一题
                            </div>
                          </label>
                          <SwitchPill
                            id={autoAdvanceSwitchId}
                            size="sm"
                            checked={autoAdvance}
                            onCheckedChange={() => onToggleAutoAdvance()}
                          />
                        </div>
                      )}
                    </div>
                  )}
                </div>
              );
            })()}

            {currentGraded ? (
              <StatusPill tone="neutral" icon={<Timer aria-hidden="true" className="size-3" />}>
                {currentGraded.durationSec}s
              </StatusPill>
            ) : (
              <PaceTimerPill
                activeKey={activeTimerKey}
                isInstant={isInstant}
                elapsedSecRef={elapsedSecRef}
              />
            )}

            <button
              type="button"
              onClick={() => onToggleBookmark(currentQuestion.id)}
              title="收藏本题 (S)"
              aria-label="收藏本题"
              aria-pressed={isBookmarked}
              className={cn(
                'flex size-7 items-center justify-center rounded-lg border transition-colors duration-150',
                isBookmarked
                  ? 'border-orange-200 bg-orange-50 text-orange-600 dark:border-orange-500/30 dark:bg-orange-500/15 dark:text-orange-400'
                  : 'border-zinc-200 bg-white text-zinc-400 hover:bg-zinc-50 hover:text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-500 dark:hover:bg-zinc-900 dark:hover:text-zinc-100',
                FOCUS_RING,
              )}
            >
              <Bookmark
                aria-hidden="true"
                className={cn('size-3.5', isBookmarked && 'fill-current')}
              />
            </button>

            <Button
              variant="secondary"
              size="xs"
              onClick={() => setShowNavGrid((v) => !v)}
              aria-expanded={showNavGrid}
              className="tabular-nums"
            >
              {currentIndex + 1} / {questions.length}
            </Button>
          </div>
        </div>

        {/* Optional Question Nav Grid */}
        {showNavGrid && (
          <div className="border-b border-zinc-200 bg-zinc-50/70 px-3 py-2.5 sm:px-5 sm:py-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
              {questions.map((q, idx) => {
                const g = gradedMap[q.id];
                const isCur = idx === currentIndex;
                return (
                  <button
                    key={q.id}
                    type="button"
                    onClick={() => {
                      setResumedBannerIdx(null);
                      setCurrentIndex(idx);
                    }}
                    className={cn(
                      'h-7 min-w-7 rounded-md border px-1.5 text-xs font-medium tabular-nums transition-colors duration-150',
                      g
                        ? g.isCorrect
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300'
                          : 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900',
                      isCur && 'ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100',
                      FOCUS_RING,
                    )}
                  >
                    {idx + 1}
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {/* Question Body */}
        <div key={currentQuestion.id} className="animate-question-in px-2.5 py-3.5 sm:px-6 sm:py-5">
          <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-zinc-500 dark:text-zinc-400">
            <Badge variant="subtle" size="sm">
              {isJudge
                ? '判断题'
                : isSingle
                  ? '单选题'
                  : `多选题 (${currentQuestion.options.length}选)`}
            </Badge>
            <span className="truncate">
              {sourceLabel} · {currentQuestion.chapterTitle}
            </span>
            {qRec?.inWrongBook && (
              <>
                <Badge variant="danger" size="sm">
                  错题连对 {qRec.consecutiveCorrect}/2 移出
                </Badge>
                {onMarkWrongMastered && (
                  <button
                    type="button"
                    onClick={() => onMarkWrongMastered(currentQuestion.id)}
                    title="一键移出待攻克队列（保留在已掌握历史错题档案中）"
                    className={cn(
                      'inline-flex h-5 cursor-pointer items-center gap-1 rounded-full border border-emerald-300/90 bg-emerald-50 px-2 text-[11px] font-medium text-emerald-700 transition-colors hover:border-emerald-400 hover:bg-emerald-100 dark:border-emerald-500/40 dark:bg-emerald-950/40 dark:text-emerald-300 dark:hover:bg-emerald-950/70',
                      FOCUS_RING,
                    )}
                  >
                    <CheckCircle2 aria-hidden="true" className="size-3" />
                    <span>标为已掌握</span>
                  </button>
                )}
              </>
            )}
            {!qRec?.inWrongBook && (qRec?.wrongCount ?? 0) > 0 && wrongBookMode && (
              <Badge variant="success" size="sm">
                已标为已掌握
              </Badge>
            )}
            {telemetryMap?.[currentQuestion.id]?.valueTier === 'gem' && (
              <Badge variant="success" size="sm">
                绝世好题
              </Badge>
            )}
            {telemetryMap?.[currentQuestion.id]?.valueTier === 'low' && (
              <Badge variant="warning" size="sm">
                低价值题
              </Badge>
            )}
          </div>

          <h3 className="bui-reading-stem text-base font-semibold leading-7 text-zinc-950 sm:text-[17px] sm:leading-8 dark:text-zinc-50">
            <span className="mr-1.5 tabular-nums text-zinc-400 dark:text-zinc-500">
              {currentIndex + 1}.
            </span>
            {currentQuestion.stem}
          </h3>

          {/* Options */}
          <div data-tour="practice-options" className="mt-4 sm:mt-5">
            <div className="space-y-2 sm:space-y-2.5">
              {(shuffledView?.options ?? []).map((opt, optIdx) => {
                const isSelected = currentGraded
                  ? currentGraded.selected.includes(opt.canonicalKey)
                  : draftMulti.includes(opt.canonicalKey);
                const isAnswer = currentQuestion.answer.includes(opt.canonicalKey);
                const showOrigTag =
                  Boolean(currentGraded) &&
                  Boolean(shuffledView?.isShuffled) &&
                  !isJudge &&
                  opt.displayKey !== opt.canonicalKey;

                let cardCls =
                  'border-zinc-200 bg-white hover:border-zinc-300 hover:bg-zinc-50/90 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-700 dark:hover:bg-zinc-900/70';
                let keyCls =
                  'border-zinc-200 bg-zinc-50 text-zinc-700 group-hover:border-zinc-300 group-hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:group-hover:border-zinc-600';
                let statusTag: React.ReactNode = null;

                if (!currentGraded && !isInstant && isSelected) {
                  cardCls =
                    'border-zinc-900 bg-zinc-50 ring-1 ring-zinc-900/10 dark:border-zinc-100 dark:bg-zinc-900 dark:ring-zinc-100/10';
                  keyCls =
                    'border-zinc-900 bg-zinc-900 text-zinc-50 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950';
                }

                if (currentGraded) {
                  if (isAnswer && isSelected) {
                    cardCls =
                      'animate-option-pop border-emerald-300 bg-emerald-50/75 dark:border-emerald-500/40 dark:bg-emerald-950/30';
                    keyCls =
                      'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-zinc-950';
                    statusTag = (
                      <Badge variant="success" size="sm">
                        正确
                      </Badge>
                    );
                  } else if (isAnswer && !isSelected) {
                    cardCls =
                      'border-orange-300 bg-orange-50/70 dark:border-orange-500/40 dark:bg-orange-950/25';
                    keyCls =
                      'border-orange-500 bg-orange-500 text-white dark:border-orange-400 dark:bg-orange-400 dark:text-zinc-950';
                    statusTag = (
                      <Badge variant="warning" size="sm">
                        {isInstant ? '正确答案' : '漏选'}
                      </Badge>
                    );
                  } else if (!isAnswer && isSelected) {
                    cardCls =
                      'animate-shake border-rose-300 bg-rose-50/75 dark:border-rose-500/40 dark:bg-rose-950/30';
                    keyCls =
                      'border-rose-600 bg-rose-600 text-white dark:border-rose-500 dark:bg-rose-500';
                    statusTag = (
                      <Badge variant="danger" size="sm">
                        错选
                      </Badge>
                    );
                  } else {
                    cardCls =
                      'border-zinc-200/70 bg-white/50 opacity-55 dark:border-zinc-800/70 dark:bg-zinc-950/50';
                  }
                }

                const badgeLabel = isJudge ? (opt.canonicalKey === 'T' ? '对' : '错') : opt.displayKey;
                const shortcutHint = isJudge ? `${optIdx + 1}` : `${opt.displayKey}/${optIdx + 1}`;

                return (
                  <button
                    key={opt.canonicalKey}
                    type="button"
                    disabled={Boolean(currentGraded)}
                    onClick={() =>
                      isInstant
                        ? submitInstant(opt.canonicalKey)
                        : toggleMultiOption(opt.canonicalKey)
                    }
                    className={cn(
                      'group relative flex min-h-[48px] w-full touch-manipulation items-center justify-between gap-2 rounded-xl border px-2.5 py-2.5 text-left transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.99] sm:gap-3 sm:px-4 sm:py-3',
                      cardCls,
                      FOCUS_RING_INSET,
                    )}
                  >
                    <div className="flex items-start gap-2 sm:gap-3">
                      <span
                        className={cn(
                          'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md border text-xs font-semibold tabular-nums transition-colors duration-150',
                          keyCls,
                        )}
                      >
                        {badgeLabel}
                      </span>
                      <span className="bui-reading-option text-sm leading-relaxed text-zinc-800 dark:text-zinc-200">
                        {opt.text}
                      </span>
                    </div>
                    <div className="flex shrink-0 items-center gap-2">
                      {showOrigTag && (
                        <span className="bui-mono rounded border border-zinc-200/80 bg-zinc-50 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500 dark:border-zinc-700/80 dark:bg-zinc-900 dark:text-zinc-400">
                          原 {opt.canonicalKey}
                        </span>
                      )}
                      {statusTag}
                      {!currentGraded && (
                        <kbd className="hidden rounded border border-zinc-200 bg-zinc-50 px-1.5 py-0.5 font-sans text-[10px] font-medium text-zinc-400 sm:inline-block dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500">
                          {shortcutHint}
                        </kbd>
                      )}
                    </div>
                  </button>
                );
              })}
            </div>

            {/* Desktop multi-select submit */}
            {!isInstant && !currentGraded && (
              <div className="mt-4 hidden items-center justify-between sm:flex">
                <span className="text-xs text-zinc-500 dark:text-zinc-400">
                  已选：
                  {draftMulti.length > 0
                    ? (shuffledView
                        ? mapCanonicalKeysToDisplay(draftMulti, shuffledView)
                        : draftMulti
                      ).join('、')
                    : '请选择'}
                </span>
                <Button
                  variant="default"
                  size="sm"
                  disabled={draftMulti.length === 0}
                  onClick={submitMulti}
                >
                  提交答案 (Enter)
                </Button>
              </div>
            )}
          </div>

          {/* Feedback + Knowledge Point Closure */}
          {currentGraded && (
            <div data-tour="practice-feedback">
              <PracticeFeedback
                key={currentQuestion.id}
                question={currentQuestion}
                graded={currentGraded}
                shuffledView={shuffledView ?? undefined}
                sectionNote={sectionNote}
                telemetryStat={telemetryMap?.[currentQuestion.id]}
                userVote={questionVotes?.[currentQuestion.id] ?? null}
                telemetryEnabled={telemetryEnabled}
                disputedInfo={disputedMap?.[currentQuestion.id]}
                actionExtra={renderFeedbackAction?.(currentQuestion)}
                footerSlot={renderFeedbackFooter?.(currentQuestion)}
                canMarkMastered={Boolean(qRec?.inWrongBook && onMarkWrongMastered)}
                onMarkMastered={
                  onMarkWrongMastered
                    ? () => onMarkWrongMastered(currentQuestion.id)
                    : undefined
                }
                onVoteQuestion={onVoteQuestion}
                onJumpToNote={onJumpToNote}
              />
            </div>
          )}
        </div>

        {/* Desktop Footer */}
        <div className="hidden items-center justify-between border-t border-zinc-200 px-5 py-3.5 sm:flex dark:border-zinc-800">
          <span className="text-[11px] text-zinc-400 dark:text-zinc-500">
            1-4 / A-D 选 · Enter 提交/下一题 · ←/→ 切题 · S 收藏
          </span>
          <div className="ml-auto flex items-center gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={currentIndex === 0}
              onClick={goPrev}
              className="gap-1"
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              <span>上一题</span>
            </Button>
            <Button variant="default" size="sm" onClick={goNext} className="gap-1">
              <span>{currentIndex === questions.length - 1 ? '完成' : '下一题'}</span>
              <ArrowRight aria-hidden="true" className="size-3.5" />
            </Button>
          </div>
        </div>
      </Card>

      <Drawer
        open={mobileNavOpen}
        onClose={() => setMobileNavOpen(false)}
        side="bottom"
        title="题号导航"
        description={`当前第 ${currentIndex + 1} / ${questions.length} 题 · 已答 ${doneCount} 题`}
      >
        <div className="max-h-[55vh] overflow-y-auto p-4 pb-[calc(1.25rem+env(safe-area-inset-bottom))]">
          <div className="grid grid-cols-6 gap-2 sm:grid-cols-8">
            {questions.map((q, idx) => {
              const g = gradedMap[q.id];
              const isCur = idx === currentIndex;
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => {
                    clearAutoAdvance();
                    setResumedBannerIdx(null);
                    setCurrentIndex(idx);
                    setMobileNavOpen(false);
                  }}
                  className={cn(
                    'flex h-10 items-center justify-center rounded-lg border text-xs font-medium tabular-nums transition-colors duration-150',
                    g
                      ? g.isCorrect
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/15 dark:text-emerald-300'
                        : 'border-rose-300 bg-rose-50 text-rose-700 dark:border-rose-500/40 dark:bg-rose-500/15 dark:text-rose-300'
                      : 'border-zinc-200 bg-white text-zinc-600 hover:bg-zinc-100 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:bg-zinc-900',
                    isCur && 'ring-2 ring-zinc-900 ring-offset-1 dark:ring-zinc-100',
                    FOCUS_RING,
                  )}
                >
                  {idx + 1}
                </button>
              );
            })}
          </div>
        </div>
      </Drawer>

      <PracticeMobileBar
        isFirst={currentIndex === 0}
        isLast={currentIndex === questions.length - 1}
        isInstant={isInstant}
        isGraded={Boolean(currentGraded)}
        draftCount={draftMulti.length}
        currentNumber={currentIndex + 1}
        totalCount={questions.length}
        isBookmarked={isBookmarked}
        onToggleBookmark={() => onToggleBookmark(currentQuestion.id)}
        onOpenNavGrid={() => setMobileNavOpen(true)}
        onPrev={goPrev}
        onNext={goNext}
        onSubmitMulti={submitMulti}
      />
    </>
  );
};

export const PracticeView: React.FC<PracticeViewProps> = React.memo((props) => {
  const { questions, exitLabel = '返回', onExit } = props;
  const batchSignature = useMemo(() => questions.map((q) => q.id).join(','), [questions]);

  if (questions.length === 0) {
    return (
      <EmptyState
        icon={FileQuestion}
        title="当前筛选下没有题目"
        description="可以切换筛选条件或回到背诵要点查看本节内容。"
        action={
          onExit && (
            <Button variant="default" size="sm" onClick={onExit}>
              {exitLabel}
            </Button>
          )
        }
      />
    );
  }

  return <PracticeSession key={batchSignature} {...props} />;
});
