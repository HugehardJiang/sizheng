import {
  Activity,
  ArrowLeft,
  Ban,
  BookOpen,
  CheckCircle2,
  Clock,
  KeyRound,
  Loader2,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  Sparkles,
  Trophy,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  type AdminUserDetailDTO,
  ApiError,
  fetchAdminUserDetail,
  resetAdminUserPassword,
  setAdminUserBan,
} from '../../api';
import { Badge, Button, InlineAlert } from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';

const COURSE_LABELS: Record<string, string> = {
  mayuan: '马原',
  xigai: '习概',
  shigang: '史纲',
  maogai: '毛概',
  sixiu: '思修',
  all: '全部科目',
};

function courseLabel(courseId: string): string {
  return COURSE_LABELS[courseId] ?? courseId;
}

function formatDateTime(ms?: number): string {
  if (!ms || ms <= 0) return '—';
  return new Date(ms).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

function formatRelative(ms?: number): string {
  if (!ms || ms <= 0) return '从未';
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前`;
  return new Date(ms).toLocaleDateString('zh-CN');
}

const INPUT_CLASS = cn(
  'h-8 w-full rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-950 placeholder:text-zinc-400',
  'dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500',
  FOCUS_RING,
);

export interface AdminUserDetailViewProps {
  userId: number;
  onBack: () => void;
  onUserUpdated?: (userId: number, patch: { banned?: boolean }) => void;
}

export const AdminUserDetailView: React.FC<AdminUserDetailViewProps> = ({
  userId,
  onBack,
  onUserUpdated,
}) => {
  const [detail, setDetail] = useState<AdminUserDetailDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [reloadNonce, setReloadNonce] = useState(0);
  const [busy, setBusy] = useState(false);
  const [resetOpen, setResetOpen] = useState(false);
  const [resetPasswordValue, setResetPasswordValue] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const reload = useCallback(() => {
    setLoading(true);
    setError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchAdminUserDetail(userId, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setDetail(res.detail);
          setError(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof ApiError ? err.message : '加载用户详细统计失败');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [userId, reloadNonce]);

  const handleToggleBan = async () => {
    if (!detail || detail.user.role === 'admin') return;
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      const nextBanned = !detail.user.banned;
      await setAdminUserBan(detail.user.id, nextBanned);
      setDetail((prev) =>
        prev
          ? {
              ...prev,
              user: { ...prev.user, banned: nextBanned },
              activity: nextBanned ? { ...prev.activity, activeSessions: 0 } : prev.activity,
            }
          : prev,
      );
      onUserUpdated?.(detail.user.id, { banned: nextBanned });
      setNotice(
        nextBanned
          ? `已封禁用户 @${detail.user.username}，其所有在线会话已立即失效。`
          : `已解封用户 @${detail.user.username}。`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '封禁操作失败');
    } finally {
      setBusy(false);
    }
  };

  const handleResetPassword = async () => {
    if (!detail || detail.user.role === 'admin') return;
    if (resetPasswordValue.length < 6) {
      setError('新密码至少需要 6 位字符');
      return;
    }
    setBusy(true);
    setError(null);
    setNotice(null);
    try {
      await resetAdminUserPassword(detail.user.id, resetPasswordValue);
      setNotice(`已重置用户 @${detail.user.username} 的登录密码并吊销其旧会话。`);
      setResetOpen(false);
      setResetPasswordValue('');
      reload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '重置密码失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Top navigation & quick actions */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
        <div className="flex min-w-0 items-center gap-2">
          <Button variant="outline" size="xs" onClick={onBack} className="shrink-0 gap-1">
            <ArrowLeft aria-hidden="true" className="size-3.5" />
            <span>返回用户列表</span>
          </Button>
          {detail && (
            <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-xs">
              <span className="truncate font-semibold text-zinc-950 dark:text-zinc-50">
                {detail.user.displayName || detail.user.username}
              </span>
              <span className="bui-mono text-[11px] text-zinc-500">@{detail.user.username}</span>
              {detail.user.role === 'admin' ? (
                <Badge variant="default" size="sm">
                  管理员
                </Badge>
              ) : (
                <Badge variant="outline" size="sm">
                  普通用户
                </Badge>
              )}
              {detail.user.banned && (
                <Badge variant="danger" size="sm">
                  已封禁
                </Badge>
              )}
              <Badge variant="outline" size="sm" className="tabular-nums">
                信任 Lv.{detail.user.trustLevel}
              </Badge>
            </div>
          )}
        </div>

        <div className="flex shrink-0 items-center gap-1.5">
          {detail && detail.user.role !== 'admin' && (
            <>
              <Button
                variant="outline"
                size="xs"
                disabled={busy}
                onClick={() => {
                  setResetOpen((v) => !v);
                  setResetPasswordValue('');
                }}
                className="gap-1"
              >
                <KeyRound aria-hidden="true" className="size-3" />
                <span>重置密码</span>
              </Button>
              <Button
                variant={detail.user.banned ? 'outline' : 'destructive'}
                size="xs"
                disabled={busy}
                onClick={() => void handleToggleBan()}
                className="gap-1"
              >
                {detail.user.banned ? (
                  <>
                    <CheckCircle2 aria-hidden="true" className="size-3" />
                    <span>解封</span>
                  </>
                ) : (
                  <>
                    <Ban aria-hidden="true" className="size-3" />
                    <span>封禁</span>
                  </>
                )}
              </Button>
            </>
          )}
          <Button variant="outline" size="xs" onClick={reload} disabled={loading} className="gap-1">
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

      {resetOpen && detail && detail.user.role !== 'admin' && (
        <div className="flex flex-wrap items-center gap-2 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
          <input
            type="password"
            minLength={6}
            value={resetPasswordValue}
            onChange={(e) => setResetPasswordValue(e.target.value)}
            placeholder={`输入 @${detail.user.username} 的新密码（至少 6 位）`}
            className={cn(INPUT_CLASS, 'max-w-xs flex-1')}
          />
          <Button
            size="xs"
            disabled={busy || resetPasswordValue.length < 6}
            onClick={() => void handleResetPassword()}
          >
            确认重置
          </Button>
          <Button
            variant="ghost"
            size="xs"
            onClick={() => {
              setResetOpen(false);
              setResetPasswordValue('');
            }}
          >
            取消
          </Button>
        </div>
      )}

      {loading && !detail ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-500">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>正在聚合学习快照与活动记录…</span>
        </div>
      ) : !detail ? null : (
        <div className="space-y-4">
          {/* Basic account metadata strip */}
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-zinc-200/80 bg-zinc-50/60 px-3.5 py-2 text-[11px] text-zinc-600 tabular-nums dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400">
            <span>ID #{detail.user.id}</span>
            {detail.user.email && <span>邮箱：{detail.user.email}</span>}
            <span>同步序号：{detail.user.syncSeq}</span>
            <span>注册：{formatDateTime(detail.user.createdAt)}</span>
            <span>最近活跃：{formatRelative(detail.activity.lastSeenAt)}</span>
          </div>

          {/* Section 1: Hidden Vault Activation Status */}
          <section className="space-y-2.5 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                <Sparkles aria-hidden="true" className="size-3.5 text-amber-600 dark:text-amber-400" />
                <span>隐藏资料（冲刺资料）激活状态</span>
              </div>
              {detail.vaultUnlocks.length > 0 ? (
                <Badge variant="success" size="sm">
                  已激活 {detail.vaultUnlocks.length} 个科目
                </Badge>
              ) : (
                <Badge variant="outline" size="sm">
                  未激活
                </Badge>
              )}
            </div>

            {detail.vaultUnlocks.length > 0 ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {detail.vaultUnlocks.map((u) => (
                  <div
                    key={`${u.courseId}-${u.unlockedAt}`}
                    className="flex flex-col gap-1 rounded-xl border border-emerald-200/80 bg-emerald-50/50 p-3 text-xs dark:border-emerald-500/30 dark:bg-emerald-500/10"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                      <span className="font-semibold text-emerald-950 dark:text-emerald-200">
                        {courseLabel(u.courseId)} 冲刺资料
                      </span>
                      {u.passcodeLabel ? (
                        <Badge variant="outline" size="sm">
                          {u.passcodeLabel}
                        </Badge>
                      ) : (
                        <Badge variant="outline" size="sm">
                          口令已删除
                        </Badge>
                      )}
                    </div>
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-emerald-800/85 tabular-nums dark:text-emerald-200/80">
                      {u.codePreview && (
                        <span>
                          口令：<code className="bui-mono">{u.codePreview}</code>
                        </span>
                      )}
                      {u.passcodeScope && <span>范围：{courseLabel(u.passcodeScope)}</span>}
                      <span>激活于：{formatDateTime(u.unlockedAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                尚未在登录状态下激活隐藏资料。提示：未登录游客兑换口令仅计入口令使用次数，不绑定具体账号。
              </p>
            )}
          </section>

          {/* Section 2: Study Overview & Course Breakdown */}
          <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                <BookOpen aria-hidden="true" className="size-3.5 text-zinc-500" />
                <span>学习数据总览与分科目明细</span>
              </div>
              {detail.study.lastStudyAt && (
                <span className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                  最近作答：{formatDateTime(detail.study.lastStudyAt)}
                </span>
              )}
            </div>

            {/* 4-card KPI strip */}
            <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">云端已刷题数</div>
                <div className="mt-1 text-lg font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                  {detail.study.attemptedQuestions}
                </div>
                <div className="text-[10px] text-zinc-500 tabular-nums">
                  同步记录 {detail.study.totalCloudRecords} 条
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">累计作答 / 正确率</div>
                <div className="mt-1 flex items-baseline gap-1.5 text-lg font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                  <span>{detail.study.accuracyPct}%</span>
                </div>
                <div className="text-[10px] text-zinc-500 tabular-nums">
                  对 {detail.study.correctCount} · 错 {detail.study.wrongCount}（共{' '}
                  {detail.study.totalAttempts} 次）
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">错题本 / 已掌握</div>
                <div className="mt-1 text-lg font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                  {detail.study.wrongBookCount} / {detail.study.masteredCount}
                </div>
                <div className="text-[10px] text-zinc-500 tabular-nums">
                  收藏题目 {detail.study.bookmarkedCount} 道
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">模考 / 自定义笔记</div>
                <div className="mt-1 text-lg font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                  {detail.study.mockExamCount} 次
                </div>
                <div className="text-[10px] text-zinc-500 tabular-nums">
                  自定义笔记 {detail.study.customNoteCount} 条
                </div>
              </div>
            </div>

            {/* Per-course breakdown */}
            {detail.study.courses.length > 0 ? (
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {detail.study.courses.map((cs) => (
                  <div
                    key={cs.courseId}
                    className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/40 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/30"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-zinc-950 dark:text-zinc-50">
                        {courseLabel(cs.courseId)}
                      </span>
                      <span className="text-[11px] font-semibold text-zinc-700 tabular-nums dark:text-zinc-300">
                        正确率 {cs.accuracyPct}%
                      </span>
                    </div>
                    <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-200 dark:bg-zinc-800">
                      <div
                        className="h-full rounded-full bg-zinc-900 transition-all dark:bg-zinc-100"
                        style={{ width: `${Math.min(100, Math.max(0, cs.accuracyPct))}%` }}
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-x-3 gap-y-1 text-[11px] text-zinc-600 tabular-nums dark:text-zinc-400">
                      <span>已刷：{cs.attemptedQuestions} 题</span>
                      <span>作答：{cs.totalAttempts} 次</span>
                      <span>已掌握：{cs.masteredCount} 题</span>
                      <span>错题本：{cs.wrongBookCount} 题</span>
                      <span>收藏：{cs.bookmarkedCount} 题</span>
                      <span>笔记：{cs.customNoteCount} 条</span>
                      <span>
                        模考：{cs.mockExamCount} 次
                        {cs.avgExamScore !== undefined ? `（均 ${cs.avgExamScore}）` : ''}
                      </span>
                      <span>
                        最高分：{cs.bestExamScore !== undefined ? `${cs.bestExamScore} 分` : '—'}
                      </span>
                    </div>
                    {cs.lastStudyAt && (
                      <div className="text-[10px] text-zinc-500 tabular-nums">
                        最近学习：{formatDateTime(cs.lastStudyAt)}
                      </div>
                    )}
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                该用户暂无已同步到云端的刷题记录。
              </p>
            )}

            {/* Recent mock exams */}
            {detail.study.recentExams.length > 0 && (
              <div className="space-y-1.5 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
                <div className="flex items-center gap-1.5 text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                  <Trophy aria-hidden="true" className="size-3.5" />
                  <span>近期模考记录（最近 {detail.study.recentExams.length} 次）</span>
                </div>
                <div className="divide-y divide-zinc-200/70 overflow-hidden rounded-xl border border-zinc-200/80 dark:divide-zinc-800 dark:border-zinc-800">
                  {detail.study.recentExams.map((ex) => (
                    <div
                      key={ex.examId}
                      className="flex flex-wrap items-center justify-between gap-2 bg-zinc-50/40 px-3 py-2 text-[11px] tabular-nums dark:bg-zinc-900/30"
                    >
                      <div className="flex items-center gap-2">
                        <Badge variant="outline" size="sm">
                          {courseLabel(ex.courseId)}
                        </Badge>
                        <span className="bui-mono text-zinc-500">{ex.examId.slice(0, 16)}</span>
                      </div>
                      <div className="flex items-center gap-3">
                        <span className="font-semibold text-zinc-950 dark:text-zinc-50">
                          {ex.score} 分
                        </span>
                        <span className="text-zinc-500">{formatDateTime(ex.createdAt)}</span>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>

          {/* Section 3: Community & Governance Standing */}
          <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                <MessageSquare aria-hidden="true" className="size-3.5 text-zinc-500" />
                <span>社区互动与风控画像</span>
              </div>
              <div className="flex flex-wrap items-center gap-1.5">
                {detail.community.pledgeAcceptedAt ? (
                  <Badge variant="success" size="sm">
                    已签署讨论公约
                  </Badge>
                ) : (
                  <Badge variant="outline" size="sm">
                    未签署公约
                  </Badge>
                )}
                {detail.community.cooldownUntil && (
                  <Badge variant="danger" size="sm" className="gap-1">
                    <ShieldAlert aria-hidden="true" className="size-3" />
                    冷却至 {formatDateTime(detail.community.cooldownUntil)}
                  </Badge>
                )}
                {detail.community.abuseStrikes > 0 && (
                  <Badge variant="warning" size="sm">
                    违规记次 {detail.community.abuseStrikes}
                  </Badge>
                )}
              </div>
            </div>

            <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-[11px] tabular-nums dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-zinc-500 dark:text-zinc-400">评论（已过 / 待审 / 拒）</div>
                <div className="mt-1 font-semibold text-zinc-950 dark:text-zinc-50">
                  {detail.community.commentsApproved} / {detail.community.commentsPending} /{' '}
                  {detail.community.commentsRejected}
                </div>
              </div>
              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-[11px] tabular-nums dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-zinc-500 dark:text-zinc-400">评论累计获赞</div>
                <div className="mt-1 font-semibold text-zinc-950 dark:text-zinc-50">
                  {detail.community.commentLikesReceived}
                </div>
              </div>
              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-[11px] tabular-nums dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-zinc-500 dark:text-zinc-400">纠错（提 / 采 / 待 / 驳）</div>
                <div className="mt-1 font-semibold text-zinc-950 dark:text-zinc-50">
                  {detail.community.errataSubmitted} / {detail.community.errataPatched} /{' '}
                  {detail.community.errataOpen} / {detail.community.errataRejected}
                </div>
              </div>
              <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-[11px] tabular-nums dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-zinc-500 dark:text-zinc-400">表态投票 / 举报评论</div>
                <div className="mt-1 font-semibold text-zinc-950 dark:text-zinc-50">
                  {detail.community.errataVotesCast} / {detail.community.commentReportsFiled}
                </div>
              </div>
            </div>
          </section>

          {/* Section 4: Recent Login Sessions */}
          <section className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                <Activity aria-hidden="true" className="size-3.5 text-zinc-500" />
                <span>近期登录会话</span>
              </div>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                <span>在线会话：{detail.activity.activeSessions}</span>
                <span>历史总会话：{detail.activity.totalSessions}</span>
                {detail.activity.lastLoginAt && (
                  <span>最近登录：{formatDateTime(detail.activity.lastLoginAt)}</span>
                )}
              </div>
            </div>

            {detail.activity.recentSessions.length > 0 ? (
              <div className="divide-y divide-zinc-200/70 overflow-hidden rounded-xl border border-zinc-200/80 dark:divide-zinc-800 dark:border-zinc-800">
                {detail.activity.recentSessions.map((s, idx) => (
                  <div
                    key={`${s.createdAt}-${idx}`}
                    className="flex flex-col gap-1 bg-zinc-50/40 px-3 py-2 text-[11px] sm:flex-row sm:items-center sm:justify-between dark:bg-zinc-900/30"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant={s.active ? 'success' : 'outline'} size="sm">
                          {s.active ? '在线' : '已过期'}
                        </Badge>
                        {s.ipPrefix && (
                          <code className="bui-mono text-[10px] text-zinc-600 dark:text-zinc-400">
                            {s.ipPrefix}
                          </code>
                        )}
                      </div>
                      <div className="truncate text-[10px] text-zinc-500" title={s.userAgent}>
                        {s.userAgent || '未知客户端'}
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1 text-[10px] text-zinc-500 tabular-nums">
                      <Clock aria-hidden="true" className="size-3" />
                      <span>活跃于 {formatDateTime(s.lastSeenAt)}</span>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <p className="text-[11px] text-zinc-500 dark:text-zinc-400">暂无登录会话记录。</p>
            )}
          </section>
        </div>
      )}
    </div>
  );
};
