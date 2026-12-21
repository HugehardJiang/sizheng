import { describe, expect, it } from 'vitest';
import type { AdminReportGroupDTO } from '../../../api';
import type { Question } from '../../../types';
import {
  AI_ERRATA_SCHEMA,
  buildErrataAnalysisPrompt,
  parseAIErrataDecision,
} from '../errataPrompt';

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
  it('includes anti-sycophancy, web-search rules, question data, report stats, and JSON schema', () => {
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
    expect(prompt).toContain(AI_ERRATA_SCHEMA);
    expect(prompt).toContain('```json');
  });

  it('gracefully handles missing local question metadata', () => {
    const prompt = buildErrataAnalysisPrompt(sampleGroup, undefined);

    expect(prompt).toContain('mayuan:q-42');
    expect(prompt).toContain('尚未加载到该题原文');
    expect(prompt).toContain('主动联网搜索与权威考证');
  });
});

describe('parseAIErrataDecision', () => {
  it('extracts fenced JSON from a full Markdown AI response and strips unchanged fields', () => {
    const reply = `
### 一、最终裁定
【答案无误，但解析可优化】

### 四、JSON
\`\`\`json
{
  "schema": "sizheng.errata.decision.v1",
  "questionId": "mayuan:q-42",
  "verdict": "patch",
  "confidence": "high",
  "summary": "答案 B 正确，补充逻辑证明作为补充手段的解析",
  "adminReply": "答案 B 正确，已补充逻辑证明与实践检验的区别说明，感谢反馈！",
  "patch": {
    "stem": "检验真理的唯一标准是（ ）。",
    "answer": "B",
    "explanation": "实践是检验真理的唯一标准，逻辑证明只能作为补充手段。"
  }
}
\`\`\`
`;
    const res = parseAIErrataDecision(reply, 'mayuan:q-42', sampleQuestion);
    expect(res.ok).toBe(true);
    if (!res.ok) return;
    expect(res.questionIdMismatch).toBe(false);
    expect(res.decision.verdict).toBe('patch');
    expect(res.decision.fields.stem).toBeUndefined();
    expect(res.decision.fields.answer).toBeUndefined();
    expect(res.decision.fields.explanation).toBe('实践是检验真理的唯一标准，逻辑证明只能作为补充手段。');
    expect(res.diffs).toHaveLength(1);
    expect(res.diffs[0].field).toBe('explanation');
  });

  it('supports reject and hide verdicts and detects questionId mismatch', () => {
    const rejectRes = parseAIErrataDecision(
      JSON.stringify({
        questionId: 'mayuan:q-999',
        verdict: 'reject',
        confidence: 'high',
        summary: '用户混淆了概念，原题正确',
        adminReply: '感谢反馈！根据2023版教材，实践是唯一标准，原题答案 B 正确。',
        patch: null,
      }),
      'mayuan:q-42',
      sampleQuestion,
    );
    expect(rejectRes.ok).toBe(true);
    if (rejectRes.ok) {
      expect(rejectRes.decision.verdict).toBe('reject');
      expect(rejectRes.questionIdMismatch).toBe(true);
      expect(rejectRes.reportedQuestionId).toBe('mayuan:q-999');
    }

    const hideRes = parseAIErrataDecision(
      JSON.stringify({
        questionId: 'mayuan:q-42',
        verdict: 'hide',
        confidence: 'medium',
        summary: '题干缺失关键限定词',
        adminReply: '已核实该题存在严重歧义，已先行下架。',
      }),
      'mayuan:q-42',
      sampleQuestion,
    );
    expect(hideRes.ok).toBe(true);
    if (hideRes.ok) {
      expect(hideRes.decision.fields.hidden).toBe(true);
    }
  });

  it('returns clear errors on malformed JSON or empty patch diffs', () => {
    expect(parseAIErrataDecision('没有 JSON 的回复', 'mayuan:q-42', sampleQuestion).ok).toBe(false);
    expect(
      parseAIErrataDecision(
        JSON.stringify({
          questionId: 'mayuan:q-42',
          verdict: 'patch',
          summary: '无修改',
          patch: { answer: ['B'] },
        }),
        'mayuan:q-42',
        sampleQuestion,
      ).ok,
    ).toBe(false);
  });

  it('supports object-map, partial object-map, partial array, and string-array patch.options', () => {
    const mayuanQ: Question = {
      ...sampleQuestion,
      id: 'mayuan:1000-ch1-s2-s-072',
      stem: '下列成语中包含辩证否定原理的有（ ）',
      options: [
        { key: 'A', text: '塞翁失马，安知非福' },
        { key: 'B', text: '水滴石穿，绳锯木断' },
        { key: 'C', text: '古为今用，洋为今用' },
        { key: 'D', text: '厚今薄古，厚古非今' },
      ],
      answer: ['C'],
      answerStr: 'C',
    };

    // Exact repro: full object-map options
    const objMapRes = parseAIErrataDecision(
      JSON.stringify({
        schema: 'sizheng.errata.decision.v1',
        questionId: mayuanQ.id,
        verdict: 'patch',
        confidence: 'high',
        summary: '选项 C 笔误',
        adminReply: '已更正选项 C',
        patch: {
          stem: null,
          options: {
            A: '塞翁失马，安知非福',
            B: '水滴石穿，绳锯木断',
            C: '古为今用，洋为中用',
            D: '厚今薄古，厚古非今',
          },
          answer: null,
          explanation: '辩证否定的实质是“扬弃”。',
        },
      }),
      mayuanQ.id,
      mayuanQ,
    );
    expect(objMapRes.ok).toBe(true);
    if (objMapRes.ok) {
      expect(objMapRes.decision.fields.options?.[2]).toEqual({
        key: 'C',
        text: '古为今用，洋为中用',
      });
      const optDiff = objMapRes.diffs.find((d) => d.field === 'options');
      expect(optDiff?.before).toBe('C.古为今用，洋为今用');
      expect(optDiff?.after).toBe('C.古为今用，洋为中用');
    }

    // Partial object-map options preserves untouched A/B/D
    const partialMapRes = parseAIErrataDecision(
      JSON.stringify({
        verdict: 'patch',
        summary: '仅改 C',
        patch: { options: { C: '古为今用，洋为中用' } },
      }),
      mayuanQ.id,
      mayuanQ,
    );
    expect(partialMapRes.ok).toBe(true);
    if (partialMapRes.ok) {
      expect(partialMapRes.decision.fields.options).toHaveLength(4);
      expect(partialMapRes.decision.fields.options?.[0].text).toBe('塞翁失马，安知非福');
      expect(partialMapRes.decision.fields.options?.[2].text).toBe('古为今用，洋为中用');
    }

    // Partial array and string array options
    const partialArrRes = parseAIErrataDecision(
      JSON.stringify({
        verdict: 'patch',
        summary: '仅改 C 数组',
        patch: { options: [{ key: 'c', text: '古为今用，洋为中用' }] },
      }),
      mayuanQ.id,
      mayuanQ,
    );
    expect(partialArrRes.ok).toBe(true);
    if (partialArrRes.ok) {
      expect(partialArrRes.decision.fields.options?.[2].text).toBe('古为今用，洋为中用');
    }

    const strArrRes = parseAIErrataDecision(
      JSON.stringify({
        verdict: 'patch',
        summary: '字符串数组改 C',
        patch: { options: ['C. 古为今用，洋为中用'] },
      }),
      mayuanQ.id,
      mayuanQ,
    );
    expect(strArrRes.ok).toBe(true);
    if (strArrRes.ok) {
      expect(strArrRes.decision.fields.options?.[2].text).toBe('古为今用，洋为中用');
    }
  });
});
