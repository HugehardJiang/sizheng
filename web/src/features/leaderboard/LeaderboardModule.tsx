import {
  Award,
  CheckCircle2,
  Crown,
  EyeOff,
  Loader2,
  Lock,
  LogOut,
  Medal,
  RefreshCw,
  ShieldCheck,
  Sparkles,
  Target,
  Trophy,
  Users,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  ApiError,
  type LeaderboardCourseScope,
  type LeaderboardEntryDTO,
  type LeaderboardResponse,
  type LeaderboardSortKey,
  fetchLeaderboard,
  setLeaderboardOptIn,
} from '../../api';
import {
  Badge,
  Button,
  Card,
  EmptyState,
  FloatingButtonGroup,
  type FloatingButtonItem,
  InlineAlert,
  StatusPill,
} from '../../components/bui';
import { enterStyle } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { KnownCourseId } from '../../types';
import { useAuth } from '../auth/AuthContext';

export interface LeaderboardModuleProps {
  activeCourse: KnownCourseId;
  onRequireAuth: () => void;
  onSyncNow?: () => Promise<void> | void;
  syncing?: boolean;
}

const COURSE_ITEMS: FloatingButtonItem[] = [
  { id: 'mayuan', title: '马原' },
  { id: 'xigai', title: '习概' },
  { id: 'all', title: '全科总榜' },
];

const SORT_ITEMS: FloatingButtonItem[] = [
  { id: 'attempted', title: '刷题榜' },
  { id: 'mastered', title: '掌握榜' },
  { id: 'accuracy', title: '精准榜' },
  { id: 'exams', title: '模考榜' },
];

function formatPrimaryMetric(entry: LeaderboardEntryDTO, sortBy: LeaderboardSortKey): string {
  switch (sortBy) {
    case 'mastered':
      return `${entry.masteredCount} 题`;
    case 'accuracy':
      return `${entry.accuracyPct.toFixed(1)}%`;
    case 'exams':
      return `${Number(entry.bestExamScore.toFixed(1))} 分`;
    default:
      return `${entry.attemptedQuestions} 题`;
  }
}

function formatPrimaryLabel(sortBy: LeaderboardSortKey): string {
  switch (sortBy) {
    case 'mastered':
      return '已掌握';
    case 'accuracy':
      return '正确率';
    case 'exams':
      return '模考最高分';
    default:
      return '累计刷题';
  }
}

function formatCourseLabel(scope: LeaderboardCourseScope): string {
  if (scope === 'mayuan') return '马原';
  if (scope === 'xigai') return '习概';
  return '全科';
}

