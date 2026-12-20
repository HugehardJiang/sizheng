import {
  Ban,
  CheckCircle2,
  Globe,
  KeyRound,
  Loader2,
  RefreshCw,
  Save,
  Search,
  Users,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  type AdminUserDTO,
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

const INPUT_CLASS = cn(
  'h-8 w-full rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-950 placeholder:text-zinc-400',
  'dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500',
  FOCUS_RING,
);

export const AdminUsersTab: React.FC = () => {
  const [searchInput, setSearchInput] = useState('');
  const [queryText, setQueryText] = useState('');
  const [users, setUsers] = useState<AdminUserDTO[]>([]);
  const [loadingUsers, setLoadingUsers] = useState(true);
  const [busyUserId, setBusyUserId] = useState<number | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [resetTargetId, setResetTargetId] = useState<number | null>(null);
  const [resetPasswordValue, setResetPasswordValue] = useState('');

  // Legacy upstream URL settings
  const [legacyMayuanUrl, setLegacyMayuanUrl] = useState('');
  const [legacyXigaiUrl, setLegacyXigaiUrl] = useState('');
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
      limit: 50,
      offset: 0,
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setUsers(res.users ?? []);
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
  }, [queryText, reloadNonce]);

  useEffect(() => {
    const controller = new AbortController();
    fetchAdminSettings(controller.signal)
      .then((s) => {
        if (!controller.signal.aborted) {
          setLegacyMayuanUrl(s.legacyMayuanUrl || '');
          setLegacyXigaiUrl(s.legacyXigaiUrl || '');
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
      setUsers((prev) => prev.map((item) => (item.id === u.id ? { ...item, banned: nextBanned } : item)));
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <form
            onSubmit={(e) => {
              e.preventDefault();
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
          <EmptyState icon={Users} title="未找到匹配用户" />
        ) : (
          <div className="space-y-2">
            {users.map((u) => {
              const isRegularUser = u.role !== 'admin';
              const isBusy = busyUserId === u.id;
              const isResetting = resetTargetId === u.id;

              return (
                <div
                  key={u.id}
                  className="rounded-2xl border border-zinc-200 bg-white p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                >
                  <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0 space-y-0.5">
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
                        {u.banned && (
                          <Badge variant="danger" size="sm">
                            已封禁
                          </Badge>
                        )}
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                        <span>ID #{u.id}</span>
                        <span>· 同步序号 {u.syncSeq}</span>
                        {u.email && <span>· {u.email}</span>}
                        <span>· 注册于 {new Date(u.createdAt).toLocaleDateString('zh-CN')}</span>
                      </div>
                    </div>

                    {isRegularUser && (
                      <div className="flex shrink-0 items-center gap-1.5">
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
                      </div>
                    )}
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
