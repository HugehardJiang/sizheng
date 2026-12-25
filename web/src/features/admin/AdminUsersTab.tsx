import {
  Ban,
  BarChart3,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Sparkles,
  Users,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  type AdminUserDTO,
  type AdminUsersSummaryDTO,
  ApiError,
  fetchAdminSettings,
  fetchAdminUsers,
  resetAdminUserPassword,
  setAdminUserBan,
  updateAdminSettings,
} from '../../api';
import { Badge, Button, EmptyState, InlineAlert } from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import {
  SEASONAL_THEME_OPTIONS,
  normalizeSeasonalTheme,
  type SeasonalTheme,
} from '../seasonal';
import { AdminUserDetailView } from './AdminUserDetailView';

const PAGE_SIZE = 30;

const COURSE_SHORT: Record<string, string> = {
  mayuan: '马原',
  xigai: '习概',
  shigang: '史纲',
  maogai: '毛概',
  sixiu: '思修',
};

type UserFilter = 'all' | 'vault' | 'banned';

const INPUT_CLASS = cn(
  'h-8 w-full rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-950 placeholder:text-zinc-400',
  'dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500',
  FOCUS_RING,
);

function formatRelative(ms?: number): string {
  if (!ms || ms <= 0) return '从未活跃';
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 60) return '刚刚活跃';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前活跃`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前活跃`;
  if (diffSec < 86400 * 30) return `${Math.floor(diffSec / 86400)} 天前活跃`;
  return `活跃于 ${new Date(ms).toLocaleDateString('zh-CN')}`;
}

export interface AdminUsersTabProps {
  currentSeasonalTheme?: SeasonalTheme;
  onSeasonalThemeChanged?: (theme: SeasonalTheme) => void;
}

