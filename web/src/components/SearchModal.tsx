import { CornerDownLeft, Play, Search, X } from 'lucide-react';
import React, {
  type KeyboardEvent,
  type ReactNode,
  useDeferredValue,
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import type { Question, QuestionType } from '../types';
import { searchQuestions } from '../utils/questionUtils';
import { Badge, Button, Dialog, EmptyState } from './bui';

interface SearchModalProps {
  open: boolean;
  questions: Question[];
  onClose: () => void;
  onStartDrill: (title: string, questions: Question[]) => void;
}

type TypeFilter = 'all' | QuestionType;

const TYPE_FILTERS: { id: TypeFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'single', label: '单选' },
  { id: 'multiple', label: '多选' },
  { id: 'judge', label: '判断' },
];

const HOT_KEYWORDS = [
  '中国式现代化',
  '高质量发展',
  '新质生产力',
  '全过程人民民主',
  '人类命运共同体',
  '两个结合',
];

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="bui-mono inline-flex h-5 min-w-5 items-center justify-center rounded border border-zinc-200 bg-zinc-50 px-1 text-[11px] font-medium text-zinc-500 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400">
      {children}
    </kbd>
  );
}

function HighlightedStem({ text, terms }: { text: string; terms: string[] }) {
  if (terms.length === 0) return <>{text}</>;

  const lower = text.toLowerCase();
  const mask = new Array<boolean>(text.length).fill(false);

  for (const term of terms) {
    if (!term) continue;
    let from = 0;
    while (from < lower.length) {
      const idx = lower.indexOf(term, from);
      if (idx < 0) break;
      for (let k = idx; k < idx + term.length; k += 1) {
        mask[k] = true;
      }
      from = idx + term.length;
    }
  }

  const segments: { start: number; text: string; hit: boolean }[] = [];
  for (let i = 0; i < text.length; i += 1) {
    const hit = mask[i];
    const prev = segments[segments.length - 1];
    if (prev && prev.hit === hit) {
      prev.text += text[i];
    } else {
      segments.push({ start: i, text: text[i] ?? '', hit });
    }
  }

  return (
    <>
      {segments.map((seg) =>
        seg.hit ? (
          <mark
            key={seg.start}
            className="rounded-xs bg-zinc-200/85 px-0.5 font-semibold text-zinc-950 dark:bg-zinc-700/80 dark:text-white"
          >
            {seg.text}
          </mark>
        ) : (
          <span key={seg.start}>{seg.text}</span>
        ),
      )}
    </>
  );
}

