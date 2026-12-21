import { Sparkles } from 'lucide-react';
import React, { useMemo } from 'react';
import {
  CHANGELOG_ENTRIES,
  type ChangelogTag,
  CURRENT_APP_VERSION,
  isChangelogEntryNew,
} from '../data/changelog';
import { cn } from '../lib/utils';
import { Badge, Button, Dialog } from './bui';

interface ChangelogModalProps {
  open: boolean;
  lastSeenVersion: string | null;
  currentVersion?: string;
  onClose: () => void;
}

const TAG_VARIANT: Record<ChangelogTag, 'success' | 'default' | 'warning'> = {
  新增: 'success',
  优化: 'default',
  题库: 'warning',
};

export const ChangelogModal: React.FC<ChangelogModalProps> = ({
  open,
  lastSeenVersion,
  currentVersion = CURRENT_APP_VERSION,
  onClose,
}) => {
  const newCount = useMemo(
    () =>
      CHANGELOG_ENTRIES.filter((entry, idx) =>
        isChangelogEntryNew(entry.version, lastSeenVersion, idx === 0),
      ).length,
    [lastSeenVersion],
  );

  const description =
    lastSeenVersion && newCount > 0
      ? `自上次访问（v${lastSeenVersion}）以来共更新了 ${newCount} 个版本，历史更新均已保留`
      : '累计记录所有面向同学的功能更新与题库勘误';

  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title={
        <span className="flex flex-wrap items-center gap-2">
          <Sparkles aria-hidden="true" className="size-4 text-emerald-600 dark:text-emerald-400" />
          <span>更新日志</span>
          <Badge variant="default" size="sm" className="bui-mono">
            v{currentVersion}
          </Badge>
        </span>
      }
      description={description}
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <span className="text-[11px] text-zinc-500 dark:text-zinc-400">
            随时可点击页脚版本号再次查看
          </span>
          <Button size="sm" onClick={onClose}>
            我知道了
          </Button>
        </div>
      }
    >
      <div className="max-h-[60vh] space-y-3.5 overflow-y-auto p-4 sm:p-5">
        {CHANGELOG_ENTRIES.map((entry, idx) => {
          const isNew = isChangelogEntryNew(entry.version, lastSeenVersion, idx === 0);
          return (
            <section
              key={entry.version}
              className={cn(
                'rounded-2xl border p-4 transition-colors',
                isNew
                  ? 'border-emerald-300/90 bg-emerald-50/40 dark:border-emerald-500/40 dark:bg-emerald-950/20'
                  : 'border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950',
              )}
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="bui-mono text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    v{entry.version}
                  </span>
                  <span className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                    {entry.title}
                  </span>
                  {isNew && (
                    <Badge variant="success" size="sm">
                      新更新
                    </Badge>
                  )}
                </div>
                <span className="bui-mono text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                  {entry.date}
                </span>
              </div>

              <ul className="mt-3 space-y-2">
                {entry.highlights.map((item, hIdx) => (
                  <li
                    key={`${entry.version}-${hIdx}`}
                    className="flex items-start gap-2 text-xs leading-relaxed text-zinc-700 dark:text-zinc-300"
                  >
                    <Badge
                      variant={TAG_VARIANT[item.tag]}
                      size="sm"
                      className="mt-0.5 shrink-0"
                    >
                      {item.tag}
                    </Badge>
                    <span className="min-w-0 flex-1">{item.text}</span>
                  </li>
                ))}
              </ul>
            </section>
          );
        })}
      </div>
    </Dialog>
  );
};
