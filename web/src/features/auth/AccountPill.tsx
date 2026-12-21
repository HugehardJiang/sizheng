import { Cloud, Loader2, Shield, User } from 'lucide-react';
import React from 'react';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import { type CloudSyncStatus, useAuth } from './AuthContext';

export interface AccountPillProps {
  syncStatus?: CloudSyncStatus;
  unreadReportCount?: number;
  onOpenAuth: () => void;
  onOpenAccount: () => void;
  onOpenAdmin?: () => void;
  onOpenLegacyImport?: () => void;
  className?: string;
}

const SYNC_DOT_STYLES: Record<CloudSyncStatus, { dot: string; label: string }> = {
  synced: { dot: 'bg-emerald-500', label: '云同步正常' },
  syncing: { dot: 'bg-amber-500 animate-pulse', label: '正在同步' },
  error: { dot: 'bg-rose-500', label: '同步失败，点击查看' },
  offline: { dot: 'bg-zinc-400 dark:bg-zinc-500', label: '离线模式' },
  idle: { dot: 'bg-emerald-500/80', label: '已连接云同步' },
};

export const AccountPill: React.FC<AccountPillProps> = React.memo(
  ({
    syncStatus = 'idle',
    unreadReportCount = 0,
    onOpenAuth,
    onOpenAccount,
    onOpenAdmin,
    className,
  }) => {
    const { user, loading, isAdmin } = useAuth();

    if (loading) {
      return (
        <div
          aria-hidden="true"
          className={cn(
            'inline-flex h-8 w-8 items-center justify-center rounded-full border border-zinc-200 bg-zinc-50 text-zinc-400 sm:w-20 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-500',
            className,
          )}
        >
          <Loader2 className="size-3.5 animate-spin" />
        </div>
      );
    }

    if (!user) {
      return (
        <button
          type="button"
          onClick={onOpenAuth}
          aria-label="登录同步"
          title="登录或 3 秒注册，跨设备实时云同步进度"
          className={cn(
            'inline-flex h-8 shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-200 bg-zinc-50 px-2 text-xs font-medium text-zinc-700 transition-colors duration-150 ease-out hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 sm:px-2.5 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-50',
            FOCUS_RING,
            className,
          )}
        >
          <Cloud aria-hidden="true" className="size-3.5 shrink-0 text-zinc-500 dark:text-zinc-400" />
          <span className="hidden sm:inline">登录同步</span>
        </button>
      );
    }

    const syncInfo = SYNC_DOT_STYLES[syncStatus];
    const displayLabel = user.displayName?.trim() || user.username;

    return (
      <div className={cn('flex shrink-0 items-center gap-1', className)}>
        <button
          type="button"
          onClick={onOpenAccount}
          aria-label={
            unreadReportCount > 0
              ? `账号 ${displayLabel}（${syncInfo.label}，有 ${unreadReportCount} 条纠错新进展）`
              : `账号 ${displayLabel}（${syncInfo.label}）`
          }
          title={
            unreadReportCount > 0
              ? `${displayLabel} · 你有 ${unreadReportCount} 条错题反馈已处理`
              : `${displayLabel} · ${syncInfo.label}`
          }
          className={cn(
            'inline-flex h-8 max-w-[112px] shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-zinc-200 bg-white px-2 text-xs font-medium text-zinc-800 transition-colors duration-150 ease-out hover:border-zinc-300 hover:bg-zinc-50 sm:px-2.5 lg:max-w-[132px] min-[1440px]:max-w-[148px] dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200 dark:hover:border-zinc-700 dark:hover:bg-zinc-900',
            FOCUS_RING,
          )}
        >
          <span
            aria-hidden="true"
            className={cn('size-2 shrink-0 rounded-full', syncInfo.dot)}
          />
          <User aria-hidden="true" className="size-3.5 shrink-0 text-zinc-500 sm:hidden" />
          <span className="hidden truncate sm:inline">{displayLabel}</span>
          {unreadReportCount > 0 && (
            <span className="inline-flex h-4 min-w-4 items-center justify-center rounded-full bg-emerald-600 px-1 text-[10px] font-semibold text-white tabular-nums dark:bg-emerald-500 dark:text-zinc-950">
              {unreadReportCount > 9 ? '9+' : unreadReportCount}
            </span>
          )}
        </button>

        {isAdmin && onOpenAdmin && (
          <button
            type="button"
            onClick={onOpenAdmin}
            aria-label="打开管理后台"
            title="管理后台"
            className={cn(
              'hidden h-8 w-8 shrink-0 cursor-pointer items-center justify-center gap-1 whitespace-nowrap rounded-full border border-zinc-200 bg-zinc-50 px-0 text-xs font-medium text-zinc-700 transition-colors duration-150 ease-out hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 md:inline-flex lg:w-auto lg:px-2.5 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-50',
              FOCUS_RING,
            )}
          >
            <Shield aria-hidden="true" className="size-3.5 shrink-0" />
            <span className="hidden lg:inline">后台</span>
          </button>
        )}
      </div>
    );
  },
);
AccountPill.displayName = 'AccountPill';
