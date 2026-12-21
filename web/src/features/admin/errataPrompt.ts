import type { AdminReportGroupDTO, QuestionPatchFields } from '../../api';
import type { Question } from '../../types';
import { ERRATA_CATEGORY_LABELS } from '../errata/constants';

const COURSE_FULL_NAMES: Record<string, string> = {
  mayuan: '马克思主义基本原理（马原）',
  xigai: '习近平新时代中国特色社会主义思想概论（习概）',
  shigang: '中国近现代史纲要（史纲）',
  maogai: '毛泽东思想和中国特色社会主义理论体系概论（毛概）',
  sixiu: '思想道德与法治（思修）',
};

const QUESTION_TYPE_NAMES: Record<Question['type'], string> = {
  single: '单选题',
  multiple: '多选题',
  judge: '判断题',
};

const STATUS_LABELS: Record<string, string> = {
  open: '待核实',
  resolved_patched: '已采纳热修',
  rejected: '已驳回',
  duplicate: '重复工单',
};

export const AI_ERRATA_SCHEMA = 'sizheng.errata.decision.v1';

export type AIErrataVerdict = 'patch' | 'reject' | 'hide';
export type AIErrataConfidence = 'high' | 'medium' | 'low';

export interface AIErrataDecision {
  schema?: string;
  questionId?: string;
  verdict: AIErrataVerdict;
  confidence: AIErrataConfidence;
  summary: string;
  adminReply: string;
  fields: QuestionPatchFields;
}

export interface AIErrataDiffItem {
  field: keyof QuestionPatchFields;
  label: string;
  before: string;
  after: string;
}

export type ParseAIErrataResult =
  | {
      ok: true;
      decision: AIErrataDecision;
      diffs: AIErrataDiffItem[];
      questionIdMismatch: boolean;
      reportedQuestionId?: string;
    }
  | {
      ok: false;
      error: string;
    };

/**
 * Generates a self-contained, anti-sycophantic, web-verification-first prompt
 * ending with a strict JSON decision block for one-click admin auto-processing.
 */
