import {
  Check,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Minus,
  Play,
  Plus,
  RotateCcw,
  SlidersHorizontal,
} from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { FOCUS_RING, enterStyle } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { ChapterMeta, MockExamRecord } from '../../types';
import {
  type MockExamSource,
  type MockPriorityPoolSummary,
  resolveExcludedSectionSet,
} from '../../utils/examGenerator';
import type { CustomMockSpec } from '../../utils/storage';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  FloatingButtonGroup,
  InlineAlert,
  StatusPill,
  SwitchPill,
} from '../bui';
import { type MockSourceOption, formatCountdown } from './mockConstants';

interface MockLobbyProps {
  examSource: MockExamSource;
  sourceOptions: MockSourceOption[];
  chapters: ChapterMeta[];
  excludedChapterIds: readonly string[];
  excludedSectionIds?: readonly string[];
  defaultSingle: number;
  defaultMultiple: number;
  defaultDurationMin: number;
  targetSingle: number;
  targetMultiple: number;
  durationMin: number;
  singlePoints: number;
  multiplePoints: number;
  isCustomSpec: boolean;
  effectiveSingle: number;
  effectiveMultiple: number;
  effectiveMaxScore: number;
  priorityMode: boolean;
  shuffleOptions?: boolean;
  prioritySummary: MockPriorityPoolSummary;
  canExpandToAllDedup: boolean;
  canExpandScopePool?: boolean;
  examHistory: MockExamRecord[];
  onChangeSource: (src: MockExamSource) => void;
  onTogglePriorityMode: (enabled: boolean) => void;
  onToggleShuffleOptions?: () => void;
  onChangeCustomSpec: (spec: CustomMockSpec) => void;
  onResetCustomSpec: () => void;
  onToggleExcludeChapter?: (chapterId: string) => void;
  onToggleExcludeSection?: (sectionId: string) => void;
  onResetExcludedChapters?: () => void;
  onStartExam: () => void;
  onOpenHistory: (rec: MockExamRecord) => void;
  pendingDraft?: {
    answeredCount: number;
    totalCount: number;
    remainingSec: number;
    sourceLabel: string;
  } | null;
  onResumeDraft?: () => void;
  onDiscardDraft?: () => void;
}

