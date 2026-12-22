import { Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import React, { useState } from 'react';
import { FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import { Button, Dialog, InlineAlert, OtpInput, type OtpVerifyResult } from './bui';

interface VaultUnlockModalProps {
  open: boolean;
  courseName?: string;
  onClose: () => void;
  onSubmitPasscode: (passcode: string) => Promise<void>;
}

const VaultUnlockForm: React.FC<{
  courseName?: string;
  onSubmitPasscode: (passcode: string) => Promise<void>;
}> = ({ courseName, onSubmitPasscode }) => {
  const [inputMode, setInputMode] = useState<'otp' | 'free'>('otp');
  const [passcode, setPasscode] = useState('');
  const [showCode, setShowCode] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  const handleOtpVerify = async (code: string): Promise<OtpVerifyResult> => {
    setErrorMsg(null);
    try {
      await onSubmitPasscode(code);
      return { ok: true };
    } catch (err) {
      const msg = err instanceof Error ? err.message : '解锁口令无效或已过期，请核对后重试';
      return { ok: false, error: msg };
    }
  };

  const handleFreeSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    const trimmed = passcode.trim();
    if (!trimmed || submitting) return;
    setSubmitting(true);
    setErrorMsg(null);
    try {
      await onSubmitPasscode(trimmed);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '解锁口令无效或已过期，请核对后重试';
      setErrorMsg(msg);
    } finally {
      setSubmitting(false);
    }
  };

  const eyeToggle = (
    <button
      type="button"
      tabIndex={-1}
      aria-label={showCode ? '隐藏口令' : '显示口令'}
      onClick={() => setShowCode((v) => !v)}
      className="flex size-6 cursor-pointer items-center justify-center rounded-md text-zinc-400 transition-colors hover:bg-zinc-100 hover:text-zinc-700 dark:text-zinc-500 dark:hover:bg-zinc-800 dark:hover:text-zinc-200"
    >
      {showCode ? <EyeOff className="size-3.5" /> : <Eye className="size-3.5" />}
    </button>
  );

  return (
    <div className="space-y-4 p-4 sm:p-5">
      {errorMsg && (
        <InlineAlert
          tone="danger"
          title="无法解锁冲刺资料"
          description={errorMsg}
          onDismiss={() => setErrorMsg(null)}
        />
      )}

      {inputMode === 'otp' ? (
        <OtpInput
          length={8}
          mode="alphanumeric"
          masked={!showCode}
          autoFocus
          label="8 位冲刺资料口令"
          headerLeft={`冲刺口令${courseName ? `（${courseName}）` : ''}`}
          headerAction={eyeToggle}
          idleText="输满 8 位自动校验解密，解锁后断网离线亦可正常背诵"
          checkingText="正在校验口令并解密…"
          successLabel="解锁成功"
          successText="正在打开私密冲刺资料…"
          defaultErrorText="解锁口令无效或已过期，请核对后重试"
          onVerify={handleOtpVerify}
          onPasteOverflow={(cleaned) => {
            setPasscode(cleaned);
            setInputMode('free');
            setErrorMsg(null);
          }}
        />
      ) : (
        <form onSubmit={(e) => void handleFreeSubmit(e)} className="space-y-3.5">
          <div className="space-y-2">
            <label
              htmlFor="vault-passcode-input"
              className="block text-xs font-medium text-zinc-700 dark:text-zinc-300"
            >
              冲刺资料口令{courseName ? `（当前科目：${courseName}）` : ''}
            </label>
            <div className="relative flex items-center">
              <input
                id="vault-passcode-input"
                type={showCode ? 'text' : 'password'}
                value={passcode}
                onChange={(e) => setPasscode(e.target.value)}
                autoFocus
                autoComplete="off"
                spellCheck={false}
                placeholder="请输入专属冲刺口令"
                disabled={submitting}
                className={cn(
                  'bui-mono h-10 w-full rounded-xl border border-zinc-200 bg-zinc-50 pr-10 pl-3.5 text-sm text-zinc-950 placeholder:font-sans placeholder:text-zinc-400 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-50 dark:placeholder:text-zinc-500',
                  FOCUS_RING,
                )}
              />
              <button
                type="button"
                tabIndex={-1}
                aria-label={showCode ? '隐藏口令' : '显示口令'}
                onClick={() => setShowCode((v) => !v)}
                className="absolute right-2 flex size-7 items-center justify-center rounded-lg text-zinc-400 transition-colors hover:text-zinc-700 dark:text-zinc-500 dark:hover:text-zinc-200"
              >
                {showCode ? <EyeOff className="size-4" /> : <Eye className="size-4" />}
              </button>
            </div>
            <p className="text-[11px] leading-relaxed text-zinc-500 dark:text-zinc-400">
              验证通过后将自动获取本科目密钥并在本地 WebCrypto 解密，解锁后断网离线亦可正常背诵。
            </p>
          </div>

          <Button
            type="submit"
            size="sm"
            disabled={!passcode.trim() || submitting}
            className="w-full"
          >
            {submitting ? (
              <>
                <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                <span>正在校验口令并解密…</span>
              </>
            ) : (
              <span>验证并解锁冲刺资料</span>
            )}
          </Button>
        </form>
      )}

      <div className="flex justify-center border-t border-zinc-100 pt-2.5 dark:border-zinc-800/80">
        <button
          type="button"
          onClick={() => {
            setErrorMsg(null);
            setInputMode((m) => (m === 'otp' ? 'free' : 'otp'));
          }}
          className="cursor-pointer text-[11px] font-medium text-zinc-500 transition-colors hover:text-zinc-900 dark:text-zinc-400 dark:hover:text-zinc-100"
        >
          {inputMode === 'otp' ? '其他长度口令？切换自由输入' : '切回 8 位快捷格输入'}
        </button>
      </div>
    </div>
  );
};

export const VaultUnlockModal: React.FC<VaultUnlockModalProps> = ({
  open,
  courseName,
  onClose,
  onSubmitPasscode,
}) => {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      closeOnBackdropClick={false}
      size="sm"
      title={
        <span className="inline-flex items-center gap-2">
          <KeyRound aria-hidden="true" className="size-4 text-zinc-700 dark:text-zinc-300" />
          <span>私密冲刺资料解锁</span>
        </span>
      }
      description="输入 8 位专属口令，验证后在本地解密并离线缓存"
    >
      {open && <VaultUnlockForm courseName={courseName} onSubmitPasscode={onSubmitPasscode} />}
    </Dialog>
  );
};
