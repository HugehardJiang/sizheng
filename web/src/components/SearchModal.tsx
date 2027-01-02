import {
  ArrowUpRight,
  BookOpen,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Lightbulb,
  Play,
  Search,
  X,
} from 'lucide-react';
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
import type {
  ChapterMeta,
  KnownCourseId,
  Question,
  QuestionType,
  SectionNote,
} from '../types';
import { searchNotePoints, searchQuestions } from '../utils/questionUtils';
import { Badge, Button, Dialog, EmptyState } from './bui';
import { TextbookQuoteBox } from './TextbookQuoteBox';

interface SearchModalProps {
  open: boolean;
  courseId?: KnownCourseId;
  questions: Question[];
  chapters?: ChapterMeta[];
  notesMap?: Record<string, SectionNote>;
  onClose: () => void;
  onStartDrill: (title: string, questions: Question[]) => void;
  onSelectNotePoint?: (sectionId: string, pointId?: string) => void;
}

type SearchScope = 'questions' | 'notes';
type TypeFilter = 'all' | QuestionType;

const TYPE_FILTERS: { id: TypeFilter; label: string }[] = [
  { id: 'all', label: '全部' },
  { id: 'single', label: '单选' },
  { id: 'multiple', label: '多选' },
  { id: 'judge', label: '判断' },
];

const HOT_KEYWORDS_BY_COURSE: Record<KnownCourseId, readonly string[]> = {
  mayuan: [
    '物质与意识',
    '对立统一',
    '实践与认识',
    '剩余价值',
    '社会基本矛盾',
    '资本积累',
    '垄断',
  ],
  xigai: [
    '中国式现代化',
    '高质量发展',
    '新质生产力',
    '全过程人民民主',
    '人类命运共同体',
    '两个结合',
  ],
};

