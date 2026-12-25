import {
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  EyeOff,
  Loader2,
  RefreshCw,
  Sparkles,
  Trash2,
  Wrench,
  XCircle,
} from 'lucide-react';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  type AdminPatchItemDTO,
  type AdminReportGroupDTO,
  ApiError,
  fetchAdminPatches,
  fetchAdminReports,
  pruneAdminPatches,
  publishAdminPatch,
  resolveAdminReport,
  revokeAdminPatch,
  type QuestionPatchFields,
} from '../../api';
import {
  Badge,
  Button,
  Dialog,
  EmptyState,
  FloatingButtonGroup,
  HoldButton,
  InlineAlert,
  SwitchPill,
} from '../../components/bui';
import { FOCUS_RING } from '../../lib/motion';
import { cn } from '../../lib/utils';
import type { CourseId, Question } from '../../types';
import { ERRATA_CATEGORY_LABELS } from '../errata/constants';
import {
  buildErrataAnalysisPrompt,
  copyTextToClipboard,
  parseAIErrataDecision,
} from './errataPrompt';

export interface AdminErrataTabProps {
  getQuestionById?: (courseId: CourseId, questionId: string) => Question | undefined;
  onPatchesChanged?: (courseId: CourseId) => void | Promise<void>;
  focusKey?: string | null;
  onFocusConsumed?: () => void;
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
  focusKey,
  onFocusConsumed,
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
  const focusKeyRef = useRef(focusKey);
  const getQuestionByIdRef = useRef(getQuestionById);
  const onFocusConsumedRef = useRef(onFocusConsumed);
  useEffect(() => {
    focusKeyRef.current = focusKey;
    getQuestionByIdRef.current = getQuestionById;
    onFocusConsumedRef.current = onFocusConsumed;
  }, [focusKey, getQuestionById, onFocusConsumed]);
  const [drafts, setDrafts] = useState<Record<string, PatchDraft>>({});
  const [savingKey, setSavingKey] = useState<string | null>(null);
  const [copiedPromptKey, setCopiedPromptKey] = useState<string | null>(null);
  const [previewPromptKey, setPreviewPromptKey] = useState<string | null>(null);

  // Auto-popup AI decision paste & apply modal state
  const [aiDialogGroup, setAiDialogGroup] = useState<AdminReportGroupDTO | null>(null);
  const [aiPasteText, setAiPasteText] = useState('');
  const [aiCopiedOK, setAiCopiedOK] = useState(false);
  const [aiShowPrompt, setAiShowPrompt] = useState(false);
  const [aiApplying, setAiApplying] = useState(false);
  const [aiDialogError, setAiDialogError] = useState<string | null>(null);

  // Hot-patch compaction export & prune state
  const [showPruneBar, setShowPruneBar] = useState(false);
  const [pruneMaxVersionInput, setPruneMaxVersionInput] = useState('');
  const [pruning, setPruning] = useState(false);

  const maxActivePatchVersion = useMemo(
    () => patches.reduce((acc, p) => (p.patchVersion > acc ? p.patchVersion : acc), 0),
    [patches],
  );

  const aiBaseQuestion = aiDialogGroup
    ? getQuestionById?.(aiDialogGroup.courseId, aiDialogGroup.questionId)
    : undefined;

  const aiParseResult = useMemo(() => {
    if (!aiDialogGroup || !aiPasteText.trim()) return null;
    return parseAIErrataDecision(aiPasteText, aiDialogGroup.questionId, aiBaseQuestion);
  }, [aiDialogGroup, aiPasteText, aiBaseQuestion]);

  const handleCopyAIPrompt = async (group: AdminReportGroupDTO) => {
    const key = `${group.courseId}::${group.questionId}`;
    const base = getQuestionById?.(group.courseId, group.questionId);
    const promptText = buildErrataAnalysisPrompt(group, base);
    const ok = await copyTextToClipboard(promptText);
    setAiDialogGroup(group);
    setAiPasteText('');
    setAiDialogError(null);
    setAiCopiedOK(ok);
    setAiShowPrompt(!ok);
    if (ok) {
      setCopiedPromptKey(key);
      setError(null);
      window.setTimeout(() => {
        setCopiedPromptKey((cur) => (cur === key ? null : cur));
      }, 2500);
    }
  };

