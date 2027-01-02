import {
  Check,
  ChevronDown,
  ChevronUp,
  CornerDownRight,
  Flag,
  Loader2,
  MessageSquare,
  Send,
  ShieldCheck,
  ThumbsUp,
  Trash2,
  X,
} from 'lucide-react';
import React, { useEffect, useMemo, useState } from 'react';
import {
  ApiError,
  type CommentDTO,
  type CommentReportReason,
  type CommentTag,
  deleteQuestionComment,
  fetchQuestionComments,
  moderateAdminComment,
  postQuestionComment,
  reportQuestionComment,
  toggleCommentLike,
} from '../../api';
import { Badge, Button, InlineAlert } from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import { useAuth } from '../auth/AuthContext';

export interface QuestionCommentsSectionProps {
  courseId: string;
  questionId: string;
  initialCount?: number;
  onCountChange?: (questionId: string, delta: number) => void;
  onRequireAuth?: () => void;
  className?: string;
}

const COMMENT_TAGS: ReadonlyArray<{ id: CommentTag; label: string }> = [
  { id: 'mnemonic', label: '记忆口诀' },
  { id: 'distinction', label: '易混辨析' },
  { id: 'source', label: '教材出处' },
  { id: 'trap', label: '避坑提醒' },
];

const TAG_LABELS: Record<string, string> = {
  mnemonic: '记忆口诀',
  distinction: '易混辨析',
  confusion: '易混辨析',
  source: '教材出处',
  trap: '避坑提醒',
};

const REPORT_REASONS: ReadonlyArray<{ id: CommentReportReason; label: string }> = [
  { id: 'spam_ad', label: '广告引流 / 灌水' },
  { id: 'abuse_flame', label: '人身攻击 / 引战' },
  { id: 'political_risk', label: '涉政或违规风险' },
  { id: 'off_topic', label: '答非所问 / 无意义' },
  { id: 'misleading', label: '明显误导他人' },
];

const MAX_COMMENT_LENGTH = 400;