const PLACEHOLDER_BY_COURSE: Record<KnownCourseId, string> = {
  mayuan: '搜马原题目或背诵要点（如：剩余价值、实践、对立统一）...',
  xigai: '搜习概题目或背诵要点（如：中国式现代化、新质生产力、两个结合）...',
};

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
            className="rounded-xs bg-amber-200/75 px-0.5 font-semibold text-zinc-950 dark:bg-amber-400/25 dark:text-amber-100"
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
  courseId = 'mayuan',
  questions,
  chapters = [],
  notesMap = {},
  onClose,
  onStartDrill,
  onSelectNotePoint,
}) => {
  const uid = useId();
  const inputId = `${uid}-input`;
  const listboxId = `${uid}-listbox`;
  const optionId = (index: number) => `${uid}-option-${index}`;

  const [scope, setScope] = useState<SearchScope>('questions');
  const [keyword, setKeyword] = useState('');
  const deferredKeyword = useDeferredValue(keyword);
  const [typeFilter, setTypeFilter] = useState<TypeFilter>('all');
  const [activeIndex, setActiveIndex] = useState(0);
  const [expandedQuestionId, setExpandedQuestionId] = useState<string | null>(null);

  const inputRef = useRef<HTMLInputElement | null>(null);
  const listRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const id = window.setTimeout(() => inputRef.current?.focus(), 30);
    return () => window.clearTimeout(id);
  }, []);

  const hotKeywords = HOT_KEYWORDS_BY_COURSE[courseId] ?? HOT_KEYWORDS_BY_COURSE.mayuan;
  const placeholder = PLACEHOLDER_BY_COURSE[courseId] ?? PLACEHOLDER_BY_COURSE.mayuan;
  const canSearchNotes = chapters.length > 0 && Boolean(onSelectNotePoint);

  const terms = useMemo(
    () => deferredKeyword.trim().toLowerCase().split(/\s+/).filter(Boolean),
    [deferredKeyword],
  );

  const allMatches = useMemo(
    () => searchQuestions(questions, deferredKeyword, 180),
    [questions, deferredKeyword],
  );

  const noteMatches = useMemo(
    () => (canSearchNotes ? searchNotePoints(chapters, notesMap, deferredKeyword, 40) : []),
    [canSearchNotes, chapters, notesMap, deferredKeyword],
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

  const activeListLength = scope === 'questions' ? matches.length : noteMatches.length;
  const highlighted = activeListLength > 0 ? Math.min(activeIndex, activeListLength - 1) : -1;
  const activeQuestion = scope === 'questions' && highlighted >= 0 ? matches[highlighted] : undefined;
  const activeNoteHit = scope === 'notes' && highlighted >= 0 ? noteMatches[highlighted] : undefined;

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

  const handleJumpNote = (sectionId: string, pointId: string) => {
    onSelectNotePoint?.(sectionId, pointId);
    onClose();
  };

  const handleInputKeyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'ArrowDown') {
      if (activeListLength === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % activeListLength);
      return;
    }
    if (e.key === 'ArrowUp') {
      if (activeListLength === 0) return;
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + activeListLength) % activeListLength);
      return;
    }
    if (e.key === 'Home') {
      if (activeListLength === 0) return;
      e.preventDefault();
      setActiveIndex(0);
      return;
    }
    if (e.key === 'End') {
      if (activeListLength === 0) return;
      e.preventDefault();
      setActiveIndex(activeListLength - 1);
      return;
    }
    if (e.key === 'Enter') {
      if (scope === 'questions') {
        if ((e.metaKey || e.ctrlKey) && matches.length > 0) {
          e.preventDefault();
          handleOpenAllMatches();
          return;
        }
        if (activeQuestion) {
          e.preventDefault();
          if (expandedQuestionId === activeQuestion.id) {
            handleOpenQuestion(activeQuestion);
          } else {
            setExpandedQuestionId(activeQuestion.id);
          }
        }
      } else if (activeNoteHit) {
        e.preventDefault();
        handleJumpNote(activeNoteHit.sectionId, activeNoteHit.pointId);
      }
      return;
    }
    if (e.key === 'Escape' && keyword) {
      e.preventDefault();
      e.stopPropagation();
      setKeyword('');
      setExpandedQuestionId(null);
      setActiveIndex(0);
    }
  };

  return (
    <div className="flex max-h-[82vh] flex-col">
      {/* Command Bar Input */}
      <div className="flex h-12 shrink-0 items-center gap-2.5 border-b border-zinc-200 px-4 dark:border-zinc-800">
        <Search aria-hidden="true" className="size-4 shrink-0 text-zinc-400 dark:text-zinc-500" />
        <label className="sr-only" htmlFor={inputId}>
          全局搜索题目与背诵要点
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
            setExpandedQuestionId(null);
            setActiveIndex(0);
          }}
          onKeyDown={handleInputKeyDown}
          placeholder={placeholder}
          className="h-full min-w-0 flex-1 bg-transparent text-base text-zinc-950 outline-none placeholder:text-zinc-400 sm:text-sm dark:text-zinc-50 dark:placeholder:text-zinc-500"
        />

        {keyword && (
          <button
            type="button"
            onClick={() => {
              setKeyword('');
              setExpandedQuestionId(null);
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

      {/* Scope Switch + Type Filter Badges & Batch Action */}
      <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-zinc-200 bg-zinc-50/60 px-4 py-2 dark:border-zinc-800 dark:bg-zinc-900/40">
        <div className="flex flex-wrap items-center gap-2">
          {canSearchNotes && (
            <div
              role="tablist"
              aria-label="搜索范围"
              className="inline-flex rounded-full border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-950"
            >
              {(
                [
                  { id: 'questions' as const, label: '题目', count: allMatches.length },
                  { id: 'notes' as const, label: '背诵要点', count: noteMatches.length },
                ] as const
              ).map((tab) => {
                const active = scope === tab.id;
                return (
                  <button
                    key={tab.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => {
                      setScope(tab.id);
                      setActiveIndex(0);
                      inputRef.current?.focus();
                    }}
                    className={cn(
                      'inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium tabular-nums transition-colors duration-150',
                      active
                        ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                        : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                      FOCUS_RING,
                    )}
                  >
                    <span>{tab.label}</span>
                    {keyword.trim() && (
                      <span
                        className={cn(
                          'text-[10px]',
                          active ? 'text-white/75 dark:text-zinc-950/70' : 'text-zinc-400',
                        )}
                      >
                        {tab.count}
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          )}

          {scope === 'questions' && (
            <div className="flex flex-wrap items-center gap-1" role="group" aria-label="按题型筛选">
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
          )}
        </div>

        {scope === 'questions' && keyword.trim() && matches.length > 0 && (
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
        aria-label={scope === 'questions' ? '搜题结果' : '背诵要点搜索结果'}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-1.5 sm:p-2"
      >
        {!keyword.trim() ? (
          <div className="px-4 py-10 text-center">
            <p className="text-xs text-zinc-500 dark:text-zinc-400">
              支持空格组合多关键词，同时检索{' '}
              <span className="font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                {questions.length}
              </span>{' '}
              道题目与全书背诵要点；点击题目可直接展开选项与解析，不打断当前学习。
            </p>
            <div className="mt-4 flex flex-wrap justify-center gap-1.5">
              {hotKeywords.map((tag) => (
                <button
                  key={tag}
                  type="button"
                  onClick={() => {
                    setKeyword(tag);
                    setExpandedQuestionId(null);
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
        ) : scope === 'notes' ? (
          noteMatches.length === 0 ? (
            <div className="p-2">
              <EmptyState
                icon={BookOpen}
                title={`背诵要点中未找到「${keyword.trim()}」`}
                description="可切换到「题目」标签检索题库，或缩短关键词重试。"
                className="border-none py-8"
              />
            </div>
          ) : (
            <div className="space-y-1.5">
              {noteMatches.map((hit, idx) => {
                const isSelected = idx === highlighted;
                return (
                  <div
                    key={`${hit.sectionId}:${hit.pointId}`}
                    id={optionId(idx)}
                    role="option"
                    aria-selected={isSelected}
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => handleJumpNote(hit.sectionId, hit.pointId)}
                    onPointerMove={(e) => {
                      if (e.pointerType === 'mouse' && idx !== highlighted) {
                        setActiveIndex(idx);
                      }
                    }}
                    className={cn(
                      'group cursor-pointer rounded-xl border border-transparent px-3 py-2.5 transition-colors duration-150 ease-out',
                      isSelected
                        ? 'border-zinc-200 bg-zinc-100/90 dark:border-zinc-700 dark:bg-zinc-800/80'
                        : 'hover:bg-zinc-50 dark:hover:bg-zinc-900/60',
                    )}
                  >
                    <div className="mb-1 flex flex-wrap items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                      <div className="flex min-w-0 items-center gap-1.5">
                        <Badge variant="subtle" size="sm">
                          <BookOpen aria-hidden="true" className="size-2.5" />
                          <span>背诵点</span>
                        </Badge>
                        <span className="truncate">
                          {hit.chapterTitle} · {hit.sectionTitle}
                        </span>
                      </div>
                      <span className="inline-flex shrink-0 items-center gap-0.5 font-medium text-zinc-600 dark:text-zinc-300">
                        <span>跳转背诵</span>
                        <ArrowUpRight aria-hidden="true" className="size-3" />
                      </span>
                    </div>
                    <div className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      <HighlightedStem text={hit.heading} terms={terms} />
                    </div>
                    <p className="mt-1 line-clamp-3 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                      <HighlightedStem text={hit.plainContent} terms={terms} />
                    </p>
                  </div>
                );
              })}
            </div>
          )
        ) : matches.length === 0 ? (
          <div className="p-2">
            <EmptyState
              icon={Search}
              title={`未找到包含「${keyword.trim()}」的题目`}
              description="尝试缩短关键词、切换题型筛选，或切换到「背诵要点」检索教材知识点。"
              className="border-none py-8"
            />
          </div>
        ) : (
          <div className="space-y-1.5">
            {allMatches.length >= 60 && matches.length === 60 && (
              <div className="px-2.5 py-1 text-[11px] text-zinc-400 tabular-nums dark:text-zinc-500">
                最多展示前 60 条匹配结果
              </div>
            )}

            {matches.map((q, idx) => {
              const isSelected = idx === highlighted;
              const isExpanded = expandedQuestionId === q.id;
              const isJudge = q.type === 'judge';
              return (
                <div
                  key={q.id}
                  id={optionId(idx)}
                  role="option"
                  aria-selected={isSelected}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => {
                    setActiveIndex(idx);
                    setExpandedQuestionId((prev) => (prev === q.id ? null : q.id));
                  }}
                  onPointerMove={(e) => {
                    if (e.pointerType === 'mouse' && idx !== highlighted) {
                      setActiveIndex(idx);
                    }
                  }}
                  className={cn(
                    'group cursor-pointer rounded-xl border px-2.5 py-2 transition-colors duration-150 ease-out sm:px-3 sm:py-2.5',
                    isExpanded
                      ? 'border-zinc-300 bg-zinc-50/90 dark:border-zinc-700 dark:bg-zinc-900/80'
                      : isSelected
                        ? 'border-transparent bg-zinc-100 dark:bg-zinc-800/80'
                        : 'border-transparent hover:bg-zinc-50 dark:hover:bg-zinc-900/60',
                  )}
                >
                  <div className="mb-1 flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                    <Badge variant={isSelected || isExpanded ? 'default' : 'subtle'} size="sm">
                      {isJudge ? '判断' : q.type === 'single' ? '单选' : '多选'}
                    </Badge>
                    <span className="truncate">
                      {q.mergedBankNames ? q.mergedBankNames.join(' · ') : q.bankName}
                    </span>
                    <span aria-hidden="true">·</span>
                    <span className="truncate">{q.chapterTitle}</span>

                    <div className="ml-auto flex items-center gap-1.5">
                      <span className="font-semibold text-emerald-600 tabular-nums dark:text-emerald-400">
                        答案 {q.answerStr}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          handleOpenQuestion(q);
                        }}
                        className={cn(
                          'inline-flex h-6 items-center gap-0.5 rounded-md border border-zinc-200 bg-white px-2 text-[11px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:text-zinc-950 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-600 dark:hover:text-white',
                          FOCUS_RING,
                        )}
                      >
                        <Play aria-hidden="true" className="size-2.5 fill-current" />
                        <span>刷这题</span>
                      </button>
                      <span
                        aria-hidden="true"
                        className="inline-flex size-5 items-center justify-center text-zinc-400 dark:text-zinc-500"
                      >
                        {isExpanded ? (
                          <ChevronUp className="size-3.5" />
                        ) : (
                          <ChevronDown className="size-3.5" />
                        )}
                      </span>
                    </div>
                  </div>

                  <p className="text-sm leading-relaxed text-zinc-900 dark:text-zinc-100">
                    <HighlightedStem text={q.stem} terms={terms} />
                  </p>

                  {isExpanded && (
                    <div
                      onClick={(e) => e.stopPropagation()}
                      className="mt-2.5 space-y-2 border-t border-zinc-200/80 pt-2.5 dark:border-zinc-800"
                    >
                      <div className="space-y-1">
                        {q.options.map((opt) => {
                          const isAns = q.answer.includes(opt.key);
                          const label = isJudge ? (opt.key === 'T' ? '对' : '错') : opt.key;
                          return (
                            <div
                              key={opt.key}
                              className={cn(
                                'flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs leading-relaxed',
                                isAns
                                  ? 'border-emerald-300/90 bg-emerald-50/75 text-emerald-950 dark:border-emerald-500/35 dark:bg-emerald-950/30 dark:text-emerald-100'
                                  : 'border-zinc-200/70 bg-white/80 text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950/60 dark:text-zinc-300',
                              )}
                            >
                              <span
                                className={cn(
                                  'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded text-[10px] font-semibold',
                                  isAns
                                    ? 'bg-emerald-600 text-white dark:bg-emerald-500 dark:text-zinc-950'
                                    : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400',
                                )}
                              >
                                {label}
                              </span>
                              <span className="min-w-0 flex-1">
                                <HighlightedStem text={opt.text} terms={terms} />
                              </span>
                              {isAns && (
                                <CheckCircle2
                                  aria-hidden="true"
                                  className="mt-0.5 size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400"
                                />
                              )}
                            </div>
                          );
                        })}
                      </div>

                      {q.explanation && (
                        <div className="rounded-lg border border-zinc-200/80 bg-white/85 px-3 py-2 text-xs leading-relaxed text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950/70 dark:text-zinc-300">
                          <div className="mb-1 flex items-center gap-1 font-semibold text-zinc-900 dark:text-zinc-100">
                            <Lightbulb aria-hidden="true" className="size-3 text-amber-500" />
                            <span>题目解析</span>
                          </div>
                          <p>
                            <HighlightedStem text={q.explanation} terms={terms} />
                          </p>
                        </div>
                      )}

                      {q.textbookQuote && (
                        <TextbookQuoteBox
                          textbookQuote={q.textbookQuote}
                          options={q.options}
                          answer={q.answer}
                          isJudge={isJudge}
                          compact
                        />
                      )}

                      <div className="flex flex-wrap items-center justify-end gap-2 pt-0.5">
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => setExpandedQuestionId(null)}
                        >
                          收起预览
                        </Button>
                        <Button size="xs" onClick={() => handleOpenQuestion(q)}>
                          <Play aria-hidden="true" className="size-3 fill-current" />
                          <span>进入单题练习</span>
                        </Button>
                      </div>
                    </div>
                  )}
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
          <span>{scope === 'questions' ? '展开预览 / 再次回车刷题' : '跳转背诵要点'}</span>
          {scope === 'questions' && matches.length > 1 && (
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
  courseId,
  questions,
  chapters,
  notesMap,
  onClose,
  onStartDrill,
  onSelectNotePoint,
}) => {
  return (
    <Dialog open={open} onClose={onClose} size="lg" align="top" showCloseButton={false}>
      {open && (
        <SearchModalContent
          courseId={courseId}
          questions={questions}
          chapters={chapters}
          notesMap={notesMap}
          onClose={onClose}
          onStartDrill={onStartDrill}
          onSelectNotePoint={onSelectNotePoint}
        />
      )}
    </Dialog>
  );
};