  const handleReCopyInDialog = async () => {
    if (!aiDialogGroup) return;
    const promptText = buildErrataAnalysisPrompt(aiDialogGroup, aiBaseQuestion);
    const ok = await copyTextToClipboard(promptText);
    setAiCopiedOK(ok);
    if (!ok) {
      setAiShowPrompt(true);
      setAiDialogError('当前浏览器限制了自动剪贴板写入，请在下方 Prompt 框手动全选复制。');
    } else {
      setAiDialogError(null);
    }
  };

  const handleApplyAIDecision = async () => {
    if (!aiDialogGroup || !aiParseResult || !aiParseResult.ok) return;
    const { decision } = aiParseResult;
    setAiApplying(true);
    setAiDialogError(null);
    setError(null);
    setNotice(null);

    try {
      if (decision.verdict === 'reject') {
        const openReports = aiDialogGroup.reports.filter((r) => r.status === 'open');
        const reply = decision.adminReply || '经核实，原题及参考答案表述无误，感谢你的认真反馈！';
        for (const rep of openReports) {
          await resolveAdminReport(rep.id, {
            status: 'rejected',
            adminReply: reply,
          });
        }
        setNotice(
          `已按 AI 核查结论驳回 ${aiDialogGroup.questionId} 的 ${openReports.length || 1} 条待核实工单并回复用户。`,
        );
      } else {
        const reply =
          decision.adminReply ||
          (decision.verdict === 'hide'
            ? '感谢反馈！经核实该题存在严重歧义，已先行下架隐藏。'
            : '感谢反馈！已核实并发布热补丁修正，全网实时生效。');
        const res = await publishAdminPatch({
          courseId: aiDialogGroup.courseId,
          questionId: aiDialogGroup.questionId,
          fields: decision.fields,
          sourceReportId: aiDialogGroup.reports[0]?.id,
          resolveOpenReports: true,
          adminReply: reply,
        });
        await onPatchesChanged?.(aiDialogGroup.courseId);
        setNotice(
          `已按 AI 结论自动处理 ${aiDialogGroup.questionId}（补丁版本 v${res.patchVersion}），并同步结单回复用户！`,
        );
      }
      setAiDialogGroup(null);
      setAiPasteText('');
      triggerReload();
    } catch (err) {
      setAiDialogError(err instanceof ApiError ? err.message : '自动处理失败，请重试');
    } finally {
      setAiApplying(false);
    }
  };

