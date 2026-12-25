import {
  ArrowRight,
  BookOpen,
  Check,
  CheckCheck,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Flag,
  Loader2,
  MessageSquare,
  RefreshCw,
  Search,
  Trash2,
  X,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  type AdminAuditMode,
  ApiError,
  batchModerateAdminComments,
  type CommentDTO,
  type ErrataCategory,
  fetchAdminComments,
  moderateAdminComment,
  submitErrataReport,
  updateAdminSettings,
} from '../../api';
import { Badge, Button, EmptyState, InlineAlert, SwitchPill } from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { CourseId, Question } from '../../types';
import { ERRATA_CATEGORIES } from '../errata/constants';

const TAG_LABELS: Record<string, string> = {
  mnemonic: '记忆口诀',
  distinction: '易混辨析',
  confusion: '易混辨析',
  source: '教材出处',
  trap: '避坑提醒',
};

const COURSE_LABELS: Record<string, string> = {
  mayuan: '马原',
  xigai: '习概',
};

const STATUS_BADGE: Record<
  string,
  { label: string; variant: 'success' | 'warning' | 'danger' | 'subtle' }
> = {
  approved: { label: '已通过', variant: 'success' },
  pending: { label: '待审核', variant: 'warning' },
  rejected: { label: '已拒绝', variant: 'danger' },
  deleted: { label: '已删除', variant: 'subtle' },
};

const REPORT_REASON_LABELS: Record<string, string> = {
  spam_ad: '广告灌水',
  abuse_flame: '辱骂引战',
  political_risk: '涉政风险',
  off_topic: '答非所问',
  misleading: '误导他人',
};

const QUESTION_TYPE_LABELS: Record<Question['type'], string> = {
  single: '单选题',
  multiple: '多选题',
  judge: '判断题',
};

export interface AdminCommentsTabProps {
  initialStatusFilter?: 'pending' | 'reported' | 'approved' | 'rejected' | 'all';
  getQuestionById?: (courseId: CourseId, questionId: string) => Question | undefined;
  onJumpToErrata?: (courseId: string, questionId: string) => void;
}