export function buildErrataAnalysisPrompt(
  group: AdminReportGroupDTO,
  question?: Question,
): string {
  const courseName = COURSE_FULL_NAMES[group.courseId] ?? group.courseId;
  const lines: string[] = [];

  lines.push('你是一位严谨、客观、绝不迎合用户的高校思政课程题库审校专家。');
  lines.push('下面是一道思政题库中的原题，以及学生/用户提交的“错题反馈”。请你独立考证并判断：这道题到底有没有错误？');
  lines.push('');
  lines.push('## 核心审校原则（务必严格遵守）');
  lines.push('1. **保持独立主见，严禁迎合**：以下报错完全来自用户主观反馈，**不能保证用户的想法是正确的**（学生经常因为漏看限定词、混淆概念、套用旧版教材或自身记错而误报）。请你既不要顺着报错者附和“你说的对”，也不要盲目维护原题答案——只以权威事实和教材原文为准。');
  lines.push('2. **主动联网搜索与权威考证**：如果你具备联网搜索能力，**请务必主动联网检索**最新版高教社统编教材原文（如《马克思主义基本原理（2023年版）》《习近平新时代中国特色社会主义思想概论（2023年版）》等）、官方权威文献（如党的二十大报告、二十届三中全会文件、人民网/新华网/求是网原文）、权威考研政治真题及高校题库进行交叉核验。**严禁凭空编造页码或杜撰原话**；无法检索到确切原文或确实无联网能力时，请直接说明不确定点。');
  lines.push('3. **逐字抠细节**：重点核查题干与选项中的限定词（如“根本 / 核心 / 首要 / 唯一 / 本质 / 基础 / 前提 / 关键 / 主要 / 直接”）、绝对化表述、多选题的漏选/多选边界，以及不同年份教材改版导致的表述变化。');
  lines.push('');

  lines.push('## 原题完整信息');
  lines.push(`- **科目**：${courseName}`);
  lines.push(`- **题号 ID**：${group.questionId}`);
  if (question) {
    lines.push(`- **题型**：${QUESTION_TYPE_NAMES[question.type]}`);
    lines.push(`- **所属章节**：${question.chapterTitle} · ${question.sectionTitle}`);
    lines.push(`- **来源题库**：${question.bankName}`);
    lines.push(`- **题干**：${question.stem}`);
    if (question.options.length > 0) {
      lines.push('- **选项**：');
      for (const opt of question.options) {
        const label =
          question.type === 'judge'
            ? opt.key === 'T'
              ? '对 (T)'
              : opt.key === 'F'
                ? '错 (F)'
                : opt.key
            : opt.key;
        lines.push(`  - ${label}. ${opt.text}`);
      }
    }
    lines.push(`- **题库当前参考答案**：${question.answerStr}`);
    lines.push(`- **题库当前解析**：${question.explanation?.trim() || '（无）'}`);
    if (question.answerNote?.trim()) {
      lines.push(`- **题库备注**：${question.answerNote.trim()}`);
    }
  } else {
    lines.push('- （本地题库尚未加载到该题原文，请结合下方报错描述及联网检索定位原题进行考证。）');
  }

  if (group.activePatch) {
    lines.push(`- **当前已生效热补丁**：${JSON.stringify(group.activePatch)}`);
  }

  lines.push('');
  lines.push('## 用户提交的报错反馈（⚠️ 未经核实的主观意见，仅供参考）');
  const metaParts: string[] = [
    `共 ${group.totalCount} 条（待核实 ${group.openCount} 条）`,
  ];
  if (group.consensusAnswer) {
    metaParts.push(`建议答案高频项：${group.consensusAnswer}`);
  }
  if (group.netWeightedScore !== undefined && group.netWeightedScore !== 0) {
    metaParts.push(
      `社区投票加权净分：${group.netWeightedScore > 0 ? `+${group.netWeightedScore}` : group.netWeightedScore}`,
    );
  }
  lines.push(`- **汇总**：${metaParts.join(' · ')}`);
  lines.push('');

  group.reports.forEach((rep, idx) => {
    const categoryLabel = ERRATA_CATEGORY_LABELS[rep.category] ?? rep.category;
    const statusLabel = STATUS_LABELS[rep.status] ?? rep.status;
    const reporter = rep.displayName || rep.username || `用户 #${rep.userId}`;
    const extras: string[] = [`类型：${categoryLabel}`, `状态：${statusLabel}`, `提交者：${reporter}`];
    if (rep.suggestedAnswer) {
      extras.push(`用户建议答案：${rep.suggestedAnswer}`);
    }
    const agrees = rep.agreeCount ?? 0;
    const disagrees = rep.disagreeCount ?? 0;
    if (agrees > 0 || disagrees > 0) {
      const scoreStr =
        rep.weightedScore !== undefined
          ? `，净分 ${rep.weightedScore > 0 ? `+${rep.weightedScore}` : rep.weightedScore}`
          : '';
      extras.push(`其他同学表态：赞成 ${agrees} / 反对 ${disagreeStr(disagrees)}${scoreStr}`);
    }
    lines.push(`### 报错 #${idx + 1}（${extras.join(' | ')}）`);
    lines.push(`> ${rep.detail.replace(/\r?\n/g, '\n> ')}`);
    lines.push('');
  });

  lines.push('## 请按以下结构输出你的独立审校结论');
  lines.push('### 一、最终裁定');
  lines.push('- 明确选择其一：**【原题确有错误】** / **【用户误判，原题正确】** / **【答案无误，但题干表述或解析有歧义/可优化】** / **【教材存在版本差异，需人工复核】**');
  lines.push('- 用 1-2 句话给出最核心的判定依据与置信度（高 / 中 / 低）。');
  lines.push('');
  lines.push('### 二、联网考证与逐项辨析');
  lines.push('- 列出你检索核实到的权威依据（教材/文件名称、核心原话与来源链接；若无联网能力请明确标注）。');
  lines.push('- 逐个选项分析为什么对或为什么错，并直接指出用户报错理由中的合理之处或误区所在。');
  lines.push('');
  lines.push('### 三、给报错同学的回复文案');
  lines.push('- 写一段简短、客气且有理有据的管理员回复（20-120 字），方便直接同步给提交反馈的同学。');
  lines.push('');
  lines.push('### 四、程序自动回填用 JSON（请务必放在回答最末尾，使用标准 ```json 代码块）');
  lines.push('请严格按下方字段输出合法 JSON（不要写注释，不要使用中文引号）：');
  lines.push('- `verdict` 仅限：`"patch"`（修正题目并发布热补丁）/ `"reject"`（原题无误，驳回工单）/ `"hide"`（废题/严重歧义，软下架）。');
  lines.push('- `patch` 中**只填需要修改的字段**，未修改字段填 `null` 或省略；当 `verdict` 为 `"reject"` 时填 `null`；为 `"hide"` 时填 `{"hidden": true}`。');
  lines.push('- 如需修改 `options`，使用数组 `[{"key":"A","text":"..."},{"key":"C","text":"..."}]` 或键值对象 `{"C":"修改后的文本"}` 均可（支持只填变动选项）。');
  lines.push('- 判断题 `answer` 使用 `["T"]`（对）或 `["F"]`（错）；单选/多选使用大写字母数组如 `["B"]`、`["A","C"]`。');
  lines.push('```json');
  lines.push(
    JSON.stringify(
      {
        schema: AI_ERRATA_SCHEMA,
        questionId: group.questionId,
        verdict: 'patch | reject | hide',
        confidence: 'high | medium | low',
        summary: '一句话核心审校结论',
        adminReply: '给报错同学看的一句清晰、客气且有理有据的处理回复',
        patch: {
          stem: null,
          options: null,
          answer: null,
          explanation: null,
          answerNote: null,
          hidden: false,
        },
      },
      null,
      2,
    ),
  );
  lines.push('```');

  return lines.join('\n');
}

