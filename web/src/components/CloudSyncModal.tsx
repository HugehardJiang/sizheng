import {
  ArrowLeft,
  Check,
  Clock,
  CloudDownload,
  CloudUpload,
  Copy,
  ShieldCheck,
} from 'lucide-react';
import React, { useEffect, useState } from 'react';
import { FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import type { BackupPayload, MockExamRecord, QuestionRecord, SectionNote } from '../types';
import {
  CloudSyncError,
  type CloudSyncUploadResult,
  downloadCloudSync,
  uploadCloudSync,
} from '../utils/cloudSync';
import { buildBackupPayload } from '../utils/storage';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  InlineAlert,
  type InlineAlertTone,
  VerificationCodeInput,
  type VerificationVerifyResult,
} from './bui';

interface CloudSyncModalProps {
  open: boolean;
  records: Record<string, QuestionRecord>;
  examHistory: MockExamRecord[];
  customNotesMap: Record<string, SectionNote>;
  examDate: string;
  onClose: () => void;
  onBackToSettings?: () => void;
  onRestoreBackup: (payload: BackupPayload) => void;
  onNotify: (msg: string) => void;
}

type SyncRole = 'choose' | 'send' | 'receive';

interface SyncAlert {
  tone: InlineAlertTone;
  title: string;
  description?: string;
}

