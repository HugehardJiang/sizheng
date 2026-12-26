import React from 'react';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { Question } from '../../types';
import { Badge, Card } from '../bui';

interface MockAnswerSheetProps {
  examQuestions: Question[];
  answers: Record<string, string[]>;
  flagged: Record<string, boolean>;
  currentIndex: number;
  onJump: (index: number) => void;
}

export const MockAnswerSheet: React.FC<MockAnswerSheetProps> = ({
  examQuestions,
  answers,
  flagged,
  currentIndex,
  onJump,
}) => {
  const answeredCount = examQuestions.filter((q) => (answers[q.id]?.length ?? 0) > 0).length;
  const singleQuestions = examQuestions.filter((q) => q.type === 'single');
  const multipleQuestions = examQuestions.filter((q) => q.type === 'multiple');
  const singleCount = singleQuestions.length;
  const multipleCount = multipleQuestions.length;

  const renderGrid = (slice: Question[], startIdx: number) => (
    <div className="grid grid-cols-5 gap-1.5">
      {slice.map((q, offset) => {
        const idx = startIdx + offset;
        const isAns = (answers[q.id]?.length ?? 0) > 0;
        const isFlg = Boolean(flagged[q.id]);
        const isCur = idx === currentIndex;

        return (
          <button
            key={q.id}
            type="button"
            onClick={() => onJump(idx)}
            aria-label={`第 ${idx + 1} 题${isAns ? '，已答' : '，未答'}${isFlg ? '，已标疑难' : ''}`}
            aria-current={isCur ? 'step' : undefined}
            className={cn(
              'relative flex h-8 items-center justify-center rounded-lg border text-xs font-medium tabular-nums transition-colors duration-150 ease-out',
              FOCUS_RING,
              isFlg
                ? 'border-orange-300 bg-orange-50 text-orange-700 hover:bg-orange-100/70 dark:border-orange-500/40 dark:bg-orange-500/15 dark:text-orange-300 dark:hover:bg-orange-500/20'
                : isAns
                  ? 'border-zinc-900 bg-zinc-900 text-white hover:bg-zinc-800 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-zinc-200'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:bg-zinc-50 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:bg-zinc-900 dark:hover:text-zinc-100',
              isCur &&
                'ring-2 ring-zinc-950 ring-offset-2 ring-offset-white dark:ring-zinc-100 dark:ring-offset-zinc-950',
            )}
          >
            {idx + 1}
            {isFlg && isAns && (
              <span
                aria-hidden="true"
                className="absolute top-1 right-1 size-1 rounded-full bg-orange-500 dark:bg-orange-400"
              />
            )}
          </button>
        );
      })}
    </div>
  );

  return (
    <Card radius="2xl" className="h-fit p-4 lg:sticky lg:top-20">
      <div className="mb-3 flex items-center justify-between">
        <span className="text-xs font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
          答题卡
        </span>
        <Badge variant="subtle" size="sm">
          {answeredCount}/{examQuestions.length}
        </Badge>
      </div>

      <div className="space-y-4">
        {singleCount > 0 && (
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              单选题 (1–{singleCount})
            </div>
            {renderGrid(singleQuestions, 0)}
          </div>
        )}
        {multipleCount > 0 && (
          <div>
            <div className="mb-1.5 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
              多选题 ({singleCount + 1}–{singleCount + multipleCount})
            </div>
            {renderGrid(multipleQuestions, singleCount)}
          </div>
        )}
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-x-3 gap-y-1.5 border-t border-zinc-200 pt-4 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-xs bg-zinc-900 dark:bg-zinc-100" />
          已答
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-xs border border-zinc-300 bg-white dark:border-zinc-700 dark:bg-zinc-950" />
          未答
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="size-2 rounded-xs bg-orange-400" />
          疑难
        </span>
      </div>
    </Card>
  );
};
