import { CheckCircle2, Flag, Loader2, RefreshCw } from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { ApiError, type ErrataReportDTO, fetchMyErrataReports } from '../../api';
import { Badge, Button, Drawer, EmptyState, InlineAlert } from '../../components/bui';
import { ERRATA_CATEGORY_LABELS } from './constants';

export interface MyReportsDrawerProps {
  open: boolean;
  onClose: () => void;
}

const STATUS_META: Record<
  string,
  { label: string; variant: 'success' | 'warning' | 'subtle' | 'outline' }
> = {
  resolved_patched: { label: '已采纳并热更', variant: 'success' },
  open: { label: '核实中', variant: 'warning' },
  rejected: { label: '未采纳', variant: 'subtle' },
  duplicate: { label: '已合并处理', variant: 'outline' },
};

const COURSE_NAME: Record<string, string> = {
  mayuan: '马原',
  xigai: '习概',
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

export const MyReportsDrawer: React.FC<MyReportsDrawerProps> = ({ open, onClose }) => {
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
  }, [open, reloadNonce]);

  const adoptedCount = reports.filter((r) => r.status === 'resolved_patched').length;

  return (
    <Drawer
      open={open}
      onClose={onClose}
      side="right"
      title="我的错题纠错记录"
      description={
        adoptedCount > 0 ? `已采纳并全网热更 ${adoptedCount} 题` : '提交的题目纠错及热更进度'
      }
      className="w-96 max-w-[92vw]"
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
              };
              return (
                <div
                  key={rep.id}
                  className="rounded-xl border border-zinc-200 bg-white p-3 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" size="sm">
                        {COURSE_NAME[rep.courseId] ?? rep.courseId}
                      </Badge>
                      <Badge variant="subtle" size="sm">
                        {ERRATA_CATEGORY_LABELS[rep.category] ?? rep.category}
                      </Badge>
                    </div>
                    <Badge variant={statusMeta.variant} size="sm">
                      {rep.status === 'resolved_patched' && (
                        <CheckCircle2 aria-hidden="true" className="size-3" />
                      )}
                      <span>{statusMeta.label}</span>
                    </Badge>
                  </div>

                  <div className="mt-1.5 flex items-center justify-between gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                    <span className="bui-mono truncate">{rep.questionId}</span>
                    <span className="shrink-0 tabular-nums">{formatDate(rep.createdAt)}</span>
                  </div>

                  {rep.suggestedAnswer && (
                    <p className="mt-1.5 text-[11px] text-zinc-600 dark:text-zinc-300">
                      建议答案：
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
                    <div className="mt-2 rounded-lg border border-zinc-200/80 bg-zinc-50 px-2.5 py-1.5 text-[11px] text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/60 dark:text-zinc-300">
                      <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                        管理员回复：
                      </span>
                      {rep.adminReply}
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
