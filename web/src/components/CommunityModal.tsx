import { Check, Copy, MessageSquareMore } from 'lucide-react';
import React, { useEffect, useRef, useState } from 'react';
import { QQ_GROUP_NUMBER } from '../utils/storage';
import { Badge, Button, Dialog } from './bui';

interface CommunityModalProps {
  open: boolean;
  onClose: () => void;
  onPersistSeen: () => void;
  onNotify: (msg: string) => void;
}

function fallbackCopyText(text: string): boolean {
  try {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.setAttribute('readonly', 'true');
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    textarea.style.pointerEvents = 'none';
    document.body.appendChild(textarea);
    textarea.select();
    textarea.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(textarea);
    return ok;
  } catch {
    return false;
  }
}

export const CommunityModal: React.FC<CommunityModalProps> = ({
  open,
  onClose,
  onPersistSeen,
  onNotify,
}) => {
  const [copied, setCopied] = useState(false);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
      }
    };
  }, []);

  const handleCopy = async () => {
    let ok = false;
    try {
      if (navigator.clipboard?.writeText) {
        await navigator.clipboard.writeText(QQ_GROUP_NUMBER);
        ok = true;
      }
    } catch {
      ok = false;
    }
    if (!ok) {
      ok = fallbackCopyText(QQ_GROUP_NUMBER);
    }

    onPersistSeen();
    setCopied(true);
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      setCopied(false);
      timerRef.current = null;
    }, 2000);

    onNotify(
      ok ? `已复制 QQ 交流群号：${QQ_GROUP_NUMBER}` : `请手动复制 QQ 交流群号：${QQ_GROUP_NUMBER}`,
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="sm"
      title={
        <span className="inline-flex items-center gap-2">
          <MessageSquareMore
            aria-hidden="true"
            className="size-4 text-zinc-700 dark:text-zinc-300"
          />
          <span>备考反馈与交流群</span>
        </span>
      }
      description="有问题可进群反馈，也欢迎进群交流复习心得"
    >
      <div className="space-y-3.5 p-3.5 sm:space-y-4 sm:p-5">
        <div className="rounded-[22px] bg-[#efefef] p-1 text-neutral-900 dark:bg-[#1c1c1c] dark:text-neutral-50">
          <div className="flex h-9 items-center justify-between gap-2 pr-2 pl-3 text-xs sm:h-10">
            <span className="truncate font-medium text-neutral-700 dark:text-neutral-300">
              QQ 交流群号
            </span>
            <Badge variant="outline" size="sm">
              问题反馈 · 心得交流
            </Badge>
          </div>

          <div className="flex h-[76px] flex-col items-center justify-center rounded-[18px] bg-white px-4 ring-1 ring-black/[0.08] shadow-[0_1px_2px_rgb(0_0_0/0.04),0_6px_20px_-10px_rgb(0_0_0/0.12)] dark:bg-neutral-900 dark:ring-white/10">
            <span className="bui-mono select-all text-2xl font-bold tracking-wider text-zinc-950 tabular-nums sm:text-[26px] dark:text-zinc-50">
              {QQ_GROUP_NUMBER}
            </span>
          </div>

          <div className="flex h-8 items-center px-3 text-[11px] text-neutral-500 dark:text-neutral-400">
            <span className="block min-w-0 truncate">打开 QQ 搜索上方群号即可申请加入</span>
          </div>
        </div>

        <div className="rounded-xl border border-zinc-200/80 bg-zinc-50 px-3.5 py-2.5 text-xs leading-relaxed text-zinc-600 dark:border-zinc-800 dark:bg-zinc-900/40 dark:text-zinc-400">
          遇到题目错漏、排版异常或功能建议可随时进群反馈；也欢迎与同学们交流马原 / 习概背诵技巧与机考备考心得。
        </div>

        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
          <Button size="sm" onClick={() => void handleCopy()} className="w-full">
            {copied ? (
              <>
                <Check aria-hidden="true" className="size-3.5" />
                <span>已复制群号</span>
              </>
            ) : (
              <>
                <Copy aria-hidden="true" className="size-3.5" />
                <span>一键复制群号</span>
              </>
            )}
          </Button>
          <Button variant="outline" size="sm" onClick={onClose} className="w-full">
            我知道了
          </Button>
        </div>
      </div>
    </Dialog>
  );
};
