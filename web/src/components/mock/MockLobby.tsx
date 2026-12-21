import { Check, EyeOff, Play } from 'lucide-react';
import React from 'react';
import { enterStyle } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { ChapterMeta, MockExamRecord } from '../../types';
import type { MockExamSource, MockPriorityPoolSummary } from '../../utils/examGenerator';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  InlineAlert,
  SmoothTabs,
  StatusPill,
  SwitchPill,
} from '../bui';
import { type MockSourceOption, formatCountdown } from './mockConstants';

interface MockLobbyProps {
  examSource: MockExamSource;
  sourceOptions: MockSourceOption[];
  chapters: ChapterMeta[];
  excludedChapterIds: readonly string[];
  targetSingle: number;
  targetMultiple: number;
  effectiveSingle: number;
  effectiveMultiple: number;
  effectiveMaxScore: number;
  priorityMode: boolean;
  prioritySummary: MockPriorityPoolSummary;
  canExpandToAllDedup: boolean;
  canExpandScopePool?: boolean;
  examHistory: MockExamRecord[];
  onChangeSource: (src: MockExamSource) => void;
  onTogglePriorityMode: (enabled: boolean) => void;
  onToggleExcludeChapter?: (chapterId: string) => void;
  onResetExcludedChapters?: () => void;
  onStartExam: () => void;
  onOpenHistory: (rec: MockExamRecord) => void;
}

