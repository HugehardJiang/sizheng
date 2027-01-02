import { describe, expect, it } from 'vitest';
import { COURSES_BY_ID } from '../../courses';
import {
  CHANGELOG_ENTRIES,
  compareSemver,
  isChangelogEntryNew,
} from '../../data/changelog';
import { hydrateTextbookQuotes } from '../../db/bundleLoader';
import type { CourseBundle, Question } from '../../types';
import {
  calculateExamScore,
  generateMockExam,
  gradeMultipleChoice,
  inspectMockPriorityPool,
  resolveExcludedSectionSet,
} from '../examGenerator';
import { parseClozeSegments, parseMarkdownToSectionNote } from '../notesLoader';
import { filterQuestionsByBank, searchNotePoints, selectStudyQuestions } from '../questionUtils';
import {
  applyAnswerRecord,
  clearMockExamDraft,
  loadMockExamDraft,
  loadReviewBankFilter,
  saveMockExamDraft,
  saveReviewBankFilter,
  toggleBookmarkRecord,
  validateAndParseBackup,
} from '../storage';
import { decryptVaultWithRawKey, encryptVaultForTest } from '../vaultCrypto';

describe('storage unified & legacy backup compatibility', () => {
  it('auto-namespaces legacy mayuan-exam-prep and xigai-exam-prep backups', () => {
    const legacy = JSON.stringify({
      app: 'mayuan-exam-prep',
      version: 1,
      exportedAt: '2026-01-01T00:00:00Z',
      examDate: '2026-06-20',
      records: {
        'q-001': {
          questionId: 'q-001',
          attempts: 2,
          correctCount: 1,
          wrongCount: 1,
          consecutiveCorrect: 1,
          inWrongBook: true,
          bookmarked: false,
          ebbinghausStage: 1,
          nextReviewAt: 1000,
          lastAttemptAt: 500,
          lastWrongAt: 200,
          lastResult: 'correct',
        },
      },
      examHistory: [],
      customNotes: {
        'ch0-s1': { sectionId: 'ch0-s1', title: '导论', overview: '', points: [] },
      },
    });

    const parsed = validateAndParseBackup(legacy);
    expect(parsed.courseId).toBe('mayuan');
    expect(parsed.records['mayuan:q-001']?.courseId).toBe('mayuan');
    expect(parsed.customNotes['mayuan:ch0-s1']?.sectionId).toBe('mayuan:ch0-s1');
  });

  it('tracks bookmarkUpdatedAt and spaced wrong-book consolidation', () => {
    const t0 = 1_000_000;
    const wrong = applyAnswerRecord({}, 'xigai:q-1', false, 12, t0, 'spaced');
    expect(wrong.record.inWrongBook).toBe(true);
    expect(wrong.record.courseId).toBe('xigai');

    const bm = toggleBookmarkRecord(wrong.nextRecords, 'xigai:q-1', t0 + 500);
    expect(bm['xigai:q-1'].bookmarked).toBe(true);
    expect(bm['xigai:q-1'].bookmarkUpdatedAt).toBe(t0 + 500);
  });
});

