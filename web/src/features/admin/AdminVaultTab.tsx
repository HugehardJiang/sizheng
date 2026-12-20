import { KeyRound, Loader2, Plus, RefreshCw, ShieldCheck, Upload } from 'lucide-react';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  type AdminVaultKeyStatusDTO,
  type AdminVaultPasscodeDTO,
  ApiError,
  createAdminVaultPasscode,
  deleteAdminVaultPasscode,
  importAdminVaultKeys,
  listAdminVaultKeys,
  listAdminVaultPasscodes,
  updateAdminVaultPasscode,
  type VaultScope,
} from '../../api';
import {
  Badge,
  Button,
  EmptyState,
  HoldButton,
  InlineAlert,
  SwitchPill,
} from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';

const SCOPE_LABELS: Record<VaultScope, string> = {
  all: '全站通兑',
  mayuan: '仅马原',
  xigai: '仅习概',
};

const COURSE_LABELS: Record<string, string> = {
  mayuan: '马原',
  xigai: '习概',
};

const INPUT_CLASS = cn(
  'h-8 w-full rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-950 placeholder:text-zinc-400',
  'dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500',
  FOCUS_RING,
);

function formatDateTime(tsMs?: number | null): string {
  if (!tsMs) return '永不过期';
  return new Date(tsMs).toLocaleString('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export const AdminVaultTab: React.FC = () => {
  const [passcodes, setPasscodes] = useState<AdminVaultPasscodeDTO[]>([]);
  const [keyStatuses, setKeyStatuses] = useState<AdminVaultKeyStatusDTO[]>([]);
  const [importingKeys, setImportingKeys] = useState(false);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const [loadedAtMs, setLoadedAtMs] = useState<number>(0);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  // Create form
  const [code, setCode] = useState('');
  const [scope, setScope] = useState<VaultScope>('all');
  const [label, setLabel] = useState('');
  const [maxUses, setMaxUses] = useState('0');
  const [expiresDate, setExpiresDate] = useState('');
  const [creating, setCreating] = useState(false);

  const triggerReload = useCallback(() => {
    setLoading(true);
    setError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      listAdminVaultPasscodes(controller.signal),
      listAdminVaultKeys(controller.signal).catch(() => null),
    ])
      .then(([res, keysRes]) => {
        if (!controller.signal.aborted) {
          setPasscodes(res.passcodes ?? []);
          if (keysRes?.keys) {
            setKeyStatuses(keysRes.keys);
          }
          setLoadedAtMs(Date.now());
          setError(null);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted) {
          setError(err instanceof ApiError ? err.message : '加载冲刺口令失败');
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false);
        }
      });
    return () => controller.abort();
  }, [reloadNonce]);

  const handleImportDEKFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportingKeys(true);
    setError(null);
    setNotice(null);
    try {
      const text = await file.text();
      const res = await importAdminVaultKeys(text);
      if (res.keys) {
        setKeyStatuses(res.keys);
      }
      const names = (res.importedCourses ?? []).map((c) => COURSE_LABELS[c] ?? c).join('、');
      setNotice(`已导入${names || '对应科目'}冲刺密钥，口令现可正常解锁。`);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '导入 vault_deks.json 失败');
    } finally {
      setImportingKeys(false);
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmedCode = code.trim();
    if (trimmedCode.length < 4) {
      setError('口令长度至少需要 4 个字符');
      return;
    }

    const parsedMaxUses = Math.max(0, Number.parseInt(maxUses, 10) || 0);
    let expiresAt: number | null = null;
    if (expiresDate.trim()) {
      const parsedTs = new Date(expiresDate).getTime();
      if (!Number.isFinite(parsedTs)) {
        setError('过期时间格式无效');
        return;
      }
      expiresAt = parsedTs;
    }

    setCreating(true);
    setError(null);
    setNotice(null);

    try {
      await createAdminVaultPasscode({
        code: trimmedCode,
        scope,
        label: label.trim() || `${SCOPE_LABELS[scope]}口令`,
        maxUses: parsedMaxUses,
        expiresAt,
        enabled: true,
      });
      setCode('');
      setLabel('');
      setMaxUses('0');
      setExpiresDate('');
      setNotice(`已创建冲刺口令（范围：${SCOPE_LABELS[scope]}），即时生效。`);
      triggerReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '创建口令失败');
    } finally {
      setCreating(false);
    }
  };

  const handleToggleEnabled = async (item: AdminVaultPasscodeDTO, nextEnabled: boolean) => {
    setBusyId(item.id);
    setError(null);
    try {
      await updateAdminVaultPasscode(item.id, { enabled: nextEnabled });
      setPasscodes((prev) =>
        prev.map((p) => (p.id === item.id ? { ...p, enabled: nextEnabled } : p)),
      );
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '更新口令状态失败');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (id: number) => {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      await deleteAdminVaultPasscode(id);
      setPasscodes((prev) => prev.filter((p) => p.id !== id));
      setNotice('已删除冲刺口令，新设备将无法再使用该口令解锁。');
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '删除口令失败');
    } finally {
      setBusyId(null);
    }
  };

  const hasMissingKey = keyStatuses.some((k) => !k.configured);

  return (
    <div className="space-y-4">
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

      {/* DEK status & import panel */}
      <div className="space-y-3 rounded-2xl border border-zinc-200 bg-white p-4 dark:border-zinc-800 dark:bg-zinc-950">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
              <ShieldCheck aria-hidden="true" className="size-3.5 text-zinc-500" />
              <span>冲刺解密密钥（DEK）状态</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {keyStatuses.length === 0 ? (
                <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  {loading ? '检测中…' : '暂未获取到密钥状态'}
                </span>
              ) : (
                keyStatuses.map((ks) => (
                  <Badge
                    key={ks.courseId}
                    variant={ks.configured ? 'success' : 'warning'}
                    size="sm"
                  >
                    {COURSE_LABELS[ks.courseId] ?? ks.courseId}：
                    {ks.configured ? '已就绪' : '未导入'}
                  </Badge>
                ))
              )}
            </div>
          </div>

          <div className="shrink-0">
            <input
              ref={fileInputRef}
              type="file"
              accept=".json,application/json"
              className="hidden"
              onChange={(e) => void handleImportDEKFile(e)}
            />
            <Button
              type="button"
              variant={hasMissingKey ? 'default' : 'outline'}
              size="xs"
              disabled={importingKeys}
              onClick={() => fileInputRef.current?.click()}
              className="gap-1.5"
            >
              {importingKeys ? (
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
              ) : (
                <Upload aria-hidden="true" className="size-3.5" />
              )}
              <span>上传导入 vault_deks.json</span>
            </Button>
          </div>
        </div>

        {hasMissingKey && (
          <InlineAlert
            tone="warning"
            description="公开 Release 安装包不包含私有 vault_deks.json。请点击右上角按钮上传本机 data/built/vault_deks.json（或在服务器执行 sizheng vault import-deks），否则口令无法解密对应科目冲刺资料。"
            className="p-2.5 text-[11px]"
          />
        )}
      </div>

      {/* Create form */}
      <form
        onSubmit={handleCreate}
        className="space-y-3 rounded-2xl border border-zinc-200 bg-zinc-50/70 p-4 dark:border-zinc-800 dark:bg-zinc-900/50"
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
            <KeyRound aria-hidden="true" className="size-3.5 text-zinc-500" />
            <span>新增动态冲刺口令（信封加密 DEK 托管）</span>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            onClick={triggerReload}
            disabled={loading}
            className="gap-1"
          >
            <RefreshCw aria-hidden="true" className={cn('size-3', loading && 'animate-spin')} />
            <span>刷新列表</span>
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-5">
          <div className="space-y-1">
            <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">口令原文</label>
            <input
              type="text"
              required
              minLength={4}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="如 FZU-2026-SPRINT"
              className={cn(INPUT_CLASS, 'bui-mono')}
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">适用范围</label>
            <select
              value={scope}
              onChange={(e) => setScope(e.target.value as VaultScope)}
              className={INPUT_CLASS}
            >
              <option value="all">全站通兑（马原 + 习概）</option>
              <option value="mayuan">仅马原</option>
              <option value="xigai">仅习概</option>
            </select>
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">
              最大激活次数 (0=不限)
            </label>
            <input
              type="number"
              min={0}
              value={maxUses}
              onChange={(e) => setMaxUses(e.target.value)}
              className={cn(INPUT_CLASS, 'tabular-nums')}
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">
              过期时间（选填）
            </label>
            <input
              type="datetime-local"
              value={expiresDate}
              onChange={(e) => setExpiresDate(e.target.value)}
              className={INPUT_CLASS}
            />
          </div>

          <div className="space-y-1">
            <label className="block text-[11px] text-zinc-500 dark:text-zinc-400">备注说明</label>
            <input
              type="text"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="如 26秋社群口令"
              className={INPUT_CLASS}
            />
          </div>
        </div>

        <div className="flex justify-end">
          <Button type="submit" size="xs" disabled={creating} className="gap-1.5">
            {creating ? (
              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
            ) : (
              <Plus aria-hidden="true" className="size-3.5" />
            )}
            <span>创建口令</span>
          </Button>
        </div>
      </form>

      {/* Passcode list */}
      {loading && passcodes.length === 0 ? (
        <div className="flex items-center justify-center gap-2 py-10 text-xs text-zinc-500">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>加载中…</span>
        </div>
      ) : passcodes.length === 0 ? (
        <EmptyState
          icon={KeyRound}
          title="尚未配置冲刺口令"
          description="上方创建口令后无需重打包前端，学生即可输入口令在线解锁对应科目冲刺资料。"
        />
      ) : (
        <div className="space-y-2">
          {passcodes.map((item) => {
            const isExpired = Boolean(
              item.expiresAt && loadedAtMs > 0 && item.expiresAt < loadedAtMs,
            );
            const isExhausted = Boolean(item.maxUses > 0 && item.usedCount >= item.maxUses);
            const masked = item.codeMasked || item.codePreview || `#${item.id}`;

            return (
              <div
                key={item.id}
                className="flex flex-col gap-3 rounded-2xl border border-zinc-200 bg-white p-3.5 sm:flex-row sm:items-center sm:justify-between dark:border-zinc-800 dark:bg-zinc-950"
              >
                <div className="min-w-0 flex-1 space-y-1 text-xs">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="bui-mono font-semibold text-zinc-950 dark:text-zinc-50">
                      {masked}
                    </span>
                    <Badge variant="outline" size="sm">
                      {SCOPE_LABELS[item.scope] ?? item.scope}
                    </Badge>
                    {!item.enabled ? (
                      <Badge variant="subtle" size="sm">
                        已停用
                      </Badge>
                    ) : isExpired ? (
                      <Badge variant="danger" size="sm">
                        已过期
                      </Badge>
                    ) : isExhausted ? (
                      <Badge variant="warning" size="sm">
                        次数已满
                      </Badge>
                    ) : (
                      <Badge variant="success" size="sm">
                        生效中
                      </Badge>
                    )}
                    {item.label && (
                      <span className="text-zinc-500 dark:text-zinc-400">· {item.label}</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-3 text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                    <span>
                      已激活{' '}
                      <strong className="text-zinc-800 dark:text-zinc-200">{item.usedCount}</strong>
                      {item.maxUses > 0 ? ` / ${item.maxUses}` : ' / 不限'}
                    </span>
                    <span>有效期：{formatDateTime(item.expiresAt)}</span>
                  </div>
                </div>

                <div className="flex shrink-0 items-center gap-3">
                  <SwitchPill
                    size="sm"
                    checked={item.enabled}
                    disabled={busyId === item.id}
                    onCheckedChange={(checked) => void handleToggleEnabled(item, checked)}
                  />
                  <HoldButton
                    variant="danger"
                    holdDuration={850}
                    completeLabel="已删除"
                    disabled={busyId === item.id}
                    onHoldComplete={() => void handleDelete(item.id)}
                    className="h-8 min-w-24 px-2.5 text-xs"
                  >
                    长按删除
                  </HoldButton>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
