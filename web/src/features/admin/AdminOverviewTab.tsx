import {
  Activity,
  BookOpen,
  Database,
  KeyRound,
  Loader2,
  MessageSquare,
  RefreshCw,
  ShieldAlert,
  Users,
  Wrench,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import { type AdminDashboardStatsDTO, ApiError, fetchAdminStats } from '../../api';
import { Badge, Button, InlineAlert } from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';

export interface AdminOverviewTabProps {
  onJumpToTab?: (tab: 'errata' | 'comments' | 'vault' | 'users', subFilter?: string) => void;
}

type TrendMetric = 'newUsers' | 'activeSyncUsers' | 'mockExams' | 'comments';

const TREND_META: Record<TrendMetric, { label: string; colorClass: string; fill: string }> = {
  newUsers: { label: '新增用户', colorClass: 'bg-zinc-900 dark:bg-zinc-100', fill: 'currentColor' },
  activeSyncUsers: { label: '活跃同步', colorClass: 'bg-emerald-600 dark:bg-emerald-400', fill: '#10b981' },
  mockExams: { label: '模考交卷', colorClass: 'bg-amber-500 dark:bg-amber-400', fill: '#f59e0b' },
  comments: { label: '讨论互动', colorClass: 'bg-sky-600 dark:bg-sky-400', fill: '#0284c7' },
};

const COURSE_LABELS: Record<string, string> = {
  mayuan: '马原',
  xigai: '习概',
  shigang: '史纲',
  maogai: '毛概',
  sixiu: '思修',
};

function formatNumber(n: number): string {
  if (n >= 1000000) return `${(n / 1000000).toFixed(1)}M`;
  if (n >= 10000) return `${(n / 1000).toFixed(1)}k`;
  return n.toLocaleString();
}

function formatUptime(sec: number): string {
  if (sec < 60) return `${sec}s`;
  const m = Math.floor(sec / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ${m % 60}m`;
  const d = Math.floor(h / 24);
  return `${d}d ${h % 24}h`;
}

export const AdminOverviewTab: React.FC<AdminOverviewTabProps> = ({ onJumpToTab }) => {
  const [stats, setStats] = useState<AdminDashboardStatsDTO | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [metric, setMetric] = useState<TrendMetric>('activeSyncUsers');
  const [hoverIdx, setHoverIdx] = useState<number | null>(null);

  const load = useCallback(async (forceRefresh = false, signal?: AbortSignal) => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetchAdminStats(forceRefresh, signal);
      if (!signal?.aborted) {
        setStats(res.stats);
      }
    } catch (err) {
      if (!signal?.aborted) {
        setError(err instanceof ApiError ? err.message : '加载运营统计失败');
      }
    } finally {
      if (!signal?.aborted) {
        setLoading(false);
      }
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    fetchAdminStats(false, controller.signal)
      .then((res) => {
        if (!controller.signal.aborted) {
          setStats(res.stats);
          setError(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof ApiError ? err.message : '加载运营统计失败');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, []);

  if (loading && !stats) {
    return (
      <div className="flex items-center justify-center gap-2 py-16 text-xs text-zinc-500">
        <Loader2 aria-hidden="true" className="size-4 animate-spin" />
        <span>正在汇总全站统计数据…</span>
      </div>
    );
  }

  if (error && !stats) {
    return (
      <InlineAlert
        tone="danger"
        title="加载统计失败"
        description={error}
        action={
          <Button variant="outline" size="xs" onClick={() => void load(true)}>
            重试
          </Button>
        }
      />
    );
  }

  if (!stats) return null;

  const trend = stats.dailyTrend ?? [];
  const maxVal = Math.max(1, ...trend.map((pt) => pt[metric]));
  const totalTrend = trend.reduce((acc, pt) => acc + pt[metric], 0);
  const maxCourseRecords = Math.max(1, ...stats.courses.map((c) => c.cloudQuestionRecords));

  const kpis = [
    {
      label: '累计注册用户',
      value: formatNumber(stats.users.total),
      sub: `24h +${stats.users.new24h} · 7日 +${stats.users.new7d}`,
      icon: Users,
    },
    {
      label: '活跃与粘性 (DAU/WAU)',
      value: `${stats.activity.dau} / ${stats.activity.wau}`,
      sub: `MAU ${stats.activity.mau} · 粘性 ${stats.activity.stickinessPct}%`,
      icon: Activity,
    },
    {
      label: '全站学习总量',
      value: formatNumber(stats.study.cloudQuestionRecords),
      sub: `模考 ${formatNumber(stats.study.mockExams)} · 遥测 ${formatNumber(stats.study.telemetryAnswers)}`,
      icon: BookOpen,
    },
    {
      label: '冲刺解锁与互动',
      value: formatNumber(stats.vault.totalUnlocks),
      sub: `讨论 ${stats.governance.commentsApproved} · 纠错表态 ${stats.governance.errataVotesTotal}`,
      icon: KeyRound,
    },
  ];

  const activePoint = hoverIdx !== null ? trend[hoverIdx] : null;

  return (
    <div className="space-y-4">
      {/* Header status bar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
          <Badge variant="outline" size="sm" className="gap-1">
            <Database aria-hidden="true" className="size-3" />
            <span>{stats.runtime.dbEngine.toUpperCase()}</span>
          </Badge>
          <Badge variant="subtle" size="sm">
            缓存 {stats.runtime.cacheMode}
          </Badge>
          <Badge variant="subtle" size="sm" className="bui-mono">
            {stats.runtime.version || 'dev'}
          </Badge>
          <span className="text-zinc-400 tabular-nums dark:text-zinc-500">
            运行 {formatUptime(stats.runtime.uptimeSec)} · 活跃会话 {stats.activity.activeSessions}
          </span>
        </div>

        <Button
          variant="outline"
          size="xs"
          disabled={loading}
          onClick={() => void load(true)}
          className="gap-1.5"
        >
          <RefreshCw aria-hidden="true" className={cn('size-3', loading && 'animate-spin')} />
          <span>刷新统计</span>
        </Button>
      </div>

      {error && (
        <InlineAlert
          tone="danger"
          description={error}
          onDismiss={() => setError(null)}
          className="p-3"
        />
      )}

      {/* 4 KPI cards */}
      <div className="grid grid-cols-2 gap-2.5 lg:grid-cols-4">
        {kpis.map((item) => {
          const Icon = item.icon;
          return (
            <div
              key={item.label}
              className="rounded-2xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950"
            >
              <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-zinc-500 dark:text-zinc-400">
                <span>{item.label}</span>
                <Icon aria-hidden="true" className="size-3.5 shrink-0 text-zinc-400" />
              </div>
              <div className="mt-1.5 text-xl font-bold tracking-tight text-zinc-950 tabular-nums sm:text-2xl dark:text-zinc-50">
                {item.value}
              </div>
              <div className="mt-1 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                {item.sub}
              </div>
            </div>
          );
        })}
      </div>

      {/* 14-day trend SVG chart */}
      <div className="rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <div className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
              近 14 日核心趋势（UTC+8）
            </div>
            <div className="mt-0.5 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
              {activePoint
                ? `${activePoint.date}：${TREND_META[metric].label} ${activePoint[metric]}`
                : `14 日累计：${TREND_META[metric].label} ${totalTrend}`}
            </div>
          </div>

          <div className="inline-flex flex-wrap rounded-full border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
            {(Object.keys(TREND_META) as TrendMetric[]).map((key) => (
              <button
                key={key}
                type="button"
                onClick={() => setMetric(key)}
                className={cn(
                  'cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-medium transition-colors',
                  metric === key
                    ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                    : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                  FOCUS_RING,
                )}
              >
                {TREND_META[key].label}
              </button>
            ))}
          </div>
        </div>

        <div className="mt-4">
          <div className="flex h-36 items-end gap-1.5 sm:gap-2">
            {trend.map((pt, idx) => {
              const val = pt[metric];
              const pct = val > 0 ? Math.max(8, Math.round((val / maxVal) * 100)) : 2;
              const isHover = hoverIdx === idx;
              return (
                <button
                  key={pt.date}
                  type="button"
                  onMouseEnter={() => setHoverIdx(idx)}
                  onMouseLeave={() => setHoverIdx(null)}
                  onFocus={() => setHoverIdx(idx)}
                  onBlur={() => setHoverIdx(null)}
                  aria-label={`${pt.date} ${TREND_META[metric].label} ${val}`}
                  className="group flex h-full flex-1 flex-col items-center justify-end gap-1 outline-none"
                >
                  <span
                    className={cn(
                      'text-[10px] tabular-nums transition-opacity',
                      isHover || val === maxVal
                        ? 'font-semibold text-zinc-900 opacity-100 dark:text-zinc-100'
                        : 'text-zinc-400 opacity-0 group-hover:opacity-100',
                    )}
                  >
                    {val}
                  </span>
                  <div
                    className={cn(
                      'w-full rounded-t-md transition-all duration-150',
                      val > 0 ? TREND_META[metric].colorClass : 'bg-zinc-100 dark:bg-zinc-800/70',
                      isHover && 'opacity-80',
                    )}
                    style={{ height: `${pct}%` }}
                  />
                </button>
              );
            })}
          </div>
          <div className="mt-1.5 flex items-center justify-between text-[10px] text-zinc-400 tabular-nums dark:text-zinc-500">
            <span>{trend[0]?.date.slice(5) ?? ''}</span>
            <span>{trend[Math.floor(trend.length / 2)]?.date.slice(5) ?? ''}</span>
            <span>{trend[trend.length - 1]?.date.slice(5) ?? ''}</span>
          </div>
        </div>
      </div>

      {/* Bottom 2-column grid */}
      <div className="grid grid-cols-1 gap-3 lg:grid-cols-2">
        {/* Course breakdown */}
        <div className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
            分科目学习热度
          </div>
          <div className="space-y-3">
            {stats.courses.map((c) => {
              const barPct = Math.round((c.cloudQuestionRecords / maxCourseRecords) * 100);
              return (
                <div key={c.courseId} className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-1.5">
                      <Badge variant="outline" size="sm">
                        {COURSE_LABELS[c.courseId] ?? c.courseId}
                      </Badge>
                      <span className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                        同步 {c.syncedUsers} 人 · 解锁 {c.vaultUnlocks}
                      </span>
                    </div>
                    <span className="text-[11px] font-semibold text-zinc-900 tabular-nums dark:text-zinc-100">
                      {formatNumber(c.cloudQuestionRecords)} 条作答
                    </span>
                  </div>
                  <div className="h-1.5 w-full overflow-hidden rounded-full bg-zinc-100 dark:bg-zinc-800">
                    <div
                      className="h-full rounded-full bg-zinc-900 dark:bg-zinc-100"
                      style={{ width: `${c.cloudQuestionRecords > 0 ? Math.max(4, barPct) : 0}%` }}
                    />
                  </div>
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                    <span>模考 {c.mockExams}</span>
                    <span>遥测 {formatNumber(c.telemetryAnswers)}</span>
                    <span>讨论 {c.approvedComments}</span>
                    <span>待核纠错 {c.openErrata}</span>
                    <span>热补丁 {c.activePatches}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {/* Community & Anti-Abuse Health */}
        <div className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
              <ShieldAlert aria-hidden="true" className="size-3.5 text-zinc-500" />
              <span>社区健康与防滥用状态</span>
            </div>
            <span className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
              已签公约 {stats.users.pledged}/{stats.users.total}
            </span>
          </div>

          <div className="grid grid-cols-2 gap-2 text-xs">
            <button
              type="button"
              onClick={() => onJumpToTab?.('comments', 'pending')}
              className={cn(
                'flex cursor-pointer flex-col rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-left transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-zinc-700',
                FOCUS_RING,
              )}
            >
              <span className="flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                <MessageSquare aria-hidden="true" className="size-3" />
                待审评论
              </span>
              <span
                className={cn(
                  'mt-1 text-lg font-bold tabular-nums',
                  stats.governance.commentsPending > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-zinc-950 dark:text-zinc-50',
                )}
              >
                {stats.governance.commentsPending}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onJumpToTab?.('comments', 'reported')}
              className={cn(
                'flex cursor-pointer flex-col rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-left transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-zinc-700',
                FOCUS_RING,
              )}
            >
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">被举报评论</span>
              <span
                className={cn(
                  'mt-1 text-lg font-bold tabular-nums',
                  stats.governance.openCommentReports > 0
                    ? 'text-rose-600 dark:text-rose-400'
                    : 'text-zinc-950 dark:text-zinc-50',
                )}
              >
                {stats.governance.openCommentReports}
              </span>
            </button>

            <button
              type="button"
              onClick={() => onJumpToTab?.('errata', 'open')}
              className={cn(
                'flex cursor-pointer flex-col rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 text-left transition-colors hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-zinc-700',
                FOCUS_RING,
              )}
            >
              <span className="flex items-center gap-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                <Wrench aria-hidden="true" className="size-3" />
                待核纠错工单
              </span>
              <span
                className={cn(
                  'mt-1 text-lg font-bold tabular-nums',
                  stats.governance.errataOpen > 0
                    ? 'text-amber-600 dark:text-amber-400'
                    : 'text-zinc-950 dark:text-zinc-50',
                )}
              >
                {stats.governance.errataOpen}
              </span>
            </button>

            <div className="flex flex-col rounded-xl border border-zinc-200/80 bg-zinc-50/70 p-2.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <span className="text-[11px] text-zinc-500 dark:text-zinc-400">风控命中用户</span>
              <span className="mt-1 text-lg font-bold text-zinc-950 tabular-nums dark:text-zinc-50">
                {stats.governance.usersWithStrikes}
              </span>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-zinc-100 pt-2.5 text-[11px] text-zinc-500 tabular-nums dark:border-zinc-800/80 dark:text-zinc-400">
            <span>
              已热修纠错 {stats.governance.errataPatched} · 已拒评论 {stats.governance.commentsRejected}
            </span>
            <span>
              遥测拦截噪声 {formatNumber(stats.governance.telemetryRejected)}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
};