describe('curated virtual bank & mock exam generation', () => {
  it('selects virtual curated bank questions and builds mock exam', () => {
    const questions: Question[] = [];
    for (let i = 0; i < 60; i++) {
      questions.push({
        id: `mayuan:s-${i}`,
        bankId: 'mayuan:1jikao',
        bankName: '1机考',
        chapterId: 'mayuan:ch0',
        chapterTitle: '导论',
        sectionId: 'mayuan:ch0-s1',
        sectionTitle: '节一',
        type: 'single',
        number: i + 1,
        stem: `单选题干 ${i}`,
        options: [
          { key: 'A', text: '甲' },
          { key: 'B', text: '乙' },
        ],
        answer: ['A'],
        answerStr: 'A',
      });
    }
    for (let i = 0; i < 15; i++) {
      questions.push({
        id: `mayuan:m-${i}`,
        bankId: 'mayuan:curated',
        bankName: '集大成精选库',
        chapterId: 'mayuan:ch0',
        chapterTitle: '导论',
        sectionId: 'mayuan:ch0-s1',
        sectionTitle: '节一',
        type: 'multiple',
        number: i + 1,
        stem: `多选题干 ${i}`,
        options: [
          { key: 'A', text: '甲' },
          { key: 'B', text: '乙' },
          { key: 'C', text: '丙' },
        ],
        answer: ['A', 'B'],
        answerStr: 'AB',
      });
    }

    const bundle: Pick<CourseBundle, 'courseId' | 'banks' | 'chapters' | 'questions' | 'curatedBank'> = {
      courseId: 'mayuan',
      banks: [
        {
          id: 'mayuan:1jikao',
          name: '1机考',
          sourceFile: '',
          description: '',
          judgeCount: 0,
          singleCount: 60,
          multipleCount: 0,
          totalCount: 60,
        },
        {
          id: 'mayuan:curated',
          name: '集大成精选库',
          sourceFile: '',
          description: '',
          judgeCount: 0,
          singleCount: 55,
          multipleCount: 15,
          totalCount: 70,
          isCurated: true,
          virtualOnly: true,
        },
      ],
      chapters: [
        {
          id: 'mayuan:ch0',
          index: 0,
          title: '导论',
          subtitle: '',
          sections: [
            {
              id: 'mayuan:ch0-s1',
              chapterId: 'mayuan:ch0',
              index: 1,
              title: '节一',
              judgeCount: 0,
              singleCount: 60,
              multipleCount: 15,
              totalCount: 75,
            },
          ],
        },
      ],
      questions,
      curatedBank: {
        bankId: 'mayuan:curated',
        selectedIds: questions.slice(0, 55).map((q) => q.id),
        synthesizedQuestionIds: questions.slice(60).map((q) => q.id),
      },
    };

    const curatedStudy = selectStudyQuestions(bundle, 'mayuan:curated', false);
    expect(curatedStudy).toHaveLength(70);

    const exam = generateMockExam(bundle, 'mayuan:curated');
    expect(exam.questions).toHaveLength(60);
    expect(exam.questions.slice(0, 50).every((q) => q.type === 'single')).toBe(true);
    expect(exam.questions.slice(50).every((q) => q.type === 'multiple')).toBe(true);
    expect(calculateExamScore(50, 10)).toBe(100);
    expect(gradeMultipleChoice(['A'], ['A', 'B']).status).toBe('missed');
  });
});

describe('notesLoader & vaultCrypto DEK round-trip', () => {
  it('parses cloze syntax and markdown notes cleanly', () => {
    const segs = parseClozeSegments('p1', '核心是{{实践}}和==辩证法==');
    expect(segs.filter((s) => s.type === 'cloze').map((s) => s.value)).toEqual(['实践', '辩证法']);
    const note = parseMarkdownToSectionNote(
      '# 标题\n> 导语：测试\n## 要点1\n内容{{关键词}}\n> 口诀：好记',
      'mayuan:ch0-s1',
      '默认',
    );
    expect(note.title).toBe('标题');
    expect(note.points).toHaveLength(1);
    expect(note.mnemonics).toEqual(['好记']);
  });

  it('decrypts vault envelope using raw DEK key', async () => {
    const payload = {
      version: 1 as const,
      courseId: 'mayuan',
      generatedAt: '2026-01-01',
      guide: { title: '冲刺指南', blocks: [] },
      comprehensive: [],
      predicted: [],
      sprint: [],
      predictedQuestions: [],
      sprintQuestions: [],
    };
    const envelope = await encryptVaultForTest(payload, 'test-pass', 100);
    // Derive rawKey via decryptVaultWithPasscode and verify decryptVaultWithRawKey works with stripped salt/iter
    const { decryptVaultWithPasscode } = await import('../vaultCrypto');
    const { rawKeyB64 } = await decryptVaultWithPasscode(envelope, 'test-pass', {
      forcePureJs: true,
    });
    const dekEnvelope = {
      ...envelope,
      alg: 'DEK/AES-256-CTR+HMAC-SHA256',
      iter: 0,
      salt: '',
    };
    const decrypted = await decryptVaultWithRawKey(dekEnvelope, rawKeyB64, { forcePureJs: true });
    expect(decrypted.guide.title).toBe('冲刺指南');
  });
});

