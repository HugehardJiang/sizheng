import { ArrowRight, BookOpen, Check, CheckCircle2, Eye, EyeOff, Filter, Lightbulb } from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import {
  KEYWORD_HIGHLIGHT_PRESETS,
  useKeywordHighlight,
} from '../lib/keywordHighlight';
import { FOCUS_RING, prefersReducedMotion } from '../lib/motion';
import { cn } from '../lib/utils';
import type { SectionMeta, SectionNote } from '../types';
import { parseClozeSegments } from '../utils/notesLoader';
import { playSoftClick } from '../utils/sound';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardHeader,
  EmptyState,
  InlineAlert,
  Spoiler,
} from './bui';

interface NotesCardProps {
  chapterTitle?: string;
  section: SectionMeta;
  note: SectionNote | undefined;
  totalQuestions: number;
  masteredPoints: Record<string, boolean>;
  soundEnabled: boolean;
  highlightPointId?: string | null;
  onToggleMasteredPoint: (pointId: string) => void;
  onStartPractice: () => void;
  onClozeModeChange?: (enabled: boolean) => void;
  onClozeRevealed?: () => void;
}

const CN_NUMERALS = [
  '零',
  '一',
  '二',
  '三',
  '四',
  '五',
  '六',
  '七',
  '八',
  '九',
  '十',
  '十一',
  '十二',
  '十三',
  '十四',
  '十五',
  '十六',
  '十七',
  '十八',
  '十九',
  '二十',
];

