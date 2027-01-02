import { ArrowLeft, ArrowRight, Clock, Flag, Grid2X2, Send } from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useSwipeNavigation } from '../hooks/useSwipeNavigation';
import { FOCUS_RING, enterStyle } from '../lib/motion';
import { cn } from '../lib/utils';
import type { CourseMockConfig } from '../courses/registry';
import type {
  BankMeta,
  ChapterMeta,
  CourseId,
  CuratedBankSpec,
  DisputedQuestionInfo,
  MockExamItemResult,
  MockExamRecord,
  Question,
  QuestionRecord,
  QuestionTelemetryStat,
  QuestionVote,
  SectionNote,
  TelemetryAnswerMeta,
} from '../types';
import {
  MOCK_DURATION_SECONDS,
  MOCK_MULTIPLE_TARGET,
  MOCK_SINGLE_TARGET,
  type MockExamComposition,
  type MockExamSource,
  buildChapterBreakdown,
  calculateExamScore,
  generateMockExam,
  gradeMultipleChoice,
  inspectMockPriorityPool,
  isSingleCorrect,
  resolveExcludedSectionSet,
} from '../utils/examGenerator';
import { createShuffleSeed, getShuffledOptions } from '../utils/optionShuffle';
import { playMilestoneSound, playSoftClick } from '../utils/sound';
import {
  type CustomMockSpec,
  type MockExamDraft,
  clampCustomMockSpec,
  clearMockExamDraft,
  loadCustomMockSpec,
  loadMockExamDraft,
  loadMockPriorityMode,
  saveCustomMockSpec,
  saveMockExamDraft,
  saveMockPriorityMode,
} from '../utils/storage';
import {
  Badge,
  Button,
  Card,
  Dialog,
  Drawer,
  HoldButton,
  InlineAlert,
  RollingNumber,
  StatusPill,
} from './bui';
import { MockAnswerSheet } from './mock/MockAnswerSheet';
import { MockLobby } from './mock/MockLobby';
import { MockReportView } from './mock/MockReportView';
import { formatCountdown, getMockSourceOptions } from './mock/mockConstants';
import { PracticeView } from './PracticeView';
import type { GradedState } from './practice/PracticeFeedback';

