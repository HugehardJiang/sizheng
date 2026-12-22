import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Database,
  HardDrive,
  Loader2,
  Lock,
  Server,
  ShieldCheck,
  SlidersHorizontal,
  Terminal,
  UserCheck,
  XCircle,
  Zap,
} from 'lucide-react';
import React, { useEffect, useId, useState } from 'react';
import { ApiError } from '../../api/client';
import {
  applySetupConfig,
  getSetupStatus,
  type SetupApplyRequest,
  type SetupApplyResponse,
  type SetupDbDriver,
  type SetupTestResponse,
  testSetupConfig,
} from '../../api/setup';
import type { VaultScope } from '../../api/types';
import {
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  InlineAlert,
  SwitchPill,
} from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';

export interface SetupWizardModalProps {
  open: boolean;
  onClose: () => void;
  onCompleted: () => void;
}

const INPUT_CLS = cn(
  'h-9 w-full rounded-lg border border-zinc-200 bg-white px-3 text-xs text-zinc-950 placeholder:text-zinc-400',
  'transition-colors duration-150 hover:border-zinc-300',
  'dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500 dark:hover:border-zinc-700',
  FOCUS_RING,
);

const RESET_CLI_CMD = 'sudo sizheng setup reset';

function buildCreateDatabaseSql(dbName: string): string {
  const safe = dbName.trim().replace(/[^a-zA-Z0-9_]/g, '') || 'sizheng';
  return `CREATE DATABASE IF NOT EXISTS \`${safe}\` DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;`;
}

function formatLatency(ms?: number): string | null {
  if (typeof ms !== 'number' || !Number.isFinite(ms)) return null;
  return `${ms < 10 ? ms.toFixed(1) : Math.round(ms)} ms`;
}

function getDefaultOrigin(): string {
  if (typeof window !== 'undefined' && window.location.origin.startsWith('http')) {
    return window.location.origin;
  }
  return '';
}

interface FormState {
  setupToken: string;
  dbDriver: SetupDbDriver;
  sqlitePath: string;
  mysqlHost: string;
  mysqlPort: number;
  mysqlUser: string;
  mysqlPassword: string;
  mysqlDatabase: string;
  redisEnabled: boolean;
  redisHost: string;
  redisPort: number;
  redisPassword: string;
  redisDb: number;
  adminUsername: string;
  adminPassword: string;
  allowedOrigins: string;
  initialVaultCode: string;
  initialVaultScope: VaultScope;
  legacyMayuanOrigin: string;
  legacyXigaiOrigin: string;
}

function createInitialForm(): FormState {
  return {
    setupToken: '',
    dbDriver: 'sqlite',
    sqlitePath: '',
    mysqlHost: '127.0.0.1',
    mysqlPort: 3306,
    mysqlUser: 'sizheng',
    mysqlPassword: '',
    mysqlDatabase: 'sizheng',
    redisEnabled: false,
    redisHost: '127.0.0.1',
    redisPort: 6379,
    redisPassword: '',
    redisDb: 0,
    adminUsername: 'admin',
    adminPassword: '',
    allowedOrigins: getDefaultOrigin(),
    initialVaultCode: '',
    initialVaultScope: 'all',
    legacyMayuanOrigin: '',
    legacyXigaiOrigin: '',
  };
}