describe('course default exam dates', () => {
  it('uses Jan 6 for mayuan and Jan 14 for xigai', () => {
    const ref = new Date(2026, 11, 20);
    expect(COURSES_BY_ID.mayuan.getDefaultExamDate(ref)).toBe('2027-01-06');
    expect(COURSES_BY_ID.xigai.getDefaultExamDate(ref)).toBe('2027-01-14');
    expect(COURSES_BY_ID.mayuan.mockConfig.singleTarget).toBe(40);
    expect(COURSES_BY_ID.mayuan.mockConfig.multipleTarget).toBe(10);
    expect(
      calculateExamScore(
        COURSES_BY_ID.mayuan.mockConfig.singleTarget,
        COURSES_BY_ID.mayuan.mockConfig.multipleTarget,
        COURSES_BY_ID.mayuan.mockConfig.singlePoints,
        COURSES_BY_ID.mayuan.mockConfig.multiplePoints,
      ),
    ).toBe(100);
  });
});

describe('changelog helpers and user-facing purity', () => {
  it('orders versions strictly descending and marks multi-version skips as new', () => {
    for (let i = 1; i < CHANGELOG_ENTRIES.length; i += 1) {
      expect(compareSemver(CHANGELOG_ENTRIES[i - 1].version, CHANGELOG_ENTRIES[i].version)).toBeGreaterThan(0);
    }
    const newVersions = CHANGELOG_ENTRIES.filter((entry, idx) =>
      isChangelogEntryNew(entry.version, '1.4.0', idx === 0),
    ).map((e) => e.version);
    expect(newVersions).toEqual([
      '1.15.2',
      '1.15.1',
      '1.15.0',
      '1.14.0',
      '1.13.2',
      '1.13.1',
      '1.13.0',
      '1.12.1',
      '1.12.0',
      '1.11.3',
      '1.11.2',
      '1.11.1',
      '1.11.0',
      '1.10.2',
      '1.10.1',
      '1.10.0',
      '1.9.0',
      '1.8.1',
      '1.8.0',
      '1.7.0',
      '1.6.0',
      '1.5.2',
      '1.5.0',
    ]);
    expect(isChangelogEntryNew('1.4.0', '1.4.0', false)).toBe(false);
    expect(isChangelogEntryNew('1.8.0', null, true)).toBe(true);
    expect(isChangelogEntryNew('1.7.0', null, false)).toBe(false);
  });

  it('excludes admin-only and ops terms from student changelog entries', () => {
    const text = JSON.stringify(CHANGELOG_ENTRIES);
    for (const banned of ['管理后台', '工作台', 'vault_deks', 'setup', 'MySQL', 'Redis', 'AI Prompt']) {
      expect(text.toLowerCase()).not.toContain(banned.toLowerCase());
    }
  });
});

