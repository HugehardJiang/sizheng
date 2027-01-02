import { getCourseConfig } from '../courses/registry';
import type {
  BankFilter,
  BankMeta,
  ChapterMeta,
  CourseBundle,
  CourseId,
  CuratedBankSpec,
  NotePoint,
  Question,
  QuestionRecord,
  QuestionTelemetryStat,
  SectionNote,
  TelemetryValueModelMeta,
} from '../types';
import { buildBankPriorityMap, normalizeStemForDedup, shuffleArray } from './examGenerator';
import { isDueForEbbinghaus } from './storage';

function shortBankName(bankName: string): string {
  return bankName.split('·')[0] || bankName;
}

const DEFAULT_BANK_PRIORITY: Record<string, number> = {
  'mayuan:1jikao': 0,
  'mayuan:moti210': 1,
  'mayuan:103': 2,
  'mayuan:1000': 3,
  'mayuan:curated': Number.MAX_SAFE_INTEGER,
  '1jikao': 0,
  moti210: 1,
  '103': 2,
  '1000': 3,
  curated: Number.MAX_SAFE_INTEGER,
  'xigai:gaoxiao_905': 0,
  'xigai:sizheng': 1,
  'xigai:fzu_meow': 2,
  'xigai:open_exam': 3,
  'xigai:jingxuan': Number.MAX_SAFE_INTEGER,
  gaoxiao_905: 0,
  sizheng: 1,
  fzu_meow: 2,
  open_exam: 3,
  jingxuan: Number.MAX_SAFE_INTEGER,
};

/**
 * Resolve the list of questions belonging to a virtual curated bank (such as `mayuan:curated`)
 * by combining `selectedIds` and `synthesizedQuestionIds` in canonical order.
 */
export function resolveCuratedQuestions(
  questions: readonly Question[],
  curatedBank?: CuratedBankSpec | null,
): Question[] {
  if (!curatedBank) return [];
  const allowed = new Set<string>([
    ...curatedBank.selectedIds,
    ...curatedBank.synthesizedQuestionIds,
  ]);
  return questions.filter((q) => allowed.has(q.id) || q.bankId === curatedBank.bankId);
}

/**
 * Filter a course's question list by a BankFilter ('all', a concrete bankId, or a virtual curated bank).
 */
export function filterQuestionsByBank(
  questions: readonly Question[],
  bankFilter: BankFilter,
  curatedBank?: CuratedBankSpec | null,
): Question[] {
  if (!bankFilter || bankFilter === 'all') return [...questions];
  if (curatedBank && bankFilter === curatedBank.bankId) {
    return resolveCuratedQuestions(questions, curatedBank);
  }
  return questions.filter((q) => q.bankId === bankFilter);
}

/**
 * Filter a CourseBundle's questions for StudyModule according to `activeBank` and `dedupeEnabled`.
 */
export function selectStudyQuestions(
  bundle: Pick<CourseBundle, 'courseId' | 'banks' | 'questions' | 'curatedBank'>,
  activeBank: BankFilter,
  dedupeEnabled: boolean,
  dedupedAll?: Question[],
): Question[] {
  if (activeBank === 'all') {
    if (dedupeEnabled) {
      return dedupedAll ?? dedupeStudyQuestions(bundle.questions, bundle.banks, bundle.courseId);
    }
    return bundle.questions;
  }

  if (bundle.curatedBank && activeBank === bundle.curatedBank.bankId) {
    return resolveCuratedQuestions(bundle.questions, bundle.curatedBank);
  }

  return bundle.questions.filter((q) => q.bankId === activeBank);
}

/**
 * Deduplicate questions across banks by normalized stem + type,
 * prioritizing source banks ahead of curated sprint banks while recording
 * merged source names and preserving canonical chapter/section order.
 */