export const SetupWizardModal: React.FC<SetupWizardModalProps> = ({
  open,
  onClose,
  onCompleted,
}) => {
  const redisSwitchId = useId();
  const [form, setForm] = useState<FormState>(createInitialForm);
  const [hasAdmin, setHasAdmin] = useState(false);
  const [hasMysqlPassword, setHasMysqlPassword] = useState(false);
  const [hasRedisPassword, setHasRedisPassword] = useState(false);
  const [tokenRequired, setTokenRequired] = useState(false);
  const [alreadyLocked, setAlreadyLocked] = useState(false);
  const [loadingStatus, setLoadingStatus] = useState(true);

  const [showAdvanced, setShowAdvanced] = useState(false);
  const [testing, setTesting] = useState(false);
  const [applying, setApplying] = useState(false);
  const [testResult, setTestResult] = useState<SetupTestResponse | null>(null);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [applyResult, setApplyResult] = useState<SetupApplyResponse | null>(null);

  const [copiedSql, setCopiedSql] = useState(false);
  const [copiedResetCmd, setCopiedResetCmd] = useState(false);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    getSetupStatus(controller.signal)
      .then((res) => {
        if (controller.signal.aborted) return;
        const cur = res.current;
        setAlreadyLocked(!res.needsSetup);
        setTokenRequired(Boolean(res.tokenRequired));
        setHasAdmin(Boolean(cur?.hasAdmin));
        setHasMysqlPassword(Boolean(cur?.hasMysqlPassword));
        setHasRedisPassword(Boolean(cur?.hasRedisPassword));
        if (cur) {
          setForm((prev) => ({
            ...prev,
            dbDriver: cur.dbDriver === 'mysql' ? 'mysql' : 'sqlite',
            sqlitePath: cur.sqlitePath ?? prev.sqlitePath,
            mysqlHost: cur.mysqlHost || prev.mysqlHost,
            mysqlPort: cur.mysqlPort || prev.mysqlPort,
            mysqlUser: cur.mysqlUser || prev.mysqlUser,
            mysqlDatabase: cur.mysqlDatabase || prev.mysqlDatabase,
            redisEnabled: Boolean(cur.redisEnabled),
            redisHost: cur.redisHost || prev.redisHost,
            redisPort: cur.redisPort || prev.redisPort,
            redisDb: typeof cur.redisDb === 'number' ? cur.redisDb : prev.redisDb,
            allowedOrigins: cur.allowedOrigins || prev.allowedOrigins || getDefaultOrigin(),
            legacyMayuanOrigin: cur.legacyMayuanOrigin ?? prev.legacyMayuanOrigin,
            legacyXigaiOrigin: cur.legacyXigaiOrigin ?? prev.legacyXigaiOrigin,
          }));
        }
      })
      .catch((err) => {
        if (controller.signal.aborted) return;
        if (err instanceof ApiError && err.status === 404) {
          setAlreadyLocked(true);
        } else {
          setErrorMsg(
            err instanceof ApiError ? err.message : '无法读取初始化状态，请确认后端服务已启动',
          );
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoadingStatus(false);
        }
      });

    return () => controller.abort();
  }, [open]);

  const buildPayload = (): SetupApplyRequest => {
    const base: SetupApplyRequest = {
      dbDriver: form.dbDriver,
      redisEnabled: form.redisEnabled,
    };
    if (form.setupToken.trim()) {
      base.setupToken = form.setupToken.trim();
    }

    if (form.dbDriver === 'sqlite') {
      if (form.sqlitePath.trim()) {
        base.sqlitePath = form.sqlitePath.trim();
      }
    } else {
      base.mysqlHost = form.mysqlHost.trim() || '127.0.0.1';
      base.mysqlPort = form.mysqlPort || 3306;
      base.mysqlUser = form.mysqlUser.trim();
      base.mysqlPassword = form.mysqlPassword;
      base.mysqlDatabase = form.mysqlDatabase.trim() || 'sizheng';
    }

    if (form.redisEnabled) {
      base.redisHost = form.redisHost.trim() || '127.0.0.1';
      base.redisPort = form.redisPort || 6379;
      base.redisPassword = form.redisPassword;
      base.redisDb = form.redisDb;
    }

    if (!hasAdmin && form.adminPassword.trim()) {
      base.adminUsername = form.adminUsername.trim() || 'admin';
      base.adminPassword = form.adminPassword;
    }

    if (form.allowedOrigins.trim()) {
      base.allowedOrigins = form.allowedOrigins.trim();
    }
    if (form.initialVaultCode.trim()) {
      base.initialVaultCode = form.initialVaultCode.trim();
      base.initialVaultScope = form.initialVaultScope;
    }
    if (form.legacyMayuanOrigin.trim()) {
      base.legacyMayuanOrigin = form.legacyMayuanOrigin.trim();
    }
    if (form.legacyXigaiOrigin.trim()) {
      base.legacyXigaiOrigin = form.legacyXigaiOrigin.trim();
    }

    return base;
  };

  const handleTest = async () => {
    if (tokenRequired && !form.setupToken.trim()) {
      setErrorMsg('请先输入一次性初始化凭证（可在服务器终端运行 sizheng setup status 查看）');
      return;
    }
    if (form.dbDriver === 'mysql' && (!form.mysqlHost.trim() || !form.mysqlUser.trim() || !form.mysqlDatabase.trim())) {
      setErrorMsg('请先填写完整的 MySQL 主机地址、用户名与数据库名');
      return;
    }
    setTesting(true);
    setErrorMsg(null);
    try {
      const payload = buildPayload();
      const res = await testSetupConfig(payload);
      setTestResult(res);
      if (res.db?.ok && typeof res.db.hasAdmin === 'boolean') {
        setHasAdmin(res.db.hasAdmin);
      }
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError
          ? err.message
          : '无法连接配置检测接口，请确认服务已启动或入口未被锁定',
      );
    } finally {
      setTesting(false);
    }
  };

  const handleApply = async (e: React.FormEvent) => {
    e.preventDefault();

    if (tokenRequired && !form.setupToken.trim()) {
      setErrorMsg('请先输入一次性初始化凭证（可在服务器终端运行 sizheng setup status 查看）');
      return;
    }

    if (form.dbDriver === 'mysql') {
      if (!form.mysqlHost.trim() || !form.mysqlUser.trim() || !form.mysqlDatabase.trim()) {
        setErrorMsg('请填写 MySQL 主机地址、用户名与数据库名');
        return;
      }
    }

    if (!hasAdmin && form.adminPassword.trim() && form.adminPassword.length < 8) {
      setErrorMsg('初始管理员密码至少需要 8 位字符（或留空跳过，稍后用命令行创建）');
      return;
    }

    if (form.initialVaultCode.trim() && form.initialVaultCode.trim().length < 4) {
      setErrorMsg('首批冲刺口令至少需要 4 位字符（或留空跳过）');
      return;
    }

    setApplying(true);
    setErrorMsg(null);

    try {
      const res = await applySetupConfig(buildPayload());
      setApplyResult(res);
      setTestResult(null);
    } catch (err) {
      setErrorMsg(
        err instanceof ApiError ? err.message : '保存并热切换配置失败，请先点击「测试连接」排查',
      );
    } finally {
      setApplying(false);
    }
  };

  const handleCopySql = async () => {
    try {
      await navigator.clipboard.writeText(buildCreateDatabaseSql(form.mysqlDatabase));
      setCopiedSql(true);
      window.setTimeout(() => setCopiedSql(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const handleCopyResetCmd = async () => {
    try {
      await navigator.clipboard.writeText(RESET_CLI_CMD);
      setCopiedResetCmd(true);
      window.setTimeout(() => setCopiedResetCmd(false), 1800);
    } catch {
      // ignore clipboard errors
    }
  };

  const mysqlSnippet = buildCreateDatabaseSql(form.mysqlDatabase);

  return (
    <Dialog
      open={open}
      onClose={applyResult ? onCompleted : onClose}
      size="lg"
      closeOnBackdropClick={!applying}
      title={
        applyResult
          ? '初始化配置已生效并自动锁定'
          : alreadyLocked
            ? '初始化配置入口已锁定'
            : '首次部署 · 图形化初始化配置'
      }
      description={
        applyResult
          ? '新存储引擎已零停机热激活，Web 配置入口现已彻底关闭（404）。'
          : alreadyLocked
            ? '当前实例已完成初始化。如需重新配置，请在服务器终端运行重置命令。'
            : '选择数据库与缓存引擎并一键测试连通性；保存后将自动写入 config.env (0600) 并永久锁定 Web 入口。'
      }
      headerExtra={
        <Badge variant={applyResult || alreadyLocked ? 'success' : 'warning'} size="sm">
          <Lock aria-hidden="true" className="size-3" />
          <span>{applyResult || alreadyLocked ? '已锁定' : '一次性向导'}</span>
        </Badge>
      }
      footer={
        applyResult ? (
          <div className="flex justify-end">
            <Button size="sm" onClick={onCompleted} className="gap-1.5">
              <CheckCircle2 aria-hidden="true" className="size-4" />
              <span>立即进入思政备考通</span>
            </Button>
          </div>
        ) : alreadyLocked ? (
          <div className="flex justify-end">
            <Button size="sm" onClick={onClose}>
              关闭
            </Button>
          </div>
        ) : (
          <div className="flex flex-wrap items-center justify-between gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              disabled={applying}
              onClick={onClose}
              className="text-zinc-500 hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
            >
              暂不配置，先本地体验
            </Button>
            <div className="flex items-center gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={testing || applying || loadingStatus}
                onClick={() => void handleTest()}
                className="gap-1.5"
              >
                {testing && <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />}
                <span>{testing ? '正在检测…' : '测试连接'}</span>
              </Button>
              <Button
                type="submit"
                form="sizheng-setup-wizard-form"
                size="sm"
                disabled={applying || loadingStatus}
                className="gap-1.5"
              >
                {applying ? (
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                ) : (
                  <Lock aria-hidden="true" className="size-3.5" />
                )}
                <span>{applying ? '正在热生效…' : '保存生效并锁定配置入口'}</span>
              </Button>
            </div>
          </div>
        )
      }
    >
      <div className="space-y-4 p-4 sm:p-5">
        {applyResult ? (
          <div className="space-y-4">
            <InlineAlert
              tone="success"
              title="服务运行时已完成零停机热切换"
              description={applyResult.message || '新配置已持久化至 config.env (0600) 并立即生效。'}
            />

            <div className="grid gap-2.5 sm:grid-cols-3">
              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">当前数据库引擎</div>
                <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  <Database aria-hidden="true" className="size-4 text-zinc-500" />
                  <span>{applyResult.dbDriver === 'mysql' ? 'MySQL 5.7/8.0' : 'SQLite WAL'}</span>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">Redis 加速缓存</div>
                <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                  <Zap aria-hidden="true" className="size-4 text-zinc-500" />
                  <span>{applyResult.redisEnabled ? '已启用' : '未启用（进程内缓存）'}</span>
                </div>
              </div>

              <div className="rounded-xl border border-zinc-200 bg-zinc-50/70 p-3 dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="text-[11px] text-zinc-500 dark:text-zinc-400">安全状态</div>
                <div className="mt-1 flex items-center gap-1.5 text-sm font-semibold text-emerald-700 dark:text-emerald-400">
                  <ShieldCheck aria-hidden="true" className="size-4" />
                  <span>Web 入口已锁定 (404)</span>
                </div>
              </div>
            </div>

            {applyResult.adminCreated && (
              <InlineAlert
                tone="info"
                title="初始管理员账号已就绪"
                description="进入系统后点击右上角「登录同步」登录管理员账号，即可在顶部打开懒加载的「后台」工作台。"
              />
            )}

            <Card radius="xl" surface="subtle">
              <CardContent className="space-y-2 p-4">
                <div className="flex items-center justify-between gap-2">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                    <Terminal aria-hidden="true" className="size-3.5 text-zinc-500" />
                    <span>日后如需重新开放此图形化向导（无需重启服务）</span>
                  </span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    onClick={() => void handleCopyResetCmd()}
                    className="gap-1"
                  >
                    {copiedResetCmd ? (
                      <Check aria-hidden="true" className="size-3 text-emerald-600" />
                    ) : (
                      <Copy aria-hidden="true" className="size-3" />
                    )}
                    <span>{copiedResetCmd ? '已复制' : '复制命令'}</span>
                  </Button>
                </div>
                <code className="bui-mono block rounded-lg border border-zinc-200 bg-white px-3 py-2 text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200">
                  {RESET_CLI_CMD}
                </code>
              </CardContent>
            </Card>
          </div>
        ) : alreadyLocked ? (
          <div className="space-y-3">
            <InlineAlert
              tone="info"
              title="Web 初始化向导已关闭（HTTP 404）"
              description="当前服务器已锁定初始化配置。若需修改数据库或 Redis 连接，请在服务器命令行执行 sudo sizheng setup reset 后刷新页面。"
            />
          </div>
        ) : loadingStatus ? (
          <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-500">
            <Loader2 aria-hidden="true" className="size-4 animate-spin" />
            <span>正在读取当前服务初始化状态…</span>
          </div>
        ) : (
          <form id="sizheng-setup-wizard-form" onSubmit={handleApply} className="space-y-4">
            {tokenRequired && (
              <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-3.5 dark:border-amber-500/30 dark:bg-amber-950/20">
                <label className="block space-y-1.5">
                  <span className="flex items-center gap-1.5 text-xs font-semibold text-amber-900 dark:text-amber-200">
                    <Lock aria-hidden="true" className="size-3.5" />
                    <span>一次性初始化凭证 (Setup Token)</span>
                  </span>
                  <input
                    type="text"
                    autoComplete="off"
                    required
                    placeholder="请输入 16 位十六进制凭证"
                    value={form.setupToken}
                    onChange={(e) => setForm((f) => ({ ...f, setupToken: e.target.value }))}
                    className={cn(INPUT_CLS, 'bui-mono uppercase tracking-wider')}
                  />
                </label>
                <p className="mt-1.5 text-[11px] leading-relaxed text-amber-800 dark:text-amber-300/90">
                  为防止公网首次部署期间被他人抢先初始化，请在服务器安装输出中查看凭证，或运行{' '}
                  <code className="bui-mono">sudo sizheng setup status</code> 获取。
                </p>
              </div>
            )}

            {/* Step 1: Database Engine 2-card selector */}
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                  1. 选择数据库存储引擎
                </span>
                <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  支持零停机切换，保存后自动迁移表结构
                </span>
              </div>

              <div className="grid gap-2.5 sm:grid-cols-2">
                <button
                  type="button"
                  aria-pressed={form.dbDriver === 'sqlite'}
                  onClick={() => {
                    setForm((f) => ({ ...f, dbDriver: 'sqlite' }));
                    setTestResult(null);
                  }}
                  className={cn(
                    'flex cursor-pointer flex-col items-start rounded-2xl border p-3.5 text-left transition-colors',
                    form.dbDriver === 'sqlite'
                      ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                      : 'border-zinc-200 bg-white text-zinc-900 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:border-zinc-700',
                    FOCUS_RING,
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      <HardDrive aria-hidden="true" className="size-3.5" />
                      <span>SQLite 轻量单机（零配置）</span>
                    </span>
                    <Badge
                      variant={form.dbDriver === 'sqlite' ? 'subtle' : 'outline'}
                      size="sm"
                      className={
                        form.dbDriver === 'sqlite'
                          ? 'bg-white/20 text-white dark:bg-zinc-900/15 dark:text-zinc-900'
                          : ''
                      }
                    >
                      开箱即用
                    </Badge>
                  </div>
                  <p
                    className={cn(
                      'mt-1.5 text-[11px] leading-relaxed',
                      form.dbDriver === 'sqlite'
                        ? 'text-zinc-300 dark:text-zinc-600'
                        : 'text-zinc-500 dark:text-zinc-400',
                    )}
                  >
                    嵌入式 WAL + mmap 单文件数据库，无需安装任何外部组件，适合单机个人或中小规模期末备考。
                  </p>
                </button>

                <button
                  type="button"
                  aria-pressed={form.dbDriver === 'mysql'}
                  onClick={() => {
                    setForm((f) => ({ ...f, dbDriver: 'mysql' }));
                    setTestResult(null);
                  }}
                  className={cn(
                    'flex cursor-pointer flex-col items-start rounded-2xl border p-3.5 text-left transition-colors',
                    form.dbDriver === 'mysql'
                      ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                      : 'border-zinc-200 bg-white text-zinc-900 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100 dark:hover:border-zinc-700',
                    FOCUS_RING,
                  )}
                >
                  <div className="flex w-full items-center justify-between gap-2">
                    <span className="flex items-center gap-1.5 text-xs font-semibold">
                      <Database aria-hidden="true" className="size-3.5" />
                      <span>MySQL 5.7/8.0 + Zstd 压缩快照</span>
                    </span>
                    <Badge
                      variant={form.dbDriver === 'mysql' ? 'subtle' : 'success'}
                      size="sm"
                      className={
                        form.dbDriver === 'mysql'
                          ? 'bg-white/20 text-white dark:bg-zinc-900/15 dark:text-zinc-900'
                          : ''
                      }
                    >
                      高性能推荐
                    </Badge>
                  </div>
                  <p
                    className={cn(
                      'mt-1.5 text-[11px] leading-relaxed',
                      form.dbDriver === 'mysql'
                        ? 'text-zinc-300 dark:text-zinc-600'
                        : 'text-zinc-500 dark:text-zinc-400',
                    )}
                  >
                    连接外部 MySQL 并启用 Zstd 压缩快照，适配千级并发与多节点水平扩展。
                  </p>
                </button>
              </div>

              {form.dbDriver === 'mysql' && (
                <Card radius="xl" surface="subtle">
                  <CardContent className="space-y-3 p-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <span>MySQL 主机地址</span>
                        <input
                          required
                          value={form.mysqlHost}
                          onChange={(e) => setForm((f) => ({ ...f, mysqlHost: e.target.value }))}
                          placeholder="127.0.0.1"
                          className={cn(INPUT_CLS, 'bui-mono')}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <span>端口</span>
                        <input
                          required
                          type="number"
                          min={1}
                          max={65535}
                          value={form.mysqlPort}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, mysqlPort: Number(e.target.value) || 3306 }))
                          }
                          className={cn(INPUT_CLS, 'bui-mono tabular-nums')}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <span>用户名</span>
                        <input
                          required
                          value={form.mysqlUser}
                          onChange={(e) => setForm((f) => ({ ...f, mysqlUser: e.target.value }))}
                          placeholder="sizheng"
                          className={cn(INPUT_CLS, 'bui-mono')}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <span>数据库名</span>
                        <input
                          required
                          value={form.mysqlDatabase}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, mysqlDatabase: e.target.value }))
                          }
                          placeholder="sizheng"
                          className={cn(INPUT_CLS, 'bui-mono')}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-zinc-600 sm:col-span-2 dark:text-zinc-400">
                        <span>MySQL 密码</span>
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={form.mysqlPassword}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, mysqlPassword: e.target.value }))
                          }
                          placeholder={
                            hasMysqlPassword
                              ? '已保存密码（留空沿用原密码，或输入新密码覆盖）'
                              : '请输入数据库密码'
                          }
                          className={INPUT_CLS}
                        />
                      </label>
                    </div>

                    <div className="rounded-xl border border-zinc-200 bg-white p-2.5 dark:border-zinc-800 dark:bg-zinc-950">
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                          首次建库 SQL（若尚未创建空库，可一键复制执行）：
                        </span>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          onClick={() => void handleCopySql()}
                          className="h-6 gap-1 px-2 text-[11px]"
                        >
                          {copiedSql ? (
                            <Check aria-hidden="true" className="size-3 text-emerald-600" />
                          ) : (
                            <Copy aria-hidden="true" className="size-3" />
                          )}
                          <span>{copiedSql ? '已复制' : '复制 SQL'}</span>
                        </Button>
                      </div>
                      <code className="bui-mono mt-1.5 block overflow-x-auto whitespace-nowrap rounded-md bg-zinc-50 px-2.5 py-1.5 text-[11px] text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
                        {mysqlSnippet}
                      </code>
                    </div>
                  </CardContent>
                </Card>
              )}
            </div>

            {/* Step 2: Redis Accelerator */}
            <Card radius="xl" surface="subtle">
              <CardContent className="space-y-3 p-4">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                    <Server aria-hidden="true" className="size-3.5 text-zinc-500" />
                    <span>2. Redis 加速缓存与多节点广播（可选）</span>
                  </div>
                  <div className="flex items-center gap-2">
                    <label
                      htmlFor={redisSwitchId}
                      className="cursor-pointer text-[11px] text-zinc-500 dark:text-zinc-400"
                    >
                      {form.redisEnabled ? '已启用' : '使用进程内缓存'}
                    </label>
                    <SwitchPill
                      id={redisSwitchId}
                      size="sm"
                      checked={form.redisEnabled}
                      onCheckedChange={(checked) => {
                        setForm((f) => ({ ...f, redisEnabled: checked }));
                        setTestResult(null);
                      }}
                    />
                  </div>
                </div>

                {form.redisEnabled && (
                  <div className="space-y-3 pt-1">
                    <div className="grid gap-3 sm:grid-cols-4">
                      <label className="space-y-1 text-[11px] text-zinc-600 sm:col-span-2 dark:text-zinc-400">
                        <span>Redis 主机地址</span>
                        <input
                          required
                          value={form.redisHost}
                          onChange={(e) => setForm((f) => ({ ...f, redisHost: e.target.value }))}
                          placeholder="127.0.0.1"
                          className={cn(INPUT_CLS, 'bui-mono')}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <span>端口</span>
                        <input
                          required
                          type="number"
                          min={1}
                          max={65535}
                          value={form.redisPort}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, redisPort: Number(e.target.value) || 6379 }))
                          }
                          className={cn(INPUT_CLS, 'bui-mono tabular-nums')}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <span>DB 编号</span>
                        <input
                          type="number"
                          min={0}
                          max={15}
                          value={form.redisDb}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, redisDb: Number(e.target.value) || 0 }))
                          }
                          className={cn(INPUT_CLS, 'bui-mono tabular-nums')}
                        />
                      </label>
                    </div>
                    <label className="block space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                      <span>Redis 密码（无密码请留空）</span>
                      <input
                        type="password"
                        autoComplete="new-password"
                        value={form.redisPassword}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, redisPassword: e.target.value }))
                        }
                        placeholder={
                          hasRedisPassword ? '已保存密码（留空沿用原密码）' : '可选'
                        }
                        className={INPUT_CLS}
                      />
                    </label>
                  </div>
                )}
              </CardContent>
            </Card>

            {/* Step 3: Initial Admin Bootstrap */}
            <Card radius="xl" surface="subtle">
              <CardContent className="space-y-3 p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                    <UserCheck aria-hidden="true" className="size-3.5 text-zinc-500" />
                    <span>3. 初始管理员账号</span>
                  </div>
                  {hasAdmin ? (
                    <Badge variant="success" size="sm">
                      目标数据库已存在管理员账号，无需重复创建
                    </Badge>
                  ) : (
                    <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      仅首次空库可创建；留空则跳过
                    </span>
                  )}
                </div>

                {!hasAdmin && (
                  <>
                    <div className="grid gap-3 sm:grid-cols-2">
                      <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <span>管理员用户名</span>
                        <input
                          value={form.adminUsername}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, adminUsername: e.target.value }))
                          }
                          placeholder="admin"
                          maxLength={32}
                          className={cn(INPUT_CLS, 'bui-mono')}
                        />
                      </label>
                      <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                        <span>管理员密码（选填，至少 8 位）</span>
                        <input
                          type="password"
                          autoComplete="new-password"
                          value={form.adminPassword}
                          onChange={(e) =>
                            setForm((f) => ({ ...f, adminPassword: e.target.value }))
                          }
                          placeholder="留空可跳过，稍后用命令行创建"
                          className={INPUT_CLS}
                        />
                      </label>
                    </div>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      留空密码将跳过自动建号；后续随时可在服务器执行{' '}
                      <code className="bui-mono rounded bg-zinc-200/70 px-1 py-0.5 text-zinc-800 dark:bg-zinc-800 dark:text-zinc-200">
                        sizheng user create &lt;用户名&gt; --admin
                      </code>
                      。
                    </p>
                  </>
                )}
              </CardContent>
            </Card>

            {/* Step 4: Collapsible Advanced Settings */}
            <div className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950">
              <button
                type="button"
                aria-expanded={showAdvanced}
                onClick={() => setShowAdvanced((v) => !v)}
                className={cn(
                  'flex w-full cursor-pointer items-center justify-between px-4 py-3 text-left text-xs font-medium text-zinc-700 transition-colors hover:bg-zinc-50 dark:text-zinc-300 dark:hover:bg-zinc-900/60',
                  FOCUS_RING,
                )}
              >
                <span className="flex items-center gap-2">
                  <SlidersHorizontal aria-hidden="true" className="size-3.5 text-zinc-500" />
                  <span>可选高级配置（允许来源 / 首批冲刺口令 / 旧站迁移源）</span>
                </span>
                {showAdvanced ? (
                  <ChevronUp aria-hidden="true" className="size-4 text-zinc-400" />
                ) : (
                  <ChevronDown aria-hidden="true" className="size-4 text-zinc-400" />
                )}
              </button>

              {showAdvanced && (
                <div className="space-y-3 border-t border-zinc-200 p-4 dark:border-zinc-800">
                  <label className="block space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                    <span>允许访问来源 (Allowed Origins，多个用英文逗号分隔)</span>
                    <input
                      value={form.allowedOrigins}
                      onChange={(e) => setForm((f) => ({ ...f, allowedOrigins: e.target.value }))}
                      placeholder="https://sz.buugoo.com"
                      className={cn(INPUT_CLS, 'bui-mono')}
                    />
                  </label>

                  <div className="grid gap-3 sm:grid-cols-3">
                    <label className="space-y-1 text-[11px] text-zinc-600 sm:col-span-2 dark:text-zinc-400">
                      <span>首批冲刺资料口令（选填）</span>
                      <input
                        value={form.initialVaultCode}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, initialVaultCode: e.target.value }))
                        }
                        placeholder="如 SPRINT2026（留空跳过）"
                        className={cn(INPUT_CLS, 'bui-mono')}
                      />
                    </label>
                    <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                      <span>口令适用范围</span>
                      <select
                        value={form.initialVaultScope}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, initialVaultScope: e.target.value as VaultScope }))
                        }
                        className={INPUT_CLS}
                      >
                        <option value="all">全站通兑</option>
                        <option value="mayuan">仅马原</option>
                        <option value="xigai">仅习概</option>
                      </select>
                    </label>
                  </div>

                  <div className="grid gap-3 sm:grid-cols-2">
                    <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                      <span>旧版马原源站地址（6 位码迁移白名单，选填）</span>
                      <input
                        type="url"
                        value={form.legacyMayuanOrigin}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, legacyMayuanOrigin: e.target.value }))
                        }
                        placeholder="http://127.0.0.1:19178"
                        className={cn(INPUT_CLS, 'bui-mono')}
                      />
                    </label>
                    <label className="space-y-1 text-[11px] text-zinc-600 dark:text-zinc-400">
                      <span>旧版习概源站地址（6 位码迁移白名单，选填）</span>
                      <input
                        type="url"
                        value={form.legacyXigaiOrigin}
                        onChange={(e) =>
                          setForm((f) => ({ ...f, legacyXigaiOrigin: e.target.value }))
                        }
                        placeholder="http://127.0.0.1:17891"
                        className={cn(INPUT_CLS, 'bui-mono')}
                      />
                    </label>
                  </div>
                </div>
              )}
            </div>

            {/* Live connectivity test results */}
            {testResult && (
              <div className="space-y-2 rounded-xl border border-zinc-200 bg-zinc-50/80 px-3.5 py-3 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {testResult.db.ok ? (
                      <CheckCircle2
                        aria-hidden="true"
                        className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                      />
                    ) : (
                      <XCircle
                        aria-hidden="true"
                        className="size-4 shrink-0 text-rose-600 dark:text-rose-400"
                      />
                    )}
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">数据库：</span>
                    <span
                      className={
                        testResult.db.ok
                          ? 'text-zinc-700 dark:text-zinc-300'
                          : 'text-rose-700 dark:text-rose-300'
                      }
                    >
                      {testResult.db.message}
                    </span>
                  </div>
                  {testResult.db.ok && formatLatency(testResult.db.latencyMs) && (
                    <Badge variant="success" size="sm">
                      {formatLatency(testResult.db.latencyMs)}
                    </Badge>
                  )}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex min-w-0 items-center gap-1.5">
                    {testResult.redis.ok ? (
                      <CheckCircle2
                        aria-hidden="true"
                        className="size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
                      />
                    ) : (
                      <XCircle
                        aria-hidden="true"
                        className="size-4 shrink-0 text-rose-600 dark:text-rose-400"
                      />
                    )}
                    <span className="font-medium text-zinc-900 dark:text-zinc-100">Redis：</span>
                    <span
                      className={
                        testResult.redis.ok
                          ? 'text-zinc-700 dark:text-zinc-300'
                          : 'text-rose-700 dark:text-rose-300'
                      }
                    >
                      {testResult.redis.message}
                    </span>
                  </div>
                  {testResult.redis.ok && formatLatency(testResult.redis.latencyMs) && (
                    <Badge variant="success" size="sm">
                      {formatLatency(testResult.redis.latencyMs)}
                    </Badge>
                  )}
                </div>
              </div>
            )}

            {errorMsg && (
              <InlineAlert
                tone="danger"
                title="配置校验未通过"
                description={errorMsg}
                onDismiss={() => setErrorMsg(null)}
              />
            )}
          </form>
        )}
      </div>
    </Dialog>
  );
};

export default SetupWizardModal;