  const handleLoadAIDecisionIntoEditor = () => {
    if (!aiDialogGroup || !aiParseResult || !aiParseResult.ok) return;
    const key = `${aiDialogGroup.courseId}::${aiDialogGroup.questionId}`;
    const base = aiBaseQuestion;
    const currentDraft = buildInitialDraft(aiDialogGroup, base);
    const f = aiParseResult.decision.fields;
    setDrafts((prev) => ({
      ...prev,
      [key]: {
        stem: f.stem ?? currentDraft.stem,
        options: f.options ? f.options.map((o) => ({ ...o })) : currentDraft.options,
        answerInput: f.answer ? f.answer.join('') : currentDraft.answerInput,
        explanation: f.explanation ?? currentDraft.explanation,
        answerNote: f.answerNote ?? currentDraft.answerNote,
        sectionId: f.sectionId ?? currentDraft.sectionId,
        hidden: Boolean(f.hidden),
        adminReply: aiParseResult.decision.adminReply || currentDraft.adminReply,
      },
    }));
    setExpandedKey(key);
    setAiDialogGroup(null);
    setAiPasteText('');
    setNotice('已将 AI 建议修改填入热补丁编辑器，微调后点击发布即可。');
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
            const pendingFocus = focusKeyRef.current;
            if (pendingFocus) {
              const match = sorted.find(
                (g) => `${g.courseId}::${g.questionId}` === pendingFocus,
              );
              if (match) {
                setExpandedKey(pendingFocus);
                setDrafts((prev) =>
                  prev[pendingFocus]
                    ? prev
                    : {
                        ...prev,
                        [pendingFocus]: buildInitialDraft(
                          match,
                          getQuestionByIdRef.current?.(match.courseId, match.questionId),
                        ),
                      },
                );
              }
              onFocusConsumedRef.current?.();
            }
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

  const handleExportPatchesPack = () => {
    if (patches.length === 0) return;
    const maxVer = maxActivePatchVersion;
    const pack = {
      schema: 'sizheng.patches.export.v1',
      exportedAt: new Date().toISOString(),
      courseFilter: courseFilter || '',
      maxPatchVersion: maxVer,
      count: patches.length,
      patches,
    };
    const fileName = `sizheng-patches-${courseFilter || 'all'}-v${maxVer}.json`;
    const blob = new Blob([JSON.stringify(pack, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = fileName;
    a.click();
    URL.revokeObjectURL(url);
    setPruneMaxVersionInput(String(maxVer));
    setNotice(
      `已导出 ${patches.length} 条热补丁（最大版本 v${maxVer}）。本地合入基线命令：go run ./cmd/sizheng-compact --patches ${fileName}`,
    );
  };

  const handlePruneCompactedPatches = async () => {
    const parsed = Number.parseInt(pruneMaxVersionInput, 10);
    if (!Number.isFinite(parsed) || parsed <= 0) {
      setError('请输入有效的补丁版本号上限（正整数）');
      return;
    }
    setPruning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await pruneAdminPatches(parsed, courseFilter || undefined);
      setShowPruneBar(false);
      setNotice(
        `已清理 ${res.deleted} 条已合入旧补丁（版本 <= v${res.maxPatchVersion}），新增高版本补丁不受影响。`,
      );
      if (courseFilter) {
        await Promise.resolve(onPatchesChanged?.(courseFilter));
      } else {
        await Promise.resolve(onPatchesChanged?.('mayuan'));
        await Promise.resolve(onPatchesChanged?.('xigai'));
      }
      triggerReload();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : '清理补丁失败');
    } finally {
      setPruning(false);
    }
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-2">
          <FloatingButtonGroup
            size="sm"
            items={[
              { id: 'reports', title: '纠错工单' },
              { id: 'patches', title: '已生效热补丁' },
            ]}
            value={subView}
            onChange={(id) => setSubView(id as 'reports' | 'patches')}
            label="纠错视图切换"
          />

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

        <div className="flex flex-wrap items-center gap-1.5">
          {subView === 'patches' && patches.length > 0 && (
            <>
              <Button
                variant="outline"
                size="xs"
                onClick={handleExportPatchesPack}
                className="gap-1.5"
              >
                <Download aria-hidden="true" className="size-3" />
                <span>导出补丁包</span>
              </Button>
              <Button
                variant="outline"
                size="xs"
                onClick={() => {
                  setShowPruneBar((v) => {
                    const next = !v;
                    if (next && !pruneMaxVersionInput && maxActivePatchVersion > 0) {
                      setPruneMaxVersionInput(String(maxActivePatchVersion));
                    }
                    return next;
                  });
                }}
                className="gap-1.5 text-rose-600 hover:bg-rose-50 hover:text-rose-700 dark:text-rose-400 dark:hover:bg-rose-950/40"
              >
                <Trash2 aria-hidden="true" className="size-3" />
                <span>清理已合入补丁</span>
              </Button>
            </>
          )}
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
      </div>

      {subView === 'patches' && showPruneBar && (
        <div className="space-y-2.5 rounded-2xl border border-amber-200 bg-amber-50/70 p-3.5 text-xs dark:border-amber-500/30 dark:bg-amber-950/20">
          <div className="font-semibold text-amber-900 dark:text-amber-200">
            安全清理已合入题库基线的旧补丁
          </div>
          <p className="leading-relaxed text-amber-800 dark:text-amber-300/90">
            请仅在已使用导出的 JSON 补丁包运行 <code className="bui-mono">cmd/sizheng-compact</code>{' '}
            合入基线、发版并完成 <code className="bui-mono">sizheng update</code>{' '}
            后执行。系统仅删除版本号 <code className="bui-mono">&lt;= vN</code>{' '}
            的旧补丁，发版期间新增的高版本补丁不会被误删。
          </p>
          <div className="flex flex-wrap items-center gap-2">
            <label className="flex items-center gap-1.5 text-zinc-700 dark:text-zinc-300">
              <span>最大版本号</span>
              <input
                type="number"
                min={1}
                value={pruneMaxVersionInput}
                onChange={(e) => setPruneMaxVersionInput(e.target.value)}
                placeholder={String(maxActivePatchVersion || 1)}
                className={cn(INPUT_CLASS, 'bui-mono h-8 w-24 py-0')}
              />
            </label>
            <HoldButton
              variant="danger"
              holdDuration={1100}
              disabled={pruning}
              completeLabel="已清理"
              onHoldComplete={() => void handlePruneCompactedPatches()}
              className="h-8 min-w-36 px-3 text-xs"
            >
              {pruning ? '清理中…' : `长按清理 <= v${pruneMaxVersionInput || maxActivePatchVersion}`}
            </HoldButton>
            <Button
              variant="ghost"
              size="xs"
              onClick={() => setShowPruneBar(false)}
              disabled={pruning}
            >
              取消
            </Button>
          </div>
        </div>
      )}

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

      {/* Auto-popup AI errata decision paste & apply modal */}
      <Dialog
        open={Boolean(aiDialogGroup)}
        onClose={() => {
          if (aiApplying) return;
          setAiDialogGroup(null);
          setAiPasteText('');
          setAiDialogError(null);
        }}
        size="lg"
        title={
          <span className="flex items-center gap-2">
            <Sparkles aria-hidden="true" className="size-4 text-zinc-700 dark:text-zinc-300" />
            <span>AI 考证结果自动处理</span>
            {aiDialogGroup && (
              <Badge variant="outline" size="sm" className="bui-mono">
                {aiDialogGroup.questionId}
              </Badge>
            )}
          </span>
        }
        description="把剪贴板里的 Prompt 发给任意支持联网搜索的 AI，再将 AI 的完整回答（或末尾 JSON）粘贴到下方即可自动解析并一键结单。"
        footer={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button
              variant="outline"
              size="sm"
              disabled={aiApplying}
              onClick={() => {
                setAiDialogGroup(null);
                setAiPasteText('');
                setAiDialogError(null);
              }}
            >
              取消
            </Button>
            {aiParseResult?.ok && aiParseResult.decision.verdict !== 'reject' && (
              <Button
                variant="outline"
                size="sm"
                disabled={aiApplying}
                onClick={handleLoadAIDecisionIntoEditor}
              >
                填入编辑器微调
              </Button>
            )}
            {aiParseResult?.ok && (
              <Button
                size="sm"
                disabled={aiApplying}
                onClick={() => void handleApplyAIDecision()}
                className="gap-1.5"
              >
                {aiApplying ? (
                  <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
                ) : aiParseResult.decision.verdict === 'reject' ? (
                  <XCircle aria-hidden="true" className="size-3.5" />
                ) : (
                  <CheckCircle2 aria-hidden="true" className="size-3.5" />
                )}
                <span>
                  {aiParseResult.decision.verdict === 'reject'
                    ? '一键驳回待核实工单并回复'
                    : aiParseResult.decision.verdict === 'hide'
                      ? '一键下架废题并结单'
                      : '一键发布热补丁并结单'}
                </span>
              </Button>
            )}
          </div>
        }
      >
        {aiDialogGroup && (
          <div className="space-y-3.5 p-4 sm:p-5">
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-emerald-200/80 bg-emerald-50/60 px-3 py-2 text-xs text-emerald-900 dark:border-emerald-500/30 dark:bg-emerald-500/10 dark:text-emerald-200">
              <span>
                {aiCopiedOK
                  ? `已复制 ${aiDialogGroup.questionId} 的 AI 考证 Prompt（含末尾 JSON 协议）。`
                  : '浏览器限制了自动复制，请点右侧按钮或展开原文手动复制。'}
              </span>
              <div className="flex items-center gap-1.5">
                <Button
                  variant="ghost"
                  size="xs"
                  onClick={() => setAiShowPrompt((v) => !v)}
                >
                  {aiShowPrompt ? '隐藏 Prompt' : '查看 Prompt 原文'}
                </Button>
                <Button variant="outline" size="xs" onClick={() => void handleReCopyInDialog()}>
                  重新复制 Prompt
                </Button>
              </div>
            </div>

            {aiShowPrompt && (
              <textarea
                readOnly
                rows={7}
                value={buildErrataAnalysisPrompt(aiDialogGroup, aiBaseQuestion)}
                onFocus={(e) => e.currentTarget.select()}
                className={cn(
                  INPUT_CLASS,
                  'bui-mono bg-zinc-50 text-[11px] leading-relaxed dark:bg-zinc-900/80',
                )}
              />
            )}

            <div className="space-y-1.5">
              <label
                htmlFor="sizheng-ai-paste-box"
                className="block text-xs font-medium text-zinc-800 dark:text-zinc-200"
              >
                粘贴 AI 反馈（支持整段 Markdown 回复或末尾 ```json 代码块）
              </label>
              <textarea
                id="sizheng-ai-paste-box"
                autoFocus
                rows={6}
                value={aiPasteText}
                onChange={(e) => {
                  setAiPasteText(e.target.value);
                  setAiDialogError(null);
                }}
                placeholder={'将 AI 返回的内容直接 Ctrl+V 粘贴到这里，系统会自动识别 verdict、修改字段与管理员回复…'}
                className={cn(INPUT_CLASS, 'bui-mono text-[11px] leading-relaxed')}
              />
            </div>

            {aiDialogError && (
              <InlineAlert
                tone="danger"
                description={aiDialogError}
                onDismiss={() => setAiDialogError(null)}
                className="p-3"
              />
            )}

            {aiPasteText.trim() && aiParseResult && !aiParseResult.ok && (
              <InlineAlert tone="warning" description={aiParseResult.error} className="p-3" />
            )}

            {aiParseResult?.ok && (
              <div className="space-y-2.5 rounded-xl border border-zinc-200 bg-zinc-50/70 p-3.5 text-xs dark:border-zinc-800 dark:bg-zinc-900/50">
                <div className="flex flex-wrap items-center gap-1.5">
                  <Badge
                    variant={
                      aiParseResult.decision.verdict === 'patch'
                        ? 'success'
                        : aiParseResult.decision.verdict === 'hide'
                          ? 'danger'
                          : 'warning'
                    }
                    size="sm"
                  >
                    {aiParseResult.decision.verdict === 'patch'
                      ? '发布热补丁并结单'
                      : aiParseResult.decision.verdict === 'hide'
                        ? '软下架此废题'
                        : '驳回本组待核实工单'}
                  </Badge>
                  <Badge variant="outline" size="sm">
                    置信度：
                    {aiParseResult.decision.confidence === 'high'
                      ? '高'
                      : aiParseResult.decision.confidence === 'low'
                        ? '低'
                        : '中'}
                  </Badge>
                  <span className="font-medium text-zinc-900 dark:text-zinc-100">
                    {aiParseResult.decision.summary}
                  </span>
                </div>

                {aiParseResult.questionIdMismatch && (
                  <InlineAlert
                    tone="warning"
                    description={`注意：AI 返回的 questionId（${aiParseResult.reportedQuestionId}）与当前工单（${aiDialogGroup.questionId}）不一致，请确认没有贴错题！`}
                    className="p-2.5"
                  />
                )}

                {aiParseResult.diffs.length > 0 && (
                  <div className="space-y-1.5">
                    <div className="text-[11px] font-semibold text-zinc-500 dark:text-zinc-400">
                      将应用的修改（{aiParseResult.diffs.length} 项）
                    </div>
                    {aiParseResult.diffs.map((d) => (
                      <div
                        key={d.field}
                        className="rounded-lg border border-zinc-200/80 bg-white p-2 text-[11px] leading-relaxed dark:border-zinc-800 dark:bg-zinc-950"
                      >
                        <div className="font-semibold text-zinc-900 dark:text-zinc-100">
                          {d.label}
                        </div>
                        <div className="text-zinc-400 line-through">{d.before}</div>
                        <div className="text-emerald-700 dark:text-emerald-300">{d.after}</div>
                      </div>
                    ))}
                  </div>
                )}

                {aiParseResult.decision.adminReply && (
                  <div className="rounded-lg border border-zinc-200/80 bg-white px-2.5 py-2 text-[11px] text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
                    <span className="font-semibold text-zinc-900 dark:text-zinc-100">
                      将发送给同学的回复：
                    </span>
                    {aiParseResult.decision.adminReply}
                  </div>
                )}
              </div>
            )}
          </div>
        )}
      </Dialog>
    </div>
  );
};
