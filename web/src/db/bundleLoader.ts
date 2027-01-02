import { toCanonicalId } from '../courses/registry';
import { normalizeSeasonalTheme } from '../features/seasonal/types';
import type {
  BankMeta,
  ChapterMeta,
  CourseBundle,
  CourseId,
  CoursePatchesPayload,
  DisputedQuestionInfo,
  KnowledgeNotesFile,
  ManifestCourseEntry,
  Question,
  QuestionPatchEntry,
  SectionNote,
  SiteManifest,
  TextbookExcerpt,
  TextbookPassage,
  TextbookQuote,
  VaultEnvelope,
} from '../types';
import { idbGet, idbPut, STORE_NAMES } from './schema';

interface CachedBundleRecord {
  courseId: string;
  hash: string;
  bundle: CourseBundle;
  cachedAt: number;
}

interface CachedPatchesRecord {
  courseId: string;
  etag: string | null;
  payload: CoursePatchesPayload;
  cachedAt: number;
}

interface CachedVaultRecord {
  courseId: string;
  hash: string;
  envelope: VaultEnvelope;
  cachedAt: number;
}

interface CachedManifestRecord {
  key: 'site_manifest';
  manifest: SiteManifest;
  cachedAt: number;
}

const MANIFEST_KV_KEY = 'site_manifest';

function normalizeManifestEntry(
  id: string,
  raw: Record<string, unknown>,
): ManifestCourseEntry | null {
  const courseId = (typeof raw.id === 'string' && raw.id) || id;
  const bundleHash =
    typeof raw.bundleHash === 'string'
      ? raw.bundleHash
      : typeof raw.hash === 'string'
        ? raw.hash
        : '';
  const rawBundleUrl =
    typeof raw.bundleUrl === 'string'
      ? raw.bundleUrl
      : typeof raw.bundlePath === 'string'
        ? raw.bundlePath
        : bundleHash
          ? `/data/courses/${courseId}/bundle.${bundleHash}.json`
          : '';
  if (!courseId || !rawBundleUrl) return null;

  const vaultHash = typeof raw.vaultHash === 'string' ? raw.vaultHash : undefined;
  const vaultUrl =
    typeof raw.vaultUrl === 'string'
      ? raw.vaultUrl
      : typeof raw.vaultPath === 'string'
        ? raw.vaultPath
        : vaultHash
          ? `/data/courses/${courseId}/vault.${vaultHash}.enc.json`
          : undefined;

  return {
    id: courseId,
    name: typeof raw.name === 'string' ? raw.name : undefined,
    shortName: typeof raw.shortName === 'string' ? raw.shortName : undefined,
    bundleHash: bundleHash || rawBundleUrl,
    bundleUrl: rawBundleUrl.startsWith('/') || rawBundleUrl.startsWith('http')
      ? rawBundleUrl
      : `/${rawBundleUrl.replace(/^\.?\//, '')}`,
    vaultHash,
    vaultUrl: vaultUrl
      ? vaultUrl.startsWith('/') || vaultUrl.startsWith('http')
        ? vaultUrl
        : `/${vaultUrl.replace(/^\.?\//, '')}`
      : undefined,
    bundleBytes: typeof raw.bundleBytes === 'number' ? raw.bundleBytes : undefined,
    vaultBytes: typeof raw.vaultBytes === 'number' ? raw.vaultBytes : undefined,
    questionCount:
      typeof raw.totalQuestions === 'number'
        ? raw.totalQuestions
        : typeof raw.questionCount === 'number'
          ? raw.questionCount
          : undefined,
    curatedCount: typeof raw.curatedCount === 'number' ? raw.curatedCount : undefined,
    vaultQuestionCount:
      typeof raw.vaultQuestionCount === 'number' ? raw.vaultQuestionCount : undefined,
    patchesVersion: typeof raw.patchesVersion === 'number' ? raw.patchesVersion : undefined,
  };
}

export function normalizeManifestPayload(raw: unknown): SiteManifest | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const coursesObj: Record<string, ManifestCourseEntry> = {};

  if (Array.isArray(obj.courses)) {
    for (const item of obj.courses) {
      if (!item || typeof item !== 'object') continue;
      const entry = normalizeManifestEntry('', item as Record<string, unknown>);
      if (entry) coursesObj[entry.id] = entry;
    }
  } else if (obj.courses && typeof obj.courses === 'object') {
    for (const [k, v] of Object.entries(obj.courses as Record<string, unknown>)) {
      if (!v || typeof v !== 'object') continue;
      const entry = normalizeManifestEntry(k, v as Record<string, unknown>);
      if (entry) coursesObj[entry.id] = entry;
    }
  }

  if (Object.keys(coursesObj).length === 0) return null;

  return {
    version: typeof obj.version === 'number' ? obj.version : 1,
    generatedAt: typeof obj.generatedAt === 'string' ? obj.generatedAt : new Date().toISOString(),
    ...(typeof obj.needsSetup === 'boolean' ? { needsSetup: obj.needsSetup } : {}),
    ...(obj.seasonalTheme !== undefined
      ? { seasonalTheme: normalizeSeasonalTheme(obj.seasonalTheme) }
      : {}),
    courses: coursesObj,
  };
}