function formatRelativeTime(ms: number): string {
  if (!ms || ms <= 0) return '';
  const diffSec = Math.floor((Date.now() - ms) / 1000);
  if (diffSec < 60) return '刚刚更新';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)} 分钟前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)} 小时前`;
  return `${Math.floor(diffSec / 86400)} 天前`;
}

function avatarInitial(entry: Pick<LeaderboardEntryDTO, 'displayName' | 'username'>): string {
  const s = (entry.displayName || entry.username || '?').trim();
  return s ? s.slice(0, 1).toUpperCase() : '?';
}

export const LeaderboardModule: React.FC<LeaderboardModuleProps> = ({
  activeCourse,
  onRequireAuth,
  onSyncNow,
  syncing = false,
}) => {
  const { user, authenticated } = useAuth();
  const [courseScope, setCourseScope] = useState<LeaderboardCourseScope>(activeCourse);
  const [sortBy, setSortBy] = useState<LeaderboardSortKey>('attempted');
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toggling, setToggling] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState(false);
  const [refreshNonce, setRefreshNonce] = useState(0);

  const userId = user?.id ?? null;

  useEffect(() => {
    const controller = new AbortController();
    fetchLeaderboard({
      course: courseScope,
      sort: sortBy,
      limit: 50,
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setData(res);
          setError(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setData(null);
          setError(err instanceof ApiError ? err.message : '加载排行榜失败，请稍后重试');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [userId, courseScope, sortBy, refreshNonce]);

  const handleRefresh = useCallback(async () => {
    setLoading(true);
    setError(null);
    if (authenticated && onSyncNow) {
      try {
        await onSyncNow();
      } catch {
        // Still reload latest server board even if client sync had no pending changes
      }
    }
    setRefreshNonce((n) => n + 1);
  }, [authenticated, onSyncNow]);

  const handleJoin = async () => {
    if (!authenticated) {
      onRequireAuth();
      return;
    }
    setToggling(true);
    setError(null);
    try {
      if (onSyncNow) {
        try {
          await onSyncNow();
        } catch {
          // Proceed to opt-in even if client had nothing dirty to push
        }
      }
      await setLeaderboardOptIn(true);
      setLoading(true);
      setRefreshNonce((n) => n + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '加入排行榜失败，请稍后重试');
    } finally {
      setToggling(false);
    }
  };

  const handleConfirmLeave = async () => {
    setToggling(true);
    setError(null);
    try {
      await setLeaderboardOptIn(false);
      setData(null);
      setConfirmLeave(false);
      setLoading(true);
      setRefreshNonce((n) => n + 1);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '退出排行榜失败，请稍后重试');
    } finally {
      setToggling(false);
    }
  };

  const handleChangeCourse = (id: string) => {
    const next = id as LeaderboardCourseScope;
    if (next === courseScope) return;
    setLoading(true);
    setCourseScope(next);
  };

  const handleChangeSort = (id: string) => {
    const next = id as LeaderboardSortKey;
    if (next === sortBy) return;
    setLoading(true);
    setSortBy(next);
  };

  // Initial cold load before knowing opt-in status
  if (loading && !data) {
    return (
      <div className="mx-auto max-w-2xl px-3 py-14 sm:px-6">
        <Card radius="3xl" className="flex flex-col items-center gap-3 p-10 text-center">
          <Loader2
            aria-hidden="true"
            className="size-6 animate-spin text-zinc-500 dark:text-zinc-400"
          />
          <p className="text-xs text-zinc-500 dark:text-zinc-400">正在检查排行榜状态…</p>
        </Card>
      </div>
    );
  }

  // Gate View: unauthenticated or not opted in (ZERO other-user data exposed or rendered)
  if (!authenticated || !user || !data || !data.authenticated || !data.optedIn) {
    const participantCount = data?.participantCount ?? 0;
    return (
      <div className="mx-auto max-w-3xl space-y-4 px-2 py-4 sm:px-5 sm:py-8">
        {error && (
          <InlineAlert
            tone="danger"
            description={error}
            onDismiss={() => setError(null)}
            className="p-3"
          />
        )}

        <Card radius="3xl" className="bui-enter p-4 text-center sm:p-8" style={enterStyle(0)}>
          <div className="flex justify-center">
            <StatusPill tone="neutral" icon={<Lock aria-hidden="true" className="size-3.5" />}>
              互惠隐私机制 · 自愿加入
            </StatusPill>
          </div>

          <div className="mx-auto mt-5 flex size-14 items-center justify-center rounded-2xl border border-zinc-200 bg-zinc-50 text-zinc-900 shadow-xs dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-50">
            <Trophy aria-hidden="true" className="size-7" />
          </div>

          <h2 className="mt-4 text-2xl font-semibold tracking-tight text-zinc-950 sm:text-3xl dark:text-zinc-50">
            刷题排行榜
          </h2>
          <p className="mx-auto mt-2.5 max-w-md text-xs leading-relaxed text-zinc-500 sm:text-[13px] dark:text-zinc-400">
            只有主动加入排行榜的同学才能看到榜单与彼此数据；不加入则完全保密，别人看不到你的任何刷题记录，你也看不到他人数据。
          </p>

          {participantCount > 0 && (
            <div className="mt-4 flex justify-center">
              <Badge variant="subtle" size="md" className="gap-1.5 px-3 py-1 tabular-nums">
                <Users aria-hidden="true" className="size-3.5" />
                <span>当前已有 {participantCount} 位同学自愿加入</span>
              </Badge>
            </div>
          )}

          <div className="mx-auto mt-6 grid max-w-lg grid-cols-1 gap-2.5 text-left sm:grid-cols-3">
            <div className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <ShieldCheck
                aria-hidden="true"
                className="size-4 text-emerald-600 dark:text-emerald-400"
              />
              <div className="mt-2 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                双向可见
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                加入后可查看所有同样加入同学的刷题、掌握与模考排名。
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <EyeOff aria-hidden="true" className="size-4 text-zinc-700 dark:text-zinc-300" />
              <div className="mt-2 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                未加入隐身
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                默认不加入，服务端严格拦截未加入者查询他人任何数据。
              </p>
            </div>
            <div className="rounded-2xl border border-zinc-200 bg-zinc-50/70 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/50">
              <LogOut aria-hidden="true" className="size-4 text-zinc-700 dark:text-zinc-300" />
              <div className="mt-2 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                随时退出
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
                退出后立即从全站榜单移除，且同步关闭查看权限。
              </p>
            </div>
          </div>

          <div className="mt-7 flex flex-col items-center gap-2.5">
            <Button
              size="lg"
              disabled={toggling || syncing}
              onClick={() => void handleJoin()}
              className="rounded-full px-8 shadow-xs"
            >
              {toggling || syncing ? (
                <Loader2 aria-hidden="true" className="size-4 animate-spin" />
              ) : (
                <Trophy aria-hidden="true" className="size-4" />
              )}
              <span>
                {!authenticated ? '登录云同步账号并加入' : '同步进度并加入排行榜'}
              </span>
            </Button>
            <p className="text-[11px] text-zinc-400 dark:text-zinc-500">
              仅展示你的昵称、用户名与学习汇总指标，绝不公开错题明细或冲刺资料状态。
            </p>
          </div>
        </Card>
      </div>
    );
  }

  const entries = data.entries ?? [];
  const me = data.me ?? null;
  const podium = entries.length >= 3 ? entries.slice(0, 3) : [];
  const podiumOrdered = podium.length === 3 ? [podium[1], podium[0], podium[2]] : [];

  const unqualifiedReason = (() => {
    if (!me || me.qualified) return null;
    if (sortBy === 'accuracy') {
      return `精准榜需在${formatCourseLabel(courseScope)}累计刷满 ${data.minAccuracyQuestions} 题后参与排名（当前已刷 ${me.attemptedQuestions} 题）。`;
    }
    if (sortBy === 'exams') {
      return `在${formatCourseLabel(courseScope)}完成至少 1 次 ≥30 题的模考并同步后即可上榜（统一按百分制折算）。`;
    }
    if (sortBy === 'mastered') {
      return `在${formatCourseLabel(courseScope)}至少掌握 1 题（连续答对 2 次且移出错题本）即可上掌握榜。`;
    }
    return `先在${formatCourseLabel(courseScope)}完成刷题并同步云端进度，即可参与排名。`;
  })();

  return (
    <div className="mx-auto max-w-5xl space-y-4 px-2 py-4 sm:space-y-5 sm:px-5 sm:py-6">
      {error && (
        <InlineAlert
          tone="danger"
          description={error}
          onDismiss={() => setError(null)}
          className="p-3"
        />
      )}

      {/* Personal Rank Card */}
      <Card radius="2xl" className="bui-enter p-3.5 sm:p-5" style={enterStyle(0)}>
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div className="flex min-w-0 items-center gap-3.5">
            <div className="flex size-12 shrink-0 flex-col items-center justify-center rounded-2xl border border-zinc-200 bg-zinc-950 text-white dark:border-zinc-700 dark:bg-zinc-100 dark:text-zinc-950">
              <span className="text-[9px] leading-none opacity-75">排名</span>
              <span className="mt-0.5 text-base font-bold leading-none tabular-nums">
                {me?.qualified ? `#${me.rank}` : '—'}
              </span>
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-1.5">
                <h2 className="truncate text-base font-semibold tracking-tight text-zinc-950 sm:text-lg dark:text-zinc-50">
                  {me?.displayName || user?.displayName || user?.username}
                </h2>
                <span className="bui-mono text-xs text-zinc-400 dark:text-zinc-500">
                  @{me?.username || user?.username}
                </span>
                {me?.qualified && data.qualifiedCount > 1 && (
                  <Badge variant="success" size="sm">
                    超越 {me.percentilePct}% 同学
                  </Badge>
                )}
              </div>
              <p className="mt-1 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                {data.participantCount} 位同学已加入 · {formatCourseLabel(courseScope)}
                {formatPrimaryLabel(sortBy)}共 {data.qualifiedCount} 人上榜
                {data.updatedAt > 0 ? ` · ${formatRelativeTime(data.updatedAt)}` : ''}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <Button
              variant="outline"
              size="xs"
              disabled={loading || syncing}
              onClick={() => void handleRefresh()}
              className="gap-1"
            >
              <RefreshCw
                aria-hidden="true"
                className={cn('size-3.5', (loading || syncing) && 'animate-spin')}
              />
              <span>同步并刷新</span>
            </Button>
            {!confirmLeave && (
              <Button
                variant="ghost"
                size="xs"
                disabled={toggling}
                onClick={() => setConfirmLeave(true)}
                className="gap-1 text-zinc-500 hover:text-rose-600 dark:text-zinc-400 dark:hover:text-rose-400"
              >
                <LogOut aria-hidden="true" className="size-3.5" />
                <span>退出排行榜</span>
              </Button>
            )}
          </div>
        </div>

        {confirmLeave && (
          <div className="mt-3 flex flex-wrap items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50/70 px-3 py-2 text-xs text-rose-800 dark:border-rose-900/60 dark:bg-rose-950/30 dark:text-rose-200">
            <span>
              退出后你的数据会立即从榜单隐藏，且你将无法查看其他同学排名，确认退出吗？
            </span>
            <div className="flex shrink-0 items-center gap-1.5">
              <Button
                variant="ghost"
                size="xs"
                disabled={toggling}
                onClick={() => setConfirmLeave(false)}
              >
                取消
              </Button>
              <Button
                variant="destructive"
                size="xs"
                disabled={toggling}
                onClick={() => void handleConfirmLeave()}
              >
                {toggling ? <Loader2 aria-hidden="true" className="size-3 animate-spin" /> : null}
                <span>确认退出</span>
              </Button>
            </div>
          </div>
        )}

        {me && (
          <div className="mt-4 grid grid-cols-2 gap-2 sm:grid-cols-4">
            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">累计刷题</div>
              <div className="mt-0.5 text-sm font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                {me.attemptedQuestions} 题
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">已掌握</div>
              <div className="mt-0.5 text-sm font-semibold text-emerald-700 tabular-nums dark:text-emerald-300">
                {me.masteredCount} 题
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">正确率</div>
              <div className="mt-0.5 text-sm font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                {me.totalAttempts > 0 ? `${me.accuracyPct.toFixed(1)}%` : '—'}
              </div>
            </div>
            <div className="rounded-xl border border-zinc-200/80 bg-zinc-50/70 px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900/50">
              <div className="text-[11px] text-zinc-500 dark:text-zinc-400">模考最高分</div>
              <div className="mt-0.5 text-sm font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                {me.mockExamCount > 0 ? `${Number(me.bestExamScore.toFixed(1))} 分` : '未模考'}
              </div>
            </div>
          </div>
        )}

        {unqualifiedReason && (
          <p className="mt-3 text-[11px] leading-relaxed text-amber-700 dark:text-amber-300">
            {unqualifiedReason}
          </p>
        )}
      </Card>

      {/* Filter Bar */}
      <div
        className="bui-enter flex flex-col gap-2.5 sm:flex-row sm:flex-wrap sm:items-center sm:justify-between"
        style={enterStyle(1)}
      >
        <FloatingButtonGroup
          items={COURSE_ITEMS}
          value={courseScope}
          onChange={handleChangeCourse}
          label="排行榜科目"
        />
        <FloatingButtonGroup
          items={SORT_ITEMS}
          value={sortBy}
          onChange={handleChangeSort}
          label="排行榜维度"
        />
      </div>

      {/* Top 3 Podium (sm+) */}
      {podiumOrdered.length === 3 && (
        <div
          className="bui-enter hidden grid-cols-3 items-end gap-3 sm:grid"
          style={enterStyle(2)}
        >
          {podiumOrdered.map((entry) => {
            const isFirst = entry.rank === 1;
            const isSecond = entry.rank === 2;
            return (
              <Card
                key={entry.userId}
                radius="2xl"
                className={cn(
                  'relative flex flex-col items-center p-4 text-center',
                  isFirst
                    ? 'border-amber-300 bg-amber-50/40 pb-6 shadow-sm dark:border-amber-500/40 dark:bg-amber-950/20'
                    : isSecond
                      ? 'border-zinc-300/90 bg-zinc-50/60 dark:border-zinc-700 dark:bg-zinc-900/60'
                      : 'border-orange-200/80 bg-orange-50/30 dark:border-orange-500/30 dark:bg-orange-950/15',
                  entry.isMe && 'ring-2 ring-zinc-900 dark:ring-zinc-100',
                )}
              >
                <div
                  className={cn(
                    'flex size-10 items-center justify-center rounded-full border text-sm font-bold',
                    isFirst
                      ? 'border-amber-300 bg-amber-100 text-amber-800 dark:border-amber-500/40 dark:bg-amber-500/20 dark:text-amber-200'
                      : isSecond
                        ? 'border-zinc-300 bg-zinc-200/80 text-zinc-700 dark:border-zinc-600 dark:bg-zinc-800 dark:text-zinc-200'
                        : 'border-orange-300/80 bg-orange-100/80 text-orange-800 dark:border-orange-500/40 dark:bg-orange-500/20 dark:text-orange-200',
                  )}
                >
                  {isFirst ? (
                    <Crown aria-hidden="true" className="size-5" />
                  ) : isSecond ? (
                    <Medal aria-hidden="true" className="size-5" />
                  ) : (
                    <Award aria-hidden="true" className="size-5" />
                  )}
                </div>
                <div className="mt-2.5 flex max-w-full items-center gap-1">
                  <span className="truncate text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    {entry.displayName}
                  </span>
                  {entry.isMe && (
                    <Badge variant="outline" size="sm">
                      我
                    </Badge>
                  )}
                </div>
                <span className="bui-mono text-[11px] text-zinc-400 dark:text-zinc-500">
                  @{entry.username}
                </span>
                <div className="mt-2 text-xl font-bold tracking-tight text-zinc-950 tabular-nums dark:text-zinc-50">
                  {formatPrimaryMetric(entry, sortBy)}
                </div>
                <div className="mt-0.5 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                  {sortBy === 'accuracy'
                    ? `已刷 ${entry.attemptedQuestions} 题`
                    : sortBy === 'exams'
                      ? `模考 ${entry.mockExamCount} 次`
                      : `正确率 ${entry.accuracyPct.toFixed(1)}%`}
                </div>
              </Card>
            );
          })}
        </div>
      )}

      {/* Ranked Table / List */}
      <Card radius="2xl" className="bui-enter overflow-hidden" style={enterStyle(3)}>
        <div className="flex items-center justify-between border-b border-zinc-200 px-4 py-3 text-xs dark:border-zinc-800">
          <div className="flex items-center gap-1.5 font-semibold text-zinc-950 dark:text-zinc-50">
            {sortBy === 'accuracy' ? (
              <Target aria-hidden="true" className="size-3.5 text-zinc-500" />
            ) : sortBy === 'mastered' ? (
              <CheckCircle2 aria-hidden="true" className="size-3.5 text-zinc-500" />
            ) : sortBy === 'exams' ? (
              <Sparkles aria-hidden="true" className="size-3.5 text-zinc-500" />
            ) : (
              <Trophy aria-hidden="true" className="size-3.5 text-zinc-500" />
            )}
            <span>
              {formatCourseLabel(courseScope)}
              {formatPrimaryLabel(sortBy)}排行（Top {Math.max(entries.length, 50)}）
            </span>
          </div>
          {sortBy === 'accuracy' && (
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              满 {data.minAccuracyQuestions} 题入榜
            </span>
          )}
          {sortBy === 'exams' && (
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
              百分制折算 · ≥30 题卷
            </span>
          )}
        </div>

        {entries.length === 0 ? (
          <EmptyState
            icon={Trophy}
            title="当前榜单暂无上榜同学"
            description={
              sortBy === 'accuracy'
                ? `需要至少刷满 ${data.minAccuracyQuestions} 题才能登上精准榜，快去刷题抢占榜首吧！`
                : '成为第一个在此榜单上榜的同学吧！刷题或模考后点击「同步并刷新」即可更新。'
            }
            className="border-0 py-12"
          />
        ) : (
          <div className="divide-y divide-zinc-200/80 dark:divide-zinc-800/80">
            {entries.map((entry) => {
              const rankBadgeClass =
                entry.rank === 1
                  ? 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-500/20 dark:text-amber-200 dark:border-amber-500/40'
                  : entry.rank === 2
                    ? 'bg-zinc-200/80 text-zinc-800 border-zinc-300 dark:bg-zinc-700 dark:text-zinc-100 dark:border-zinc-600'
                    : entry.rank === 3
                      ? 'bg-orange-100 text-orange-800 border-orange-300 dark:bg-orange-500/20 dark:text-orange-200 dark:border-orange-500/40'
                      : 'bg-zinc-50 text-zinc-500 border-zinc-200 dark:bg-zinc-900 dark:text-zinc-400 dark:border-zinc-800';

              return (
                <div
                  key={entry.userId}
                  className={cn(
                    'flex items-center gap-2 px-2.5 py-2.5 transition-colors sm:gap-3.5 sm:px-5 sm:py-3',
                    entry.isMe
                      ? 'bg-zinc-900/[0.04] dark:bg-zinc-100/[0.06]'
                      : 'hover:bg-zinc-50/70 dark:hover:bg-zinc-900/40',
                  )}
                >
                  <span
                    className={cn(
                      'flex size-7 shrink-0 items-center justify-center rounded-lg border text-xs font-bold tabular-nums',
                      rankBadgeClass,
                    )}
                  >
                    {entry.rank}
                  </span>

                  <span
                    aria-hidden="true"
                    className="hidden size-8 shrink-0 items-center justify-center rounded-full border border-zinc-200 bg-zinc-100 text-xs font-semibold text-zinc-700 sm:flex dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200"
                  >
                    {avatarInitial(entry)}
                  </span>

                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-1.5">
                      <span className="truncate text-sm font-medium text-zinc-950 dark:text-zinc-50">
                        {entry.displayName}
                      </span>
                      {entry.isMe && (
                        <Badge variant="default" size="sm" className="px-1.5 py-0 text-[10px]">
                          我
                        </Badge>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                      <span className="bui-mono truncate">@{entry.username}</span>
                      <span className="hidden md:inline">
                        已刷 {entry.attemptedQuestions} · 掌握 {entry.masteredCount} · 正确率{' '}
                        {entry.accuracyPct.toFixed(1)}%
                        {entry.mockExamCount > 0
                          ? ` · 模考 ${entry.mockExamCount} 次`
                          : ''}
                      </span>
                    </div>
                  </div>

                  <div className="shrink-0 text-right">
                    <div className="text-sm font-bold text-zinc-950 tabular-nums sm:text-base dark:text-zinc-50">
                      {formatPrimaryMetric(entry, sortBy)}
                    </div>
                    <div className="text-[10px] text-zinc-400 tabular-nums dark:text-zinc-500 md:hidden">
                      {sortBy === 'accuracy'
                        ? `${entry.attemptedQuestions} 题`
                        : `${entry.accuracyPct.toFixed(1)}%`}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </Card>
    </div>
  );
};

export default LeaderboardModule;