describe('mock exam chapter exclusion', () => {
  it('skips excluded chapters and adapts paper size cleanly when remaining pool is smaller', () => {
    const makeQ = (id: string, chapterId: string, type: 'single' | 'multiple'): Question => ({
      id,
      bankId: 'mayuan:1jikao',
      bankName: '1机考',
      chapterId,
      chapterTitle: chapterId,
      sectionId: `${chapterId}-s1`,
      sectionTitle: '节一',
      type,
      number: 1,
      stem: `题干 ${id}`,
      options: [
        { key: 'A', text: '甲' },
        { key: 'B', text: '乙' },
      ],
      answer: ['A'],
      answerStr: 'A',
    });

    const bank = {
      chapters: [
        { id: 'mayuan:ch1', index: 1, title: '第一章', subtitle: '', sections: [] },
        { id: 'mayuan:ch2', index: 2, title: '第二章', subtitle: '', sections: [] },
      ],
      questions: [
        ...Array.from({ length: 12 }, (_, i) => makeQ(`mayuan:c1-s-${i}`, 'mayuan:ch1', 'single')),
        ...Array.from({ length: 4 }, (_, i) => makeQ(`mayuan:c1-m-${i}`, 'mayuan:ch1', 'multiple')),
        ...Array.from({ length: 60 }, (_, i) => makeQ(`mayuan:c2-s-${i}`, 'mayuan:ch2', 'single')),
        ...Array.from({ length: 15 }, (_, i) => makeQ(`mayuan:c2-m-${i}`, 'mayuan:ch2', 'multiple')),
      ],
    };

    const summary = inspectMockPriorityPool(bank, 'all_dedup', {}, undefined, ['mayuan:ch2']);
    expect(summary.totalSingle).toBe(12);
    expect(summary.totalMultiple).toBe(4);
    expect(summary.effectiveSingleTarget).toBe(12);
    expect(summary.effectiveMultipleTarget).toBe(4);

    const exam = generateMockExam(bank, 'all_dedup', Math.random, undefined, undefined, [
      'mayuan:ch2',
    ]);
    expect(exam.questions).toHaveLength(16);
    expect(exam.questions.every((q) => q.chapterId === 'mayuan:ch1')).toBe(true);
    expect(() =>
      generateMockExam(bank, 'all_dedup', Math.random, undefined, undefined, [
        'mayuan:ch1',
        'mayuan:ch2',
      ]),
    ).toThrow();
  });

  it('supports fine-grained section-level exclusion combined with legacy chapter exclusions', () => {
    const makeQ = (
      id: string,
      chapterId: string,
      sectionId: string,
      type: 'single' | 'multiple',
    ): Question => ({
      id,
      bankId: 'mayuan:1jikao',
      bankName: '1机考',
      chapterId,
      chapterTitle: chapterId,
      sectionId,
      sectionTitle: sectionId,
      type,
      number: 1,
      stem: `题干 ${id}`,
      options: [
        { key: 'A', text: '甲' },
        { key: 'B', text: '乙' },
      ],
      answer: ['A'],
      answerStr: 'A',
    });

    const bank = {
      chapters: [
        {
          id: 'mayuan:ch1',
          index: 1,
          title: '第一章',
          subtitle: '',
          sections: [
            {
              id: 'mayuan:ch1-s1',
              chapterId: 'mayuan:ch1',
              index: 1,
              title: '第一节',
              judgeCount: 0,
              singleCount: 10,
              multipleCount: 2,
              totalCount: 12,
            },
            {
              id: 'mayuan:ch1-s2',
              chapterId: 'mayuan:ch1',
              index: 2,
              title: '第二节',
              judgeCount: 0,
              singleCount: 10,
              multipleCount: 2,
              totalCount: 12,
            },
          ],
        },
        {
          id: 'mayuan:ch2',
          index: 2,
          title: '第二章',
          subtitle: '',
          sections: [
            {
              id: 'mayuan:ch2-s1',
              chapterId: 'mayuan:ch2',
              index: 1,
              title: '第一节',
              judgeCount: 0,
              singleCount: 10,
              multipleCount: 2,
              totalCount: 12,
            },
          ],
        },
      ],
      questions: [
        ...Array.from({ length: 10 }, (_, i) =>
          makeQ(`mayuan:s11-${i}`, 'mayuan:ch1', 'mayuan:ch1-s1', 'single'),
        ),
        ...Array.from({ length: 2 }, (_, i) =>
          makeQ(`mayuan:m11-${i}`, 'mayuan:ch1', 'mayuan:ch1-s1', 'multiple'),
        ),
        ...Array.from({ length: 10 }, (_, i) =>
          makeQ(`mayuan:s12-${i}`, 'mayuan:ch1', 'mayuan:ch1-s2', 'single'),
        ),
        ...Array.from({ length: 2 }, (_, i) =>
          makeQ(`mayuan:m12-${i}`, 'mayuan:ch1', 'mayuan:ch1-s2', 'multiple'),
        ),
        ...Array.from({ length: 10 }, (_, i) =>
          makeQ(`mayuan:s21-${i}`, 'mayuan:ch2', 'mayuan:ch2-s1', 'single'),
        ),
        ...Array.from({ length: 2 }, (_, i) =>
          makeQ(`mayuan:m21-${i}`, 'mayuan:ch2', 'mayuan:ch2-s1', 'multiple'),
        ),
      ],
    };

    const resolved = resolveExcludedSectionSet(bank.chapters, ['mayuan:ch2'], ['mayuan:ch1-s2']);
    expect(Array.from(resolved).sort()).toEqual(['mayuan:ch1-s2', 'mayuan:ch2-s1']);

    const exam = generateMockExam(
      bank,
      'all_dedup',
      Math.random,
      undefined,
      undefined,
      ['mayuan:ch2'],
      ['mayuan:ch1-s2'],
    );
    expect(exam.questions).toHaveLength(12);
    expect(exam.questions.every((q) => q.sectionId === 'mayuan:ch1-s1')).toBe(true);
  });

  it('supports custom single/multiple counts including pure multiple-choice mock exams', () => {
    const makeQ = (id: string, type: 'single' | 'multiple'): Question => ({
      id,
      bankId: 'mayuan:1jikao',
      bankName: '1机考',
      chapterId: 'mayuan:ch1',
      chapterTitle: '第一章',
      sectionId: 'mayuan:ch1-s1',
      sectionTitle: '第一节',
      type,
      number: 1,
      stem: `自定义题干 ${id}`,
      options: [
        { key: 'A', text: '甲' },
        { key: 'B', text: '乙' },
      ],
      answer: type === 'single' ? ['A'] : ['A', 'B'],
      answerStr: type === 'single' ? 'A' : 'AB',
    });

    const bank = {
      chapters: [{ id: 'mayuan:ch1', index: 1, title: '第一章', subtitle: '', sections: [] }],
      questions: [
        ...Array.from({ length: 45 }, (_, i) => makeQ(`mayuan:cs-${i}`, 'single')),
        ...Array.from({ length: 35 }, (_, i) => makeQ(`mayuan:cm-${i}`, 'multiple')),
      ],
    };

    const standard40 = generateMockExam(bank, 'all_dedup', Math.random, undefined, {
      singleTarget: 40,
      multipleTarget: 10,
    });
    expect(standard40.questions).toHaveLength(50);
    expect(standard40.questions.slice(0, 40).every((q) => q.type === 'single')).toBe(true);
    expect(standard40.questions.slice(40).every((q) => q.type === 'multiple')).toBe(true);

    const pureMulti = generateMockExam(bank, 'all_dedup', Math.random, undefined, {
      singleTarget: 0,
      multipleTarget: 30,
    });
    expect(pureMulti.questions).toHaveLength(30);
    expect(pureMulti.questions.every((q) => q.type === 'multiple')).toBe(true);

    const zeroSummary = inspectMockPriorityPool(bank, 'all_dedup', {}, {
      singleTarget: 0,
      multipleTarget: 0,
    });
    expect(zeroSummary.effectiveSingleTarget).toBe(0);
    expect(zeroSummary.effectiveMultipleTarget).toBe(0);

    expect(() =>
      generateMockExam(bank, 'all_dedup', Math.random, undefined, {
        singleTarget: 0,
        multipleTarget: 0,
      }),
    ).toThrow();
  });
});

