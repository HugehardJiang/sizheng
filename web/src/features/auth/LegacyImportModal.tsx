import {
  ArrowRightLeft,
  CloudUpload,
  FileJson,
  KeyRound,
  Loader2,
  LogIn,
  Upload,
  UserPlus,
} from 'lucide-react';
import React, { useRef, useState } from 'react';
import {
  ApiError,
  type LegacyMigrateResponse,
  type LegacySource,
  migrateLegacyByCode,
  migrateLegacyByJson,
} from '../../api';
import {
  Badge,
  Button,
  Dialog,
  FloatingButtonGroup,
  type FloatingButtonItem,
  InlineAlert,
  OtpInput,
  type OtpVerifyResult,
} from '../../components/bui';
import { mergeLegacyNormalizedProgress } from '../../db';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { MockExamRecord, QuestionRecord, SectionNote } from '../../types';
import { useAuth } from './AuthContext';

export interface LegacyImportModalProps {
  open: boolean;
  onClose: () => void;
  defaultSource?: LegacySource;
  onImportSuccess?: (summary: {
    source: LegacySource;
    recordCount: number;
    examCount: number;
    noteCount: number;
  }) => void;
  onPromptAuth?: (mode: 'register' | 'login') => void;
  onSyncAfterImport?: () => void;
}

type ImportTab = 'code' | 'json';
type JsonSourceChoice = 'auto' | LegacySource;

const IMPORT_TABS: FloatingButtonItem[] = [
  { id: 'code', title: '6 位同步码迁入', icon: KeyRound },
  { id: 'json', title: 'JSON 备份导入', icon: FileJson },
];

const SOURCE_LABELS: Record<LegacySource, string> = {
  mayuan: '马原旧站',
  xigai: '习概旧站',
};

function convertNormalizedToLocalInput(
  normalized: LegacyMigrateResponse['normalized'],
): {
  examDate?: string;
  records: Record<string, QuestionRecord>;
  exams: MockExamRecord[];
  notes: Record<string, SectionNote>;
} {
  const recordsMap: Record<string, QuestionRecord> = {};
  const rawRecs = normalized?.records as unknown;
  if (Array.isArray(rawRecs)) {
    for (const r of rawRecs) {
      if (r && typeof r === 'object' && 'questionId' in r) {
        const rec = r as QuestionRecord;
        recordsMap[rec.questionId] = rec;
      }
    }
  } else if (rawRecs && typeof rawRecs === 'object') {
    Object.assign(recordsMap, rawRecs as Record<string, QuestionRecord>);
  }

  const examsList: MockExamRecord[] = [];
  const rawExams = normalized?.exams as unknown;
  if (Array.isArray(rawExams)) {
    for (const item of rawExams) {
      if (!item || typeof item !== 'object') continue;
      if ('payload' in item && item.payload && typeof item.payload === 'object') {
        const ex = item.payload as MockExamRecord;
        examsList.push({
          ...ex,
          id: (item as { examId?: string }).examId || ex.id,
        });
      } else if ('id' in item) {
        examsList.push(item as MockExamRecord);
      }
    }
  }

  const notesMap: Record<string, SectionNote> = {};
  const rawNotes = normalized?.notes as unknown;
  if (Array.isArray(rawNotes)) {
    for (const item of rawNotes) {
      if (!item || typeof item !== 'object') continue;
      const obj = item as { sectionId?: string; note?: SectionNote | null; deleted?: boolean };
      if (!obj.deleted && obj.note && obj.sectionId) {
        notesMap[obj.sectionId] = obj.note;
      }
    }
  } else if (rawNotes && typeof rawNotes === 'object') {
    Object.assign(notesMap, rawNotes as Record<string, SectionNote>);
  }

  return {
    examDate: normalized?.examDate,
    records: recordsMap,
    exams: examsList,
    notes: notesMap,
  };
}

function detectLegacySourceFromBackup(parsed: Record<string, unknown>): LegacySource | null {
  const app = typeof parsed.app === 'string' ? parsed.app.toLowerCase() : '';
  if (app.includes('mayuan')) return 'mayuan';
  if (app.includes('xigai')) return 'xigai';
  if (parsed.courseId === 'mayuan' || parsed.courseId === 'xigai') {
    return parsed.courseId;
  }
  return null;
}