export const MockLobby: React.FC<MockLobbyProps> = ({
  examSource,
  sourceOptions,
  chapters,
  excludedChapterIds,
  targetSingle,
  targetMultiple,
  effectiveSingle,
  effectiveMultiple,
  effectiveMaxScore,
  priorityMode,
  prioritySummary,
  canExpandToAllDedup,
  canExpandScopePool = false,
  examHistory,
  onChangeSource,
  onTogglePriorityMode,
  onToggleExcludeChapter,
  onResetExcludedChapters,
  onStartExam,
  onOpenHistory,
}) => {
  const excludedSet = new Set(excludedChapterIds);
  const excludedCount = chapters.filter((ch) => excludedSet.has(ch.id)).length;
  const hasNoQuestions = effectiveSingle + effectiveMultiple === 0;
  const isReducedPaper =
    !hasNoQuestions && (effectiveSingle < targetSingle || effectiveMultiple < targetMultiple);
  const sourceItems = sourceOptions.map((opt) => ({
    id: opt.id,
    title: opt.label,
    badge: opt.badge,
  }));

  const currentSourceLabel =
    sourceOptions.find((opt) => opt.id === examSource)?.label ?? examSource;
  const shortfallParts: string[] = [];
  if (prioritySummary.singleShortfall > 0) {
    shortfallParts.push(`单选缺 ${prioritySummary.singleShortfall} 题`);
  }
  if (prioritySummary.multipleShortfall > 0) {
    shortfallParts.push(`多选缺 ${prioritySummary.multipleShortfall} 题`);
  }

  return (
    <div className="mx-auto max-w-2xl space-y-5 px-3 py-6 sm:px-6 sm:py-10">
      <Card radius="3xl" className="bui-enter p-6 text-center sm:p-8" style={enterStyle(0)}>
        <div className="flex justify-center">
          <StatusPill tone="neutral" dot>
            全真机考仿真 · 30 分钟
          </StatusPill>
        </div>

        <h2 className="mt-4 text-2xl font-semibold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
          三十分钟 · 全真模考
        </h2>
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          按章节题量分层抽卷 · 仿真考场计时 · 交卷自动同步错题本
        </p>

        {/* 3 Monochrome Stat Columns */}
        <div className="mx-auto mt-6 grid max-w-lg grid-cols-3 divide-x divide-zinc-200 rounded-2xl border border-zinc-200 bg-zinc-50/70 py-3.5 dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/50">
          <div>
            <div className="text-lg font-semibold tracking-tight text-zinc-950 tabular-nums dark:text-zinc-50">
              {effectiveSingle} + {effectiveMultiple}
            </div>
            <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">单选 · 多选</div>
          </div>
          <div>
            <div className="text-lg font-semibold tracking-tight text-zinc-950 tabular-nums dark:text-zinc-50">
              30:00
            </div>
            <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">考场倒计时</div>
          </div>
          <div>
            <div className="text-lg font-semibold tracking-tight text-zinc-950 tabular-nums dark:text-zinc-50">
              {effectiveMaxScore} 分
            </div>
            <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">满分标准</div>
          </div>
        </div>

        <div className="mt-6 flex justify-center">
          <SmoothTabs
            items={sourceItems}
            value={examSource}
            onChange={(id) => onChangeSource(id as MockExamSource)}
            label="模考抽卷来源"
            tablistClassName="flex-wrap justify-center gap-0.5"
            tabClassName="px-2.5 py-1.5 text-xs sm:px-3.5 sm:text-[13px]"
          />
        </div>

        <div className="mx-auto mt-4 max-w-lg rounded-2xl border border-zinc-200 bg-zinc-50/70 px-4 py-3 text-left dark:border-zinc-800 dark:bg-zinc-900/50">
          <div className="flex items-center justify-between gap-3">
            <label
              htmlFor="mock-priority-switch"
              className="flex min-w-0 cursor-pointer flex-wrap items-center gap-1.5 select-none"
            >
              <span className="text-sm font-medium text-zinc-950 dark:text-zinc-50">
                新题 / 错题优先
              </span>
              <Badge variant="subtle" size="sm">
                智能防重复
              </Badge>
            </label>
            <SwitchPill
              id="mock-priority-switch"
              size="sm"
              checked={priorityMode}
              onCheckedChange={onTogglePriorityMode}
            />
          </div>
          <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500 tabular-nums dark:text-zinc-400">
            {priorityMode
              ? `当前题源余量：未做 ${prioritySummary.unseenSingle} 单 / ${prioritySummary.unseenMultiple} 多 · 待攻克错题 ${prioritySummary.wrongSingle} 单 / ${prioritySummary.wrongMultiple} 多`
              : '已切为纯随机分层抽卷，不避开历史已做题（适合考前无偏估分）。'}
          </p>
        </div>

        {/* Exam Chapter Scope Selector */}
        {onToggleExcludeChapter && chapters.length > 0 && (
          <div className="mx-auto mt-4 max-w-lg rounded-2xl border border-zinc-200 bg-zinc-50/70 px-4 py-3 text-left dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium text-zinc-950 dark:text-zinc-50">
                  考试范围
                </span>
                <Badge variant={excludedCount > 0 ? 'warning' : 'subtle'} size="sm">
                  {excludedCount > 0 ? `已屏蔽 ${excludedCount} 章` : `全部 ${chapters.length} 章`}
                </Badge>
              </div>
              {excludedCount > 0 && onResetExcludedChapters && (
                <button
                  type="button"
                  onClick={onResetExcludedChapters}
                  className="cursor-pointer text-[11px] font-medium text-zinc-600 underline-offset-2 hover:text-zinc-950 hover:underline dark:text-zinc-400 dark:hover:text-zinc-100"
                >
                  恢复全选
                </button>
              )}
            </div>
            <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              点击可屏蔽不考章节，屏蔽后组卷、智能快刷与错题角标将自动跳过。
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {chapters.map((ch) => {
                const isExcluded = excludedSet.has(ch.id);
                const label = ch.index === 0 ? '导论' : ch.title;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    aria-pressed={!isExcluded}
                    title={ch.subtitle ? `${ch.title} ${ch.subtitle}` : ch.title}
                    onClick={() => onToggleExcludeChapter(ch.id)}
                    className={cn(
                      'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors',
                      isExcluded
                        ? 'border-zinc-200 bg-white/50 text-zinc-400 line-through hover:border-zinc-300 hover:text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-500 dark:hover:text-zinc-300'
                        : 'border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200',
                    )}
                  >
                    {isExcluded ? (
                      <EyeOff aria-hidden="true" className="size-3 shrink-0" />
                    ) : (
                      <Check aria-hidden="true" className="size-3 shrink-0" />
                    )}
                    <span>{label}</span>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {hasNoQuestions ? (
          <InlineAlert
            tone="danger"
            className="mx-auto mt-3 max-w-lg text-left"
            title="当前考试范围内暂无可用题目"
            description="请至少保留一个包含单选或多选题的章节，或恢复全部章节后再开始模考。"
            action={
              onResetExcludedChapters && excludedCount > 0 ? (
                <Button variant="outline" size="xs" onClick={onResetExcludedChapters}>
                  恢复全部章节
                </Button>
              ) : undefined
            }
          />
        ) : isReducedPaper ? (
          <InlineAlert
            tone="info"
            className="mx-auto mt-3 max-w-lg text-left"
            title="已按当前考试范围自适应组卷"
            description={`当前范围共有 ${effectiveSingle} 道单选、${effectiveMultiple} 道多选，本次模考将按实际可用题量组卷（满分 ${effectiveMaxScore} 分）。`}
            action={
              canExpandScopePool ? (
                <Button variant="outline" size="xs" onClick={() => onChangeSource('all_dedup')}>
                  切换至「全库合并去重」获取更多题目
                </Button>
              ) : undefined
            }
          />
        ) : (
          priorityMode &&
          !prioritySummary.canBuildFullPriorityExam && (
            <InlineAlert
              tone="warning"
              className="mx-auto mt-3 max-w-lg text-left"
              title="当前新题与错题不足以组成一套完整新卷"
              description={`当前「${currentSourceLabel}」${shortfallParts.join('、')}，开考时将自动用最久未刷的熟题补足，并尽量避开上一套刚做过的题。`}
              action={
                canExpandToAllDedup ? (
                  <Button variant="outline" size="xs" onClick={() => onChangeSource('all_dedup')}>
                    切换至「全库合并去重」获取更多新题
                  </Button>
                ) : undefined
              }
            />
          )
        )}

        <div className="mt-7">
          <Button
            size="lg"
            disabled={hasNoQuestions}
            onClick={onStartExam}
            className="rounded-full px-8 shadow-xs"
          >
            <Play aria-hidden="true" className="size-4 fill-current" />
            <span>开始模拟考试</span>
          </Button>
        </div>
      </Card>

      {examHistory.length > 0 && (
        <Card radius="2xl" className="bui-enter" style={enterStyle(1)}>
          <CardHeader className="flex-row items-center justify-between space-y-0 pb-4">
            <CardTitle className="text-sm">历史模考记录</CardTitle>
            <Badge variant="subtle">{examHistory.length} 次</Badge>
          </CardHeader>
          <CardContent>
            <div className="divide-y divide-zinc-200 dark:divide-zinc-800">
              {examHistory.map((h) => {
                const scoreVariant =
                  h.score >= 80 ? 'success' : h.score >= 60 ? 'warning' : 'danger';
                return (
                  <div
                    key={h.id}
                    className="flex items-center justify-between gap-3 py-3 text-xs first:pt-1 last:pb-1"
                  >
                    <div className="flex min-w-0 flex-wrap items-center gap-2">
                      <Badge variant={scoreVariant} size="md">
                        {h.score} 分
                      </Badge>
                      <Badge variant="outline" size="sm">
                        {h.sourceLabel}
                      </Badge>
                      <span className="text-zinc-500 tabular-nums dark:text-zinc-400">
                        单选 {h.singleCorrect}/{h.singleTotal} · 多选 {h.multipleCorrect}/
                        {h.multipleTotal} · {formatCountdown(h.durationUsedSec)}
                      </span>
                    </div>
                    <Button
                      variant="ghost"
                      size="xs"
                      onClick={() => onOpenHistory(h)}
                      className="shrink-0"
                    >
                      查看复盘
                    </Button>
                  </div>
                );
              })}
            </div>
          </CardContent>
        </Card>
      )}
    </div>
  );
};
