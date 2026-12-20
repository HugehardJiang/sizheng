import { describe, expect, it } from 'vitest';
import { COURSES_BY_ID } from '../../courses';
import type { CourseBundle, Question } from '../../types';
import {
  calculateExamScore,
  generateMockExam,
  gradeMultipleChoice,
} from '../examGenerator';
import { parseClozeSegments, parseMarkdownToSectionNote } from '../notesLoader';
import { selectStudyQuestions } from '../questionUtils';
import {
  applyAnswerRecord,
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
  });
});
