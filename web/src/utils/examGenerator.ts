import type { CourseMockConfig } from '../courses/registry';
import type {
  BankId,
  BankMeta,
  ChapterMeta,
  CuratedBankSpec,
  MockExamChapterStat,
  MockExamItemResult,
  Question,
  QuestionBank,
  QuestionRecord,
} from '../types';
import { isDueForEbbinghaus } from './storage';

export const MOCK_SINGLE_TARGET = 50;
export const MOCK_MULTIPLE_TARGET = 10;
export const MOCK_DURATION_SECONDS = 30 * 60; // 30:00
export const SINGLE_PACE_LIMIT_SECONDS = 24;

export type MockExamSource = 'all_dedup' | BankId;

export function shuffleArray<T>(items: readonly T[], rng: () => number = Math.random): T[] {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [arr[i], arr[j]] = [arr[j], arr[i]];
  }
  return arr;
}

/**
 * Hamilton (largest remainder) apportionment respecting per-chapter capacity caps.
 */
export function apportionByWeight(
  capacities: { id: string; count: number }[],
  targetTotal: number,
): Record<string, number> {
  const totalAvailable = capacities.reduce((sum, item) => sum + item.count, 0);
  if (totalAvailable < targetTotal) {
    throw new Error(`可用题量不足: 需要 ${targetTotal} 题，实际仅 ${totalAvailable} 题`);
  }

  const allocations: Record<string, number> = {};
  if (targetTotal === 0) {
    for (const item of capacities) allocations[item.id] = 0;
    return allocations;
  }

  const remainders: { id: string; remainder: number; capacity: number }[] = [];
  let allocated = 0;

  for (const item of capacities) {
    const exact = (item.count / totalAvailable) * targetTotal;
    const floored = Math.min(item.count, Math.floor(exact));
    allocations[item.id] = floored;
    allocated += floored;
    remainders.push({
      id: item.id,
      remainder: exact - floored,
      capacity: item.count,
    });
  }

  remainders.sort((a, b) => b.remainder - a.remainder);

  let remaining = targetTotal - allocated;
  let guard = 0;
  while (remaining > 0 && guard < capacities.length * 4) {
    let progressed = false;
    for (const r of remainders) {
      if (remaining === 0) break;
      if (allocations[r.id] < r.capacity) {
        allocations[r.id] += 1;
        remaining -= 1;
        progressed = true;
      }
    }
    if (!progressed) break;
    guard += 1;
  }

  return allocations;
}