const CloudSyncContent: React.FC<Omit<CloudSyncModalProps, 'open'>> = ({
  records,
  examHistory,
  customNotesMap,
  examDate,
  onClose,
  onBackToSettings,
  onRestoreBackup,
  onNotify,
}) => {
  const [role, setRole] = useState<SyncRole>('choose');
  const [busy, setBusy] = useState(false);
  const [alert, setAlert] = useState<SyncAlert | null>(null);
  const [cooldownUntil, setCooldownUntil] = useState<number | null>(null);
  const [cooldownTotalSec, setCooldownTotalSec] = useState<number>(30);
  const [nowTs, setNowTs] = useState(() => Date.now());

  // Sender state
  const [uploadResult, setUploadResult] = useState<CloudSyncUploadResult | null>(null);
  const [copied, setCopied] = useState(false);

  // Receiver state
  const [receivedSummary, setReceivedSummary] = useState<{
    recordCount: number;
    examCount: number;
    noteCount: number;
  } | null>(null);

  const wrongCount = Object.values(records).filter((r) => r.inWrongBook).length;

  useEffect(() => {
    const activeTimer =
      (uploadResult && uploadResult.expiresAt > nowTs) ||
      (cooldownUntil !== null && cooldownUntil > nowTs);
    if (!activeTimer) return;
    const id = window.setInterval(() => {
      setNowTs(Date.now());
    }, 250);
    return () => window.clearInterval(id);
  }, [uploadResult, cooldownUntil, nowTs]);

  const cooldownSec =
    cooldownUntil && cooldownUntil > nowTs ? Math.ceil((cooldownUntil - nowTs) / 1000) : 0;

  const remainingSec = uploadResult
    ? Math.max(0, Math.ceil((uploadResult.expiresAt - nowTs) / 1000))
    : 0;
  const uploadExpired = Boolean(uploadResult && remainingSec <= 0);
  const progressPct = uploadResult
    ? Math.max(0, Math.min(100, (remainingSec / Math.max(1, uploadResult.ttlSec)) * 100))
    : 0;

  const handleSelectRole = (nextRole: SyncRole) => {
    setRole(nextRole);
    setAlert(null);
    setCopied(false);
  };

  const handleUpload = async () => {
    if (busy || cooldownSec > 0) return;
    setBusy(true);
    setAlert(null);
    setCopied(false);
    try {
      const payload = buildBackupPayload({
        examDate,
        records,
        examHistory,
        customNotes: customNotesMap,
      });
      const result = await uploadCloudSync(payload);
      setNowTs(Date.now());
      setUploadResult(result);
      onNotify(`已生成 6 位同步码 ${result.code}，60 秒内有效`);
    } catch (err) {
      if (err instanceof CloudSyncError) {
        if (err.retryAfterSec && err.retryAfterSec > 0) {
          setNowTs(Date.now());
          setCooldownTotalSec(err.retryAfterSec);
          setCooldownUntil(Date.now() + err.retryAfterSec * 1000);
        }
        setAlert({
          tone: err.retryAfterSec ? 'warning' : 'danger',
          title: err.message,
          description: err.retryAfterSec
            ? `为保障全站同步服务稳定，请等待 ${err.retryAfterSec} 秒后重试。`
            : undefined,
        });
      } else {
        setAlert({ tone: 'danger', title: '上传至云端失败，请稍后重试' });
      }
    } finally {
      setBusy(false);
    }
  };

  const handleCopyCode = async () => {
    if (!uploadResult || uploadExpired) return;
    try {
      await navigator.clipboard.writeText(uploadResult.code);
      setCopied(true);
      onNotify('同步码已复制到剪贴板');
      window.setTimeout(() => setCopied(false), 1800);
    } catch {
      onNotify(`同步码：${uploadResult.code}`);
    }
  };

  const handleVerifySyncCode = async (code: string): Promise<VerificationVerifyResult> => {
    setAlert(null);
    try {
      const payload = await downloadCloudSync(code);
      onRestoreBackup(payload);
      const summary = {
        recordCount: Object.keys(payload.records).length,
        examCount: payload.examHistory.length,
        noteCount: Object.keys(payload.customNotes).length,
      };
      setReceivedSummary(summary);
      onNotify(`同步完成：已恢复 ${summary.recordCount} 题学习记录`);
      return { ok: true };
    } catch (err) {
      if (err instanceof CloudSyncError) {
        if (err.retryAfterSec && err.retryAfterSec > 0) {
          setNowTs(Date.now());
          setCooldownTotalSec(err.retryAfterSec);
          setCooldownUntil(Date.now() + err.retryAfterSec * 1000);
        }
        return { ok: false, error: err.message };
      }
      return { ok: false, error: '拉取云端进度失败，请稍后重试' };
    }
  };

  return (
    <div className="space-y-3.5 p-3.5 sm:space-y-4 sm:p-5">
      {alert && (
        <InlineAlert
          tone={alert.tone}
          title={alert.title}
          description={
            cooldownSec > 0 && alert.tone === 'warning'
              ? `防滥用冷却中：还需等待 ${cooldownSec} 秒。`
              : alert.description
          }
          onDismiss={() => setAlert(null)}
        />
      )}

      {role === 'choose' && (
        <div className="space-y-4">
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <button
              type="button"
              onClick={() => handleSelectRole('send')}
              className={cn(
                'group flex flex-col items-start rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4 text-left transition-all duration-150 ease-out hover:border-zinc-900 hover:bg-white dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-zinc-300 dark:hover:bg-zinc-900',
                FOCUS_RING,
              )}
            >
              <span className="mb-3 flex size-10 items-center justify-center rounded-xl bg-zinc-900 text-white transition-transform duration-150 group-hover:scale-105 dark:bg-zinc-100 dark:text-zinc-950">
                <CloudUpload aria-hidden="true" className="size-5" />
              </span>
              <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                我是发送端
              </span>
              <span className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                将当前设备上的刷题记录、错题本、模考与自定义笔记上传，生成随机 6 位同步码。
              </span>
            </button>

            <button
              type="button"
              onClick={() => handleSelectRole('receive')}
              className={cn(
                'group flex flex-col items-start rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4 text-left transition-all duration-150 ease-out hover:border-zinc-900 hover:bg-white dark:border-zinc-800 dark:bg-zinc-900/50 dark:hover:border-zinc-300 dark:hover:bg-zinc-900',
                FOCUS_RING,
              )}
            >
              <span className="mb-3 flex size-10 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-900 transition-transform duration-150 group-hover:scale-105 dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100">
                <CloudDownload aria-hidden="true" className="size-5" />
              </span>
              <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                我是接收端
              </span>
              <span className="mt-1 text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                输入发送端提供的 6 位数字同步码，把云端进度一键覆盖同步到本机。
              </span>
            </button>
          </div>

          <div className="flex items-start gap-2.5 rounded-xl border border-zinc-200/80 bg-zinc-50 px-3.5 py-2.5 text-xs leading-relaxed text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400">
            <ShieldCheck
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-emerald-600 dark:text-emerald-400"
            />
            <span>
              本机待同步：{Object.keys(records).length} 题记录、{wrongCount} 题错题、
              {examHistory.length} 次模考。云端仅暂存 60
              秒且接收后立即永久删除，不占用长期存储资源。
            </span>
          </div>
        </div>
      )}

      {role === 'send' && (
        <div className="space-y-3.5 sm:space-y-4">
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleSelectRole('choose')}
              className="h-8 px-2 text-xs text-zinc-600 dark:text-zinc-400"
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              <span>重新选择角色</span>
            </Button>
            <Badge variant="outline" size="sm">
              发送端 · 上传进度
            </Badge>
          </div>

          {uploadResult && (
            <div className="rounded-[22px] bg-[#efefef] p-1 text-neutral-900 dark:bg-[#1c1c1c] dark:text-neutral-50">
              <div className="flex h-9 items-center justify-between gap-2 pr-2 pl-3 text-xs sm:h-10">
                <span className="truncate font-medium text-neutral-700 dark:text-neutral-300">
                  {uploadExpired ? '同步码已失效并从服务器销毁' : '请在另一台设备输入此 6 位同步码'}
                </span>
                <span
                  className={cn(
                    'bui-mono inline-flex shrink-0 items-center gap-1 font-semibold tabular-nums',
                    uploadExpired
                      ? 'text-red-600 dark:text-red-400'
                      : remainingSec <= 15
                        ? 'text-amber-600 dark:text-amber-400'
                        : 'text-emerald-600 dark:text-emerald-400',
                  )}
                >
                  <Clock aria-hidden="true" className="size-3.5" />
                  {uploadExpired ? '已销毁 0s' : `剩余 ${remainingSec}s`}
                </span>
              </div>

              <div className="flex h-[74px] flex-col items-center justify-center rounded-[18px] bg-white px-3 ring-1 ring-black/[0.08] shadow-[0_1px_2px_rgb(0_0_0/0.04),0_6px_20px_-10px_rgb(0_0_0/0.12)] min-[360px]:h-[80px] min-[420px]:h-[94px] sm:px-4 dark:bg-neutral-900 dark:ring-white/10">
                <div
                  className="flex items-center justify-center"
                  aria-label={`同步码 ${uploadResult.code}`}
                >
                  {uploadResult.code.split('').map((digit, idx) => (
                    <React.Fragment key={idx}>
                      {idx === 3 && (
                        <span
                          aria-hidden="true"
                          className="ml-1 flex w-3 items-center justify-center min-[360px]:ml-[5px] min-[360px]:w-3.5 min-[420px]:ml-1.5 min-[420px]:w-[18px]"
                        >
                          <span className="h-px w-2.5 bg-neutral-300 dark:bg-neutral-600" />
                        </span>
                      )}
                      <span
                        className={cn(
                          'flex h-[42px] w-[32px] items-center justify-center rounded-[12px] text-[20px] font-medium tabular-nums min-[360px]:h-[46px] min-[360px]:w-[35px] min-[420px]:h-[52px] min-[420px]:w-[44px] min-[420px]:text-[22px]',
                          idx > 0 && 'ml-1 min-[360px]:ml-[5px] min-[420px]:ml-1.5',
                          uploadExpired
                            ? 'bg-neutral-900/[0.04] text-neutral-400 line-through dark:bg-white/[0.04] dark:text-neutral-600'
                            : 'bg-neutral-900/[0.055] text-neutral-950 ring-1 ring-neutral-900/[0.08] dark:bg-white/[0.08] dark:text-neutral-50 dark:ring-white/10',
                        )}
                      >
                        {digit}
                      </span>
                    </React.Fragment>
                  ))}
                </div>
              </div>

              <div className="flex h-9 items-center justify-between gap-2 pr-1.5 pl-3 text-[11px] text-neutral-500 dark:text-neutral-400">
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <span className="truncate">
                    {(uploadResult.compressedBytes / 1024).toFixed(1)} KiB · 阅后即焚
                  </span>
                  <div className="h-1 max-w-[90px] flex-1 overflow-hidden rounded-full bg-black/10 dark:bg-white/10">
                    <div
                      className={cn(
                        'h-full rounded-full transition-all duration-200',
                        uploadExpired
                          ? 'bg-red-500'
                          : remainingSec <= 15
                            ? 'bg-amber-500'
                            : 'bg-emerald-500',
                      )}
                      style={{ width: `${progressPct}%` }}
                    />
                  </div>
                </div>

                {!uploadExpired && (
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={handleCopyCode}
                    className="h-7 shrink-0 px-2 text-xs text-neutral-800 dark:text-neutral-200"
                  >
                    {copied ? (
                      <>
                        <Check aria-hidden="true" className="size-3.5 text-emerald-600" />
                        <span>已复制</span>
                      </>
                    ) : (
                      <>
                        <Copy aria-hidden="true" className="size-3.5" />
                        <span>复制</span>
                      </>
                    )}
                  </Button>
                )}
              </div>
            </div>
          )}

          <Card radius="2xl" surface="subtle">
            <CardHeader className="p-3.5 pb-2.5 sm:p-5 sm:pb-3">
              <CardTitle className="text-sm">本机学习进度摘要</CardTitle>
              <CardDescription className="text-xs">
                系统将生成当前有效期内的唯一 6 位数字同步码，有效期内不与他人冲突。
              </CardDescription>
            </CardHeader>
            <CardContent className="space-y-3.5 px-3.5 pb-3.5 pt-0 sm:space-y-4 sm:px-5 sm:pb-5">
              <div className="grid grid-cols-3 divide-x divide-zinc-200 rounded-xl border border-zinc-200 bg-white py-2.5 text-center dark:divide-zinc-800 dark:border-zinc-800 dark:bg-zinc-950">
                <div>
                  <div className="text-sm font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                    {Object.keys(records).length}
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">刷题记录</div>
                </div>
                <div>
                  <div className="text-sm font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                    {examHistory.length}
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">模考次数</div>
                </div>
                <div>
                  <div className="text-sm font-semibold text-zinc-950 tabular-nums dark:text-zinc-50">
                    {Object.keys(customNotesMap).length}
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">自定义笔记</div>
                </div>
              </div>

              <Button
                size="sm"
                className="w-full"
                disabled={busy || cooldownSec > 0 || Boolean(uploadResult && !uploadExpired)}
                onClick={handleUpload}
              >
                <CloudUpload aria-hidden="true" className="size-4" />
                <span>
                  {busy
                    ? '正在加密校验并上传…'
                    : cooldownSec > 0
                      ? `冷却中 (${cooldownSec}s)`
                      : uploadResult && !uploadExpired
                        ? `同步码生效中（${remainingSec}s）`
                        : uploadExpired
                          ? '重新生成 6 位同步码并上传'
                          : '生成 6 位同步码并上传至云端'}
                </span>
              </Button>
            </CardContent>
          </Card>
        </div>
      )}

      {role === 'receive' && (
        <div className="space-y-3.5 sm:space-y-4">
          <div className="flex items-center justify-between gap-2">
            <Button
              variant="ghost"
              size="sm"
              onClick={() => handleSelectRole('choose')}
              className="h-8 px-2 text-xs text-zinc-600 dark:text-zinc-400"
            >
              <ArrowLeft aria-hidden="true" className="size-3.5" />
              <span>重新选择角色</span>
            </Button>
            <Badge variant="outline" size="sm">
              接收端 · 6 位同步码
            </Badge>
          </div>

          <VerificationCodeInput
            length={6}
            autoFocus
            label="6 位数字同步码"
            headerLeft="输入发送端 6 位同步码"
            idleText="输满 6 位自动拉取进度，接收后云端即刻销毁"
            checkingText="正在从云端拉取并校验…"
            successLabel="同步成功"
            successText="云端临时进度已销毁并同步至本机"
            defaultErrorText="同步码不存在、已被接收或已过期"
            cooldownSec={cooldownSec}
            cooldownTotalSec={cooldownTotalSec}
            onVerify={handleVerifySyncCode}
          />

          {receivedSummary ? (
            <div className="space-y-3 rounded-2xl border border-emerald-200 bg-emerald-50/60 p-3.5 text-center sm:p-4 dark:border-emerald-500/30 dark:bg-emerald-500/10">
              <div className="text-xs font-medium text-emerald-800 dark:text-emerald-200">
                已恢复 {receivedSummary.recordCount} 题记录 · {receivedSummary.examCount} 次模考 ·{' '}
                {receivedSummary.noteCount} 节自定义笔记
              </div>
              <Button size="sm" onClick={onClose} className="w-full">
                完成并开始学习
              </Button>
            </div>
          ) : (
            <p className="px-1 text-center text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              提示：接收成功后将覆盖本机学习进度与自定义笔记。
            </p>
          )}
        </div>
      )}

      {onBackToSettings && role === 'choose' && (
        <div className="flex items-center justify-end border-t border-zinc-200 pt-3 dark:border-zinc-800">
          <Button
            variant="ghost"
            size="sm"
            onClick={onBackToSettings}
            className="h-8 text-xs text-zinc-500"
          >
            <ArrowLeft aria-hidden="true" className="size-3.5" />
            <span>返回备份与设置</span>
          </Button>
        </div>
      )}
    </div>
  );
};

export const CloudSyncModal: React.FC<CloudSyncModalProps> = ({ open, onClose, ...rest }) => {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="md"
      title="跨设备云端同步"
      description="6 位临时同步码 · 接收后或 60 秒到期即刻销毁"
      headerExtra={
        <Badge variant="outline" size="sm">
          60 秒阅后即焚
        </Badge>
      }
    >
      {open && <CloudSyncContent onClose={onClose} {...rest} />}
    </Dialog>
  );
};
