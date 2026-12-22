import { describe, expect, it } from 'vitest';
import {
  COURSE_LIST,
  belongsToCourse,
  extractCourseId,
  getCourseConfig,
  stripCoursePrefix,
  toCanonicalId,
} from '../../courses';
import {
  __resetProgressStoreMemoryForTests,
  applyPatchesToBundle,
  buildDeltaPayloadFromQueue,
  clearDirtyKeys,
  enqueueRecordDirty,
  getDirtyQueue,
  getLocalProgressSnapshot,
  hydrateProgressFromIDB,
  idbPut,
  mergeCustomNotes,
  mergeExamHistory,
  mergeQuestionRecord,
  normalizeManifestPayload,
  persistProgressSnapshot,
  resetLocalUserSessionData,
  resetMemoryFallbackForTest,
  saveCourseVaultKey,
  STORE_NAMES,
} from '../index';
import type { CourseBundle, MockExamRecord, Question, QuestionRecord } from '../../types';

function makeQuestion(overrides: Partial<Question> = {}): Question {
  return {
    id: 'mayuan:q-1',
    bankId: 'mayuan:1jikao',
    bankName: '1机考核心库',
    chapterId: 'mayuan:ch0',
    chapterTitle: '导论',
    sectionId: 'mayuan:ch0-s1',
    sectionTitle: '导论一',
    type: 'single',
    number: 1,
    stem: '原始题干',
    options: [
      { key: 'A', text: '选项A' },
      { key: 'B', text: '选项B' },
    ],
    answer: ['A'],
    answerStr: 'A',
    ...overrides,
  };
}

describe('courses/registry canonical ID helpers', () => {
  it('idempotently prefixes and strips course namespaces', () => {
    expect(toCanonicalId('mayuan', 'ch0-s1')).toBe('mayuan:ch0-s1');
    expect(toCanonicalId('mayuan', 'mayuan:ch0-s1')).toBe('mayuan:ch0-s1');
    expect(toCanonicalId('xigai', 'mayuan:ch0-s1')).toBe('mayuan:ch0-s1');
    expect(stripCoursePrefix('mayuan:ch0-s1', 'mayuan')).toBe('ch0-s1');
    expect(stripCoursePrefix('xigai:q-99')).toBe('q-99');
    expect(extractCourseId('xigai:ch1-s2')).toBe('xigai');
    expect(extractCourseId('unprefixed-id')).toBeNull();
    expect(belongsToCourse('mayuan:q-1', 'mayuan')).toBe(true);
    expect(belongsToCourse('xigai:q-1', 'mayuan')).toBe(false);
    expect(COURSE_LIST.map((c) => c.id)).toEqual(['mayuan', 'xigai']);
    expect(getCourseConfig('mayuan').mockConfig.defaultSource).toBe('mayuan:1jikao');
    expect(getCourseConfig('xigai').mockConfig.defaultSource).toBe('all_dedup');
  });
});

