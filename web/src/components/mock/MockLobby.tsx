import { Play } from 'lucide-react';
import React from 'react';
import { enterStyle } from '../../lib/motion';
import type { MockExamRecord } from '../../types';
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
  priorityMode: boolean;
  prioritySummary: MockPriorityPoolSummary;
  canExpandToAllDedup: boolean;
  examHistory: MockExamRecord[];
  onChangeSource: (src: MockExamSource) => void;
  onTogglePriorityMode: (enabled: boolean) => void;
  onStartExam: () => void;
  onOpenHistory: (rec: MockExamRecord) => void;
}

export const MockLobby: React.FC<MockLobbyProps> = ({
  examSource,
  sourceOptions,
  priorityMode,
  prioritySummary,
  canExpandToAllDedup,
  examHistory,
  onChangeSource,
  onTogglePriorityMode,
  onStartExam,
  onOpenHistory,
}) => {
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
              50 + 10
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
              100 分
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

        {priorityMode && !prioritySummary.canBuildFullPriorityExam && (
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
        )}

        <div className="mt-7">
          <Button size="lg" onClick={onStartExam} className="rounded-full px-8 shadow-xs">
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