export const AdminCommentsTab: React.FC<AdminCommentsTabProps> = ({
  initialStatusFilter = 'pending',
  getQuestionById,
  onJumpToErrata,
}) => {
  const [statusFilter, setStatusFilter] = useState<
    'pending' | 'reported' | 'approved' | 'rejected' | 'all'
  >(initialStatusFilter);
  const [courseFilter, setCourseFilter] = useState('');
  const [searchText, setSearchText] = useState('');
  const [queryText, setQueryText] = useState('');

  const [auditMode, setAuditMode] = useState<AdminAuditMode>('auto_trust');
  const [togglingAudit, setTogglingAudit] = useState(false);

  const [comments, setComments] = useState<CommentDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [loading, setLoading] = useState(true);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [batchBusy, setBatchBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [expandedQuestionIds, setExpandedQuestionIds] = useState<Record<number, boolean>>({});
  const [errataFormCommentId, setErrataFormCommentId] = useState<number | null>(null);
  const [errataCategory, setErrataCategory] = useState<ErrataCategory>('wrong_answer');
  const [errataSuggestedKeys, setErrataSuggestedKeys] = useState<string[]>([]);
  const [errataSuggestedText, setErrataSuggestedText] = useState('');
  const [errataDetail, setErrataDetail] = useState('');
  const [errataSubmitting, setErrataSubmitting] = useState(false);
  const [errataFormError, setErrataFormError] = useState<string | null>(null);
  const [submittedErrataByComment, setSubmittedErrataByComment] = useState<
    Record<number, { reportId: number; courseId: string; questionId: string }>
  >({});

  const toggleQuestionPreview = (commentId: number) => {
    setExpandedQuestionIds((prev) => ({ ...prev, [commentId]: !prev[commentId] }));
  };

  const openErrataFormForComment = (c: CommentDTO) => {
    if (errataFormCommentId === c.id) {
      setErrataFormCommentId(null);
      setErrataFormError(null);
      return;
    }
    setErrataCategory('wrong_answer');
    setErrataSuggestedKeys([]);
    setErrataSuggestedText('');
    setErrataDetail(`[评论转报错 @${c.username}] ${c.content.trim().slice(0, 360)}`);
    setErrataFormError(null);
    setErrataFormCommentId(c.id);
  };

  const toggleErrataSuggestedKey = (key: string, questionType?: Question['type']) => {
    if (questionType === 'multiple') {
      setErrataSuggestedKeys((prev) =>
        (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]).sort(),
      );
    } else {
      setErrataSuggestedKeys([key]);
    }
  };

  const handleSubmitCommentErrata = async (c: CommentDTO, linkedQuestion?: Question) => {
    const trimmedDetail = errataDetail.trim();
    if (trimmedDetail.length < 4) {
      setErrataFormError('纠错说明至少需要 4 个字符');
      return;
    }
    const suggestedAnswer =
      errataCategory === 'wrong_answer'
        ? linkedQuestion && linkedQuestion.options.length > 0
          ? errataSuggestedKeys.join('') || undefined
          : errataSuggestedText.trim().toUpperCase() || undefined
        : undefined;

    setErrataSubmitting(true);
    setErrataFormError(null);
    setError(null);
    try {
      const res = await submitErrataReport({
        courseId: c.courseId,
        questionId: c.questionId,
        category: errataCategory,
        suggestedAnswer,
        detail: trimmedDetail,
      });
      setSubmittedErrataByComment((prev) => ({
        ...prev,
        [c.id]: { reportId: res.report.id, courseId: c.courseId, questionId: c.questionId },
      }));
      setErrataFormCommentId(null);
      setNotice(`已为题目 ${c.questionId} 创建纠错工单 #${res.report.id}。`);
    } catch (err) {
      setErrataFormError(err instanceof ApiError ? err.message : '提交纠错工单失败，请重试');
    } finally {
      setErrataSubmitting(false);
    }
  };

  const triggerReload = useCallback(() => {
    setLoading(true);
    setError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchAdminComments({
      status: statusFilter,
      course: courseFilter || undefined,
      q: queryText || undefined,
      limit: 60,
      offset: 0,
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setComments(res.comments ?? []);
          setTotal(res.total ?? (res.comments?.length ?? 0));
          if (res.auditMode) setAuditMode(res.auditMode);
          setError(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof ApiError ? err.message : '加载评论列表失败');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [statusFilter, courseFilter, queryText, reloadNonce]);

  const handleToggleAuditMode = async (strictChecked: boolean) => {
    const nextMode: AdminAuditMode = strictChecked ? 'strict' : 'auto_trust';
    setTogglingAudit(true);
    setError(null);
    setNotice(null);
    try {
      await updateAdminSettings({ auditMode: nextMode });
      setAuditMode(nextMode);
      setNotice(
        nextMode === 'strict'
          ? '已切换为「严格先审后发」模式：新评论将默认仅作者自见，审核通过后公开。'
          : '已切换为「常规自动信任」模式：高信誉用户无敏感词评论直接公开，新号/灰词进待审。',
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '切换审核模式失败');
    } finally {
      setTogglingAudit(false);
    }
  };

  const handleModerate = async (id: number, action: 'approve' | 'reject' | 'delete') => {
    setBusyId(id);
    setError(null);
    try {
      await moderateAdminComment(id, action);
      setComments((prev) => {
        if (statusFilter === 'pending' || statusFilter === 'reported') {
          return prev.filter((c) => c.id !== id);
        }
        return prev.map((c) =>
          c.id === id
            ? {
                ...c,
                status:
                  action === 'approve'
                    ? 'approved'
                    : action === 'reject'
                      ? 'rejected'
                      : 'deleted',
              }
            : c,
        );
      });
      if (statusFilter === 'pending' || statusFilter === 'reported') {
        setTotal((t) => Math.max(0, t - 1));
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '审核操作失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleApproveAllVisible = async () => {
    const pendingIds = comments.filter((c) => c.status === 'pending').map((c) => c.id);
    if (pendingIds.length === 0) return;
    setBatchBusy(true);
    setError(null);
    setNotice(null);
    try {
      const res = await batchModerateAdminComments(pendingIds, 'approve');
      setNotice(`已批量通过 ${res.updated} 条待审核评论。`);
      triggerReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '批量审核失败');
    } finally {
      setBatchBusy(false);
    }
  };

  const pendingVisibleCount = comments.filter((c) => c.status === 'pending').length;

  return (
    <div className="space-y-4">
      {/* Audit mode control bar */}
      <div className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
        <SwitchPill
          checked={auditMode === 'strict'}
          disabled={togglingAudit}
          onCheckedChange={(checked) => void handleToggleAuditMode(checked)}
          label="严格审核模式（先审后发）"
          description={
            auditMode === 'strict'
              ? '当前模式：strict — 所有新评论默认进入「影子待审」，管理员点击通过后全网可见。'
              : '当前模式：auto_trust — 命中灰词或低信任度新账号进入待审，其余合规评论即时可见。'
          }
        />
      </div>

      {/* Filter + search bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-full border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
            {(
              [
                { id: 'pending', label: '待审核' },
                { id: 'reported', label: '被举报' },
                { id: 'approved', label: '已通过' },
                { id: 'rejected', label: '已拒绝' },
                { id: 'all', label: '全部' },
              ] as const
            ).map((item) => (
              <button
                key={item.id}
                type="button"
                onClick={() => setStatusFilter(item.id)}
                className={cn(
                  'cursor-pointer rounded-full px-2.5 py-1 text-xs font-medium transition-colors',
                  statusFilter === item.id
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                )}
              >
                {item.label}
              </button>
            ))}
          </div>

          <select
            aria-label="按科目筛选评论"
            value={courseFilter}
            onChange={(e) => setCourseFilter(e.target.value)}
            className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
          >
            <option value="">全部科目</option>
            <option value="mayuan">马原</option>
            <option value="xigai">习概</option>
          </select>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              setQueryText(searchText.trim());
            }}
            className="flex items-center gap-1"
          >
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-zinc-400"
              />
              <input
                type="search"
                value={searchText}
                onChange={(e) => setSearchText(e.target.value)}
                placeholder="搜评论内容 / 题号 / 用户名"
                className={cn(
                  'h-8 w-48 rounded-lg border border-zinc-200 bg-white pr-2.5 pl-8 text-xs text-zinc-950 placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50',
                  FOCUS_RING,
                )}
              />
            </div>
            <Button type="submit" variant="outline" size="xs">
              检索
            </Button>
          </form>
        </div>

        <div className="flex items-center gap-1.5">
          {pendingVisibleCount > 0 && (
            <Button
              size="xs"
              disabled={batchBusy}
              onClick={() => void handleApproveAllVisible()}
              className="gap-1"
            >
              {batchBusy ? (
                <Loader2 aria-hidden="true" className="size-3 animate-spin" />
              ) : (
                <CheckCheck aria-hidden="true" className="size-3.5" />
              )}
              <span>本页一键全通过 ({pendingVisibleCount})</span>
            </Button>
          )}
          <Button
            variant="outline"
            size="xs"
            onClick={triggerReload}
            disabled={loading}
            className="gap-1"
          >
            <RefreshCw aria-hidden="true" className={cn('size-3', loading && 'animate-spin')} />
            <span>刷新</span>
          </Button>
        </div>
      </div>

      {notice && (
        <InlineAlert
          tone="success"
          description={notice}
          onDismiss={() => setNotice(null)}
          className="p-3"
        />
      )}

      {error && (
        <InlineAlert
          tone="danger"
          description={error}
          onDismiss={() => setError(null)}
          className="p-3"
        />
      )}

      <div className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
        匹配评论 {total} 条
      </div>

      {loading && comments.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-500">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>加载中…</span>
        </div>
      ) : comments.length === 0 ? (
        <EmptyState
          icon={MessageSquare}
          title={statusFilter === 'pending' ? '待审队列已清空' : '未找到匹配的评论'}
          description="所有待审核讨论均已处理完毕。"
        />
      ) : (
        <div className="space-y-2">
          {comments.map((c) => {
            const st = STATUS_BADGE[c.status] ?? { label: c.status, variant: 'subtle' as const };
            const isBusy = busyId === c.id;
            const isQuestionExpanded = Boolean(expandedQuestionIds[c.id]);
            const linkedQuestion = getQuestionById?.(c.courseId, c.questionId);
            return (
              <div
                key={c.id}
                className="flex flex-col gap-2.5 rounded-2xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="flex flex-col gap-2.5 sm:flex-row sm:items-start sm:justify-between">
                  <div className="min-w-0 flex-1 space-y-1.5 text-xs">
                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="font-semibold text-zinc-950 dark:text-zinc-50">
                        {c.displayName || c.username}
                      </span>
                      <span className="text-[11px] text-zinc-400">@{c.username}</span>
                      <Badge variant="outline" size="sm">
                        {COURSE_LABELS[c.courseId] ?? c.courseId}
                      </Badge>
                      <span className="bui-mono text-[11px] text-zinc-500">{c.questionId}</span>
                      {getQuestionById && (
                        <button
                          type="button"
                          aria-expanded={isQuestionExpanded}
                          onClick={() => toggleQuestionPreview(c.id)}
                          className={cn(
                            'inline-flex h-5 cursor-pointer items-center gap-1 rounded-full border border-zinc-200 bg-zinc-50 px-2 text-[11px] font-medium text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:bg-zinc-800',
                            FOCUS_RING,
                          )}
                        >
                          <BookOpen aria-hidden="true" className="size-3" />
                          <span>{isQuestionExpanded ? '收起原题' : '查看原题'}</span>
                          {isQuestionExpanded ? (
                            <ChevronUp aria-hidden="true" className="size-3" />
                          ) : (
                            <ChevronDown aria-hidden="true" className="size-3" />
                          )}
                        </button>
                      )}
                      <Badge variant="subtle" size="sm">
                        {TAG_LABELS[c.tag] ?? c.tag}
                      </Badge>
                      <Badge variant={st.variant} size="sm">
                        {st.label}
                      </Badge>
                      {(c.reportCount ?? 0) > 0 && (
                        <Badge variant="danger" size="sm">
                          被举报 {c.reportCount} 次
                          {c.topReportReason
                            ? ` · ${REPORT_REASON_LABELS[c.topReportReason] ?? c.topReportReason}`
                            : ''}
                        </Badge>
                      )}
                    </div>
                    <p className="whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-300">
                      {c.content}
                    </p>
                  </div>

                  <div className="flex shrink-0 items-center gap-1.5">
                    {(c.status !== 'approved' || (c.reportCount ?? 0) > 0) && (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={isBusy}
                        onClick={() => void handleModerate(c.id, 'approve')}
                        className="gap-1 border-emerald-200 text-emerald-700 hover:bg-emerald-50 dark:border-emerald-500/30 dark:text-emerald-300 dark:hover:bg-emerald-500/10"
                      >
                        <Check aria-hidden="true" className="size-3.5" />
                        <span>{(c.reportCount ?? 0) > 0 ? '忽略举报' : '通过'}</span>
                      </Button>
                    )}
                    {c.status !== 'rejected' && (
                      <Button
                        variant="outline"
                        size="xs"
                        disabled={isBusy}
                        onClick={() => void handleModerate(c.id, 'reject')}
                        className="gap-1"
                      >
                        <X aria-hidden="true" className="size-3.5" />
                        <span>拒绝</span>
                      </Button>
                    )}
                    <Button
                      variant="ghost"
                      size="xs"
                      disabled={isBusy}
                      onClick={() => void handleModerate(c.id, 'delete')}
                      aria-label="删除评论"
                      className="text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-950/40"
                    >
                      <Trash2 aria-hidden="true" className="size-3.5" />
                    </Button>
                  </div>
                </div>

                {isQuestionExpanded && (
                  <div className="space-y-3 rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800/80 dark:bg-zinc-900/50">
                    {linkedQuestion ? (
                      <div className="space-y-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-zinc-500 dark:text-zinc-400">
                          <Badge variant="outline" size="sm">
                            {QUESTION_TYPE_LABELS[linkedQuestion.type]}
                          </Badge>
                          <span>
                            {linkedQuestion.chapterTitle} · {linkedQuestion.sectionTitle}
                          </span>
                          <Badge variant="subtle" size="sm">
                            {linkedQuestion.bankName}
                          </Badge>
                          {linkedQuestion.patched && (
                            <Badge variant="success" size="sm">
                              已热修
                            </Badge>
                          )}
                        </div>

                        <p className="whitespace-pre-wrap text-[13px] font-medium leading-relaxed text-zinc-950 dark:text-zinc-50">
                          {linkedQuestion.stem}
                        </p>

                        {linkedQuestion.options.length > 0 && (
                          <div className="space-y-1">
                            {linkedQuestion.options.map((opt) => {
                              const isCorrect = linkedQuestion.answer.includes(opt.key);
                              const label =
                                linkedQuestion.type === 'judge'
                                  ? opt.key === 'T'
                                    ? '对 (T)'
                                    : opt.key === 'F'
                                      ? '错 (F)'
                                      : opt.key
                                  : opt.key;
                              return (
                                <div
                                  key={opt.key}
                                  className={cn(
                                    'flex items-start gap-2 rounded-lg border px-2.5 py-1.5 text-xs',
                                    isCorrect
                                      ? 'border-emerald-300 bg-emerald-50/70 font-medium text-emerald-900 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-200'
                                      : 'border-zinc-200/70 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300',
                                  )}
                                >
                                  <span className="bui-mono shrink-0 font-semibold">{label}.</span>
                                  <span className="flex-1 whitespace-pre-wrap">{opt.text}</span>
                                  {isCorrect && (
                                    <span className="shrink-0 text-[11px] font-semibold text-emerald-700 dark:text-emerald-300">
                                      正确答案
                                    </span>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}

                        <div className="space-y-1 border-t border-zinc-200/70 pt-2 text-[11px] leading-relaxed text-zinc-600 dark:border-zinc-800 dark:text-zinc-400">
                          <div>
                            <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                              参考答案：
                            </span>
                            <span className="bui-mono font-semibold text-emerald-700 dark:text-emerald-300">
                              {linkedQuestion.answerStr}
                            </span>
                          </div>
                          {linkedQuestion.explanation && (
                            <p className="whitespace-pre-wrap">
                              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                                解析：
                              </span>
                              {linkedQuestion.explanation}
                            </p>
                          )}
                          {linkedQuestion.answerNote && (
                            <p className="whitespace-pre-wrap">
                              <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                                备注：
                              </span>
                              {linkedQuestion.answerNote}
                            </p>
                          )}
                        </div>
                      </div>
                    ) : (
                      <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                        暂未在本地题库中找到题目 <span className="bui-mono">{c.questionId}</span>（可能该科目题库仍在后台加载中，或该题已被下架/移除）。
                      </p>
                    )}

                    {/* Admin Comment -> Errata action bar */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-200/70 pt-2.5 dark:border-zinc-800">
                      {submittedErrataByComment[c.id] ? (
                        <>
                          <span className="inline-flex items-center gap-1.5 text-[11px] font-medium text-emerald-700 dark:text-emerald-300">
                            <CheckCircle2 aria-hidden="true" className="size-3.5" />
                            <span>
                              已转纠错工单 #{submittedErrataByComment[c.id].reportId}
                            </span>
                          </span>
                          {onJumpToErrata && (
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => onJumpToErrata(c.courseId, c.questionId)}
                              className="gap-1"
                            >
                              <span>前往纠错工作台处理</span>
                              <ArrowRight aria-hidden="true" className="size-3" />
                            </Button>
                          )}
                        </>
                      ) : (
                        <>
                          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                            发现同学吐槽的是真错题但忘了报错？可直接建单跟进：
                          </span>
                          <Button
                            variant={errataFormCommentId === c.id ? 'secondary' : 'outline'}
                            size="xs"
                            onClick={() => openErrataFormForComment(c)}
                            className="gap-1"
                          >
                            <Flag aria-hidden="true" className="size-3" />
                            <span>{errataFormCommentId === c.id ? '收起报错表单' : '发起错题报错'}</span>
                          </Button>
                        </>
                      )}
                    </div>

                    {errataFormCommentId === c.id && (
                      <form
                        onSubmit={(e) => {
                          e.preventDefault();
                          void handleSubmitCommentErrata(c, linkedQuestion);
                        }}
                        className="space-y-2.5 rounded-xl border border-zinc-200 bg-white p-3 dark:border-zinc-700 dark:bg-zinc-950"
                      >
                        <div className="text-[11px] font-semibold text-zinc-900 dark:text-zinc-100">
                          从评论直接发起纠错工单（管理员免答题校验）
                        </div>

                        {errataFormError && (
                          <InlineAlert
                            tone="danger"
                            description={errataFormError}
                            onDismiss={() => setErrataFormError(null)}
                            className="p-2 text-[11px]"
                          />
                        )}

                        <div className="flex flex-wrap gap-1.5">
                          {ERRATA_CATEGORIES.map((item) => {
                            const active = errataCategory === item.id;
                            return (
                              <button
                                key={item.id}
                                type="button"
                                onClick={() => setErrataCategory(item.id)}
                                className={cn(
                                  'inline-flex h-7 cursor-pointer items-center rounded-lg border px-2.5 text-[11px] font-medium transition-colors',
                                  active
                                    ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                                    : 'border-zinc-200 bg-zinc-50 text-zinc-700 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700',
                                  FOCUS_RING,
                                )}
                              >
                                {item.label}
                              </button>
                            );
                          })}
                        </div>

                        {errataCategory === 'wrong_answer' && (
                          <div className="space-y-1">
                            <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                              建议正确答案（选填）
                            </div>
                            {linkedQuestion && linkedQuestion.options.length > 0 ? (
                              <div className="flex flex-wrap gap-1.5">
                                {linkedQuestion.options.map((opt) => {
                                  const selected = errataSuggestedKeys.includes(opt.key);
                                  const displayKey =
                                    linkedQuestion.type === 'judge'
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
                                      aria-pressed={selected}
                                      onClick={() =>
                                        toggleErrataSuggestedKey(opt.key, linkedQuestion.type)
                                      }
                                      className={cn(
                                        'inline-flex h-7 min-w-9 cursor-pointer items-center justify-center gap-1 rounded-lg border px-2 text-[11px] font-medium transition-colors',
                                        selected
                                          ? 'border-emerald-600 bg-emerald-600 text-white dark:border-emerald-500 dark:bg-emerald-500 dark:text-zinc-950'
                                          : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-700',
                                        FOCUS_RING,
                                      )}
                                    >
                                      <span className="bui-mono">{displayKey}</span>
                                    </button>
                                  );
                                })}
                              </div>
                            ) : (
                              <input
                                type="text"
                                maxLength={32}
                                value={errataSuggestedText}
                                onChange={(e) => setErrataSuggestedText(e.target.value)}
                                placeholder="例如 B / ACD / T"
                                className={cn(
                                  'h-7 w-full max-w-[180px] rounded-lg border border-zinc-200 bg-white px-2 text-[11px] bui-mono text-zinc-950 placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50',
                                  FOCUS_RING,
                                )}
                              />
                            )}
                          </div>
                        )}

                        <div className="space-y-1">
                          <label
                            htmlFor={`admin-comment-errata-detail-${c.id}`}
                            className="block text-[11px] text-zinc-500 dark:text-zinc-400"
                          >
                            纠错说明（已预填该评论原文，可继续编辑）
                          </label>
                          <textarea
                            id={`admin-comment-errata-detail-${c.id}`}
                            rows={2}
                            minLength={4}
                            maxLength={800}
                            value={errataDetail}
                            onChange={(e) => setErrataDetail(e.target.value)}
                            className={cn(
                              'w-full resize-none rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs leading-relaxed text-zinc-950 placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50',
                              FOCUS_RING,
                            )}
                          />
                        </div>

                        <div className="flex items-center justify-end gap-2">
                          <Button
                            variant="ghost"
                            size="xs"
                            type="button"
                            disabled={errataSubmitting}
                            onClick={() => {
                              setErrataFormCommentId(null);
                              setErrataFormError(null);
                            }}
                          >
                            取消
                          </Button>
                          <Button
                            type="submit"
                            size="xs"
                            disabled={errataSubmitting || errataDetail.trim().length < 4}
                            className="gap-1"
                          >
                            {errataSubmitting ? (
                              <Loader2 aria-hidden="true" className="size-3 animate-spin" />
                            ) : (
                              <Flag aria-hidden="true" className="size-3" />
                            )}
                            <span>提交纠错工单</span>
                          </Button>
                        </div>
                      </form>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