export const LegacyImportModal: React.FC<LegacyImportModalProps> = ({
  open,
  onClose,
  defaultSource = 'mayuan',
  onImportSuccess,
  onPromptAuth,
  onSyncAfterImport,
}) => {
  const { authenticated } = useAuth();
  const [activeTab, setActiveTab] = useState<ImportTab>('code');
  const [codeSource, setCodeSource] = useState<LegacySource>(defaultSource);
  const [jsonSource, setJsonSource] = useState<JsonSourceChoice>('auto');
  const [codeInputKey, setCodeInputKey] = useState(0);
  const [uploadingJson, setUploadingJson] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [summary, setSummary] = useState<{
    source: LegacySource;
    recordCount: number;
    examCount: number;
    noteCount: number;
    mergedToCloud: boolean;
  } | null>(null);

  const fileInputRef = useRef<HTMLInputElement>(null);

  const handleClose = () => {
    setError(null);
    setSummary(null);
    setCodeSource(defaultSource);
    setCodeInputKey((k) => k + 1);
    onClose();
  };

  const applyServerMigrateResult = (res: LegacyMigrateResponse) => {
    const localData = convertNormalizedToLocalInput(res.normalized);
    // Do NOT jump lastSyncSeq forward to res.ackSeq here: another device may have pushed updates
    // between our last cursor and res.ackSeq. Trigger a normal sync right after import instead.
    mergeLegacyNormalizedProgress(res.source, localData, {
      enqueueDirty: authenticated && !res.mergedToCloud,
      preserveCursor: true,
    });
    if (authenticated && res.mergedToCloud) {
      onSyncAfterImport?.();
    }
    const nextSummary = {
      source: res.source,
      recordCount: res.summary.recordCount,
      examCount: res.summary.examCount,
      noteCount: res.summary.noteCount,
      mergedToCloud: res.mergedToCloud,
    };
    setSummary(nextSummary);
    onImportSuccess?.(nextSummary);
  };

  const handleVerifyLegacyCode = async (code: string): Promise<OtpVerifyResult> => {
    setError(null);
    setSummary(null);
    try {
      const res = await migrateLegacyByCode(codeSource, code);
      applyServerMigrateResult(res);
      return { ok: true };
    } catch (err) {
      const message = err instanceof ApiError ? err.message : '拉取旧站数据失败，请检查同步码';
      setError(message);
      return { ok: false, error: message };
    }
  };

  const handleJsonFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setUploadingJson(true);
    setError(null);
    setSummary(null);

    try {
      const rawText = await file.text();
      const parsed = JSON.parse(rawText) as Record<string, unknown>;
      if (!parsed || typeof parsed !== 'object') {
        throw new Error('备份文件格式无效');
      }

      const detected = detectLegacySourceFromBackup(parsed);
      const resolvedSource: LegacySource | undefined =
        jsonSource === 'auto' ? (detected ?? undefined) : jsonSource;

      if (!resolvedSource) {
        throw new Error('无法自动识别旧站科目，请在上方手动选择「马原旧站」或「习概旧站」后重试');
      }

      // If authenticated, push through server so cloud & local merge atomically; fallback to local merge if guest/offline
      if (authenticated) {
        try {
          const res = await migrateLegacyByJson(parsed, resolvedSource);
          applyServerMigrateResult(res);
          return;
        } catch (err) {
          if (err instanceof ApiError && err.status >= 400 && err.status < 500) {
            throw err;
          }
          // Network or 5xx error: fall back to local merge + dirty queue
        }
      }

      const records =
        parsed.records && typeof parsed.records === 'object'
          ? (parsed.records as Record<string, QuestionRecord>)
          : {};
      const exams = Array.isArray(parsed.examHistory)
        ? (parsed.examHistory as MockExamRecord[])
        : [];
      const notes =
        parsed.customNotes && typeof parsed.customNotes === 'object'
          ? (parsed.customNotes as Record<string, SectionNote>)
          : {};
      const examDate = typeof parsed.examDate === 'string' ? parsed.examDate : undefined;

      mergeLegacyNormalizedProgress(
        resolvedSource,
        { examDate, records, exams, notes },
        { enqueueDirty: authenticated },
      );

      const nextSummary = {
        source: resolvedSource,
        recordCount: Object.keys(records).length,
        examCount: exams.length,
        noteCount: Object.keys(notes).length,
        mergedToCloud: false,
      };
      setSummary(nextSummary);
      onImportSuccess?.(nextSummary);
    } catch (err) {
      setError(
        err instanceof ApiError
          ? err.message
          : err instanceof Error
            ? err.message
            : '读取备份文件失败，请确认是旧站导出的 JSON 文件',
      );
    } finally {
      setUploadingJson(false);
    }
  };

  return (
    <Dialog
      open={open}
      onClose={handleClose}
      size="md"
      title={
        <span className="flex items-center gap-2">
          <ArrowRightLeft aria-hidden="true" className="size-4 text-zinc-500" />
          <span>从旧站无损迁入进度</span>
        </span>
      }
      description="支持将原「马原备考通」或「习概备考通」的刷题记录、错题本、模考历史与自定义笔记无缝合并到当前账号。"
      footer={
        summary && !authenticated && onPromptAuth ? (
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <Button variant="ghost" size="sm" onClick={handleClose}>
              暂不登录，仅存本地
            </Button>
            <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center">
              <Button
                variant="outline"
                size="sm"
                onClick={() => {
                  handleClose();
                  onPromptAuth('login');
                }}
                className="gap-1.5"
              >
                <LogIn aria-hidden="true" className="size-3.5" />
                <span>登录已有账号</span>
              </Button>
              <Button
                size="sm"
                onClick={() => {
                  handleClose();
                  onPromptAuth('register');
                }}
                className="gap-1.5"
              >
                <UserPlus aria-hidden="true" className="size-3.5" />
                <span>3 秒注册并同步上云</span>
              </Button>
            </div>
          </div>
        ) : (
          <div className="flex items-center justify-end gap-2">
            <Button variant="outline" size="sm" onClick={handleClose}>
              {summary ? '完成' : '关闭'}
            </Button>
          </div>
        )
      }
    >
      <div className="space-y-4 p-4 sm:p-5">
        <div className="flex justify-center">
          <FloatingButtonGroup
            items={IMPORT_TABS}
            value={activeTab}
            onChange={(id) => {
              setActiveTab(id as ImportTab);
              setError(null);
            }}
            label="选择迁入方式"
            className="w-full"
            tablistClassName="w-full"
            tabClassName="flex-1"
          />
        </div>

        {summary && (
          <div className="space-y-2.5">
            <InlineAlert
              tone="success"
              title={`已成功迁入「${SOURCE_LABELS[summary.source]}」历史进度`}
              description={
                <div className="mt-1 space-y-1">
                  <p className="tabular-nums">
                    合并做题记录 <strong>{summary.recordCount}</strong> 条 · 模考记录{' '}
                    <strong>{summary.examCount}</strong> 场 · 自定义笔记{' '}
                    <strong>{summary.noteCount}</strong> 篇
                  </p>
                  <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {summary.mergedToCloud
                      ? '已同步至云端账号，其他设备刷新即可看到。'
                      : authenticated
                        ? '已合并到本地并加入云同步队列。'
                        : '已合并到当前浏览器本地存储，登录后将自动无损上云。'}
                  </p>
                </div>
              }
            />

            {!authenticated && (
              <div className="rounded-2xl border border-zinc-200 bg-zinc-50/90 p-3.5 dark:border-zinc-800 dark:bg-zinc-900/60">
                <div className="flex items-start gap-2.5">
                  <CloudUpload
                    aria-hidden="true"
                    className="mt-0.5 size-4 shrink-0 text-zinc-700 dark:text-zinc-300"
                  />
                  <div className="space-y-1 text-xs leading-relaxed">
                    <p className="font-semibold text-zinc-950 dark:text-zinc-50">
                      建议立即开启云同步，防止进度丢失
                    </p>
                    <p className="text-zinc-600 dark:text-zinc-400">
                      这 <strong className="tabular-nums">{summary.recordCount}</strong> 条做题记录和{' '}
                      <strong className="tabular-nums">{summary.examCount}</strong> 场模考目前仅保存在当前浏览器。清除缓存、使用无痕窗口或更换设备都会丢失；注册仅需 3 秒，完成后自动无损合并上云并支持多端实时同步。
                    </p>
                    <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                      若你还有另一门科目的旧站记录，也可以先在下方继续迁入，再统一注册上云。
                    </p>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}

        {error && (
          <InlineAlert
            tone="danger"
            description={error}
            onDismiss={() => setError(null)}
            className="p-3"
          />
        )}

        {activeTab === 'code' ? (
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                第一步：选择旧站来源科目
              </div>
              <div className="grid grid-cols-2 gap-2">
                {(['mayuan', 'xigai'] as const).map((src) => {
                  const active = codeSource === src;
                  return (
                    <button
                      key={src}
                      type="button"
                      onClick={() => {
                        setCodeSource(src);
                        setCodeInputKey((k) => k + 1);
                        setError(null);
                      }}
                      className={cn(
                        'flex cursor-pointer items-center justify-between rounded-xl border px-3.5 py-2.5 text-left text-xs font-medium transition-colors',
                        active
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-700',
                        FOCUS_RING,
                      )}
                    >
                      <span>{SOURCE_LABELS[src]}</span>
                      <Badge
                        variant={active ? 'subtle' : 'outline'}
                        size="sm"
                        className={active ? 'bg-white/20 text-white dark:bg-zinc-900/15 dark:text-zinc-900' : ''}
                      >
                        {src === 'mayuan' ? '马原' : '习概'}
                      </Badge>
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="space-y-1.5">
              <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                第二步：输入在「{SOURCE_LABELS[codeSource]}」生成的 6 位跨设备同步码
              </div>
              <OtpInput
                key={`${codeSource}-${codeInputKey}`}
                length={6}
                mode="numeric"
                label={`${SOURCE_LABELS[codeSource]} 6 位同步码`}
                headerLeft={`从${SOURCE_LABELS[codeSource]}直连拉取`}
                idleText="在旧站点击「备份与设置 → 跨设备云同步」生成 6 位码后输入"
                checkingText="正在通过服务端拉取并转换旧站进度…"
                successLabel="已迁入"
                successText="数据已归一化并合并至当前进度"
                defaultErrorText="同步码无效、已过期或旧站上游未配置"
                onVerify={handleVerifyLegacyCode}
              />
            </div>
          </div>
        ) : (
          <div className="space-y-3.5">
            <div className="space-y-1.5">
              <div className="text-xs font-medium text-zinc-700 dark:text-zinc-300">
                旧版备份所属科目
              </div>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { id: 'auto', label: '自动识别' },
                    { id: 'mayuan', label: '马原旧站' },
                    { id: 'xigai', label: '习概旧站' },
                  ] as const
                ).map((item) => {
                  const active = jsonSource === item.id;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => setJsonSource(item.id)}
                      className={cn(
                        'cursor-pointer rounded-xl border px-3 py-2 text-xs font-medium transition-colors',
                        active
                          ? 'border-zinc-900 bg-zinc-900 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                          : 'border-zinc-200 bg-white text-zinc-700 hover:border-zinc-300 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300 dark:hover:border-zinc-700',
                        FOCUS_RING,
                      )}
                    >
                      {item.label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="rounded-2xl border border-dashed border-zinc-300 bg-zinc-50/70 p-6 text-center dark:border-zinc-700 dark:bg-zinc-900/40">
              <FileJson
                aria-hidden="true"
                className="mx-auto size-8 text-zinc-400 dark:text-zinc-500"
              />
              <p className="mt-2 text-xs font-medium text-zinc-800 dark:text-zinc-200">
                选择旧站导出的 JSON 备份文件
              </p>
              <p className="mt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                适用于 GitHub Pages 纯静态版或已保存本地备份的老用户（支持{' '}
                <code className="bui-mono">mayuan-exam-prep</code> /{' '}
                <code className="bui-mono">xigai-exam-prep</code> 格式）
              </p>
              <input
                ref={fileInputRef}
                type="file"
                accept=".json,application/json"
                onChange={handleJsonFileChange}
                className="hidden"
              />
              <Button
                variant="outline"
                size="sm"
                disabled={uploadingJson}
                onClick={() => fileInputRef.current?.click()}
                className="mt-4 gap-1.5"
              >
                {uploadingJson ? (
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                ) : (
                  <Upload aria-hidden="true" className="size-3.5" />
                )}
                <span>{uploadingJson ? '正在导入并合并…' : '选择 JSON 备份文件'}</span>
              </Button>
            </div>
          </div>
        )}
      </div>
    </Dialog>
  );
};
