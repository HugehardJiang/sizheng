import {
  AlertTriangle,
  ArrowUpRight,
  BarChart3,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Info,
  Lightbulb,
  Sparkles,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type {
  DisputedQuestionInfo,
  Question,
  QuestionTelemetryStat,
  QuestionValueReason,
  QuestionVote,
  SectionNote,
} from '../../types';
import { gradeMultipleChoice } from '../../utils/examGenerator';
import { parseClozeSegments } from '../../utils/notesLoader';
import { type ShuffledOptionsResult, mapCanonicalKeysToDisplay } from '../../utils/optionShuffle';
import { getMatchedNotePoints } from '../../utils/questionUtils';
import { Badge, Button, InlineAlert } from '../bui';
import { TextbookQuoteBox } from '../TextbookQuoteBox';

export interface GradedState {
  selected: string[];
  isCorrect: boolean;
  durationSec: number;
  removedFromWrongBook?: boolean;
  awaitingSpacedConfirm?: boolean;
  spacedRemainingMin?: number;
}

interface PracticeFeedbackProps {
  question: Question;
  graded: GradedState;
  shuffledView?: ShuffledOptionsResult;
  sectionNote: SectionNote | undefined;
  telemetryStat?: QuestionTelemetryStat;
  userVote?: QuestionVote | null;
  telemetryEnabled?: boolean;
  disputedInfo?: DisputedQuestionInfo;
  actionExtra?: React.ReactNode;
  footerSlot?: React.ReactNode;
  canMarkMastered?: boolean;
  onMarkMastered?: () => void;
  onVoteQuestion?: (questionId: string, vote: QuestionVote | 'none', graded: GradedState) => void;
  onJumpToNote?: (sectionId: string, pointId?: string) => void;
}

const VALUE_REASON_LABELS: Record<QuestionValueReason, string> = {
  consensus_trash: '多人标记低质',
  negative_disc: '区分度偏低',
  trivial: '送分水题',
  consensus_gem: '高赞绝世好题',
  high_disc: '高区分度好题',
};

export const PracticeFeedback: React.FC<PracticeFeedbackProps> = ({
  question,
  graded,
  shuffledView,
  sectionNote,
  telemetryStat,
  userVote = null,
  telemetryEnabled = true,
  disputedInfo,
  actionExtra,
  footerSlot,
  canMarkMastered = false,
  onMarkMastered,
  onVoteQuestion,
  onJumpToNote,
}) => {
  const [showNoteDrawer, setShowNoteDrawer] = useState(false);
  const [showDistDrawer, setShowDistDrawer] = useState(false);

  const isJudge = question.type === 'judge';
  const isInstant = question.type === 'single' || isJudge;
  const isShuffled = Boolean(shuffledView?.isShuffled && !isJudge);
  const multiResult =
    question.type === 'multiple' ? gradeMultipleChoice(graded.selected, question.answer) : null;

  const activeOptions = useMemo(
    () =>
      shuffledView?.options ??
      question.options.map((o) => ({
        canonicalKey: o.key,
        displayKey: o.key,
        text: o.text,
      })),
    [shuffledView, question.options],
  );

  const optionTextByKey = useMemo(
    () => new Map(question.options.map((o) => [o.key, o.text])),
    [question.options],
  );

  const relevantPoints = useMemo(() => {
    if (!sectionNote) return [];
    return getMatchedNotePoints(question, sectionNote);
  }, [question, sectionNote]);

  const displayAnswerStr =
    shuffledView && !isJudge
      ? mapCanonicalKeysToDisplay(question.answer, shuffledView).join('')
      : question.answerStr;

  const missingDisplayKeys = multiResult
    ? shuffledView
      ? mapCanonicalKeysToDisplay(multiResult.missingKeys, shuffledView)
      : multiResult.missingKeys
    : [];
  const wrongDisplayKeys = multiResult
    ? shuffledView
      ? mapCanonicalKeysToDisplay(multiResult.wrongKeys, shuffledView)
      : multiResult.wrongKeys
    : [];

  const formatOptionList = (canonicalKeys: readonly string[]) => {
    const orderByCanonical = new Map<string, number>();
    activeOptions.forEach((opt, idx) => orderByCanonical.set(opt.canonicalKey, idx));
    const sorted = [...canonicalKeys].sort(
      (a, b) =>
        (orderByCanonical.get(a) ?? Number.MAX_SAFE_INTEGER) -
        (orderByCanonical.get(b) ?? Number.MAX_SAFE_INTEGER),
    );
    return sorted
      .map((k) => `${shuffledView?.canonicalToDisplay[k] ?? k}.${optionTextByKey.get(k) ?? ''}`)
      .join('；');
  };

  const formatSelectedDisplay = (keys: string[]) => {
    if (isJudge) return keys[0] === 'T' ? '对' : keys[0] === 'F' ? '错' : keys.join('');
    return (shuffledView ? mapCanonicalKeysToDisplay(keys, shuffledView) : keys).join('');
  };

  const tone = graded.isCorrect
    ? 'success'
    : multiResult?.status === 'missed'
      ? 'warning'
      : 'danger';

  const statusTitle = graded.isCorrect
    ? '回答正确'
    : isInstant
      ? '回答错误'
      : multiResult?.status === 'missed'
        ? `漏选（少选 ${missingDisplayKeys.join('、')}）`
        : multiResult?.status === 'missed_and_wrong'
          ? `错选 ${wrongDisplayKeys.join('、')} 且漏选 ${missingDisplayKeys.join('、')}`
          : `错选（多选 ${wrongDisplayKeys.join('、')}）`;

  const targetPointId = relevantPoints[0]?.id;

  return (
    <InlineAlert
      tone={tone}
      className="mt-4 p-2.5 sm:mt-5 sm:p-4"
      title={
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-1.5">
            <span>{statusTitle}</span>
            {disputedInfo && (
              <Badge
                variant="warning"
                size="sm"
                title={`已有 ${disputedInfo.reportCount} 位同学反馈本题存在争议，管理员核实中`}
                className="gap-1"
              >
                <AlertTriangle aria-hidden="true" className="size-3" />
                <span>争议核实中</span>
              </Badge>
            )}
          </div>
          <div className="flex items-center gap-2 text-xs font-medium">
            <Badge variant="outline" size="sm">
              参考答案 <span className="bui-mono ml-1 font-semibold">{displayAnswerStr}</span>
              {isShuffled && (
                <span className="bui-mono ml-1 font-normal text-zinc-500 dark:text-zinc-400">
                  （原题 {question.answerStr}）
                </span>
              )}
            </Badge>
            <span className="text-zinc-500 dark:text-zinc-400">
              已选{' '}
              <span className="bui-mono font-semibold text-zinc-900 dark:text-zinc-100">
                {formatSelectedDisplay(graded.selected)}
              </span>
            </span>
          </div>
        </div>
      }
      action={
        relevantPoints.length > 0 || onJumpToNote || actionExtra || (canMarkMastered && onMarkMastered) ? (
          <>
            {canMarkMastered && onMarkMastered && (
              <Button
                variant="outline"
                size="xs"
                onClick={onMarkMastered}
                className="gap-1 border-emerald-300/90 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-500/40 dark:text-emerald-300 dark:hover:bg-emerald-950/40"
              >
                <CheckCircle2 aria-hidden="true" className="size-3.5" />
                <span>一键标为已掌握</span>
              </Button>
            )}
            {relevantPoints.length > 0 && (
              <Button
                variant="outline"
                size="xs"
                aria-expanded={showNoteDrawer}
                onClick={() => setShowNoteDrawer((v) => !v)}
                className="gap-1.5"
              >
                <BookOpen aria-hidden="true" className="size-3.5" />
                <span>{showNoteDrawer ? '收起对应背诵点' : '展开对应背诵点'}</span>
                {showNoteDrawer ? (
                  <ChevronUp aria-hidden="true" className="size-3.5" />
                ) : (
                  <ChevronDown aria-hidden="true" className="size-3.5" />
                )}
              </Button>
            )}
            {onJumpToNote && (
              <Button
                variant="secondary"
                size="xs"
                onClick={() => onJumpToNote(question.sectionId, targetPointId)}
                className="gap-1"
              >
                <span>跳转原节背诵</span>
                <ArrowUpRight aria-hidden="true" className="size-3.5" />
              </Button>
            )}
            {actionExtra}
          </>
        ) : undefined
      }
    >
      <div className="mt-2 space-y-2 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300">
        {/* Multiple-choice distractor / missed option breakdown */}
        {multiResult && !multiResult.isCorrect && (
          <div className="space-y-1 border-t border-zinc-200/70 pt-2 dark:border-zinc-800/80">
            {multiResult.missingKeys.length > 0 && (
              <p>
                <span className="font-semibold text-orange-700 dark:text-orange-300">
                  漏选应选：
                </span>
                {formatOptionList(multiResult.missingKeys)}
              </p>
            )}
            {multiResult.wrongKeys.length > 0 && (
              <p>
                <span className="font-semibold text-rose-700 dark:text-rose-300">误选排除：</span>
                {formatOptionList(multiResult.wrongKeys)}
              </p>
            )}
          </div>
        )}

        {question.explanation && (
          <div className="rounded-lg border border-zinc-200/80 bg-white/80 px-2.5 py-2 sm:rounded-xl sm:px-3.5 sm:py-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/60">
            <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              <div className="flex items-center gap-1.5">
                <Lightbulb aria-hidden="true" className="size-3.5 text-amber-500" />
                <span>题目解析</span>
              </div>
              {isShuffled && (
                <span className="text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
                  解析字母对应原题「原X」
                </span>
              )}
            </div>
            <p className="text-[13px] leading-6 text-zinc-700 dark:text-zinc-300">
              {question.explanation}
            </p>
          </div>
        )}

        {question.textbookQuote && (
          <TextbookQuoteBox
            textbookQuote={question.textbookQuote}
            options={question.options}
            answer={question.answer}
            shuffledView={shuffledView}
            isJudge={isJudge}
          />
        )}

        {question.answerNote && (
          <div className="flex items-start gap-1.5">
            <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-zinc-500" />
            <span>{question.answerNote}</span>
          </div>
        )}

        {graded.removedFromWrongBook && (
          <p className="font-semibold text-emerald-700 dark:text-emerald-300">
            跨时段巩固通过，本题已转入「已掌握（历史错题）」，随时可回看复盘。
          </p>
        )}

        {graded.awaitingSpacedConfirm && (
          <p className="font-medium text-amber-700 dark:text-amber-300">
            短期已记住！为避免瞬时印象，{graded.spacedRemainingMin ?? 30} 分钟后再答对 1
            次将自动转入「已掌握」（也可在错题本手动标记）。
          </p>
        )}

        {(telemetryStat || onVoteQuestion) && (
          <div className="rounded-lg border border-zinc-200/80 bg-zinc-50/75 px-2.5 py-2 sm:rounded-xl sm:px-3 dark:border-zinc-800/80 dark:bg-zinc-900/45">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-zinc-600 tabular-nums dark:text-zinc-400">
                {telemetryStat ? (
                  <>
                    <BarChart3
                      aria-hidden="true"
                      className="size-3.5 shrink-0 text-zinc-400 dark:text-zinc-500"
                    />
                    <Badge
                      variant={
                        telemetryStat.accuracy < 45
                          ? 'danger'
                          : telemetryStat.accuracy < 65
                            ? 'warning'
                            : telemetryStat.accuracy < 82
                              ? 'subtle'
                              : 'success'
                      }
                      size="sm"
                    >
                      全站 {telemetryStat.accuracy}%
                    </Badge>
                    <span>{telemetryStat.n}人首答</span>
                    {telemetryStat.avgSec > 0 && <span>· 均{telemetryStat.avgSec}s</span>}
                    {telemetryStat.topTrap &&
                      (() => {
                        const rawTrapKey = telemetryStat.topTrap.key;
                        const dispTrapKey = isJudge
                          ? rawTrapKey === 'T'
                            ? '对'
                            : '错'
                          : (shuffledView?.canonicalToDisplay[rawTrapKey] ?? rawTrapKey);
                        const trapLabel =
                          isShuffled && dispTrapKey !== rawTrapKey
                            ? `${dispTrapKey}(原${rawTrapKey})`
                            : dispTrapKey;
                        return (
                          <span className="font-medium text-amber-700 dark:text-amber-300">
                            · {telemetryStat.topTrap.kind === 'missed' ? '易漏' : '易误'}{' '}
                            {trapLabel} ({telemetryStat.topTrap.pct}%)
                          </span>
                        );
                      })()}
                    {telemetryStat.valueTier === 'gem' && (
                      <Badge
                        variant="success"
                        size="sm"
                        title={
                          telemetryStat.valueReason
                            ? VALUE_REASON_LABELS[telemetryStat.valueReason]
                            : undefined
                        }
                        className="gap-0.5"
                      >
                        <Sparkles aria-hidden="true" className="size-2.5" />
                        <span>好题 {telemetryStat.valueScore}分</span>
                      </Badge>
                    )}
                    {telemetryStat.valueTier === 'low' && (
                      <Badge
                        variant="warning"
                        size="sm"
                        title={
                          telemetryStat.valueReason
                            ? VALUE_REASON_LABELS[telemetryStat.valueReason]
                            : undefined
                        }
                      >
                        低价值 {telemetryStat.valueScore}分
                      </Badge>
                    )}
                    <button
                      type="button"
                      aria-expanded={showDistDrawer}
                      onClick={() => setShowDistDrawer((v) => !v)}
                      className={cn(
                        'inline-flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-zinc-600 transition-colors hover:bg-zinc-200/70 hover:text-zinc-950 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                        FOCUS_RING,
                      )}
                    >
                      <span>{showDistDrawer ? '收起分布' : '选项分布'}</span>
                      {showDistDrawer ? (
                        <ChevronUp aria-hidden="true" className="size-3" />
                      ) : (
                        <ChevronDown aria-hidden="true" className="size-3" />
                      )}
                    </button>
                  </>
                ) : (
                  <span className="text-zinc-500 dark:text-zinc-400">
                    {telemetryEnabled ? '题目质量评价' : '题目评价（本地保存）'}
                  </span>
                )}
              </div>

              {onVoteQuestion && (
                <div className="flex shrink-0 items-center gap-1.5">
                  {(telemetryStat?.gemCount ?? 0) + (telemetryStat?.trashCount ?? 0) >= 3 && (
                    <span className="hidden text-[10px] text-zinc-400 tabular-nums sm:inline dark:text-zinc-500">
                      {telemetryStat?.gemCount ?? 0}赞 / {telemetryStat?.trashCount ?? 0}踩
                    </span>
                  )}
                  <button
                    type="button"
                    aria-pressed={userVote === 'gem'}
                    title="标记为绝世好题"
                    onClick={() =>
                      onVoteQuestion(question.id, userVote === 'gem' ? 'none' : 'gem', graded)
                    }
                    className={cn(
                      'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors duration-150',
                      userVote === 'gem'
                        ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-zinc-950'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-emerald-700 dark:hover:text-emerald-300',
                      FOCUS_RING,
                    )}
                  >
                    <ThumbsUp aria-hidden="true" className="size-3" />
                    <span>好题</span>
                  </button>
                  <button
                    type="button"
                    aria-pressed={userVote === 'trash'}
                    title="标记为低质/垃圾题"
                    onClick={() =>
                      onVoteQuestion(question.id, userVote === 'trash' ? 'none' : 'trash', graded)
                    }
                    className={cn(
                      'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-medium transition-colors duration-150',
                      userVote === 'trash'
                        ? 'border-rose-600 bg-rose-600 text-white dark:border-rose-500 dark:bg-rose-500 dark:text-white'
                        : 'border-zinc-200 bg-white text-zinc-600 hover:border-rose-300 hover:text-rose-700 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-rose-700 dark:hover:text-rose-300',
                      FOCUS_RING,
                    )}
                  >
                    <ThumbsDown aria-hidden="true" className="size-3" />
                    <span>垃圾</span>
                  </button>
                </div>
              )}
            </div>

            {telemetryStat && showDistDrawer && (
              <div className="mt-2.5 grid grid-cols-2 gap-x-4 gap-y-1.5 border-t border-zinc-200/70 pt-2 sm:grid-cols-4 dark:border-zinc-800/80">
                {activeOptions.map((opt) => {
                  const pct = telemetryStat.optionDist[opt.canonicalKey] ?? 0;
                  const isAnsOpt = question.answer.includes(opt.canonicalKey);
                  const optLabel = isJudge
                    ? opt.canonicalKey === 'T'
                      ? '对'
                      : '错'
                    : opt.displayKey;
                  const showOrig = isShuffled && opt.displayKey !== opt.canonicalKey;
                  return (
                    <div key={opt.canonicalKey} className="space-y-0.5 text-[11px] tabular-nums">
                      <div className="flex items-center justify-between text-zinc-600 dark:text-zinc-400">
                        <span
                          className={cn(
                            'inline-flex items-center gap-1',
                            isAnsOpt && 'font-semibold text-emerald-700 dark:text-emerald-400',
                          )}
                        >
                          <span>{optLabel}</span>
                          {showOrig && (
                            <span className="bui-mono text-[10px] font-normal text-zinc-400 dark:text-zinc-500">
                              原{opt.canonicalKey}
                            </span>
                          )}
                        </span>
                        <span>{pct}%</span>
                      </div>
                      <div className="h-1 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                        <div
                          className={
                            isAnsOpt
                              ? 'h-full rounded-full bg-emerald-500 dark:bg-emerald-400'
                              : 'h-full rounded-full bg-zinc-400 dark:bg-zinc-600'
                          }
                          style={{ width: `${Math.min(100, pct)}%` }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {showNoteDrawer && relevantPoints.length > 0 && (
          <div className="bui-enter space-y-2.5 rounded-lg border border-zinc-200 bg-white p-2.5 text-zinc-800 sm:rounded-xl sm:p-3.5 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
            {relevantPoints.map((pt) => (
              <div key={pt.id}>
                <div className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                  {pt.heading}
                </div>
                <p className="mt-1 text-xs leading-6 text-zinc-600 dark:text-zinc-400">
                  {parseClozeSegments(pt.id, pt.content).map((seg) =>
                    seg.type === 'text' ? (
                      <React.Fragment key={seg.key}>{seg.value}</React.Fragment>
                    ) : (
                      <span
                        key={seg.key}
                        className="bui-kw-highlight mx-0.5 inline"
                      >
                        {seg.value}
                      </span>
                    ),
                  )}
                </p>
              </div>
            ))}
            {sectionNote?.mnemonics && sectionNote.mnemonics.length > 0 && (
              <div className="border-l-2 border-zinc-300 pl-2.5 text-[11px] text-zinc-600 dark:border-zinc-700 dark:text-zinc-400">
                速记：{sectionNote.mnemonics[0]}
              </div>
            )}
          </div>
        )}
        {footerSlot && <div className="pt-1">{footerSlot}</div>}
      </div>
    </InlineAlert>
  );
};
