import {
  ArrowRightLeft,
  ChevronDown,
  ChevronUp,
  Flag,
  KeyRound,
  Laptop,
  Loader2,
  LogOut,
  RefreshCw,
  Shield,
  Trash2,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  changeAccountPassword,
  listAuthSessions,
  revokeAuthSession,
  type SessionDTO,
} from '../../api';
import { Badge, Button, Drawer, InlineAlert } from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import { type CloudSyncStatus, useAuth } from './AuthContext';

export interface AccountDrawerProps {
  open: boolean;
  onClose: () => void;
  syncStatus: CloudSyncStatus;
  lastSyncedAt?: number | null;
  pendingCount?: number;
  syncError?: string | null;
  unreadReportCount?: number;
  onSyncNow?: () => void;
  onOpenLegacyImport?: () => void;
  onOpenMyReports?: () => void;
  onOpenAdmin?: () => void;
  onLogoutNotice?: (msg: string) => void;
}

const INPUT_CLASS = cn(
  'h-8 w-full rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-950 placeholder:text-zinc-400',
  'dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500',
  FOCUS_RING,
);

function formatRelativeTime(tsMs: number): string {
  if (!tsMs) return '未知';
  const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return new Date(tsMs).toLocaleDateString('zh-CN');
}

function summarizeUserAgent(ua: string): string {
  const s = ua || '';
  if (/iPad/i.test(s)) return 'iPad 浏览器';
  if (/iPhone/i.test(s)) return 'iPhone 浏览器';
  if (/Android/i.test(s)) return 'Android 浏览器';
  if (/Edg\//i.test(s)) return 'Edge 桌面端';
  if (/Chrome\//i.test(s)) return 'Chrome 桌面端';
  if (/Safari\//i.test(s)) return 'Safari 桌面端';
  if (/Firefox\//i.test(s)) return 'Firefox 桌面端';
  return s.slice(0, 32) || '未知设备';
}

export const AccountDrawer: React.FC<AccountDrawerProps> = ({
  open,
  onClose,
  syncStatus,
  lastSyncedAt,
  pendingCount = 0,
  syncError,
  unreadReportCount = 0,
  onSyncNow,
  onOpenLegacyImport,
  onOpenMyReports,
  onOpenAdmin,
  onLogoutNotice,
}) => {
  const { user, isAdmin, logout } = useAuth();
  const [sessions, setSessions] = useState<SessionDTO[]>([]);
  const [loadingSessions, setLoadingSessions] = useState(false);
  const [revokingId, setRevokingId] = useState<string | null>(null);

  const [showPasswordForm, setShowPasswordForm] = useState(false);
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [changingPwd, setChangingPwd] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'danger'; text: string } | null>(
    null,
  );
  const [loggingOut, setLoggingOut] = useState(false);

  const loadSessions = useCallback(async () => {
    setLoadingSessions(true);
    try {
      const res = await listAuthSessions();
      setSessions(res.sessions ?? []);
    } catch {
      // Keep previous list on transient failure
    } finally {
      setLoadingSessions(false);
    }
  }, []);

  useEffect(() => {
    if (!open || !user) return;
    const controller = new AbortController();
    listAuthSessions(controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setSessions(res.sessions ?? []);
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [open, user]);

  const handleRevokeSession = async (sessionId: string) => {
    setRevokingId(sessionId);
    setFeedback(null);
    try {
      await revokeAuthSession(sessionId);
      setSessions((prev) => prev.filter((s) => s.id !== sessionId));
      setFeedback({ tone: 'success', text: '已将该设备会话下线' });
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof ApiError ? err.message : '操作失败，请重试',
      });
    } finally {
      setRevokingId(null);
    }
  };

  const handleChangePassword = async (e: React.FormEvent) => {
    e.preventDefault();
    if (newPassword.length < 6) {
      setFeedback({ tone: 'danger', text: '新密码至少需要 6 位字符' });
      return;
    }
    if (newPassword !== confirmPassword) {
      setFeedback({ tone: 'danger', text: '两次输入的新密码不一致' });
      return;
    }
    setChangingPwd(true);
    setFeedback(null);
    try {
      await changeAccountPassword({ currentPassword, newPassword });
      setCurrentPassword('');
      setNewPassword('');
      setConfirmPassword('');
      setShowPasswordForm(false);
      setFeedback({ tone: 'success', text: '密码已更新，其余设备已自动下线' });
      void loadSessions();
    } catch (err) {
      setFeedback({
        tone: 'danger',
        text: err instanceof ApiError ? err.message : '修改密码失败',
      });
    } finally {
      setChangingPwd(false);
    }
  };

  const handleLogout = async () => {
    setLoggingOut(true);
    try {
      const res = await logout();
      if (onLogoutNotice) {
        if (!res.serverRevoked && res.stashedPendingCount > 0) {
          onLogoutNotice(
            `本机已锁定退出（网络恢复后自动完成服务端注销）；${res.stashedPendingCount} 条未同步进度已安全封存，重新登录本账号将自动续传。`,
          );
        } else if (!res.serverRevoked) {
          onLogoutNotice('本机已锁定退出，网络恢复后将自动完成服务端会话注销。');
        } else if (res.stashedPendingCount > 0) {
          onLogoutNotice(
            `已安全退出，${res.stashedPendingCount} 条未同步进度已暂存本机，下次登录本账号自动恢复续传。`,
          );
        }
      }
      onClose();
    } finally {
      setLoggingOut(false);
    }
  };

  if (!user) return null;

  const statusBadge =
    syncStatus === 'syncing'
      ? { variant: 'warning' as const, label: '同步中' }
      : syncStatus === 'error'
        ? { variant: 'danger' as const, label: '同步异常' }
        : syncStatus === 'offline'
          ? { variant: 'subtle' as const, label: '离线' }
          : { variant: 'success' as const, label: '已同步' };

  return (
    <Drawer
      open={open}
      onClose={onClose}
      side="right"
      title="账号与云同步"
      description={`@${user.username}`}
      className="w-96 max-w-[92vw]"
      footer={
        <div className="flex items-center justify-between gap-2">
          <span className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
            同步序号 #{user.syncSeq}
          </span>
          <Button
            variant="outline"
            size="sm"
            onClick={handleLogout}
            disabled={loggingOut}
            className="gap-1.5"
          >
            {loggingOut ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : (
              <LogOut aria-hidden="true" className="size-3.5" />
            )}
            <span>退出登录</span>
          </Button>
        </div>
      }
    >
      <div className="space-y-4 p-4 sm:p-5">
        {feedback && (
          <InlineAlert
            tone={feedback.tone}
            description={feedback.text}
            onDismiss={() => setFeedback(null)}
            className="p-3"
          />
        )}

        {/* Profile & Sync Card */}
        <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
          <div className="flex items-start justify-between gap-2">
            <div className="min-w-0">
              <div className="flex items-center gap-1.5">
                <span className="truncate text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  {user.displayName || user.username}
                </span>
                {isAdmin && (
                  <Badge variant="default" size="sm">
                    管理员
                  </Badge>
                )}
              </div>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                @{user.username}
                {user.email ? ` · ${user.email}` : ''}
              </p>
            </div>
            <Badge variant={statusBadge.variant} size="sm">
              {statusBadge.label}
            </Badge>
          </div>

          <div className="mt-3 flex items-center justify-between gap-2 border-t border-zinc-200/80 pt-2.5 text-[11px] text-zinc-500 dark:border-zinc-800 dark:text-zinc-400">
            <span className="tabular-nums">
              {lastSyncedAt ? `上次同步：${formatRelativeTime(lastSyncedAt)}` : '本地变更自动防抖同步'}
              {pendingCount > 0 ? ` · 待传 ${pendingCount} 项` : ''}
            </span>
            {onSyncNow && (
              <Button
                variant="ghost"
                size="xs"
                onClick={onSyncNow}
                disabled={syncStatus === 'syncing'}
                className="h-6 gap-1 px-2 text-[11px]"
              >
                <RefreshCw
                  aria-hidden="true"
                  className={cn('size-3', syncStatus === 'syncing' && 'animate-spin')}
                />
                <span>立即同步</span>
              </Button>
            )}
          </div>

          {syncError && (
            <p className="mt-2 text-[11px] text-rose-600 dark:text-rose-400">{syncError}</p>
          )}
        </div>

        {/* Quick Actions */}
        <div className="space-y-1.5">
          {isAdmin && onOpenAdmin && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenAdmin();
              }}
              className={cn(
                'flex w-full cursor-pointer items-center justify-between rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-left text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-900',
                FOCUS_RING,
              )}
            >
              <span className="flex items-center gap-2">
                <Shield aria-hidden="true" className="size-4 text-zinc-600 dark:text-zinc-400" />
                <span>管理工作台（纠错 / 评论 / 口令 / 用户）</span>
              </span>
            </button>
          )}

          {onOpenLegacyImport && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenLegacyImport();
              }}
              className={cn(
                'flex w-full cursor-pointer items-center justify-between rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-left text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-900',
                FOCUS_RING,
              )}
            >
              <span className="flex items-center gap-2">
                <ArrowRightLeft
                  aria-hidden="true"
                  className="size-4 text-zinc-600 dark:text-zinc-400"
                />
                <span>从旧版马原 / 习概迁入进度</span>
              </span>
            </button>
          )}

          {onOpenMyReports && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenMyReports();
              }}
              className={cn(
                'flex w-full cursor-pointer items-center justify-between rounded-xl border border-zinc-200 bg-white px-3.5 py-2.5 text-left text-xs font-medium text-zinc-900 transition-colors hover:bg-zinc-50 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:bg-zinc-900',
                FOCUS_RING,
              )}
            >
              <span className="flex items-center gap-2">
                <Flag aria-hidden="true" className="size-4 text-zinc-600 dark:text-zinc-400" />
                <span>我的错题纠错记录</span>
              </span>
              {unreadReportCount > 0 && (
                <Badge variant="success" size="sm">
                  {unreadReportCount} 条新进展
                </Badge>
              )}
            </button>
          )}
        </div>

        {/* Password Change */}
        <div className="rounded-xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
          <button
            type="button"
            aria-expanded={showPasswordForm}
            onClick={() => setShowPasswordForm((v) => !v)}
            className={cn(
              'flex w-full cursor-pointer items-center justify-between px-3.5 py-2.5 text-xs font-medium text-zinc-900 dark:text-zinc-100',
              FOCUS_RING,
            )}
          >
            <span className="flex items-center gap-2">
              <KeyRound aria-hidden="true" className="size-3.5 text-zinc-500" />
              <span>修改登录密码</span>
            </span>
            {showPasswordForm ? (
              <ChevronUp aria-hidden="true" className="size-3.5 text-zinc-400" />
            ) : (
              <ChevronDown aria-hidden="true" className="size-3.5 text-zinc-400" />
            )}
          </button>

          {showPasswordForm && (
            <form
              onSubmit={handleChangePassword}
              className="space-y-2.5 border-t border-zinc-200 p-3.5 dark:border-zinc-800"
            >
              <input
                type="password"
                autoComplete="current-password"
                required
                placeholder="当前密码"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                className={INPUT_CLASS}
              />
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={6}
                placeholder="新密码（至少 6 位）"
                value={newPassword}
                onChange={(e) => setNewPassword(e.target.value)}
                className={INPUT_CLASS}
              />
              <input
                type="password"
                autoComplete="new-password"
                required
                minLength={6}
                placeholder="再次输入新密码"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                className={INPUT_CLASS}
              />
              <Button type="submit" size="sm" disabled={changingPwd} className="w-full">
                {changingPwd ? '提交中…' : '保存新密码'}
              </Button>
            </form>
          )}
        </div>

        {/* Active Sessions */}
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <h3 className="text-xs font-semibold text-zinc-700 dark:text-zinc-300">
              在线设备会话 ({sessions.length})
            </h3>
            <button
              type="button"
              onClick={() => void loadSessions()}
              disabled={loadingSessions}
              className="cursor-pointer text-[11px] text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              {loadingSessions ? '刷新中…' : '刷新'}
            </button>
          </div>

          <div className="space-y-1.5">
            {sessions.map((s) => (
              <div
                key={s.id}
                className="flex items-center justify-between gap-2 rounded-xl border border-zinc-200 bg-white px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5">
                    <Laptop aria-hidden="true" className="size-3.5 shrink-0 text-zinc-500" />
                    <span className="truncate font-medium text-zinc-900 dark:text-zinc-100">
                      {summarizeUserAgent(s.userAgent)}
                    </span>
                    {s.current && (
                      <Badge variant="success" size="sm">
                        当前
                      </Badge>
                    )}
                  </div>
                  <p className="mt-0.5 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                    {s.ipPrefix || '本地'} · 活跃于 {formatRelativeTime(s.lastSeenAt)}
                  </p>
                </div>

                {!s.current && (
                  <Button
                    variant="ghost"
                    size="xs"
                    disabled={revokingId === s.id}
                    onClick={() => void handleRevokeSession(s.id)}
                    aria-label="下线该设备"
                    className="shrink-0 text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-950/40"
                  >
                    <Trash2 aria-hidden="true" className="size-3.5" />
                  </Button>
                )}
              </div>
            ))}
            {!loadingSessions && sessions.length === 0 && (
              <p className="py-3 text-center text-xs text-zinc-500 dark:text-zinc-400">
                暂无会话记录
              </p>
            )}
          </div>
        </div>
      </div>
    </Drawer>
  );
};