function disagreeStr(n: number): string {
  return String(n);
}

function normalizeAnswerInput(raw: unknown, qType?: Question['type']): string[] | undefined {
  if (raw === null || raw === undefined) return undefined;
  let tokens: string[];
  if (Array.isArray(raw)) {
    tokens = raw.map((x) => String(x).trim().toUpperCase()).filter(Boolean);
  } else if (typeof raw === 'string') {
    const cleaned = raw.trim().toUpperCase();
    if (!cleaned) return undefined;
    if (cleaned === '对' || cleaned === 'T' || cleaned === 'TRUE' || cleaned === '正确') {
      return ['T'];
    }
    if (cleaned === '错' || cleaned === 'F' || cleaned === 'FALSE' || cleaned === '错误') {
      return ['F'];
    }
    if (qType === 'judge') {
      if (cleaned.startsWith('T') || cleaned.startsWith('对')) return ['T'];
      if (cleaned.startsWith('F') || cleaned.startsWith('错')) return ['F'];
    }
    tokens = cleaned.replace(/[^A-Z]/g, '').split('');
  } else {
    return undefined;
  }
  const normalized = tokens
    .map((t) => {
      if (t === '对' || t === 'TRUE' || t === '正确') return 'T';
      if (t === '错' || t === 'FALSE' || t === '错误') return 'F';
      return t;
    })
    .filter((t) => /^[A-Z]+$/.test(t));
  if (normalized.length === 0) return undefined;
  return Array.from(new Set(normalized)).sort();
}