describe('review global bank filtering', () => {
  it('filters questions by all, concrete bankId, and virtual curated bank cleanly', () => {
    const mk = (id: string, bankId: string): Question => ({
      id,
      bankId,
      bankName: bankId,
      chapterId: 'mayuan:ch1',
      chapterTitle: '第一章',
      sectionId: 'mayuan:ch1-s1',
      sectionTitle: '第一节',
      type: 'single',
      number: 1,
      stem: `题干 ${id}`,
      options: [
        { key: 'A', text: '甲' },
        { key: 'B', text: '乙' },
      ],
      answer: ['A'],
      answerStr: 'A',
    });

    const qs = [
      mk('mayuan:1jikao-1', 'mayuan:1jikao'),
      mk('mayuan:moti210-1', 'mayuan:moti210'),
      mk('mayuan:moti210-2', 'mayuan:moti210'),
      mk('mayuan:curated-syn-1', 'mayuan:curated'),
    ];
    const curatedBank = {
      bankId: 'mayuan:curated',
      selectedIds: ['mayuan:1jikao-1'],
      synthesizedQuestionIds: ['mayuan:curated-syn-1'],
    };

    expect(filterQuestionsByBank(qs, 'all', curatedBank).map((q) => q.id)).toEqual([
      'mayuan:1jikao-1',
      'mayuan:moti210-1',
      'mayuan:moti210-2',
      'mayuan:curated-syn-1',
    ]);
    expect(filterQuestionsByBank(qs, 'mayuan:moti210', curatedBank).map((q) => q.id)).toEqual([
      'mayuan:moti210-1',
      'mayuan:moti210-2',
    ]);
    expect(filterQuestionsByBank(qs, 'mayuan:curated', curatedBank).map((q) => q.id)).toEqual([
      'mayuan:1jikao-1',
      'mayuan:curated-syn-1',
    ]);
  });

  it('persists per-course review bank filter in localStorage', () => {
    const store = new Map<string, string>();
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
    try {
      expect(loadReviewBankFilter('mayuan')).toBe('all');
      saveReviewBankFilter('mayuan', 'mayuan:moti210');
      saveReviewBankFilter('xigai', 'xigai:gaoxiao_905');
      expect(loadReviewBankFilter('mayuan')).toBe('mayuan:moti210');
      expect(loadReviewBankFilter('xigai')).toBe('xigai:gaoxiao_905');
      saveReviewBankFilter('mayuan', 'all');
      expect(loadReviewBankFilter('mayuan')).toBe('all');
      expect(loadReviewBankFilter('xigai')).toBe('xigai:gaoxiao_905');
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prev });
    }
  });
});

