import {
  ArrowUpRight,
  CheckCircle2,
  Flag,
  Loader2,
  RefreshCw,
  Sparkles,
  ThumbsUp,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { ApiError, type ErrataReportDTO, fetchMyErrataReports } from '../../api';
import { Badge, Button, Drawer, EmptyState, InlineAlert } from '../../components/bui';
import type { CourseId, Question } from '../../types';
import { ERRATA_CATEGORY_LABELS } from './constants';

export interface MyReportsDrawerProps {
  open: boolean;
  onClose: () => void;
  unreadIds?: Set<number>;
  getQuestionById?: (courseId: CourseId, questionId: string) => Question | undefined;
  onJumpToQuestion?: (courseId: CourseId, questionId: string) => void;
  onViewed?: () => void;
}

const STATUS_META: Record<
  string,
  { label: string; variant: 'success' | 'warning' | 'subtle' | 'outline'; stepText: string }
> = {
  resolved_patched: {
    label: '已采纳并热更',
    variant: 'success',
    stepText: '已提交 → 核实通过 → 全网已热修',
  },
  open: {
    label: '核实中',
    variant: 'warning',
    stepText: '已提交 → 管理员核实中',
  },
  rejected: {
    label: '已核查回复',
    variant: 'subtle',
    stepText: '已提交 → 核查完毕（维持原题）',
  },
  duplicate: {
    label: '已合并处理',
    variant: 'outline',
    stepText: '已提交 → 已合并至同题工单',
  },
};

const COURSE_NAME: Record<string, string> = {
  mayuan: '马原',
  xigai: '习概',
  shigang: '史纲',
  maogai: '毛概',
  sixiu: '思修',
};

function formatDate(tsMs: number): string {
  if (!tsMs) return '';
  return new Date(tsMs).toLocaleString('zh-CN', {
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const MyReportsDrawer: React.FC<MyReportsDrawerProps> = ({
  open,
  onClose,
  unreadIds,
  getQuestionById,
  onJumpToQuestion,
  onViewed,
}) => {
  const [reports, setReports] = useState<ErrataReportDTO[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const handleRefresh = useCallback(() => {
    setLoading(true);
    setError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetchMyErrataReports(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setReports(res.reports ?? []);
          setError(null);
          onViewed?.();
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof ApiError ? err.message : '加载纠错记录失败');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [open, reloadNonce, onViewed]);

  const adoptedCount = reports.filter((r) => r.status === 'resolved_patched').length;
  const totalAgrees = reports.reduce((acc, r) => acc + (r.agreeCount ?? 0), 0);

  return (
    <Drawer
      open={open}
      onClose={onClose}
      side="right"
      title="我的错题纠错记录"
      description={
        adoptedCount > 0 ? `已采纳并全网热更 ${adoptedCount} 题` : '提交的题目纠错及热更进度'
      }
      className="w-[420px] max-w-[94vw]"
      footer={
        <div className="flex items-center justify-between">
          <span className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
            共 {reports.length} 条记录
          </span>
          <Button
            variant="outline"
            size="xs"
            onClick={handleRefresh}
            disabled={loading}
            className="gap-1.5"
          >
            <RefreshCw aria-hidden="true" className={loading ? 'size-3 animate-spin' : 'size-3'} />
            <span>刷新</span>
          </Button>
        </div>
      }
    >
      <div className="space-y-3 p-4 sm:p-5">
        {reports.length > 0 && (
          <div className="rounded-2xl border border-zinc-200 bg-zinc-50/80 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
            <div className="mb-2 flex items-center justify-between gap-2">
              <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                我的纠错贡献
              </span>
              {adoptedCount >= 1 && (
                <Badge variant="success" size="sm" className="gap-1">
                  <Sparkles aria-hidden="true" className="size-3" />
                  <span>题库共建者</span>
                </Badge>
              )}
            </div>
            <div className="grid grid-cols-3 gap-2 text-center tabular-nums">
              <div className="rounded-xl bg-white py-2 dark:bg-zinc-950">
                <div className="text-base font-bold text-zinc-950 dark:text-zinc-50">
                  {reports.length}
                </div>
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">累计反馈</div>
              </div>
              <div className="rounded-xl bg-white py-2 dark:bg-zinc-950">
                <div className="text-base font-bold text-emerald-600 dark:text-emerald-400">
                  {adoptedCount}
                </div>
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">已采纳热修</div>
              </div>
              <div className="rounded-xl bg-white py-2 dark:bg-zinc-950">
                <div className="text-base font-bold text-zinc-950 dark:text-zinc-50">
                  {totalAgrees}
                </div>
                <div className="text-[10px] text-zinc-500 dark:text-zinc-400">同学赞成</div>
              </div>
            </div>
          </div>
        )}

        {error && (
          <InlineAlert
            tone="danger"
            description={error}
            onDismiss={() => setError(null)}
            className="p-3"
          />
        )}

        {loading && reports.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-500">
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            <span>正在加载…</span>
          </div>
        ) : reports.length === 0 ? (
          <EmptyState
            icon={Flag}
            title="暂无纠错记录"
            description="刷题时在解析卡片点击「报错」，即可帮助全站修正错题与教材新表述。"
          />
        ) : (
          <div className="space-y-2.5">
            {reports.map((rep) => {
              const statusMeta = STATUS_META[rep.status] ?? {
                label: rep.status,
                variant: 'subtle' as const,
                stepText: '',
              };
              const isUnread = Boolean(unreadIds?.has(rep.id));
              const linkedQ = getQuestionById?.(rep.courseId, rep.questionId);
              const isAdopted = rep.status === 'resolved_patched';

              return (
                <div
                  key={rep.id}
                  className={
                    isUnread
                      ? 'rounded-xl border border-emerald-300 bg-emerald-50/20 p-3 text-xs dark:border-emerald-500/40 dark:bg-emerald-500/5'
                      : 'rounded-xl border border-zinc-200 bg-white p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950'
                  }
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" size="sm">
                        {COURSE_NAME[rep.courseId] ?? rep.courseId}
                      </Badge>
                      <Badge variant="subtle" size="sm">
                        {ERRATA_CATEGORY_LABELS[rep.category] ?? rep.category}
                      </Badge>
                      {isUnread && (
                        <Badge variant="success" size="sm">
                          新进展
                        </Badge>
                      )}
                    </div>
                    <Badge variant={statusMeta.variant} size="sm" className="gap-1">
                      {isAdopted && <CheckCircle2 aria-hidden="true" className="size-3" />}
                      <span>{statusMeta.label}</span>
                    </Badge>
                  </div>

                  {statusMeta.stepText && (
                    <div className="mt-1.5 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                      {statusMeta.stepText}
                    </div>
                  )}

                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                    <span className="bui-mono truncate">{rep.questionId}</span>
                    <span className="shrink-0 tabular-nums">
                      {rep.resolvedAt ? `处理于 ${formatDate(rep.resolvedAt)}` : formatDate(rep.createdAt)}
                    </span>
                  </div>

                  {linkedQ?.stem && (
                    <p className="mt-1.5 line-clamp-2 rounded-lg bg-zinc-50 px-2.5 py-1.5 text-[11px] leading-relaxed text-zinc-600 dark:bg-zinc-900/70 dark:text-zinc-400">
                      原题：{linkedQ.stem}
                    </p>
                  )}

                  {rep.suggestedAnswer && (
                    <p className="mt-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                      我的建议答案：
                      <span className="bui-mono font-semibold text-zinc-950 dark:text-zinc-50">
                        {rep.suggestedAnswer}
                      </span>
                    </p>
                  )}

                  {rep.detail && (
                    <p className="mt-1.5 whitespace-pre-wrap break-words leading-relaxed text-zinc-700 dark:text-zinc-300">
                      {rep.detail}
                    </p>
                  )}

                  {rep.adminReply && (
                    <div
                      className={
                        isAdopted
                          ? 'mt-2 rounded-lg border border-emerald-200/80 bg-emerald-50/70 px-2.5 py-1.5 text-[11px] text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200'
                          : 'mt-2 rounded-lg border border-zinc-200/80 bg-zinc-50 px-2.5 py-1.5 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300'
                      }
                    >
                      <span className="font-semibold">管理员回复：</span>
                      {rep.adminReply}
                    </div>
                  )}

                  {((rep.agreeCount ?? 0) > 0 || onJumpToQuestion) && (
                    <div className="mt-2 flex items-center justify-between gap-2 pt-1">
                      <span className="inline-flex items-center gap-1 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                        {(rep.agreeCount ?? 0) > 0 && (
                          <>
                            <ThumbsUp aria-hidden="true" className="size-3 text-emerald-600 dark:text-emerald-400" />
                            <span>已有 {rep.agreeCount} 位同学赞成</span>
                          </>
                        )}
                      </span>
                      {onJumpToQuestion && (
                        <Button
                          variant="ghost"
                          size="xs"
                          onClick={() => {
                            onClose();
                            onJumpToQuestion(rep.courseId, rep.questionId);
                          }}
                          className="gap-1 text-zinc-700 dark:text-zinc-300"
                        >
                          <span>去重刷此题</span>
                          <ArrowUpRight aria-hidden="true" className="size-3" />
                        </Button>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>
    </Drawer>
  );
};
