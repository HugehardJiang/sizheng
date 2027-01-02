import { ArrowLeft, ArrowRight, Bookmark, Grid2X2 } from 'lucide-react';
import React from 'react';
import { createPortal } from 'react-dom';
import { cn } from '../../lib/utils';
import { Button } from '../bui';

interface PracticeMobileBarProps {
  isFirst: boolean;
  isLast: boolean;
  isInstant: boolean;
  isGraded: boolean;
  draftCount: number;
  currentNumber?: number;
  totalCount?: number;
  isBookmarked?: boolean;
  onToggleBookmark?: () => void;
  onOpenNavGrid?: () => void;
  onPrev: () => void;
  onNext: () => void;
  onSubmitMulti: () => void;
}

export const PracticeMobileBar: React.FC<PracticeMobileBarProps> = ({
  isFirst,
  isLast,
  isInstant,
  isGraded,
  draftCount,
  currentNumber,
  totalCount,
  isBookmarked = false,
  onToggleBookmark,
  onOpenNavGrid,
  onPrev,
  onNext,
  onSubmitMulti,
}) => {
  const bar = (
    <div className="fixed inset-x-0 bottom-0 z-20 flex items-center gap-1.5 border-t border-zinc-200 bg-white/95 px-3 pt-2 pb-[calc(0.625rem+env(safe-area-inset-bottom))] backdrop-blur-md sm:hidden dark:border-zinc-800 dark:bg-zinc-950/95">
      {onToggleBookmark && (
        <Button
          variant="outline"
          size="default"
          aria-label={isBookmarked ? '取消收藏本题' : '收藏本题'}
          aria-pressed={isBookmarked}
          onClick={onToggleBookmark}
          className={cn(
            'size-[42px] shrink-0 touch-manipulation p-0',
            isBookmarked &&
              'border-amber-300 bg-amber-50 text-amber-600 dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-300',
          )}
        >
          <Bookmark
            aria-hidden="true"
            className={cn('size-4', isBookmarked && 'fill-current')}
          />
        </Button>
      )}

      <Button
        variant="outline"
        size="default"
        disabled={isFirst}
        onClick={onPrev}
        className="min-h-[42px] flex-1 touch-manipulation gap-1 px-2 text-xs"
      >
        <ArrowLeft aria-hidden="true" className="size-3.5" />
        <span>上一题</span>
      </Button>

      {onOpenNavGrid && currentNumber !== undefined && totalCount !== undefined && totalCount > 1 && (
        <Button
          variant="outline"
          size="default"
          aria-label="打开题号导航"
          onClick={onOpenNavGrid}
          className="min-h-[42px] shrink-0 touch-manipulation gap-1 px-2.5 text-xs tabular-nums"
        >
          <Grid2X2 aria-hidden="true" className="size-3.5" />
          <span>
            {currentNumber}/{totalCount}
          </span>
        </Button>
      )}

      {!isInstant && !isGraded ? (
        <Button
          variant="default"
          size="default"
          disabled={draftCount === 0}
          onClick={onSubmitMulti}
          className="min-h-[42px] flex-[1.5] touch-manipulation px-2.5 text-xs font-semibold tabular-nums"
        >
          提交 ({draftCount}项)
        </Button>
      ) : (
        <Button
          variant="default"
          size="default"
          onClick={onNext}
          className="min-h-[42px] flex-[1.5] touch-manipulation gap-1 px-2.5 text-xs font-semibold"
        >
          <span>{isLast ? '完成' : '下一题'}</span>
          <ArrowRight aria-hidden="true" className="size-3.5" />
        </Button>
      )}
    </div>
  );

  if (typeof document === 'undefined') return null;
  return createPortal(bar, document.body);
};