export const NotesCard: React.FC<NotesCardProps> = React.memo(
  ({
    chapterTitle,
    section,
    note,
    totalQuestions,
    masteredPoints,
    soundEnabled,
    highlightPointId,
    onToggleMasteredPoint,
    onStartPractice,
    onClozeModeChange,
    onClozeRevealed,
  }) => {
    const [clozeMode, setClozeMode] = useState(false);
    const [onlyUnmastered, setOnlyUnmastered] = useState(false);
    const [revealedKeys, setRevealedKeys] = useState<Record<string, boolean>>({});
    const [kwHighlight, setKwHighlight] = useKeywordHighlight();

    useEffect(() => {
      if (!highlightPointId) return;
      const el = document.getElementById(`note-point-${highlightPointId}`);
      if (el) {
        el.scrollIntoView({
          behavior: prefersReducedMotion() ? 'auto' : 'smooth',
          block: 'center',
        });
      }
    }, [highlightPointId]);

    const parsedPoints = useMemo(() => {
      if (!note) return [];
      return note.points.map((pt, origIdx) => ({
        point: pt,
        origIdx,
        segments: parseClozeSegments(pt.id, pt.content),
      }));
    }, [note]);

    const visibleParsedPoints = useMemo(() => {
      if (!onlyUnmastered) return parsedPoints;
      return parsedPoints.filter(
        ({ point: pt }) => !masteredPoints[pt.id] || pt.id === highlightPointId,
      );
    }, [parsedPoints, onlyUnmastered, masteredPoints, highlightPointId]);

    const { clozeKeys, totalClozes } = useMemo(() => {
      const keys: string[] = [];
      for (const { segments } of visibleParsedPoints) {
        for (const seg of segments) {
          if (seg.type === 'cloze') keys.push(seg.key);
        }
      }
      return { clozeKeys: keys, totalClozes: keys.length };
    }, [visibleParsedPoints]);

    const revealedCount = useMemo(() => {
      let revealed = 0;
      for (const key of clozeKeys) {
        if (revealedKeys[key]) revealed += 1;
      }
      return revealed;
    }, [clozeKeys, revealedKeys]);

    const pointsCount = note?.points.length ?? 0;
    const masteredCount = useMemo(
      () => (note?.points ?? []).filter((pt) => masteredPoints[pt.id]).length,
      [note, masteredPoints],
    );
    const unmasteredCount = Math.max(0, pointsCount - masteredCount);
    const allMastered = pointsCount > 0 && masteredCount === pointsCount;
    const masteryPct = pointsCount > 0 ? Math.round((masteredCount / pointsCount) * 100) : 0;

    const handleSpoilerChange = (key: string, revealed: boolean) => {
      playSoftClick(soundEnabled);
      setRevealedKeys((prev) => {
        if (revealed) return { ...prev, [key]: true };
        const next = { ...prev };
        delete next[key];
        return next;
      });
      if (revealed) {
        onClozeRevealed?.();
      }
    };

    const revealAll = () => {
      if (clozeKeys.length === 0) return;
      playSoftClick(soundEnabled);
      const all: Record<string, boolean> = {};
      for (const key of clozeKeys) {
        all[key] = true;
      }
      setRevealedKeys(all);
    };

    const hideAll = () => {
      playSoftClick(soundEnabled);
      setRevealedKeys({});
    };

    const sectionLabel = chapterTitle
      ? `${chapterTitle} · 第${CN_NUMERALS[section.index] || section.index}节`
      : `第${CN_NUMERALS[section.index] || section.index}节`;

    return (
      <Card radius="2xl" surface="default" className="bui-enter overflow-hidden">
        <CardHeader className="gap-3 p-3 pb-3 sm:gap-4 sm:p-5 sm:pb-4">
          <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap sm:items-start sm:justify-between">
            <div className="min-w-0 sm:min-w-[240px] sm:flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <Badge variant="outline" size="sm">
                  {sectionLabel}
                </Badge>
                {pointsCount > 0 && (
                  <Badge variant={allMastered ? 'success' : 'subtle'} size="sm">
                    已掌握 {masteredCount}/{pointsCount}
                  </Badge>
                )}
              </div>

              <h2 className="mt-2 text-lg font-semibold tracking-tight text-zinc-950 sm:mt-2.5 sm:text-xl dark:text-zinc-50">
                {note?.title || section.title}
              </h2>

              {note?.overview && (
                <p className="mt-1.5 max-w-3xl text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {note.overview}
                </p>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap sm:items-center">
              <Button
                data-tour="cloze-toggle"
                variant={clozeMode ? 'secondary' : 'outline'}
                size="sm"
                aria-pressed={clozeMode}
                onClick={() => {
                  playSoftClick(soundEnabled);
                  const next = !clozeMode;
                  setClozeMode(next);
                  setRevealedKeys({});
                  onClozeModeChange?.(next);
                }}
                className={cn(
                  'h-9 touch-manipulation justify-center gap-1.5 sm:h-8',
                  clozeMode &&
                    'border border-zinc-900 bg-zinc-900 text-zinc-50 hover:bg-zinc-800 dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-900 dark:hover:bg-zinc-200',
                )}
              >
                {clozeMode ? (
                  <EyeOff aria-hidden="true" className="size-3.5" />
                ) : (
                  <Eye aria-hidden="true" className="size-3.5" />
                )}
                <span>{clozeMode ? '挖空自测：开' : '挖空自测'}</span>
              </Button>

              {totalQuestions > 0 && (
                <Button
                  data-tour="start-practice"
                  variant="default"
                  size="sm"
                  onClick={onStartPractice}
                  className="h-9 touch-manipulation justify-center gap-1.5 sm:h-8"
                >
                  <span>开始本节刷题 ({totalQuestions})</span>
                  <ArrowRight aria-hidden="true" className="size-3.5" />
                </Button>
              )}
            </div>
          </div>

          {/* Point Mastery Progress Hairline + Keyword Highlight Swatch Bar */}
          <div className="flex flex-wrap items-center justify-between gap-2.5 pt-1">
            {pointsCount > 0 ? (
              <div className="flex min-w-[140px] flex-1 items-center gap-2.5">
                <div className="h-1 flex-1 overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-900">
                  <div
                    className={cn(
                      'h-full rounded-full transition-[width] duration-500 ease-[cubic-bezier(0.23,1,0.32,1)]',
                      allMastered
                        ? 'bg-emerald-500 dark:bg-emerald-400'
                        : 'bg-zinc-900 dark:bg-zinc-100',
                    )}
                    style={{ width: `${masteryPct}%` }}
                  />
                </div>
                <span className="shrink-0 text-[11px] font-medium tabular-nums text-zinc-500 dark:text-zinc-400">
                  {masteryPct}%
                </span>
              </div>
            ) : (
              <div />
            )}

            <div className="flex flex-wrap items-center gap-2">
              {masteredCount > 0 && (
                <button
                  type="button"
                  aria-pressed={onlyUnmastered}
                  onClick={() => {
                    playSoftClick(soundEnabled);
                    setOnlyUnmastered((v) => !v);
                  }}
                  className={cn(
                    'inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium tabular-nums transition-colors duration-150',
                    onlyUnmastered
                      ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                      : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-100',
                    FOCUS_RING,
                  )}
                >
                  <Filter aria-hidden="true" className="size-3" />
                  <span>
                    {onlyUnmastered
                      ? `仅看未掌握 (${unmasteredCount})`
                      : `隐藏已掌握 (${masteredCount})`}
                  </span>
                </button>
              )}

              <div
                role="radiogroup"
                aria-label="关键词高亮配色"
                className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-zinc-200/80 bg-zinc-50/80 px-2.5 py-1 dark:border-zinc-800 dark:bg-zinc-900/60"
              >
                <span className="mr-0.5 text-[11px] text-zinc-500 dark:text-zinc-400">高亮</span>
                {KEYWORD_HIGHLIGHT_PRESETS.map((preset) => {
                  const active = kwHighlight === preset.id;
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      role="radio"
                      aria-checked={active}
                      aria-label={preset.label}
                      title={`关键词高亮：${preset.label}`}
                      onClick={() => {
                        playSoftClick(soundEnabled);
                        setKwHighlight(preset.id);
                      }}
                      className={cn(
                        'size-4 cursor-pointer rounded-full transition-transform duration-150 hover:scale-110',
                        preset.swatchClass,
                        active
                          ? 'ring-2 ring-zinc-900 ring-offset-1 ring-offset-white dark:ring-zinc-100 dark:ring-offset-zinc-900'
                          : 'opacity-70 hover:opacity-100',
                        FOCUS_RING,
                      )}
                    />
                  );
                })}
              </div>
            </div>
          </div>
        </CardHeader>

        <div className="border-t border-zinc-200 dark:border-zinc-800" />

        <CardContent className="space-y-3 px-2.5 pt-3.5 pb-3.5 sm:space-y-4 sm:px-5 sm:pt-5 sm:pb-5">
          {/* Cloze Quick Controls */}
          {clozeMode && visibleParsedPoints.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-zinc-50 px-3 py-2 text-xs sm:px-3.5 dark:border-zinc-800 dark:bg-zinc-900/60">
              <span className="text-zinc-600 dark:text-zinc-400">
                点击遮罩揭晓关键词，再次点击可重新遮挡默背（已展开{' '}
                <span className="font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                  {revealedCount}/{totalClozes}
                </span>{' '}
                处）
              </span>
              <div className="flex items-center gap-1.5">
                <Button variant="ghost" size="xs" onClick={revealAll}>
                  全部展开
                </Button>
                <Button variant="ghost" size="xs" onClick={hideAll}>
                  全部隐藏
                </Button>
              </div>
            </div>
          )}

          {/* Editorial Points */}
          {parsedPoints.length > 0 ? (
            visibleParsedPoints.length === 0 ? (
              <EmptyState
                icon={CheckCircle2}
                title={`本节全部 ${pointsCount} 个考点已掌握`}
                description="考前可一键切回全部要点复查，或直接进入本节刷题检验记忆。"
                action={
                  <div className="flex flex-wrap items-center justify-center gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => setOnlyUnmastered(false)}
                    >
                      查看全部要点
                    </Button>
                    {totalQuestions > 0 && (
                      <Button variant="default" size="sm" onClick={onStartPractice}>
                        <span>开始本节刷题 ({totalQuestions})</span>
                        <ArrowRight aria-hidden="true" className="size-3.5" />
                      </Button>
                    )}
                  </div>
                }
                className="border-dashed py-8"
              />
            ) : (
            <div className="space-y-3">
              {visibleParsedPoints.map(({ point: pt, origIdx, segments }) => {
                const isMastered = Boolean(masteredPoints[pt.id]);
                const isHighlighted = highlightPointId === pt.id;
                const cnNum = CN_NUMERALS[origIdx + 1] || String(origIdx + 1);

                return (
                  <article
                    key={pt.id}
                    id={`note-point-${pt.id}`}
                    className={cn(
                      'rounded-xl border px-2.5 py-2.5 transition-[background-color,border-color,box-shadow] duration-300 sm:px-4 sm:py-3.5',
                      isMastered
                        ? 'border-emerald-200 bg-emerald-50/40 dark:border-emerald-900/60 dark:bg-emerald-950/20'
                        : 'border-zinc-200 bg-zinc-50/50 dark:border-zinc-800 dark:bg-zinc-900/40',
                      isHighlighted &&
                        'ring-2 ring-zinc-900 ring-offset-2 ring-offset-white dark:ring-zinc-100 dark:ring-offset-zinc-950',
                    )}
                  >
                    <div className="flex items-start justify-between gap-3">
                      <h3 className="text-sm font-semibold leading-6 text-zinc-950 dark:text-zinc-50">
                        <span className="mr-1.5 tabular-nums text-zinc-400 dark:text-zinc-500">
                          {cnNum}、
                        </span>
                        {pt.heading}
                      </h3>
                      <button
                        type="button"
                        aria-pressed={isMastered}
                        onClick={() => {
                          playSoftClick(soundEnabled);
                          onToggleMasteredPoint(pt.id);
                        }}
                        className={cn(
                          'inline-flex shrink-0 items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors duration-150',
                          isMastered
                            ? 'bg-emerald-600 text-white hover:bg-emerald-700 dark:bg-emerald-500 dark:text-zinc-950 dark:hover:bg-emerald-400'
                            : 'border border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-950 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-600 dark:hover:text-zinc-100',
                          FOCUS_RING,
                        )}
                      >
                        <Check aria-hidden="true" className="size-3" />
                        <span>{isMastered ? '已掌握' : '记住了'}</span>
                      </button>
                    </div>

                    <p className="mt-2 text-sm leading-7 text-zinc-700 dark:text-zinc-300">
                      {segments.map((seg) => {
                        if (seg.type === 'text') {
                          return <React.Fragment key={seg.key}>{seg.value}</React.Fragment>;
                        }
                        if (clozeMode) {
                          return (
                            <Spoiler
                              key={seg.key}
                              data-tour={seg.key === clozeKeys[0] ? 'first-cloze' : undefined}
                              revealed={Boolean(revealedKeys[seg.key])}
                              onRevealedChange={(rev) => handleSpoilerChange(seg.key, rev)}
                              label="隐藏考点关键词，点击或按回车显示"
                              className="mx-0.5"
                            >
                              {seg.value}
                            </Spoiler>
                          );
                        }
                        return (
                          <span
                            key={seg.key}
                            className="bui-kw-highlight mx-0.5 inline"
                          >
                            {seg.value}
                          </span>
                        );
                      })}
                    </p>
                  </article>
                );
              })}
            </div>
            )
          ) : (
            <EmptyState
              icon={BookOpen}
              title="本节暂无背诵要点"
              description="可在右上角「备份与设置」中导入自定义 Markdown 笔记。"
              className="border-dashed py-8"
            />
          )}

          {/* Mnemonics annotation */}
          {note?.mnemonics && note.mnemonics.length > 0 && (
            <InlineAlert
              tone="info"
              title={
                <span className="inline-flex items-center gap-1.5">
                  <Lightbulb aria-hidden="true" className="size-3.5" />
                  <span>易混速记</span>
                </span>
              }
            >
              <div className="mt-1 space-y-1 text-xs leading-relaxed text-zinc-600 dark:text-zinc-400">
                {note.mnemonics.map((m, i) => (
                  <p key={i}>{m}</p>
                ))}
              </div>
            </InlineAlert>
          )}
        </CardContent>
      </Card>
    );
  },
);
