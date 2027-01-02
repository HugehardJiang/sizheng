import { BookOpenText, ChevronDown, ChevronUp } from 'lucide-react';
import React, { useMemo, useState } from 'react';
import { FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import type { OptionItem, TextbookExcerpt, TextbookQuote } from '../types';
import type { ShuffledOptionsResult } from '../utils/optionShuffle';
import { Badge } from './bui';

interface TextbookQuoteBoxProps {
  textbookQuote?: TextbookQuote;
  options?: OptionItem[];
  answer?: string[];
  shuffledView?: ShuffledOptionsResult;
  isJudge?: boolean;
  compact?: boolean;
  className?: string;
}

function renderHighlightedParagraph(text: string, highlight?: string): React.ReactNode {
  if (!highlight) return text;
  const idx = text.indexOf(highlight);
  if (idx < 0) return text;
  const before = text.slice(0, idx);
  const match = text.slice(idx, idx + highlight.length);
  const after = text.slice(idx + highlight.length);
  return (
    <>
      {before}
      <mark className="rounded-xs bg-amber-200/75 px-0.5 font-medium text-zinc-950 dark:bg-amber-400/25 dark:text-amber-100">
        {match}
      </mark>
      {after}
    </>
  );
}

function stripLeadingNoQuotePrefix(note?: string): string {
  if (!note) return '2023年版教材未直接收录该考点对应的原文表述。';
  const cleaned = note.replace(/^无教材原文[：:，,、\s]*/, '').trim();
  if (!cleaned) return '2023年版教材未直接收录该考点对应的原文表述。';
  // Remove outer parentheses if the entire remainder was wrapped like "（...）"
  if (cleaned.startsWith('（') && cleaned.endsWith('）')) {
    return cleaned.slice(1, -1).trim();
  }
  if (cleaned.startsWith('(') && cleaned.endsWith(')')) {
    return cleaned.slice(1, -1).trim();
  }
  return cleaned;
}

interface ExcerptBodyProps {
  excerpt: TextbookExcerpt;
  collapseThreshold: number;
  compact?: boolean;
}

const ExcerptBody: React.FC<ExcerptBodyProps> = ({ excerpt, collapseThreshold, compact }) => {
  const [expanded, setExpanded] = useState(false);

  const paragraphs = useMemo(
    () =>
      (excerpt.quote ?? '')
        .split('\n')
        .map((p) => p.trim())
        .filter(Boolean),
    [excerpt.quote],
  );

  const totalChars = useMemo(
    () => paragraphs.reduce((sum, p) => sum + p.length, 0),
    [paragraphs],
  );

  // Locate which paragraph contains the verbatim highlight so collapsed preview always shows it
  const highlightParaIdx = useMemo(() => {
    if (!excerpt.highlight) return 0;
    const idx = paragraphs.findIndex((p) => p.includes(excerpt.highlight!));
    return idx >= 0 ? idx : 0;
  }, [paragraphs, excerpt.highlight]);

  if (excerpt.none) {
    return (
      <div className="flex flex-wrap items-baseline gap-1.5 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
        <Badge variant="outline" size="sm" className="shrink-0 text-[10px]">
          无教材原文
        </Badge>
        <span>{stripLeadingNoQuotePrefix(excerpt.note)}</span>
      </div>
    );
  }

  if (paragraphs.length === 0) return null;

  const canCollapse = paragraphs.length > 1 && totalChars > collapseThreshold;
  const visibleParagraphs =
    canCollapse && !expanded
      ? [{ idx: highlightParaIdx, text: paragraphs[highlightParaIdx] ?? paragraphs[0] }]
      : paragraphs.map((text, idx) => ({ idx, text }));

  const hiddenBefore = canCollapse && !expanded ? highlightParaIdx : 0;
  const hiddenAfter = canCollapse && !expanded ? paragraphs.length - 1 - highlightParaIdx : 0;

  return (
    <div className="space-y-1.5">
      {hiddenBefore > 0 && (
        <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
          …前文含 {hiddenBefore} 段上下文…
        </p>
      )}
      {visibleParagraphs.map(({ idx, text }) => (
        <p
          key={idx}
          className={cn(
            'text-zinc-700 dark:text-zinc-300',
            compact ? 'text-xs leading-[1.7]' : 'text-[13px] leading-6',
          )}
        >
          {renderHighlightedParagraph(text, excerpt.highlight)}
        </p>
      ))}
      {hiddenAfter > 0 && (
        <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
          …后文含 {hiddenAfter} 段上下文…
        </p>
      )}
      {canCollapse && (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => setExpanded((v) => !v)}
          className={cn(
            'inline-flex cursor-pointer items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[11px] font-medium text-amber-800 transition-colors hover:bg-amber-100/80 dark:text-amber-300 dark:hover:bg-amber-900/40',
            FOCUS_RING,
          )}
        >
          <span>
            {expanded ? '收起上下文' : `展开完整上下文（共 ${paragraphs.length} 段）`}
          </span>
          {expanded ? (
            <ChevronUp aria-hidden="true" className="size-3" />
          ) : (
            <ChevronDown aria-hidden="true" className="size-3" />
          )}
        </button>
      )}
    </div>
  );
};

