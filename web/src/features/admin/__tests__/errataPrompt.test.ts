import { describe, expect, it } from 'vitest';
import type { AdminReportGroupDTO } from '../../../api';
import type { Question } from '../../../types';
import { buildErrataAnalysisPrompt } from '../errataPrompt';

const sampleQuestion: Question = {
  id: 'mayuan:q-42',
  courseId: 'mayuan',
  bankId: 'curated',
  bankName: '精选库',
  chapterId: 'ch2',
  chapterTitle: '第二章 实践与认识',
  sectionId: 'sec1',
  sectionTitle: '第一节 实践与认识',
  type: 'single',
  number: 42,
  stem: '检验真理的唯一标准是（ ）。',
  options: [
    { key: 'A', text: '逻辑证明' },
    { key: 'B', text: '实践' },
    { key: 'C', text: '多数人的意见' },
    { key: 'D', text: '权威论述' },
  ],
  answer: ['B'],
  answerStr: 'B',
  explanation: '实践是检验真理的唯一标准。',
};

const sampleGroup: AdminReportGroupDTO = {
  courseId: 'mayuan',
  questionId: 'mayuan:q-42',
  openCount: 2,
  totalCount: 2,
  netWeightedScore: 1.5,
  latestAt: 1735000000000,
  consensusAnswer: 'A',
  reports: [
    {
      id: 1,
      courseId: 'mayuan',
      questionId: 'mayuan:q-42',
      userId: 11,
      username: 'stu_a',
      category: 'wrong_answer',
      suggestedAnswer: 'A',
      detail: '我觉得逻辑证明也很重要，应该选 A。',
      status: 'open',
      agreeCount: 3,
      disagreeCount: 1,
      weightedScore: 1.5,
      createdAt: 1735000000000,
    },
    {
      id: 2,
      courseId: 'mayuan',
      questionId: 'mayuan:q-42',
      userId: 12,
      displayName: '同学乙',
      category: 'bad_explanation',
      detail: '解析太短了，希望能补一下逻辑证明的作用。',
      status: 'open',
      createdAt: 1735000001000,
    },
  ],
};

describe('buildErrataAnalysisPrompt', () => {
  it('includes anti-sycophancy, active web-search guidance, question data, and report stats', () => {
    const prompt = buildErrataAnalysisPrompt(sampleGroup, sampleQuestion);

    expect(prompt).toContain('保持独立主见，严禁迎合');
    expect(prompt).toContain('不能保证用户的想法是正确的');
    expect(prompt).toContain('主动联网搜索与权威考证');
    expect(prompt).toContain('严禁凭空编造页码或杜撰原话');
    expect(prompt).toContain('检验真理的唯一标准是（ ）。');
    expect(prompt).toContain('B. 实践');
    expect(prompt).toContain('题库当前参考答案**：B');
    expect(prompt).toContain('我觉得逻辑证明也很重要，应该选 A。');
    expect(prompt).toContain('赞成 3 / 反对 1');
    expect(prompt).toContain('同学乙');
  });

  it('gracefully handles missing local question metadata', () => {
    const prompt = buildErrataAnalysisPrompt(sampleGroup, undefined);

    expect(prompt).toContain('mayuan:q-42');
    expect(prompt).toContain('尚未加载到该题原文');
    expect(prompt).toContain('主动联网搜索与权威考证');
  });
});