export function normalizeStemForDedup(stem: string): string {
  return stem.replace(/[\s（）()，。,.、：:？?！!“”"']/g, '');
}

export function buildBankPriorityMap(banks?: readonly BankMeta[]): Record<string, number> {
  const priority: Record<string, number> = {};
  if (banks) {
    banks.forEach((b, idx) => {
      priority[b.id] = idx;
    });
  }
  return priority;
}

export function selectMockPool(
  questions: readonly Question[],
  source: MockExamSource,
  banks?: readonly BankMeta[],
  curatedBank?: CuratedBankSpec | null,
): Question[] {
  if (source !== 'all_dedup') {
    if (curatedBank && source === curatedBank.bankId) {
      const allowed = new Set<string>([
        ...curatedBank.selectedIds,
        ...curatedBank.synthesizedQuestionIds,
      ]);
      return questions.filter(
        (q) =>
          (allowed.has(q.id) || q.bankId === curatedBank.bankId) &&
          (q.type === 'single' || q.type === 'multiple'),
      );
    }
    return questions.filter(
      (q) => q.bankId === source && (q.type === 'single' || q.type === 'multiple'),
    );
  }

  const priority = buildBankPriorityMap(banks);
  const ordered = banks
    ? [...questions]
        .filter((q) => q.type === 'single' || q.type === 'multiple')
        .sort(
          (a, b) =>
            (priority[a.bankId] ?? Number.MAX_SAFE_INTEGER) -
            (priority[b.bankId] ?? Number.MAX_SAFE_INTEGER),
        )
    : questions.filter((q) => q.type === 'single' || q.type === 'multiple');

  const seen = new Set<string>();
  const deduped: Question[] = [];
  for (const q of ordered) {
    const key = `${q.type}:${normalizeStemForDedup(q.stem)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    deduped.push(q);
  }
  return deduped;
}

export interface MockExamPriorityOptions {
  enabled: boolean;
  records: Readonly<Record<string, QuestionRecord>>;
  recentQuestionIds?: ReadonlySet<string>;
  nowTs?: number;
}

export interface MockExamComposition {
  unseenCount: number;
  wrongCount: number;
  masteredCount: number;
  singleUnseen: number;
  singleWrong: number;
  singleMastered: number;
  multipleUnseen: number;
  multipleWrong: number;
  multipleMastered: number;
  priorityShortfall: boolean;
}

function toIdSet(ids?: ReadonlySet<string> | readonly string[]): Set<string> {
  if (!ids) return new Set();
  if (ids instanceof Set) return new Set(ids);
  return Array.isArray(ids) ? new Set(ids) : new Set();
}

export function resolveExcludedSectionSet(
  chapters: readonly ChapterMeta[],
  excludedChapterIds?: ReadonlySet<string> | readonly string[],
  excludedSectionIds?: ReadonlySet<string> | readonly string[],
): Set<string> {
  const excludedCh = toIdSet(excludedChapterIds);
  const excludedSec = toIdSet(excludedSectionIds);
  if (excludedCh.size === 0) return excludedSec;
  for (const ch of chapters) {
    if (excludedCh.has(ch.id)) {
      for (const sec of ch.sections) {
        excludedSec.add(sec.id);
      }
    }
  }
  return excludedSec;
}

export function filterBankByExcludedScope<
  T extends Pick<QuestionBank, 'chapters' | 'questions'>,
>(
  bank: T,
  excludedChapterIds?: ReadonlySet<string> | readonly string[],
  excludedSectionIds?: ReadonlySet<string> | readonly string[],
): T {
  const excludedCh = toIdSet(excludedChapterIds);
  const excludedSec = resolveExcludedSectionSet(bank.chapters, excludedCh, excludedSectionIds);
  if (excludedCh.size === 0 && excludedSec.size === 0) return bank;

  const filteredChapters = bank.chapters
    .filter((ch) => !excludedCh.has(ch.id))
    .map((ch) => ({
      ...ch,
      sections: ch.sections.filter((s) => !excludedSec.has(s.id)),
    }))
    .filter((ch, idx) => {
      const orig = bank.chapters.find((o) => o.id === ch.id);
      if (!orig) return idx >= 0;
      return orig.sections.length === 0 || ch.sections.length > 0;
    });

  const filteredQuestions = bank.questions.filter(
    (q) => !excludedCh.has(q.chapterId) && !excludedSec.has(q.sectionId),
  );

  return {
    ...bank,
    chapters: filteredChapters,
    questions: filteredQuestions,
  };
}

export function filterBankByExcludedChapters<
  T extends Pick<QuestionBank, 'chapters' | 'questions'>,
>(bank: T, excludedChapterIds?: ReadonlySet<string> | readonly string[]): T {
  return filterBankByExcludedScope(bank, excludedChapterIds);
}

export interface MockPriorityPoolSummary {
  totalSingle: number;
  totalMultiple: number;
  effectiveSingleTarget: number;
  effectiveMultipleTarget: number;
  unseenSingle: number;
  unseenMultiple: number;
  wrongSingle: number;
  wrongMultiple: number;
  prioritySingle: number;
  priorityMultiple: number;
  singleShortfall: number;
  multipleShortfall: number;
  canBuildFullPriorityExam: boolean;
}

export interface GeneratedMockExam {
  questions: Question[];
  poolSize: { single: number; multiple: number };
  singleQuotaByChapter: { chapterId: string; chapterTitle: string; count: number }[];
  multipleQuotaByChapter: { chapterId: string; chapterTitle: string; count: number }[];
  composition?: MockExamComposition;
}

const WRONG_AGE_BUCKET_MS = 6 * 60 * 60 * 1000;
const MASTERED_AGE_BUCKET_MS = 30 * 60 * 1000;
const PRIORITY_WRONG_RATIO = 0.25;

function isUnseenRecord(rec: QuestionRecord | undefined): boolean {
  return !rec || rec.attempts === 0;
}

export function inspectMockPriorityPool(
  bank: Pick<QuestionBank, 'chapters' | 'questions'> &
    Partial<Pick<QuestionBank, 'banks'>> & { curatedBank?: CuratedBankSpec | null },
  source: MockExamSource,
  records: Readonly<Record<string, QuestionRecord>>,
  mockConfig?: Pick<CourseMockConfig, 'singleTarget' | 'multipleTarget'>,
  excludedChapterIds?: ReadonlySet<string> | readonly string[],
  excludedSectionIds?: ReadonlySet<string> | readonly string[],
): MockPriorityPoolSummary {
  const singleTarget = mockConfig?.singleTarget ?? MOCK_SINGLE_TARGET;
  const multipleTarget = mockConfig?.multipleTarget ?? MOCK_MULTIPLE_TARGET;
  const scopedBank = filterBankByExcludedScope(bank, excludedChapterIds, excludedSectionIds);
  const pool = selectMockPool(
    scopedBank.questions,
    source,
    scopedBank.banks,
    scopedBank.curatedBank,
  );
  let totalSingle = 0;
  let totalMultiple = 0;
  let unseenSingle = 0;
  let unseenMultiple = 0;
  let wrongSingle = 0;
  let wrongMultiple = 0;

  for (const q of pool) {
    const rec = records[q.id];
    const unseen = isUnseenRecord(rec);
    const wrong = Boolean(rec?.inWrongBook);
    if (q.type === 'single') {
      totalSingle += 1;
      if (unseen) unseenSingle += 1;
      else if (wrong) wrongSingle += 1;
    } else if (q.type === 'multiple') {
      totalMultiple += 1;
      if (unseen) unseenMultiple += 1;
      else if (wrong) wrongMultiple += 1;
    }
  }

  const effectiveSingleTarget = Math.min(Math.max(0, singleTarget), totalSingle);
  const effectiveMultipleTarget = Math.min(Math.max(0, multipleTarget), totalMultiple);
  const prioritySingle = unseenSingle + wrongSingle;
  const priorityMultiple = unseenMultiple + wrongMultiple;
  const singleShortfall = Math.max(0, effectiveSingleTarget - prioritySingle);
  const multipleShortfall = Math.max(0, effectiveMultipleTarget - priorityMultiple);

  return {
    totalSingle,
    totalMultiple,
    effectiveSingleTarget,
    effectiveMultipleTarget,
    unseenSingle,
    unseenMultiple,
    wrongSingle,
    wrongMultiple,
    prioritySingle,
    priorityMultiple,
    singleShortfall,
    multipleShortfall,
    canBuildFullPriorityExam: singleShortfall === 0 && multipleShortfall === 0,
  };
}

function compareWrongPriority(
  a: Question,
  b: Question,
  records: Readonly<Record<string, QuestionRecord>>,
  recentQuestionIds: ReadonlySet<string> | undefined,
  nowTs: number,
): number {
  const recA = records[a.id];
  const recB = records[b.id];

  const recentA = recentQuestionIds?.has(a.id) ? 1 : 0;
  const recentB = recentQuestionIds?.has(b.id) ? 1 : 0;
  if (recentA !== recentB) return recentA - recentB;

  const dueA = isDueForEbbinghaus(recA, nowTs) ? 0 : 1;
  const dueB = isDueForEbbinghaus(recB, nowTs) ? 0 : 1;
  if (dueA !== dueB) return dueA - dueB;

  const bucketA = Math.floor((recA?.lastAttemptAt ?? 0) / WRONG_AGE_BUCKET_MS);
  const bucketB = Math.floor((recB?.lastAttemptAt ?? 0) / WRONG_AGE_BUCKET_MS);
  if (bucketA !== bucketB) return bucketA - bucketB;

  const stubA = -Math.min(recA?.wrongCount ?? 0, 5);
  const stubB = -Math.min(recB?.wrongCount ?? 0, 5);
  return stubA - stubB;
}

function compareMasteredPriority(
  a: Question,
  b: Question,
  records: Readonly<Record<string, QuestionRecord>>,
  recentQuestionIds: ReadonlySet<string> | undefined,
): number {
  const recA = records[a.id];
  const recB = records[b.id];

  const recentA = recentQuestionIds?.has(a.id) ? 1 : 0;
  const recentB = recentQuestionIds?.has(b.id) ? 1 : 0;
  if (recentA !== recentB) return recentA - recentB;

  const bucketA = Math.floor((recA?.lastAttemptAt ?? 0) / MASTERED_AGE_BUCKET_MS);
  const bucketB = Math.floor((recB?.lastAttemptAt ?? 0) / MASTERED_AGE_BUCKET_MS);
  if (bucketA !== bucketB) return bucketA - bucketB;

  const flagA = recA?.bookmarked || (recA?.wrongCount ?? 0) > 0 ? 0 : 1;
  const flagB = recB?.bookmarked || (recB?.wrongCount ?? 0) > 0 ? 0 : 1;
  return flagA - flagB;
}

interface PriorityPickResult {
  items: Question[];
  unseen: number;
  wrong: number;
  mastered: number;
}

function pickPriorityForType(
  chapters: readonly ChapterMeta[],
  byChapter: Map<string, Question[]>,
  quota: Record<string, number>,
  target: number,
  priorityOptions: MockExamPriorityOptions,
  rng: () => number,
): PriorityPickResult {
  const { records, recentQuestionIds } = priorityOptions;
  const nowTs = priorityOptions.nowTs ?? Date.now();

  const unseenByCh = new Map<string, Question[]>();
  const wrongByCh = new Map<string, Question[]>();
  const masteredByCh = new Map<string, Question[]>();

  let availUnseen = 0;
  let availWrong = 0;

  for (const ch of chapters) {
    const rawUnseen: Question[] = [];
    const rawWrong: Question[] = [];
    const rawMastered: Question[] = [];

    for (const q of byChapter.get(ch.id) ?? []) {
      const rec = records[q.id];
      if (isUnseenRecord(rec)) {
        rawUnseen.push(q);
      } else if (rec?.inWrongBook) {
        rawWrong.push(q);
      } else {
        rawMastered.push(q);
      }
    }

    const chUnseen = shuffleArray(rawUnseen, rng);
    const chWrong = shuffleArray(rawWrong, rng).sort((a, b) =>
      compareWrongPriority(a, b, records, recentQuestionIds, nowTs),
    );
    const chMastered = shuffleArray(rawMastered, rng).sort((a, b) =>
      compareMasteredPriority(a, b, records, recentQuestionIds),
    );

    unseenByCh.set(ch.id, chUnseen);
    wrongByCh.set(ch.id, chWrong);
    masteredByCh.set(ch.id, chMastered);

    availUnseen += chUnseen.length;
    availWrong += chWrong.length;
  }

  const softWrongCap = Math.round(target * PRIORITY_WRONG_RATIO);
  const targetWrong = Math.min(availWrong, Math.max(softWrongCap, target - availUnseen));
  const targetUnseen = Math.min(availUnseen, target - targetWrong);

  const picked: Question[] = [];
  const pickedIds = new Set<string>();
  const remQuota: Record<string, number> = { ...quota };
  let unseenPicked = 0;
  let wrongPicked = 0;
  let masteredPicked = 0;

  const takeItem = (q: Question, bucket: 'unseen' | 'wrong' | 'mastered') => {
    if (pickedIds.has(q.id) || picked.length >= target) return false;
    pickedIds.add(q.id);
    picked.push(q);
    if ((remQuota[q.chapterId] ?? 0) > 0) {
      remQuota[q.chapterId] -= 1;
    }
    if (bucket === 'unseen') unseenPicked += 1;
    else if (bucket === 'wrong') wrongPicked += 1;
    else masteredPicked += 1;
    return true;
  };

  if (targetWrong > 0) {
    const wrongCaps = chapters.map((ch) => ({
      id: ch.id,
      count: Math.min(wrongByCh.get(ch.id)?.length ?? 0, remQuota[ch.id] ?? 0),
    }));
    const wrongCapTotal = wrongCaps.reduce((sum, c) => sum + c.count, 0);
    if (wrongCapTotal > 0) {
      const wrongAlloc = apportionByWeight(wrongCaps, Math.min(targetWrong, wrongCapTotal));
      for (const ch of chapters) {
        const need = wrongAlloc[ch.id] ?? 0;
        if (need <= 0) continue;
        const list = wrongByCh.get(ch.id) ?? [];
        for (let i = 0; i < need && i < list.length; i++) {
          takeItem(list[i], 'wrong');
        }
      }
    }
  }

  if (targetUnseen > 0) {
    const unseenCaps = chapters.map((ch) => ({
      id: ch.id,
      count: Math.min(unseenByCh.get(ch.id)?.length ?? 0, remQuota[ch.id] ?? 0),
    }));
    const unseenCapTotal = unseenCaps.reduce((sum, c) => sum + c.count, 0);
    if (unseenCapTotal > 0) {
      const unseenAlloc = apportionByWeight(unseenCaps, Math.min(targetUnseen, unseenCapTotal));
      for (const ch of chapters) {
        const need = unseenAlloc[ch.id] ?? 0;
        if (need <= 0) continue;
        const list = unseenByCh.get(ch.id) ?? [];
        for (let i = 0; i < need && i < list.length; i++) {
          takeItem(list[i], 'unseen');
        }
      }
    }
  }

  if (wrongPicked < targetWrong) {
    const remWrong = shuffleArray(
      chapters.flatMap((ch) => (wrongByCh.get(ch.id) ?? []).filter((q) => !pickedIds.has(q.id))),
      rng,
    ).sort((a, b) => compareWrongPriority(a, b, records, recentQuestionIds, nowTs));
    for (const q of remWrong) {
      if (wrongPicked >= targetWrong || picked.length >= target) break;
      takeItem(q, 'wrong');
    }
  }

  if (unseenPicked < targetUnseen) {
    const remUnseen = shuffleArray(
      chapters.flatMap((ch) => (unseenByCh.get(ch.id) ?? []).filter((q) => !pickedIds.has(q.id))),
      rng,
    );
    for (const q of remUnseen) {
      if (unseenPicked >= targetUnseen || picked.length >= target) break;
      takeItem(q, 'unseen');
    }
  }

  if (picked.length < target) {
    const leftoverUnseen = shuffleArray(
      chapters.flatMap((ch) => (unseenByCh.get(ch.id) ?? []).filter((q) => !pickedIds.has(q.id))),
      rng,
    );
    for (const q of leftoverUnseen) {
      if (picked.length >= target) break;
      takeItem(q, 'unseen');
    }
  }

  if (picked.length < target) {
    const leftoverWrong = shuffleArray(
      chapters.flatMap((ch) => (wrongByCh.get(ch.id) ?? []).filter((q) => !pickedIds.has(q.id))),
      rng,
    ).sort((a, b) => compareWrongPriority(a, b, records, recentQuestionIds, nowTs));
    for (const q of leftoverWrong) {
      if (picked.length >= target) break;
      takeItem(q, 'wrong');
    }
  }

  if (picked.length < target) {
    for (const ch of chapters) {
      if (picked.length >= target) break;
      const need = remQuota[ch.id] ?? 0;
      if (need <= 0) continue;
      const list = masteredByCh.get(ch.id) ?? [];
      let added = 0;
      for (const q of list) {
        if (added >= need || picked.length >= target) break;
        if (takeItem(q, 'mastered')) added += 1;
      }
    }
  }

  if (picked.length < target) {
    const remMastered = shuffleArray(
      chapters.flatMap((ch) => (masteredByCh.get(ch.id) ?? []).filter((q) => !pickedIds.has(q.id))),
      rng,
    ).sort((a, b) => compareMasteredPriority(a, b, records, recentQuestionIds));
    for (const q of remMastered) {
      if (picked.length >= target) break;
      takeItem(q, 'mastered');
    }
  }

  return {
    items: picked,
    unseen: unseenPicked,
    wrong: wrongPicked,
    mastered: masteredPicked,
  };
}

export function generateMockExam(
  bank: Pick<QuestionBank, 'chapters' | 'questions'> &
    Partial<Pick<QuestionBank, 'banks'>> & { curatedBank?: CuratedBankSpec | null },
  source: MockExamSource = 'all_dedup',
  rng: () => number = Math.random,
  priorityOptions?: MockExamPriorityOptions,
  mockConfig?: Pick<CourseMockConfig, 'singleTarget' | 'multipleTarget'>,
  excludedChapterIds?: ReadonlySet<string> | readonly string[],
  excludedSectionIds?: ReadonlySet<string> | readonly string[],
): GeneratedMockExam {
  const singleTarget = mockConfig?.singleTarget ?? MOCK_SINGLE_TARGET;
  const multipleTarget = mockConfig?.multipleTarget ?? MOCK_MULTIPLE_TARGET;
  const scopedBank = filterBankByExcludedScope(bank, excludedChapterIds, excludedSectionIds);
  const pool = selectMockPool(
    scopedBank.questions,
    source,
    scopedBank.banks,
    scopedBank.curatedBank,
  );
  const singlesByChapter = new Map<string, Question[]>();
  const multiplesByChapter = new Map<string, Question[]>();

  for (const ch of scopedBank.chapters) {
    singlesByChapter.set(ch.id, []);
    multiplesByChapter.set(ch.id, []);
  }

  let totalSingle = 0;
  let totalMulti = 0;
  for (const q of pool) {
    if (q.type === 'single') {
      singlesByChapter.get(q.chapterId)?.push(q);
      totalSingle += 1;
    } else if (q.type === 'multiple') {
      multiplesByChapter.get(q.chapterId)?.push(q);
      totalMulti += 1;
    }
  }

  if (totalSingle === 0 && totalMulti === 0) {
    throw new Error('当前考试范围内暂无可用题目，请至少保留一个包含题目的章节');
  }

  const effectiveSingleTarget = Math.min(Math.max(0, singleTarget), totalSingle);
  const effectiveMultipleTarget = Math.min(Math.max(0, multipleTarget), totalMulti);
  if (effectiveSingleTarget + effectiveMultipleTarget === 0) {
    throw new Error('请至少设置 1 道单选题或多选题后再开始模拟考试');
  }

  const singleCaps = scopedBank.chapters.map((ch) => ({
    id: ch.id,
    count: singlesByChapter.get(ch.id)?.length ?? 0,
  }));
  const multiCaps = scopedBank.chapters.map((ch) => ({
    id: ch.id,
    count: multiplesByChapter.get(ch.id)?.length ?? 0,
  }));

  const singleQuota = apportionByWeight(singleCaps, effectiveSingleTarget);
  const multiQuota = apportionByWeight(multiCaps, effectiveMultipleTarget);

  let pickedSingles: Question[] = [];
  let pickedMultiples: Question[] = [];
  let composition: MockExamComposition | undefined;

  if (priorityOptions?.enabled) {
    const singleRes = pickPriorityForType(
      scopedBank.chapters,
      singlesByChapter,
      singleQuota,
      effectiveSingleTarget,
      priorityOptions,
      rng,
    );
    const multiRes = pickPriorityForType(
      scopedBank.chapters,
      multiplesByChapter,
      multiQuota,
      effectiveMultipleTarget,
      priorityOptions,
      rng,
    );
    pickedSingles = singleRes.items;
    pickedMultiples = multiRes.items;
    composition = {
      unseenCount: singleRes.unseen + multiRes.unseen,
      wrongCount: singleRes.wrong + multiRes.wrong,
      masteredCount: singleRes.mastered + multiRes.mastered,
      singleUnseen: singleRes.unseen,
      singleWrong: singleRes.wrong,
      singleMastered: singleRes.mastered,
      multipleUnseen: multiRes.unseen,
      multipleWrong: multiRes.wrong,
      multipleMastered: multiRes.mastered,
      priorityShortfall: singleRes.mastered > 0 || multiRes.mastered > 0,
    };
  } else {
    for (const ch of scopedBank.chapters) {
      const sNeed = singleQuota[ch.id] ?? 0;
      const mNeed = multiQuota[ch.id] ?? 0;
      if (sNeed > 0) {
        const chPool = shuffleArray(singlesByChapter.get(ch.id) ?? [], rng);
        pickedSingles.push(...chPool.slice(0, sNeed));
      }
      if (mNeed > 0) {
        const chPool = shuffleArray(multiplesByChapter.get(ch.id) ?? [], rng);
        pickedMultiples.push(...chPool.slice(0, mNeed));
      }
    }
  }

  const orderedQuestions = [
    ...shuffleArray(pickedSingles, rng),
    ...shuffleArray(pickedMultiples, rng),
  ];

  return {
    questions: orderedQuestions,
    poolSize: { single: totalSingle, multiple: totalMulti },
    singleQuotaByChapter: scopedBank.chapters.map((ch) => ({
      chapterId: ch.id,
      chapterTitle: ch.title,
      count: singleQuota[ch.id] ?? 0,
    })),
    multipleQuotaByChapter: scopedBank.chapters.map((ch) => ({
      chapterId: ch.id,
      chapterTitle: ch.title,
      count: multiQuota[ch.id] ?? 0,
    })),
    ...(composition ? { composition } : {}),
  };
}

export type MultipleChoiceStatus = 'correct' | 'missed' | 'wrong' | 'missed_and_wrong';

export interface MultipleGradeResult {
  isCorrect: boolean;
  status: MultipleChoiceStatus;
  matchedKeys: string[];
  missingKeys: string[];
  wrongKeys: string[];
}

export function gradeMultipleChoice(
  selectedKeys: readonly string[],
  answerKeys: readonly string[],
): MultipleGradeResult {
  const selectedSet = new Set(selectedKeys);
  const answerSet = new Set(answerKeys);

  const matchedKeys = answerKeys.filter((k) => selectedSet.has(k));
  const missingKeys = answerKeys.filter((k) => !selectedSet.has(k));
  const wrongKeys = selectedKeys.filter((k) => !answerSet.has(k));

  const isCorrect = missingKeys.length === 0 && wrongKeys.length === 0;
  let status: MultipleChoiceStatus = 'correct';
  if (!isCorrect) {
    if (wrongKeys.length > 0 && missingKeys.length > 0) {
      status = 'missed_and_wrong';
    } else if (wrongKeys.length > 0) {
      status = 'wrong';
    } else {
      status = 'missed';
    }
  }

  return {
    isCorrect,
    status,
    matchedKeys,
    missingKeys,
    wrongKeys,
  };
}

export function isSingleCorrect(
  selectedKey: string | undefined,
  answerKeys: readonly string[],
): boolean {
  if (!selectedKey || answerKeys.length !== 1) return false;
  return selectedKey === answerKeys[0];
}

export function calculateExamScore(
  singleCorrect: number,
  multipleCorrect: number,
  singlePoints = 1.5,
  multiplePoints = 2.5,
): number {
  return Number((singleCorrect * singlePoints + multipleCorrect * multiplePoints).toFixed(1));
}

export function buildChapterBreakdown(
  questions: readonly Question[],
  items: readonly MockExamItemResult[],
  chapters: readonly ChapterMeta[],
): MockExamChapterStat[] {
  const itemById = new Map(items.map((it) => [it.questionId, it]));
  const map = new Map<string, MockExamChapterStat>();

  for (const ch of chapters) {
    map.set(ch.id, {
      chapterId: ch.id,
      chapterTitle: ch.index === 0 ? '导论' : ch.title,
      total: 0,
      correct: 0,
      wrong: 0,
      unanswered: 0,
    });
  }

  for (const q of questions) {
    const stat = map.get(q.chapterId);
    if (!stat) continue;
    const res = itemById.get(q.id);
    stat.total += 1;
    if (!res || res.userAnswer.length === 0) {
      stat.unanswered = (stat.unanswered ?? 0) + 1;
    } else if (res.isCorrect) {
      stat.correct += 1;
    } else {
      stat.wrong += 1;
    }
  }

  return Array.from(map.values()).filter((s) => s.total > 0);
}
