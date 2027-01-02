import { CheckCircle2, Eye, EyeOff } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { cn } from '../../lib/utils';
import type { Question } from '../../types';
import { getShuffledOptions, mapCanonicalKeysToDisplay } from '../../utils/optionShuffle';
import { Badge, Button, Card } from '../bui';
import { TextbookQuoteBox } from '../TextbookQuoteBox';

interface ReviewQuestionCardProps {
  question: Question;
  badges: React.ReactNode;
  actions: React.ReactNode;
  showAnswer: boolean;
  notePointHeadings?: string[];
  shuffleOptions?: boolean;
  shuffleSeed?: number;
}

export const ReviewQuestionCard: React.FC<ReviewQuestionCardProps> = ({
  question,
  badges,
  actions,
  showAnswer,
  notePointHeadings,
  shuffleOptions = false,
  shuffleSeed = 0,
}) => {
  const [localRevealed, setLocalRevealed] = useState(false);
  const [prevShowAnswer, setPrevShowAnswer] = useState(showAnswer);

  if (prevShowAnswer !== showAnswer) {
    setPrevShowAnswer(showAnswer);
    if (!showAnswer && localRevealed) {
      setLocalRevealed(false);
    }
  }

  const isRevealed = showAnswer || localRevealed;
  const isJudge = question.type === 'judge';
  const shuffledView = useMemo(
    () => getShuffledOptions(question, shuffleOptions, shuffleSeed),
    [question, shuffleOptions, shuffleSeed],
  );
  const displayAnswerStr =
    shuffledView.isShuffled && !isJudge
      ? mapCanonicalKeysToDisplay(question.answer, shuffledView).join('')
      : question.answerStr;

  return (
    <Card radius="xl" className="bui-cv-auto p-2.5 sm:p-4">
      <div className="flex items-start justify-between gap-2.5">
        <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1.5 text-xs">
          {badges}
          <span className="truncate text-[11px] text-zinc-400 dark:text-zinc-500">
            {question.sectionTitle}
          </span>
        </div>
        <div className="flex shrink-0 items-center gap-1">{actions}</div>
      </div>

      <p className="mt-2.5 text-sm leading-relaxed font-semibold text-zinc-950 sm:text-[15px] dark:text-zinc-50">
        {question.stem}
      </p>

      <div className="mt-3 space-y-1.5">
        {shuffledView.options.map((opt) => {
          const isCorrect = question.answer.includes(opt.canonicalKey);
          const highlighted = isRevealed && isCorrect;
          const showOrigTag =
            isRevealed &&
            shuffledView.isShuffled &&
            !isJudge &&
            opt.displayKey !== opt.canonicalKey;
          return (
            <div
              key={opt.canonicalKey}
              className={cn(
                'flex items-start gap-2 rounded-xl border px-2.5 py-2 text-[13px] leading-relaxed transition-colors duration-150 sm:gap-2.5 sm:px-3',
                highlighted
                  ? 'border-emerald-500/40 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/35 dark:bg-emerald-950/30 dark:text-emerald-100'
                  : 'border-zinc-200/80 bg-zinc-50/50 text-zinc-700 dark:border-zinc-800/80 dark:bg-zinc-900/40 dark:text-zinc-300',
              )}
            >
              <span
                className={cn(
                  'mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md text-[11px] font-semibold tabular-nums',
                  highlighted
                    ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950'
                    : 'bg-zinc-200/80 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
                )}
              >
                {opt.displayKey}
              </span>
              <span className="min-w-0 flex-1">{opt.text}</span>
              {showOrigTag && (
                <span className="bui-mono mt-0.5 shrink-0 rounded border border-zinc-200/80 bg-white/80 px-1.5 py-0.5 text-[10px] font-medium text-zinc-500 dark:border-zinc-700/80 dark:bg-zinc-900 dark:text-zinc-400">
                  原 {opt.canonicalKey}
                </span>
              )}
              {highlighted && (
                <CheckCircle2
                  aria-hidden="true"
                  className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                />
              )}
            </div>
          );
        })}
      </div>

      {!isRevealed ? (
        <div className="mt-3">
          <Button
            variant="outline"
            size="xs"
            onClick={() => setLocalRevealed(true)}
            className="gap-1.5"
          >
            <Eye aria-hidden="true" className="size-3" />
            <span>查看答案与解析</span>
          </Button>
        </div>
      ) : (
        <div className="mt-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-2.5 py-2 text-xs sm:mt-3 sm:px-3 sm:py-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                正确答案：{displayAnswerStr}
                {shuffledView.isShuffled && !isJudge && (
                  <span className="bui-mono ml-1 font-normal text-zinc-500 dark:text-zinc-400">
                    （原题 {question.answerStr}）
                  </span>
                )}
              </span>
              {notePointHeadings?.map((heading) => (
                <Badge key={heading} variant="subtle" size="sm">
                  {heading}
                </Badge>
              ))}
            </div>
            {!showAnswer && (
              <Button
                variant="ghost"
                size="xs"
                onClick={() => setLocalRevealed(false)}
                className="h-6 gap-1 px-1.5 text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
              >
                <EyeOff aria-hidden="true" className="size-3" />
                <span>收起答案</span>
              </Button>
            )}
          </div>
          {question.explanation && (
            <p className="mt-1.5 leading-relaxed text-zinc-600 dark:text-zinc-400">
              <span className="font-medium text-zinc-800 dark:text-zinc-200">解析：</span>
              {question.explanation}
            </p>
          )}
          {question.textbookQuote && (
            <TextbookQuoteBox
              textbookQuote={question.textbookQuote}
              options={question.options}
              answer={question.answer}
              shuffledView={shuffledView}
              isJudge={isJudge}
              compact
              className="mt-2"
            />
          )}
        </div>
      )}
    </Card>
  );
};