describe('db/bundleLoader', () => {
  it('normalizes both array and map manifest formats', () => {
    const arrManifest = normalizeManifestPayload({
      version: 1,
      generatedAt: '2026-01-01T00:00:00Z',
      needsSetup: true,
      courses: [
        {
          id: 'mayuan',
          name: '马原',
          bundleHash: 'abc123',
          bundlePath: '/data/courses/mayuan/bundle.abc123.json',
          vaultHash: 'v999',
          vaultPath: '/data/courses/mayuan/vault.v999.enc.json',
          totalQuestions: 1826,
        },
      ],
    });
    expect(arrManifest?.needsSetup).toBe(true);
    expect(arrManifest?.courses.mayuan.bundleHash).toBe('abc123');
    expect(arrManifest?.courses.mayuan.bundleUrl).toBe('/data/courses/mayuan/bundle.abc123.json');
    expect(arrManifest?.courses.mayuan.vaultUrl).toBe('/data/courses/mayuan/vault.v999.enc.json');
    expect(arrManifest?.courses.mayuan.questionCount).toBe(1826);
  });

  it('overlays hot-patches and hides soft-deleted questions with accurate count recomputation', () => {
    const q1 = makeQuestion({ id: 'mayuan:q-1', sectionId: 'mayuan:ch0-s1' });
    const q2 = makeQuestion({ id: 'mayuan:q-2', sectionId: 'mayuan:ch0-s1', type: 'multiple' });
    const bundle: CourseBundle = {
      courseId: 'mayuan',
      meta: {
        title: '马原',
        totalBanks: 1,
        totalChapters: 1,
        totalSections: 2,
        totalQuestions: 2,
        judgeCount: 0,
        singleCount: 1,
        multipleCount: 1,
        generatedAt: '2026-01-01',
      },
      banks: [
        {
          id: 'mayuan:1jikao',
          name: '1机考',
          sourceFile: '',
          description: '',
          judgeCount: 0,
          singleCount: 1,
          multipleCount: 1,
          totalCount: 2,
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
              singleCount: 1,
              multipleCount: 1,
              totalCount: 2,
            },
            {
              id: 'mayuan:ch0-s2',
              chapterId: 'mayuan:ch0',
              index: 2,
              title: '节二',
              judgeCount: 0,
              singleCount: 0,
              multipleCount: 0,
              totalCount: 0,
            },
          ],
        },
      ],
      questions: [q1, q2],
      notes: {},
    };

    const patched = applyPatchesToBundle(bundle, {
      courseId: 'mayuan',
      version: 3,
      disputed: {},
      patches: {
        'mayuan:q-1': {
          patchVersion: 2,
          updatedAt: 1000,
          fields: {
            stem: '热更后的题干',
            answer: ['B'],
            explanation: '最新解析',
            sectionId: 'mayuan:ch0-s2',
          },
        },
        'mayuan:q-2': {
          patchVersion: 3,
          updatedAt: 1001,
          fields: {
            hidden: true,
          },
        },
      },
    });

    expect(patched.questions).toHaveLength(1);
    expect(patched.questions[0].stem).toBe('热更后的题干');
    expect(patched.questions[0].answer).toEqual(['B']);
    expect(patched.questions[0].answerStr).toBe('B');
    expect(patched.questions[0].sectionId).toBe('mayuan:ch0-s2');
    expect(patched.questions[0].sectionTitle).toBe('节二');
    expect(patched.questions[0].patched).toBe(true);
    expect(patched.meta.totalQuestions).toBe(1);
    expect(patched.chapters[0].sections[0].totalCount).toBe(0);
    expect(patched.chapters[0].sections[1].totalCount).toBe(1);
    expect(patched.banks[0].totalCount).toBe(1);
  });
});

