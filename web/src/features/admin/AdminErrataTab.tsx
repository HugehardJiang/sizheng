import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  EyeOff,
  Loader2,
  RefreshCw,
  Sparkles,
  Wrench,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useState } from 'react';
import {
  type AdminPatchItemDTO,
  type AdminReportGroupDTO,
  ApiError,
  fetchAdminPatches,
  fetchAdminReports,
  publishAdminPatch,
  resolveAdminReport,
  revokeAdminPatch,
  type QuestionPatchFields,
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
import type { CourseId, Question } from '../../types';
import { ERRATA_CATEGORY_LABELS } from '../errata/constants';
import { buildErrataAnalysisPrompt, copyTextToClipboard } from './errataPrompt';

export interface AdminErrataTabProps {
  getQuestionById?: (courseId: CourseId, questionId: string) => Question | undefined;
  onPatchesChanged?: (courseId: CourseId) => void | Promise<void>;
}

const INPUT_CLASS = cn(
  'w-full rounded-lg border border-zinc-200 bg-white px-2.5 py-1.5 text-xs text-zinc-950 placeholder:text-zinc-400',
  'dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-50 dark:placeholder:text-zinc-500',
  FOCUS_RING,
);

const COURSE_LABELS: Record<string, string> = {
  mayuan: '马原',
  xigai: '习概',
};

interface PatchDraft {
  stem: string;
  options: Array<{ key: string; text: string }>;
  answerInput: string;
  explanation: string;
  answerNote: string;
  sectionId: string;
  hidden: boolean;
  adminReply: string;
}

function buildInitialDraft(group: AdminReportGroupDTO, base?: Question): PatchDraft {
  const active = group.activePatch;
  const options =
    active?.options && active.options.length > 0
      ? active.options.map((o) => ({ ...o }))
      : base?.options
        ? base.options.map((o) => ({ ...o }))
        : [];
  const answerArr = active?.answer ?? base?.answer ?? [];
  const answerInput =
    answerArr.length > 0 ? answerArr.join('') : (group.consensusAnswer ?? '');

  return {
    stem: active?.stem ?? base?.stem ?? '',
    options,
    answerInput,
    explanation: active?.explanation ?? base?.explanation ?? '',
    answerNote: active?.answerNote ?? base?.answerNote ?? '',
    sectionId: active?.sectionId ?? base?.sectionId ?? '',
    hidden: Boolean(active?.hidden),
    adminReply: '',
  };
}

function parseAnswerKeys(raw: string, questionType?: Question['type']): string[] {
  const cleaned = raw.trim().toUpperCase();
  if (!cleaned) return [];
  if (cleaned === '对' || cleaned === 'T' || cleaned === 'TRUE') return ['T'];
  if (cleaned === '错' || cleaned === 'F' || cleaned === 'FALSE') return ['F'];
  if (questionType === 'judge') {
    return cleaned.startsWith('T') ? ['T'] : cleaned.startsWith('F') ? ['F'] : [cleaned];
  }
  const letters = cleaned.replace(/[^A-Z]/g, '').split('');
  return Array.from(new Set(letters)).sort();
}

export const AdminErrataTab: React.FC<AdminErrataTabProps> = ({
  getQuestionById,
  onPatchesChanged,
}) => {
  const [subView, setSubView] = useState<'reports' | 'patches'>('reports');
  const [courseFilter, setCourseFilter] = useState<string>('');
  const [statusFilter, setStatusFilter] = useState<'open' | 'all'>('open');

  const [groups, setGroups] = useState<AdminReportGroupDTO[]>([]);
  const [patches, setPatches] = useState<AdminPatchItemDTO[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [reloadNonce, setReloadNonce] = useState(0);

  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, PatchDraft>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [copiedPromptKey, setCopiedPromptKey] = useState<string | null>(null);
  const [previewPromptKey, setPreviewPromptKey] = useState<string | null>(null);

  const handleCopyAIPrompt = async (group: AdminReportGroupDTO) => {
    const key = `${group.courseId}::${group.questionId}`;
    const base = getQuestionById?.(group.courseId, group.questionId);
    const promptText = buildErrataAnalysisPrompt(group, base);
    const ok = await copyTextToClipboard(promptText);
    if (ok) {
      setCopiedPromptKey(key);
      setError(null);
      setNotice(`已复制 ${group.questionId} 的 AI 考证 Prompt，可直接粘贴给任意 AI 联网核查。`);
      window.setTimeout(() => {
        setCopiedPromptKey((cur) => (cur === key ? null : cur));
      }, 2500);
    } else {
      setExpandedKey(key);
      setPreviewPromptKey(key);
      setError('当前浏览器限制了自动剪贴板写入，已为你展开 Prompt 预览框，请手动全选复制。');
    }
  };

  const triggerReload = useCallback(() => {
    setLoading(true);
    setError(null);
    setReloadNonce((n) => n + 1);
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    if (subView === 'reports') {
      fetchAdminReports({
        status: statusFilter,
        course: courseFilter || undefined,
        signal: controller.signal,
      })
        .then((res) => {
          if (!controller.signal.aborted) {
            const sorted = [...(res.groups ?? [])].sort(
              (a, b) => b.openCount - a.openCount || b.latestAt - a.latestAt,
            );
            setGroups(sorted);
            setError(null);
          }
        })
        .catch((err) => {
          if (!controller.signal.aborted) {
            setError(err instanceof ApiError ? err.message : '加载纠错数据失败');
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    } else {
      fetchAdminPatches(courseFilter || undefined, controller.signal)
        .then((res) => {
          if (!controller.signal.aborted) {
            setPatches(res.patches ?? []);
            setError(null);
          }
        })
        .catch((err) => {
          if (!controller.signal.aborted) {
            setError(err instanceof ApiError ? err.message : '加载热补丁失败');
          }
        })
        .finally(() => {
          if (!controller.signal.aborted) setLoading(false);
        });
    }
    return () => controller.abort();
  }, [subView, statusFilter, courseFilter, reloadNonce]);

  const toggleExpand = (group: AdminReportGroupDTO) => {
    const key = `${group.courseId}::${group.questionId}`;
    if (expandedKey === key) {
      setExpandedKey(null);
      return;
    }
    setExpandedKey(key);
    setDrafts((prev) => {
      if (prev[key]) return prev;
      const base = getQuestionById?.(group.courseId, group.questionId);
      return { ...prev, [key]: buildInitialDraft(group, base) };
    });
  };

  const updateDraft = (key: string, patch: Partial<PatchDraft>) => {
    setDrafts((prev) => {
      const cur = prev[key];
      if (!cur) return prev;
      return { ...prev, [key]: { ...cur, ...patch } };
    });
  };

  const handlePublishPatch = async (group: AdminReportGroupDTO) => {
    const key = `${group.courseId}::${group.questionId}`;
    const draft = drafts[key];
    if (!draft) return;

    const base = getQuestionById?.(group.courseId, group.questionId);
    const fields: QuestionPatchFields = {};

    if (draft.hidden) {
      fields.hidden = true;
    } else {
      fields.hidden = false;
      if (draft.stem.trim() && draft.stem.trim() !== base?.stem) {
        fields.stem = draft.stem.trim();
      }
      if (draft.options.length > 0) {
        const changed =
          !base ||
          draft.options.length !== base.options.length ||
          draft.options.some(
            (o, idx) => o.key !== base.options[idx]?.key || o.text !== base.options[idx]?.text,
          );
        if (changed) {
          fields.options = draft.options.map((o) => ({ key: o.key.trim(), text: o.text.trim() }));
        }
      }
      const parsedAns = parseAnswerKeys(draft.answerInput, base?.type);
      if (parsedAns.length > 0) {
        const prevAnsStr = (base?.answer ?? []).join('');
        if (parsedAns.join('') !== prevAnsStr || !base) {
          fields.answer = parsedAns;
          fields.answerStr =
            base?.type === 'judge'
              ? parsedAns[0] === 'T'
                ? '对'
                : parsedAns[0] === 'F'
                  ? '错'
                  : parsedAns.join('')
              : parsedAns.join('');
        }
      }
      if (draft.explanation.trim() !== (base?.explanation ?? '').trim()) {
        fields.explanation = draft.explanation.trim();
      }
      if (draft.answerNote.trim() !== (base?.answerNote ?? '').trim()) {
        fields.answerNote = draft.answerNote.trim();
      }
      if (draft.sectionId.trim() && draft.sectionId.trim() !== base?.sectionId) {
        fields.sectionId = draft.sectionId.trim();
      }
    }

    if (Object.keys(fields).length === 0 || (Object.keys(fields).length === 1 && fields.hidden === false && !group.activePatch?.hidden)) {
      setError('请至少修改一项题干、选项、答案、解析或下架状态后再发布补丁');
      return;
    }

    setSavingKey(key);
    setError(null);
    setNotice(null);

    try {
      const firstOpenReport = group.reports.find((r) => r.status === 'open');
      const res = await publishAdminPatch({
        courseId: group.courseId,
        questionId: group.questionId,
        fields,
        sourceReportId: firstOpenReport?.id,
        resolveOpenReports: true,
        adminReply: draft.adminReply.trim() || '已采纳并全网热更',
      });
      setNotice(`已发布热补丁 v${res.patchVersion}（${group.questionId}），全网即时生效。`);
      setExpandedKey(null);
      await Promise.resolve(onPatchesChanged?.(group.courseId));
      triggerReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '发布热补丁失败');
    } finally {
      setSavingKey(null);
    }
  };

  const handleRejectGroup = async (group: AdminReportGroupDTO) => {
    const key = `${group.courseId}::${group.questionId}`;
    const openReports = group.reports.filter((r) => r.status === 'open');
    if (openReports.length === 0) return;

    setSavingKey(key);
    setError(null);
    setNotice(null);
    const reply = drafts[key]?.adminReply?.trim() || '经核实原题与参考答案无误，暂不修改';

    try {
      for (const rep of openReports) {
        await resolveAdminReport(rep.id, {
          status: 'rejected',
          adminReply: reply,
        });
      }
      setNotice(`已驳回 ${group.questionId} 的 ${openReports.length} 条待处理纠错。`);
      setExpandedKey(null);
      triggerReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '驳回操作失败');
    } finally {
      setSavingKey(null);
    }
  };

  const handleRevokePatch = async (patchItem: AdminPatchItemDTO) => {
    setError(null);
    setNotice(null);
    try {
      await revokeAdminPatch(patchItem.questionId);
      setNotice(`已撤销 ${patchItem.questionId} 的热补丁，恢复为基础题库内容。`);
      await Promise.resolve(onPatchesChanged?.(patchItem.courseId));
      triggerReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '撤销补丁失败');
    }
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-full border border-zinc-200 bg-zinc-50 p-0.5 dark:border-zinc-800 dark:bg-zinc-900">
            <button
              type="button"
              onClick={() => setSubView('reports')}
              className={cn(
                'cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors',
                subView === 'reports'
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
              )}
            >
              纠错工单
            </button>
            <button
              type="button"
              onClick={() => setSubView('patches')}
              className={cn(
                'cursor-pointer rounded-full px-3 py-1 text-xs font-medium transition-colors',
                subView === 'patches'
                  ? 'bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-950'
                  : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
              )}
            >
              已生效热补丁
            </button>
          </div>

          <select
            aria-label="按科目筛选"
            value={courseFilter}
            onChange={(e) => setCourseFilter(e.target.value)}
            className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
          >
            <option value="">全部科目</option>
            <option value="mayuan">马原</option>
            <option value="xigai">习概</option>
          </select>

          {subView === 'reports' && (
            <select
              aria-label="按工单状态筛选"
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value as 'open' | 'all')}
              className="h-8 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-800 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-200"
            >
              <option value="open">仅看未处理</option>
              <option value="all">全部记录</option>
            </select>
          )}
        </div>

        <Button
          variant="outline"
          size="xs"
          onClick={triggerReload}
          disabled={loading}
          className="gap-1.5"
        >
          <RefreshCw aria-hidden="true" className={cn('size-3', loading && 'animate-spin')} />
          <span>刷新</span>
        </Button>
      </div>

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

      {loading && (subView === 'reports' ? groups.length === 0 : patches.length === 0) ? (
        <div className="flex items-center justify-center gap-2 py-12 text-xs text-zinc-500">
          <Loader2 aria-hidden="true" className="size-4 animate-spin" />
          <span>加载中…</span>
        </div>
      ) : subView === 'reports' ? (
        groups.length === 0 ? (
          <EmptyState
            icon={CheckCircle2}
            title="暂无待处理错题反馈"
            description="所有提交的题目纠错均已处理完毕。"
          />
        ) : (
          <div className="space-y-2.5">
            {groups.map((group) => {
              const key = `${group.courseId}::${group.questionId}`;
              const isExpanded = expandedKey === key;
              const baseQ = getQuestionById?.(group.courseId, group.questionId);
              const draft = drafts[key];
              const isSaving = savingKey === key;

              return (
                <div
                  key={key}
                  className="overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950"
                >
                  <div className="flex w-full items-start justify-between gap-2 p-3.5 transition-colors hover:bg-zinc-50 dark:hover:bg-zinc-900/60">
                    <button
                      type="button"
                      aria-expanded={isExpanded}
                      onClick={() => toggleExpand(group)}
                      className={cn(
                        'min-w-0 flex-1 cursor-pointer space-y-1 text-left',
                        FOCUS_RING,
                      )}
                    >
                      <div className="flex flex-wrap items-center gap-1.5">
                        <Badge variant="outline" size="sm">
                          {COURSE_LABELS[group.courseId] ?? group.courseId}
                        </Badge>
                        <span className="bui-mono text-xs font-medium text-zinc-900 dark:text-zinc-100">
                          {group.questionId}
                        </span>
                        {group.openCount > 0 && (
                          <Badge variant={group.openCount >= 3 ? 'danger' : 'warning'} size="sm">
                            {group.openCount} 人待核实
                          </Badge>
                        )}
                        {group.netWeightedScore !== undefined && group.netWeightedScore !== 0 && (
                          <Badge
                            variant={group.netWeightedScore > 0 ? 'success' : 'danger'}
                            size="sm"
                          >
                            社区净分 {group.netWeightedScore > 0 ? `+${group.netWeightedScore}` : group.netWeightedScore}
                          </Badge>
                        )}
                        {group.consensusAnswer && (
                          <Badge variant="subtle" size="sm">
                            共识建议答案：{group.consensusAnswer}
                          </Badge>
                        )}
                        {group.activePatch && (
                          <Badge variant="success" size="sm">
                            已有热补丁
                          </Badge>
                        )}
                      </div>
                      <p className="line-clamp-2 text-xs text-zinc-600 dark:text-zinc-400">
                        {baseQ?.stem ?? group.reports[0]?.detail ?? '（点击展开编辑热补丁）'}
                      </p>
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5 pt-0.5">
                      <Button
                        variant="outline"
                        size="xs"
                        onClick={() => void handleCopyAIPrompt(group)}
                        className={cn(
                          'gap-1',
                          copiedPromptKey === key &&
                            'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300',
                        )}
                      >
                        {copiedPromptKey === key ? (
                          <Check aria-hidden="true" className="size-3" />
                        ) : (
                          <Sparkles aria-hidden="true" className="size-3" />
                        )}
                        <span className="hidden sm:inline">
                          {copiedPromptKey === key ? '已复制' : 'AI 核查 Prompt'}
                        </span>
                      </Button>
                      <button
                        type="button"
                        aria-label={isExpanded ? '收起工单' : '展开工单'}
                        onClick={() => toggleExpand(group)}
                        className={cn(
                          'inline-flex size-7 cursor-pointer items-center justify-center rounded-lg text-zinc-400 hover:bg-zinc-100 hover:text-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-200',
                          FOCUS_RING,
                        )}
                      >
                        {isExpanded ? (
                          <ChevronUp aria-hidden="true" className="size-4" />
                        ) : (
                          <ChevronDown aria-hidden="true" className="size-4" />
                        )}
                      </button>
                    </div>
                  </div>

                  {isExpanded && draft && (
                    <div className="space-y-4 border-t border-zinc-200 bg-zinc-50/50 p-4 dark:border-zinc-800 dark:bg-zinc-900/30">
                      {/* Reporter submissions */}
                      <div className="space-y-1.5">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                            同学反馈明细 ({group.reports.length})
                          </div>
                          <div className="flex items-center gap-1.5">
                            <Button
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                setPreviewPromptKey((cur) => (cur === key ? null : key))
                              }
                            >
                              {previewPromptKey === key ? '收起 Prompt' : '预览 Prompt'}
                            </Button>
                            <Button
                              variant="outline"
                              size="xs"
                              onClick={() => void handleCopyAIPrompt(group)}
                              className={cn(
                                'gap-1',
                                copiedPromptKey === key &&
                                  'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-500/40 dark:bg-emerald-500/10 dark:text-emerald-300',
                              )}
                            >
                              {copiedPromptKey === key ? (
                                <Check aria-hidden="true" className="size-3" />
                              ) : (
                                <Sparkles aria-hidden="true" className="size-3" />
                              )}
                              <span>
                                {copiedPromptKey === key ? '已复制 Prompt' : '一键复制 AI 考证 Prompt'}
                              </span>
                            </Button>
                          </div>
                        </div>

                        {previewPromptKey === key && (
                          <textarea
                            readOnly
                            rows={10}
                            value={buildErrataAnalysisPrompt(group, baseQ)}
                            onFocus={(e) => e.currentTarget.select()}
                            className={cn(
                              INPUT_CLASS,
                              'bui-mono bg-zinc-50 text-[11px] leading-relaxed dark:bg-zinc-900/80',
                            )}
                          />
                        )}
                        <div className="max-h-40 space-y-1.5 overflow-y-auto pr-1">
                          {group.reports.map((rep) => (
                            <div
                              key={rep.id}
                              className="rounded-xl border border-zinc-200/80 bg-white px-3 py-2 text-xs dark:border-zinc-800 dark:bg-zinc-950"
                            >
                              <div className="flex flex-wrap items-center justify-between gap-1.5">
                                <div className="flex items-center gap-1.5">
                                  <span className="font-medium text-zinc-900 dark:text-zinc-100">
                                    {rep.displayName || rep.username || `用户 #${rep.userId}`}
                                  </span>
                                  <Badge variant="outline" size="sm">
                                    {ERRATA_CATEGORY_LABELS[rep.category] ?? rep.category}
                                  </Badge>
                                  {rep.suggestedAnswer && (
                                    <Badge variant="warning" size="sm">
                                      建议 {rep.suggestedAnswer}
                                    </Badge>
                                  )}
                                  {((rep.agreeCount ?? 0) > 0 || (rep.disagreeCount ?? 0) > 0) && (
                                    <span className="text-[11px] text-zinc-500 tabular-nums dark:text-zinc-400">
                                      赞成 {rep.agreeCount ?? 0} / 反对 {rep.disagreeCount ?? 0}
                                      {rep.weightedScore !== undefined
                                        ? `（净 ${rep.weightedScore > 0 ? `+${rep.weightedScore}` : rep.weightedScore}）`
                                        : ''}
                                    </span>
                                  )}
                                </div>
                                <Badge
                                  variant={
                                    rep.status === 'resolved_patched'
                                      ? 'success'
                                      : rep.status === 'open'
                                        ? 'warning'
                                        : 'subtle'
                                  }
                                  size="sm"
                                >
                                  {rep.status}
                                </Badge>
                              </div>
                              <p className="mt-1 whitespace-pre-wrap text-zinc-600 dark:text-zinc-300">
                                {rep.detail}
                              </p>
                            </div>
                          ))}
                        </div>
                      </div>

                      {/* Patch editor */}
                      <div className="space-y-3 rounded-xl border border-zinc-200 bg-white p-3.5 dark:border-zinc-800 dark:bg-zinc-950">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-1.5 text-xs font-semibold text-zinc-900 dark:text-zinc-100">
                            <Wrench aria-hidden="true" className="size-3.5 text-zinc-500" />
                            <span>热补丁编辑器</span>
                          </div>
                          <SwitchPill
                            size="sm"
                            checked={draft.hidden}
                            onCheckedChange={(checked) => updateDraft(key, { hidden: checked })}
                            label="软下架此废题"
                          />
                        </div>

                        {!draft.hidden && (
                          <>
                            <div className="space-y-1">
                              <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                                题干 (stem)
                              </label>
                              <textarea
                                rows={2}
                                value={draft.stem}
                                onChange={(e) => updateDraft(key, { stem: e.target.value })}
                                placeholder="留空表示不修改题干"
                                className={INPUT_CLASS}
                              />
                            </div>

                            {draft.options.length > 0 && (
                              <div className="space-y-1.5">
                                <div className="text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                                  选项 (options)
                                </div>
                                <div className="space-y-1.5">
                                  {draft.options.map((opt, idx) => (
                                    <div key={opt.key} className="flex items-center gap-2">
                                      <span className="bui-mono w-6 shrink-0 text-center text-xs font-semibold text-zinc-600 dark:text-zinc-400">
                                        {opt.key}
                                      </span>
                                      <input
                                        type="text"
                                        value={opt.text}
                                        onChange={(e) => {
                                          const nextOpts = draft.options.map((o, i) =>
                                            i === idx ? { ...o, text: e.target.value } : o,
                                          );
                                          updateDraft(key, { options: nextOpts });
                                        }}
                                        className={INPUT_CLASS}
                                      />
                                    </div>
                                  ))}
                                </div>
                              </div>
                            )}

                            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                              <div className="space-y-1">
                                <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                                  参考答案 (如 B / ABD / T / F)
                                </label>
                                <input
                                  type="text"
                                  value={draft.answerInput}
                                  onChange={(e) =>
                                    updateDraft(key, { answerInput: e.target.value })
                                  }
                                  placeholder="例：AB"
                                  className={cn(INPUT_CLASS, 'bui-mono')}
                                />
                              </div>

                              <div className="space-y-1">
                                <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                                  归属小节 ID (sectionId，选填)
                                </label>
                                <input
                                  type="text"
                                  value={draft.sectionId}
                                  onChange={(e) => updateDraft(key, { sectionId: e.target.value })}
                                  placeholder="例：mayuan:ch1-s2"
                                  className={cn(INPUT_CLASS, 'bui-mono')}
                                />
                              </div>
                            </div>

                            <div className="space-y-1">
                              <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                                题目解析 (explanation)
                              </label>
                              <textarea
                                rows={2}
                                value={draft.explanation}
                                onChange={(e) => updateDraft(key, { explanation: e.target.value })}
                                placeholder="修改或补充解析文本"
                                className={INPUT_CLASS}
                              />
                            </div>
                          </>
                        )}

                        <div className="space-y-1">
                          <label className="block text-[11px] font-medium text-zinc-600 dark:text-zinc-400">
                            回复反馈同学（可选）
                          </label>
                          <input
                            type="text"
                            value={draft.adminReply}
                            onChange={(e) => updateDraft(key, { adminReply: e.target.value })}
                            placeholder="例如：感谢纠错，已按 2023 版教材更正"
                            className={INPUT_CLASS}
                          />
                        </div>

                        <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                          {group.openCount > 0 && (
                            <Button
                              variant="outline"
                              size="xs"
                              disabled={isSaving}
                              onClick={() => void handleRejectGroup(group)}
                              className="gap-1"
                            >
                              <XCircle aria-hidden="true" className="size-3.5" />
                              <span>驳回待审工单</span>
                            </Button>
                          )}
                          <Button
                            size="xs"
                            disabled={isSaving}
                            onClick={() => void handlePublishPatch(group)}
                            className="gap-1.5"
                          >
                            {isSaving ? (
                              <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                            ) : (
                              <Sparkles aria-hidden="true" className="size-3.5" />
                            )}
                            <span>一键采纳并全网热更</span>
                          </Button>
                        </div>
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        )
      ) : patches.length === 0 ? (
        <EmptyState
          icon={Wrench}
          title="当前暂无已生效的热补丁"
          description="在「纠错工单」采纳修正后，热补丁将显示在此处并可随时撤销。"
        />
      ) : (
        <div className="space-y-2.5">
          {patches.map((p) => (
            <div
              key={`${p.courseId}:${p.questionId}`}
              className="flex flex-col gap-3 rounded-2xl border border-zinc-200 bg-white p-3.5 sm:flex-row sm:items-start sm:justify-between dark:border-zinc-800 dark:bg-zinc-950"
            >
              <div className="min-w-0 flex-1 space-y-1.5 text-xs">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge variant="outline" size="sm">
                    {COURSE_LABELS[p.courseId] ?? p.courseId}
                  </Badge>
                  <span className="bui-mono font-semibold text-zinc-950 dark:text-zinc-50">
                    {p.questionId}
                  </span>
                  <Badge variant="subtle" size="sm">
                    v{p.patchVersion}
                  </Badge>
                  {p.fields.hidden && (
                    <Badge variant="danger" size="sm" className="gap-1">
                      <EyeOff aria-hidden="true" className="size-3" />
                      <span>已软下架</span>
                    </Badge>
                  )}
                </div>

                {p.fields.stem && (
                  <p className="text-zinc-700 dark:text-zinc-300">
                    <span className="font-medium text-zinc-500">题干：</span>
                    {p.fields.stem}
                  </p>
                )}
                {p.fields.answer && (
                  <p className="text-zinc-700 dark:text-zinc-300">
                    <span className="font-medium text-zinc-500">更正答案：</span>
                    <span className="bui-mono font-semibold">
                      {p.fields.answerStr || p.fields.answer.join('')}
                    </span>
                  </p>
                )}
                {p.fields.explanation && (
                  <p className="line-clamp-2 text-zinc-600 dark:text-zinc-400">
                    <span className="font-medium text-zinc-500">解析：</span>
                    {p.fields.explanation}
                  </p>
                )}
              </div>

              <HoldButton
                variant="danger"
                holdDuration={900}
                completeLabel="已撤销"
                onHoldComplete={() => void handleRevokePatch(p)}
                className="h-8 min-w-28 shrink-0 px-3 text-xs"
              >
                长按撤销补丁
              </HoldButton>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
