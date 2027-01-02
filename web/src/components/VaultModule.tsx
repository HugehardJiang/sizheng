import {
  BookOpen,
  CheckCircle2,
  Compass,
  Eye,
  EyeOff,
  Flame,
  Lock,
  MessageSquare,
  Play,
  RotateCcw,
  Search,
  Sparkles,
  X,
  Zap,
} from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import React, { useEffect, useMemo, useState } from 'react';
import { EASE_OUT, FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import type {
  DisputedQuestionInfo,
  Question,
  QuestionRecord,
  QuestionTelemetryStat,
  QuestionVote,
  TelemetryAnswerMeta,
} from '../types';
import type {
  VaultComprehensiveChapter,
  VaultPayload,
  VaultPredictedChapter,
  VaultQuestion,
  VaultRun,
  VaultSprintChapter,
} from '../types/vault';
import { playSoftClick } from '../utils/sound';
import type { GradedState } from './practice/PracticeFeedback';
import { PracticeView } from './PracticeView';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  FloatingButtonGroup,
  InlineAlert,
  type SmoothTabItem,
  Spoiler,
} from './bui';

type VaultMode = 'comprehensive' | 'predicted' | 'sprint';

interface VaultModuleProps {
  data: VaultPayload;
  records: Record<string, QuestionRecord>;
  telemetryMap?: Record<string, QuestionTelemetryStat>;
  questionVotes?: Record<string, QuestionVote>;
  telemetryEnabled?: boolean;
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
  onQuizActiveChange?: (active: boolean) => void;
  onLock: () => void;
  disputedMap?: Record<string, DisputedQuestionInfo>;
  renderFeedbackAction?: (question: Question) => React.ReactNode;
  renderFeedbackFooter?: (question: Question) => React.ReactNode;
}

function runsToPlainText(runs: VaultRun[]): string {
  return runs.map((r) => r.t).join('');
}

function normalizeQuery(q: string): string {
  return q.trim().toLowerCase();
}

function toPracticeQuestions(items: VaultQuestion[]): Question[] {
  return items.map((q) => ({
    ...q,
    subTopic: q.examTip ? `考情提示：${q.examTip}` : undefined,
  }));
}

interface CompactPredictedTip {
  kind: 'single' | 'multiple' | 'other';
  text: string;
}

function formatNumberRuns(sortedUnique: number[]): string {
  const runs: Array<[number, number]> = [];
  for (const n of sortedUnique) {
    const last = runs[runs.length - 1];
    if (last && n === last[1] + 1) {
      last[1] = n;
    } else {
      runs.push([n, n]);
    }
  }
  if (runs.length > 3) {
    return `#${sortedUnique[0]}–${sortedUnique[sortedUnique.length - 1]} (${sortedUnique.length}处)`;
  }
  return runs.map(([start, end]) => (start === end ? `#${start}` : `#${start}–${end}`)).join(', ');
}

