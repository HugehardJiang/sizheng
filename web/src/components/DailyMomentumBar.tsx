import { Flame, Sparkles, Zap } from 'lucide-react';
import React from 'react';
import { FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import type { DailyStats } from '../utils/storage';
import { Button, Card, ProgressRing, RollingNumber, StatusPill } from './bui';

interface DailyMomentumBarProps {
  stats: DailyStats;
  onCycleGoal: () => void;
  onQuickSprint: () => void;
}

const SEGMENTS = 10;

export const DailyMomentumBar: React.FC<DailyMomentumBarProps> = React.memo(
  ({ stats, onCycleGoal, onQuickSprint }) => {
    const pct = Math.min(100, Math.round((stats.answered / stats.dailyGoal) * 100));
    const goalDone = stats.answered >= stats.dailyGoal;
    const remaining = Math.max(0, stats.dailyGoal - stats.answered);
    const filledSegments = Math.floor((pct / 100) * SEGMENTS);

    let motivation = '先来 3 分钟热热身，轻松进入状态';
    if (goalDone) {
      motivation = '今日小目标已达成！多刷的每道题都是稳赚的分数';
    } else if (stats.answered > 0 && remaining <= 5) {
      motivation = `冲刺！再刷 ${remaining} 题就完成今日目标`;
    } else if (stats.answered > 0) {
      motivation = `状态不错！再刷 ${remaining} 题达成今日目标`;
    }

    return (
      <Card radius="2xl" surface="default" className="bui-enter px-3 py-2.5 sm:px-5 sm:py-3.5">
        <div className="flex items-center justify-between gap-2.5 sm:flex-wrap sm:gap-3">
          <button
            type="button"
            onClick={onCycleGoal}
            title="点击切换每日目标 (20 / 30 / 50 / 80 题)"
            className={cn(
              'group -m-1.5 flex min-w-0 items-center gap-2.5 rounded-xl p-1.5 text-left transition-colors duration-150 hover:bg-zinc-50 sm:gap-3.5 dark:hover:bg-zinc-900/60',
              FOCUS_RING,
            )}
          >
            <div className="shrink-0 sm:hidden">
              <ProgressRing
                size={36}
                strokeWidth={3.5}
                percent={pct}
                tone={goalDone ? 'success' : 'default'}
              >
                <span className="text-[10px] font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                  <RollingNumber value={pct} />%
                </span>
              </ProgressRing>
            </div>
            <div className="hidden shrink-0 sm:block">
              <ProgressRing
                size={46}
                strokeWidth={4}
                percent={pct}
                tone={goalDone ? 'success' : 'default'}
              >
                <span className="text-[11px] font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                  <RollingNumber value={pct} />%
                </span>
              </ProgressRing>
            </div>

            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5 sm:gap-2">
                <span className="whitespace-nowrap text-[13px] font-semibold tracking-tight text-zinc-950 sm:text-sm dark:text-zinc-50">
                  今日{' '}
                  <RollingNumber
                    value={stats.answered}
                    className="font-semibold text-zinc-950 dark:text-zinc-50"
                  />{' '}
                  /{' '}
                  <span className="tabular-nums text-zinc-500 dark:text-zinc-400">
                    {stats.dailyGoal}
                  </span>{' '}
                  <span className="hidden sm:inline">题</span>
                </span>

                <StatusPill
                  tone={stats.streakDays > 0 ? 'warning' : 'neutral'}
                  icon={<Flame aria-hidden="true" className="size-3" />}
                >
                  <span className="hidden sm:inline">连续 </span>
                  <RollingNumber value={stats.streakDays} />
                  <span className="sm:hidden">天</span>
                  <span className="hidden sm:inline"> 天</span>
                </StatusPill>

                {goalDone && (
                  <StatusPill
                    tone="success"
                    icon={<Sparkles aria-hidden="true" className="size-3" />}
                  >
                    已达标
                  </StatusPill>
                )}
              </div>

              <p className="mt-1 hidden text-xs text-zinc-500 transition-colors duration-150 group-hover:text-zinc-900 sm:block dark:text-zinc-400 dark:group-hover:text-zinc-200">
                {motivation}
              </p>
            </div>
          </button>

          <Button
            variant="default"
            size="pill"
            onClick={onQuickSprint}
            className="h-8 shrink-0 touch-manipulation justify-center gap-1 px-3 text-xs sm:h-9 sm:w-auto sm:gap-1.5 sm:px-4"
          >
            <Zap aria-hidden="true" className="size-3.5" />
            <span className="sm:hidden">快刷10题</span>
            <span className="hidden sm:inline">3分钟智能快刷 (10题)</span>
          </Button>
        </div>

        {/* Segmented hairline progress bar */}
        <div aria-hidden="true" className="mt-2 flex h-1 w-full items-center gap-1 sm:mt-3">
          {Array.from({ length: SEGMENTS }, (_, idx) => {
            const isFilled = idx < filledSegments;
            const isPartial = !isFilled && idx === filledSegments && pct > filledSegments * 10;
            return (
              <span
                key={idx}
                className={cn(
                  'h-full flex-1 rounded-full transition-colors duration-300 ease-[cubic-bezier(0.23,1,0.32,1)]',
                  isFilled
                    ? goalDone
                      ? 'bg-emerald-500 dark:bg-emerald-400'
                      : 'bg-zinc-900 dark:bg-zinc-100'
                    : isPartial
                      ? 'bg-zinc-400 dark:bg-zinc-500'
                      : 'bg-zinc-200 dark:bg-zinc-800',
                )}
              />
            );
          })}
        </div>
      </Card>
    );
  },
);