function formatCommentTime(tsMs: number): string {
  if (!tsMs) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}小时前`;
  const d = new Date(tsMs);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}

const QuestionCommentsInner: React.FC<QuestionCommentsSectionProps> = ({
  courseId,
  questionId,
  initialCount = 0,
  onCountChange,
  onRequireAuth,
  className,
}) => {
  const { user, authenticated, isAdmin } = useAuth();
  const [expanded, setExpanded] = useState(false);
  const [sort, setSort] = useState<'hot' | 'new'>('hot');
  const [comments, setComments] = useState<CommentDTO[]>([]);
  const [total, setTotal] = useState<number | null>(null);
  const [loadedKey, setLoadedKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Composer state
  const [selectedTag, setSelectedTag] = useState<CommentTag>('mnemonic');
  const [content, setContent] = useState('');
  const [replyTarget, setReplyTarget] = useState<CommentDTO | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [submitNotice, setSubmitNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  // First-time commenter community pledge state
  const [pledgeAccepted, setPledgeAccepted] = useState<boolean>(isAdmin);
  const [pledgeChecked, setPledgeChecked] = useState<boolean>(false);

  // Inline comment report state
  const [reportingId, setReportingId] = useState<number | null>(null);
  const [reportReason, setReportReason] = useState<CommentReportReason>('spam_ad');
  const [reportDetail, setReportDetail] = useState('');
  const [reportSubmitting, setReportSubmitting] = useState(false);

  const fetchKey = `${questionId}:${sort}`;
  const isLoading = expanded && loadedKey !== fetchKey && !error;

  useEffect(() => {
    if (!expanded) return;
    if (loadedKey === fetchKey) return;
    const controller = new AbortController();
    fetchQuestionComments(questionId, {
      sort,
      limit: 50,
      offset: 0,
      signal: controller.signal,
    })
      .then((res) => {
        if (controller.signal.aborted) return;
        setComments(res.comments ?? []);
        setTotal(res.total ?? (res.comments?.length ?? 0));
        if (typeof res.pledgeAccepted === 'boolean') {
          setPledgeAccepted(res.pledgeAccepted);
        }
        setLoadedKey(fetchKey);
        setError(null);
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        setError(err instanceof ApiError ? err.message : '加载讨论失败，请稍后重试');
      });
    return () => controller.abort();
  }, [expanded, questionId, sort, loadedKey, fetchKey]);

  // Organize into 1-level threads (top-level comments + flat replies)
  const threaded = useMemo(() => {
    const roots: CommentDTO[] = [];
    const repliesByParent = new Map<number, CommentDTO[]>();
    const idSet = new Set(comments.map((c) => c.id));

    for (const c of comments) {
      if (c.parentId && idSet.has(c.parentId)) {
        const list = repliesByParent.get(c.parentId) ?? [];
        list.push(c);
        repliesByParent.set(c.parentId, list);
      } else {
        roots.push(c);
      }
    }
    return { roots, repliesByParent };
  }, [comments]);

  const displayedTotal = total !== null ? total : initialCount;

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    const needsPledge = !isAdmin && !pledgeAccepted;
    if (needsPledge && !pledgeChecked) {
      setError('首次发表评论前，请先勾选并承诺共同维护良好讨论环境');
      return;
    }
    const trimmed = content.trim();
    if (!trimmed) return;
    if (trimmed.length > MAX_COMMENT_LENGTH) {
      setError(`评论内容不能超过 ${MAX_COMMENT_LENGTH} 字`);
      return;
    }

    setSubmitting(true);
    setError(null);
    setSubmitNotice(null);

    const parentId = replyTarget ? (replyTarget.parentId ?? replyTarget.id) : null;
    const finalContent =
      replyTarget && !trimmed.startsWith(`@${replyTarget.displayName || replyTarget.username}`)
        ? `@${replyTarget.displayName || replyTarget.username} ${trimmed}`
        : trimmed;

    try {
      const res = await postQuestionComment(questionId, {
        courseId,
        parentId,
        tag: selectedTag,
        content: finalContent.slice(0, MAX_COMMENT_LENGTH),
        pledgeAccepted: needsPledge ? pledgeChecked : undefined,
      });
      if (needsPledge && pledgeChecked) {
        setPledgeAccepted(true);
      }
      setComments((prev) => [res.comment, ...prev]);
      setTotal((prev) => (prev !== null ? prev + 1 : initialCount + 1));
      if (!res.shadowPending) {
        onCountChange?.(questionId, 1);
      }
      setContent('');
      setReplyTarget(null);
      if (res.shadowPending) {
        setSubmitNotice('评论已提交，当前处于待审核状态（仅自己可见），通过后将对全部同学展示。');
      }
    } catch (err) {
      if (err instanceof ApiError && err.code === 'pledge_required') {
        setPledgeAccepted(false);
      }
      setError(err instanceof ApiError ? err.message : '发表失败，请稍后重试');
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmitReport = async (comment: CommentDTO) => {
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    setReportSubmitting(true);
    setError(null);
    setSubmitNotice(null);
    try {
      const res = await reportQuestionComment(comment.id, {
        reason: reportReason,
        detail: reportDetail.trim() || undefined,
      });
      setReportingId(null);
      setReportDetail('');
      if (res.autoHidden && !isAdmin) {
        setComments((prev) => prev.filter((c) => c.id !== comment.id));
        setTotal((prev) => Math.max(0, (prev ?? initialCount) - 1));
        if (comment.status === 'approved') {
          onCountChange?.(questionId, -1);
        }
        setSubmitNotice('已收到举报。该评论因多位同学反馈已先行隐藏，等待管理员核实。');
      } else {
        setComments((prev) =>
          prev.map((c) => (c.id === comment.id ? { ...c, reportedByMe: true } : c)),
        );
        setSubmitNotice('举报已提交，感谢共同维护清爽的备考讨论环境。');
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '举报提交失败，请稍后重试');
    } finally {
      setReportSubmitting(false);
    }
  };

  const handleLike = async (comment: CommentDTO) => {
    if (!authenticated) {
      onRequireAuth?.();
      return;
    }
    const prevLiked = comment.likedByMe;
    const prevCount = comment.likeCount;
    setComments((prev) =>
      prev.map((c) =>
        c.id === comment.id
          ? {
              ...c,
              likedByMe: !prevLiked,
              likeCount: Math.max(0, prevCount + (prevLiked ? -1 : 1)),
            }
          : c,
      ),
    );
    try {
      const res = await toggleCommentLike(comment.id);
      setComments((prev) =>
        prev.map((c) =>
          c.id === comment.id ? { ...c, likedByMe: res.liked, likeCount: res.likeCount } : c,
        ),
      );
    } catch {
      setComments((prev) =>
        prev.map((c) =>
          c.id === comment.id ? { ...c, likedByMe: prevLiked, likeCount: prevCount } : c,
        ),
      );
    }
  };

  const handleDelete = async (comment: CommentDTO) => {
    setBusyId(comment.id);
    setError(null);
    try {
      await deleteQuestionComment(comment.id);
      setComments((prev) => prev.filter((c) => c.id !== comment.id));
      setTotal((prev) => Math.max(0, (prev ?? initialCount) - 1));
      if (comment.status === 'approved') {
        onCountChange?.(questionId, -1);
      }
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleAdminApprove = async (comment: CommentDTO) => {
    setBusyId(comment.id);
    setError(null);
    try {
      await moderateAdminComment(comment.id, 'approve');
      setComments((prev) =>
        prev.map((c) => (c.id === comment.id ? { ...c, status: 'approved' } : c)),
      );
      onCountChange?.(questionId, 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '审核操作失败');
    } finally {
      setBusyId(null);
    }
  };

  const renderCommentItem = (c: CommentDTO, isReply = false) => {
    const canDelete = Boolean(isAdmin || c.isMine || (user && c.userId === user.id));
    const authorLabel = c.displayName?.trim() || c.username;

    return (
      <div
        key={c.id}
        className={cn(
          'rounded-lg border border-zinc-200/80 bg-white px-2.5 py-2 sm:rounded-xl sm:px-3 sm:py-2.5 dark:border-zinc-800/80 dark:bg-zinc-950/80',
          isReply &&
            'ml-3 border-zinc-200/60 bg-zinc-50/70 sm:ml-5 dark:border-zinc-800/60 dark:bg-zinc-900/40',
        )}
      >
        <div className="flex flex-wrap items-center justify-between gap-1.5">
          <div className="flex flex-wrap items-center gap-1.5">
            {isReply && <CornerDownRight aria-hidden="true" className="size-3 text-zinc-400" />}
            <span className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              {authorLabel}
            </span>
            {c.role === 'admin' && (
              <Badge variant="default" size="sm">
                管理员
              </Badge>
            )}
            <Badge variant="outline" size="sm">
              {TAG_LABELS[c.tag] ?? c.tag}
            </Badge>
            {c.status === 'pending' && (
              <Badge variant="warning" size="sm">
                待审核（仅自己可见）
              </Badge>
            )}
          </div>
          <span className="text-[11px] text-zinc-400 tabular-nums dark:text-zinc-500">
            {formatCommentTime(c.createdAt)}
          </span>
        </div>

        <p className="mt-1.5 whitespace-pre-wrap break-words text-[13px] leading-relaxed text-zinc-700 dark:text-zinc-300">
          {c.content}
        </p>

        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => void handleLike(c)}
              aria-pressed={c.likedByMe}
              className={cn(
                'inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border px-2 text-[11px] font-medium tabular-nums transition-colors',
                c.likedByMe
                  ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                  : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-100',
                FOCUS_RING,
              )}
            >
              <ThumbsUp aria-hidden="true" className="size-3" />
              <span>{c.likeCount > 0 ? c.likeCount : '赞'}</span>
            </button>

            <button
              type="button"
              onClick={() => {
                if (!authenticated) {
                  onRequireAuth?.();
                  return;
                }
                setReplyTarget(c);
              }}
              className={cn(
                'inline-flex h-6 cursor-pointer items-center rounded-full px-2 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100',
                FOCUS_RING,
              )}
            >
              回复
            </button>
          </div>

          <div className="flex items-center gap-1">
            {!c.isMine && c.status === 'approved' && (
              <button
                type="button"
                disabled={Boolean(c.reportedByMe)}
                onClick={() => {
                  if (!authenticated) {
                    onRequireAuth?.();
                    return;
                  }
                  setReportReason('spam_ad');
                  setReportDetail('');
                  setReportingId((cur) => (cur === c.id ? null : c.id));
                }}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-zinc-400 transition-colors hover:bg-amber-50 hover:text-amber-700 disabled:cursor-default disabled:opacity-60 dark:text-zinc-500 dark:hover:bg-amber-950/30 dark:hover:text-amber-300',
                  FOCUS_RING,
                )}
              >
                <Flag aria-hidden="true" className="size-3" />
                <span>{c.reportedByMe ? '已举报' : '举报'}</span>
              </button>
            )}

            {isAdmin && c.status === 'pending' && (
              <button
                type="button"
                disabled={busyId === c.id}
                onClick={() => void handleAdminApprove(c)}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md border border-emerald-200 bg-emerald-50 px-2 text-[11px] font-medium text-emerald-700 transition-colors hover:bg-emerald-100 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-300',
                  FOCUS_RING,
                )}
              >
                <Check aria-hidden="true" className="size-3" />
                <span>通过</span>
              </button>
            )}

            {canDelete && (
              <button
                type="button"
                disabled={busyId === c.id}
                onClick={() => void handleDelete(c)}
                className={cn(
                  'inline-flex h-6 cursor-pointer items-center gap-1 rounded-md px-2 text-[11px] font-medium text-zinc-500 transition-colors hover:bg-rose-50 hover:text-rose-600 dark:text-zinc-400 dark:hover:bg-rose-950/40 dark:hover:text-rose-400',
                  FOCUS_RING,
                )}
              >
                <Trash2 aria-hidden="true" className="size-3" />
                <span>删除</span>
              </button>
            )}
          </div>
        </div>

        {reportingId === c.id && (
          <div className="mt-2.5 space-y-2 rounded-lg border border-amber-200/80 bg-amber-50/50 p-2.5 dark:border-amber-500/25 dark:bg-amber-950/20">
            <div className="flex items-center justify-between text-[11px] font-medium text-amber-900 dark:text-amber-200">
              <span>选择举报原因（防滥用算法会综合核验）</span>
              <button
                type="button"
                aria-label="取消举报"
                onClick={() => setReportingId(null)}
                className="cursor-pointer text-amber-700/70 hover:text-amber-900 dark:text-amber-300/70 dark:hover:text-amber-200"
              >
                <X aria-hidden="true" className="size-3.5" />
              </button>
            </div>
            <div className="flex flex-wrap gap-1.5">
              {REPORT_REASONS.map((r) => (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => setReportReason(r.id)}
                  className={cn(
                    'cursor-pointer rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
                    reportReason === r.id
                      ? 'border-amber-700 bg-amber-700 text-white dark:border-amber-400 dark:bg-amber-400 dark:text-zinc-950'
                      : 'border-amber-200 bg-white text-zinc-700 hover:border-amber-400 dark:border-amber-500/30 dark:bg-zinc-950 dark:text-zinc-300',
                    FOCUS_RING,
                  )}
                >
                  {r.label}
                </button>
              ))}
            </div>
            <div className="flex flex-wrap items-center gap-1.5">
              <input
                type="text"
                maxLength={200}
                value={reportDetail}
                onChange={(e) => setReportDetail(e.target.value)}
                placeholder="补充说明（选填，最多 200 字）"
                className={cn(
                  'h-7 min-w-[160px] flex-1 rounded-lg border border-zinc-200 bg-white px-2.5 text-[11px] text-zinc-900 placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100',
                  FOCUS_RING,
                )}
              />
              <Button
                size="xs"
                disabled={reportSubmitting}
                onClick={() => void handleSubmitReport(c)}
                className="gap-1"
              >
                {reportSubmitting && <Loader2 aria-hidden="true" className="size-3 animate-spin" />}
                <span>提交举报</span>
              </Button>
            </div>
          </div>
        )}
      </div>
    );
  };

  return (
    <div
      className={cn(
        'rounded-xl border border-zinc-200/80 bg-zinc-50/70 dark:border-zinc-800/80 dark:bg-zinc-900/40',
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
          'flex w-full cursor-pointer items-center justify-between gap-2 px-2.5 py-2 text-left text-xs transition-colors hover:bg-zinc-100/70 sm:px-3.5 sm:py-2.5 dark:hover:bg-zinc-900/80',
          expanded
            ? 'rounded-t-xl border-b border-zinc-200/80 dark:border-zinc-800/80'
            : 'rounded-xl',
          FOCUS_RING,
        )}
      >
        <span className="flex items-center gap-2 font-medium text-zinc-800 dark:text-zinc-200">
          <MessageSquare
            aria-hidden="true"
            className="size-3.5 text-zinc-500 dark:text-zinc-400"
          />
          <span className="tabular-nums">
            本题讨论 ({displayedTotal}) · {expanded ? '收起讨论' : '展开口诀与辨析'}
          </span>
        </span>
        {expanded ? (
          <ChevronUp aria-hidden="true" className="size-3.5 text-zinc-500" />
        ) : (
          <ChevronDown aria-hidden="true" className="size-3.5 text-zinc-500" />
        )}
      </button>

      {expanded && (
        <div className="space-y-2.5 p-2.5 sm:space-y-3 sm:p-3.5">
          <div className="flex items-center justify-between gap-2">
            <div className="inline-flex rounded-full border border-zinc-200 bg-white p-0.5 dark:border-zinc-800 dark:bg-zinc-950">
              {(['hot', 'new'] as const).map((s) => (
                <button
                  key={s}
                  type="button"
                  onClick={() => {
                    setError(null);
                    setSort(s);
                  }}
                  className={cn(
                    'cursor-pointer rounded-full px-2.5 py-0.5 text-[11px] font-medium transition-colors',
                    sort === s
                      ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                      : 'text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100',
                  )}
                >
                  {s === 'hot' ? '热门' : '最新'}
                </button>
              ))}
            </div>
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              仅展示高信噪比口诀与易混辨析
            </span>
          </div>

          {error && (
            <InlineAlert
              tone="danger"
              description={error}
              onDismiss={() => setError(null)}
              className="p-2.5"
            />
          )}

          {submitNotice && (
            <InlineAlert
              tone="warning"
              description={submitNotice}
              onDismiss={() => setSubmitNotice(null)}
              className="p-2.5"
            />
          )}

          {authenticated ? (
            <form onSubmit={handleSubmit} className="space-y-2">
              <div className="flex flex-wrap items-center gap-1.5">
                <span className="text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                  标签：
                </span>
                {COMMENT_TAGS.map((t) => {
                  const active = selectedTag === t.id;
                  return (
                    <button
                      key={t.id}
                      type="button"
                      onClick={() => setSelectedTag(t.id)}
                      className={cn(
                        'cursor-pointer rounded-full border px-2 py-0.5 text-[11px] font-medium transition-colors',
                        active
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                          : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700',
                        FOCUS_RING,
                      )}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>

              {replyTarget && (
                <div className="flex items-center justify-between rounded-lg bg-zinc-100 px-2.5 py-1 text-[11px] text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400">
                  <span>回复 @{replyTarget.displayName || replyTarget.username}</span>
                  <button
                    type="button"
                    onClick={() => setReplyTarget(null)}
                    aria-label="取消回复"
                    className="cursor-pointer text-zinc-400 hover:text-zinc-800 dark:hover:text-zinc-200"
                  >
                    <X aria-hidden="true" className="size-3.5" />
                  </button>
                </div>
              )}

              <div className="space-y-1.5">
                <textarea
                  rows={2}
                  maxLength={MAX_COMMENT_LENGTH}
                  value={content}
                  onChange={(e) => setContent(e.target.value)}
                  placeholder="分享你的记忆口诀、易混词对比或教材页码（纯文本，限 400 字）"
                  className={cn(
                    'w-full resize-none rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs leading-relaxed text-zinc-950 placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500',
                    FOCUS_RING,
                  )}
                />
                {!isAdmin && !pledgeAccepted && (
                  <div className="rounded-xl border border-amber-200/90 bg-amber-50/70 p-2.5 text-[11px] leading-relaxed text-amber-950 dark:border-amber-500/30 dark:bg-amber-950/25 dark:text-amber-200">
                    <div className="flex items-start gap-2">
                      <ShieldCheck
                        aria-hidden="true"
                        className="mt-0.5 size-3.5 shrink-0 text-amber-600 dark:text-amber-400"
                      />
                      <div className="space-y-1.5">
                        <p className="font-semibold">首次评论前的小提醒：请一起守护这里</p>
                        <p className="text-amber-900/90 dark:text-amber-200/90">
                          这个小站靠大家共同维护才能长久用下去。请只分享记忆口诀、易混辨析、教材页码与避坑经验，不发广告引流、不辱骂引战、不聊涉政敏感内容——别最后搞得大家都没得用。
                        </p>
                        <label className="flex cursor-pointer items-center gap-1.5 font-medium">
                          <input
                            type="checkbox"
                            checked={pledgeChecked}
                            onChange={(e) => setPledgeChecked(e.target.checked)}
                            className="size-3.5 rounded border-amber-400 accent-zinc-900 dark:accent-zinc-100"
                          />
                          <span>我承诺共同维护良好讨论环境，文明发言</span>
                        </label>
                      </div>
                    </div>
                  </div>
                )}

                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11px] text-zinc-400 tabular-nums dark:text-zinc-500">
                    {content.length}/{MAX_COMMENT_LENGTH}
                  </span>
                  <Button
                    type="submit"
                    size="xs"
                    disabled={submitting || !content.trim() || (!isAdmin && !pledgeAccepted && !pledgeChecked)}
                    className="gap-1.5"
                  >
                    {submitting ? (
                      <Loader2 aria-hidden="true" className="size-3 animate-spin" />
                    ) : (
                      <Send aria-hidden="true" className="size-3" />
                    )}
                    <span>发布</span>
                  </Button>
                </div>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-dashed border-zinc-200 bg-white/80 px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950/50">
              <span className="text-zinc-600 dark:text-zinc-400">
                登录后可发表记忆口诀、点赞与回复同学辨析
              </span>
              {onRequireAuth && (
                <Button variant="outline" size="xs" onClick={onRequireAuth}>
                  登录 / 注册
                </Button>
              )}
            </div>
          )}

          {isLoading ? (
            <div className="flex items-center justify-center gap-2 py-6 text-xs text-zinc-500">
              <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              <span>正在加载讨论…</span>
            </div>
          ) : threaded.roots.length === 0 ? (
            <p className="py-5 text-center text-xs text-zinc-500 dark:text-zinc-400">
              本题暂无讨论，欢迎分享你的第一条记忆口诀或避坑提示。
            </p>
          ) : (
            <div className="space-y-2">
              {threaded.roots.map((root) => {
                const replies = threaded.repliesByParent.get(root.id) ?? [];
                return (
                  <div key={root.id} className="space-y-1.5">
                    {renderCommentItem(root, false)}
                    {replies.map((reply) => renderCommentItem(reply, true))}
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const QuestionCommentsSection: React.FC<QuestionCommentsSectionProps> = (props) => (
  <QuestionCommentsInner key={props.questionId} {...props} />
);
