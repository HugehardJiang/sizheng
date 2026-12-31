import { CheckCircle2, Flag, Loader2, ThumbsDown, ThumbsUp } from 'lucide-react';
import React, { useEffect, useState } from 'react';
import {
  ApiError,
  type ErrataCategory,
  type ErrataReportDTO,
  type ErrataVoteChoice,
  fetchQuestionErrata,
  submitErrataReport,
  voteErrataReport,
} from '../../api';
import { Badge, Button, Dialog, InlineAlert } from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { Question } from '../../types';
import { useAuth } from '../auth/AuthContext';
import { ERRATA_CATEGORIES } from './constants';

export interface ErrataReportDialogProps {
  open: boolean;
  onClose: () => void;
  courseId: string;
  question: Question;
  onRequireAuth?: () => void;
  onSubmitted?: () => void;
  onOpenMyReports?: () => void;
}

interface ErrataReportBodyProps {
  courseId: string;
  question: Question;
  authenticated: boolean;
  submitted: boolean;
  submitting: boolean;
  error: string | null;
  onClearError: () => void;
  onSubmitReport: (payload: {
    category: ErrataCategory;
    suggestedAnswer?: string;
    detail: string;
  }) => Promise<void>;
}

const ErrataReportFormBody: React.FC<ErrataReportBodyProps> = ({
  question,
  authenticated,
  submitted,
  error,
  onClearError,
  onSubmitReport,
}) => {
  const [category, setCategory] = useState<ErrataCategory>('wrong_answer');
  const [suggestedKeys, setSuggestedKeys] = useState<string[]>([]);
  const [detail, setDetail] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);

  const isJudge = question.type === 'judge';

  const toggleSuggestedKey = (key: string) => {
    if (question.type === 'multiple') {
      setSuggestedKeys((prev) => {
        const next = prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key];
        return next.sort();
      });
    } else {
      setSuggestedKeys([key]);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedDetail = detail.trim();
    if (category === 'wrong_answer' && suggestedKeys.length === 0 && !trimmedDetail) {
      setLocalError('请选择建议答案或填写纠错说明');
      return;
    }
    if (!trimmedDetail && category !== 'wrong_answer') {
      setLocalError('请简要说明具体错误之处，方便管理员快速核实');
      return;
    }
    setLocalError(null);
    await onSubmitReport({
      category,
      suggestedAnswer:
        category === 'wrong_answer' && suggestedKeys.length > 0
          ? suggestedKeys.join('')
          : undefined,
      detail: trimmedDetail || `建议将参考答案更正为 ${suggestedKeys.join('')}`,
    });
  };

  const shownError = localError || error;

  if (submitted) {
    return (
      <InlineAlert
        tone="success"
        title="纠错反馈已提交，感谢你为全站排雷"
        description="管理员核实处理完成后，将在首页顶部主动通知你，并在采纳后立即全网热更新本题。你也可以随时在「我的错题纠错记录」追踪进度。"
      />
    );
  }

  if (!authenticated) {
    return (
      <InlineAlert
        tone="info"
        title="请先登录后提交纠错"
        description="登录后可防止恶意刷单，且在管理员采纳并热更新本题后，你可以在个人纠错记录中看到采纳状态与回复。"
      />
    );
  }

  return (
    <form id="sizheng-errata-form" onSubmit={handleSubmit} className="space-y-4">
      {shownError && (
        <InlineAlert
          tone="danger"
          description={shownError}
          onDismiss={() => {
            setLocalError(null);
            onClearError();
          }}
          className="p-3"
        />
      )}

      <div className="space-y-1.5">
        <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">错误类型</div>
        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
          {ERRATA_CATEGORIES.map((item) => {
            const active = category === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setCategory(item.id)}
                className={cn(
                  'flex cursor-pointer flex-col rounded-xl border px-3 py-2 text-left transition-colors',
                  active
                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                    : 'border-zinc-200 bg-white text-zinc-800 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:border-zinc-700',
                  FOCUS_RING,
                )}
              >
                <span className="text-xs font-medium">{item.label}</span>
                <span
                  className={cn(
                    'mt-0.5 text-[11px]',
                    active
                      ? 'text-zinc-300 dark:text-zinc-600'
                      : 'text-zinc-500 dark:text-zinc-400',
                  )}
                >
                  {item.hint}
                </span>
              </button>
            );
          })}
        </div>
      </div>

      {category === 'wrong_answer' && question.options.length > 0 && (
        <div className="space-y-1.5">
          <div className="flex items-center justify-between text-xs font-medium text-zinc-700 dark:text-zinc-300">
            <span>建议正确答案（按原题选项编号）</span>
            <span className="text-[11px] font-normal text-zinc-500">
              {question.type === 'multiple' ? '可多选' : '单选'}
            </span>
          </div>
          {!isJudge && (
            <ul className="space-y-1 rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 text-[11px] leading-relaxed text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/50 dark:text-zinc-400">
              {question.options.map((opt) => (
                <li key={opt.key} className="flex items-start gap-1.5">
                  <span className="bui-mono shrink-0 font-semibold text-zinc-800 dark:text-zinc-200">
                    {opt.key}.
                  </span>
                  <span className="min-w-0 truncate" title={opt.text}>
                    {opt.text}
                  </span>
                </li>
              ))}
            </ul>
          )}
          <div className="flex flex-wrap gap-1.5">
            {question.options.map((opt) => {
              const selected = suggestedKeys.includes(opt.key);
              const displayKey = isJudge
                ? opt.key === 'T'
                  ? '对 (T)'
                  : opt.key === 'F'
                    ? '错 (F)'
                    : opt.key
                : opt.key;
              return (
                <button
                  key={opt.key}
                  type="button"
                  title={opt.text}
                  aria-pressed={selected}
                  onClick={() => toggleSuggestedKey(opt.key)}
                  className={cn(
                    'inline-flex h-8 min-w-10 cursor-pointer items-center justify-center gap-1 rounded-lg border px-2.5 text-xs font-medium transition-colors',
                    selected
                      ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-zinc-950'
                      : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-700',
                    FOCUS_RING,
                  )}
                >
                  {selected && <CheckCircle2 aria-hidden="true" className="size-3.5" />}
                  <span className="bui-mono">{displayKey}</span>
                </button>
              );
            })}
          </div>
        </div>
      )}

      <div className="space-y-1.5">
        <label
          htmlFor="sizheng-errata-detail"
          className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
        >
          纠错说明与依据
        </label>
        <textarea
          id="sizheng-errata-detail"
          rows={3}
          maxLength={600}
          value={detail}
          onChange={(e) => setDetail(e.target.value)}
          placeholder="例如：教材第 128 页原文表述为…… / 选项 C 漏了一个“不”字"
          className={cn(
            'w-full resize-none rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs leading-relaxed text-zinc-950 placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500',
            FOCUS_RING,
          )}
        />
      </div>
    </form>
  );
};