export const AdminUsersTab: React.FC<AdminUsersTabProps> = ({
  currentSeasonalTheme,
  onSeasonalThemeChanged,
}) => {
  const [searchInput, setSearchInput] = useState('');
  const [queryText, setQueryText] = useState('');
  const [filter, setFilter] = useState<UserFilter>('all');
  const [page, setPage] = useState(0);

  const [users, setUsers] = useState<AdminUserDTO[]>([]);
  const [total, setTotal] = useState(0);
  const [summary, setSummary] = useState<AdminUsersSummaryDTO | null>(null);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [selectedUserId, setSelectedUserId] = useState<number | null>(null);
  const [resetTargetId, setResetTargetId] = useState<number | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');

  // Legacy upstream URL & seasonal theme settings
  const [legacyMayuanUrl, setLegacyMayuanUrl] = useState('');
  const [legacyXigaiUrl, setLegacyXigaiUrl] = useState('');
  const [seasonalTheme, setSeasonalTheme] = useState<SeasonalTheme>(
    currentSeasonalTheme ?? 'none',
  );
  const [savingTheme, setSavingTheme] = useState(false);
  const [savingSettings, setSavingSettings] = useState(false);

  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const triggerReload = useCallback(() => {
    setLoadingUsers(true);
    setError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchAdminUsers({
      q: queryText || undefined,
      filter,
      limit: PAGE_SIZE,
      offset: page * PAGE_SIZE,
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setUsers(res.users ?? []);
          setTotal(res.total ?? (res.users?.length ?? 0));
          if (res.summary) setSummary(res.summary);
          setError(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof ApiError ? err.message : '加载用户列表失败');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingUsers(false);
        }
      });
    return () => controller.abort();
  }, [queryText, filter, page, reloadNonce]);

  useEffect(() => {
    const controller = new AbortController();
    fetchAdminSettings(controller.signal)
      .then((s) => {
        if (!controller.signal.aborted) {
          setLegacyMayuanUrl(s.legacyMayuanUrl || '');
          setLegacyXigaiUrl(s.legacyXigaiUrl || '');
          setSeasonalTheme(normalizeSeasonalTheme(s.seasonalTheme));
        }
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, []);

  const handleToggleBan = async (u: AdminUserDTO) => {
    if (u.role === 'admin') return;
    setBusyUserId(u.id);
    setError(null);
    setNotice(null);
    try {
      const nextBanned = !u.banned;
      await setAdminUserBan(u.id, nextBanned);
      setUsers((prev) =>
        prev.map((item) => (item.id === u.id ? { ...item, banned: nextBanned } : item)),
      );
      setSummary((prev) =>
        prev
          ? {
              ...prev,
              bannedUsers: Math.max(0, prev.bannedUsers + (nextBanned ? 1 : -1)),
            }
          : prev,
      );
      setNotice(
        nextBanned
          ? `已封禁用户 @${u.username}，其所有在线会话已立即失效。`
          : `已解封用户 @${u.username}。`,
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '封禁操作失败');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleResetPassword = async (u: AdminUserDTO) => {
    if (u.role === 'admin') return;
    if (resetPasswordValue.length < 6) {
      setError('新密码至少需要 6 位字符');
      return;
    }
    setBusyUserId(u.id);
    setError(null);
    setNotice(null);
    try {
      await resetAdminUserPassword(u.id, resetPasswordValue);
      setNotice(`已重置用户 @${u.username} 的登录密码并吊销其旧会话。`);
      setResetTargetId(null);
      setResetPasswordValue('');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '重置密码失败');
    } finally {
      setBusyUserId(null);
    }
  };

  const handleSelectSeasonalTheme = async (next: SeasonalTheme) => {
    if (savingTheme || next === seasonalTheme) return;
    setSavingTheme(true);
    setError(null);
    setNotice(null);
    try {
      await updateAdminSettings({ seasonalTheme: next });
      setSeasonalTheme(next);
      onSeasonalThemeChanged?.(next);
      const label =
        SEASONAL_THEME_OPTIONS.find((opt) => opt.id === next)?.title ?? next;
      setNotice(`已将全站节日主题切换为「${label}」，刷新页面或新访客访问时自动同步。`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存节日主题失败');
    } finally {
      setSavingTheme(false);
    }
  };

  const handleSaveLegacyUrls = async (e: React.FormEvent) => {
    e.preventDefault();
    setSavingSettings(true);
    setError(null);
    setNotice(null);
    try {
      await updateAdminSettings({
        legacyMayuanUrl: legacyMayuanUrl.trim(),
        legacyXigaiUrl: legacyXigaiUrl.trim(),
      });
      setNotice('旧站 6 位码迁移上游白名单 URL 已保存并立即生效。');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '保存旧站上游 URL 失败');
    } finally {
      setSavingSettings(false);
    }
  };

  const handleSelectFilter = (next: UserFilter) => {
    if (next === filter) return;
    setLoadingUsers(true);
    setFilter(next);
    setPage(0);
  };

  const totalPages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  if (selectedUserId !== null) {
    return (
      <AdminUserDetailView
        userId={selectedUserId}
        onBack={() => setSelectedUserId(null)}
        onUserUpdated={(uid, patch) => {
          if (patch.banned !== undefined) {
            setUsers((prev) =>
              prev.map((item) => (item.id === uid ? { ...item, banned: patch.banned! } : item)),
            );
            triggerReload();
          }
        }}
      />
    );
  }

  return (
    <div className="space-y-5">
      {/* Explicit CLI-only privilege root security notice */}
      <InlineAlert
        tone="info"
        title="安全边界：管理员提权仅限服务器 CLI"
        description={
          <span>
            为防止 Web 会话泄露导致提权风险，本工作台仅管理普通用户账号（封禁 / 解封 / 重置密码），不提供任何
            Web 端管理员提权入口。授予或撤销管理员权限请在服务器命令行执行：
            <code className="bui-mono ml-1 rounded bg-zinc-200/80 px-1.5 py-0.5 text-[11px] text-zinc-900 dark:bg-zinc-800 dark:text-zinc-100">
              sizheng user role &lt;username&gt; admin|user
            </code>
          </span>
        }
      />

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

      {/* User Management Section */}
      <div className="space-y-3">
        {/* Filter Pill Tabs */}
        <div className="flex flex-wrap items-center gap-1.5">
          {[
            { id: 'all' as const, label: '全部用户', count: summary?.totalUsers },
            { id: 'vault' as const, label: '已激活隐藏资料', count: summary?.vaultUnlockedUsers },
            { id: 'banned' as const, label: '已封禁', count: summary?.bannedUsers },
          ].map((tab) => {
            const active = filter === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                aria-pressed={active}
                onClick={() => handleSelectFilter(tab.id)}
                className={cn(
                  'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full border px-3 text-xs font-medium transition-colors',
                  active
                    ? 'border-zinc-950 bg-zinc-950 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                    : 'border-zinc-200 bg-white text-zinc-600 hover:border-zinc-300 hover:text-zinc-950 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:text-zinc-100',
                  FOCUS_RING,
                )}
              >
                {tab.id === 'vault' && <Sparkles aria-hidden="true" className="size-3" />}
                <span>{tab.label}</span>
                {tab.count !== undefined && (
                  <span
                    className={cn(
                      'rounded-full px-1.5 py-0.2 text-[10px] tabular-nums',
                      active
                        ? 'bg-white/20 text-white dark:bg-zinc-950/15 dark:text-zinc-950'
                        : 'bg-zinc-100 text-zinc-600 dark:bg-zinc-900 dark:text-zinc-400',
                    )}
                  >
                    {tab.count}
                  </span>
                )}
              </button>
            );
          })}
        </div>

        {filter === 'vault' && (
          <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
            仅展示在登录状态下使用冲刺口令激活隐藏资料的账号；未登录游客兑换仅计入口令使用次数。
          </p>
        )}

        <div className="flex flex-wrap items-center justify-between gap-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              setLoadingUsers(true);
              setPage(0);
              setQueryText(searchInput.trim());
            }}
            className="flex items-center gap-1.5"
          >
            <div className="relative">
              <Search
                aria-hidden="true"
                className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-zinc-400"
              />
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="搜索用户名 / 昵称 / 邮箱"
                className={cn(
                  'h-8 w-56 rounded-lg border border-zinc-200 bg-white pr-2.5 pl-8 text-xs text-zinc-950 placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50',
                  FOCUS_RING,
                )}
              />
            </div>
            <Button type="submit" variant="outline" size="xs">
              搜索
            </Button>
          </form>

          <Button
            variant="outline"
            size="xs"
            onClick={triggerReload}
            disabled={loadingUsers}
            className="gap-1"
          >
            <RefreshCw aria-hidden="true" className={cn('size-3', loadingUsers && 'animate-spin')} />
            <span>刷新</span>
          </Button>
        </div>

        {loadingUsers && users.length === 0 ? (
          <div className="flex items-center justify-center gap-2 py-8 text-xs text-zinc-500">
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            <span>加载中…</span>
          </div>
        ) : users.length === 0 ? (
          <EmptyState
            icon={Users}
            title={filter === 'vault' ? '暂无已激活隐藏资料的账号' : '未找到匹配用户'}
          />
        ) : (
          <div className="space-y-2">
            {users.map((u) => {
              const isRegularUser = u.role !== 'admin';
              const isBusy = busyUserId === u.id;
              const isResetting = resetTargetId === u.id;
              const unlocks = u.vaultUnlocks ?? [];
              const unlockSummary = unlocks
                .map((item) => COURSE_SHORT[item.courseId] ?? item.courseId)
                .join(' · ');
              const unlockTooltip = unlocks
                .map((item) => {
                  const cname = COURSE_SHORT[item.courseId] ?? item.courseId;
                  const lbl = item.passcodeLabel ? ` · ${item.passcodeLabel}` : '';
                  const dt = new Date(item.unlockedAt).toLocaleString('zh-CN');
                  return `${cname}${lbl} (${dt})`;
                })
                .join('\n');

              return (
                <div
                  key={u.id}
                  className="rounded-2xl border border-zinc-200 bg-white p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                >
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-semibold text-zinc-950 dark:text-zinc-50">
                          {u.displayName || u.username}
                        </span>
                        <span className="bui-mono text-[11px] text-zinc-500">@{u.username}</span>
                        {u.role === 'admin' ? (
                          <Badge variant="default" size="sm">
                            管理员 (CLI 受控)
                          </Badge>
                        ) : (
                          <Badge variant="outline" size="sm">
                            普通用户
                          </Badge>
                        )}
                        {unlocks.length > 0 && (
                          <Badge
                            variant="success"
                            size="sm"
                            className="gap-1"
                            title={unlockTooltip}
                          >
                            <Sparkles aria-hidden="true" className="size-2.5" />
                            <span>隐藏资料: {unlockSummary}</span>
                          </Badge>
                        )}
                        {u.banned && (
                          <Badge variant="danger" size="sm">
                            已封禁
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                        <span>ID #{u.id}</span>
                        <span>· 云端 {u.cloudQuestionRecords ?? 0} 题</span>
                        <span>· 模考 {u.mockExamCount ?? 0} 次</span>
                        <span>· {formatRelative(u.lastSeenAt)}</span>
                        {u.email && <span>· {u.email}</span>}
                        <span>· 注册于 {new Date(u.createdAt).toLocaleDateString('zh-CN')}</span>
                      </div>
                    </div>

                    <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => setSelectedUserId(u.id)}
                        className="gap-1"
                      >
                        <BarChart3 aria-hidden="true" className="size-3" />
                        <span>详细统计</span>
                      </Button>

                      {isRegularUser && (
                        <>
                          <Button
                            variant="outline"
                            size="xs"
                            disabled={isBusy}
                            onClick={() => {
                              setResetTargetId(isResetting ? null : u.id);
                              setResetPasswordValue('');
                            }}
                            className="gap-1"
                          >
                            <KeyRound aria-hidden="true" className="size-3" />
                            <span>重置密码</span>
                          </Button>
                          <Button
                            variant={u.banned ? 'outline' : 'destructive'}
                            size="xs"
                            disabled={isBusy}
                            onClick={() => void handleToggleBan(u)}
                            className="gap-1"
                          >
                            {u.banned ? (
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
                    </div>
                  </div>

                  {isRegularUser && isResetting && (
                    <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-zinc-200/80 pt-3 dark:border-zinc-800">
                      <input
                        type="password"
                        minLength={6}
                        value={resetPasswordValue}
                        onChange={(e) => setResetPasswordValue(e.target.value)}
                        placeholder={`输入 @${u.username} 的新密码（至少 6 位）`}
                        className={cn(INPUT_CLASS, 'max-w-xs flex-1')}
                      />
                      <Button
                        size="xs"
                        disabled={isBusy || resetPasswordValue.length < 6}
                        onClick={() => void handleResetPassword(u)}
                      >
                        确认重置
                      </Button>
                      <Button
                        variant="ghost"
                        size="xs"
                        onClick={() => {
                          setResetTargetId(null);
                          setResetPasswordValue('');
                        }}
                      >
                        取消
                      </Button>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination */}
        {total > PAGE_SIZE && (
          <div className="flex items-center justify-between gap-2 pt-1 text-xs text-zinc-500 tabular-nums">
            <span>
              共 {total} 位用户 · 第 {page + 1} / {totalPages} 页
            </span>
            <div className="flex items-center gap-1.5">
              <Button
                variant="outline"
                size="xs"
                disabled={page === 0 || loadingUsers}
                onClick={() => {
                  setLoadingUsers(true);
                  setPage((p) => Math.max(0, p - 1));
                }}
                className="gap-1"
              >
                <ChevronLeft aria-hidden="true" className="size-3.5" />
                <span>上一页</span>
              </Button>
              <Button
                variant="outline"
                size="xs"
                disabled={page + 1 >= totalPages || loadingUsers}
                onClick={() => {
                  setLoadingUsers(true);
                  setPage((p) => p + 1);
                }}
                className="gap-1"
              >
                <span>下一页</span>
                <ChevronRight aria-hidden="true" className="size-3.5" />
              </Button>
            </div>
          </div>
        )}
      </div>

      {/* Isolated Seasonal Theme Switcher */}
      <div className="space-y-3 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-900/50">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            <Sparkles aria-hidden="true" className="size-3.5 text-amber-500" />
            <span>节日限定主题装扮（全站即时切换 · 零侵入可一键关闭）</span>
          </div>
          <Badge variant={seasonalTheme === 'none' ? 'subtle' : 'success'} size="sm">
            {seasonalTheme === 'none'
              ? '当前已关闭'
              : seasonalTheme === 'christmas'
                ? '圣诞限定生效中'
                : '2027 元旦限定生效中'}
          </Badge>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-3">
          {SEASONAL_THEME_OPTIONS.map((opt) => {
            const active = seasonalTheme === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                disabled={savingTheme}
                aria-pressed={active}
                onClick={() => void handleSelectSeasonalTheme(opt.id)}
                className={cn(
                  'flex cursor-pointer flex-col gap-1.5 rounded-xl border p-3 text-left transition-all',
                  active
                    ? 'border-zinc-900 bg-white shadow-sm ring-1 ring-zinc-900/10 dark:border-zinc-100 dark:bg-zinc-950 dark:ring-zinc-100/20'
                    : 'border-zinc-200/80 bg-white/70 hover:border-zinc-300 hover:bg-white dark:border-zinc-800 dark:bg-zinc-950/60 dark:hover:border-zinc-700',
                  savingTheme && 'opacity-70',
                  FOCUS_RING,
                )}
              >
                <div className="flex w-full items-center justify-between gap-2">
                  <span className="flex items-center gap-1" aria-hidden="true">
                    {opt.previewColors.map((hex, i) => (
                      <span
                        key={`${opt.id}-${i}`}
                        className="size-2.5 rounded-full border border-black/10 dark:border-white/15"
                        style={{ backgroundColor: hex }}
                      />
                    ))}
                  </span>
                  <span className="inline-flex items-center gap-1 text-[10px] font-medium text-zinc-500 dark:text-zinc-400">
                    {active && (
                      <CheckCircle2
                        aria-hidden="true"
                        className="size-3.5 text-emerald-600 dark:text-emerald-400"
                      />
                    )}
                    <span>{opt.badge}</span>
                  </span>
                </div>
                <div className="text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                  {opt.title}
                </div>
                <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                  {opt.subtitle}
                </p>
              </button>
            );
          })}
        </div>

        <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          关闭后零额外资源加载；同学也可在右下角个人临时隐藏，模考期间自动暂停。
        </p>
      </div>

      {/* Legacy Upstream Migration URL Configuration */}
      <form
        onSubmit={handleSaveLegacyUrls}
        className="space-y-3 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-900/50"
      >
        <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
          <Globe aria-hidden="true" className="size-3.5 text-zinc-500" />
          <span>旧站 6 位同步码迁移上游白名单 URL</span>
        </div>
        <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          服务端代理拉取旧站同步码时严格校验此白名单（防止 SSRF）。同机部署建议填回环地址（如{' '}
          <code className="bui-mono">http://127.0.0.1:19178</code>），服务端会自动透传客户端真实 IP。
        </p>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <label
              htmlFor="admin-legacy-mayuan-url"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
            >
              马原旧站上游地址 (legacyMayuanUrl)
            </label>
            <input
              id="admin-legacy-mayuan-url"
              type="url"
              value={legacyMayuanUrl}
              onChange={(e) => setLegacyMayuanUrl(e.target.value)}
              placeholder="http://127.0.0.1:19178"
              className={cn(INPUT_CLASS, 'bui-mono')}
            />
          </div>

          <div className="space-y-1">
            <label
              htmlFor="admin-legacy-xigai-url"
              className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400"
            >
              习概旧站上游地址 (legacyXigaiUrl)
            </label>
            <input
              id="admin-legacy-xigai-url"
              type="url"
              value={legacyXigaiUrl}
              onChange={(e) => setLegacyXigaiUrl(e.target.value)}
              placeholder="http://127.0.0.1:17891"
              className={cn(INPUT_CLASS, 'bui-mono')}
            />
          </div>
        </div>

        <div className="flex justify-end">
          <Button type="submit" size="xs" disabled={savingSettings} className="gap-1.5">
            {savingSettings ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : (
              <Save aria-hidden="true" className="size-3.5" />
            )}
            <span>保存上游配置</span>
          </Button>
        </div>
      </form>
    </div>
  );
};
