import type { AdminReportGroupDTO } from '../../api';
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

/**
 * Generates a self-contained, anti-sycophantic, web-verification-first prompt
 * that an admin can paste into any AI model to independently judge an errata report.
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
      extras.push(`其他同学表态：赞成 ${agrees} / 反对 ${disagrees}${scoreStr}`);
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
  lines.push('### 三、可直接落地的后台处理方案');
  lines.push('- 若**需要修改**：给出可直接粘贴到热补丁编辑器的准确内容（修改后的题干 / 选项 / 答案 / 解析，或建议是否软下架废题）。');
  lines.push('- 若**无需修改（驳回）**：写一段简短、客气且有理有据的管理员回复文案，帮助该同学理解错在哪里。');

  return lines.join('\n');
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