export function dedupeStudyQuestions(
  questions: readonly Question[],
  banks?: readonly BankMeta[],
  courseId?: CourseId,
): Question[] {
  const priority = buildBankPriorityMap(banks);
  const courseCfg = courseId ? getCourseConfig(courseId) : null;
  const curatedIds = new Set<string>([
    'jingxuan',
    'xigai:jingxuan',
    'curated',
    'mayuan:curated',
    ...(courseCfg?.curatedBankIds ?? []),
    ...(banks?.filter((b) => b.isCurated || b.virtualOnly).map((b) => b.id) ?? []),
  ]);

  const getPriority = (bankId: string): number => {
    if (curatedIds.has(bankId)) return Number.MAX_SAFE_INTEGER;
    if (courseCfg && bankId in courseCfg.bankPriority) return courseCfg.bankPriority[bankId];
    if (bankId in DEFAULT_BANK_PRIORITY) return DEFAULT_BANK_PRIORITY[bankId];
    return priority[bankId] !== undefined ? priority[bankId] + 100 : Number.MAX_SAFE_INTEGER - 1;
  };
  const byOrder = [...questions].sort((a, b) => getPriority(a.bankId) - getPriority(b.bankId));

  const chosenByKey = new Map<string, { primary: Question; banks: string[] }>();

  for (const q of byOrder) {
    const key = `${q.type}:${normalizeStemForDedup(q.stem)}`;
    const shortName = shortBankName(q.bankName);
    const existing = chosenByKey.get(key);
    if (!existing) {
      chosenByKey.set(key, { primary: q, banks: [shortName] });
    } else if (!existing.banks.includes(shortName)) {
      existing.banks.push(shortName);
    }
  }

  const primarySet = new Map<string, Question>();
  for (const entry of chosenByKey.values()) {
    const item =
      entry.banks.length > 1 ? { ...entry.primary, mergedBankNames: entry.banks } : entry.primary;
    primarySet.set(entry.primary.id, item);
  }

  const result: Question[] = [];
  for (const q of questions) {
    const mapped = primarySet.get(q.id);
    if (mapped) result.push(mapped);
  }
  return result;
}

const searchHaystackCache = new WeakMap<readonly Question[], string[]>();

function getSearchHaystacks(questions: readonly Question[]): string[] {
  let haystacks = searchHaystackCache.get(questions);
  if (!haystacks) {
    haystacks = questions.map((q) =>
      [q.stem, q.chapterTitle, q.sectionTitle, q.subTopic ?? '', ...q.options.map((o) => o.text)]
        .join('\n')
        .toLowerCase(),
    );
    searchHaystackCache.set(questions, haystacks);
  }
  return haystacks;
}

export function searchQuestions(
  questions: readonly Question[],
  keyword: string,
  limit = 60,
): Question[] {
  const terms = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  const haystacks = getSearchHaystacks(questions);
  const matches: Question[] = [];
  for (let i = 0; i < questions.length; i++) {
    const haystack = haystacks[i];
    if (terms.every((t) => haystack.includes(t))) {
      matches.push(questions[i]);
      if (matches.length >= limit) break;
    }
  }
  return matches;
}

export interface NotePointSearchHit {
  chapterId: string;
  chapterTitle: string;
  sectionId: string;
  sectionTitle: string;
  pointId: string;
  heading: string;
  plainContent: string;
}

/**
 * Search across all section knowledge notes (stripping {{cloze}} delimiters so terms spanning clozes still match).
 * Matches in point headings are prioritized ahead of body-only matches.
 */
export function searchNotePoints(
  chapters: readonly ChapterMeta[],
  notesMap: Record<string, SectionNote>,
  keyword: string,
  limit = 40,
): NotePointSearchHit[] {
  const terms = keyword.trim().toLowerCase().split(/\s+/).filter(Boolean);
  if (terms.length === 0) return [];

  const headingHits: NotePointSearchHit[] = [];
  const bodyHits: NotePointSearchHit[] = [];

  for (const ch of chapters) {
    for (const sec of ch.sections) {
      const note = notesMap[sec.id];
      if (!note || !note.points || note.points.length === 0) continue;
      const mnemonicsText = (note.mnemonics ?? []).join(' ');

      for (const pt of note.points) {
        const plainContent = pt.content.replace(/\{\{|\}\}/g, '');
        const headingLower = pt.heading.toLowerCase();
        const fullLower =
          `${pt.heading}\n${plainContent}\n${sec.title}\n${ch.title}\n${mnemonicsText}`.toLowerCase();

        if (!terms.every((t) => fullLower.includes(t))) continue;

        const hit: NotePointSearchHit = {
          chapterId: ch.id,
          chapterTitle: ch.title,
          sectionId: sec.id,
          sectionTitle: sec.title,
          pointId: pt.id,
          heading: pt.heading,
          plainContent,
        };

        if (terms.some((t) => headingLower.includes(t))) {
          headingHits.push(hit);
        } else {
          bodyHits.push(hit);
        }
      }
    }
  }

  return [...headingHits, ...bodyHits].slice(0, limit);
}