describe('mock exam draft recovery & note point search (v1.14.0)', () => {
  it('saves, loads, isolates per course, expires stale drafts, and clears cleanly', () => {
    const store = new Map<string, string>();
    const prev = globalThis.localStorage;
    Object.defineProperty(globalThis, 'localStorage', {
      configurable: true,
      value: {
        getItem: (k: string) => store.get(k) ?? null,
        setItem: (k: string, v: string) => void store.set(k, v),
        removeItem: (k: string) => void store.delete(k),
      },
    });
    try {
      const now = 1_800_000_000_000;
      expect(loadMockExamDraft('mayuan', now)).toBeNull();
      saveMockExamDraft({
        version: 1,
        courseId: 'mayuan',
        examSource: 'mayuan:moti210',
        questionIds: ['mayuan:q1', 'mayuan:q2', 'mayuan:q3'],
        answers: { 'mayuan:q1': ['A'], 'mayuan:q2': ['B', 'C'] },
        flagged: { 'mayuan:q2': true },
        currentIndex: 1,
        deadlineMs: now + 15 * 60 * 1000,
        durationLimitSec: 30 * 60,
        shuffleSeed: 42,
        composition: null,
        savedAtMs: now,
      });

      const loaded = loadMockExamDraft('mayuan', now + 60_000);
      expect(loaded).not.toBeNull();
      expect(loaded?.questionIds).toEqual(['mayuan:q1', 'mayuan:q2', 'mayuan:q3']);
      expect(loaded?.answers['mayuan:q2']).toEqual(['B', 'C']);
      expect(loaded?.flagged['mayuan:q2']).toBe(true);
      expect(loaded?.currentIndex).toBe(1);
      expect(loadMockExamDraft('xigai', now + 60_000)).toBeNull();

      // Expired after >24h
      expect(loadMockExamDraft('mayuan', now + 25 * 60 * 60 * 1000)).toBeNull();

      clearMockExamDraft('mayuan');
      expect(loadMockExamDraft('mayuan', now + 60_000)).toBeNull();
    } finally {
      Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: prev });
    }
  });

  it('searches note points across cloze delimiters and ranks heading matches first', () => {
    const chapters = [
      {
        id: 'mayuan:ch1',
        index: 1,
        title: '第一章',
        subtitle: '世界的物质性及发展规律',
        sections: [
          {
            id: 'mayuan:ch1-s1',
            chapterId: 'mayuan:ch1',
            index: 1,
            title: '第一节 世界的多样性与物质统一性',
            judgeCount: 0,
            singleCount: 0,
            multipleCount: 0,
            totalCount: 0,
          },
        ],
      },
    ];
    const notesMap = {
      'mayuan:ch1-s1': {
        sectionId: 'mayuan:ch1-s1',
        title: '第一节 世界的多样性与物质统一性',
        overview: '物质与意识',
        points: [
          {
            id: 'p-body',
            heading: '哲学基本问题',
            content: '物质决定意识，{{实践观点}}是马克思主义首要的基本观点。',
          },
          {
            id: 'p-heading',
            heading: '实践观点与物质统一性',
            content: '世界真正统一于它的{{物质性}}。',
          },
        ],
      },
    };

    const hits = searchNotePoints(chapters, notesMap, '实践观点');
    expect(hits).toHaveLength(2);
    expect(hits[0].pointId).toBe('p-heading');
    expect(hits[1].pointId).toBe('p-body');
    expect(hits[1].plainContent).not.toContain('{{');
    expect(hits[1].plainContent).toContain('实践观点');
  });

  it('hydrates textbookQuote pids into verbatim multi-paragraph quotes and preserves none entries', () => {
    const passages = {
      P0002: {
        location: '导论 · 一、什么是马克思主义',
        text: '马克思主义是由马克思、恩格斯创立并为后继者所不断发展的科学理论体系。',
      },
      P0003: {
        location: '导论 · 一、什么是马克思主义',
        text: '马克思主义哲学、马克思主义政治经济学和科学社会主义是其三个基本组成部分。',
      },
      P0010: {
        location: '导论 · 二、马克思主义的创立与发展',
        text: '德国古典哲学、英国古典政治经济学和英法空想社会主义是直接理论来源。',
      },
    };
    const makeBase = (id: string, textbookQuote: Question['textbookQuote']): Question => ({
      id,
      bankId: 'mayuan:1jikao',
      bankName: '1机考',
      chapterId: 'mayuan:ch0',
      chapterTitle: '导论',
      sectionId: 'mayuan:ch0-s1',
      sectionTitle: '导论',
      type: 'single',
      number: 1,
      stem: '测试题干',
      options: [
        { key: 'A', text: '甲' },
        { key: 'B', text: '乙' },
      ],
      answer: ['A'],
      answerStr: 'A',
      textbookQuote,
    });

    const hydrated = hydrateTextbookQuotes(
      [
        makeBase('mayuan:q1', {
          mode: 'whole',
          excerpts: [{ pids: ['P0002', 'P0003'], highlight: '三个基本组成部分' }],
        }),
        makeBase('mayuan:q2', {
          mode: 'per_option',
          excerpts: [
            { optionKey: 'A', pids: ['P0010'], highlight: '直接理论来源' },
            { optionKey: 'B', none: true, note: '无教材原文（干扰项）' },
          ],
        }),
        makeBase('mayuan:q3', {
          mode: 'none',
          note: '无教材原文（2023版教材未直接收录）',
        }),
      ],
      passages,
    );

    expect(hydrated[0].textbookQuote?.excerpts?.[0].location).toBe('导论 · 一、什么是马克思主义');
    expect(hydrated[0].textbookQuote?.excerpts?.[0].quote).toContain('\n');
    expect(hydrated[0].textbookQuote?.excerpts?.[0].quote).toContain('三个基本组成部分');
    expect(hydrated[1].textbookQuote?.excerpts?.[0].location).toBe('导论 · 二、马克思主义的创立与发展');
    expect(hydrated[1].textbookQuote?.excerpts?.[1].none).toBe(true);
    expect(hydrated[2].textbookQuote?.mode).toBe('none');
  });
});