export const ErrataReportDialog: React.FC<ErrataReportDialogProps> = ({
  open,
  onClose,
  courseId,
  question,
  onRequireAuth,
  onSubmitted,
  onOpenMyReports,
}) => {
  const { authenticated } = useAuth();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitted, setSubmitted] = useState(false);
  const [existing, setExisting] = useState<ErrataReportDTO[]>([]);
  const [voteBusyId, setVoteBusyId] = useState<number | null>(null);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    fetchQuestionErrata(question.id, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setExisting((res.reports ?? []).filter((r) => r.status === 'open'));
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) setExisting([]);
      });
    return () => controller.abort();
  }, [open, question.id]);

  const handleExistingVote = async (rep: ErrataReportDTO, choice: 'agree' | 'disagree') => {
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    if (rep.isMine) {
      setError('不能对自己的纠错反馈表态');
      return;
    }
    const nextVote: ErrataVoteChoice = rep.myVote === choice ? 'none' : choice;
    setVoteBusyId(rep.id);
    setError(null);
    try {
      const res = await voteErrataReport(rep.id, nextVote);
      setExisting((prev) =>
        prev.map((r) =>
          r.id === rep.id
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
      setError(err instanceof ApiError ? err.message : '表态失败，请稍后重试');
    } finally {
      setVoteBusyId(null);
    }
  };

  const handleClose = () => {
    setError(null);
    setSubmitted(false);
    onClose();
  };

  const handleSubmitReport = async (payload: {
    category: ErrataCategory;
    suggestedAnswer?: string;
    detail: string;
  }) => {
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      await submitErrataReport({
        courseId,
        questionId: question.id,
        ...payload,
      });
      setSubmitted(true);
      onSubmitted?.();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '提交纠错失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      size="md"
      title={
        <span className="flex items-center gap-2">
          <Flag aria-hidden="true" className="size-4 text-zinc-500" />
          <span>反馈本题错误</span>
        </span>
      }
      description="管理员审核采纳后将生成热补丁，无需发版即可全网即时更正。"
      footer={
        submitted ? (
          <div className="flex items-center justify-end gap-2">
            {onOpenMyReports && (
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  handleClose();
                  onOpenMyReports();
                }}
              >
                查看我的纠错进度
              </Button>
            )}
            <Button size="sm" onClick={handleClose}>
              好的
            </Button>
          </div>
        ) : !authenticated ? (
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={handleClose}>
              取消
            </Button>
            {onRequireAuth && (
              <Button
                size="sm"
                onClick={() => {
                  handleClose();
                  onRequireAuth();
                }}
              >
                去登录
              </Button>
            )}
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={handleClose} disabled={submitting}>
              取消
            </Button>
            <Button type="submit" form="sizheng-errata-form" size="sm" disabled={submitting}>
              {submitting ? (
                <>
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                  <span>提交中…</span>
                </>
              ) : (
                <span>提交纠错</span>
              )}
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-4 p-4 sm:p-5">
        <div className="rounded-xl border border-zinc-200 bg-zinc-50/80 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
          <div className="mb-1 flex flex-wrap items-center justify-between gap-1.5">
            <span className="bui-mono text-[11px] text-zinc-500 dark:text-zinc-400">
              {question.id}
            </span>
            <Badge variant="outline" size="sm">
              当前答案 <span className="bui-mono ml-1 font-semibold">{question.answerStr}</span>
            </Badge>
          </div>
          <p className="line-clamp-3 leading-relaxed text-zinc-700 dark:text-zinc-300">
            {question.stem}
          </p>
        </div>

        {open && existing.length > 0 && !submitted && (
          <div className="space-y-2 rounded-xl border border-amber-200/80 bg-amber-50/50 p-3 text-xs dark:border-amber-500/25 dark:bg-amber-950/20">
            <div className="font-medium text-amber-900 dark:text-amber-200">
              已有同学提交过报错？如果问题相同，直接点「赞成」即可加速修正，无需重复提交
            </div>
            <div className="max-h-36 space-y-1.5 overflow-y-auto pr-0.5">
              {existing.map((rep) => (
                <div
                  key={rep.id}
                  className="rounded-lg border border-zinc-200/80 bg-white px-2.5 py-2 dark:border-zinc-800 dark:bg-zinc-950"
                >
                  <div className="flex flex-wrap items-center justify-between gap-1.5">
                    <span className="line-clamp-2 flex-1 text-zinc-700 dark:text-zinc-300">
                      {rep.suggestedAnswer ? `[建议 ${rep.suggestedAnswer}] ` : ''}
                      {rep.detail}
                    </span>
                    <div className="flex shrink-0 items-center gap-1">
                      <button
                        type="button"
                        disabled={voteBusyId === rep.id || rep.isMine}
                        onClick={() => void handleExistingVote(rep, 'agree')}
                        className={cn(
                          'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-medium tabular-nums disabled:opacity-50',
                          rep.myVote === 'agree'
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-zinc-200 bg-white text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
                        )}
                      >
                        <ThumbsUp aria-hidden="true" className="size-3" />
                        <span>{rep.agreeCount ?? 0}</span>
                      </button>
                      <button
                        type="button"
                        disabled={voteBusyId === rep.id || rep.isMine}
                        onClick={() => void handleExistingVote(rep, 'disagree')}
                        className={cn(
                          'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-medium tabular-nums disabled:opacity-50',
                          rep.myVote === 'disagree'
                            ? 'border-rose-600 bg-rose-600 text-white'
                            : 'border-zinc-200 bg-white text-zinc-600 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300',
                        )}
                      >
                        <ThumbsDown aria-hidden="true" className="size-3" />
                        <span>{rep.disagreeCount ?? 0}</span>
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>
        )}

        {open && (
          <ErrataReportFormBody
            key={question.id}
            courseId={courseId}
            question={question}
            authenticated={authenticated}
            submitted={submitted}
            submitting={submitting}
            error={error}
            onClearError={() => setError(null)}
            onSubmitReport={handleSubmitReport}
          />
        )}
      </div>
    </Dialog>
  );
};