export async function getCachedSiteManifest(): Promise<SiteManifest | null> {
  const cached = await idbGet<CachedManifestRecord>(STORE_NAMES.KV, MANIFEST_KV_KEY);
  return cached?.manifest ?? null;
}

export async function fetchSiteManifest(): Promise<SiteManifest | null> {
  try {
    const res = await fetch('/api/v1/manifest', {
      method: 'GET',
      cache: 'no-cache',
      credentials: 'same-origin',
    });
    if (res.ok) {
      const json = (await res.json()) as unknown;
      const normalized = normalizeManifestPayload(json);
      if (normalized) {
        await idbPut<CachedManifestRecord>(STORE_NAMES.KV, {
          key: MANIFEST_KV_KEY,
          manifest: { ...normalized, needsSetup: false },
          cachedAt: Date.now(),
        });
        return normalized;
      }
    }
  } catch {
    // Offline fallback below
  }

  // Fallback to static /data/manifest.json if /api/v1/manifest is unavailable
  try {
    const res = await fetch('/data/manifest.json', { cache: 'no-cache' });
    if (res.ok) {
      const json = (await res.json()) as unknown;
      const normalized = normalizeManifestPayload(json);
      if (normalized) {
        await idbPut<CachedManifestRecord>(STORE_NAMES.KV, {
          key: MANIFEST_KV_KEY,
          manifest: { ...normalized, needsSetup: false },
          cachedAt: Date.now(),
        });
        return normalized;
      }
    }
  } catch {
    // ignore
  }

  return getCachedSiteManifest();
}

export function hydrateTextbookQuotes(
  questions: Question[],
  textbookPassages?: Record<string, TextbookPassage>,
): Question[] {
  if (!textbookPassages || Object.keys(textbookPassages).length === 0) {
    return questions;
  }

  return questions.map((q) => {
    const tq = q.textbookQuote;
    if (!tq || tq.mode === 'none' || !Array.isArray(tq.excerpts) || tq.excerpts.length === 0) {
      return q;
    }

    let changed = false;
    const hydratedExcerpts: TextbookExcerpt[] = tq.excerpts.map((ex) => {
      if (ex.none || !Array.isArray(ex.pids) || ex.pids.length === 0) {
        return ex;
      }
      const resolved = ex.pids
        .map((pid) => textbookPassages[pid])
        .filter((p): p is TextbookPassage => Boolean(p && p.text));
      if (resolved.length === 0) {
        return ex;
      }

      const uniqueLocations: string[] = [];
      for (const p of resolved) {
        if (p.location && !uniqueLocations.includes(p.location)) {
          uniqueLocations.push(p.location);
        }
      }
      const location = ex.location ?? uniqueLocations.join(' / ');
      const quote = ex.quote ?? resolved.map((p) => p.text).join('\n');
      changed = true;
      return {
        ...ex,
        location,
        quote,
      };
    });

    if (!changed) return q;
    const nextQuote: TextbookQuote = {
      ...tq,
      excerpts: hydratedExcerpts,
    };
    return {
      ...q,
      textbookQuote: nextQuote,
    };
  });
}

