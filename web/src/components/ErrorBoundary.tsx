import { Component, type ErrorInfo, type ReactNode } from 'react';
import { AlertTriangle, Download, RefreshCw } from 'lucide-react';
import {
  STORAGE_KEYS,
  buildBackupPayload,
  loadCustomNotes,
  loadExamDate,
  loadExamHistory,
  loadRecords,
} from '../utils/storage';
import { BuugooLogo, Button, Card, HoldButton } from './bui';

interface ErrorBoundaryProps {
  children: ReactNode;
}

interface ErrorBoundaryState {
  hasError: boolean;
  errorMessage: string;
}

export class ErrorBoundary extends Component<ErrorBoundaryProps, ErrorBoundaryState> {
  state: ErrorBoundaryState = {
    hasError: false,
    errorMessage: '',
  };

  static getDerivedStateFromError(error: Error): Partial<ErrorBoundaryState> {
    return {
      hasError: true,
      errorMessage: error?.message || '未知运行时异常',
    };
  }

  componentDidCatch(error: Error, info: ErrorInfo): void {
    console.error('[ErrorBoundary]', error, info.componentStack);
  }

  private handleEmergencyExport = () => {
    try {
      const payload = buildBackupPayload({
        examDate: loadExamDate(),
        records: loadRecords(),
        examHistory: loadExamHistory(),
        customNotes: loadCustomNotes(),
      });
      const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `sizheng-emergency-backup-${new Date().toISOString().slice(0, 10)}.json`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error('Emergency backup export failed', err);
    }
  };

  private handleResetAndReload = () => {
    try {
      for (const key of Object.values(STORAGE_KEYS)) {
        localStorage.removeItem(key);
      }
    } catch {
      // ignore
    }
    window.location.reload();
  };

  render(): ReactNode {
    if (!this.state.hasError) {
      return this.props.children;
    }

    return (
      <div className="flex min-h-screen items-center justify-center bg-white px-4 py-10 text-zinc-950 dark:bg-zinc-950 dark:text-zinc-50">
        <Card radius="3xl" className="w-full max-w-lg p-6 sm:p-7">
          <div className="mb-4 flex items-center gap-2 border-b border-zinc-200 pb-3 dark:border-zinc-800">
            <BuugooLogo size={26} />
            <span className="text-sm font-bold tracking-tight text-zinc-950 dark:text-white">
              思政备考通
            </span>
          </div>

          <div className="mb-5 flex items-center gap-3.5">
            <span className="flex size-10 shrink-0 items-center justify-center rounded-xl border border-rose-200 bg-rose-50 text-rose-600 dark:border-rose-500/25 dark:bg-rose-500/10 dark:text-rose-400">
              <AlertTriangle aria-hidden="true" className="size-5" />
            </span>
            <div className="min-w-0">
              <h1 className="text-base font-semibold tracking-tight text-zinc-950 dark:text-zinc-50">
                页面渲染遇到意外中断
              </h1>
              <p className="mt-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                你的本地刷题记录仍然安全，可先导出存档再恢复。
              </p>
            </div>
          </div>

          <details className="mb-5 rounded-xl border border-zinc-200 bg-zinc-50 p-3 text-xs dark:border-zinc-800 dark:bg-zinc-900">
            <summary className="cursor-pointer font-medium text-zinc-700 outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:text-zinc-300">
              查看错误详情
            </summary>
            <pre className="bui-mono mt-2 overflow-x-auto text-[11px] whitespace-pre-wrap text-rose-600 dark:text-rose-400">
              {this.state.errorMessage}
            </pre>
          </details>

          <div className="flex flex-wrap items-center gap-2.5">
            <Button size="sm" onClick={() => window.location.reload()}>
              <RefreshCw aria-hidden="true" className="size-3.5" />
              立即重新加载
            </Button>

            <Button variant="outline" size="sm" onClick={this.handleEmergencyExport}>
              <Download aria-hidden="true" className="size-3.5" />
              紧急导出学习存档
            </Button>

            <HoldButton
              variant="danger"
              holdDuration={1100}
              holdingLabel="继续按住清空…"
              completeLabel="正在重启"
              onHoldComplete={this.handleResetAndReload}
              className="h-8 min-w-0 px-3 text-xs"
            >
              长按清空缓存并重启
            </HoldButton>
          </div>
        </Card>
      </div>
    );
  }
}
