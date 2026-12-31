import { ArrowRightLeft, Cloud, Compass, Download, FileUp, RotateCcw, Save } from 'lucide-react';
import React, { useId, useState } from 'react';
import { FOCUS_RING } from '../lib/motion';
import { MAX_NOTE_BYTES, utf8ByteLength } from '../db';
import { cn } from '../lib/utils';
import type {
  BackupPayload,
  ChapterMeta,
  MockExamRecord,
  QuestionRecord,
  SectionNote,
} from '../types';
import { parseMarkdownToSectionNote } from '../utils/notesLoader';
import { buildBackupPayload, validateAndParseBackup } from '../utils/storage';
import {
  Badge,
  Button,
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
  Dialog,
  FloatingButtonGroup,
  HoldButton,
  InlineAlert,
  type InlineAlertTone,
  ShareSheetSelect,
  SwitchPill,
  buttonVariants,
} from './bui';

interface BackupModalProps {
  open: boolean;
  initialSectionId: string | null;
  chapters: ChapterMeta[];
  notesMap: Record<string, SectionNote>;
  customNotesMap: Record<string, SectionNote>;
  /** Full multi-course custom notes map used when exporting unified JSON backups. */
  allCustomNotesMap?: Record<string, SectionNote>;
  records: Record<string, QuestionRecord>;
  examHistory: MockExamRecord[];
  examDate: string;
  telemetryEnabled: boolean;
  onToggleTelemetry: () => void;
  onClose: () => void;
  onRestoreBackup: (payload: BackupPayload) => void;
  onSaveCustomSectionNote: (sectionId: string, note: SectionNote) => void;
  onImportNotesJson: (sections: Record<string, SectionNote>) => void;
  onResetCustomNotes: () => void;
  onResetAllProgress: () => void;
  onOpenCloudSync?: () => void;
  onOpenLegacyImport?: () => void;
  onRestartOnboarding?: () => void;
  onNotify: (msg: string) => void;
}

interface StatusMessage {
  tone: InlineAlertTone;
  title: string;
  description?: string;
}

const DEFAULT_NOTE_TEMPLATE = '## 核心考点\n在此输入背诵内容，用 {{关键词}} 标记挖空词。\n';

function sectionNoteToMarkdown(note: SectionNote): string {
  const lines: string[] = [`# ${note.title}`, '', `> 导语：${note.overview}`, ''];
  for (const pt of note.points) {
    lines.push(`## ${pt.heading}`, pt.content, '');
  }
  if (note.mnemonics) {
    for (const m of note.mnemonics) {
      lines.push(`> 口诀：${m}`);
    }
  }
  return lines.join('\n');
}

function getMarkdownForSection(notesMap: Record<string, SectionNote>, sectionId: string): string {
  const note = notesMap[sectionId];
  return note ? sectionNoteToMarkdown(note) : DEFAULT_NOTE_TEMPLATE;
}