export const TextbookQuoteBox: React.FC<TextbookQuoteBoxProps> = ({
  textbookQuote,
  options = [],
  answer = [],
  shuffledView,
  isJudge = false,
  compact = false,
  className,
}) => {
  const isShuffled = Boolean(shuffledView?.isShuffled && !isJudge);

  const orderedPerOptionExcerpts = useMemo(() => {
    if (textbookQuote?.mode !== 'per_option' || !textbookQuote.excerpts) return [];
    const orderMap = new Map<string, number>();
    if (shuffledView && !isJudge) {
      shuffledView.options.forEach((opt, idx) => orderMap.set(opt.canonicalKey, idx));
    } else {
      options.forEach((opt, idx) => orderMap.set(opt.key, idx));
    }
    return [...textbookQuote.excerpts].sort((a, b) => {
      const ia = a.optionKey ? (orderMap.get(a.optionKey) ?? Number.MAX_SAFE_INTEGER) : 999;
      const ib = b.optionKey ? (orderMap.get(b.optionKey) ?? Number.MAX_SAFE_INTEGER) : 999;
      return ia - ib;
    });
  }, [textbookQuote, shuffledView, isJudge, options]);

  if (!textbookQuote) return null;

  if (textbookQuote.mode === 'none') {
    return (
      <div
        className={cn(
          'rounded-lg border border-zinc-200/80 bg-zinc-50/70 sm:rounded-xl dark:border-zinc-800/80 dark:bg-zinc-900/45',
          compact ? 'px-2.5 py-2' : 'px-2.5 py-2 sm:px-3.5 sm:py-2.5',
          className,
        )}
      >
        <div className="flex flex-wrap items-center gap-2 text-xs">
          <span className="inline-flex items-center gap-1.5 font-semibold text-zinc-800 dark:text-zinc-200">
            <BookOpenText
              aria-hidden="true"
              className="size-3.5 text-zinc-400 dark:text-zinc-500"
            />
            <span>教材原话</span>
          </span>
          <Badge variant="outline" size="sm" className="text-[10px]">
            无教材原文
          </Badge>
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
            2023年版《马克思主义基本原理》
          </span>
        </div>
        <p className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
          {stripLeadingNoQuotePrefix(textbookQuote.note)}
        </p>
      </div>
    );
  }

  const excerpts =
    textbookQuote.mode === 'per_option'
      ? orderedPerOptionExcerpts
      : (textbookQuote.excerpts ?? []);

  if (excerpts.length === 0) return null;

  return (
    <div
      className={cn(
        'rounded-lg border border-amber-200/75 border-l-[3px] border-l-amber-500/80 bg-amber-50/35 sm:rounded-xl dark:border-amber-500/20 dark:border-l-amber-500/65 dark:bg-amber-950/15',
        compact ? 'px-2.5 py-2' : 'px-2.5 py-2 sm:px-3.5 sm:py-2.5',
        className,
      )}
    >
      {/* Header */}
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <div className="flex flex-wrap items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
          <BookOpenText
            aria-hidden="true"
            className="size-3.5 text-amber-600 dark:text-amber-400"
          />
          <span>教材原话</span>
          <span className="rounded-md bg-amber-100/85 px-1.5 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-500/15 dark:text-amber-200">
            2023版教材
          </span>
          {textbookQuote.mode === 'per_option' && (
            <span className="rounded-md border border-amber-300/70 px-1.5 py-0.5 text-[10px] font-medium text-amber-800 dark:border-amber-500/30 dark:text-amber-300">
              逐项对照
            </span>
          )}
        </div>
        {textbookQuote.mode === 'whole' && excerpts.length === 1 && excerpts[0]?.location && (
          <span className="text-[11px] font-normal text-zinc-500 dark:text-zinc-400">
            {excerpts[0].location}
          </span>
        )}
      </div>

      {/* Whole-question mode */}
      {textbookQuote.mode === 'whole' && (
        <div className="space-y-2">
          {excerpts.map((ex, idx) => (
            <div
              key={idx}
              className={cn(
                excerpts.length > 1 &&
                  idx > 0 &&
                  'border-t border-amber-200/60 pt-2 dark:border-amber-500/15',
              )}
            >
              {excerpts.length > 1 && ex.location && (
                <div className="mb-1 text-[11px] font-medium text-amber-900/80 dark:text-amber-200/80">
                  出处 {idx + 1}：{ex.location}
                </div>
              )}
              <ExcerptBody
                excerpt={ex}
                collapseThreshold={compact ? 420 : 760}
                compact={compact}
              />
            </div>
          ))}
        </div>
      )}

      {/* Per-option mode: flat divided rows inside the amber card (no nested inner boxes) */}
      {textbookQuote.mode === 'per_option' && (
        <div className="divide-y divide-amber-200/70 dark:divide-amber-500/15">
          {excerpts.map((ex, idx) => {
            const canonicalKey = ex.optionKey ?? '';
            const displayKey =
              isShuffled && canonicalKey
                ? (shuffledView?.canonicalToDisplay[canonicalKey] ?? canonicalKey)
                : canonicalKey;
            const showOrig = isShuffled && displayKey !== canonicalKey;
            const isCorrectOpt = Boolean(canonicalKey && answer.includes(canonicalKey));

            return (
              <div
                key={canonicalKey || idx}
                className="pt-2 pb-2 first:pt-0.5 last:pb-0 sm:pt-2.5 sm:pb-2.5"
              >
                <div className="mb-1 flex flex-wrap items-center gap-x-2 gap-y-0.5">
                  <div className="flex shrink-0 items-center gap-1.5">
                    <span
                      className={cn(
                        'bui-mono inline-flex h-5 min-w-5 items-center justify-center rounded-md px-1 text-[11px] font-semibold',
                        isCorrectOpt
                          ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950'
                          : 'bg-zinc-200/85 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-300',
                      )}
                    >
                      {displayKey}
                    </span>
                    {showOrig && (
                      <span className="bui-mono text-[10px] text-zinc-400 dark:text-zinc-500">
                        原{canonicalKey}
                      </span>
                    )}
                    {isCorrectOpt && (
                      <span className="text-[10px] font-medium text-emerald-700 dark:text-emerald-400">
                        正确项
                      </span>
                    )}
                  </div>
                  {ex.location && !ex.none && (
                    <span className="min-w-0 text-[11px] leading-snug text-zinc-500 dark:text-zinc-400">
                      {ex.location}
                    </span>
                  )}
                </div>
                <ExcerptBody
                  excerpt={ex}
                  collapseThreshold={compact ? 280 : 420}
                  compact={compact}
                />
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
