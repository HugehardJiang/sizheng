import { ArrowRight, RotateCcw } from 'lucide-react';
import React from 'react';
import { Button, Card, ProgressRing, RollingNumber } from '../bui';

interface PracticeSummaryProps {
  title: string;
  doneCount: number;
  correctCount: number;
  graduatedCount: number;
  avgSec: string;
  combo: number;
  wrongBookMode: boolean;
  exitLabel: string;
  onRestart: () => void;
  onNextSection?: () => void;
  nextSectionLabel?: string;
  onExit?: () => void;
}

export const PracticeSummary: React.FC<PracticeSummaryProps> = ({
  title,
  doneCount,
  correctCount,
  graduatedCount,
  avgSec,
  combo,
  wrongBookMode,
  exitLabel,
  onRestart,
  onNextSection,
  nextSectionLabel,
  onExit,
}) => {
  const accuracy = doneCount > 0 ? Math.round((correctCount / doneCount) * 100) : 0;

  const headline =
    accuracy >= 90
      ? '状态极佳！这节稳稳拿下'
      : accuracy >= 75
        ? '表现不错！错题已自动收录巩固'
        : '完成本轮！重刷一遍错题效果更好';

  const ringTone = accuracy >= 80 ? 'success' : accuracy >= 60 ? 'warning' : 'danger';

  return (
    <Card radius="2xl" surface="default" className="bui-enter p-6 text-center sm:p-8">
      <div className="flex justify-center">
        <ProgressRing size={92} strokeWidth={6} percent={accuracy} tone={ringTone}>
          <span className="text-lg font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
            <RollingNumber value={accuracy} />%
          </span>
        </ProgressRing>
      </div>

      <h3 className="mt-4 text-xl font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
        {headline}
      </h3>
      <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">{title}</p>

      <div className="mx-auto mt-6 grid max-w-md grid-cols-3 gap-3">
        <Card radius="xl" surface="subtle" className="p-3.5">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">答对题数</div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-emerald-600 dark:text-emerald-400">
            <RollingNumber value={correctCount} />/{doneCount}
          </div>
        </Card>
        <Card radius="xl" surface="subtle" className="p-3.5">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">均题耗时</div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
            <RollingNumber value={avgSec} />s
          </div>
        </Card>
        <Card radius="xl" surface="subtle" className="p-3.5">
          <div className="text-xs text-zinc-500 dark:text-zinc-400">
            {wrongBookMode ? '已移出错题' : '当前连击'}
          </div>
          <div className="mt-1 text-lg font-semibold tabular-nums text-orange-600 dark:text-orange-400">
            <RollingNumber value={wrongBookMode ? graduatedCount : combo} />
            {wrongBookMode ? '' : ' 连击'}
          </div>
        </Card>
      </div>

      <div className="mt-6 flex flex-wrap justify-center gap-2.5">
        <Button variant="outline" size="sm" onClick={onRestart} className="gap-1.5">
          <RotateCcw aria-hidden="true" className="size-3.5" />
          <span>再刷一遍</span>
        </Button>

        {onNextSection && (
          <Button variant="default" size="sm" onClick={onNextSection} className="gap-1.5">
            <span>{nextSectionLabel || '进入下一节'}</span>
            <ArrowRight aria-hidden="true" className="size-3.5" />
          </Button>
        )}

        {onExit && (
          <Button variant="outline" size="sm" onClick={onExit}>
            {exitLabel}
          </Button>
        )}
      </div>
    </Card>
  );
};