export const MockLobby: React.FC<MockLobbyProps> = ({
  examSource,
  sourceOptions,
  chapters,
  excludedChapterIds,
  excludedSectionIds,
  defaultSingle,
  defaultMultiple,
  defaultDurationMin,
  targetSingle,
  targetMultiple,
  durationMin,
  singlePoints,
  multiplePoints,
  isCustomSpec,
  effectiveSingle,
  effectiveMultiple,
  effectiveMaxScore,
  priorityMode,
  shuffleOptions = false,
  prioritySummary,
  canExpandToAllDedup,
  canExpandScopePool = false,
  examHistory,
  onChangeSource,
  onTogglePriorityMode,
  onToggleShuffleOptions,
  onChangeCustomSpec,
  onResetCustomSpec,
  onToggleExcludeChapter,
  onToggleExcludeSection,
  onResetExcludedChapters,
  onStartExam,
  onOpenHistory,
  pendingDraft,
  onResumeDraft,
  onDiscardDraft,
}) => {
  const [sectionPickerOpen, setSectionPickerOpen] = useState(false);
  const [customizerOpen, setCustomizerOpen] = useState(false);
  const excludedSectionSet = useMemo(
    () => resolveExcludedSectionSet(chapters, excludedChapterIds, excludedSectionIds),
    [chapters, excludedChapterIds, excludedSectionIds],
  );
  const excludedSectionCount = excludedSectionSet.size;
  const zeroTargetSpec = targetSingle + targetMultiple === 0;
  const hasNoQuestions = effectiveSingle + effectiveMultiple === 0;
  const isReducedPaper =
    !hasNoQuestions && (effectiveSingle < targetSingle || effectiveMultiple < targetMultiple);
  const sourceItems = sourceOptions.map((opt) => ({
    id: opt.id,
    title: opt.label,
    badge: opt.badge,
  }));

  const presets = useMemo(() => {
    const list: Array<{ label: string; spec: CustomMockSpec }> = [
      {
        label: `考纲默认 (${defaultSingle}单+${defaultMultiple}多)`,
        spec: {
          singleTarget: defaultSingle,
          multipleTarget: defaultMultiple,
          durationMin: defaultDurationMin,
        },
      },
      {
        label: '多选强化 (20单+20多)',
        spec: { singleTarget: 20, multipleTarget: 20, durationMin: 25 },
      },
      {
        label: '纯多选冲刺 (0单+30多)',
        spec: { singleTarget: 0, multipleTarget: 30, durationMin: 20 },
      },
    ];
    if (defaultSingle === 40 && defaultMultiple === 10) {
      list.push({
        label: '加量模考 (50单+10多)',
        spec: { singleTarget: 50, multipleTarget: 10, durationMin: 30 },
      });
    } else {
      list.push({
        label: '紧凑模考 (40单+10多)',
        spec: { singleTarget: 40, multipleTarget: 10, durationMin: 30 },
      });
    }
    return list;
  }, [defaultSingle, defaultMultiple, defaultDurationMin]);

  const updateSpecField = (field: keyof CustomMockSpec, value: number) => {
    onChangeCustomSpec({
      singleTarget: field === 'singleTarget' ? value : targetSingle,
      multipleTarget: field === 'multipleTarget' ? value : targetMultiple,
      durationMin: field === 'durationMin' ? value : durationMin,
    });
  };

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
    <div className="mx-auto max-w-3xl space-y-4 px-2 py-4 sm:space-y-5 sm:px-5 sm:py-8">
      {pendingDraft && onResumeDraft && onDiscardDraft && (
        <InlineAlert
          tone="warning"
          title={`检测到未交卷的全真模考（${pendingDraft.sourceLabel}）`}
          description={
            pendingDraft.remainingSec > 0
              ? `已作答 ${pendingDraft.answeredCount}/${pendingDraft.totalCount} 题，剩余时间 ${formatCountdown(pendingDraft.remainingSec)}。意外刷新或切出应用不会丢失进度。`
              : `已作答 ${pendingDraft.answeredCount}/${pendingDraft.totalCount} 题，考场计时已结束；点击继续可立即交卷结算。`
          }
          action={
            <>
              <Button size="xs" onClick={onResumeDraft}>
                <Play aria-hidden="true" className="size-3 fill-current" />
                <span>{pendingDraft.remainingSec > 0 ? '继续作答' : '恢复并交卷'}</span>
              </Button>
              <Button variant="ghost" size="xs" onClick={onDiscardDraft}>
                放弃草稿
              </Button>
            </>
          }
        />
      )}

      <Card radius="3xl" className="bui-enter p-3.5 text-center sm:p-7" style={enterStyle(0)}>
        <div className="flex justify-center">
          <StatusPill tone="neutral" dot>
            {isCustomSpec
              ? `自定义卷面 · ${durationMin} 分钟`
              : `全真机考仿真 · ${durationMin} 分钟`}
          </StatusPill>
        </div>

        <h2 className="mt-4 text-2xl font-semibold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
          {isCustomSpec ? '自定义 · 全真模考' : `${durationMin} 分钟 · 全真模考`}
        </h2>
        <p className="mt-2 text-xs text-zinc-500 dark:text-zinc-400">
          按章节题量分层抽卷 · 仿真考场计时 · 交卷自动同步错题本
        </p>

        {/* 3 Monochrome Stat Columns */}
        <div className="mx-auto mt-5 grid max-w-2xl grid-cols-3 divide-x divide-zinc-200 rounded-2xl border border-zinc-200 bg-zinc-50/70 py-3 sm:mt-6 sm:py-3.5 dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-900/50">
          <div>
            <div className="text-lg font-semibold tracking-tight text-zinc-950 tabular-nums dark:text-zinc-50">
              {effectiveSingle} + {effectiveMultiple}
            </div>
            <div className="mt-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">单选 · 多选</div>
          </div>
          <div>
            <div className="text-lg font-semibold tracking-tight text-zinc-950 tabular-nums dark:text-zinc-50">
              {formatCountdown(durationMin * 60)}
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
          <FloatingButtonGroup
            items={sourceItems}
            value={examSource}
            onChange={(id) => onChangeSource(id as MockExamSource)}
            label="模考抽卷来源"
            tablistClassName="flex-wrap justify-center gap-0.5"
            tabClassName="px-2.5 py-1.5 text-xs sm:px-3.5 sm:text-[13px]"
          />
        </div>

        {/* Customizable Question Count & Duration Panel */}
        <div className="mx-auto mt-4 max-w-2xl rounded-2xl border border-zinc-200 bg-zinc-50/70 px-3 py-2.5 text-left sm:px-4 sm:py-3 dark:border-zinc-800 dark:bg-zinc-900/50">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-1.5">
              <SlidersHorizontal
                aria-hidden="true"
                className="size-3.5 text-zinc-500 dark:text-zinc-400"
              />
              <span className="text-sm font-medium text-zinc-950 dark:text-zinc-50">
                题量与时长
              </span>
              <Badge variant={isCustomSpec ? 'warning' : 'subtle'} size="sm">
                {isCustomSpec
                  ? `自定义 ${targetSingle}单+${targetMultiple}多`
                  : `默认 ${defaultSingle}单+${defaultMultiple}多`}
              </Badge>
            </div>
            <div className="flex items-center gap-2">
              {isCustomSpec && (
                <button
                  type="button"
                  onClick={onResetCustomSpec}
                  className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] font-medium text-zinc-600 underline-offset-2 hover:text-zinc-950 hover:underline dark:text-zinc-400 dark:hover:text-zinc-100"
                >
                  <RotateCcw aria-hidden="true" className="size-3" />
                  <span>恢复默认</span>
                </button>
              )}
              <button
                type="button"
                aria-expanded={customizerOpen}
                onClick={() => setCustomizerOpen((v) => !v)}
                className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] font-medium text-zinc-600 transition-colors hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100"
              >
                <span>{customizerOpen ? '收起' : '自定义'}</span>
                {customizerOpen ? (
                  <ChevronUp aria-hidden="true" className="size-3.5" />
                ) : (
                  <ChevronDown aria-hidden="true" className="size-3.5" />
                )}
              </button>
            </div>
          </div>

          <p className="mt-1 text-[11px] leading-relaxed text-zinc-500 tabular-nums dark:text-zinc-400">
            单选 {targetSingle} 题（{singlePoints} 分/题）· 多选 {targetMultiple} 题（
            {multiplePoints} 分/题）· 时长 {durationMin} 分钟
          </p>

          {customizerOpen && (
            <div className="mt-3 space-y-3 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
              {/* Quick Presets */}
              <div className="flex flex-wrap gap-1.5">
                {presets.map((p) => {
                  const active =
                    targetSingle === p.spec.singleTarget &&
                    targetMultiple === p.spec.multipleTarget &&
                    durationMin === p.spec.durationMin;
                  return (
                    <button
                      key={p.label}
                      type="button"
                      aria-pressed={active}
                      onClick={() => onChangeCustomSpec(p.spec)}
                      className={cn(
                        'inline-flex h-7 cursor-pointer items-center rounded-full border px-2.5 text-[11px] font-medium transition-colors',
                        active
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-400 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-500',
                        FOCUS_RING,
                      )}
                    >
                      {p.label}
                    </button>
                  );
                })}
              </div>

              {/* Precision Numeric Steppers */}
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
                {[
                  {
                    id: 'mock-custom-single',
                    field: 'singleTarget' as const,
                    label: '单选题数',
                    unit: '题',
                    value: targetSingle,
                    min: 0,
                    max: 100,
                    step: 5,
                    hint: `池内 ${prioritySummary.totalSingle} 题`,
                  },
                  {
                    id: 'mock-custom-multiple',
                    field: 'multipleTarget' as const,
                    label: '多选题数',
                    unit: '题',
                    value: targetMultiple,
                    min: 0,
                    max: 60,
                    step: 5,
                    hint: `池内 ${prioritySummary.totalMultiple} 题`,
                  },
                  {
                    id: 'mock-custom-duration',
                    field: 'durationMin' as const,
                    label: '考试时长',
                    unit: '分',
                    value: durationMin,
                    min: 5,
                    max: 120,
                    step: 5,
                    hint: '5–120 分钟',
                  },
                ].map((ctrl) => (
                  <div
                    key={ctrl.id}
                    className="rounded-xl border border-zinc-200/80 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950"
                  >
                    <div className="flex items-center justify-between text-[11px]">
                      <label
                        htmlFor={ctrl.id}
                        className="font-medium text-zinc-700 dark:text-zinc-300"
                      >
                        {ctrl.label}
                      </label>
                      <span className="text-[10px] text-zinc-400 tabular-nums dark:text-zinc-500">
                        {ctrl.hint}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-center gap-1">
                      <button
                        type="button"
                        aria-label={`减少${ctrl.label}`}
                        disabled={ctrl.value <= ctrl.min}
                        onClick={() =>
                          updateSpecField(ctrl.field, Math.max(ctrl.min, ctrl.value - ctrl.step))
                        }
                        className={cn(
                          'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-700 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                          FOCUS_RING,
                        )}
                      >
                        <Minus aria-hidden="true" className="size-3" />
                      </button>
                      <input
                        id={ctrl.id}
                        type="number"
                        inputMode="numeric"
                        min={ctrl.min}
                        max={ctrl.max}
                        value={ctrl.value}
                        onChange={(e) => {
                          const parsed = Number.parseInt(e.target.value, 10);
                          if (!Number.isNaN(parsed)) {
                            updateSpecField(ctrl.field, parsed);
                          } else if (e.target.value === '') {
                            updateSpecField(ctrl.field, ctrl.min);
                          }
                        }}
                        className={cn(
                          'h-7 min-w-0 flex-1 rounded-lg border border-zinc-200 bg-white px-1.5 text-center text-xs font-semibold text-zinc-950 tabular-nums dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-50',
                          FOCUS_RING,
                        )}
                      />
                      <button
                        type="button"
                        aria-label={`增加${ctrl.label}`}
                        disabled={ctrl.value >= ctrl.max}
                        onClick={() =>
                          updateSpecField(ctrl.field, Math.min(ctrl.max, ctrl.value + ctrl.step))
                        }
                        className={cn(
                          'flex size-7 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-zinc-200 bg-zinc-50 text-zinc-700 transition-colors hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-40 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                          FOCUS_RING,
                        )}
                      >
                        <Plus aria-hidden="true" className="size-3" />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        <div className="mx-auto mt-3.5 max-w-2xl rounded-2xl border border-zinc-200 bg-zinc-50/70 px-3 py-2.5 text-left sm:mt-4 sm:px-4 sm:py-3 dark:border-zinc-800 dark:bg-zinc-900/50">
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

        {onToggleShuffleOptions && (
          <div className="mx-auto mt-3 max-w-2xl rounded-2xl border border-zinc-200 bg-zinc-50/70 px-3 py-2.5 text-left sm:px-4 sm:py-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="flex items-center justify-between gap-3">
              <label
                htmlFor="mock-shuffle-options-switch"
                className="flex min-w-0 cursor-pointer flex-wrap items-center gap-1.5 select-none"
              >
                <span className="text-sm font-medium text-zinc-950 dark:text-zinc-50">
                  选项随机排序
                </span>
                <Badge variant="subtle" size="sm">
                  防位置记忆
                </Badge>
              </label>
              <SwitchPill
                id="mock-shuffle-options-switch"
                size="sm"
                checked={shuffleOptions}
                onCheckedChange={() => onToggleShuffleOptions()}
              />
            </div>
            <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              单选/多选选项自动打乱顺序，判断题及含「以上都是」项自动保持逻辑顺序（与日常刷题设置同步）。
            </p>
          </div>
        )}

        {/* Exam Chapter & Section Scope Selector */}
        {(onToggleExcludeChapter || onToggleExcludeSection) && chapters.length > 0 && (
          <div className="mx-auto mt-3.5 max-w-2xl rounded-2xl border border-zinc-200 bg-zinc-50/70 px-3 py-2.5 text-left sm:mt-4 sm:px-4 sm:py-3 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5">
                <span className="text-sm font-medium text-zinc-950 dark:text-zinc-50">
                  考试范围
                </span>
                <Badge variant={excludedSectionCount > 0 ? 'warning' : 'subtle'} size="sm">
                  {excludedSectionCount > 0
                    ? `已屏蔽 ${excludedSectionCount} 节`
                    : `全部 ${chapters.length} 章`}
                </Badge>
              </div>
              <div className="flex items-center gap-2">
                {onToggleExcludeSection && (
                  <button
                    type="button"
                    aria-expanded={sectionPickerOpen}
                    onClick={() => setSectionPickerOpen((v) => !v)}
                    className="inline-flex cursor-pointer items-center gap-0.5 text-[11px] font-medium text-zinc-600 transition-colors hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100"
                  >
                    <span>按节细选</span>
                    {sectionPickerOpen ? (
                      <ChevronUp aria-hidden="true" className="size-3.5" />
                    ) : (
                      <ChevronDown aria-hidden="true" className="size-3.5" />
                    )}
                  </button>
                )}
                {excludedSectionCount > 0 && onResetExcludedChapters && (
                  <button
                    type="button"
                    onClick={onResetExcludedChapters}
                    className="cursor-pointer text-[11px] font-medium text-zinc-600 underline-offset-2 hover:text-zinc-950 hover:underline dark:text-zinc-400 dark:hover:text-zinc-100"
                  >
                    恢复全选
                  </button>
                )}
              </div>
            </div>
            <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
              点击整章快速切换，或展开「按节细选」精确屏蔽不考小节。
            </p>
            <div className="mt-2.5 flex flex-wrap gap-1.5">
              {chapters.map((ch) => {
                const excludedInCh = ch.sections.filter((s) =>
                  excludedSectionSet.has(s.id),
                ).length;
                const includedInCh = ch.sections.length - excludedInCh;
                const isFull = ch.sections.length > 0 && excludedInCh === ch.sections.length;
                const isPartial = excludedInCh > 0 && excludedInCh < ch.sections.length;
                const label = ch.index === 0 ? '导论' : ch.title;
                return (
                  <button
                    key={ch.id}
                    type="button"
                    aria-pressed={!isFull}
                    title={ch.subtitle ? `${ch.title} ${ch.subtitle}` : ch.title}
                    onClick={() => onToggleExcludeChapter?.(ch.id)}
                    className={cn(
                      'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition-colors',
                      isFull
                        ? 'border-zinc-200 bg-white/50 text-zinc-400 line-through hover:border-zinc-300 hover:text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-500 dark:hover:text-zinc-300'
                        : isPartial
                          ? 'border-amber-400/90 bg-amber-50 text-amber-800 hover:bg-amber-100/80 dark:border-amber-500/50 dark:bg-amber-500/15 dark:text-amber-200'
                          : 'border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200',
                    )}
                  >
                    {isFull ? (
                      <EyeOff aria-hidden="true" className="size-3 shrink-0" />
                    ) : isPartial ? (
                      <span className="size-1.5 shrink-0 rounded-full bg-amber-500" />
                    ) : (
                      <Check aria-hidden="true" className="size-3 shrink-0" />
                    )}
                    <span>{label}</span>
                    {isPartial && (
                      <span className="text-[10px] opacity-80 tabular-nums">
                        {includedInCh}/{ch.sections.length}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>

            {sectionPickerOpen && onToggleExcludeSection && (
              <div className="mt-3 max-h-60 space-y-2.5 overflow-y-auto border-t border-zinc-200/80 pt-3 pr-1 dark:border-zinc-800">
                {chapters.map((ch) => {
                  const excludedInCh = ch.sections.filter((s) =>
                    excludedSectionSet.has(s.id),
                  ).length;
                  const isFull = ch.sections.length > 0 && excludedInCh === ch.sections.length;
                  const chLabel = ch.index === 0 ? '导论' : ch.title;
                  return (
                    <div key={ch.id} className="space-y-1.5">
                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        <span className="truncate font-semibold text-zinc-700 dark:text-zinc-300">
                          {chLabel}
                          {ch.index > 0 && ch.subtitle ? ` ${ch.subtitle}` : ''}
                        </span>
                        {onToggleExcludeChapter && (
                          <button
                            type="button"
                            onClick={() => onToggleExcludeChapter(ch.id)}
                            className="shrink-0 cursor-pointer text-[10px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
                          >
                            {isFull ? '恢复本章' : '屏蔽本章'}
                          </button>
                        )}
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        {ch.sections.map((sec) => {
                          const isSecExcluded = excludedSectionSet.has(sec.id);
                          return (
                            <button
                              key={sec.id}
                              type="button"
                              aria-pressed={!isSecExcluded}
                              onClick={() => onToggleExcludeSection(sec.id)}
                              className={cn(
                                'inline-flex max-w-full cursor-pointer items-center gap-1 rounded-lg border px-2 py-1 text-left text-[11px] transition-colors',
                                isSecExcluded
                                  ? 'border-zinc-200 bg-white/50 text-zinc-400 line-through hover:border-zinc-300 hover:text-zinc-600 dark:border-zinc-800 dark:bg-zinc-950/40 dark:text-zinc-500'
                                  : 'border-zinc-300 bg-white text-zinc-800 hover:border-zinc-500 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:border-zinc-500',
                              )}
                            >
                              {isSecExcluded ? (
                                <EyeOff aria-hidden="true" className="size-3 shrink-0" />
                              ) : (
                                <Check
                                  aria-hidden="true"
                                  className="size-3 shrink-0 text-emerald-600 dark:text-emerald-400"
                                />
                              )}
                              <span className="truncate">{sec.title}</span>
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {zeroTargetSpec ? (
          <InlineAlert
            tone="danger"
            className="mx-auto mt-3 max-w-2xl text-left"
            title="请至少设置 1 道单选题或多选题"
            description="当前自定义单选与多选题数均为 0，请调高任一题型数量或一键恢复考纲默认。"
            action={
              <Button variant="outline" size="xs" onClick={onResetCustomSpec}>
                恢复默认配置
              </Button>
            }
          />
        ) : hasNoQuestions ? (
          <InlineAlert
            tone="danger"
            className="mx-auto mt-3 max-w-2xl text-left"
            title="当前考试范围内暂无可用题目"
            description="请至少保留一个包含单选或多选题的小节，或恢复全部章节后再开始模考。"
            action={
              onResetExcludedChapters && excludedSectionCount > 0 ? (
                <Button variant="outline" size="xs" onClick={onResetExcludedChapters}>
                  恢复全部章节
                </Button>
              ) : undefined
            }
          />
        ) : isReducedPaper ? (
          <InlineAlert
            tone="info"
            className="mx-auto mt-3 max-w-2xl text-left"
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
              className="mx-auto mt-3 max-w-2xl text-left"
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
                const pct = h.maxScore > 0 ? (h.score / h.maxScore) * 100 : h.score;
                const scoreVariant =
                  pct >= 80 ? 'success' : pct >= 60 ? 'warning' : 'danger';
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
