import { CheckCircle2, Flag, Play, RotateCcw, Timer, XCircle } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { enterStyle } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { MockExamRecord, Question } from '../../types';
import { SINGLE_PACE_LIMIT_SECONDS } from '../../utils/examGenerator';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  EmptyState,
  FloatingButtonGroup,
  ProgressRing,
  RollingNumber,
  StatusPill,
} from '../bui';
import { TextbookQuoteBox } from '../TextbookQuoteBox';
import { formatCountdown } from './mockConstants';

type ReviewFilter = 'all' | 'wrong' | 'unanswered' | 'multiple' | 'flagged';

interface MockReportViewProps {
  report: MockExamRecord;
  reportQuestions: Question[];
  singlePoints?: number;
  multiplePoints?: number;
  onBackToLobby: () => void;
  onRestartExam: () => void;
  onRedrillWrong?: (wrongQuestions: Question[]) => void;
}

export const MockReportView: React.FC<MockReportViewProps> = ({
  report,
  reportQuestions,
  singlePoints = 1.5,
  multiplePoints = 2.5,
  onBackToLobby,
  onRestartExam,
  onRedrillWrong,
}) => {
  const [reviewFilter, setReviewFilter] = useState<ReviewFilter>(() =>
    report.items.some((i) => i.userAnswer.length > 0 && !i.isCorrect) ? 'wrong' : 'all',
  );

  const itemById = useMemo(
    () => new Map(report.items.map((it) => [it.questionId, it])),
    [report.items],
  );

  const filteredReview = useMemo(
    () =>
      reportQuestions.filter((q) => {
        const it = itemById.get(q.id);
        if (!it) return false;
        if (reviewFilter === 'wrong') return it.userAnswer.length > 0 && !it.isCorrect;
        if (reviewFilter === 'unanswered') return it.userAnswer.length === 0;
        if (reviewFilter === 'multiple') return q.type === 'multiple';
        if (reviewFilter === 'flagged') return it.flagged;
        return true;
      }),
    [reportQuestions, itemById, reviewFilter],
  );

  const answeredWrongCount = report.items.filter(
    (i) => i.userAnswer.length > 0 && !i.isCorrect,
  ).length;
  const wrongQuestions = useMemo(
    () =>
      reportQuestions.filter((q) => {
        const it = itemById.get(q.id);
        return Boolean(it && it.userAnswer.length > 0 && !it.isCorrect);
      }),
    [reportQuestions, itemById],
  );
  const unansweredCount = report.items.filter((i) => i.userAnswer.length === 0).length;
  const flaggedCount = report.items.filter((i) => i.flagged).length;
  const multipleCount = reportQuestions.filter((q) => q.type === 'multiple').length;
  const totalQuestions = Math.max(reportQuestions.length, report.items.length, 1);

  const maxScore = report.maxScore > 0 ? report.maxScore : 100;
  const scoreRatioPct = Math.round((report.score / maxScore) * 100);
  const scoreTone = scoreRatioPct >= 80 ? 'success' : scoreRatioPct >= 60 ? 'warning' : 'danger';
  const scoreLabel = scoreRatioPct >= 80 ? '成绩优秀' : scoreRatioPct >= 60 ? '达到及格' : '仍需巩固';
  const paceFast = report.avgTimePerQuestionSec <= SINGLE_PACE_LIMIT_SECONDS;

  // Segmented breakdown inspired by kokonutui/metric-card.tsx
  const breakdownSegments = [
    {
      key: 'single-ok',
      label: '单选正确',
      count: report.singleCorrect,
      points: `${(report.singleCorrect * singlePoints).toFixed(1)} 分`,
      swatch: 'bg-emerald-600 dark:bg-emerald-400',
    },
    {
      key: 'multi-ok',
      label: '多选正确',
      count: report.multipleCorrect,
      points: `${(report.multipleCorrect * multiplePoints).toFixed(1)} 分`,
      swatch: 'bg-zinc-900 dark:bg-zinc-100',
    },
    {
      key: 'wrong',
      label: '答错',
      count: answeredWrongCount,
      points: '',
      swatch: 'bg-rose-500 dark:bg-rose-400',
    },
    ...(unansweredCount > 0
      ? [
          {
            key: 'unanswered',
            label: '未作答',
            count: unansweredCount,
            points: '',
            swatch: 'bg-zinc-300 dark:bg-zinc-700',
          },
        ]
      : []),
  ];

  const filterItems = [
    {
      id: 'wrong',
      title: '错题',
      badge: answeredWrongCount || undefined,
      badgeTone: 'danger' as const,
    },
    ...(unansweredCount > 0 ? [{ id: 'unanswered', title: '未答', badge: unansweredCount }] : []),
    { id: 'all', title: '全部', badge: reportQuestions.length },
    { id: 'multiple', title: '多选', badge: multipleCount },
    { id: 'flagged', title: '疑难', badge: flaggedCount || undefined },
  ];

  return (
    <div className="mx-auto max-w-6xl space-y-4 px-2 py-4 sm:space-y-5 sm:px-5 sm:py-6">
      {/* Score & Breakdown Summary Card */}
      <Card radius="2xl" className="bui-enter p-3.5 sm:p-6" style={enterStyle(0)}>
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex items-center gap-4">
            <ProgressRing size={76} strokeWidth={6} percent={scoreRatioPct} tone={scoreTone}>
              <RollingNumber
                value={report.score}
                className="text-lg font-semibold text-zinc-950 dark:text-zinc-50"
              />
            </ProgressRing>

            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                  模考得分：
                  <RollingNumber value={report.score} className="mx-0.5" />分
                </h2>
                <StatusPill tone={scoreTone} dot>
                  {scoreLabel}
                </StatusPill>
                <Badge variant="outline" size="sm">
                  {report.sourceLabel}
                </Badge>
              </div>

              <div className="mt-1.5 flex flex-wrap items-center gap-2 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                <span>
                  单选 {report.singleCorrect}/{report.singleTotal}
                </span>
                <span aria-hidden="true">·</span>
                <span>
                  多选 {report.multipleCorrect}/{report.multipleTotal}
                </span>
                <span aria-hidden="true">·</span>
                <span>用时 {formatCountdown(report.durationUsedSec)}</span>
                <span aria-hidden="true">·</span>
                <span
                  className={cn(
                    'inline-flex items-center gap-1 font-medium',
                    paceFast
                      ? 'text-emerald-600 dark:text-emerald-400'
                      : 'text-rose-600 dark:text-rose-400',
                  )}
                >
                  <Timer aria-hidden="true" className="size-3" />
                  均题 {report.avgTimePerQuestionSec}s
                </span>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {wrongQuestions.length > 0 && onRedrillWrong && (
              <Button
                variant="secondary"
                size="sm"
                onClick={() => onRedrillWrong(wrongQuestions)}
              >
                <Play aria-hidden="true" className="size-3.5 fill-current" />
                <span>重刷本卷错题 ({wrongQuestions.length})</span>
              </Button>
            )}
            <Button variant="outline" size="sm" onClick={onBackToLobby}>
              返回大厅
            </Button>
            <Button variant="default" size="sm" onClick={onRestartExam}>
              <RotateCcw aria-hidden="true" className="size-3.5" />
              <span>再来一套</span>
            </Button>
          </div>
        </div>

        {/* Segmented Score Breakdown Bar (inspired by metric-card.tsx) */}
        <div className="mt-5 border-t border-zinc-200 pt-5 dark:border-zinc-800">
          <div className="mb-2 flex items-center justify-between text-xs">
            <span className="font-medium text-zinc-700 dark:text-zinc-300">试卷题型构成</span>
            <span className="text-zinc-500 tabular-nums dark:text-zinc-400">
              共 {totalQuestions} 题 · 满分 {maxScore} 分
            </span>
          </div>

          <div aria-hidden="true" className="flex h-2 gap-0.5 overflow-hidden rounded-full">
            {breakdownSegments.map((seg) =>
              seg.count > 0 ? (
                <span
                  key={seg.key}
                  className={cn(
                    'min-w-1 rounded-full transition-[flex-grow] duration-300 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                    seg.swatch,
                  )}
                  style={{ flexGrow: seg.count }}
                />
              ) : null,
            )}
          </div>

          <ul
            className={cn(
              'mt-3 grid gap-2',
              unansweredCount > 0 ? 'sm:grid-cols-4' : 'sm:grid-cols-3',
            )}
          >
            {breakdownSegments.map((seg) => {
              const share = Math.round((seg.count / totalQuestions) * 100);
              return (
                <li
                  key={seg.key}
                  className="flex items-center gap-2 rounded-xl border border-zinc-200 bg-zinc-50/70 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-900/50"
                >
                  <span
                    aria-hidden="true"
                    className={cn('size-2 shrink-0 rounded-full', seg.swatch)}
                  />
                  <span className="min-w-0 flex-1 truncate text-zinc-600 dark:text-zinc-300">
                    {seg.label}
                  </span>
                  <span className="font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                    {seg.count} 题
                  </span>
                  <span className="text-zinc-400 tabular-nums dark:text-zinc-500">{share}%</span>
                </li>
              );
            })}
          </ul>
        </div>

        {/* Chapter Error Distribution */}
        <div className="mt-5 space-y-2.5 border-t border-zinc-200 pt-5 dark:border-zinc-800">
          <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">错题章节分布</div>
          <div className="space-y-2">
            {report.chapterStats.map((st) => {
              const wrongPct = st.total > 0 ? Math.round((st.wrong / st.total) * 100) : 0;
              const chUnanswered = st.unanswered ?? 0;
              return (
                <div
                  key={st.chapterId}
                  className="grid grid-cols-[72px_minmax(0,1fr)_auto] items-center gap-3 text-xs"
                >
                  <span className="truncate font-medium text-zinc-700 dark:text-zinc-300">
                    {st.chapterTitle}
                  </span>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-900">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all duration-500 ease-[cubic-bezier(0.23,1,0.32,1)] motion-reduce:transition-none',
                        st.wrong > 0
                          ? 'bg-rose-500 dark:bg-rose-400'
                          : chUnanswered > 0
                            ? 'bg-zinc-300 dark:bg-zinc-700'
                            : 'bg-emerald-500 dark:bg-emerald-400',
                      )}
                      style={{
                        width: `${st.wrong > 0 ? wrongPct : chUnanswered > 0 ? Math.round((chUnanswered / st.total) * 100) : 100}%`,
                      }}
                    />
                  </div>
                  <span className="text-right text-[11px] whitespace-nowrap text-zinc-500 tabular-nums dark:text-zinc-400">
                    错 {st.wrong}/{st.total}
                    {chUnanswered > 0 ? ` · 未答 ${chUnanswered}` : ''}
                  </span>
                </div>
              );
            })}
          </div>
        </div>
      </Card>

      {/* Per-Question Review Card */}
      <Card radius="2xl" className="bui-enter" style={enterStyle(1)}>
        <CardHeader className="flex-row flex-wrap items-center justify-between gap-3 space-y-0 pb-4">
          <CardTitle className="text-sm">逐题复盘</CardTitle>
          <FloatingButtonGroup
            items={filterItems}
            value={reviewFilter}
            onChange={(id) => setReviewFilter(id as ReviewFilter)}
            label="复盘题目筛选"
            tablistClassName="flex-wrap gap-0.5"
          />
        </CardHeader>

        <CardContent className="px-2.5 pb-3.5 sm:px-5 sm:pb-5">
          {filteredReview.length === 0 ? (
            <EmptyState
              icon={CheckCircle2}
              title="该筛选条件下暂无题目"
              description={
                reviewFilter === 'wrong'
                  ? unansweredCount > 0
                    ? '本次已作答题目全部正确，未作答题目不计入错题。'
                    : '本次模考全部答对，表现非常出色。'
                  : '尝试切换其他筛选标签查看答题详情。'
              }
              className="border-dashed bg-zinc-50/50 py-10 dark:bg-zinc-900/30"
            />
          ) : (
            <div className="space-y-3">
              {filteredReview.map((q) => {
                const it = itemById.get(q.id)!;
                const isUnanswered = it.userAnswer.length === 0;
                const origIdx = reportQuestions.findIndex((x) => x.id === q.id) + 1;
                return (
                  <div
                    key={q.id}
                    className="rounded-xl border border-zinc-200 bg-zinc-50/50 p-2.5 sm:p-4 dark:border-zinc-800 dark:bg-zinc-900/40"
                  >
                    <div className="mb-2 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="flex flex-wrap items-center gap-2">
                        {it.isCorrect ? (
                          <Badge variant="success" size="sm">
                            <CheckCircle2 aria-hidden="true" className="size-3" />
                            <span>正确</span>
                          </Badge>
                        ) : isUnanswered ? (
                          <Badge variant="subtle" size="sm">
                            <span>未作答 · 不计入错题</span>
                          </Badge>
                        ) : (
                          <Badge variant="danger" size="sm">
                            <XCircle aria-hidden="true" className="size-3" />
                            <span>错误</span>
                          </Badge>
                        )}
                        <span className="font-medium text-zinc-900 tabular-nums dark:text-zinc-100">
                          第 {origIdx} 题
                        </span>
                        <Badge variant="outline" size="sm">
                          {q.chapterTitle}
                        </Badge>
                        {it.flagged && (
                          <Badge variant="warning" size="sm">
                            <Flag aria-hidden="true" className="size-2.5 fill-current" />
                            <span>疑难</span>
                          </Badge>
                        )}
                      </div>

                      <div className="flex items-center gap-2 text-xs text-zinc-500 tabular-nums dark:text-zinc-400">
                        <span>你的选择：{it.userAnswer.join('') || '未答'}</span>
                        <span aria-hidden="true">·</span>
                        <span>
                          参考答案{' '}
                          <strong className="font-semibold text-emerald-600 dark:text-emerald-400">
                            {q.answerStr}
                          </strong>
                        </span>
                      </div>
                    </div>

                    <p className="text-sm leading-relaxed font-medium text-zinc-950 dark:text-zinc-50">
                      {q.stem}
                    </p>

                    {!it.isCorrect && !isUnanswered && q.type !== 'judge' && q.options.length > 0 && (
                      <p className="mt-1.5 text-xs text-rose-700 dark:text-rose-300">
                        <span className="font-semibold">你的选择：</span>
                        {q.options
                          .filter((o) => it.userAnswer.includes(o.key))
                          .map((o) => `${o.key}.${o.text}`)
                          .join('；')}
                      </p>
                    )}

                    {q.type !== 'judge' && q.options.length > 0 && (
                      <p className="mt-1.5 text-xs text-emerald-700 dark:text-emerald-300">
                        <span className="font-semibold">正确项：</span>
                        {q.options
                          .filter((o) => q.answer.includes(o.key))
                          .map((o) => `${o.key}.${o.text}`)
                          .join('；')}
                      </p>
                    )}

                    {q.explanation && (
                      <div className="mt-2 rounded-lg border border-zinc-200/80 bg-white/80 px-2.5 py-2 text-xs leading-relaxed text-zinc-700 sm:mt-2.5 sm:px-3 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300">
                        <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                          题目解析：
                        </span>
                        {q.explanation}
                      </div>
                    )}

                    {q.textbookQuote && (
                      <TextbookQuoteBox
                        textbookQuote={q.textbookQuote}
                        options={q.options}
                        answer={q.answer}
                        isJudge={q.type === 'judge'}
                        compact
                        className="mt-2"
                      />
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
};