function compactPredictedTips(tips: string[]): CompactPredictedTip[] {
  const singleNums = new Set<number>();
  const multipleNums = new Set<number>();
  const otherSeen = new Set<string>();
  const others: CompactPredictedTip[] = [];

  for (const raw of tips) {
    const tip = raw.trim();
    if (!tip) continue;
    const singleMatch = tip.match(/单选(?:押题)?\s*#?(\d+)/);
    if (singleMatch) {
      singleNums.add(Number(singleMatch[1]));
      continue;
    }
    const multiMatch = tip.match(/多选(?:押题)?\s*#?(\d+)/);
    if (multiMatch) {
      multipleNums.add(Number(multiMatch[1]));
      continue;
    }
    if (!otherSeen.has(tip)) {
      otherSeen.add(tip);
      others.push({ kind: 'other', text: tip });
    }
  }

  const out: CompactPredictedTip[] = [];
  if (singleNums.size > 0) {
    const sorted = [...singleNums].sort((a, b) => a - b);
    out.push({ kind: 'single', text: `单选 ${formatNumberRuns(sorted)}` });
  }
  if (multipleNums.size > 0) {
    const sorted = [...multipleNums].sort((a, b) => a - b);
    out.push({ kind: 'multiple', text: `多选 ${formatNumberRuns(sorted)}` });
  }
  out.push(...others);
  return out;
}

export const VaultModule: React.FC<VaultModuleProps> = React.memo(
  ({
    data,
    records,
    telemetryMap,
    questionVotes,
    telemetryEnabled = true,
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
    onQuizActiveChange,
    onLock,
    disputedMap,
    renderFeedbackAction,
    renderFeedbackFooter,
  }) => {
    const modeTabs: SmoothTabItem[] = useMemo(() => {
      const tabs: SmoothTabItem[] = [];
      if (data.comprehensive.length > 0) {
        tabs.push({ id: 'comprehensive', title: '全面版', icon: BookOpen });
      }
      if (data.predicted.length > 0) {
        tabs.push({ id: 'predicted', title: '押题版', icon: Flame });
      }
      if (data.sprint.length > 0) {
        tabs.push({ id: 'sprint', title: '速成版', icon: Zap });
      }
      return tabs;
    }, [data.comprehensive.length, data.predicted.length, data.sprint.length]);

    const [mode, setMode] = useState<VaultMode>(() => {
      if (data.comprehensive.length > 0) return 'comprehensive';
      if (data.predicted.length > 0) return 'predicted';
      if (data.sprint.length > 0) return 'sprint';
      return 'predicted';
    });
    const [guideOpen, setGuideOpen] = useState(false);
    const [query, setQuery] = useState('');
    const [activeQuiz, setActiveQuiz] = useState<{
      title: string;
      questions: Question[];
    } | null>(null);

    useEffect(() => {
      onQuizActiveChange?.(Boolean(activeQuiz));
      return () => onQuizActiveChange?.(false);
    }, [activeQuiz, onQuizActiveChange]);

    // Mode-specific toggles
    const [clozeMode, setClozeMode] = useState(false);
    const [showCommentary, setShowCommentary] = useState(true);
    const [showTips, setShowTips] = useState(true);
    const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});

    // Selected chapter per mode
    const [compChapterId, setCompChapterId] = useState<string>(
      () => data.comprehensive[0]?.id ?? '',
    );
    const [predChapterId, setPredChapterId] = useState<string>(() => data.predicted[0]?.id ?? '');
    const [sprintChapterId, setSprintChapterId] = useState<string>(() => data.sprint[0]?.id ?? '');

    const q = normalizeQuery(query);
    const isSearching = q.length > 0;

    const predQuestionsBySource = useMemo(() => {
      const map = new Map<string, VaultQuestion[]>();
      for (const item of data.predictedQuestions ?? []) {
        const list = map.get(item.sourceItemId);
        if (list) list.push(item);
        else map.set(item.sourceItemId, [item]);
      }
      return map;
    }, [data.predictedQuestions]);

    const sprintQuestionsBySource = useMemo(() => {
      const map = new Map<string, VaultQuestion[]>();
      for (const item of data.sprintQuestions ?? []) {
        const list = map.get(item.sourceItemId);
        if (list) list.push(item);
        else map.set(item.sourceItemId, [item]);
      }
      return map;
    }, [data.sprintQuestions]);

    const predStats = useMemo(() => {
      const all = data.predictedQuestions ?? [];
      const chapter = all.filter((item) => item.chapterId === predChapterId);
      const wrong = all.filter(
        (item) => records[item.id]?.inWrongBook || records[item.id]?.lastResult === 'wrong',
      );
      const answered = all.filter((item) => (records[item.id]?.attempts ?? 0) > 0).length;
      return { all, chapter, wrong, answered };
    }, [data.predictedQuestions, predChapterId, records]);

    const sprintStats = useMemo(() => {
      const all = data.sprintQuestions ?? [];
      const chapter = all.filter((item) => item.chapterId === sprintChapterId);
      const wrong = all.filter(
        (item) => records[item.id]?.inWrongBook || records[item.id]?.lastResult === 'wrong',
      );
      const answered = all.filter((item) => (records[item.id]?.attempts ?? 0) > 0).length;
      return { all, chapter, wrong, answered };
    }, [data.sprintQuestions, sprintChapterId, records]);

    // Filtered data for active mode
    const filteredComp = useMemo<VaultComprehensiveChapter[]>(() => {
      if (!isSearching) {
        const active = data.comprehensive.find((c) => c.id === compChapterId);
        return active ? [active] : data.comprehensive.slice(0, 1);
      }
      return data.comprehensive
        .map((ch) => {
          const sections = ch.sections
            .map((sec) => {
              const paragraphs = sec.paragraphs.filter((p) =>
                runsToPlainText(p).toLowerCase().includes(q),
              );
              if (paragraphs.length === 0 && !sec.title.toLowerCase().includes(q)) return null;
              return {
                ...sec,
                paragraphs: paragraphs.length > 0 ? paragraphs : sec.paragraphs,
              };
            })
            .filter((s): s is NonNullable<typeof s> => s !== null);
          if (sections.length === 0 && !ch.title.toLowerCase().includes(q)) return null;
          return { ...ch, sections: sections.length > 0 ? sections : ch.sections };
        })
        .filter((c): c is VaultComprehensiveChapter => c !== null);
    }, [data.comprehensive, compChapterId, isSearching, q]);

    const filteredPred = useMemo<VaultPredictedChapter[]>(() => {
      if (!isSearching) {
        const active = data.predicted.find((c) => c.id === predChapterId);
        return active ? [active] : data.predicted.slice(0, 1);
      }
      return data.predicted
        .map((ch) => {
          const items = ch.items.filter((it) => {
            if (it.title.toLowerCase().includes(q)) return true;
            if (it.tips.some((t) => t.toLowerCase().includes(q))) return true;
            return it.paragraphs.some((p) => runsToPlainText(p).toLowerCase().includes(q));
          });
          if (items.length === 0) return null;
          return { ...ch, items };
        })
        .filter((c): c is VaultPredictedChapter => c !== null);
    }, [data.predicted, predChapterId, isSearching, q]);

    const filteredSprint = useMemo<VaultSprintChapter[]>(() => {
      if (!isSearching) {
        const active = data.sprint.find((c) => c.id === sprintChapterId);
        return active ? [active] : data.sprint.slice(0, 1);
      }
      return data.sprint
        .map((ch) => {
          const points = ch.points.filter(
            (pt) =>
              pt.title.toLowerCase().includes(q) ||
              pt.lines.some((ln) => ln.toLowerCase().includes(q)),
          );
          if (points.length === 0) return null;
          return { ...ch, points };
        })
        .filter((c): c is VaultSprintChapter => c !== null);
    }, [data.sprint, sprintChapterId, isSearching, q]);

    // Cloze keys visible in current comprehensive view ('bc' and 'c' only, never 'b' signposts)
    const visibleClozeKeys = useMemo(() => {
      if (mode !== 'comprehensive' || !clozeMode) return [] as string[];
      const keys: string[] = [];
      for (const ch of filteredComp) {
        for (const sec of ch.sections) {
          sec.paragraphs.forEach((para, pIdx) => {
            para.forEach((run, rIdx) => {
              if (run.k === 'bc' || run.k === 'c') {
                keys.push(`${sec.id}-${pIdx}-${rIdx}`);
              }
            });
          });
        }
      }
      return keys;
    }, [mode, clozeMode, filteredComp]);

    const revealedCount = useMemo(
      () => visibleClozeKeys.filter((k) => revealedKeys[k]).length,
      [visibleClozeKeys, revealedKeys],
    );

    const handleSpoilerChange = (key: string, revealed: boolean) => {
      playSoftClick(soundEnabled);
      setRevealedKeys((prev) => {
        if (revealed) return { ...prev, [key]: true };
        const next = { ...prev };
        delete next[key];
        return next;
      });
    };

    const handleRevealAll = () => {
      playSoftClick(soundEnabled);
      const next: Record<string, boolean> = {};
      for (const k of visibleClozeKeys) next[k] = true;
      setRevealedKeys(next);
    };

    const handleHideAll = () => {
      playSoftClick(soundEnabled);
      setRevealedKeys({});
    };

    const startQuiz = (title: string, items: VaultQuestion[]) => {
      if (items.length === 0) return;
      playSoftClick(soundEnabled);
      setActiveQuiz({
        title,
        questions: toPracticeQuestions(items),
      });
    };

    // Sidebar chapter items for active mode
    const chapterNav = useMemo(() => {
      if (mode === 'comprehensive') {
        return data.comprehensive.map((ch) => ({
          id: ch.id,
          title: ch.title,
          countLabel: `${ch.sections.length} 节`,
          active: ch.id === compChapterId,
          onSelect: () => {
            playSoftClick(soundEnabled);
            setCompChapterId(ch.id);
            setRevealedKeys({});
          },
        }));
      }
      if (mode === 'predicted') {
        return data.predicted.map((ch) => ({
          id: ch.id,
          title: ch.subtitle ? `${ch.title} · ${ch.subtitle}` : ch.title,
          countLabel: `${ch.items.length} 题`,
          active: ch.id === predChapterId,
          onSelect: () => {
            playSoftClick(soundEnabled);
            setPredChapterId(ch.id);
          },
        }));
      }
      return data.sprint.map((ch) => ({
        id: ch.id,
        title: ch.title,
        countLabel: `${ch.points.length} 点`,
        active: ch.id === sprintChapterId,
        onSelect: () => {
          playSoftClick(soundEnabled);
          setSprintChapterId(ch.id);
        },
      }));
    }, [mode, data, compChapterId, predChapterId, sprintChapterId, soundEnabled]);

    const searchMatchCount = useMemo(() => {
      if (!isSearching) return 0;
      if (mode === 'comprehensive') {
        return filteredComp.reduce(
          (acc, ch) => acc + ch.sections.reduce((sAcc, sec) => sAcc + sec.paragraphs.length, 0),
          0,
        );
      }
      if (mode === 'predicted') {
        return filteredPred.reduce((acc, ch) => acc + ch.items.length, 0);
      }
      return filteredSprint.reduce((acc, ch) => acc + ch.points.length, 0);
    }, [isSearching, mode, filteredComp, filteredPred, filteredSprint]);

    const renderSourceStatusAndButton = (
      linkedQuestions: VaultQuestion[],
      label: string,
      inline = false,
    ) => {
      if (linkedQuestions.length === 0) return null;
      const total = linkedQuestions.length;
      const allCorrect = linkedQuestions.every(
        (item) => records[item.id]?.lastResult === 'correct',
      );
      const hasWrong = linkedQuestions.some((item) => records[item.id]?.lastResult === 'wrong');
      const Wrapper = inline ? 'span' : 'div';
      return (
        <Wrapper
          className={
            inline
              ? 'ml-2 inline-flex -translate-y-px items-center gap-1.5 align-middle'
              : 'ml-auto flex shrink-0 items-center gap-1.5'
          }
        >
          {allCorrect && (
            <Badge variant="success" size="sm" className="gap-1">
              <CheckCircle2 aria-hidden="true" className="size-3" />
              <span>已掌握</span>
            </Badge>
          )}
          {!allCorrect && hasWrong && (
            <Badge variant="danger" size="sm">
              待重练
            </Badge>
          )}
          <Button
            variant="outline"
            size="xs"
            onClick={() => startQuiz(`考点自测 · ${label}`, linkedQuestions)}
            className="h-6 gap-1 rounded-full px-2.5 text-[11px]"
          >
            <Play aria-hidden="true" className="size-3" />
            <span>自测 {total}</span>
          </Button>
        </Wrapper>
      );
    };

    if (activeQuiz) {
      return (
        <div className="mx-auto max-w-4xl px-2 py-3 sm:px-5 sm:py-5">
          <PracticeView
            title={activeQuiz.title}
            questions={activeQuiz.questions}
            records={records}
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
            shuffleOptions={shuffleOptions}
            onToggleShuffleOptions={onToggleShuffleOptions}
            onCelebrate={onCelebrate}
            onRecordAnswer={onRecordAnswer}
            onTelemetryAnswer={onTelemetryAnswer}
            onVoteQuestion={onVoteQuestion}
            onToggleBookmark={onToggleBookmark}
            exitLabel="返回冲刺资料"
            onExit={() => setActiveQuiz(null)}
          />
        </div>
      );
    }

    const activeQuizStats = mode === 'predicted' ? predStats : sprintStats;
    const activeQuizBankLabel = mode === 'predicted' ? '押题版' : '速成版';

    return (
      <div className="mx-auto max-w-[1400px] space-y-3.5 px-2 py-3 sm:space-y-4 sm:px-5 sm:py-5">
        {/* Top Control Bar */}
        <Card radius="2xl" surface="default">
          <CardHeader className="gap-4 pb-4">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="flex flex-wrap items-center gap-2.5">
                <Badge variant="outline" size="sm" className="gap-1">
                  <Sparkles aria-hidden="true" className="size-3" />
                  <span>私密冲刺库</span>
                </Badge>
                {modeTabs.length === 1 ? (
                  (() => {
                    const only = modeTabs[0];
                    const OnlyIcon = only.icon;
                    return (
                      <Badge variant="subtle" size="sm" className="gap-1.5 px-2.5 py-1">
                        {OnlyIcon && <OnlyIcon aria-hidden="true" className="size-3.5" />}
                        <span>{only.title}</span>
                      </Badge>
                    );
                  })()
                ) : (
                  <FloatingButtonGroup
                    items={modeTabs}
                    value={mode}
                    onChange={(id) => {
                      playSoftClick(soundEnabled);
                      setMode(id as VaultMode);
                      setActiveQuiz(null);
                      setRevealedKeys({});
                    }}
                    label="资料版本切换"
                    className="w-full sm:w-auto"
                    tablistClassName="w-full justify-between sm:w-auto"
                    tabClassName="flex-1 justify-center px-2.5 text-xs sm:flex-none sm:px-3"
                  />
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <Button
                  variant={guideOpen ? 'secondary' : 'outline'}
                  size="sm"
                  onClick={() => {
                    playSoftClick(soundEnabled);
                    setGuideOpen((v) => !v);
                  }}
                  className="gap-1.5"
                >
                  <Compass aria-hidden="true" className="size-3.5" />
                  <span>{guideOpen ? '收起使用指南' : '使用指南'}</span>
                </Button>

                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    playSoftClick(soundEnabled);
                    onLock();
                  }}
                  className="gap-1.5 text-zinc-600 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400"
                >
                  <Lock aria-hidden="true" className="size-3.5" />
                  <span>一键上锁</span>
                </Button>
              </div>
            </div>

            {/* Collapsible Usage Guide */}
            <AnimatePresence initial={false}>
              {guideOpen && (
                <motion.div
                  initial={{ opacity: 0, height: 0 }}
                  animate={{ opacity: 1, height: 'auto' }}
                  exit={{ opacity: 0, height: 0 }}
                  transition={{ duration: 0.22, ease: EASE_OUT }}
                  className="overflow-hidden"
                >
                  <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-900/60">
                    <div className="mb-2 flex items-center justify-between gap-2">
                      <div>
                        <h3 className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                          {data.guide.title}
                        </h3>
                        {data.guide.subtitle && (
                          <p className="text-xs text-zinc-500 dark:text-zinc-400">
                            {data.guide.subtitle}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="grid gap-3 sm:grid-cols-2">
                      {data.guide.blocks.map((block) => (
                        <div
                          key={block.heading}
                          className="rounded-lg border border-zinc-200/80 bg-white p-3 dark:border-zinc-800 dark:bg-zinc-950"
                        >
                          <div className="mb-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            {block.heading}
                          </div>
                          <ul className="space-y-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                            {block.lines.map((line, idx) => (
                              <li key={idx}>{line}</li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>
                  </div>
                </motion.div>
              )}
            </AnimatePresence>

            {/* Search + Mode Toggles / Self-Test Launchers */}
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
              <div className="relative min-w-0 flex-1 sm:max-w-sm">
                <Search
                  aria-hidden="true"
                  className="pointer-events-none absolute top-1/2 left-3 size-3.5 -translate-y-1/2 text-zinc-400"
                />
                <input
                  type="text"
                  value={query}
                  onChange={(e) => setQuery(e.target.value)}
                  placeholder="搜索本版本考点关键词（自动跨章检索）…"
                  aria-label="搜索冲刺资料"
                  className={cn(
                    'h-9 w-full rounded-xl border border-zinc-200 bg-zinc-50 pr-8 pl-8 text-base text-zinc-950 placeholder:text-zinc-400 sm:text-xs dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-50 dark:placeholder:text-zinc-500',
                    FOCUS_RING,
                  )}
                />
                {query && (
                  <button
                    type="button"
                    aria-label="清空搜索"
                    onClick={() => setQuery('')}
                    className="absolute top-1/2 right-2 flex size-5 -translate-y-1/2 items-center justify-center rounded-full text-zinc-400 hover:bg-zinc-200 hover:text-zinc-900 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
                  >
                    <X aria-hidden="true" className="size-3" />
                  </button>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {isSearching && (
                  <Badge variant="subtle" size="sm">
                    命中 {searchMatchCount} 条
                  </Badge>
                )}

                {mode === 'comprehensive' && (
                  <>
                    <Button
                      variant={clozeMode ? 'secondary' : 'outline'}
                      size="sm"
                      aria-pressed={clozeMode}
                      onClick={() => {
                        playSoftClick(soundEnabled);
                        setClozeMode((v) => !v);
                        setRevealedKeys({});
                      }}
                      className={cn(
                        'gap-1.5',
                        clozeMode &&
                          'border-zinc-900 bg-zinc-900 text-zinc-50 hover:bg-zinc-800 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200',
                      )}
                    >
                      {clozeMode ? (
                        <EyeOff aria-hidden="true" className="size-3.5" />
                      ) : (
                        <Eye aria-hidden="true" className="size-3.5" />
                      )}
                      <span>{clozeMode ? '挖空背诵：开' : '挖空背诵'}</span>
                    </Button>

                    <Button
                      variant={showCommentary ? 'secondary' : 'outline'}
                      size="sm"
                      aria-pressed={showCommentary}
                      onClick={() => {
                        playSoftClick(soundEnabled);
                        setShowCommentary((v) => !v);
                      }}
                      className="gap-1.5"
                    >
                      <MessageSquare aria-hidden="true" className="size-3.5" />
                      <span>{showCommentary ? '作者批注：显' : '作者批注：隐'}</span>
                    </Button>
                  </>
                )}

                {mode === 'predicted' && (
                  <Button
                    variant={showTips ? 'secondary' : 'outline'}
                    size="sm"
                    aria-pressed={showTips}
                    onClick={() => {
                      playSoftClick(soundEnabled);
                      setShowTips((v) => !v);
                    }}
                    className="gap-1.5"
                  >
                    <Flame aria-hidden="true" className="size-3.5" />
                    <span>{showTips ? '红蓝考点高亮：开' : '红蓝考点高亮：关'}</span>
                  </Button>
                )}

                {mode !== 'comprehensive' && activeQuizStats.all.length > 0 && (
                  <>
                    <Badge variant="subtle" size="sm" className="tabular-nums">
                      已测 {activeQuizStats.answered}/{activeQuizStats.all.length}
                    </Badge>

                    {activeQuizStats.wrong.length > 0 && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          startQuiz(`${activeQuizBankLabel} · 错题重练`, activeQuizStats.wrong)
                        }
                        className="gap-1.5 border-rose-200 text-rose-600 hover:bg-rose-50 dark:border-rose-900/60 dark:text-rose-400 dark:hover:bg-rose-950/40"
                      >
                        <RotateCcw aria-hidden="true" className="size-3.5" />
                        <span>错题重练 ({activeQuizStats.wrong.length})</span>
                      </Button>
                    )}

                    {activeQuizStats.chapter.length > 0 && (
                      <Button
                        variant="outline"
                        size="sm"
                        onClick={() =>
                          startQuiz(`${activeQuizBankLabel} · 本章自测`, activeQuizStats.chapter)
                        }
                        className="gap-1.5"
                      >
                        <Play aria-hidden="true" className="size-3.5" />
                        <span>本章自测 ({activeQuizStats.chapter.length})</span>
                      </Button>
                    )}

                    <Button
                      variant="default"
                      size="sm"
                      onClick={() =>
                        startQuiz(`${activeQuizBankLabel} · 全套自测`, activeQuizStats.all)
                      }
                      className="gap-1.5"
                    >
                      <Play aria-hidden="true" className="size-3.5" />
                      <span>全套自测 ({activeQuizStats.all.length})</span>
                    </Button>
                  </>
                )}
              </div>
            </div>
          </CardHeader>
        </Card>

        {/* Main Two-Column Layout */}
        {!isSearching && (
          <div className="no-scrollbar flex gap-1.5 overflow-x-auto pb-1 lg:hidden">
            {chapterNav.map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={item.onSelect}
                className={cn(
                  'shrink-0 rounded-full border px-3 py-1.5 text-xs font-medium transition-colors',
                  item.active
                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900'
                    : 'border-zinc-200 bg-white text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400',
                  FOCUS_RING,
                )}
              >
                {item.title}
              </button>
            ))}
          </div>
        )}

        <div
          className={
            isSearching
              ? 'space-y-4'
              : 'grid grid-cols-1 gap-4 lg:grid-cols-[248px_minmax(0,1fr)] lg:gap-5 min-[1380px]:grid-cols-[260px_minmax(0,1fr)]'
          }
        >
          {/* Desktop Chapter Sidebar */}
          {!isSearching && (
            <aside className="hidden lg:sticky lg:top-20 lg:block">
              <Card radius="2xl" surface="default">
                <CardHeader className="pb-3">
                  <div className="text-xs font-semibold tracking-wider text-zinc-500 uppercase dark:text-zinc-400">
                    章节目录
                  </div>
                </CardHeader>
                <div className="border-t border-zinc-200 dark:border-zinc-800" />
                <CardContent className="space-y-1 p-2">
                  {chapterNav.map((item) => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={item.onSelect}
                      className={cn(
                        'flex w-full items-center justify-between gap-2 rounded-xl px-3 py-2 text-left text-xs transition-colors',
                        item.active
                          ? 'bg-zinc-900 font-medium text-white dark:bg-zinc-100 dark:text-zinc-900'
                          : 'text-zinc-700 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-900',
                        FOCUS_RING,
                      )}
                    >
                      <span className="truncate">{item.title}</span>
                      <span
                        className={cn(
                          'shrink-0 text-[10px] tabular-nums',
                          item.active
                            ? 'text-zinc-300 dark:text-zinc-600'
                            : 'text-zinc-400 dark:text-zinc-500',
                        )}
                      >
                        {item.countLabel}
                      </span>
                    </button>
                  ))}
                </CardContent>
              </Card>
            </aside>
          )}

          {/* Reader Canvas */}
          <div className="min-w-0 space-y-4">
            {/* Cloze Quick Controls for Comprehensive Mode */}
            {mode === 'comprehensive' && clozeMode && visibleClozeKeys.length > 0 && (
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/60">
                <span className="text-zinc-600 dark:text-zinc-400">
                  考点位置提示已保留加粗，点击遮罩查看答案、再次点击可重新遮挡（已展开{' '}
                  <span className="font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                    {revealedCount}/{visibleClozeKeys.length}
                  </span>{' '}
                  处）
                </span>
                <div className="flex items-center gap-1.5">
                  <Button variant="ghost" size="xs" onClick={handleRevealAll}>
                    全部展开
                  </Button>
                  <Button variant="ghost" size="xs" onClick={handleHideAll}>
                    全部遮盖
                  </Button>
                </div>
              </div>
            )}

            {/* Mode 1: Comprehensive */}
            {mode === 'comprehensive' &&
              (filteredComp.length > 0 ? (
                filteredComp.map((ch) => (
                  <Card key={ch.id} radius="2xl" surface="default" className="bui-enter">
                    <CardHeader className="pb-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" size="sm">
                          全面版 · 精读
                        </Badge>
                        <Badge variant="subtle" size="sm">
                          {ch.sections.length} 节
                        </Badge>
                      </div>
                      <h2 className="mt-2 text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                        {ch.title}
                      </h2>
                    </CardHeader>
                    <div className="border-t border-zinc-200 dark:border-zinc-800" />
                    <CardContent className="space-y-5 pt-4 sm:space-y-6 sm:pt-5">
                      {ch.sections.map((sec) => (
                        <section key={sec.id} className="space-y-2.5">
                          <h3 className="border-l-2 border-zinc-900 pl-2.5 text-sm font-semibold text-zinc-950 dark:border-zinc-100 dark:text-zinc-50">
                            {sec.title}
                          </h3>
                          <div className="space-y-2">
                            {sec.paragraphs.map((para, pIdx) => {
                              const onlyGray = para.every((r) => r.k === 'g');
                              if (onlyGray && !showCommentary) return null;

                              return (
                                <p
                                  key={pIdx}
                                  className="text-sm leading-7 text-zinc-700 dark:text-zinc-300"
                                >
                                  {para.map((run, rIdx) => {
                                    if (run.k === 'g') {
                                      if (!showCommentary) return null;
                                      return (
                                        <span
                                          key={rIdx}
                                          className="mx-1 inline-block rounded-md border border-zinc-200/80 bg-zinc-100/80 px-1.5 py-0.5 text-xs leading-5 text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400"
                                        >
                                          {run.t}
                                        </span>
                                      );
                                    }

                                    // 'b' = bold topic signpost (always visible, never hidden in cloze mode)
                                    if (run.k === 'b') {
                                      return (
                                        <strong
                                          key={rIdx}
                                          className="font-semibold text-zinc-950 dark:text-zinc-50"
                                        >
                                          {run.t}
                                        </strong>
                                      );
                                    }

                                    // 'bc' = bold core exam answer; 'c' = memorizable answer phrase
                                    if (run.k === 'bc' || run.k === 'c') {
                                      if (clozeMode) {
                                        const key = `${sec.id}-${pIdx}-${rIdx}`;
                                        return (
                                          <Spoiler
                                            key={rIdx}
                                            revealed={Boolean(revealedKeys[key])}
                                            onRevealedChange={(rev) =>
                                              handleSpoilerChange(key, rev)
                                            }
                                            label="隐藏知识点答案，点击显示"
                                            className="mx-0.5"
                                          >
                                            {run.t}
                                          </Spoiler>
                                        );
                                      }
                                      return (
                                        <span
                                          key={rIdx}
                                          className={cn(
                                            'mx-0.5 rounded-[4px] bg-zinc-100 px-1 py-0.5 text-zinc-950 dark:bg-zinc-800 dark:text-zinc-50',
                                            run.k === 'bc' ? 'font-semibold' : 'font-medium',
                                          )}
                                        >
                                          {run.t}
                                        </span>
                                      );
                                    }

                                    return <React.Fragment key={rIdx}>{run.t}</React.Fragment>;
                                  })}
                                </p>
                              );
                            })}
                          </div>
                        </section>
                      ))}
                    </CardContent>
                  </Card>
                ))
              ) : (
                <EmptyState
                  icon={Search}
                  title="没有找到匹配内容"
                  description="换个关键词试试，或清空搜索框恢复按章浏览。"
                  className="border-dashed py-12"
                />
              ))}

            {/* Mode 2: Predicted */}
            {mode === 'predicted' &&
              (filteredPred.length > 0 ? (
                filteredPred.map((ch) => (
                  <Card key={ch.id} radius="2xl" surface="default" className="bui-enter">
                    <CardHeader className="pb-4">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          <Badge variant="outline" size="sm">
                            押题版 · 高频出题点
                          </Badge>
                          <Badge variant="subtle" size="sm">
                            {ch.items.length} 个考点
                          </Badge>
                        </div>
                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                          <span className="inline-flex items-center gap-1 rounded border border-rose-200 bg-rose-50/90 px-1.5 py-0.5 font-medium text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300">
                            红底 = 单选押题点
                          </span>
                          <span>·</span>
                          <span className="inline-flex items-center gap-1 rounded border border-sky-200 bg-sky-50/90 px-1.5 py-0.5 font-medium text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/50 dark:text-sky-300">
                            蓝底 = 多选押题点
                          </span>
                        </div>
                      </div>
                      <h2 className="mt-2 text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                        {ch.title}
                        {ch.subtitle ? ` · ${ch.subtitle}` : ''}
                      </h2>
                    </CardHeader>
                    <div className="border-t border-zinc-200 dark:border-zinc-800" />
                    <CardContent className="space-y-3 px-2 pt-3 pb-3 sm:px-5 sm:pt-5 sm:pb-5">
                      {ch.items.map((item) => {
                        const linked = predQuestionsBySource.get(item.id) ?? [];
                        const compactTips = showTips ? compactPredictedTips(item.tips) : [];
                        return (
                          <article
                            key={item.id}
                            className="rounded-xl border border-zinc-200 bg-zinc-50/50 px-2.5 py-2.5 sm:p-4 dark:border-zinc-800 dark:bg-zinc-900/40"
                          >
                            <h3 className="text-sm leading-6 font-semibold text-zinc-950 dark:text-zinc-50">
                              <span className="mr-1.5 text-zinc-400 tabular-nums dark:text-zinc-500">
                                {item.number}.
                              </span>
                              {item.title}
                              {compactTips.length === 0 &&
                                renderSourceStatusAndButton(linked, item.title, true)}
                            </h3>

                            {compactTips.length > 0 && (
                              <div className="mt-2 flex flex-wrap items-center justify-between gap-1.5">
                                <div className="flex flex-wrap items-center gap-1.5">
                                  {compactTips.map((tip, idx) => {
                                    const isSingle =
                                      tip.kind === 'single' ||
                                      (tip.kind === 'other' && tip.text.includes('单选'));
                                    return (
                                      <span
                                        key={idx}
                                        className={cn(
                                          'inline-flex items-center rounded-md border px-1.5 py-0.5 text-[11px] font-medium',
                                          isSingle
                                            ? 'border-rose-200 bg-rose-50/90 text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300'
                                            : 'border-sky-200 bg-sky-50/90 text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/50 dark:text-sky-300',
                                        )}
                                      >
                                        {tip.text}
                                      </span>
                                    );
                                  })}
                                </div>
                                {renderSourceStatusAndButton(linked, item.title, false)}
                              </div>
                            )}

                            {item.paragraphs.length > 0 && (
                              <div className="mt-2.5 space-y-1.5 text-sm leading-7 text-zinc-700 dark:text-zinc-300">
                                {item.paragraphs.map((para, pIdx) => (
                                  <p key={pIdx}>
                                    {para.map((run, rIdx) => {
                                      if (run.k === 'red') {
                                        if (!showTips) {
                                          return (
                                            <React.Fragment key={rIdx}>{run.t}</React.Fragment>
                                          );
                                        }
                                        return (
                                          <span
                                            key={rIdx}
                                            className="mx-0.5 inline rounded-sm border border-rose-200 bg-rose-50/90 box-decoration-clone px-1 py-0.5 font-medium text-rose-800 dark:border-rose-900/70 dark:bg-rose-950/50 dark:text-rose-300"
                                          >
                                            {run.t}
                                          </span>
                                        );
                                      }
                                      if (run.k === 'blue') {
                                        if (!showTips) {
                                          return (
                                            <React.Fragment key={rIdx}>{run.t}</React.Fragment>
                                          );
                                        }
                                        return (
                                          <span
                                            key={rIdx}
                                            className="mx-0.5 inline rounded-sm border border-sky-200 bg-sky-50/90 box-decoration-clone px-1 py-0.5 font-medium text-sky-800 dark:border-sky-900/70 dark:bg-sky-950/50 dark:text-sky-300"
                                          >
                                            {run.t}
                                          </span>
                                        );
                                      }
                                      if (run.k === 'b') {
                                        return (
                                          <strong
                                            key={rIdx}
                                            className="font-semibold text-zinc-950 dark:text-zinc-50"
                                          >
                                            {run.t}
                                          </strong>
                                        );
                                      }
                                      return <React.Fragment key={rIdx}>{run.t}</React.Fragment>;
                                    })}
                                  </p>
                                ))}
                              </div>
                            )}
                          </article>
                        );
                      })}
                    </CardContent>
                  </Card>
                ))
              ) : (
                <EmptyState
                  icon={Search}
                  title="没有找到匹配的押题考点"
                  description="尝试更换关键词或清空搜索框。"
                  className="border-dashed py-12"
                />
              ))}

            {/* Mode 3: Sprint */}
            {mode === 'sprint' &&
              (filteredSprint.length > 0 ? (
                filteredSprint.map((ch) => (
                  <Card key={ch.id} radius="2xl" surface="default" className="bui-enter">
                    <CardHeader className="pb-4">
                      <div className="flex flex-wrap items-center gap-2">
                        <Badge variant="outline" size="sm">
                          速成版 · 考前急救
                        </Badge>
                        <Badge variant="subtle" size="sm">
                          {ch.points.length} 个重点
                        </Badge>
                      </div>
                      <h2 className="mt-2 text-lg font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                        {ch.title}
                      </h2>
                      {ch.mappingNote && (
                        <InlineAlert
                          tone="info"
                          title="章节编号提示"
                          description={`速成版编号从「第一章=导论」起编：本页${ch.mappingNote}。`}
                          className="mt-3"
                        />
                      )}
                    </CardHeader>
                    <div className="border-t border-zinc-200 dark:border-zinc-800" />
                    <CardContent className="space-y-3 px-2 pt-3 pb-3 sm:px-5 sm:pt-5 sm:pb-5">
                      {ch.points.map((pt) => {
                        const linked = sprintQuestionsBySource.get(pt.id) ?? [];
                        return (
                          <article
                            key={pt.id}
                            className="rounded-xl border border-zinc-200 bg-zinc-50/50 px-2.5 py-2.5 sm:p-4 dark:border-zinc-800 dark:bg-zinc-900/40"
                          >
                            <h3 className="text-sm leading-6 font-semibold text-zinc-950 dark:text-zinc-50">
                              {pt.title}
                              {renderSourceStatusAndButton(linked, pt.title, true)}
                            </h3>
                            <ul className="mt-2 space-y-1.5 text-sm leading-6 text-zinc-700 dark:text-zinc-300">
                              {pt.lines.map((line, idx) => (
                                <li key={idx} className="flex items-start gap-2">
                                  <span className="mt-2 size-1 shrink-0 rounded-full bg-zinc-400 dark:bg-zinc-500" />
                                  <span>{line}</span>
                                </li>
                              ))}
                            </ul>
                          </article>
                        );
                      })}
                    </CardContent>
                  </Card>
                ))
              ) : (
                <EmptyState
                  icon={Search}
                  title="没有找到匹配的速成重点"
                  description="尝试更换关键词或清空搜索框。"
                  className="border-dashed py-12"
                />
              ))}
          </div>
        </div>
      </div>
    );
  },
);