export interface WeakSectionStat {
  sectionId: string;
  chapterTitle: string;
  sectionTitle: string;
  attempted: number;
  correct: number;
  accuracy: number;
  wrongCount: number;
}

export function computeWeakSections(
  chapters: readonly ChapterMeta[],
  questions: readonly Question[],
  records: Record<string, QuestionRecord>,
): WeakSectionStat[] {
  const bySec = new Map<string, { attempted: number; correct: number; wrongCount: number }>();

  for (const q of questions) {
    const rec = records[q.id];
    if (!rec || rec.attempts === 0) continue;
    let bucket = bySec.get(q.sectionId);
    if (!bucket) {
      bucket = { attempted: 0, correct: 0, wrongCount: 0 };
      bySec.set(q.sectionId, bucket);
    }
    bucket.attempted += 1;
    if (rec.lastResult === 'correct') bucket.correct += 1;
    if (rec.inWrongBook) bucket.wrongCount += 1;
  }

  const stats: WeakSectionStat[] = [];
  for (const ch of chapters) {
    for (const sec of ch.sections) {
      const b = bySec.get(sec.id);
      if (!b || b.attempted === 0) continue;
      const accuracy = Math.round((b.correct / b.attempted) * 100);
      if (accuracy < 100 || b.wrongCount > 0) {
        stats.push({
          sectionId: sec.id,
          chapterTitle: ch.title,
          sectionTitle: sec.title,
          attempted: b.attempted,
          correct: b.correct,
          accuracy,
          wrongCount: b.wrongCount,
        });
      }
    }
  }

  stats.sort((a, b) => {
    if (a.accuracy !== b.accuracy) return a.accuracy - b.accuracy;
    return b.wrongCount - a.wrongCount;
  });

  return stats;
}

