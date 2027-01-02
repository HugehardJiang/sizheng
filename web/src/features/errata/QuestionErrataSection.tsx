import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Flag,
  Loader2,
  ThumbsDown,
  ThumbsUp,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import {
  ApiError,
  type ErrataReportDTO,
  type ErrataVoteChoice,
  fetchQuestionErrata,
  voteErrataReport,
} from '../../api';
import { Badge, Button, InlineAlert } from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { Question } from '../../types';
import { useAuth } from '../auth/AuthContext';
import { ERRATA_CATEGORY_LABELS } from './constants';
import { ErrataReportDialog } from './ErrataReportDialog';

export interface QuestionErrataSectionProps {
  courseId: string;
  question: Question;
  openCount?: number;
  isDisputed?: boolean;
  onRequireAuth?: () => void;
  onReportSubmitted?: () => void;
  className?: string;
}

function formatErrataTime(tsMs: number): string {
  if (!tsMs) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  const d = new Date(tsMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

const QuestionErrataInner: React.FC<QuestionErrataSectionProps> = ({
  courseId,
  question,
  openCount = 0,
  isDisputed = false,
  onRequireAuth,
  onReportSubmitted,
  className,
}) => {
  const { authenticated } = useAuth();
  const [expanded, setExpanded] = useState(Boolean(isDisputed && openCount > 0));
  const [reports, setReports] = useState<ErrataReportDTO[]>([]);
  const [loadedNonce, setLoadedNonce] = useState<number>(-1);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [dialogOpen, setDialogOpen] = useState(false);

  const loaded = loadedNonce >= 0;
  const loading = expanded && loadedNonce !== reloadNonce && !error;

  useEffect(() => {
    if (!expanded) return;
    if (loadedNonce === reloadNonce) return;
    const controller = new AbortController();
    fetchQuestionErrata(question.id, controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        setReports(res.reports ?? []);
        setLoadedNonce(reloadNonce);
        setError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : '加载已有纠错失败，请稍后重试');
      });
    return () => controller.abort();
  }, [expanded, question.id, reloadNonce, loadedNonce]);

  const handleVote = async (report: ErrataReportDTO, choice: 'agree' | 'disagree') => {
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    if (report.isMine) {
      setError('不能对自己的纠错反馈表态');
      return;
    }
    if (report.status !== 'open') return;

    const nextVote: ErrataVoteChoice = report.myVote === choice ? 'none' : choice;
    const prevReports = reports;

    setBusyId(report.id);
    setError(null);
    setReports((prev) =>
      prev.map((r) => {
        if (r.id !== report.id) return r;
        let agree = r.agreeCount ?? 0;
        let disagree = r.disagreeCount ?? 0;
        if (r.myVote === 'agree') agree = Math.max(0, agree - 1);
        if (r.myVote === 'disagree') disagree = Math.max(0, disagree - 1);
        if (nextVote === 'agree') agree += 1;
        if (nextVote === 'disagree') disagree += 1;
        return {
          ...r,
          myVote: nextVote === 'none' ? '' : nextVote,
          agreeCount: agree,
          disagreeCount: disagree,
        };
      }),
    );

    try {
      const res = await voteErrataReport(report.id, nextVote);
      setReports((prev) =>
        prev.map((r) =>
          r.id === report.id
            ? {
                ...r,
                myVote: res.vote === 'none' ? '' : res.vote,
                agreeCount: res.agreeCount,
                disagreeCount: res.disagreeCount,
                weightedScore: res.weightedScore,
              }
            : r,
        ),
      );
    } catch (err) {
      setReports(prevReports);
      setError(err instanceof ApiError ? err.message : '表态失败，请稍后重试');
    } finally {
      setBusyId(null);
    }
  };

  if (openCount <= 0 && !loaded && !expanded) {
    return null;
  }

  const displayCount = loaded
    ? reports.filter((r) => r.status === 'open').length || openCount
    : openCount;

  if (loaded && reports.length === 0 && openCount <= 0) {
    return null;
  }

  return (
    <div
      className={cn(
        'rounded-xl border border-amber-200/80 bg-amber-50/50 dark:border-amber-500/25 dark:bg-amber-950/20',
        className,
      )}
    >
      <button
        type="button"
        aria-expanded={expanded}
        onClick={() => {
          setError(null);
          setExpanded((v) => !v);
        }}
        className={cn(
          'flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-amber-100/50 sm:px-3.5 sm:py-2.5 dark:hover:bg-amber-500/10',
          expanded
            ? 'rounded-t-xl border-b border-amber-200/70 dark:border-amber-500/20'
            : 'rounded-xl',
          FOCUS_RING,
        )}
      >
        <span className="flex flex-wrap items-center gap-2 font-medium text-amber-900 dark:text-amber-200">
          <AlertTriangle aria-hidden="true" className="size-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
          <span className="tabular-nums">
            本题已有 {displayCount} 条待核实纠错 · {expanded ? '收起' : '查看并赞成/反对'}
          </span>
          {isDisputed && (
            <Badge variant="warning" size="sm">
              争议核实中
            </Badge>
          )}
        </span>
        {expanded ? (
          <ChevronUp aria-hidden="true" className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
        ) : (
          <ChevronDown aria-hidden="true" className="size-3.5 shrink-0 text-amber-700 dark:text-amber-400" />
        )}
      </button>

      {expanded && (
        <div className="space-y-2.5 p-2.5 sm:p-3.5">
          {error && (
            <InlineAlert
              tone="danger"
              description={error}
              onDismiss={() => setError(null)}
              className="p-2.5"
            />
          )}

          {loading && !loaded ? (
            <div className="flex items-center justify-center gap-2 py-4 text-xs text-zinc-500">
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              <span>加载纠错反馈中…</span>
            </div>
          ) : reports.length === 0 ? (
            <p className="py-2 text-center text-xs text-zinc-500 dark:text-zinc-400">
              暂无待核实的纠错反馈。
            </p>
          ) : (
            <div className="space-y-2">
              {reports.map((rep) => {
                const isOpen = rep.status === 'open';
                const isBusy = busyId === rep.id;
                const authorLabel = rep.displayName?.trim() || rep.username || `用户 #${rep.userId}`;
                const score = rep.weightedScore ?? 0;

                return (
                  <div
                    key={rep.id}
                    className="rounded-lg border border-zinc-200/80 bg-white px-2.5 py-2 text-xs sm:rounded-xl sm:px-3 sm:py-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/90"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" size="sm">
                          {ERRATA_CATEGORY_LABELS[rep.category] ?? rep.category}
                        </Badge>
                        {rep.suggestedAnswer && (
                          <Badge variant="warning" size="sm">
                            建议答案 {rep.suggestedAnswer}
                          </Badge>
                        )}
                        {rep.status === 'resolved_patched' && (
                          <Badge variant="success" size="sm">
                            已采纳热修
                          </Badge>
                        )}
                        <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                          {authorLabel}
                        </span>
                      </div>
                      <span className="text-[11px] text-zinc-400 tabular-nums dark:text-zinc-500">
                        {formatErrataTime(rep.createdAt)}
                      </span>
                    </div>

                    <p className="mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-300">
                      {rep.detail}
                    </p>

                    {rep.adminReply && (
                      <div className="mt-1.5 rounded-lg bg-zinc-50 px-2.5 py-1.5 text-[11px] text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
                        管理员回复：{rep.adminReply}
                      </div>
                    )}

                    <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-1.5">
                        <button
                          type="button"
                          disabled={!isOpen || isBusy || rep.isMine}
                          aria-pressed={rep.myVote === 'agree'}
                          onClick={() => void handleVote(rep, 'agree')}
                          title={rep.isMine ? '不能对自己的纠错表态' : '认同此纠错反馈'}
                          className={cn(
                            'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-55',
                            rep.myVote === 'agree'
                              ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-zinc-950'
                              : 'border-zinc-200 bg-white text-zinc-600 hover:border-emerald-300 hover:text-emerald-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-emerald-700 dark:hover:text-emerald-300',
                            FOCUS_RING,
                          )}
                        >
                          <ThumbsUp aria-hidden="true" className="size-3" />
                          <span>赞成 {rep.agreeCount ?? 0}</span>
                        </button>
                        <button
                          type="button"
                          disabled={!isOpen || isBusy || rep.isMine}
                          aria-pressed={rep.myVote === 'disagree'}
                          onClick={() => void handleVote(rep, 'disagree')}
                          title={rep.isMine ? '不能对自己的纠错表态' : '认为原题无误 / 不认同此纠错'}
                          className={cn(
                            'inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium tabular-nums transition-colors disabled:cursor-not-allowed disabled:opacity-55',
                            rep.myVote === 'disagree'
                              ? 'border-rose-600 bg-rose-600 text-white dark:border-rose-500 dark:bg-rose-500 dark:text-white'
                              : 'border-zinc-200 bg-white text-zinc-600 hover:border-rose-300 hover:text-rose-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-rose-700 dark:hover:text-rose-300',
                            FOCUS_RING,
                          )}
                        >
                          <ThumbsDown aria-hidden="true" className="size-3" />
                          <span>反对 {rep.disagreeCount ?? 0}</span>
                        </button>
                      </div>

                      <div className="flex items-center gap-2 text-[11px] text-zinc-400 tabular-nums dark:text-zinc-500">
                        {rep.isMine && <span>我的反馈</span>}
                        {(rep.agreeCount ?? 0) + (rep.disagreeCount ?? 0) > 0 && (
                          <span>
                            加权共识 {score > 0 ? `+${score}` : score}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              同一问题直接点「赞成」即可提升核实优先级，无需重复提交
            </span>
            <Button
              variant="outline"
              size="xs"
              onClick={() => setDialogOpen(true)}
              className="gap-1"
            >
              <Flag aria-hidden="true" className="size-3" />
              <span>补充新报错</span>
            </Button>
          </div>
        </div>
      )}

      <ErrataReportDialog
        open={dialogOpen}
        onClose={() => setDialogOpen(false)}
        courseId={courseId}
        question={question}
        onRequireAuth={onRequireAuth}
        onSubmitted={() => {
          setReloadNonce((n) => n + 1);
          onReportSubmitted?.();
        }}
      />
    </div>
  );
};

export const QuestionErrataSection: React.FC<QuestionErrataSectionProps> = (props) => (
  <QuestionErrataInner key={props.question.id} {...props} />
);