function normalizeOptionsInput(
  rawOptions: unknown,
  baseQuestion?: Question,
): Array<{ key: string; text: string }> | undefined {
  if (!rawOptions || typeof rawOptions !== 'object') return undefined;

  const updates: Array<{ key: string; text: string }> = [];

  if (Array.isArray(rawOptions)) {
    for (const item of rawOptions) {
      if (typeof item === 'string') {
        const m = item.trim().match(/^([A-Za-z]|对|错|T|F)\s*[.、:：\s]\s*(.+)$/s);
        if (m) {
          let key = m[1].toUpperCase();
          if (key === '对') key = 'T';
          if (key === '错') key = 'F';
          const text = m[2].trim();
          if (text) updates.push({ key, text });
        }
        continue;
      }
      if (!item || typeof item !== 'object') continue;
      const o = item as Record<string, unknown>;
      const key = typeof o.key === 'string' ? o.key.trim().toUpperCase() : '';
      const text = typeof o.text === 'string' ? o.text.trim() : '';
      if (key && text) {
        updates.push({ key, text });
      }
    }
  } else {
    // Plain key-value map: { "A": "...", "C": "古为今用，洋为中用" }
    for (const [rawKey, rawVal] of Object.entries(rawOptions as Record<string, unknown>)) {
      let key = rawKey.trim().toUpperCase();
      if (key === '对') key = 'T';
      if (key === '错') key = 'F';
      if (typeof rawVal !== 'string') continue;
      const text = rawVal.trim();
      if (key && text) {
        updates.push({ key, text });
      }
    }
  }

  if (updates.length === 0) return undefined;

  // Merge updates onto baseQuestion.options when present so partial option patches preserve other options & order.
  if (baseQuestion && baseQuestion.options.length > 0) {
    const updateMap = new Map<string, string>();
    for (const u of updates) {
      updateMap.set(u.key, u.text);
    }
    const merged = baseQuestion.options.map((opt) => {
      const k = opt.key.toUpperCase();
      return updateMap.has(k) ? { key: opt.key, text: updateMap.get(k)! } : { ...opt };
    });
    const existingKeys = new Set(baseQuestion.options.map((o) => o.key.toUpperCase()));
    for (const u of updates) {
      if (!existingKeys.has(u.key)) {
        merged.push(u);
      }
    }
    return merged;
  }

  return updates.sort((a, b) => a.key.localeCompare(b.key));
}

function formatAnswerStr(keys: string[], qType?: Question['type']): string {
  if (qType === 'judge' && keys.length === 1) {
    if (keys[0] === 'T') return '对';
    if (keys[0] === 'F') return '错';
  }
  return keys.join('');
}

function tryParseJsonObject(candidate: string): Record<string, unknown> | null {
  const trimmed = candidate.trim();
  if (!trimmed.startsWith('{')) return null;
  try {
    const parsed = JSON.parse(trimmed) as unknown;
    if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // Attempt cleanup of smart quotes only if direct parse failed
    const fixed = trimmed.replace(/[“”]/g, '"').replace(/[‘’]/g, "'");
    try {
      const parsed = JSON.parse(fixed) as unknown;
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return null;
    }
  }
  return null;
}