function extractBigrams(text: string): Set<string> {
  const cleaned = text.replace(/[\s（）()，。,.、：:？?！!“”"'{}《》—-]/g, '');
  const grams = new Set<string>();
  for (let i = 0; i < cleaned.length - 1; i++) {
    grams.add(cleaned.slice(i, i + 2));
  }
  return grams;
}

export function findRelevantNotePoints(
  question: Question,
  sectionNote: SectionNote | undefined,
): NotePoint[] {
  if (!sectionNote || sectionNote.points.length === 0) return [];

  const explicitIds = question.notePointIds ?? [];
  const explicitRank = new Map<string, number>();
  explicitIds.forEach((id, i) => explicitRank.set(id, i));

  const qText = `${question.stem} ${question.options.map((o) => o.text).join(' ')} ${question.explanation ?? ''}`;
  const qGrams = extractBigrams(qText);

  const scored = sectionNote.points.map((pt, idx) => {
    const rank = explicitRank.get(pt.id);
    if (rank !== undefined) {
      return { pt, idx, explicitOrder: rank, overlap: Number.MAX_SAFE_INTEGER };
    }
    const ptGrams = extractBigrams(`${pt.heading} ${pt.content}`);
    let overlap = 0;
    for (const g of ptGrams) {
      if (qGrams.has(g)) overlap += 1;
    }
    return { pt, idx, explicitOrder: Number.MAX_SAFE_INTEGER, overlap };
  });

  scored.sort((a, b) => {
    if (a.explicitOrder !== b.explicitOrder) return a.explicitOrder - b.explicitOrder;
    if (b.overlap !== a.overlap) return b.overlap - a.overlap;
    return a.idx - b.idx;
  });

  return scored.map((s) => s.pt);
}

export function getMatchedNotePoints(
  question: Question,
  sectionNote: SectionNote | undefined,
): NotePoint[] {
  if (!sectionNote || sectionNote.points.length === 0) return [];

  if (question.notePointIds && question.notePointIds.length > 0) {
    const byId = new Map(sectionNote.points.map((pt) => [pt.id, pt]));
    const exact = question.notePointIds
      .map((id) => byId.get(id))
      .filter((pt): pt is NotePoint => Boolean(pt));
    if (exact.length > 0) return exact;
  }

  const qText = `${question.stem} ${question.options.map((o) => o.text).join(' ')} ${question.explanation ?? ''}`;
  const qGrams = extractBigrams(qText);
  const scored = sectionNote.points.map((pt, idx) => {
    const ptGrams = extractBigrams(`${pt.heading} ${pt.content}`);
    let overlap = 0;
    for (const g of ptGrams) {
      if (qGrams.has(g)) overlap += 1;
    }
    return { pt, idx, overlap };
  });
  scored.sort((a, b) => (b.overlap !== a.overlap ? b.overlap - a.overlap : a.idx - b.idx));

  const positive = scored.filter((s) => s.overlap > 0).slice(0, 2);
  return positive.length > 0 ? positive.map((s) => s.pt) : [scored[0].pt];
}

export interface ChapterValueReadiness {
  status: 'offline' | 'insufficient' | 'ready_no_low' | 'ready';
  chapterReadyCount: number;
  chapterRequiredCount: number;
  chapterTotalCount: number;
  chapterLowValueCount: number;
  chapterGemCount: number;
  sectionLowValueCount: number;
  sectionGemCount: number;
  minAnswers: number;
  minVotes: number;
}

export function computeChapterValueReadiness(
  chapterQuestions: readonly Question[],
  sectionQuestions: readonly Question[],
  telemetryMap: Record<string, QuestionTelemetryStat> | undefined,
  telemetryEnabled: boolean,
  valueModel?: TelemetryValueModelMeta,
): ChapterValueReadiness {
  const minAnswers = valueModel?.minAnswers ?? 10;
  const minVotes = valueModel?.minVotes ?? 5;
  const chapterTotalCount = chapterQuestions.length;
  const chapterRequiredCount =
    chapterTotalCount > 0
      ? Math.min(chapterTotalCount, Math.max(3, Math.ceil(chapterTotalCount * 0.15)))
      : 0;

  if (!telemetryEnabled || !telemetryMap || !valueModel) {
    return {
      status: 'offline',
      chapterReadyCount: 0,
      chapterRequiredCount,
      chapterTotalCount,
      chapterLowValueCount: 0,
      chapterGemCount: 0,
      sectionLowValueCount: 0,
      sectionGemCount: 0,
      minAnswers,
      minVotes,
    };
  }

  let chapterReadyCount = 0;
  let chapterLowValueCount = 0;
  let chapterGemCount = 0;
  for (const q of chapterQuestions) {
    const stat = telemetryMap[q.id];
    if (stat?.valueTier !== undefined) {
      chapterReadyCount += 1;
      if (stat.valueTier === 'low') chapterLowValueCount += 1;
      else if (stat.valueTier === 'gem') chapterGemCount += 1;
    }
  }

  let sectionLowValueCount = 0;
  let sectionGemCount = 0;
  for (const q of sectionQuestions) {
    const stat = telemetryMap[q.id];
    if (stat?.valueTier === 'low') sectionLowValueCount += 1;
    else if (stat?.valueTier === 'gem') sectionGemCount += 1;
  }

  const status: ChapterValueReadiness['status'] =
    chapterTotalCount === 0 || chapterReadyCount < chapterRequiredCount
      ? 'insufficient'
      : chapterLowValueCount > 0
        ? 'ready'
        : 'ready_no_low';

  return {
    status,
    chapterReadyCount,
    chapterRequiredCount,
    chapterTotalCount,
    chapterLowValueCount,
    chapterGemCount,
    sectionLowValueCount,
    sectionGemCount,
    minAnswers,
    minVotes,
  };
}

export function computeRecommendationPriority(
  _q: Question,
  rec: QuestionRecord | undefined,
  stat: QuestionTelemetryStat | undefined,
): number {
  let score = stat?.valueScore ?? 55;
  if (stat?.valueTier === 'gem') score += 16;
  else if (stat?.valueTier === 'low') score -= 30;

  if (rec?.inWrongBook) score += 28;
  else if (!rec || rec.attempts === 0) score += 12;
  else if (rec.lastResult === 'correct') score -= 22;

  return score;
}

export type SectionPracticeFilterMode =
  | 'all'
  | 'unanswered'
  | 'judge'
  | 'single'
  | 'multiple'
  | 'wrong';

export interface SectionPracticeBatchOptions {
  skipLowValue?: boolean;
  recommendSort?: boolean;
  telemetryMap?: Record<string, QuestionTelemetryStat>;
  chapterReady?: boolean;
}

export function buildSectionPracticeBatch(
  sectionQuestions: readonly Question[],
  filterMode: SectionPracticeFilterMode,
  shuffleOrder: boolean,
  records: Record<string, QuestionRecord>,
  rng: () => number = Math.random,
  options?: SectionPracticeBatchOptions,
): Question[] {
  let list: Question[];
  if (filterMode === 'unanswered') {
    list = sectionQuestions.filter((q) => !records[q.id] || records[q.id].attempts === 0);
  } else if (filterMode === 'judge') {
    list = sectionQuestions.filter((q) => q.type === 'judge');
  } else if (filterMode === 'single') {
    list = sectionQuestions.filter((q) => q.type === 'single');
  } else if (filterMode === 'multiple') {
    list = sectionQuestions.filter((q) => q.type === 'multiple');
  } else if (filterMode === 'wrong') {
    list = sectionQuestions.filter((q) => records[q.id]?.inWrongBook);
  } else {
    list = [...sectionQuestions];
  }

  const telemetryMap = options?.telemetryMap;
  if (options?.skipLowValue && options?.chapterReady && telemetryMap) {
    const keptIds = new Set<string>();
    const coveredPoints = new Set<string>();
    const skipped: Question[] = [];

    for (const q of list) {
      const rec = records[q.id];
      const isLow = telemetryMap[q.id]?.valueTier === 'low';
      const personalProtected = Boolean(rec?.inWrongBook || rec?.bookmarked);
      if (!isLow || personalProtected) {
        keptIds.add(q.id);
        for (const pid of q.notePointIds ?? []) {
          coveredPoints.add(pid);
        }
      } else {
        skipped.push(q);
      }
    }

    if (skipped.length > 0) {
      const allPoints = new Set<string>();
      for (const q of list) {
        for (const pid of q.notePointIds ?? []) {
          allPoints.add(pid);
        }
      }
      const candidates = [...skipped].sort(
        (a, b) => (telemetryMap[b.id]?.valueScore ?? 0) - (telemetryMap[a.id]?.valueScore ?? 0),
      );
      for (const pid of allPoints) {
        if (coveredPoints.has(pid)) continue;
        const rescue = candidates.find((q) => (q.notePointIds ?? []).includes(pid));
        if (rescue) {
          keptIds.add(rescue.id);
          for (const rpid of rescue.notePointIds ?? []) {
            coveredPoints.add(rpid);
          }
        }
      }
    }

    list = list.filter((q) => keptIds.has(q.id));
  }

  if (shuffleOrder) {
    return shuffleArray(list, rng);
  }

  if (options?.recommendSort && telemetryMap && list.length > 1) {
    const decorated = list.map((q, idx) => ({
      q,
      idx,
      priority: computeRecommendationPriority(q, records[q.id], telemetryMap[q.id]),
    }));
    decorated.sort((a, b) => (b.priority !== a.priority ? b.priority - a.priority : a.idx - b.idx));
    return decorated.map((d) => d.q);
  }

  return list;
}

export function buildQuickSprintQuestions(
  allQuestions: readonly Question[],
  records: Record<string, QuestionRecord>,
  now = Date.now(),
  limit = 10,
  telemetryMap?: Record<string, QuestionTelemetryStat>,
): Question[] {
  const picked: Question[] = [];
  const seen = new Set<string>();

  const prioritizeTier = (pool: Question[]) => {
    const shuffled = shuffleArray(pool);
    if (!telemetryMap) return shuffled;
    const gems: Question[] = [];
    const normals: Question[] = [];
    for (const q of shuffled) {
      const tier = telemetryMap[q.id]?.valueTier;
      if (tier === 'gem') gems.push(q);
      else if (tier !== 'low') normals.push(q);
    }
    return [...gems, ...normals];
  };

  const addFrom = (pool: Question[]) => {
    for (const q of pool) {
      if (picked.length >= limit) break;
      if (seen.has(q.id)) continue;
      seen.add(q.id);
      picked.push(q);
    }
  };

  addFrom(prioritizeTier(allQuestions.filter((q) => isDueForEbbinghaus(records[q.id], now))));
  addFrom(prioritizeTier(allQuestions.filter((q) => records[q.id]?.inWrongBook)));
  addFrom(
    prioritizeTier(allQuestions.filter((q) => !records[q.id] || records[q.id].attempts === 0)),
  );
  addFrom(prioritizeTier([...allQuestions]));
  if (picked.length < limit) {
    addFrom(shuffleArray(allQuestions));
  }

  return picked;
}