describe('db/progressStore CRDT merge & dirty queue', () => {
  it('merges QuestionRecord with LWW state and independent bookmarkUpdatedAt', () => {
    const local: QuestionRecord = {
      questionId: 'xigai:q-1',
      courseId: 'xigai',
      attempts: 2,
      correctCount: 1,
      wrongCount: 1,
      consecutiveCorrect: 1,
      inWrongBook: true,
      bookmarked: true,
      bookmarkUpdatedAt: 5000,
      ebbinghausStage: 1,
      nextReviewAt: 6000,
      lastAttemptAt: 2000,
      lastWrongAt: 1000,
      lastResult: 'correct',
    };
    const remote: QuestionRecord = {
      questionId: 'xigai:q-1',
      courseId: 'xigai',
      attempts: 3,
      correctCount: 2,
      wrongCount: 1,
      consecutiveCorrect: 2,
      inWrongBook: false,
      bookmarked: false,
      bookmarkUpdatedAt: 3000,
      ebbinghausStage: 2,
      nextReviewAt: 9000,
      lastAttemptAt: 4000,
      lastWrongAt: 1000,
      lastResult: 'correct',
    };

    const merged = mergeQuestionRecord(local, remote);
    // Remote has newer lastAttemptAt -> wins inWrongBook & stage
    expect(merged.inWrongBook).toBe(false);
    expect(merged.ebbinghausStage).toBe(2);
    expect(merged.attempts).toBe(3);
    // Local has newer bookmarkUpdatedAt -> preserves bookmarked=true!
    expect(merged.bookmarked).toBe(true);
    expect(merged.bookmarkUpdatedAt).toBe(5000);
  });

  it('performs Add-Only Set Union on exam history and LWW + tombstone on custom notes', () => {
    const ex1 = { id: 'e1', createdAt: 100, score: 80 } as MockExamRecord;
    const ex2 = { id: 'e2', createdAt: 200, score: 90 } as MockExamRecord;
    const mergedExams = mergeExamHistory([ex1], [ex1, ex2]);
    expect(mergedExams.map((e) => e.id)).toEqual(['e2', 'e1']);

    const mergedNotes = mergeCustomNotes(
      {
        'mayuan:ch0-s1': {
          sectionId: 'mayuan:ch0-s1',
          title: '旧版',
          overview: '',
          points: [],
          updatedAtMs: 100,
        },
        'mayuan:ch0-s2': {
          sectionId: 'mayuan:ch0-s2',
          title: '待删',
          overview: '',
          points: [],
          updatedAtMs: 100,
        },
      },
      {
        'mayuan:ch0-s1': {
          sectionId: 'mayuan:ch0-s1',
          title: '新版',
          overview: '',
          points: [],
          updatedAtMs: 200,
        },
      },
      new Set(['mayuan:ch0-s2']),
    );
    expect(mergedNotes['mayuan:ch0-s1']?.title).toBe('新版');
    expect(mergedNotes['mayuan:ch0-s2']).toBeUndefined();
  });

  it('enqueues, builds delta payload, and clears dirty_queue items', async () => {
    resetMemoryFallbackForTest();
    await enqueueRecordDirty({
      questionId: 'mayuan:q-42',
      attempts: 1,
      correctCount: 1,
      wrongCount: 0,
      consecutiveCorrect: 1,
      inWrongBook: false,
      bookmarked: false,
      ebbinghausStage: 2,
      nextReviewAt: 123456,
      lastAttemptAt: 100000,
      lastWrongAt: null,
      lastResult: 'correct',
    });

    const queue = await getDirtyQueue();
    expect(queue).toHaveLength(1);
    const delta = buildDeltaPayloadFromQueue(queue);
    expect(delta.records?.[0].questionId).toBe('mayuan:q-42');
    expect(delta.records?.[0].courseId).toBe('mayuan');

    await clearDirtyKeys(queue.map((i) => i.key));
    expect(await getDirtyQueue()).toHaveLength(0);
  });

  it('hydrates newer IDB records even when key counts are identical', async () => {
    resetMemoryFallbackForTest();
    __resetProgressStoreMemoryForTests();

    const older: QuestionRecord = {
      questionId: 'mayuan:q-10',
      courseId: 'mayuan',
      attempts: 1,
      correctCount: 0,
      wrongCount: 1,
      consecutiveCorrect: 0,
      inWrongBook: true,
      bookmarked: false,
      ebbinghausStage: 0,
      nextReviewAt: null,
      lastAttemptAt: 1000,
      lastWrongAt: 1000,
      lastResult: 'wrong',
    };
    const newer: QuestionRecord = {
      ...older,
      attempts: 2,
      correctCount: 1,
      consecutiveCorrect: 1,
      inWrongBook: false,
      lastAttemptAt: 5000,
      lastResult: 'correct',
    };

    persistProgressSnapshot({ records: { 'mayuan:q-10': older } });
    // Simulate IDB having a newer version of the same single key (e.g. LS quota rejected write)
    await idbPut(STORE_NAMES.KV, { key: 'progress:records', value: { 'mayuan:q-10': newer } });

    const hydrated = await hydrateProgressFromIDB();
    expect(hydrated).not.toBeNull();
    expect(hydrated?.records['mayuan:q-10']?.attempts).toBe(2);
    expect(hydrated?.records['mayuan:q-10']?.inWrongBook).toBe(false);
    expect(getLocalProgressSnapshot().records['mayuan:q-10']?.lastAttemptAt).toBe(5000);
  });

  it('resetLocalUserSessionData wipes progress, vaultKeys, and dirty_queue', async () => {
    resetMemoryFallbackForTest();
    __resetProgressStoreMemoryForTests();

    persistProgressSnapshot({
      records: {
        'mayuan:q-1': {
          questionId: 'mayuan:q-1',
          courseId: 'mayuan',
          attempts: 1,
          correctCount: 1,
          wrongCount: 0,
          consecutiveCorrect: 1,
          inWrongBook: false,
          bookmarked: true,
          ebbinghausStage: 1,
          nextReviewAt: null,
          lastAttemptAt: 1000,
          lastWrongAt: null,
          lastResult: 'correct',
        },
      },
    });
    saveCourseVaultKey('mayuan', 'YWJj');
    await enqueueRecordDirty(getLocalProgressSnapshot().records['mayuan:q-1'], 'mayuan');

    const emptied = await resetLocalUserSessionData();
    expect(Object.keys(emptied.records)).toHaveLength(0);
    expect(Object.keys(emptied.vaultKeys)).toHaveLength(0);
    expect(Object.keys(getLocalProgressSnapshot().records)).toHaveLength(0);
    expect(Object.keys(getLocalProgressSnapshot().vaultKeys)).toHaveLength(0);
    expect(await getDirtyQueue()).toHaveLength(0);
  });
});