function extractDecisionObject(rawText: string): Record<string, unknown> | null {
  // 1. Prefer fenced code blocks from end to start (AI places the final decision block at the end)
  const fenceRegex = /```(?:json)?\s*([\s\S]*?)```/gi;
  const fencedCandidates: string[] = [];
  let m: RegExpExecArray | null;
  while ((m = fenceRegex.exec(rawText)) !== null) {
    if (m[1]) fencedCandidates.push(m[1]);
  }
  for (let i = fencedCandidates.length - 1; i >= 0; i--) {
    const obj = tryParseJsonObject(fencedCandidates[i]);
    if (obj && ('verdict' in obj || obj.schema === AI_ERRATA_SCHEMA)) {
      return obj;
    }
  }
  for (let i = fencedCandidates.length - 1; i >= 0; i--) {
    const obj = tryParseJsonObject(fencedCandidates[i]);
    if (obj) return obj;
  }

  // 2. Try parsing the entire trimmed input as bare JSON
  const direct = tryParseJsonObject(rawText);
  if (direct) return direct;

  // 3. Scan balanced {...} blocks from the end of rawText
  let depth = 0;
  let inString = false;
  let escaped = false;
  let endIdx = -1;
  const candidates: string[] = [];

  for (let i = 0; i < rawText.length; i++) {
    const ch = rawText[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (ch === '\\' && inString) {
      escaped = true;
      continue;
    }
    if (ch === '"') {
      inString = !inString;
      continue;
    }
    if (inString) continue;
    if (ch === '{') {
      if (depth === 0) endIdx = i;
      depth++;
    } else if (ch === '}' && depth > 0) {
      depth--;
      if (depth === 0 && endIdx >= 0) {
        candidates.push(rawText.slice(endIdx, i + 1));
        endIdx = -1;
      }
    }
  }
  for (let i = candidates.length - 1; i >= 0; i--) {
    const obj = tryParseJsonObject(candidates[i]);
    if (obj && ('verdict' in obj || obj.schema === AI_ERRATA_SCHEMA)) {
      return obj;
    }
  }
  return null;
}

/**
 * Parses an AI's formatted response (full Markdown reply or standalone JSON block)
 * into a validated, normalized admin decision ready for one-click execution.
 */
export function parseAIErrataDecision(
  rawText: string,
  expectedQuestionId: string,
  baseQuestion?: Question,
): ParseAIErrataResult {
  if (!rawText.trim()) {
    return { ok: false, error: '请粘贴 AI 返回的审校内容（支持整段回答或末尾 JSON 代码块）。' };
  }

  const obj = extractDecisionObject(rawText);
  if (!obj) {
    return {
      ok: false,
      error: '未找到合法的 JSON 决策块，请确认复制了 AI 回答末尾的 ```json ... ``` 内容。',
    };
  }

  const rawVerdict = typeof obj.verdict === 'string' ? obj.verdict.trim().toLowerCase() : '';
  if (rawVerdict !== 'patch' && rawVerdict !== 'reject' && rawVerdict !== 'hide') {
    return {
      ok: false,
      error: `verdict 字段无效（收到 "${rawVerdict || '空'}"），仅支持 patch / reject / hide。`,
    };
  }
  const verdict: AIErrataVerdict = rawVerdict;

  const rawConf = typeof obj.confidence === 'string' ? obj.confidence.trim().toLowerCase() : '';
  const confidence: AIErrataConfidence =
    rawConf === 'high' || rawConf === 'low' ? rawConf : 'medium';

  const summary = typeof obj.summary === 'string' ? obj.summary.trim() : '';
  const adminReply = typeof obj.adminReply === 'string' ? obj.adminReply.trim() : '';
  const reportedQID = typeof obj.questionId === 'string' ? obj.questionId.trim() : '';
  const questionIdMismatch = Boolean(reportedQID && reportedQID !== expectedQuestionId);

  const fields: QuestionPatchFields = {};
  const diffs: AIErrataDiffItem[] = [];

  if (verdict === 'hide') {
    fields.hidden = true;
    diffs.push({
      field: 'hidden',
      label: '题目状态',
      before: '正常上架',
      after: '软下架（学生端隐藏）',
    });
  } else if (verdict === 'patch') {
    const rawPatch =
      obj.patch && typeof obj.patch === 'object' && !Array.isArray(obj.patch)
        ? (obj.patch as Record<string, unknown>)
        : {};

    if (rawPatch.hidden === true) {
      fields.hidden = true;
      diffs.push({
        field: 'hidden',
        label: '题目状态',
        before: '正常上架',
        after: '软下架（学生端隐藏）',
      });
    } else {
      if (typeof rawPatch.stem === 'string' && rawPatch.stem.trim()) {
        const nextStem = rawPatch.stem.trim();
        if (!baseQuestion || nextStem !== baseQuestion.stem.trim()) {
          fields.stem = nextStem;
          diffs.push({
            field: 'stem',
            label: '题干',
            before: baseQuestion?.stem ?? '（未知）',
            after: nextStem,
          });
        }
      }

      const cleanedOpts = normalizeOptionsInput(rawPatch.options, baseQuestion);
      if (cleanedOpts && cleanedOpts.length > 0) {
        const changedItems = baseQuestion
          ? cleanedOpts.filter((o, idx) => {
              const prev = baseQuestion.options[idx];
              return !prev || o.key !== prev.key || o.text !== prev.text;
            })
          : cleanedOpts;
        const countChanged = Boolean(
          baseQuestion && cleanedOpts.length !== baseQuestion.options.length,
        );
        if (!baseQuestion || countChanged || changedItems.length > 0) {
          fields.options = cleanedOpts;
          const beforeStr =
            baseQuestion && !countChanged
              ? changedItems
                  .map((o) => {
                    const prev = baseQuestion.options.find(
                      (p) => p.key.toUpperCase() === o.key.toUpperCase(),
                    );
                    return prev ? `${prev.key}.${prev.text}` : `${o.key}.（新增）`;
                  })
                  .join(' / ')
              : baseQuestion
                ? baseQuestion.options.map((o) => `${o.key}.${o.text}`).join(' / ')
                : '（未知）';
          const afterStr =
            baseQuestion && !countChanged
              ? changedItems.map((o) => `${o.key}.${o.text}`).join(' / ')
              : cleanedOpts.map((o) => `${o.key}.${o.text}`).join(' / ');
          diffs.push({
            field: 'options',
            label: '选项',
            before: beforeStr,
            after: afterStr,
          });
        }
      }

      const normAns = normalizeAnswerInput(rawPatch.answer, baseQuestion?.type);
      if (normAns && normAns.length > 0) {
        const prevAns = baseQuestion ? [...baseQuestion.answer].sort().join('') : '';
        if (!baseQuestion || normAns.join('') !== prevAns) {
          fields.answer = normAns;
          fields.answerStr = formatAnswerStr(normAns, baseQuestion?.type);
          diffs.push({
            field: 'answer',
            label: '参考答案',
            before: baseQuestion?.answerStr ?? '（未知）',
            after: fields.answerStr,
          });
        }
      }

      if (typeof rawPatch.explanation === 'string' && rawPatch.explanation.trim()) {
        const nextExp = rawPatch.explanation.trim();
        if (!baseQuestion || nextExp !== (baseQuestion.explanation ?? '').trim()) {
          fields.explanation = nextExp;
          diffs.push({
            field: 'explanation',
            label: '解析',
            before: baseQuestion?.explanation?.trim() || '（空）',
            after: nextExp,
          });
        }
      }

      if (typeof rawPatch.answerNote === 'string' && rawPatch.answerNote.trim()) {
        const nextNote = rawPatch.answerNote.trim();
        if (!baseQuestion || nextNote !== (baseQuestion.answerNote ?? '').trim()) {
          fields.answerNote = nextNote;
          diffs.push({
            field: 'answerNote',
            label: '备注',
            before: baseQuestion?.answerNote?.trim() || '（空）',
            after: nextNote,
          });
        }
      }

      if (typeof rawPatch.sectionId === 'string' && rawPatch.sectionId.trim()) {
        const nextSec = rawPatch.sectionId.trim();
        if (!baseQuestion || nextSec !== baseQuestion.sectionId) {
          fields.sectionId = nextSec;
          diffs.push({
            field: 'sectionId',
            label: '归属小节',
            before: baseQuestion?.sectionId ?? '（未知）',
            after: nextSec,
          });
        }
      }
    }

    if (diffs.length === 0) {
      return {
        ok: false,
        error: '解析成功，但 patch 中没有与原题不同的实际修改字段。若原题无误请让 AI 将 verdict 改为 "reject"。',
      };
    }
  }

  return {
    ok: true,
    decision: {
      schema: typeof obj.schema === 'string' ? obj.schema : undefined,
      questionId: reportedQID || undefined,
      verdict,
      confidence,
      summary: summary || (verdict === 'reject' ? 'AI 判定原题无误' : verdict === 'hide' ? 'AI 建议下架此题' : 'AI 建议发布热补丁'),
      adminReply,
      fields,
    },
    diffs,
    questionIdMismatch,
    reportedQuestionId: reportedQID || undefined,
  };
}

/**
 * Copies text to clipboard using Clipboard API with a DOM textarea fallback for plain HTTP origins.
 */
export async function copyTextToClipboard(text: string): Promise<boolean> {
  if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Fallback below (e.g. non-HTTPS origin or denied permission)
    }
  }
  if (typeof document === 'undefined') return false;
  try {
    const el = document.createElement('textarea');
    el.value = text;
    el.setAttribute('readonly', '');
    el.style.position = 'fixed';
    el.style.top = '-9999px';
    el.style.left = '-9999px';
    document.body.appendChild(el);
    el.select();
    el.setSelectionRange(0, text.length);
    const ok = document.execCommand('copy');
    document.body.removeChild(el);
    return ok;
  } catch {
    return false;
  }
}