interface MockExamModuleProps {
  courseId: CourseId;
  mockConfig?: CourseMockConfig;
  curatedBank?: CuratedBankSpec | null;
  banks: BankMeta[];
  chapters: ChapterMeta[];
  questions: Question[];
  notesMap?: Record<string, SectionNote>;
  telemetryMap?: Record<string, QuestionTelemetryStat>;
  questionVotes?: Record<string, QuestionVote>;
  telemetryEnabled?: boolean;
  disputedMap?: Record<string, DisputedQuestionInfo>;
  records: Record<string, QuestionRecord>;
  examHistory: MockExamRecord[];
  soundEnabled: boolean;
  autoAdvance?: boolean;
  onToggleAutoAdvance?: () => void;
  shuffleOptions?: boolean;
  onToggleShuffleOptions?: () => void;
  onCelebrate: () => void;
  onFinishExam: (record: MockExamRecord) => void;
  onTelemetryAnswers?: (items: TelemetryAnswerMeta[]) => void;
  onRecordAnswer?: (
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
  onToggleBookmark?: (questionId: string) => void;
  onMarkWrongMastered?: (questionId: string) => void;
  onJumpToNote?: (sectionId: string, pointId?: string) => void;
  renderFeedbackAction?: (question: Question) => React.ReactNode;
  renderFeedbackFooter?: (question: Question) => React.ReactNode;
  excludedChapterIds?: readonly string[];
  excludedSectionIds?: readonly string[];
  onToggleExcludeChapter?: (chapterId: string) => void;
  onToggleExcludeSection?: (sectionId: string) => void;
  onResetExcludedChapters?: () => void;
  onExamActiveChange?: (active: boolean) => void;
}

type ExamPhase = 'lobby' | 'running' | 'report' | 'redrill';

export const MockExamModule: React.FC<MockExamModuleProps> = React.memo(
  ({
    courseId,
    mockConfig,
    curatedBank,
    banks,
    chapters,
    questions,
    notesMap,
    telemetryMap,
    questionVotes,
    telemetryEnabled = true,
    disputedMap,
    records,
    examHistory,
    soundEnabled,
    autoAdvance = false,
    onToggleAutoAdvance,
    shuffleOptions = false,
    onToggleShuffleOptions,
    onCelebrate,
    onFinishExam,
    onTelemetryAnswers,
    onRecordAnswer,
    onTelemetryAnswer,
    onVoteQuestion,
    onToggleBookmark,
    onMarkWrongMastered,
    onJumpToNote,
    renderFeedbackAction,
    renderFeedbackFooter,
    excludedChapterIds,
    excludedSectionIds,
    onToggleExcludeChapter,
    onToggleExcludeSection,
    onResetExcludedChapters,
    onExamActiveChange,
  }) => {
    const excludedSectionSet = useMemo(
      () => resolveExcludedSectionSet(chapters, excludedChapterIds, excludedSectionIds),
      [chapters, excludedChapterIds, excludedSectionIds],
    );
    const effectiveExcludedSectionIds = useMemo(
      () => Array.from(excludedSectionSet),
      [excludedSectionSet],
    );
    const defaultSingleTarget = mockConfig?.singleTarget ?? MOCK_SINGLE_TARGET;
    const defaultMultipleTarget = mockConfig?.multipleTarget ?? MOCK_MULTIPLE_TARGET;
    const defaultDurationMin = Math.round(
      (mockConfig?.durationSec ?? MOCK_DURATION_SECONDS) / 60,
    );
    const defaultSpec = useMemo<CustomMockSpec>(
      () => ({
        singleTarget: defaultSingleTarget,
        multipleTarget: defaultMultipleTarget,
        durationMin: defaultDurationMin,
      }),
      [defaultSingleTarget, defaultMultipleTarget, defaultDurationMin],
    );
    const [customSpec, setCustomSpec] = useState<CustomMockSpec | null>(() =>
      loadCustomMockSpec(courseId),
    );
    const activeSpec = customSpec ?? defaultSpec;
    const targetSingle = activeSpec.singleTarget;
    const targetMultiple = activeSpec.multipleTarget;
    const durationMin = activeSpec.durationMin;
    const durationLimitSec = durationMin * 60;
    const singlePoints = mockConfig?.singlePoints ?? 1.5;
    const multiplePoints = mockConfig?.multiplePoints ?? 2.5;
    const isCustomSpec =
      targetSingle !== defaultSingleTarget ||
      targetMultiple !== defaultMultipleTarget ||
      durationMin !== defaultDurationMin;

    const effectiveMockConfig = useMemo<CourseMockConfig | undefined>(
      () =>
        mockConfig
          ? {
              ...mockConfig,
              singleTarget: targetSingle,
              multipleTarget: targetMultiple,
              durationSec: durationLimitSec,
            }
          : {
              singleTarget: targetSingle,
              multipleTarget: targetMultiple,
              durationSec: durationLimitSec,
              singlePoints,
              multiplePoints,
              paceLimitSec: 24,
              defaultSource: 'all_dedup',
            },
      [mockConfig, targetSingle, targetMultiple, durationLimitSec, singlePoints, multiplePoints],
    );

    const handleChangeCustomSpec = useCallback(
      (next: CustomMockSpec) => {
        const clamped = clampCustomMockSpec(next, defaultSpec);
        const matchesDefault =
          clamped.singleTarget === defaultSpec.singleTarget &&
          clamped.multipleTarget === defaultSpec.multipleTarget &&
          clamped.durationMin === defaultSpec.durationMin;
        if (matchesDefault) {
          setCustomSpec(null);
          saveCustomMockSpec(courseId, null);
        } else {
          setCustomSpec(clamped);
          saveCustomMockSpec(courseId, clamped);
        }
      },
      [courseId, defaultSpec],
    );

    const handleResetCustomSpec = useCallback(() => {
      setCustomSpec(null);
      saveCustomMockSpec(courseId, null);
    }, [courseId]);
    const sourceOptions = useMemo(
      () => getMockSourceOptions(banks, mockConfig),
      [banks, mockConfig],
    );
    const defaultSource = mockConfig?.defaultSource ?? 'all_dedup';
    const [phase, setPhase] = useState<ExamPhase>('lobby');
    const [examSource, setExamSource] = useState<MockExamSource>(defaultSource);
    const effectiveExamSource = useMemo<MockExamSource>(
      () =>
        sourceOptions.some((s) => s.id === examSource)
          ? examSource
          : (sourceOptions[0]?.id ?? 'all_dedup'),
      [sourceOptions, examSource],
    );
    const [priorityMode, setPriorityMode] = useState<boolean>(() => loadMockPriorityMode());
    const [examComposition, setExamComposition] = useState<MockExamComposition | null>(null);
    const [examQuestions, setExamQuestions] = useState<Question[]>([]);
    const [answers, setAnswers] = useState<Record<string, string[]>>({});
    const [flagged, setFlagged] = useState<Record<string, boolean>>({});
    const [currentIndex, setCurrentIndex] = useState(0);
    const [remainingSec, setRemainingSec] = useState(durationLimitSec);
    const [activeDurationLimitSec, setActiveDurationLimitSec] = useState(durationLimitSec);
    const [confirmSubmitOpen, setConfirmSubmitOpen] = useState(false);
    const closeConfirmSubmit = useCallback(() => setConfirmSubmitOpen(false), []);
    const [sheetDrawerOpen, setSheetDrawerOpen] = useState(false);
    const closeSheetDrawer = useCallback(() => setSheetDrawerOpen(false), []);
    const [activeReport, setActiveReport] = useState<MockExamRecord | null>(null);
    const [reportQuestions, setReportQuestions] = useState<Question[]>([]);
    const [redrillQuestions, setRedrillQuestions] = useState<Question[]>([]);
    const [examShuffleSeed, setExamShuffleSeed] = useState<number>(() => createShuffleSeed());
    const [savedDraft, setSavedDraft] = useState<MockExamDraft | null>(() =>
      loadMockExamDraft(courseId),
    );
    const [lobbyNowMs, setLobbyNowMs] = useState<number>(() => Date.now());

    const questionMap = useMemo(() => new Map(questions.map((q) => [q.id, q])), [questions]);

    const latestStateRef = useRef({
      examQuestions,
      answers,
      flagged,
      remainingSec,
      examSource: effectiveExamSource,
    });

    const activeQuestionIdRef = useRef<string | null>(null);
    const activeStartedAtMsRef = useRef<number>(0);
    const timeSpentMsRef = useRef<Record<string, number>>({});
    const optionChangedCountRef = useRef<Record<string, number>>({});
    const tabHiddenRef = useRef<Record<string, boolean>>({});
    const examDeadlineMsRef = useRef<number>(0);
    const finalizedRef = useRef<boolean>(false);

    useEffect(() => {
      latestStateRef.current = {
        examQuestions,
        answers,
        flagged,
        remainingSec,
        examSource: effectiveExamSource,
      };
    }, [examQuestions, answers, flagged, remainingSec, effectiveExamSource]);

    useEffect(() => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      const prevId = activeQuestionIdRef.current;
      if (prevId && activeStartedAtMsRef.current > 0) {
        timeSpentMsRef.current[prevId] =
          (timeSpentMsRef.current[prevId] ?? 0) + Math.max(0, now - activeStartedAtMsRef.current);
      }
      const curId = phase === 'running' ? (examQuestions[currentIndex]?.id ?? null) : null;
      activeQuestionIdRef.current = curId;
      activeStartedAtMsRef.current = curId ? now : 0;
    }, [phase, currentIndex, examQuestions]);

    useEffect(() => {
      if (phase !== 'running' || typeof document === 'undefined') return;
      const onVis = () => {
        const curId = activeQuestionIdRef.current;
        if (document.visibilityState === 'hidden' && curId) {
          tabHiddenRef.current[curId] = true;
        }
      };
      document.addEventListener('visibilitychange', onVis);
      return () => document.removeEventListener('visibilitychange', onVis);
    }, [phase]);

    const finalizeExam = useCallback(() => {
      if (finalizedRef.current) return;
      const {
        examQuestions: qs,
        answers: ansMap,
        flagged: flagMap,
        remainingSec: rem,
        examSource: src,
      } = latestStateRef.current;

      if (qs.length === 0) return;
      finalizedRef.current = true;

      const curId = activeQuestionIdRef.current;
      if (curId && activeStartedAtMsRef.current > 0) {
        const nowPerf = typeof performance !== 'undefined' ? performance.now() : Date.now();
        timeSpentMsRef.current[curId] =
          (timeSpentMsRef.current[curId] ?? 0) + Math.max(0, nowPerf - activeStartedAtMsRef.current);
        activeStartedAtMsRef.current = 0;
      }

      const actualRem =
        examDeadlineMsRef.current > 0
          ? Math.max(0, Math.ceil((examDeadlineMsRef.current - Date.now()) / 1000))
          : rem;
      const usedSec = Math.max(
        1,
        Math.min(activeDurationLimitSec, activeDurationLimitSec - actualRem),
      );
      let singleTotal = 0;
      let singleCorrect = 0;
      let multipleTotal = 0;
      let multipleCorrect = 0;

      const items: MockExamItemResult[] = qs.map((q) => {
        const userAns = [...(ansMap[q.id] ?? [])].sort();
        let isCorrect: boolean;
        if (q.type === 'single') {
          singleTotal += 1;
          isCorrect = isSingleCorrect(userAns[0], q.answer);
          if (isCorrect) singleCorrect += 1;
        } else {
          multipleTotal += 1;
          isCorrect = gradeMultipleChoice(userAns, q.answer).isCorrect;
          if (isCorrect) multipleCorrect += 1;
        }

        const trackedSec = Math.round((timeSpentMsRef.current[q.id] ?? 0) / 1000);
        return {
          questionId: q.id,
          userAnswer: userAns,
          correctAnswer: q.answer,
          isCorrect,
          flagged: Boolean(flagMap[q.id]),
          timeSpentSec: trackedSec,
        };
      });

      const srcMeta = sourceOptions.find((s) => s.id === src);
      const score = calculateExamScore(
        singleCorrect,
        multipleCorrect,
        singlePoints,
        multiplePoints,
      );
      const answeredTotal = items.filter((it) => it.userAnswer.length > 0).length;
      const examUuid =
        typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
          ? crypto.randomUUID()
          : `exam-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      const maxScore = calculateExamScore(singleTotal, multipleTotal, singlePoints, multiplePoints);
      const record: MockExamRecord = {
        id: examUuid,
        courseId,
        sourceLabel: srcMeta?.label ?? src,
        createdAt: Date.now(),
        durationUsedSec: usedSec,
        totalLimitSec: activeDurationLimitSec,
        singleTotal,
        singleCorrect,
        multipleTotal,
        multipleCorrect,
        score,
        maxScore,
        avgTimePerQuestionSec: answeredTotal > 0 ? Number((usedSec / answeredTotal).toFixed(1)) : 0,
        chapterStats: buildChapterBreakdown(qs, items, chapters),
        items,
      };

      const telemetryItems: TelemetryAnswerMeta[] = items
        .filter((it) => it.userAnswer.length > 0)
        .map((it) => ({
          questionId: it.questionId,
          selected: it.userAnswer,
          durationMs: Math.round(timeSpentMsRef.current[it.questionId] ?? it.timeSpentSec * 1000),
          attemptNumber: 1,
          source: 'exam',
          optionChangedCount: optionChangedCountRef.current[it.questionId] ?? 0,
          tabHidden: Boolean(tabHiddenRef.current[it.questionId]),
        }));

      clearMockExamDraft(courseId);
      setSavedDraft(null);
      setConfirmSubmitOpen(false);
      setActiveReport(record);
      setReportQuestions(qs);
      setPhase('report');
      onFinishExam(record);
      if (telemetryItems.length > 0) {
        onTelemetryAnswers?.(telemetryItems);
      }

      const ratioPct = maxScore > 0 ? (score / maxScore) * 100 : 0;
      if (ratioPct >= 80) {
        playMilestoneSound(soundEnabled);
        onCelebrate();
      } else {
        playSoftClick(soundEnabled);
      }
    }, [
      chapters,
      courseId,
      activeDurationLimitSec,
      multiplePoints,
      singlePoints,
      sourceOptions,
      onFinishExam,
      onTelemetryAnswers,
      soundEnabled,
      onCelebrate,
    ]);

    // Auto-persist in-progress exam draft so mobile refresh / background tab eviction never wipes progress.
    useEffect(() => {
      if (phase !== 'running' || finalizedRef.current || examQuestions.length === 0) return;
      saveMockExamDraft({
        version: 1,
        courseId,
        examSource: effectiveExamSource,
        questionIds: examQuestions.map((q) => q.id),
        answers,
        flagged,
        currentIndex,
        deadlineMs: examDeadlineMsRef.current,
        durationLimitSec: activeDurationLimitSec,
        shuffleSeed: examShuffleSeed,
        composition: examComposition,
        savedAtMs: Date.now(),
      });
    }, [
      phase,
      courseId,
      effectiveExamSource,
      examQuestions,
      answers,
      flagged,
      currentIndex,
      activeDurationLimitSec,
      examShuffleSeed,
      examComposition,
    ]);

    // Refresh lobby remaining-time badge every 5s when a pending draft exists.
    useEffect(() => {
      if (phase !== 'lobby' || !savedDraft) return undefined;
      const id = window.setInterval(() => setLobbyNowMs(Date.now()), 5000);
      return () => window.clearInterval(id);
    }, [phase, savedDraft]);

    const resolvedDraftQuestions = useMemo(() => {
      if (!savedDraft) return [];
      return savedDraft.questionIds
        .map((id) => questionMap.get(id))
        .filter((q): q is Question => Boolean(q));
    }, [savedDraft, questionMap]);

    const pendingDraftBanner = useMemo(() => {
      if (!savedDraft || resolvedDraftQuestions.length === 0) return null;
      const answeredCount = resolvedDraftQuestions.filter(
        (q) => (savedDraft.answers[q.id]?.length ?? 0) > 0,
      ).length;
      const rem = Math.max(0, Math.ceil((savedDraft.deadlineMs - lobbyNowMs) / 1000));
      const srcMeta = sourceOptions.find((s) => s.id === savedDraft.examSource);
      return {
        answeredCount,
        totalCount: resolvedDraftQuestions.length,
        remainingSec: rem,
        sourceLabel: srcMeta?.label ?? savedDraft.examSource,
      };
    }, [savedDraft, resolvedDraftQuestions, lobbyNowMs, sourceOptions]);

    const handleResumeDraft = useCallback(() => {
      if (!savedDraft || resolvedDraftQuestions.length === 0) return;
      timeSpentMsRef.current = {};
      optionChangedCountRef.current = {};
      tabHiddenRef.current = {};
      activeQuestionIdRef.current = null;
      activeStartedAtMsRef.current = 0;
      finalizedRef.current = false;
      examDeadlineMsRef.current = savedDraft.deadlineMs;
      setExamSource(savedDraft.examSource as MockExamSource);
      setExamComposition(savedDraft.composition ?? null);
      setExamQuestions(resolvedDraftQuestions);
      setAnswers(savedDraft.answers);
      setFlagged(savedDraft.flagged);
      setCurrentIndex(
        Math.max(0, Math.min(resolvedDraftQuestions.length - 1, savedDraft.currentIndex)),
      );
      setActiveDurationLimitSec(savedDraft.durationLimitSec);
      setRemainingSec(Math.max(0, Math.ceil((savedDraft.deadlineMs - Date.now()) / 1000)));
      setExamShuffleSeed(savedDraft.shuffleSeed || createShuffleSeed());
      setConfirmSubmitOpen(false);
      setPhase('running');
    }, [savedDraft, resolvedDraftQuestions]);

    const handleDiscardDraft = useCallback(() => {
      clearMockExamDraft(courseId);
      setSavedDraft(null);
    }, [courseId]);

    // Notify parent & protect against accidental tab reload while exam is running
    useEffect(() => {
      const active = phase === 'running';
      onExamActiveChange?.(active);
      if (!active) return undefined;
      const handleBeforeUnload = (e: BeforeUnloadEvent) => {
        e.preventDefault();
        e.returnValue = '';
      };
      window.addEventListener('beforeunload', handleBeforeUnload);
      return () => {
        window.removeEventListener('beforeunload', handleBeforeUnload);
      };
    }, [phase, onExamActiveChange]);

    useEffect(() => {
      return () => {
        onExamActiveChange?.(false);
      };
    }, [onExamActiveChange]);

    // Deadline-driven countdown timer independent of currentIndex so switching questions never pauses the clock.
    useEffect(() => {
      if (phase !== 'running') return undefined;
      const tick = () => {
        const rem = Math.max(0, Math.ceil((examDeadlineMsRef.current - Date.now()) / 1000));
        setRemainingSec(rem);
        if (rem <= 0) {
          window.clearInterval(id);
          window.setTimeout(() => finalizeExam(), 0);
        }
      };
      const id = window.setInterval(tick, 500);
      tick();
      return () => window.clearInterval(id);
    }, [phase, finalizeExam]);

    const prioritySummary = useMemo(
      () =>
        inspectMockPriorityPool(
          { banks, chapters, questions, curatedBank },
          effectiveExamSource,
          records,
          effectiveMockConfig,
          undefined,
          excludedSectionSet,
        ),
      [
        banks,
        chapters,
        questions,
        curatedBank,
        effectiveExamSource,
        records,
        effectiveMockConfig,
        excludedSectionSet,
      ],
    );

    const allDedupSummary = useMemo(
      () =>
        effectiveExamSource !== 'all_dedup'
          ? inspectMockPriorityPool(
              { banks, chapters, questions, curatedBank },
              'all_dedup',
              records,
              effectiveMockConfig,
              undefined,
              excludedSectionSet,
            )
          : prioritySummary,
      [
        effectiveExamSource,
        banks,
        chapters,
        questions,
        curatedBank,
        records,
        effectiveMockConfig,
        excludedSectionSet,
        prioritySummary,
      ],
    );

    const canExpandToAllDedup =
      effectiveExamSource !== 'all_dedup' && allDedupSummary.canBuildFullPriorityExam;
    const canExpandScopePool =
      effectiveExamSource !== 'all_dedup' &&
      allDedupSummary.effectiveSingleTarget + allDedupSummary.effectiveMultipleTarget >
        prioritySummary.effectiveSingleTarget + prioritySummary.effectiveMultipleTarget;

    const recentQuestionIds = useMemo(
      () =>
        new Set(
          examHistory[0]?.items
            .filter((it) => it.userAnswer.length > 0)
            .map((it) => it.questionId) ?? [],
        ),
      [examHistory],
    );

    const handleTogglePriorityMode = useCallback((next: boolean) => {
      setPriorityMode(next);
      saveMockPriorityMode(next);
    }, []);

    const startNewExam = () => {
      if (
        prioritySummary.effectiveSingleTarget + prioritySummary.effectiveMultipleTarget === 0
      ) {
        return;
      }
      const generated = generateMockExam(
        { banks, chapters, questions, curatedBank },
        effectiveExamSource,
        Math.random,
        priorityMode
          ? {
              enabled: true,
              records,
              recentQuestionIds,
            }
          : undefined,
        effectiveMockConfig,
        undefined,
        excludedSectionSet,
      );
      timeSpentMsRef.current = {};
      optionChangedCountRef.current = {};
      tabHiddenRef.current = {};
      activeQuestionIdRef.current = null;
      activeStartedAtMsRef.current = 0;
      finalizedRef.current = false;
      clearMockExamDraft(courseId);
      setSavedDraft(null);
      examDeadlineMsRef.current = Date.now() + durationLimitSec * 1000;
      setActiveDurationLimitSec(durationLimitSec);
      setExamShuffleSeed(createShuffleSeed());
      setExamComposition(generated.composition ?? null);
      setExamQuestions(generated.questions);
      setAnswers({});
      setFlagged({});
      setCurrentIndex(0);
      setRemainingSec(durationLimitSec);
      setConfirmSubmitOpen(false);
      setPhase('running');
    };

    const currentQ = examQuestions[currentIndex];
    const currentShuffled = useMemo(
      () =>
        currentQ ? getShuffledOptions(currentQ, shuffleOptions, examShuffleSeed) : null,
      [currentQ, shuffleOptions, examShuffleSeed],
    );

    const selectOption = useCallback(
      (key: string) => {
        if (!currentQ) return;
        playSoftClick(soundEnabled);
        if (answers[currentQ.id]?.length) {
          optionChangedCountRef.current[currentQ.id] =
            (optionChangedCountRef.current[currentQ.id] ?? 0) + 1;
        }
        setAnswers((prev) => {
          if (currentQ.type === 'single') {
            return { ...prev, [currentQ.id]: [key] };
          }
          const cur = prev[currentQ.id] ?? [];
          const next = cur.includes(key) ? cur.filter((k) => k !== key) : [...cur, key].sort();
          return { ...prev, [currentQ.id]: next };
        });
      },
      [currentQ, answers, soundEnabled],
    );

    useEffect(() => {
      if (phase !== 'running' || confirmSubmitOpen || !currentQ) return;
      const onKeyDown = (e: KeyboardEvent) => {
        const tag = (e.target as HTMLElement | null)?.tagName;
        if (tag === 'INPUT' || tag === 'TEXTAREA') return;
        if (e.metaKey || e.ctrlKey || e.altKey) return;

        let optionIdx: number | undefined;
        if (['1', '2', '3', '4', '5'].includes(e.key)) {
          optionIdx = Number(e.key) - 1;
        } else {
          const letterIdx = ['a', 'b', 'c', 'd', 'e'].indexOf(e.key.toLowerCase());
          if (letterIdx >= 0) optionIdx = letterIdx;
        }
        if (optionIdx !== undefined) {
          const opt = currentShuffled?.options[optionIdx];
          if (opt) {
            e.preventDefault();
            selectOption(opt.canonicalKey);
          }
          return;
        }
        if (e.key === 'Enter' || e.key === 'ArrowRight') {
          e.preventDefault();
          if (currentIndex < examQuestions.length - 1) setCurrentIndex((i) => i + 1);
          return;
        }
        if (e.key === 'ArrowLeft') {
          e.preventDefault();
          if (currentIndex > 0) setCurrentIndex((i) => i - 1);
          return;
        }
        if (e.key.toLowerCase() === 'f') {
          e.preventDefault();
          setFlagged((prev) => ({ ...prev, [currentQ.id]: !prev[currentQ.id] }));
        }
      };
      window.addEventListener('keydown', onKeyDown);
      return () => window.removeEventListener('keydown', onKeyDown);
    }, [
      phase,
      confirmSubmitOpen,
      currentQ,
      currentShuffled,
      currentIndex,
      examQuestions.length,
      selectOption,
    ]);

    const openHistoryReport = (rec: MockExamRecord) => {
      const qs = rec.items
        .map((it) => questionMap.get(it.questionId))
        .filter((q): q is Question => Boolean(q));
      setActiveReport(rec);
      setReportQuestions(qs);
      setPhase('report');
    };

    const { onTouchStart: onExamTouchStart, onTouchEnd: onExamTouchEnd } = useSwipeNavigation({
      canGoPrev: phase === 'running' && currentIndex > 0,
      canGoNext: phase === 'running' && currentIndex < examQuestions.length - 1,
      onPrev: () => setCurrentIndex((i) => Math.max(0, i - 1)),
      onNext: () => setCurrentIndex((i) => Math.min(examQuestions.length - 1, i + 1)),
    });

    if (phase === 'lobby') {
      return (
        <MockLobby
          examSource={effectiveExamSource}
          sourceOptions={sourceOptions}
          priorityMode={priorityMode}
          shuffleOptions={shuffleOptions}
          chapters={chapters}
          excludedChapterIds={[]}
          excludedSectionIds={effectiveExcludedSectionIds}
          defaultSingle={defaultSingleTarget}
          defaultMultiple={defaultMultipleTarget}
          defaultDurationMin={defaultDurationMin}
          targetSingle={targetSingle}
          targetMultiple={targetMultiple}
          durationMin={durationMin}
          singlePoints={singlePoints}
          multiplePoints={multiplePoints}
          isCustomSpec={isCustomSpec}
          effectiveSingle={prioritySummary.effectiveSingleTarget}
          effectiveMultiple={prioritySummary.effectiveMultipleTarget}
          effectiveMaxScore={calculateExamScore(
            prioritySummary.effectiveSingleTarget,
            prioritySummary.effectiveMultipleTarget,
            singlePoints,
            multiplePoints,
          )}
          prioritySummary={prioritySummary}
          canExpandToAllDedup={canExpandToAllDedup}
          canExpandScopePool={canExpandScopePool}
          examHistory={examHistory}
          onChangeSource={setExamSource}
          onTogglePriorityMode={handleTogglePriorityMode}
          onToggleShuffleOptions={onToggleShuffleOptions}
          onChangeCustomSpec={handleChangeCustomSpec}
          onResetCustomSpec={handleResetCustomSpec}
          onToggleExcludeChapter={onToggleExcludeChapter}
          onToggleExcludeSection={onToggleExcludeSection}
          onResetExcludedChapters={onResetExcludedChapters}
          onStartExam={startNewExam}
          onOpenHistory={openHistoryReport}
          pendingDraft={pendingDraftBanner}
          onResumeDraft={handleResumeDraft}
          onDiscardDraft={handleDiscardDraft}
        />
      );
    }

    if (phase === 'running' && currentQ) {
      const answeredCount = examQuestions.filter((q) => (answers[q.id]?.length ?? 0) > 0).length;
      const unansweredCount = examQuestions.length - answeredCount;
      const flaggedCount = Object.values(flagged).filter(Boolean).length;
      const curSelected = answers[currentQ.id] ?? [];
      const curFlagged = Boolean(flagged[currentQ.id]);
      const isUrgent = remainingSec <= 120;
      const isWarn = remainingSec <= 300 && !isUrgent;
      const timerTone = isUrgent ? 'danger' : isWarn ? 'warning' : 'neutral';

      return (
        <div className="mx-auto max-w-7xl px-2 py-3 pb-24 sm:px-5 sm:py-5 sm:pb-5">
          {/* Exam Top Status Bar */}
          <Card
            radius="2xl"
            className="bui-enter mb-3.5 flex items-center justify-between gap-2 px-3 py-2.5 sm:mb-4 sm:gap-3 sm:px-5 sm:py-3"
            style={enterStyle(0)}
          >
            <div className="flex flex-wrap items-center gap-2 sm:gap-2.5">
              <StatusPill
                tone={timerTone}
                dot={isUrgent || isWarn}
                pulse={isUrgent}
                icon={<Clock aria-hidden="true" className="size-3.5" />}
                className="px-2.5 py-1 text-xs font-semibold sm:px-3 sm:text-sm"
              >
                <RollingNumber value={formatCountdown(remainingSec)} />
              </StatusPill>

              <span className="text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                已答{' '}
                <strong className="font-semibold text-zinc-950 dark:text-zinc-50">
                  {answeredCount}
                </strong>{' '}
                / {examQuestions.length}
              </span>

              {flaggedCount > 0 && (
                <Badge variant="warning" size="sm">
                  疑难 {flaggedCount}
                </Badge>
              )}

              {examComposition && (
                <Badge
                  variant={examComposition.masteredCount > 0 ? 'warning' : 'subtle'}
                  size="sm"
                  className="hidden tabular-nums sm:inline-flex"
                >
                  新题 {examComposition.unseenCount} · 错题 {examComposition.wrongCount}
                  {examComposition.masteredCount > 0
                    ? ` · 熟题补足 ${examComposition.masteredCount}`
                    : ''}
                </Badge>
              )}
            </div>

            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="sm"
                onClick={() => setSheetDrawerOpen(true)}
                className="hidden gap-1 sm:inline-flex lg:hidden"
              >
                <Grid2X2 aria-hidden="true" className="size-3.5" />
                <span>答题卡</span>
              </Button>
              <Button size="sm" onClick={() => setConfirmSubmitOpen(true)}>
                <Send aria-hidden="true" className="size-3.5" />
                <span>交卷</span>
              </Button>
            </div>
          </Card>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1fr)_270px]">
            {/* Active Question Card */}
            <Card
              radius="2xl"
              onTouchStart={onExamTouchStart}
              onTouchEnd={onExamTouchEnd}
              className="bui-enter p-3 sm:p-6"
              style={enterStyle(1)}
            >
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Badge variant="subtle" size="md">
                    {currentQ.type === 'single'
                      ? `单选题 · ${singlePoints} 分`
                      : `多选题 · ${currentQ.options.length}选 · ${multiplePoints} 分`}
                  </Badge>
                  <span className="text-xs font-medium text-zinc-500 tabular-nums dark:text-zinc-400">
                    第 {currentIndex + 1} / {examQuestions.length} 题
                  </span>
                </div>

                <Button
                  variant="outline"
                  size="xs"
                  onClick={() =>
                    setFlagged((prev) => ({ ...prev, [currentQ.id]: !prev[currentQ.id] }))
                  }
                  className={cn(
                    curFlagged &&
                      'border-orange-300 bg-orange-50 text-orange-700 hover:bg-orange-100/80 dark:border-orange-500/40 dark:bg-orange-500/15 dark:text-orange-300 dark:hover:bg-orange-500/20',
                  )}
                >
                  <Flag aria-hidden="true" className={cn('size-3', curFlagged && 'fill-current')} />
                  <span>{curFlagged ? '已标疑难' : '标疑难'}</span>
                </Button>
              </div>

              <div key={currentQ.id} className="animate-question-in">
                <h3 className="bui-reading-stem text-[17px] leading-8 font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                  <span className="mr-1.5 text-zinc-400 tabular-nums dark:text-zinc-500">
                    {currentIndex + 1}.
                  </span>
                  {currentQ.stem}
                </h3>

                <div className="mt-5 space-y-2.5">
                  {(currentShuffled?.options ?? []).map((opt) => {
                    const selected = curSelected.includes(opt.canonicalKey);
                    return (
                      <button
                        key={opt.canonicalKey}
                        type="button"
                        onClick={() => selectOption(opt.canonicalKey)}
                        aria-pressed={selected}
                        className={cn(
                          'flex min-h-[48px] w-full items-start gap-2 rounded-xl border px-2.5 py-2.5 text-left transition-[color,background-color,border-color,transform] duration-150 ease-out active:scale-[0.99] sm:gap-3 sm:px-4 sm:py-3',
                          FOCUS_RING,
                          selected
                            ? 'border-zinc-900 bg-zinc-900/[0.04] dark:border-zinc-100 dark:bg-zinc-100/[0.08]'
                            : 'border-zinc-200 bg-white hover:border-zinc-300 hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:hover:border-zinc-700 dark:hover:bg-zinc-900/60',
                        )}
                      >
                        <span
                          className={cn(
                            'mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-md text-xs font-semibold tabular-nums transition-colors duration-150 ease-out',
                            selected
                              ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                              : 'bg-zinc-100 text-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
                          )}
                        >
                          {opt.displayKey}
                        </span>
                        <span className="bui-reading-option text-sm leading-relaxed text-zinc-800 dark:text-zinc-200">
                          {opt.text}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="mt-6 hidden flex-wrap items-center justify-between gap-3 border-t border-zinc-200 pt-5 sm:flex dark:border-zinc-800">
                <Button
                  variant="outline"
                  size="sm"
                  disabled={currentIndex === 0}
                  onClick={() => setCurrentIndex((i) => i - 1)}
                >
                  <ArrowLeft aria-hidden="true" className="size-3.5" />
                  <span>上一题</span>
                </Button>

                <span className="hidden text-[11px] text-zinc-400 sm:inline dark:text-zinc-500">
                  1–5 / A–E 选择 · ←/→ 切题 · F 标疑难
                </span>

                {currentIndex < examQuestions.length - 1 ? (
                  <Button size="sm" onClick={() => setCurrentIndex((i) => i + 1)}>
                    <span>下一题</span>
                    <ArrowRight aria-hidden="true" className="size-3.5" />
                  </Button>
                ) : (
                  <Button size="sm" onClick={() => setConfirmSubmitOpen(true)}>
                    <span>交卷</span>
                    <Send aria-hidden="true" className="size-3.5" />
                  </Button>
                )}
              </div>
            </Card>

            <div className="hidden lg:block">
              <MockAnswerSheet
                examQuestions={examQuestions}
                answers={answers}
                flagged={flagged}
                currentIndex={currentIndex}
                onJump={setCurrentIndex}
              />
            </div>
          </div>

          {/* Mobile/Tablet Answer Sheet Drawer */}
          <Drawer
            open={sheetDrawerOpen}
            onClose={closeSheetDrawer}
            side="bottom"
            title="模考答题卡"
            description={`已答 ${answeredCount} / ${examQuestions.length} 题 · 点击题号快速跳转`}
          >
            <div className="p-4">
              <MockAnswerSheet
                examQuestions={examQuestions}
                answers={answers}
                flagged={flagged}
                currentIndex={currentIndex}
                onJump={(idx) => {
                  setCurrentIndex(idx);
                  closeSheetDrawer();
                }}
              />
            </div>
          </Drawer>

          {/* Mobile Sticky Exam Bottom Bar */}
          {typeof document !== 'undefined' &&
            createPortal(
              <div className="fixed inset-x-0 bottom-0 z-20 flex items-center gap-2 border-t border-zinc-200 bg-white/95 px-4 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] backdrop-blur-md sm:hidden dark:border-zinc-800 dark:bg-zinc-950/95">
                <Button
                  variant="outline"
                  size="default"
                  disabled={currentIndex === 0}
                  onClick={() => setCurrentIndex((i) => i - 1)}
                  className="min-h-[42px] flex-1 gap-1 text-xs"
                >
                  <ArrowLeft aria-hidden="true" className="size-3.5" />
                  <span>上一题</span>
                </Button>

                <Button
                  variant="outline"
                  size="default"
                  onClick={() => setSheetDrawerOpen(true)}
                  className="min-h-[42px] gap-1.5 px-3 text-xs tabular-nums"
                >
                  <Grid2X2 aria-hidden="true" className="size-3.5" />
                  <span>
                    {answeredCount}/{examQuestions.length}
                  </span>
                </Button>

                {currentIndex < examQuestions.length - 1 ? (
                  <Button
                    variant="default"
                    size="default"
                    onClick={() => setCurrentIndex((i) => i + 1)}
                    className="min-h-[42px] flex-1 gap-1 text-xs font-semibold"
                  >
                    <span>下一题</span>
                    <ArrowRight aria-hidden="true" className="size-3.5" />
                  </Button>
                ) : (
                  <Button
                    variant="default"
                    size="default"
                    onClick={() => setConfirmSubmitOpen(true)}
                    className="min-h-[42px] flex-1 gap-1 text-xs font-semibold"
                  >
                    <span>交卷</span>
                    <Send aria-hidden="true" className="size-3.5" />
                  </Button>
                )}
              </div>,
              document.body,
            )}

          {/* Confirm Submit Dialog with HoldButton for early submission */}
          <Dialog
            open={confirmSubmitOpen}
            onClose={closeConfirmSubmit}
            size="sm"
            title="确认交卷"
            description="交卷后将立即结算得分；仅已作答的错题会写入错题本，未作答题目保持未做状态。"
            footer={
              <div className="flex items-center justify-end gap-2">
                <Button variant="outline" size="sm" onClick={closeConfirmSubmit}>
                  继续答题
                </Button>
                {unansweredCount > 0 ? (
                  <HoldButton
                    variant="warning"
                    holdDuration={900}
                    holdingLabel="继续按住交卷…"
                    completeLabel="正在交卷"
                    resetAfter={0}
                    onHoldComplete={finalizeExam}
                    className="h-8 min-w-[144px] px-3 text-xs"
                  >
                    长按提前交卷
                  </HoldButton>
                ) : (
                  <Button size="sm" onClick={finalizeExam}>
                    <Send aria-hidden="true" className="size-3.5" />
                    <span>确认交卷</span>
                  </Button>
                )}
              </div>
            }
          >
            <div className="space-y-3 p-5">
              <InlineAlert
                tone={unansweredCount > 0 ? 'warning' : 'success'}
                title={
                  unansweredCount > 0
                    ? `尚有 ${unansweredCount} 题未作答`
                    : `已完成全部 ${examQuestions.length} 题`
                }
                description={
                  unansweredCount > 0
                    ? `当前已答 ${answeredCount}/${examQuestions.length} 题。未答题目本卷按 0 分结算，但保持「未做」状态、不会计入错题本，请长按确认按钮提前交卷。`
                    : `剩余时间 ${formatCountdown(remainingSec)}，确认后即可生成本次模考诊断报告。`
                }
              />
            </div>
          </Dialog>
        </div>
      );
    }

    if (phase === 'redrill' && redrillQuestions.length > 0 && onRecordAnswer && onToggleBookmark) {
      return (
        <div className="mx-auto max-w-4xl px-2 py-3 sm:px-5 sm:py-5">
          <PracticeView
            title={`模考错题重刷（${redrillQuestions.length} 题）`}
            questions={redrillQuestions}
            records={records}
            notesMap={notesMap}
            telemetryMap={telemetryMap}
            questionVotes={questionVotes}
            telemetryEnabled={telemetryEnabled}
            disputedMap={disputedMap}
            renderFeedbackAction={renderFeedbackAction}
            renderFeedbackFooter={renderFeedbackFooter}
            source="wrong_book"
            wrongBookMode={true}
            soundEnabled={soundEnabled}
            autoAdvance={autoAdvance}
            onToggleAutoAdvance={onToggleAutoAdvance}
            shuffleOptions={shuffleOptions}
            onToggleShuffleOptions={onToggleShuffleOptions}
            onCelebrate={onCelebrate}
            onRecordAnswer={onRecordAnswer}
            onTelemetryAnswer={onTelemetryAnswer}
            onVoteQuestion={onVoteQuestion}
            onToggleBookmark={onToggleBookmark}
            onMarkWrongMastered={onMarkWrongMastered}
            onJumpToNote={onJumpToNote}
            exitLabel="返回模考报告"
            onExit={() => setPhase('report')}
          />
        </div>
      );
    }

    if (phase === 'report' && activeReport) {
      return (
        <MockReportView
          key={activeReport.id}
          report={activeReport}
          reportQuestions={reportQuestions}
          singlePoints={singlePoints}
          multiplePoints={multiplePoints}
          onBackToLobby={() => {
            setSavedDraft(loadMockExamDraft(courseId));
            setLobbyNowMs(Date.now());
            setPhase('lobby');
          }}
          onRestartExam={startNewExam}
          onRedrillWrong={
            onRecordAnswer && onToggleBookmark
              ? (wrongQs) => {
                  if (wrongQs.length === 0) return;
                  setRedrillQuestions(wrongQs);
                  setPhase('redrill');
                }
              : undefined
          }
        />
      );
    }

    return null;
  },
);
