import {
  BarChart3,
  Bookmark,
  Brain,
  CheckCircle2,
  Eye,
  EyeOff,
  Flame,
  History,
  Layers,
  Play,
  RotateCcw,
  Shuffle,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { FOCUS_RING, enterStyle } from '../lib/motion';
import { cn } from '../lib/utils';
import type {
  BankFilter,
  BankMeta,
  ChapterMeta,
  CourseId,
  CuratedBankSpec,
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
import { createShuffleSeed } from '../utils/optionShuffle';
import {
  computeWeakSections,
  filterQuestionsByBank,
  getMatchedNotePoints,
} from '../utils/questionUtils';
import {
  STORAGE_KEYS,
  getWrongBookCooldownRemainingMs,
  isDueForEbbinghaus,
  loadReviewBankFilter,
  saveReviewBankFilter,
} from '../utils/storage';
import type { GradedState } from './practice/PracticeFeedback';
import { PracticeView } from './PracticeView';
import { ReviewQuestionCard } from './review/ReviewQuestionCard';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  FloatingButtonGroup,
  HoldButton,
  ShareSheetSelect,
  type ShareSheetOption,
} from './bui';

interface ReviewModuleProps {
  courseId?: CourseId;
  curatedBank?: CuratedBankSpec | null;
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
  shuffleOptions?: boolean;
  onToggleShuffleOptions?: () => void;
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
type DrillKind =
  | 'wrong_active'
  | 'wrong_mastered'
  | 'wrong_all'
  | 'red_list'
  | 'weak_section'
  | 'ebbinghaus'
  | 'multi'
  | 'judge'
  | 'hardest'
  | 'bookmarks'
  | 'single_question';

interface ReviewDrillSession {
  kind: DrillKind;
  baseTitle: string;
  title: string;
  wrongBookMode: boolean;
  source: 'practice' | 'wrong_book' | 'ebbinghaus' | 'multi_drill' | 'judge_drill' | 'bookmark';
  shuffle?: boolean;
  sectionId?: string;
  singleQuestionId?: string;
  questions: Question[];
}

function formatDrillTitle(baseTitle: string, bankMeta: BankMeta | null): string {
  return bankMeta ? `${baseTitle} · ${bankMeta.name}` : baseTitle;
}

export const ReviewModule: React.FC<ReviewModuleProps> = React.memo(
  ({
    courseId,
    curatedBank,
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
    shuffleOptions = false,
    onToggleShuffleOptions,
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
    const [bankFilter, setBankFilter] = useState<BankFilter>(() =>
      courseId ? loadReviewBankFilter(courseId) : 'all',
    );
    const [includeExcluded, setIncludeExcluded] = useState(false);
    const [chapterFilter, setChapterFilter] = useState<string>('all');
    const [bookmarkChapterFilter, setBookmarkChapterFilter] = useState<string>('all');
    const [bookmarkShowAnswers, setBookmarkShowAnswers] = useState(true);
    const [wrongShowAnswers, setWrongShowAnswers] = useState(true);
    const [multiScope, setMultiScope] = useState<MultiScope>('all');
    const [reviewShuffleSeed, setReviewShuffleSeed] = useState<number>(() => createShuffleSeed());

    useEffect(() => {
      if (!courseId) return undefined;
      const onStorage = (e: StorageEvent) => {
        if (e.key === STORAGE_KEYS.REVIEW_BANK_FILTER) {
          setBankFilter(loadReviewBankFilter(courseId));
        }
      };
      window.addEventListener('storage', onStorage);
      return () => window.removeEventListener('storage', onStorage);
    }, [courseId]);

    const handleToggleReviewShuffleOptions = () => {
      if (!shuffleOptions) {
        setReviewShuffleSeed(createShuffleSeed());
      }
      onToggleShuffleOptions?.();
    };

    const effectiveBankFilter = useMemo<BankFilter>(() => {
      if (bankFilter === 'all') return 'all';
      return banks.some((b) => b.id === bankFilter) ? bankFilter : 'all';
    }, [bankFilter, banks]);

    const activeBankMeta = useMemo(
      () =>
        effectiveBankFilter === 'all'
          ? null
          : (banks.find((b) => b.id === effectiveBankFilter) ?? null),
      [banks, effectiveBankFilter],
    );

    const curatedBankMeta = useMemo(
      () =>
        banks.find(
          (b) =>
            b.isCurated ||
            b.virtualOnly ||
            b.id === curatedBank?.bankId ||
            b.id.endsWith(':jingxuan') ||
            b.id.endsWith(':curated') ||
            b.id === 'jingxuan' ||
            b.id === 'curated',
        ) ?? null,
      [banks, curatedBank],
    );

    const excludedSectionSet = useMemo(
      () => resolveExcludedSectionSet(chapters, excludedChapterIds, excludedSectionIds),
      [chapters, excludedChapterIds, excludedSectionIds],
    );

    const getScopedQuestionsForBank = useCallback(
      (targetBank: BankFilter): Question[] => {
        const byBank = filterQuestionsByBank(questions, targetBank, curatedBank);
        if (excludedSectionSet.size === 0 || includeExcluded) return byBank;
        return byBank.filter((q) => !excludedSectionSet.has(q.sectionId));
      },
      [questions, curatedBank, excludedSectionSet, includeExcluded],
    );

    const bankScopedQuestions = useMemo(
      () => filterQuestionsByBank(questions, effectiveBankFilter, curatedBank),
      [questions, effectiveBankFilter, curatedBank],
    );

    const hiddenWrongCount = useMemo(() => {
      if (excludedSectionSet.size === 0 || includeExcluded) return 0;
      let count = 0;
      for (const q of bankScopedQuestions) {
        if (excludedSectionSet.has(q.sectionId) && records[q.id]?.inWrongBook) {
          count += 1;
        }
      }
      return count;
    }, [bankScopedQuestions, records, excludedSectionSet, includeExcluded]);

    const scopedQuestions = useMemo(
      () => getScopedQuestionsForBank(effectiveBankFilter),
      [getScopedQuestionsForBank, effectiveBankFilter],
    );

    const bankSelectorOptions = useMemo<ShareSheetOption[]>(() => {
      const summarize = (pool: readonly Question[]) => {
        let activeWrong = 0;
        let mastered = 0;
        let bookmarks = 0;
        for (const q of pool) {
          const rec = records[q.id];
          if (rec?.inWrongBook) activeWrong += 1;
          else if (rec && rec.wrongCount > 0) mastered += 1;
          if (rec?.bookmarked) bookmarks += 1;
        }
        return { total: pool.length, activeWrong, mastered, bookmarks };
      };
      const allStats = summarize(getScopedQuestionsForBank('all'));
      const opts: ShareSheetOption[] = [
        {
          id: 'all',
          title: '全部题库',
          monogram: '全',
          badge: allStats.activeWrong > 0 ? `${allStats.activeWrong} 错题` : `${allStats.total} 题`,
          subtitle: `待攻克 ${allStats.activeWrong} · 已掌握 ${allStats.mastered} · 收藏 ${allStats.bookmarks}`,
        },
      ];
      for (const b of banks) {
        const st = summarize(getScopedQuestionsForBank(b.id));
        const isCurated = curatedBankMeta?.id === b.id;
        opts.push({
          id: b.id,
          title: b.name,
          monogram: isCurated ? '精' : b.name.slice(0, 1),
          accent: isCurated ? 'emerald' : 'default',
          badge: st.activeWrong > 0 ? `${st.activeWrong} 错题` : `${st.total} 题`,
          subtitle: `共 ${st.total} 题 · 待攻克 ${st.activeWrong} · 已掌握 ${st.mastered} · 收藏 ${st.bookmarks}`,
        });
      }
      return opts;
    }, [banks, curatedBankMeta, getScopedQuestionsForBank, records]);

    const scopedChapterIdSet = useMemo(() => {
      const ids = new Set<string>();
      for (const q of scopedQuestions) ids.add(q.chapterId);
      return ids;
    }, [scopedQuestions]);

    const scopedChapters = useMemo(() => {
      return chapters.filter((ch) => {
        if (
          excludedSectionSet.size > 0 &&
          !includeExcluded &&
          ch.sections.length > 0 &&
          !ch.sections.some((s) => !excludedSectionSet.has(s.id))
        ) {
          return false;
        }
        if (effectiveBankFilter !== 'all' && !scopedChapterIdSet.has(ch.id)) {
          return false;
        }
        return true;
      });
    }, [chapters, excludedSectionSet, includeExcluded, effectiveBankFilter, scopedChapterIdSet]);

    const effectiveChapterFilter = useMemo(
      () =>
        chapterFilter === 'all' || scopedChapters.some((ch) => ch.id === chapterFilter)
          ? chapterFilter
          : 'all',
      [chapterFilter, scopedChapters],
    );

    const [drillSession, setDrillSession] = useState<ReviewDrillSession | null>(null);

    useEffect(() => {
      onDrillActiveChange?.(Boolean(drillSession));
      return () => onDrillActiveChange?.(false);
    }, [drillSession, onDrillActiveChange]);

    const wrongQuestions = useMemo(() => {
      return scopedQuestions
        .filter((q) => {
          if (!records[q.id]?.inWrongBook) return false;
          if (effectiveChapterFilter !== 'all' && q.chapterId !== effectiveChapterFilter)
            return false;
          return true;
        })
        .sort((a, b) => (records[b.id]?.wrongCount ?? 0) - (records[a.id]?.wrongCount ?? 0));
    }, [scopedQuestions, records, effectiveChapterFilter]);

    const masteredWrongQuestions = useMemo(() => {
      return scopedQuestions
        .filter((q) => {
          const rec = records[q.id];
          if (!rec || rec.wrongCount <= 0 || rec.inWrongBook) return false;
          if (effectiveChapterFilter !== 'all' && q.chapterId !== effectiveChapterFilter)
            return false;
          return true;
        })
        .sort((a, b) => {
          const wa = records[a.id]?.wrongCount ?? 0;
          const wb = records[b.id]?.wrongCount ?? 0;
          if (wb !== wa) return wb - wa;
          return (records[b.id]?.lastWrongAt ?? 0) - (records[a.id]?.lastWrongAt ?? 0);
        });
    }, [scopedQuestions, records, effectiveChapterFilter]);

    const allHistoricalWrongQuestions = useMemo(() => {
      return scopedQuestions
        .filter((q) => {
          const rec = records[q.id];
          if (!rec || rec.wrongCount <= 0) return false;
          if (effectiveChapterFilter !== 'all' && q.chapterId !== effectiveChapterFilter)
            return false;
          return true;
        })
        .sort((a, b) => {
          const actA = records[a.id]?.inWrongBook ? 1 : 0;
          const actB = records[b.id]?.inWrongBook ? 1 : 0;
          if (actB !== actA) return actB - actA;
          return (records[b.id]?.wrongCount ?? 0) - (records[a.id]?.wrongCount ?? 0);
        });
    }, [scopedQuestions, records, effectiveChapterFilter]);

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
        {
          id: 'all',
          title:
            effectiveBankFilter === 'all'
              ? `全部题库 (${allMultipleQuestions.length}题)`
              : `当前题库 (${allMultipleQuestions.length}题)`,
        },
      ];
      if (effectiveBankFilter === 'all') {
        for (const b of banks) {
          const cnt = filterQuestionsByBank(allMultipleQuestions, b.id, curatedBank).length;
          if (cnt > 0) {
            const shortName = b.name.split('·')[0] || b.name;
            items.push({ id: b.id, title: `${shortName} (${cnt}题)` });
          }
        }
      }
      if (fiveOptMultipleCount > 0) {
        items.push({ id: '5opts', title: `仅五选项 (${fiveOptMultipleCount}题)` });
      }
      return items;
    }, [banks, curatedBank, effectiveBankFilter, allMultipleQuestions, fiveOptMultipleCount]);

    const effectiveMultiScope = useMemo<MultiScope>(
      () => (multiScopeItems.some((it) => it.id === multiScope) ? multiScope : 'all'),
      [multiScopeItems, multiScope],
    );

    const multiPool = useMemo(() => {
      if (effectiveMultiScope === 'all') return allMultipleQuestions;
      if (effectiveMultiScope === '5opts') {
        return allMultipleQuestions.filter((q) => q.options.length === 5);
      }
      return filterQuestionsByBank(allMultipleQuestions, effectiveMultiScope, curatedBank);
    }, [allMultipleQuestions, effectiveMultiScope, curatedBank]);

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

    const effectiveBookmarkChapterFilter = useMemo(
      () =>
        bookmarkChapterFilter === 'all' || bookmarkedChapterIds.has(bookmarkChapterFilter)
          ? bookmarkChapterFilter
          : 'all',
      [bookmarkChapterFilter, bookmarkedChapterIds],
    );

    const filteredBookmarkedQuestions = useMemo(() => {
      if (effectiveBookmarkChapterFilter === 'all') return bookmarkedQuestions;
      return bookmarkedQuestions.filter((q) => q.chapterId === effectiveBookmarkChapterFilter);
    }, [bookmarkedQuestions, effectiveBookmarkChapterFilter]);

    const startDrill = useCallback(
      (spec: Omit<ReviewDrillSession, 'title'>) => {
        setDrillSession({
          ...spec,
          title: formatDrillTitle(spec.baseTitle, activeBankMeta),
        });
      },
      [activeBankMeta],
    );

    const handleChangeBankFilter = useCallback(
      (nextBank: BankFilter) => {
        setBankFilter(nextBank);
        if (courseId) {
          saveReviewBankFilter(courseId, nextBank);
        }
        setDrillSession((prev) => {
          if (!prev) return null;
          const nextPool = getScopedQuestionsForBank(nextBank);
          const nextBankMeta =
            nextBank === 'all' ? null : (banks.find((b) => b.id === nextBank) ?? null);
          if (prev.kind === 'single_question') {
            const match = nextPool.find((q) => q.id === prev.singleQuestionId);
            if (!match) return null;
            return {
              ...prev,
              title: formatDrillTitle(prev.baseTitle, nextBankMeta),
              questions: [match],
            };
          }

          const nextChapterSet = new Set(nextPool.map((q) => q.chapterId));
          const chapFilter =
            chapterFilter === 'all' || nextChapterSet.has(chapterFilter) ? chapterFilter : 'all';
          const bmChapFilter =
            bookmarkChapterFilter === 'all' ||
            nextPool.some((q) => records[q.id]?.bookmarked && q.chapterId === bookmarkChapterFilter)
              ? bookmarkChapterFilter
              : 'all';

          let rebuilt: Question[] = [];
          switch (prev.kind) {
            case 'wrong_active':
              rebuilt = nextPool
                .filter((q) => {
                  if (!records[q.id]?.inWrongBook) return false;
                  if (chapFilter !== 'all' && q.chapterId !== chapFilter) return false;
                  return true;
                })
                .sort((a, b) => (records[b.id]?.wrongCount ?? 0) - (records[a.id]?.wrongCount ?? 0));
              break;
            case 'wrong_mastered':
              rebuilt = nextPool
                .filter((q) => {
                  const rec = records[q.id];
                  if (!rec || rec.wrongCount <= 0 || rec.inWrongBook) return false;
                  if (chapFilter !== 'all' && q.chapterId !== chapFilter) return false;
                  return true;
                })
                .sort((a, b) => {
                  const wa = records[a.id]?.wrongCount ?? 0;
                  const wb = records[b.id]?.wrongCount ?? 0;
                  if (wb !== wa) return wb - wa;
                  return (records[b.id]?.lastWrongAt ?? 0) - (records[a.id]?.lastWrongAt ?? 0);
                });
              break;
            case 'wrong_all':
              rebuilt = nextPool
                .filter((q) => {
                  const rec = records[q.id];
                  if (!rec || rec.wrongCount <= 0) return false;
                  if (chapFilter !== 'all' && q.chapterId !== chapFilter) return false;
                  return true;
                })
                .sort((a, b) => {
                  const actA = records[a.id]?.inWrongBook ? 1 : 0;
                  const actB = records[b.id]?.inWrongBook ? 1 : 0;
                  if (actB !== actA) return actB - actA;
                  return (records[b.id]?.wrongCount ?? 0) - (records[a.id]?.wrongCount ?? 0);
                });
              break;
            case 'red_list':
              rebuilt = nextPool
                .filter((q) => (records[q.id]?.wrongCount ?? 0) >= 2 && records[q.id]?.inWrongBook)
                .sort((a, b) => (records[b.id]?.wrongCount ?? 0) - (records[a.id]?.wrongCount ?? 0));
              break;
            case 'weak_section': {
              const secWrong = nextPool.filter(
                (q) =>
                  q.sectionId === prev.sectionId &&
                  (records[q.id]?.inWrongBook || records[q.id]?.lastResult !== 'correct'),
              );
              rebuilt =
                secWrong.length > 0
                  ? secWrong
                  : nextPool.filter((q) => q.sectionId === prev.sectionId);
              break;
            }
            case 'ebbinghaus':
              rebuilt = nextPool.filter((q) => isDueForEbbinghaus(records[q.id], nowTs));
              break;
            case 'multi': {
              const allMulti = nextPool.filter((q) => q.type === 'multiple');
              rebuilt =
                effectiveMultiScope === '5opts'
                  ? allMulti.filter((q) => q.options.length === 5)
                  : nextBank === 'all' && effectiveMultiScope !== 'all'
                    ? filterQuestionsByBank(allMulti, effectiveMultiScope, curatedBank)
                    : allMulti;
              break;
            }
            case 'judge':
              rebuilt = nextPool.filter((q) => q.type === 'judge');
              break;
            case 'hardest':
              rebuilt = telemetryMap
                ? nextPool
                    .filter((q) => Boolean(telemetryMap[q.id]))
                    .sort((a, b) => {
                      const sa = telemetryMap[a.id]!;
                      const sb = telemetryMap[b.id]!;
                      if (sa.accuracy !== sb.accuracy) return sa.accuracy - sb.accuracy;
                      return sb.n - sa.n;
                    })
                    .slice(0, 50)
                : [];
              break;
            case 'bookmarks':
              rebuilt = nextPool.filter(
                (q) =>
                  records[q.id]?.bookmarked &&
                  (bmChapFilter === 'all' || q.chapterId === bmChapFilter),
              );
              break;
          }

          return {
            ...prev,
            title: formatDrillTitle(prev.baseTitle, nextBankMeta),
            questions: prev.shuffle ? shuffleArray(rebuilt) : rebuilt,
          };
        });
      },
      [
        courseId,
        getScopedQuestionsForBank,
        banks,
        chapterFilter,
        bookmarkChapterFilter,
        records,
        nowTs,
        effectiveMultiScope,
        curatedBank,
        telemetryMap,
      ],
    );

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

    const renderBankScopeControl = (compact = false) =>
      banks.length > 0 ? (
        <div
          className={cn(
            'flex items-center gap-1.5',
            compact ? 'min-w-0 flex-1 sm:flex-initial' : 'w-full sm:w-auto',
          )}
        >
          <ShareSheetSelect
            title="按题库筛选复习范围"
            ariaLabel="按题库筛选复习范围"
            options={bankSelectorOptions}
            value={effectiveBankFilter}
            onChange={(id) => handleChangeBankFilter(id as BankFilter)}
            className={compact ? 'min-w-0 flex-1 sm:w-52 sm:flex-initial' : 'min-w-0 flex-1 sm:w-56'}
            footerNote="整个复习模块（错题列表、专项突击、收藏夹与重刷做题页）全局生效"
          />
          {effectiveBankFilter !== 'all' && (
            <button
              type="button"
              onClick={() => handleChangeBankFilter('all')}
              title="恢复全部题库"
              aria-label="恢复全部题库"
              className={cn(
                'inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-zinc-200 bg-white px-2.5 text-[11px] font-medium text-zinc-600 transition-colors hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:bg-zinc-900 dark:hover:text-zinc-100',
                FOCUS_RING,
              )}
            >
              <X aria-hidden="true" className="size-3" />
              <span>全部</span>
            </button>
          )}
        </div>
      ) : null;

    if (drillSession) {
      return (
        <div className="mx-auto max-w-3xl space-y-3 px-2.5 py-4 sm:px-6 sm:py-6">
          {banks.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-zinc-200 bg-zinc-50/80 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="flex items-center gap-1.5 text-xs font-medium text-zinc-600 dark:text-zinc-300">
                <Layers aria-hidden="true" className="size-3.5 text-zinc-500 dark:text-zinc-400" />
                <span>复习题库范围</span>
                {activeBankMeta && (
                  <Badge variant="subtle" size="sm" className="hidden sm:inline-flex">
                    {drillSession.questions.length} 题
                  </Badge>
                )}
              </div>
              {renderBankScopeControl(true)}
            </div>
          )}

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
            shuffleOptions={shuffleOptions}
            onToggleShuffleOptions={onToggleShuffleOptions}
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
            {/* Sub-navigation FloatingButtonGroup + Global Bank Filter */}
            <div
              className="bui-enter flex flex-wrap items-center justify-between gap-2.5"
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
              {renderBankScopeControl(false)}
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
                            startDrill({
                              kind: 'red_list',
                              baseTitle: '考前红榜突击（错 ≥ 2 次顽固题）',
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
                              const pool = scopedQuestions.filter(
                                (q) =>
                                  q.sectionId === ws.sectionId &&
                                  (records[q.id]?.inWrongBook ||
                                    records[q.id]?.lastResult !== 'correct'),
                              );
                              startDrill({
                                kind: 'weak_section',
                                sectionId: ws.sectionId,
                                baseTitle: `薄弱小节突击 · ${ws.sectionTitle}`,
                                wrongBookMode: true,
                                source: 'wrong_book',
                                questions:
                                  pool.length > 0
                                    ? pool
                                    : scopedQuestions.filter((q) => q.sectionId === ws.sectionId),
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
                    <FloatingButtonGroup
                      size="sm"
                      items={[
                        { id: 'active', title: '待攻克', badge: wrongQuestions.length },
                        {
                          id: 'mastered',
                          title: '已掌握 · 曾错',
                          badge: masteredWrongQuestions.length,
                        },
                      ]}
                      value={wrongView}
                      onChange={(id) => setWrongView(id as 'active' | 'mastered')}
                      label="错题分类切换"
                    />

                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                        归档方式
                      </span>
                      <FloatingButtonGroup
                        size="sm"
                        items={[
                          { id: 'spaced', title: '自动归档' },
                          { id: 'manual', title: '手动掌握' },
                        ]}
                        value={wrongBookMode}
                        onChange={(id) => onChangeWrongBookMode(id as WrongBookMode)}
                        label="错题归档方式"
                      />
                    </div>
                  </div>

                  <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                    {wrongBookMode === 'spaced'
                      ? '自动归档：做错过的问题永不删除；跨 30 分钟连对 2 次将转入「已掌握」，考前可随时全量复盘。'
                      : '手动掌握：已进入「待攻克」的错题绝不自动转出，需由你手动点击「标为已掌握」归档。'}
                  </p>

                  <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-zinc-200/70 pt-3 dark:border-zinc-800/80">
                    <div className="flex flex-wrap items-center gap-2">
                      {(() => {
                        const chapterOpts: ShareSheetOption[] = [
                          { id: 'all', title: '全部章节', monogram: '全' },
                          ...scopedChapters.map((ch) => ({
                            id: ch.id,
                            title: ch.title,
                            subtitle: ch.index > 0 ? ch.subtitle : undefined,
                            monogram: ch.index === 0 ? '导' : String(ch.index),
                          })),
                        ];
                        return (
                          <ShareSheetSelect
                            title="按章节筛选错题"
                            ariaLabel="按章节筛选错题"
                            options={chapterOpts}
                            value={effectiveChapterFilter}
                            onChange={(id) => setChapterFilter(id)}
                            className="w-44 sm:w-52"
                            footerNote={`共 ${scopedChapters.length} 章可选`}
                          />
                        );
                      })()}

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

                      {onToggleShuffleOptions && (
                        <Button
                          variant={shuffleOptions ? 'default' : 'outline'}
                          size="sm"
                          aria-pressed={shuffleOptions}
                          title="开启后：单选/多选选项随机排序，防止靠位置记忆"
                          onClick={handleToggleReviewShuffleOptions}
                          className="gap-1.5"
                        >
                          <Shuffle aria-hidden="true" className="size-3.5" />
                          <span>选项乱序</span>
                        </Button>
                      )}

                      {dueEbbinghaus.length > 0 && (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() =>
                            startDrill({
                              kind: 'ebbinghaus',
                              baseTitle: '艾宾浩斯到期复习',
                              wrongBookMode: true,
                              source: 'ebbinghaus',
                              shuffle: true,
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
                              startDrill({
                                kind: 'wrong_active',
                                baseTitle:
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
                                startDrill({
                                  kind: 'wrong_all',
                                  baseTitle: '全部历史错题大复盘（含已掌握）',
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
                              startDrill({
                                kind: 'wrong_mastered',
                                baseTitle: '已掌握历史错题复盘',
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
                                startDrill({
                                  kind: 'wrong_all',
                                  baseTitle: '全部历史错题大复盘（待攻克 + 已掌握）',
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
                        title={
                          activeBankMeta
                            ? `「${activeBankMeta.name}」暂无待攻克错题`
                            : '云淡风轻，暂无错题'
                        }
                        description={
                          activeBankMeta
                            ? '当前已按题库筛选，该题库下暂无待攻克错题；可切换「全部题库」查看其他题库的错题。'
                            : '做错的题目会自动收入「待攻克」，跨时段巩固后转入「已掌握」永久保留，绝不丢失。'
                        }
                        action={
                          activeBankMeta ? (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleChangeBankFilter('all')}
                            >
                              切换回全部题库
                            </Button>
                          ) : undefined
                        }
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
                            shuffleOptions={shuffleOptions}
                            shuffleSeed={reviewShuffleSeed}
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
                                    startDrill({
                                      kind: 'single_question',
                                      singleQuestionId: q.id,
                                      baseTitle: '错题重刷',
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
                    title={
                      activeBankMeta
                        ? `「${activeBankMeta.name}」暂无已掌握历史错题`
                        : '暂无已掌握的历史错题'
                    }
                    description="在「待攻克」中跨 30 分钟连对 2 次，或点击「标为已掌握」，错题就会沉淀到这里随时备查。"
                    action={
                      activeBankMeta ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleChangeBankFilter('all')}
                        >
                          切换回全部题库
                        </Button>
                      ) : undefined
                    }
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
                          shuffleOptions={shuffleOptions}
                          shuffleSeed={reviewShuffleSeed}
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
                                  startDrill({
                                    kind: 'single_question',
                                    singleQuestionId: q.id,
                                    baseTitle: '已掌握错题重刷',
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

                    {multiScopeItems.length > 1 && (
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
                    )}
                  </div>

                  <div className="mt-6 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={multiPool.length === 0}
                      onClick={() =>
                        startDrill({
                          kind: 'multi',
                          baseTitle: '多选题专项训练',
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
                        startDrill({
                          kind: 'multi',
                          baseTitle: '多选题随机突击',
                          wrongBookMode: false,
                          source: 'multi_drill',
                          shuffle: true,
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
                      {judgePool.length === 0 && activeBankMeta
                        ? `「${activeBankMeta.name}」不含判断题，切换回「全部题库」或含判断题的题库即可开刷。`
                        : '精选概念辨析判断题，快速排除易混概念干扰（快捷键 1 对 / 2 错）。'}
                    </p>
                  </div>

                  <div className="mt-6 flex flex-wrap gap-2">
                    <Button
                      size="sm"
                      disabled={judgePool.length === 0}
                      onClick={() =>
                        startDrill({
                          kind: 'judge',
                          baseTitle: '判断题专项训练',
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
                        startDrill({
                          kind: 'judge',
                          baseTitle: '判断题随机快刷',
                          wrongBookMode: false,
                          source: 'judge_drill',
                          shuffle: true,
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
                          startDrill({
                            kind: 'hardest',
                            baseTitle: '全站高频易错榜专练',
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
                          startDrill({
                            kind: 'hardest',
                            baseTitle: '全站易错榜随机突击',
                            wrongBookMode: false,
                            source: 'practice',
                            shuffle: true,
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

                      {onToggleShuffleOptions && (
                        <Button
                          variant={shuffleOptions ? 'default' : 'outline'}
                          size="sm"
                          aria-pressed={shuffleOptions}
                          title="开启后：单选/多选选项随机排序，防止靠位置记忆"
                          onClick={handleToggleReviewShuffleOptions}
                          className="gap-1.5"
                        >
                          <Shuffle aria-hidden="true" className="size-3.5" />
                          <span>选项乱序</span>
                        </Button>
                      )}

                      <Button
                        size="sm"
                        disabled={filteredBookmarkedQuestions.length === 0}
                        onClick={() =>
                          startDrill({
                            kind: 'bookmarks',
                            baseTitle: '收藏夹练习',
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
                          startDrill({
                            kind: 'bookmarks',
                            baseTitle: '收藏夹随机抽练',
                            wrongBookMode: false,
                            source: 'bookmark',
                            shuffle: true,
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
                          effectiveBookmarkChapterFilter === 'all'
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
                          const active = effectiveBookmarkChapterFilter === ch.id;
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
                    title={
                      activeBankMeta ? `「${activeBankMeta.name}」暂无收藏题目` : '尚未收藏题目'
                    }
                    description={
                      activeBankMeta
                        ? '当前已按题库筛选，该题库下暂无收藏题目；可切换回「全部题库」查看全部收藏。'
                        : '刷题时点击右上角书签或按 S 键即可收录到此处。'
                    }
                    action={
                      activeBankMeta ? (
                        <Button
                          variant="outline"
                          size="sm"
                          onClick={() => handleChangeBankFilter('all')}
                        >
                          切换回全部题库
                        </Button>
                      ) : undefined
                    }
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
                        shuffleOptions={shuffleOptions}
                        shuffleSeed={reviewShuffleSeed}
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
                                startDrill({
                                  kind: 'single_question',
                                  singleQuestionId: q.id,
                                  baseTitle: '收藏题重刷',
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
