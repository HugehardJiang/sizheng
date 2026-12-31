import { beforeEach, describe, expect, it } from 'vitest';
import {
  MAX_NOTE_BYTES,
  __resetProgressStoreMemoryForTests,
  enqueueRecordDirty,
  getDirtyQueue,
  getLocalProgressSnapshot,
  persistProgressSnapshot,
  resetLocalUserSessionData,
  restoreStashedProgressForUser,
  splitDeltaPayloadIntoChunks,
  stashUnsyncedProgressForUser,
  syncProgressFromStorageEvent,
  utf8ByteLength,
} from '../progressStore';
import { STORAGE_KEYS } from '../../utils/storage';
import type { QuestionRecord } from '../../types';

function makeMemoryLocalStorage() {
  const map = new Map<string, string>();
  return {
    getItem: (k: string) => map.get(k) ?? null,
    setItem: (k: string, v: string) => {
      map.set(k, String(v));
    },
    removeItem: (k: string) => {
      map.delete(k);
    },
    clear: () => map.clear(),
  };
}

function makeRecord(qid: string, lastAttemptAt: number): QuestionRecord {
  return {
    questionId: qid,
    courseId: 'mayuan',
    attempts: 1,
    correctCount: 1,
    wrongCount: 0,
    consecutiveCorrect: 1,
    inWrongBook: false,
    bookmarked: false,
    ebbinghausStage: 0,
    nextReviewAt: null,
    lastAttemptAt,
    lastWrongAt: null,
    lastResult: 'correct',
  };
}

describe('v1.12.1 sync safety regressions', () => {
  beforeEach(async () => {
    const ls = makeMemoryLocalStorage();
    Object.defineProperty(globalThis, 'localStorage', {
      value: ls,
      configurable: true,
      writable: true,
    });
    __resetProgressStoreMemoryForTests();
    await resetLocalUserSessionData();
  });

  it('stashes unsynced progress per userId on logout and restores only for same user (#04)', async () => {
    const rec = makeRecord('mayuan:q-stash-1', 1735600001000);
    persistProgressSnapshot({ records: { [rec.questionId]: rec } });
    await enqueueRecordDirty(rec, 'mayuan');

    const stashedCount = await stashUnsyncedProgressForUser(101);
    expect(stashedCount).toBe(1);

    await resetLocalUserSessionData();
    expect(Object.keys(getLocalProgressSnapshot().records)).toHaveLength(0);
    expect(await getDirtyQueue()).toHaveLength(0);

    // Different user must NOT see or consume user 101's stash.
    const otherRestored = await restoreStashedProgressForUser(202);
    expect(otherRestored).toBe(0);
    expect(Object.keys(getLocalProgressSnapshot().records)).toHaveLength(0);

    // Original user gets exact record and dirty queue item back.
    const restored = await restoreStashedProgressForUser(101);
    expect(restored).toBe(1);
    expect(getLocalProgressSnapshot().records['mayuan:q-stash-1']).toBeDefined();
    expect((await getDirtyQueue()).map((d) => d.key)).toContain('record:mayuan:q-stash-1');
  });

  it('merges cross-tab storage events cleanly without clobbering newer questions (#05)', () => {
    const q1 = makeRecord('mayuan:q-1', 1000);
    const q2 = makeRecord('mayuan:q-2', 2000);
    const q3 = makeRecord('mayuan:q-3', 3000);

    // Local tab holds q1 + q3
    persistProgressSnapshot({ records: { [q1.questionId]: q1, [q3.questionId]: q3 } });

    // Other tab wrote q1 + q2 into localStorage
    const otherTabJSON = JSON.stringify({ [q1.questionId]: q1, [q2.questionId]: q2 });
    const merged = syncProgressFromStorageEvent(STORAGE_KEYS.RECORDS, otherTabJSON);
    expect(merged).not.toBeNull();
    expect(Object.keys(merged!.records).sort()).toEqual([
      'mayuan:q-1',
      'mayuan:q-2',
      'mayuan:q-3',
    ]);

    // Explicit removal (logout in another tab) resets slice without restoring stale data
    const cleared = syncProgressFromStorageEvent(STORAGE_KEYS.RECORDS, null);
    expect(Object.keys(cleared!.records)).toHaveLength(0);
  });

  it('splits large initial sync payloads under 1.5 MiB per chunk without losing items (#08)', () => {
    const records = Array.from({ length: 6607 }, (_, i) => ({
      courseId: i < 1880 ? 'mayuan' : 'xigai',
      questionId: `${i < 1880 ? 'mayuan' : 'xigai'}:q-${i}`,
      attempts: 2,
      correctCount: 1,
      wrongCount: 1,
      consecutiveCorrect: 0,
      inWrongBook: true,
      bookmarked: false,
      ebbinghausStage: 1,
      nextReviewAt: null,
      lastAttemptAt: 1735600000000 + i,
      lastCorrectAt: null,
      lastWrongAt: 1735600000000 + i,
      lastResult: 'wrong' as const,
    }));

    const exams = Array.from({ length: 200 }, (_, i) => ({
      examId: `exam-${i}`,
      courseId: 'xigai',
      score: 85,
      createdAt: 1735600000000 + i,
      payload: {
        id: `exam-${i}`,
        courseId: 'xigai',
        createdAt: 1735600000000 + i,
        durationUsedSec: 1200,
        totalLimitSec: 1800,
        singleTotal: 50,
        singleCorrect: 40,
        multipleTotal: 10,
        multipleCorrect: 8,
        score: 85,
        maxScore: 100,
        avgTimePerQuestionSec: 20,
        chapterStats: [],
        items: Array.from({ length: 60 }, (__, j) => ({
          questionId: `xigai:q-${j}`,
          userAnswer: ['A'],
          correctAnswer: ['A'],
          isCorrect: true,
          flagged: false,
          timeSpentSec: 12,
        })),
      },
    }));

    const chunks = splitDeltaPayloadIntoChunks({ records, exams });
    expect(chunks.length).toBeGreaterThan(5);

    let totalRecords = 0;
    let totalExams = 0;
    for (const chunk of chunks) {
      totalRecords += chunk.records?.length ?? 0;
      totalExams += chunk.exams?.length ?? 0;
      expect(utf8ByteLength(JSON.stringify(chunk))).toBeLessThanOrEqual(
        Math.floor(1.5 * 1024 * 1024) + 1024,
      );
    }
    expect(totalRecords).toBe(6607);
    expect(totalExams).toBe(200);
    expect(MAX_NOTE_BYTES).toBe(128 * 1024);
  });
});
