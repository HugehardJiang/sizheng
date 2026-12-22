import { KeyRound, Loader2, LogIn, UserPlus } from 'lucide-react';
import React, { useState } from 'react';
import {
  ApiError,
  loginAccount,
  registerAccount,
  type UserDTO,
} from '../../api';
import {
  Button,
  Dialog,
  FloatingButtonGroup,
  type FloatingButtonItem,
  InlineAlert,
} from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import { useAuth } from './AuthContext';

export type AuthDialogMode = 'login' | 'register';

export interface AuthDialogProps {
  open: boolean;
  onClose: () => void;
  defaultMode?: AuthDialogMode;
  onAuthenticated?: (user: UserDTO) => void;
  onOpenLegacyImport?: () => void;
}

const INPUT_CLASS = cn(
  'h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-sm text-zinc-950 placeholder:text-zinc-400',
  'transition-colors duration-150 hover:border-zinc-300',
  'dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500 dark:hover:border-zinc-700',
  FOCUS_RING,
);

const AUTH_TABS: FloatingButtonItem[] = [
  { id: 'login', title: '登录账号', icon: LogIn },
  { id: 'register', title: '3 秒注册', icon: UserPlus },
];

export const AuthDialog: React.FC<AuthDialogProps> = ({
  open,
  onClose,
  defaultMode = 'login',
  onAuthenticated,
  onOpenLegacyImport,
}) => {
  const { setUser } = useAuth();
  const [mode, setMode] = useState<AuthDialogMode>(defaultMode);
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const handleClose = () => {
    setMode(defaultMode);
    setError(null);
    setPassword('');
    onClose();
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedUser = username.trim();
    if (trimmedUser.length < 2 || trimmedUser.length > 32) {
      setError('用户名长度需在 2–32 个字符之间');
      return;
    }
    if (password.length < 6) {
      setError('密码至少需要 6 位字符');
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res =
        mode === 'register'
          ? await registerAccount({
              username: trimmedUser,
              password,
              displayName: displayName.trim() || undefined,
              email: email.trim() || undefined,
            })
          : await loginAccount({
              username: trimmedUser,
              password,
            });

      setUser(res.user);
      onAuthenticated?.(res.user);
      handleClose();
    } catch (err) {
      if (err instanceof ApiError) {
        setError(err.message);
      } else {
        setError('操作失败，请稍后重试');
      }
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      size="sm"
      title={mode === 'login' ? '登录云同步账号' : '创建云同步账号'}
      description="本地刷题进度将在登录后自动无损合并上云，支持多设备实时增量同步。"
    >
      <div className="space-y-4 p-4 sm:p-5">
        <div className="flex justify-center">
          <FloatingButtonGroup
            items={AUTH_TABS}
            value={mode}
            onChange={(id) => {
              setMode(id as AuthDialogMode);
              setError(null);
            }}
            label="登录或注册"
            className="w-full"
            tablistClassName="w-full"
            tabClassName="flex-1"
          />
        </div>

        {error && (
          <InlineAlert
            tone="danger"
            description={error}
            onDismiss={() => setError(null)}
            className="p-3"
          />
        )}

        <form onSubmit={handleSubmit} className="space-y-3.5">
          <div className="space-y-1.5">
            <label
              htmlFor="sizheng-auth-username"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              用户名
            </label>
            <input
              id="sizheng-auth-username"
              type="text"
              autoComplete="username"
              autoFocus
              required
              minLength={2}
              maxLength={32}
              placeholder="字母、数字或下划线（2–32 位）"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="sizheng-auth-password"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              密码
            </label>
            <input
              id="sizheng-auth-password"
              type="password"
              autoComplete={mode === 'register' ? 'new-password' : 'current-password'}
              required
              minLength={6}
              maxLength={128}
              placeholder="至少 6 位字符"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>

          {mode === 'register' && (
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <div className="space-y-1.5">
                <label
                  htmlFor="sizheng-auth-displayname"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  展示昵称 <span className="font-normal text-zinc-400">（选填）</span>
                </label>
                <input
                  id="sizheng-auth-displayname"
                  type="text"
                  maxLength={32}
                  placeholder="讨论区展示名"
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>

              <div className="space-y-1.5">
                <label
                  htmlFor="sizheng-auth-email"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
                >
                  绑定邮箱 <span className="font-normal text-zinc-400">（选填）</span>
                </label>
                <input
                  id="sizheng-auth-email"
                  type="email"
                  autoComplete="email"
                  maxLength={120}
                  placeholder="可选，免验证"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={INPUT_CLASS}
                />
              </div>
            </div>
          )}

          <div className="pt-1">
            <Button type="submit" disabled={submitting} className="w-full">
              {submitting ? (
                <>
                  <Loader2 aria-hidden="true" className="size-4 animate-spin" />
                  <span>{mode === 'login' ? '正在登录…' : '正在创建账号…'}</span>
                </>
              ) : (
                <>
                  <KeyRound aria-hidden="true" className="size-4" />
                  <span>{mode === 'login' ? '登录并合并本地进度' : '立即注册并同步'}</span>
                </>
              )}
            </Button>
          </div>
        </form>

        <p className="text-center text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
          不登录也可继续 100% 离线刷题与 6 位快传码同步；登录后解锁跨设备自动云同步、题目讨论与错题纠错。
        </p>

        {onOpenLegacyImport && (
          <div className="border-t border-zinc-200/80 pt-3 text-center dark:border-zinc-800">
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenLegacyImport();
              }}
              className="cursor-pointer text-xs font-medium text-zinc-600 underline-offset-4 hover:text-zinc-950 hover:underline dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              老用户？从旧版马原 / 习概一键迁入进度 →
            </button>
          </div>
        )}
      </div>
    </Dialog>
  );
};