const SearchModalContent: React.FC<Omit<SearchModalProps, 'open'>> = ({
  questions,
  onClose,
  onStartDrill,
}) => {
  const uid = useId();
  const inputId = `${uid}-input`;
  const listboxId = `${uid}-listbox`;
  const optionId = (index: number) => `${uid}-option-${index}`;

  const [keyword, setKeyword] = useState('');
  const deferredKeyword = useDeferredValue(keyword);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [activeIndex, setActiveIndex] = useState(0);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(id);
  }, []);

  const terms = useMemo(
    () => deferredKeyword.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [deferredKeyword],
  );

  const allMatches = useMemo(
    () => searchQuestions(questions, deferredKeyword, 180),
    [questions, deferredKeyword],
  );

  const typeCounts = useMemo(() => {
    const counts: Record<TypeFilter, number> = {
      all: allMatches.length,
      single: 0,
      multiple: 0,
      judge: 0,
    };
    for (const q of allMatches) {
      counts[q.type] += 1;
    }
    return counts;
  }, [allMatches]);

  const matches = useMemo(() => {
    const filtered =
      typeFilter === 'all' ? allMatches : allMatches.filter((q) => q.type === typeFilter);
    return filtered.slice(0, 60);
  }, [allMatches, typeFilter]);

  const highlighted = matches.length > 0 ? Math.min(activeIndex, matches.length - 1) : -1;
  const activeQuestion = highlighted >= 0 ? matches[highlighted] : undefined;

  useLayoutEffect(() => {
    const list = listRef.current;
    if (!list || highlighted < 0) return;
    const row = document.getElementById(`${uid}-option-${highlighted}`);
    if (!row) return;
    const top = row.offsetTop;
    const bottom = top + row.offsetHeight;
    if (top < list.scrollTop + 6) {
      list.scrollTop = Math.max(0, top - 8);
    } else if (bottom > list.scrollTop + list.clientHeight - 6) {
      list.scrollTop = bottom - list.clientHeight + 8;
    }
  }, [highlighted, uid]);

  const handleOpenQuestion = (q: Question) => {
    onStartDrill(`搜题定位：「${keyword.trim()}」`, [q]);
    onClose();
  };

  const handleOpenAllMatches = () => {
    if (matches.length === 0) return;
    onStartDrill(`关键词专练：「${keyword.trim()}」`, matches);
    onClose();
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      if (matches.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % matches.length);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (matches.length === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + matches.length) % matches.length);
      return;
    }
    if (e.key === 'Home') {
      if (matches.length === 0) return;
      e.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (e.key === 'End') {
      if (matches.length === 0) return;
      e.preventDefault();
      setActiveIndex(matches.length - 1);
      return;
    }
    if (e.key === 'Enter') {
      if ((e.metaKey || e.ctrlKey) && matches.length > 0) {
        e.preventDefault();
        handleOpenAllMatches();
        return;
      }
      if (activeQuestion) {
        e.preventDefault();
        handleOpenQuestion(activeQuestion);
      }
      return;
    }
    if (e.key === 'Escape' && keyword) {
      e.preventDefault();
      e.stopPropagation();
      setKeyword('');
      setActiveIndex(0);
    }
  };

  return (
    <div className="flex max-h-[78vh] flex-col">
      {/* Command Bar Input */}
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <Search aria-hidden="true" className="size-4 shrink-0 text-zinc-400 dark:text-zinc-500" />
        <label className="sr-only" htmlFor={inputId}>
          全局搜题
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          role="combobox"
          aria-autocomplete="list"
          aria-controls={listboxId}
          aria-expanded={true}
          aria-activedescendant={highlighted >= 0 ? optionId(highlighted) : undefined}
          autoComplete="off"
          spellCheck={false}
          value={keyword}
          onChange={(e) => {
            setKeyword(e.target.value);
            setActiveIndex(0);
          }}
          onKeyDown={handleInputKeyDown}
          placeholder="输入概念关键词全局搜题（如：剩余价值、实践、群众路线）..."
          className="h-full min-w-0 flex-1 bg-transparent text-base text-zinc-950 outline-none placeholder:text-zinc-400 sm:text-sm dark:text-zinc-50 dark:placeholder:text-zinc-500"
        />

        {keyword && (
          <button
            type="button"
            onClick={() => {
              setKeyword('');
              setActiveIndex(0);
              inputRef.current?.focus();
            }}
            className={cn(
              'inline-flex h-6 shrink-0 items-center gap-1 rounded-md border border-zinc-200 bg-zinc-50 px-2 text-[11px] font-medium text-zinc-600 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-50',
              FOCUS_RING,
            )}
          >
            <span>清空</span>
          </button>
        )}

        <button
          type="button"
          onClick={onClose}
          aria-label="关闭搜索弹窗"
          className={cn(
            'flex size-7 shrink-0 items-center justify-center rounded-full text-zinc-400 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-500 dark:hover:bg-zinc-900 dark:hover:text-zinc-50',
            FOCUS_RING,
          )}
        >
          <X aria-hidden="true" className="size-4" />
        </button>
      </div>

      {/* Type Filter Badges & Batch Action */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/60 px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900/40">
        <div className="flex flex-wrap items-center gap-1.5" role="group" aria-label="按题型筛选">
          {TYPE_FILTERS.map((f) => {
            const active = typeFilter === f.id;
            const count = typeCounts[f.id];
            return (
              <button
                key={f.id}
                type="button"
                aria-pressed={active}
                onClick={() => {
                  setTypeFilter(f.id);
                  setActiveIndex(0);
                  inputRef.current?.focus();
                }}
                className={cn(
                  'inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[11px] font-medium tabular-nums transition-colors duration-150 ease-out',
                  FOCUS_RING,
                  active
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'border border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-100',
                )}
              >
                <span>{f.label}</span>
                {keyword.trim() && (
                  <span
                    className={cn(
                      'text-[10px]',
                      active ? 'text-white/75 dark:text-zinc-950/70' : 'text-zinc-400',
                    )}
                  >
                    {count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {keyword.trim() && matches.length > 0 && (
          <Button size="xs" onClick={handleOpenAllMatches}>
            <Play aria-hidden="true" className="size-3 fill-current" />
            <span>集中刷这 {matches.length} 题</span>
          </Button>
        )}
      </div>

      {/* Results List */}
      <div
        ref={listRef}
        id={listboxId}
        role="listbox"
        aria-label="搜题结果"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2"
      >
        {!keyword.trim() ? (
          <div className="px-4 py-10 text-center">
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              支持多关键词空格组合搜索，检索范围涵盖全部题库共{' '}
              <span className="font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                {questions.length}
              </span>{' '}
              题。
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-1.5">
              {HOT_KEYWORDS.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    setKeyword(tag);
                    setActiveIndex(0);
                    inputRef.current?.focus();
                  }}
                  className={cn(
                    'rounded-full border border-zinc-200 bg-zinc-50 px-3 py-1 text-xs font-medium text-zinc-700 transition-colors duration-150 hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-50',
                    FOCUS_RING,
                  )}
                >
                  {tag}
                </button>
              ))}
            </div>
          </div>
        ) : matches.length === 0 ? (
          <div className="p-2">
            <EmptyState
              icon={Search}
              title={`未找到包含「${keyword.trim()}」的题目`}
              description="尝试缩短关键词、切换题型筛选，或用空格分隔多个核心词。"
              className="border-none py-8"
            />
          </div>
        ) : (
          <div className="space-y-1">
            {allMatches.length >= 60 && matches.length === 60 && (
              <div className="px-2.5 py-1 text-[11px] text-zinc-400 tabular-nums dark:text-zinc-500">
                最多展示前 60 条匹配结果
              </div>
            )}

            {matches.map((q, idx) => {
              const isSelected = idx === highlighted;
              return (
                <div
                  key={q.id}
                  id={optionId(idx)}
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => handleOpenQuestion(q)}
                  onPointerMove={(e) => {
                    if (e.pointerType === 'mouse' && idx !== highlighted) {
                      setActiveIndex(idx);
                    }
                  }}
                  className={cn(
                    'group cursor-pointer rounded-xl px-3 py-2.5 transition-colors duration-150 ease-out',
                    isSelected
                      ? 'bg-zinc-100 dark:bg-zinc-800/80'
                      : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/60',
                  )}
                >
                  <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    <Badge variant={isSelected ? 'default' : 'subtle'} size="sm">
                      {q.type === 'judge' ? '判断' : q.type === 'single' ? '单选' : '多选'}
                    </Badge>
                    <span className="truncate">
                      {q.mergedBankNames ? q.mergedBankNames.join(' · ') : q.bankName}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{q.chapterTitle}</span>

                    <div className="ml-auto flex items-center gap-2">
                      <span className="font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                        答案 {q.answerStr}
                      </span>
                      {isSelected && (
                        <CornerDownLeft
                          aria-hidden="true"
                          className="size-3.5 text-zinc-500 dark:text-zinc-400"
                        />
                      )}
                    </div>
                  </div>

                  <p className="text-sm leading-relaxed text-zinc-900 dark:text-zinc-100">
                    <HighlightedStem text={q.stem} terms={terms} />
                  </p>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Footer Keyboard Hints */}
      <div className="hidden shrink-0 flex-wrap items-center justify-between gap-2 border-t border-zinc-200 px-4 py-2.5 text-[11px] text-zinc-500 sm:flex dark:border-zinc-800 dark:text-zinc-400">
        <span className="flex items-center gap-1.5">
          <Kbd>↑</Kbd>
          <Kbd>↓</Kbd>
          <span className="mr-1.5">导航</span>
          <Kbd>↵</Kbd>
          <span>定位刷题</span>
          {matches.length > 1 && (
            <span className="hidden items-center gap-1 sm:inline-flex">
              <span aria-hidden="true" className="mx-1">
                ·
              </span>
              <Kbd>⌘↵</Kbd>
              <span>刷全部匹配</span>
            </span>
          )}
        </span>
        <span className="flex items-center gap-1.5">
          <Kbd>esc</Kbd>
          <span>{keyword ? '清空 / 关闭' : '关闭'}</span>
        </span>
      </div>
    </div>
  );
};

export const SearchModal: React.FC<SearchModalProps> = ({
  open,
  questions,
  onClose,
  onStartDrill,
}) => {
  return (
    <Dialog open={open} onClose={onClose} size="lg" align="top" showCloseButton={false}>
      {open && (
        <SearchModalContent questions={questions} onClose={onClose} onStartDrill={onStartDrill} />
      )}
    </Dialog>
  );
};
