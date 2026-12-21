import {
  BookOpen,
  Check,
  CheckCheck,
  ChevronDown,
  ChevronUp,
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
  fetchAdminComments,
  moderateAdminComment,
  updateAdminSettings,
} from '../../api';
import { Badge, Button, EmptyState, InlineAlert, SwitchPill } from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { CourseId, Question } from '../../types';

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
}

export const AdminCommentsTab: React.FC<AdminCommentsTabProps> = ({
  initialStatusFilter = 'pending',
  getQuestionById,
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

  const toggleQuestionPreview = (commentId: number) => {
    setExpandedQuestionIds((prev) => ({ ...prev, [commentId]: !prev[commentId] }));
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
                  <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 text-xs dark:border-zinc-800/80 dark:bg-zinc-900/50">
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
