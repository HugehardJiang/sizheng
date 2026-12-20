import type { ErrataCategory } from '../../api';

export const ERRATA_CATEGORIES: ReadonlyArray<{
  id: ErrataCategory;
  label: string;
  hint: string;
}> = [
  { id: 'wrong_answer', label: '答案错误', hint: '参考答案与教材或最新真题不符' },
  { id: 'typo', label: '题干/选项错别字', hint: '漏字、乱码或选项排版错误' },
  { id: 'bad_explanation', label: '解析有误', hint: '解析与答案矛盾或内容缺失' },
  { id: 'wrong_section', label: '章节归属错误', hint: '题目被分到了错误的章节小节' },
  { id: 'outdated', label: '教材表述已更新', hint: '按最新教材/重大会议提法需更新' },
];

export const ERRATA_CATEGORY_LABELS: Record<string, string> = {
  wrong_answer: '答案错误',
  typo: '题干/选项错别字',
  bad_explanation: '解析有误',
  wrong_section: '章节归属错误',
  outdated: '教材表述已更新',
};