function normalizeCourseBundle(courseId: CourseId, raw: unknown, hash?: string): CourseBundle {
  const obj = raw as Record<string, unknown>;
  const rawNotes = obj.notes;
  let notesMap: Record<string, SectionNote> = {};
  if (rawNotes && typeof rawNotes === 'object') {
    if ('sections' in rawNotes && rawNotes.sections && typeof rawNotes.sections === 'object') {
      notesMap = (rawNotes as KnowledgeNotesFile).sections;
    } else {
      notesMap = rawNotes as Record<string, SectionNote>;
    }
  }

  // Ensure notes keys are canonicalized
  const canonicalNotes: Record<string, SectionNote> = {};
  for (const [k, note] of Object.entries(notesMap)) {
    const cid = toCanonicalId(courseId, note.sectionId || k);
    canonicalNotes[cid] = { ...note, sectionId: cid };
  }

  const banks = Array.isArray(obj.banks) ? (obj.banks as BankMeta[]) : [];
  const chapters = Array.isArray(obj.chapters) ? (obj.chapters as ChapterMeta[]) : [];
  const rawPassages =
    obj.textbookPassages &&
    typeof obj.textbookPassages === 'object' &&
    !Array.isArray(obj.textbookPassages)
      ? (obj.textbookPassages as Record<string, TextbookPassage>)
      : undefined;
  const rawQuestions = Array.isArray(obj.questions) ? (obj.questions as Question[]) : [];
  const questions = hydrateTextbookQuotes(rawQuestions, rawPassages);

  const rawCurated = obj.curatedBank as
    | { bankId?: string; selectedIds?: string[]; synthesizedQuestionIds?: string[] }
    | null
    | undefined;
  const curatedBank =
    rawCurated && typeof rawCurated === 'object' && typeof rawCurated.bankId === 'string'
      ? {
          bankId: rawCurated.bankId,
          selectedIds: Array.isArray(rawCurated.selectedIds) ? rawCurated.selectedIds : [],
          synthesizedQuestionIds: Array.isArray(rawCurated.synthesizedQuestionIds)
            ? rawCurated.synthesizedQuestionIds
            : [],
        }
      : null;

  return {
    courseId,
    courseName: typeof obj.courseName === 'string' ? obj.courseName : undefined,
    shortName: typeof obj.shortName === 'string' ? obj.shortName : undefined,
    hash: hash ?? (typeof obj.hash === 'string' ? obj.hash : undefined),
    generatedAt:
      typeof obj.generatedAt === 'string'
        ? obj.generatedAt
        : ((obj.meta as { generatedAt?: string } | undefined)?.generatedAt ??
          new Date().toISOString()),
    meta: obj.meta as CourseBundle['meta'],
    banks,
    chapters,
    questions,
    notes: canonicalNotes,
    ...(rawPassages ? { textbookPassages: rawPassages } : {}),
    curatedBank,
  };
}

export async function getCachedCourseBundle(courseId: CourseId): Promise<CachedBundleRecord | null> {
  return idbGet<CachedBundleRecord>(STORE_NAMES.COURSE_BUNDLES, courseId);
}

export async function loadCourseBundle(
  courseId: CourseId,
  manifest?: SiteManifest | null,
): Promise<{ bundle: CourseBundle; fromCache: boolean }> {
  const cached = await getCachedCourseBundle(courseId);
  const resolvedManifest = manifest ?? (await fetchSiteManifest());
  const entry = resolvedManifest?.courses[courseId];

  if (!entry) {
    if (cached) {
      return { bundle: cached.bundle, fromCache: true };
    }
    throw new Error(`未找到科目 ${courseId} 的题库清单，请检查网络连接`);
  }

  if (cached && cached.hash === entry.bundleHash) {
    return { bundle: cached.bundle, fromCache: true };
  }

  try {
    const res = await fetch(entry.bundleUrl, {
      method: 'GET',
      cache: 'force-cache',
      credentials: 'same-origin',
    });
    if (!res.ok) {
      throw new Error(`HTTP ${res.status}`);
    }
    const raw = (await res.json()) as unknown;
    const bundle = normalizeCourseBundle(courseId, raw, entry.bundleHash);
    await idbPut<CachedBundleRecord>(STORE_NAMES.COURSE_BUNDLES, {
      courseId,
      hash: entry.bundleHash,
      bundle,
      cachedAt: Date.now(),
    });
    return { bundle, fromCache: false };
  } catch (err) {
    if (cached) {
      return { bundle: cached.bundle, fromCache: true };
    }
    throw err instanceof Error ? err : new Error(`加载科目 ${courseId} 题库失败`);
  }
}

export function emptyPatchesPayload(courseId: CourseId): CoursePatchesPayload {
  return {
    courseId,
    version: 0,
    patches: {},
    disputed: {},
    openCounts: {},
  };
}