const BackupModalContent: React.FC<Omit<BackupModalProps, 'open' | 'onClose'>> = ({
  initialSectionId,
  chapters,
  notesMap,
  customNotesMap,
  allCustomNotesMap,
  records,
  examHistory,
  examDate,
  telemetryEnabled,
  onToggleTelemetry,
  onRestoreBackup,
  onSaveCustomSectionNote,
  onImportNotesJson,
  onResetCustomNotes,
  onResetAllProgress,
  onOpenCloudSync,
  onOpenLegacyImport,
  onRestartOnboarding,
  onNotify,
}) => {
  const firstSecId = chapters[0]?.sections[0]?.id ?? '';
  const initialSec = initialSectionId || firstSecId;
  const telemetrySwitchId = useId();
  const [tab, setTab] = useState<'backup' | 'notes'>(initialSectionId ? 'notes' : 'backup');
  const [selectedSecId, setSelectedSecId] = useState<string>(initialSec);
  const [markdownText, setMarkdownText] = useState<string>(() =>
    getMarkdownForSection(notesMap, initialSec),
  );
  const [statusAlert, setStatusAlert] = useState<StatusMessage | null>(null);

  const allSections = chapters.flatMap((ch) =>
    ch.sections.map((sec) => ({ ...sec, chapterTitle: ch.title })),
  );

  const handleSelectSection = (secId: string) => {
    setSelectedSecId(secId);
    setMarkdownText(getMarkdownForSection(notesMap, secId));
    setStatusAlert(null);
  };

  const exportNotesMap = allCustomNotesMap ?? customNotesMap;

  const handleExportProgress = () => {
    const payload = buildBackupPayload({
      examDate,
      records,
      examHistory,
      customNotes: exportNotesMap,
    });
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `sizheng-backup-${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    setStatusAlert({
      tone: 'success',
      title: '已导出学习进度备份 JSON',
      description: `包含 ${Object.keys(records).length} 题记录、${examHistory.length} 次模考历史与 ${Object.keys(exportNotesMap).length} 节自定义笔记。`,
    });
    onNotify('已导出学习进度备份 JSON');
  };

  const handleImportProgressFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      const payload = validateAndParseBackup(text);
      onRestoreBackup(payload);
      const count = Object.keys(payload.records).length;
      setStatusAlert({
        tone: 'success',
        title: '备份恢复成功',
        description: `已恢复 ${count} 题学习记录与 ${payload.examHistory.length} 条模考记录。`,
      });
      onNotify(`已恢复备份：包含 ${count} 题学习记录`);
    } catch (err) {
      const msg = err instanceof Error ? err.message : '导入失败，请检查 JSON 文件格式';
      setStatusAlert({
        tone: 'danger',
        title: '备份文件校验失败',
        description: msg,
      });
      onNotify(msg);
    }
  };

  const handleImportNotesJsonFile = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      if (file.name.toLowerCase().endsWith('.md')) {
        const secMeta = allSections.find((s) => s.id === selectedSecId);
        const parsed = parseMarkdownToSectionNote(
          text,
          selectedSecId,
          secMeta?.title ?? selectedSecId,
        );
        const byteLen = utf8ByteLength(JSON.stringify(parsed));
        if (byteLen > MAX_NOTE_BYTES) {
          throw new Error(
            `Markdown 笔记序列化后约 ${(byteLen / 1024).toFixed(1)} KiB，超过 128 KiB 云同步上限`,
          );
        }
        onSaveCustomSectionNote(selectedSecId, parsed);
        setMarkdownText(text);
        const msg = `已导入本节 Markdown 笔记：${secMeta?.title ?? selectedSecId}`;
        setStatusAlert({ tone: 'success', title: msg });
        onNotify(msg);
      } else {
        const json = JSON.parse(text) as { sections?: Record<string, SectionNote> };
        if (!json.sections || typeof json.sections !== 'object') {
          throw new Error('JSON 缺少 sections 字段');
        }
        const oversizedSections = Object.entries(json.sections)
          .filter(([, note]) => utf8ByteLength(JSON.stringify(note)) > MAX_NOTE_BYTES)
          .map(([sid]) => sid);
        if (oversizedSections.length > 0) {
          throw new Error(
            `以下 ${oversizedSections.length} 个小节笔记超过 128 KiB 云同步上限（${oversizedSections.slice(0, 3).join('、')}），请精简后再导入`,
          );
        }
        onImportNotesJson(json.sections);
        if (json.sections[selectedSecId]) {
          setMarkdownText(sectionNoteToMarkdown(json.sections[selectedSecId]));
        }
        const msg = `已导入 ${Object.keys(json.sections).length} 个小节的知识点笔记`;
        setStatusAlert({ tone: 'success', title: msg });
        onNotify(msg);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '笔记导入失败';
      setStatusAlert({
        tone: 'danger',
        title: '知识点导入失败',
        description: msg,
      });
      onNotify(msg);
    }
  };

  const handleSaveMarkdown = () => {
    const secMeta = allSections.find((s) => s.id === selectedSecId);
    const parsed = parseMarkdownToSectionNote(
      markdownText,
      selectedSecId,
      secMeta?.title ?? selectedSecId,
    );
    const byteLen = utf8ByteLength(JSON.stringify(parsed));
    if (byteLen > MAX_NOTE_BYTES) {
      const kb = (byteLen / 1024).toFixed(1);
      setStatusAlert({
        tone: 'danger',
        title: '笔记体积超过云同步上限（128 KiB）',
        description: `当前小节序列化后约 ${kb} KiB，请拆分或精简后再保存，以免无法同步至云端。`,
      });
      onNotify(`保存失败：单节笔记 ${kb} KiB 超过 128 KiB 上限`);
      return;
    }
    onSaveCustomSectionNote(selectedSecId, parsed);
    setStatusAlert({
      tone: 'success',
      title: '本节背诵笔记已保存',
      description: `${secMeta?.chapterTitle ?? ''} · ${secMeta?.title ?? selectedSecId}`,
    });
    onNotify('本节背诵笔记已保存！');
  };

  const tabItems = [
    { id: 'backup', title: '进度备份与同步' },
    { id: 'notes', title: '知识点编辑' },
  ];

  return (
    <div className="space-y-3.5 p-3.5 sm:space-y-4 sm:p-5">
      <FloatingButtonGroup
        items={tabItems}
        value={tab}
        onChange={(id) => {
          setTab(id as 'backup' | 'notes');
          setStatusAlert(null);
        }}
        label="备份与笔记切换"
      />

      {statusAlert && (
        <InlineAlert
          tone={statusAlert.tone}
          title={statusAlert.title}
          description={statusAlert.description}
          onDismiss={() => setStatusAlert(null)}
        />
      )}

      {tab === 'backup' ? (
        <div className="space-y-4">
          {onOpenCloudSync && (
            <Card radius="2xl" surface="subtle">
              <CardContent className="flex flex-col items-stretch gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-5">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      跨设备临时快传
                    </span>
                    <Badge variant="outline" size="sm">
                      60 秒阅后即焚
                    </Badge>
                  </div>
                  <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    用 6 位随机同步码在手机 / 平板 / 电脑间免登录互传进度，接收成功或 1
                    分钟到期后云端永久删除。
                  </p>
                </div>
                <Button
                  size="sm"
                  onClick={onOpenCloudSync}
                  className="w-full shrink-0 gap-1.5 sm:w-auto"
                >
                  <Cloud aria-hidden="true" className="size-3.5" />
                  <span>打开 6 位码快传</span>
                </Button>
              </CardContent>
            </Card>
          )}

          {onOpenLegacyImport && (
            <Card radius="2xl" surface="subtle">
              <CardContent className="flex flex-col items-stretch gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-5">
                <div className="min-w-0 space-y-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                      从旧版马原 / 习概站点迁入
                    </span>
                    <Badge variant="outline" size="sm">
                      无损合并
                    </Badge>
                  </div>
                  <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    支持输入旧站 6 位同步码一键拉取，或导入旧版马原 / 习概 JSON 备份文件。
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onOpenLegacyImport}
                  className="w-full shrink-0 gap-1.5 sm:w-auto"
                >
                  <ArrowRightLeft aria-hidden="true" className="size-3.5" />
                  <span>导入旧站数据</span>
                </Button>
              </CardContent>
            </Card>
          )}

          {/* JSON Export / Import Card */}
          <Card radius="2xl" surface="subtle">
            <CardHeader className="p-3.5 pb-2.5 sm:p-5 sm:pb-3">
              <CardTitle className="text-sm">导出 / 导入学习进度 JSON</CardTitle>
              <CardDescription className="text-xs leading-relaxed">
                包含刷题记录、错题本、艾宾浩斯复习计划、收藏与模考历史。建议定期导出备份以防清理浏览器缓存丢失数据。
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
                    {Object.keys(exportNotesMap).length}
                  </div>
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">自定义笔记</div>
                </div>
              </div>

              <div className="grid grid-cols-1 gap-2 sm:flex sm:flex-wrap sm:items-center sm:gap-2.5">
                <Button size="sm" onClick={handleExportProgress} className="w-full sm:w-auto">
                  <Download aria-hidden="true" className="size-3.5" />
                  <span>导出完整进度备份 (.json)</span>
                </Button>

                <label
                  className={cn(
                    buttonVariants({ variant: 'outline', size: 'sm' }),
                    'w-full cursor-pointer focus-within:ring-2 focus-within:ring-zinc-400 focus-within:ring-offset-2 focus-within:ring-offset-white sm:w-auto dark:focus-within:ring-zinc-500 dark:focus-within:ring-offset-zinc-950',
                  )}
                >
                  <FileUp aria-hidden="true" className="size-3.5" />
                  <span>导入并恢复备份 (.json)</span>
                  <input
                    type="file"
                    accept=".json,application/json"
                    onChange={handleImportProgressFile}
                    className="sr-only"
                  />
                </label>
              </div>
            </CardContent>
          </Card>

          {/* Anonymous Telemetry Preference Card */}
          <Card radius="2xl" surface="subtle">
            <CardContent className="flex items-start justify-between gap-3.5 p-3.5 sm:items-center sm:p-5">
              <div className="min-w-0 space-y-1">
                <label
                  htmlFor={telemetrySwitchId}
                  className="block cursor-pointer text-sm font-semibold text-zinc-950 dark:text-zinc-50"
                >
                  匿名答题遥测与全站统计
                </label>
                <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                  仅匿名汇总内置题目首答正误与耗时用于计算全站正确率与易错选项，不包含任何个人身份信息。
                </p>
              </div>
              <div className="mt-0.5 shrink-0 sm:mt-0">
                <SwitchPill
                  id={telemetrySwitchId}
                  checked={telemetryEnabled}
                  onCheckedChange={() => onToggleTelemetry()}
                />
              </div>
            </CardContent>
          </Card>

          {/* Onboarding Replay Card */}
          {onRestartOnboarding && (
            <Card radius="2xl" surface="subtle">
              <CardContent className="flex flex-col items-stretch gap-3 p-3.5 sm:flex-row sm:items-center sm:justify-between sm:p-5">
                <div className="min-w-0 space-y-1">
                  <div className="text-sm font-semibold text-zinc-950 dark:text-zinc-50">
                    新手指引教程
                  </div>
                  <p className="text-xs leading-relaxed text-zinc-500 dark:text-zinc-400">
                    重温「挖空背诵 → 章节刷题 → 模考诊断 → 错题本」完整使用路线与手机端操作技巧。
                  </p>
                </div>
                <Button
                  variant="outline"
                  size="sm"
                  onClick={onRestartOnboarding}
                  className="w-full shrink-0 gap-1.5 sm:w-auto"
                >
                  <Compass aria-hidden="true" className="size-3.5" />
                  <span>再次开始新手教程</span>
                </Button>
              </CardContent>
            </Card>
          )}

          {/* Full Local Data Reset Card */}
          <Card
            radius="2xl"
            className="border-rose-200 bg-rose-50/40 dark:border-rose-500/25 dark:bg-rose-500/5"
          >
            <CardHeader className="p-3.5 pb-2.5 sm:p-5 sm:pb-3">
              <CardTitle className="text-sm text-rose-700 dark:text-rose-300">
                清空本地学习数据
              </CardTitle>
              <CardDescription className="text-xs text-rose-600/85 dark:text-rose-300/80">
                将重置全部做题进度、错题本与模考记录（不会删除内置题库和知识点）。此操作不可撤销。
              </CardDescription>
            </CardHeader>

            <CardContent className="px-3.5 pb-3.5 pt-0 sm:px-5 sm:pb-5">
              <HoldButton
                variant="danger"
                holdDuration={1200}
                holdingLabel="继续按住清空全部数据…"
                completeLabel="已清空全部进度"
                onHoldComplete={() => {
                  onResetAllProgress();
                  setStatusAlert({
                    tone: 'warning',
                    title: '已清空全部学习进度',
                    description: '做题记录、错题本与模考历史已重置为空。',
                  });
                  onNotify('已清空全部学习进度');
                }}
                className="h-9 w-full text-xs sm:w-auto"
              >
                长按重置全部学习记录
              </HoldButton>
            </CardContent>
          </Card>
        </div>
      ) : (
        <div className="space-y-4">
          <div className="flex flex-col items-stretch gap-2 sm:flex-row sm:items-center sm:justify-between">
            <ShareSheetSelect
              title="选择要编辑的小节"
              ariaLabel="选择要编辑的小节"
              value={selectedSecId}
              onChange={(id) => handleSelectSection(id)}
              options={allSections.map((s) => ({
                id: s.id,
                title: s.title,
                subtitle: s.chapterTitle,
                monogram: s.chapterTitle.slice(0, 1),
              }))}
              className="w-full sm:w-72"
              footerNote={`共 ${allSections.length} 个小节`}
            />

            <div className="grid grid-cols-2 gap-2 sm:flex sm:items-center">
              <label
                className={cn(
                  buttonVariants({ variant: 'outline', size: 'sm' }),
                  'w-full cursor-pointer focus-within:ring-2 focus-within:ring-zinc-400 focus-within:ring-offset-2 focus-within:ring-offset-white sm:w-auto dark:focus-within:ring-zinc-500 dark:focus-within:ring-offset-zinc-950',
                )}
              >
                <FileUp aria-hidden="true" className="size-3.5" />
                <span>导入 .md / .json</span>
                <input
                  type="file"
                  accept=".md,.markdown,.json"
                  onChange={handleImportNotesJsonFile}
                  className="sr-only"
                />
              </label>

              <Button
                variant="outline"
                size="sm"
                className="w-full sm:w-auto"
                onClick={() => {
                  onResetCustomNotes();
                  setStatusAlert({
                    tone: 'info',
                    title: '已恢复全部内置背诵知识点',
                  });
                  onNotify('已恢复全部内置背诵知识点');
                }}
              >
                <RotateCcw aria-hidden="true" className="size-3.5" />
                <span>恢复默认</span>
              </Button>
            </div>
          </div>

          <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
            语法说明：用{' '}
            <code className="bui-mono rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
              ## 标题
            </code>{' '}
            分条，用{' '}
            <code className="bui-mono rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
              {'{{关键词}}'}
            </code>{' '}
            或{' '}
            <code className="bui-mono rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-800 dark:bg-zinc-900 dark:text-zinc-200">
              ==关键词==
            </code>{' '}
            标记挖空词。
          </div>

          <textarea
            aria-label="背诵知识点 Markdown 内容"
            value={markdownText}
            onChange={(e) => setMarkdownText(e.target.value)}
            rows={12}
            className={cn(
              'bui-mono w-full rounded-xl border border-zinc-200 bg-zinc-50 p-3.5 text-xs leading-relaxed text-zinc-900 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-100',
              FOCUS_RING,
            )}
          />

          <div className="flex justify-end">
            <Button size="sm" onClick={handleSaveMarkdown} className="w-full sm:w-auto">
              <Save aria-hidden="true" className="size-3.5" />
              <span>保存本节笔记</span>
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

export const BackupModal: React.FC<BackupModalProps> = ({ open, onClose, ...rest }) => {
  return (
    <Dialog
      open={open}
      onClose={onClose}
      size="lg"
      title="数据备份与知识点管理"
      description="学习进度与自定义笔记默认保存在当前设备本地"
      headerExtra={
        <Badge variant="outline" size="sm" className="bui-mono">
          v{__APP_VERSION__}
        </Badge>
      }
    >
      {open && <BackupModalContent {...rest} />}
    </Dialog>
  );
};