function normalizePatchesResponse(courseId: CourseId, raw: unknown): CoursePatchesPayload {
  if (!raw || typeof raw !== 'object') return emptyPatchesPayload(courseId);
  const obj = raw as Record<string, unknown>;
  const patches: Record<string, QuestionPatchEntry> = {};

  if (obj.patches && typeof obj.patches === 'object' && !Array.isArray(obj.patches)) {
    for (const [qid, val] of Object.entries(obj.patches as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const entry = val as Record<string, unknown>;
      const fields =
        entry.fields && typeof entry.fields === 'object'
          ? (entry.fields as QuestionPatchEntry['fields'])
          : (entry as unknown as QuestionPatchEntry['fields']);
      patches[qid] = {
        patchVersion: typeof entry.patchVersion === 'number' ? entry.patchVersion : 0,
        updatedAt: typeof entry.updatedAt === 'number' ? entry.updatedAt : Date.now(),
        fields,
      };
    }
  }

  const disputed: Record<string, DisputedQuestionInfo> = {};
  if (obj.disputed && typeof obj.disputed === 'object' && !Array.isArray(obj.disputed)) {
    for (const [qid, val] of Object.entries(obj.disputed as Record<string, unknown>)) {
      if (!val || typeof val !== 'object') continue;
      const d = val as Record<string, unknown>;
      disputed[qid] = {
        reportCount: typeof d.reportCount === 'number' ? d.reportCount : 3,
        topCategory: typeof d.topCategory === 'string' ? d.topCategory : undefined,
      };
    }
  }

  const openCounts: Record<string, number> = {};
  if (obj.openCounts && typeof obj.openCounts === 'object' && !Array.isArray(obj.openCounts)) {
    for (const [qid, val] of Object.entries(obj.openCounts as Record<string, unknown>)) {
      if (typeof val === 'number' && val > 0) {
        openCounts[qid] = val;
      }
    }
  }

  return {
    courseId,
    version: typeof obj.version === 'number' ? obj.version : 0,
    generatedAt: typeof obj.generatedAt === 'number' ? obj.generatedAt : undefined,
    patches,
    disputed,
    openCounts,
  };
}

export async function fetchCoursePatches(
  courseId: CourseId,
  options?: { force?: boolean },
): Promise<CoursePatchesPayload> {
  const cached = await idbGet<CachedPatchesRecord>(STORE_NAMES.COURSE_PATCHES, courseId);

  try {
    const headers: Record<string, string> = {};
    if (!options?.force && cached?.etag) {
      headers['If-None-Match'] = cached.etag;
    }

    const res = await fetch(`/api/v1/courses/${encodeURIComponent(courseId)}/patches`, {
      method: 'GET',
      cache: 'no-cache',
      credentials: 'same-origin',
      headers,
    });

    if (res.status === 304 && cached) {
      return cached.payload;
    }

    if (res.ok) {
      const json = (await res.json()) as unknown;
      const payload = normalizePatchesResponse(courseId, json);
      const etag = res.headers.get('ETag');
      await idbPut<CachedPatchesRecord>(STORE_NAMES.COURSE_PATCHES, {
        courseId,
        etag,
        payload,
        cachedAt: Date.now(),
      });
      return payload;
    }
  } catch {
    // Offline fallback below
  }

  return cached?.payload ?? emptyPatchesPayload(courseId);
}

/**
 * Pure function: overlay live hot-patches onto an immutable CourseBundle in memory.
 * Supports overriding stem, options, answer, answerStr, explanation, answerNote, sectionId,
 * and soft-hiding questions via hidden: true while keeping chapter/section/bank/meta counts accurate.
 */
export function applyPatchesToBundle(
  bundle: CourseBundle,
  patchesPayload: CoursePatchesPayload | null | undefined,
): CourseBundle {
  if (!patchesPayload || Object.keys(patchesPayload.patches).length === 0) {
    return bundle;
  }

  const sectionLookup = new Map<
    string,
    { chapterId: string; chapterTitle: string; sectionTitle: string }
  >();
  for (const ch of bundle.chapters) {
    for (const sec of ch.sections) {
      sectionLookup.set(sec.id, {
        chapterId: ch.id,
        chapterTitle: ch.title,
        sectionTitle: sec.title,
      });
    }
  }

  let structuralChange = false;
  const patchedQuestions: Question[] = [];

  for (const q of bundle.questions) {
    const patch = patchesPayload.patches[q.id];
    if (!patch || !patch.fields) {
      patchedQuestions.push(q);
      continue;
    }

    const f = patch.fields;
    if (f.hidden) {
      structuralChange = true;
      continue;
    }

    let nextChapterId = q.chapterId;
    let nextChapterTitle = q.chapterTitle;
    let nextSectionId = q.sectionId;
    let nextSectionTitle = q.sectionTitle;

    if (f.sectionId && f.sectionId !== q.sectionId) {
      const targetSec = sectionLookup.get(f.sectionId);
      nextSectionId = f.sectionId;
      if (targetSec) {
        nextChapterId = targetSec.chapterId;
        nextChapterTitle = targetSec.chapterTitle;
        nextSectionTitle = targetSec.sectionTitle;
      }
      structuralChange = true;
    }

    const nextAnswer = f.answer ?? q.answer;
    const nextAnswerStr =
      f.answerStr ??
      (f.answer
        ? q.type === 'judge'
          ? f.answer[0] === 'T'
            ? '对'
            : f.answer[0] === 'F'
              ? '错'
              : f.answer.join('')
          : f.answer.join('')
        : q.answerStr);

    patchedQuestions.push({
      ...q,
      stem: f.stem ?? q.stem,
      options: f.options ?? q.options,
      answer: nextAnswer,
      answerStr: nextAnswerStr,
      explanation: f.explanation !== undefined ? f.explanation : q.explanation,
      answerNote: f.answerNote !== undefined ? f.answerNote : q.answerNote,
      sectionId: nextSectionId,
      sectionTitle: nextSectionTitle,
      chapterId: nextChapterId,
      chapterTitle: nextChapterTitle,
      patched: true,
    });
  }

  if (!structuralChange) {
    return {
      ...bundle,
      questions: patchedQuestions,
    };
  }

  // Recompute bank, section, and meta counts cleanly when questions are hidden or moved
  const bankCounts = new Map<string, { judge: number; single: number; multiple: number }>();
  const secCounts = new Map<string, { judge: number; single: number; multiple: number }>();
  let totalJudge = 0;
  let totalSingle = 0;
  let totalMultiple = 0;

  for (const q of patchedQuestions) {
    const b = bankCounts.get(q.bankId) ?? { judge: 0, single: 0, multiple: 0 };
    const s = secCounts.get(q.sectionId) ?? { judge: 0, single: 0, multiple: 0 };
    if (q.type === 'judge') {
      b.judge += 1;
      s.judge += 1;
      totalJudge += 1;
    } else if (q.type === 'single') {
      b.single += 1;
      s.single += 1;
      totalSingle += 1;
    } else {
      b.multiple += 1;
      s.multiple += 1;
      totalMultiple += 1;
    }
    bankCounts.set(q.bankId, b);
    secCounts.set(q.sectionId, s);
  }

  const nextBanks: BankMeta[] = bundle.banks.map((bank) => {
    if (bank.virtualOnly || bank.isCurated) return bank;
    const counts = bankCounts.get(bank.id) ?? { judge: 0, single: 0, multiple: 0 };
    return {
      ...bank,
      judgeCount: counts.judge,
      singleCount: counts.single,
      multipleCount: counts.multiple,
      totalCount: counts.judge + counts.single + counts.multiple,
    };
  });

  const nextChapters: ChapterMeta[] = bundle.chapters.map((ch) => ({
    ...ch,
    sections: ch.sections.map((sec) => {
      const c = secCounts.get(sec.id) ?? { judge: 0, single: 0, multiple: 0 };
      return {
        ...sec,
        judgeCount: c.judge,
        singleCount: c.single,
        multipleCount: c.multiple,
        totalCount: c.judge + c.single + c.multiple,
      };
    }),
  }));

  return {
    ...bundle,
    banks: nextBanks,
    chapters: nextChapters,
    questions: patchedQuestions,
    meta: {
      ...bundle.meta,
      totalQuestions: patchedQuestions.length,
      judgeCount: totalJudge,
      singleCount: totalSingle,
      multipleCount: totalMultiple,
    },
  };
}

export async function loadCourseVaultEnvelope(
  courseId: CourseId,
  manifest?: SiteManifest | null,
): Promise<VaultEnvelope | null> {
  const cached = await idbGet<CachedVaultRecord>(STORE_NAMES.VAULT_ENVELOPES, courseId);
  const resolvedManifest = manifest ?? (await fetchSiteManifest());
  const entry = resolvedManifest?.courses[courseId];

  if (!entry?.vaultUrl) {
    return cached?.envelope ?? null;
  }

  if (cached && entry.vaultHash && cached.hash === entry.vaultHash) {
    return cached.envelope;
  }

  try {
    const res = await fetch(entry.vaultUrl, {
      method: 'GET',
      cache: 'force-cache',
      credentials: 'same-origin',
    });
    if (!res.ok) return cached?.envelope ?? null;
    const envelope = (await res.json()) as VaultEnvelope;
    await idbPut<CachedVaultRecord>(STORE_NAMES.VAULT_ENVELOPES, {
      courseId,
      hash: entry.vaultHash ?? entry.vaultUrl,
      envelope,
      cachedAt: Date.now(),
    });
    return envelope;
  } catch {
    return cached?.envelope ?? null;
  }
}
