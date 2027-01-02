import {
  DEFAULT_COURSE_ID,
  computeNextJanExamDate,
  extractCourseId,
  isKnownCourseId,
  toCanonicalId,
} from '../courses/registry';
import {
  clearCourseVaultKey,
  getCoursePrefs,
  getLocalProgressSnapshot,
  loadAllCoursePrefs,
  loadAllVaultKeys,
  persistProgressSnapshot,
  saveCoursePrefs,
  saveCourseVaultKey,
} from '../db/progressStore';
import type { MockExamComposition } from './examGenerator';
import type {
  BackupPayload,
  BankFilter,
  CourseId,
  CoursePrefs,
  KnownCourseId,
  MockExamRecord,
  QuestionRecord,
  QuestionVote,
  SectionNote,
  ThemeMode,
  WrongBookMode,
} from '../types';

export const STORAGE_KEYS = {
  RECORDS: 'sizheng_v1_records',
  EXAM_HISTORY: 'sizheng_v1_exam_history',
  CUSTOM_NOTES: 'sizheng_v1_custom_notes',
  COURSE_PREFS: 'sizheng_v1_course_prefs',
  VAULT_KEYS: 'sizheng_v1_vault_keys',
  ACTIVE_COURSE: 'sizheng_v1_active_course',
  THEME: 'sizheng_v1_theme',
  DAILY_STATS: 'sizheng_v1_daily_stats',
  MASTERED_POINTS: 'sizheng_v1_mastered_points',
  SOUND_ENABLED: 'sizheng_v1_sound_enabled',
  DEDUPE_ENABLED: 'sizheng_v1_dedupe',
  AUTO_ADVANCE: 'sizheng_v1_auto_advance',
  SHUFFLE_OPTIONS: 'sizheng_v1_shuffle_options',
  SECTION_CURSORS: 'sizheng_v1_section_cursors',
  SIDE_ISLAND: 'sizheng_v1_side_island',
  ZEN_MODE: 'sizheng_v1_zen_mode',
  FONT_SCALE: 'sizheng_v1_font_scale',
  SCRATCHPAD: 'sizheng_v1_scratchpad',
  ONBOARDING_SEEN: 'sizheng_v1_onboarding_seen',
  QUESTION_VOTES: 'sizheng_v1_question_votes',
  SKIP_LOW_VALUE: 'sizheng_v1_skip_low_value',
  WRONG_BOOK_MODE: 'sizheng_v1_wrong_book_mode',
  COMMUNITY_PROMPT_SEEN: 'sizheng_v1_qq_group_1140860209_seen',
  MOCK_PRIORITY_MODE: 'sizheng_v1_mock_priority_mode',
  MOCK_CUSTOM_CONFIG: 'sizheng_v1_mock_custom_config',
  MOCK_DRAFT: 'sizheng_v1_mock_draft',
  REVIEW_BANK_FILTER: 'sizheng_v1_review_bank_filter',
} as const;

export const QQ_GROUP_NUMBER = '1140860209';

export const WRONG_BOOK_SPACED_GAP_MS = 30 * 60 * 1000;

export type FontScale = 'normal' | 'large' | 'xlarge';

export const EBBINGHAUS_INTERVALS_MS = [
  5 * 60 * 1000,
  30 * 60 * 1000,
  12 * 60 * 60 * 1000,
  24 * 60 * 60 * 1000,
  48 * 60 * 60 * 1000,
  96 * 60 * 60 * 1000,
  168 * 60 * 60 * 1000,
] as const;

export const EBBINGHAUS_STAGE_LABELS = [
  '5 分钟后',
  '30 分钟后',
  '12 小时后',
  '1 天后',
  '2 天后',
  '4 天后',
  '7 天后',
] as const;

export type StorageErrorReason = 'quota' | 'unknown';
export type StorageErrorListener = (error: { key: string; reason: StorageErrorReason }) => void;

const storageErrorListeners = new Set<StorageErrorListener>();

export function onStorageError(listener: StorageErrorListener): () => void {
  storageErrorListeners.add(listener);
  return () => {
    storageErrorListeners.delete(listener);
  };
}

function isQuotaError(err: unknown): boolean {
  if (!err || typeof err !== 'object') return false;
  const e = err as { name?: string; code?: number };
  return (
    e.name === 'QuotaExceededError' ||
    e.name === 'NS_ERROR_DOM_QUOTA_REACHED' ||
    e.code === 22 ||
    e.code === 1014
  );
}

function notifyStorageError(key: string, err: unknown): void {
  const reason: StorageErrorReason = isQuotaError(err) ? 'quota' : 'unknown';
  for (const listener of storageErrorListeners) {
    try {
      listener({ key, reason });
    } catch {
      // ignore
    }
  }
}

function safeReadJson<T>(key: string, fallback: T): T {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeSetString(key: string, value: string): void {
  try {
    localStorage.setItem(key, value);
  } catch (err) {
    notifyStorageError(key, err);
  }
}

function safeWriteJson<T>(key: string, value: T): void {
  try {
    localStorage.setItem(key, JSON.stringify(value));
  } catch (err) {
    notifyStorageError(key, err);
  }
}

export function loadActiveCourse(): KnownCourseId {
  try {
    const stored = localStorage.getItem(STORAGE_KEYS.ACTIVE_COURSE);
    if (isKnownCourseId(stored)) return stored;
  } catch {
    // ignore
  }
  return DEFAULT_COURSE_ID;
}

export function saveActiveCourse(courseId: KnownCourseId): void {
  safeSetString(STORAGE_KEYS.ACTIVE_COURSE, courseId);
}

export function loadRecords(): Record<string, QuestionRecord> {
  return getLocalProgressSnapshot().records;
}

export function saveRecords(records: Record<string, QuestionRecord>): void {
  persistProgressSnapshot({ records });
}

export function loadExamHistory(): MockExamRecord[] {
  return getLocalProgressSnapshot().examHistory;
}

export function saveExamHistory(history: MockExamRecord[]): void {
  persistProgressSnapshot({ examHistory: history });
}

export function loadCustomNotes(): Record<string, SectionNote> {
  return getLocalProgressSnapshot().customNotes;
}

export function saveCustomNotes(notes: Record<string, SectionNote>): void {
  persistProgressSnapshot({ customNotes: notes });
}

export function loadTheme(): ThemeMode {
  try {
    const stored =
      localStorage.getItem(STORAGE_KEYS.THEME) ??
      localStorage.getItem('xigai_prep_v1_theme') ??
      localStorage.getItem('mayuan_prep_v1_theme');
    if (stored === 'dark' || stored === 'light') return stored;
    if (
      typeof window !== 'undefined' &&
      window.matchMedia?.('(prefers-color-scheme: dark)').matches
    ) {
      return 'dark';
    }
  } catch {
    // ignore
  }
  return 'light';
}

export function saveTheme(theme: ThemeMode): void {
  safeSetString(STORAGE_KEYS.THEME, theme);
}

export function getDefaultExamDate(): string {
  return computeNextJanExamDate(6);
}

export function loadExamDate(courseId: CourseId = DEFAULT_COURSE_ID): string {
  return getCoursePrefs(courseId).examDate;
}

export function saveExamDate(dateStr: string, courseId: CourseId = DEFAULT_COURSE_ID): void {
  const pref = getCoursePrefs(courseId);
  saveCoursePrefs({ ...pref, examDate: dateStr });
}

export function loadLastSection(courseId: CourseId, fallback?: string): string {
  const pref = getCoursePrefs(courseId);
  return pref.lastSectionId || fallback || `${courseId}:ch0-s1`;
}

export function saveLastSection(sectionId: string, courseId: CourseId): void {
  const pref = getCoursePrefs(courseId);
  saveCoursePrefs({ ...pref, lastSectionId: sectionId });
}

export function loadActiveBank(courseId: CourseId, fallback: BankFilter = 'all'): BankFilter {
  const pref = getCoursePrefs(courseId);
  return pref.activeBank || fallback;
}

export function saveActiveBank(bank: BankFilter, courseId: CourseId): void {
  const pref = getCoursePrefs(courseId);
  saveCoursePrefs({ ...pref, activeBank: bank });
}

export interface RecordAnswerOutcome {
  nextRecords: Record<string, QuestionRecord>;
  record: QuestionRecord;
  removedFromWrongBook: boolean;
  addedToWrongBook: boolean;
  awaitingSpacedConfirm: boolean;
  spacedRemainingMin: number;
}

export function getWrongBookCooldownRemainingMs(
  record: QuestionRecord | undefined,
  now = Date.now(),
): number {
  if (!record || !record.inWrongBook || record.consecutiveCorrect < 1) return 0;
  const anchor = record.lastCorrectAt ?? record.lastAttemptAt;
  if (!anchor) return 0;
  return Math.max(0, WRONG_BOOK_SPACED_GAP_MS - (now - anchor));
}

export function applyAnswerRecord(
  records: Record<string, QuestionRecord>,
  questionId: string,
  isCorrect: boolean,
  durationSec?: number,
  now = Date.now(),
  wrongBookMode: WrongBookMode = 'spaced',
): RecordAnswerOutcome {
  const prev = records[questionId];
  const wasInWrongBook = prev?.inWrongBook ?? false;
  const courseId = prev?.courseId ?? extractCourseId(questionId) ?? undefined;

  let nextRecord: QuestionRecord;
  let removedFromWrongBook = false;
  let addedToWrongBook = false;
  let awaitingSpacedConfirm = false;
  let spacedRemainingMin = 0;

  if (isCorrect) {
    const nextConsecutive = (prev?.consecutiveCorrect ?? 0) + 1;
    const prevStage = prev?.ebbinghausStage ?? 0;
    const nextStage = prev ? Math.min(prevStage + 1, EBBINGHAUS_INTERVALS_MS.length - 1) : 2;
    const nextReviewAt = now + EBBINGHAUS_INTERVALS_MS[nextStage];

    const anchorTs =
      prev?.lastCorrectAt ?? (prev && prev.consecutiveCorrect > 0 ? prev.lastAttemptAt : null);

    let nextInWrongBook = wasInWrongBook;
    let nextLastCorrectAt: number | null = now;

    if (wasInWrongBook && nextConsecutive >= 2) {
      if (wrongBookMode === 'spaced') {
        const elapsed = anchorTs !== null ? now - anchorTs : WRONG_BOOK_SPACED_GAP_MS;
        if (elapsed >= WRONG_BOOK_SPACED_GAP_MS) {
          nextInWrongBook = false;
          removedFromWrongBook = true;
        } else {
          awaitingSpacedConfirm = true;
          spacedRemainingMin = Math.max(1, Math.ceil((WRONG_BOOK_SPACED_GAP_MS - elapsed) / 60000));
          nextLastCorrectAt = anchorTs;
        }
      }
    } else if (wasInWrongBook && anchorTs !== null && nextConsecutive > 1) {
      nextLastCorrectAt = anchorTs;
    }

    nextRecord = {
      questionId,
      ...(courseId ? { courseId } : {}),
      attempts: (prev?.attempts ?? 0) + 1,
      correctCount: (prev?.correctCount ?? 0) + 1,
      wrongCount: prev?.wrongCount ?? 0,
      consecutiveCorrect: nextConsecutive,
      inWrongBook: nextInWrongBook,
      bookmarked: prev?.bookmarked ?? false,
      bookmarkUpdatedAt: prev?.bookmarkUpdatedAt,
      ebbinghausStage: nextStage,
      nextReviewAt,
      lastAttemptAt: now,
      lastCorrectAt: nextLastCorrectAt,
      lastWrongAt: prev?.lastWrongAt ?? null,
      lastResult: 'correct',
      lastDurationSec: durationSec,
    };
  } else {
    addedToWrongBook = !wasInWrongBook;
    nextRecord = {
      questionId,
      ...(courseId ? { courseId } : {}),
      attempts: (prev?.attempts ?? 0) + 1,
      correctCount: prev?.correctCount ?? 0,
      wrongCount: (prev?.wrongCount ?? 0) + 1,
      consecutiveCorrect: 0,
      inWrongBook: true,
      bookmarked: prev?.bookmarked ?? false,
      bookmarkUpdatedAt: prev?.bookmarkUpdatedAt,
      ebbinghausStage: 0,
      nextReviewAt: now + EBBINGHAUS_INTERVALS_MS[0],
      lastAttemptAt: now,
      lastCorrectAt: null,
      lastWrongAt: now,
      lastResult: 'wrong',
      lastDurationSec: durationSec,
    };
  }

  return {
    nextRecords: {
      ...records,
      [questionId]: nextRecord,
    },
    record: nextRecord,
    removedFromWrongBook,
    addedToWrongBook,
    awaitingSpacedConfirm,
    spacedRemainingMin,
  };
}

export function toggleBookmarkRecord(
  records: Record<string, QuestionRecord>,
  questionId: string,
  now = Date.now(),
): Record<string, QuestionRecord> {
  const prev = records[questionId];
  const nextBookmarked = !(prev?.bookmarked ?? false);
  const courseId = prev?.courseId ?? extractCourseId(questionId) ?? undefined;
  const next: QuestionRecord = prev
    ? { ...prev, bookmarked: nextBookmarked, bookmarkUpdatedAt: now }
    : {
        questionId,
        ...(courseId ? { courseId } : {}),
        attempts: 0,
        correctCount: 0,
        wrongCount: 0,
        consecutiveCorrect: 0,
        inWrongBook: false,
        bookmarked: nextBookmarked,
        bookmarkUpdatedAt: now,
        ebbinghausStage: 0,
        nextReviewAt: null,
        lastAttemptAt: now,
        lastWrongAt: null,
        lastResult: 'correct',
      };
  return {
    ...records,
    [questionId]: next,
  };
}

export function isDueForEbbinghaus(record: QuestionRecord | undefined, now = Date.now()): boolean {
  if (!record || !record.nextReviewAt) return false;
  if (record.inWrongBook) return record.nextReviewAt <= now;
  return record.wrongCount > 0 && record.nextReviewAt <= now;
}

export function buildBackupPayload(params: {
  examDate: string;
  courseId?: CourseId;
  coursePrefs?: Record<string, CoursePrefs>;
  records: Record<string, QuestionRecord>;
  examHistory: MockExamRecord[];
  customNotes: Record<string, SectionNote>;
}): BackupPayload {
  return {
    app: 'sizheng',
    version: 2,
    exportedAt: new Date().toISOString(),
    courseId: params.courseId,
    examDate: params.examDate,
    coursePrefs: params.coursePrefs ?? loadAllCoursePrefs(),
    records: params.records,
    examHistory: params.examHistory,
    customNotes: params.customNotes,
  };
}

/**
 * Validate and parse unified `sizheng` backups as well as legacy `xigai-exam-prep`
 * and `mayuan-exam-prep` backups (auto-namespacing legacy IDs cleanly).
 */
export function validateAndParseBackup(rawJson: string): BackupPayload {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    throw new Error('JSON 格式无效，请检查备份文件内容');
  }

  if (!parsed || typeof parsed !== 'object') {
    throw new Error('备份文件结构无效');
  }
  const obj = parsed as Record<string, unknown>;
  const app = obj.app;
  if (app !== 'sizheng' && app !== 'xigai-exam-prep' && app !== 'mayuan-exam-prep') {
    throw new Error('不是《布谷思政通》或旧版马原/习概的有效备份文件（缺少 app 标识）');
  }
  if (!obj.records || typeof obj.records !== 'object' || Array.isArray(obj.records)) {
    throw new Error('备份文件缺少做题记录 (records)');
  }

  const legacyCourse: KnownCourseId | undefined =
    app === 'xigai-exam-prep' ? 'xigai' : app === 'mayuan-exam-prep' ? 'mayuan' : undefined;

  const rawRecords = obj.records as Record<string, QuestionRecord>;
  const records: Record<string, QuestionRecord> = {};
  for (const [k, rec] of Object.entries(rawRecords)) {
    const qid = legacyCourse ? toCanonicalId(legacyCourse, rec.questionId || k) : rec.questionId || k;
    records[qid] = {
      ...rec,
      questionId: qid,
      ...(legacyCourse ? { courseId: legacyCourse } : {}),
    };
  }

  const rawExams = Array.isArray(obj.examHistory) ? (obj.examHistory as MockExamRecord[]) : [];
  const examHistory: MockExamRecord[] = legacyCourse
    ? rawExams.map((ex) => ({
        ...ex,
        courseId: legacyCourse,
        chapterStats: (ex.chapterStats ?? []).map((cs) => ({
          ...cs,
          chapterId: toCanonicalId(legacyCourse, cs.chapterId),
        })),
        items: (ex.items ?? []).map((it) => ({
          ...it,
          questionId: toCanonicalId(legacyCourse, it.questionId),
        })),
      }))
    : rawExams;

  const rawNotes =
    obj.customNotes && typeof obj.customNotes === 'object' && !Array.isArray(obj.customNotes)
      ? (obj.customNotes as Record<string, SectionNote>)
      : {};
  const customNotes: Record<string, SectionNote> = {};
  for (const [sid, note] of Object.entries(rawNotes)) {
    const canonicalSid = legacyCourse ? toCanonicalId(legacyCourse, note.sectionId || sid) : sid;
    customNotes[canonicalSid] = {
      ...note,
      sectionId: canonicalSid,
    };
  }

  const coursePrefs =
    obj.coursePrefs && typeof obj.coursePrefs === 'object' && !Array.isArray(obj.coursePrefs)
      ? (obj.coursePrefs as Record<string, CoursePrefs>)
      : undefined;

  return {
    app,
    version: typeof obj.version === 'number' ? obj.version : 1,
    exportedAt: typeof obj.exportedAt === 'string' ? obj.exportedAt : new Date().toISOString(),
    courseId: legacyCourse ?? (typeof obj.courseId === 'string' ? obj.courseId : undefined),
    examDate: typeof obj.examDate === 'string' ? obj.examDate : getDefaultExamDate(),
    coursePrefs,
    records,
    examHistory,
    customNotes,
  };
}

export function formatRelativeTime(timestamp: number, now = Date.now()): string {
  const diff = timestamp - now;
  const absMin = Math.round(Math.abs(diff) / 60000);
  if (absMin < 1) return diff >= 0 ? '即将到期' : '刚刚到期';
  if (absMin < 60) return diff >= 0 ? `${absMin} 分钟后` : `已过期 ${absMin} 分钟`;
  const absHr = Math.round(absMin / 60);
  if (absHr < 48) return diff >= 0 ? `${absHr} 小时后` : `已过期 ${absHr} 小时`;
  const absDay = Math.round(absHr / 24);
  return diff >= 0 ? `${absDay} 天后` : `已过期 ${absDay} 天`;
}

export interface DailyStats {
  date: string;
  answered: number;
  correct: number;
  streakDays: number;
  lastStudyDate: string | null;
  dailyGoal: number;
  bestCombo: number;
}

export function getLocalDateKey(now = new Date()): string {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function getYesterdayKey(todayKey: string): string {
  const [y, m, d] = todayKey.split('-').map(Number);
  const dt = new Date(y, m - 1, d - 1);
  return getLocalDateKey(dt);
}

export function loadDailyStats(now = new Date()): DailyStats {
  const today = getLocalDateKey(now);
  const yesterday = getYesterdayKey(today);
  const fallback: DailyStats = {
    date: today,
    answered: 0,
    correct: 0,
    streakDays: 0,
    lastStudyDate: null,
    dailyGoal: 30,
    bestCombo: 0,
  };

  const saved = safeReadJson<Partial<DailyStats> | null>(STORAGE_KEYS.DAILY_STATS, null);
  if (!saved) return fallback;

  const dailyGoal =
    typeof saved.dailyGoal === 'number' && saved.dailyGoal > 0 ? saved.dailyGoal : 30;
  const bestCombo = typeof saved.bestCombo === 'number' ? saved.bestCombo : 0;
  const lastStudyDate = typeof saved.lastStudyDate === 'string' ? saved.lastStudyDate : null;
  const prevStreak = typeof saved.streakDays === 'number' ? saved.streakDays : 0;

  if (saved.date === today) {
    return {
      date: today,
      answered: typeof saved.answered === 'number' ? saved.answered : 0,
      correct: typeof saved.correct === 'number' ? saved.correct : 0,
      streakDays: prevStreak,
      lastStudyDate,
      dailyGoal,
      bestCombo,
    };
  }

  const preservedStreak = lastStudyDate === yesterday ? prevStreak : 0;
  return {
    date: today,
    answered: 0,
    correct: 0,
    streakDays: preservedStreak,
    lastStudyDate,
    dailyGoal,
    bestCombo,
  };
}

export function saveDailyStats(stats: DailyStats): void {
  safeWriteJson(STORAGE_KEYS.DAILY_STATS, stats);
}

export function recordDailyActivity(
  stats: DailyStats,
  isCorrect: boolean,
  combo = 0,
  now = new Date(),
): { nextStats: DailyStats; justReachedDailyGoal: boolean } {
  const today = getLocalDateKey(now);
  const yesterday = getYesterdayKey(today);

  const isSameDay = stats.date === today;
  const baseAnswered = isSameDay ? stats.answered : 0;
  const baseCorrect = isSameDay ? stats.correct : 0;

  let nextStreak = stats.streakDays;
  if (stats.lastStudyDate !== today) {
    nextStreak = stats.lastStudyDate === yesterday ? stats.streakDays + 1 : 1;
  }

  const nextAnswered = baseAnswered + 1;
  const nextCorrect = baseCorrect + (isCorrect ? 1 : 0);
  const justReachedDailyGoal = baseAnswered < stats.dailyGoal && nextAnswered >= stats.dailyGoal;

  const nextStats: DailyStats = {
    date: today,
    answered: nextAnswered,
    correct: nextCorrect,
    streakDays: nextStreak,
    lastStudyDate: today,
    dailyGoal: stats.dailyGoal,
    bestCombo: Math.max(stats.bestCombo, combo),
  };

  return { nextStats, justReachedDailyGoal };
}

export function loadMasteredPoints(): Record<string, boolean> {
  return safeReadJson<Record<string, boolean>>(STORAGE_KEYS.MASTERED_POINTS, {});
}

export function saveMasteredPoints(points: Record<string, boolean>): void {
  safeWriteJson(STORAGE_KEYS.MASTERED_POINTS, points);
}

export function loadSoundEnabled(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SOUND_ENABLED);
    if (raw === 'false') return false;
  } catch {
    // ignore
  }
  return true;
}

export function saveSoundEnabled(enabled: boolean): void {
  safeSetString(STORAGE_KEYS.SOUND_ENABLED, enabled ? 'true' : 'false');
}

export function loadDedupeEnabled(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.DEDUPE_ENABLED);
    if (raw === 'false') return false;
  } catch {
    // ignore
  }
  return true;
}

export function saveDedupeEnabled(enabled: boolean): void {
  safeSetString(STORAGE_KEYS.DEDUPE_ENABLED, enabled ? 'true' : 'false');
}

export function loadAutoAdvance(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.AUTO_ADVANCE) === 'true';
  } catch {
    return false;
  }
}

export function saveAutoAdvance(enabled: boolean): void {
  safeSetString(STORAGE_KEYS.AUTO_ADVANCE, enabled ? 'true' : 'false');
}

export function loadShuffleOptions(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.SHUFFLE_OPTIONS) === 'true';
  } catch {
    return false;
  }
}

export function saveShuffleOptions(enabled: boolean): void {
  safeSetString(STORAGE_KEYS.SHUFFLE_OPTIONS, enabled ? 'true' : 'false');
}

export function loadSectionCursors(): Record<string, string> {
  return safeReadJson<Record<string, string>>(STORAGE_KEYS.SECTION_CURSORS, {});
}

export function saveSectionCursors(cursors: Record<string, string>): void {
  safeWriteJson(STORAGE_KEYS.SECTION_CURSORS, cursors);
}

export function loadSideIslandOpen(): boolean {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.SIDE_ISLAND);
    if (raw === 'false') return false;
  } catch {
    // ignore
  }
  return true;
}

export function saveSideIslandOpen(open: boolean): void {
  safeSetString(STORAGE_KEYS.SIDE_ISLAND, open ? 'true' : 'false');
}

export function loadZenMode(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.ZEN_MODE) === 'true';
  } catch {
    return false;
  }
}

export function saveZenMode(enabled: boolean): void {
  safeSetString(STORAGE_KEYS.ZEN_MODE, enabled ? 'true' : 'false');
}

export function loadFontScale(): FontScale {
  try {
    const val = localStorage.getItem(STORAGE_KEYS.FONT_SCALE);
    if (val === 'normal' || val === 'large' || val === 'xlarge') {
      return val;
    }
  } catch {
    // ignore
  }
  return 'normal';
}

export function saveFontScale(scale: FontScale): void {
  safeSetString(STORAGE_KEYS.FONT_SCALE, scale);
}

export function loadScratchpad(): string {
  try {
    return localStorage.getItem(STORAGE_KEYS.SCRATCHPAD) ?? '';
  } catch {
    return '';
  }
}

export function saveScratchpad(text: string): void {
  safeSetString(STORAGE_KEYS.SCRATCHPAD, text);
}

export function loadVaultKey(courseId: CourseId): string | null {
  const keys = loadAllVaultKeys();
  const val = keys[courseId];
  return val && val.length > 0 ? val : null;
}

export function saveVaultKey(courseId: CourseId, keyB64: string): void {
  saveCourseVaultKey(courseId, keyB64);
}

export function clearVaultKey(courseId: CourseId): void {
  clearCourseVaultKey(courseId);
}

export function loadOnboardingSeen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.ONBOARDING_SEEN) === '1';
  } catch {
    return false;
  }
}

export function saveOnboardingSeen(seen: boolean): void {
  safeSetString(STORAGE_KEYS.ONBOARDING_SEEN, seen ? '1' : '0');
}

export function loadQuestionVotes(): Record<string, QuestionVote> {
  try {
    const raw = localStorage.getItem(STORAGE_KEYS.QUESTION_VOTES);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, QuestionVote> = {};
    for (const [k, v] of Object.entries(parsed)) {
      if (v === 'gem' || v === 'trash') {
        out[k] = v;
      }
    }
    return out;
  } catch {
    return {};
  }
}

export function saveQuestionVotes(votes: Record<string, QuestionVote>): void {
  safeWriteJson(STORAGE_KEYS.QUESTION_VOTES, votes);
}

export function loadSkipLowValue(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.SKIP_LOW_VALUE) === 'true';
  } catch {
    return false;
  }
}

export function saveSkipLowValue(enabled: boolean): void {
  safeSetString(STORAGE_KEYS.SKIP_LOW_VALUE, enabled ? 'true' : 'false');
}

export function loadWrongBookMode(): WrongBookMode {
  try {
    const val = localStorage.getItem(STORAGE_KEYS.WRONG_BOOK_MODE);
    if (val === 'spaced' || val === 'manual') return val;
  } catch {
    // ignore
  }
  return 'spaced';
}

export function saveWrongBookMode(mode: WrongBookMode): void {
  safeSetString(STORAGE_KEYS.WRONG_BOOK_MODE, mode);
}

export function loadCommunityPromptSeen(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.COMMUNITY_PROMPT_SEEN) === '1';
  } catch {
    return false;
  }
}

export function saveCommunityPromptSeen(seen: boolean): void {
  safeSetString(STORAGE_KEYS.COMMUNITY_PROMPT_SEEN, seen ? '1' : '0');
}

export function loadMockPriorityMode(): boolean {
  try {
    return localStorage.getItem(STORAGE_KEYS.MOCK_PRIORITY_MODE) !== 'false';
  } catch {
    return true;
  }
}

export function saveMockPriorityMode(enabled: boolean): void {
  safeSetString(STORAGE_KEYS.MOCK_PRIORITY_MODE, enabled ? 'true' : 'false');
}

export interface CustomMockSpec {
  singleTarget: number;
  multipleTarget: number;
  durationMin: number;
}

export function clampCustomMockSpec(spec: Partial<CustomMockSpec>, fallback: CustomMockSpec): CustomMockSpec {
  const clampInt = (v: unknown, min: number, max: number, def: number): number => {
    if (typeof v !== 'number' || !Number.isFinite(v)) return def;
    return Math.min(max, Math.max(min, Math.round(v)));
  };
  return {
    singleTarget: clampInt(spec.singleTarget, 0, 100, fallback.singleTarget),
    multipleTarget: clampInt(spec.multipleTarget, 0, 60, fallback.multipleTarget),
    durationMin: clampInt(spec.durationMin, 5, 120, fallback.durationMin),
  };
}

export function loadCustomMockSpec(courseId: CourseId): CustomMockSpec | null {
  const map = safeReadJson<Record<string, Partial<CustomMockSpec>>>(
    STORAGE_KEYS.MOCK_CUSTOM_CONFIG,
    {},
  );
  const raw = map[courseId];
  if (!raw || typeof raw !== 'object') return null;
  if (
    typeof raw.singleTarget !== 'number' ||
    typeof raw.multipleTarget !== 'number' ||
    typeof raw.durationMin !== 'number'
  ) {
    return null;
  }
  const normalized = clampCustomMockSpec(raw, {
    singleTarget: 40,
    multipleTarget: 10,
    durationMin: 30,
  });
  if (normalized.singleTarget + normalized.multipleTarget <= 0) return null;
  return normalized;
}

export function saveCustomMockSpec(courseId: CourseId, spec: CustomMockSpec | null): void {
  const map = safeReadJson<Record<string, CustomMockSpec>>(STORAGE_KEYS.MOCK_CUSTOM_CONFIG, {});
  if (!spec) {
    if (courseId in map) {
      delete map[courseId];
      safeWriteJson(STORAGE_KEYS.MOCK_CUSTOM_CONFIG, map);
    }
    return;
  }
  map[courseId] = spec;
  safeWriteJson(STORAGE_KEYS.MOCK_CUSTOM_CONFIG, map);
}

export interface MockExamDraft {
  version: 1;
  courseId: CourseId;
  examSource: string;
  questionIds: string[];
  answers: Record<string, string[]>;
  flagged: Record<string, boolean>;
  currentIndex: number;
  deadlineMs: number;
  durationLimitSec: number;
  shuffleSeed: number;
  composition: MockExamComposition | null;
  savedAtMs: number;
}

const MOCK_DRAFT_MAX_AGE_MS = 24 * 60 * 60 * 1000;

export function loadMockExamDraft(courseId: CourseId, now = Date.now()): MockExamDraft | null {
  const map = safeReadJson<Record<string, Partial<MockExamDraft>>>(STORAGE_KEYS.MOCK_DRAFT, {});
  const raw = map[courseId];
  if (!raw || typeof raw !== 'object' || raw.version !== 1) return null;
  if (!Array.isArray(raw.questionIds) || raw.questionIds.length === 0) return null;
  if (typeof raw.deadlineMs !== 'number' || !Number.isFinite(raw.deadlineMs)) return null;
  if (typeof raw.savedAtMs !== 'number' || now - raw.savedAtMs > MOCK_DRAFT_MAX_AGE_MS) {
    return null;
  }
  const cleanIds = raw.questionIds.filter((id): id is string => typeof id === 'string' && id.length > 0);
  if (cleanIds.length === 0) return null;

  const cleanAnswers: Record<string, string[]> = {};
  if (raw.answers && typeof raw.answers === 'object') {
    for (const [qid, vals] of Object.entries(raw.answers)) {
      if (Array.isArray(vals)) {
        const list = vals.filter((v): v is string => typeof v === 'string');
        if (list.length > 0) cleanAnswers[qid] = list;
      }
    }
  }
  const cleanFlagged: Record<string, boolean> = {};
  if (raw.flagged && typeof raw.flagged === 'object') {
    for (const [qid, val] of Object.entries(raw.flagged)) {
      if (val === true) cleanFlagged[qid] = true;
    }
  }

  return {
    version: 1,
    courseId,
    examSource: typeof raw.examSource === 'string' && raw.examSource ? raw.examSource : 'all_dedup',
    questionIds: cleanIds,
    answers: cleanAnswers,
    flagged: cleanFlagged,
    currentIndex:
      typeof raw.currentIndex === 'number' && Number.isFinite(raw.currentIndex)
        ? Math.max(0, Math.min(cleanIds.length - 1, Math.floor(raw.currentIndex)))
        : 0,
    deadlineMs: raw.deadlineMs,
    durationLimitSec:
      typeof raw.durationLimitSec === 'number' && raw.durationLimitSec > 0
        ? Math.round(raw.durationLimitSec)
        : 30 * 60,
    shuffleSeed:
      typeof raw.shuffleSeed === 'number' && Number.isFinite(raw.shuffleSeed)
        ? raw.shuffleSeed >>> 0
        : 0,
    composition: raw.composition ?? null,
    savedAtMs: raw.savedAtMs,
  };
}

export function saveMockExamDraft(draft: MockExamDraft): void {
  const map = safeReadJson<Record<string, MockExamDraft>>(STORAGE_KEYS.MOCK_DRAFT, {});
  map[draft.courseId] = draft;
  safeWriteJson(STORAGE_KEYS.MOCK_DRAFT, map);
}

export function clearMockExamDraft(courseId: CourseId): void {
  const map = safeReadJson<Record<string, MockExamDraft>>(STORAGE_KEYS.MOCK_DRAFT, {});
  if (courseId in map) {
    delete map[courseId];
    safeWriteJson(STORAGE_KEYS.MOCK_DRAFT, map);
  }
}

export function loadReviewBankFilter(courseId: CourseId): BankFilter {
  const map = safeReadJson<Record<string, string>>(STORAGE_KEYS.REVIEW_BANK_FILTER, {});
  const val = map[courseId];
  return typeof val === 'string' && val.trim().length > 0 ? val : 'all';
}

export function saveReviewBankFilter(courseId: CourseId, bank: BankFilter): void {
  const map = safeReadJson<Record<string, string>>(STORAGE_KEYS.REVIEW_BANK_FILTER, {});
  if (!bank || bank === 'all') {
    if (courseId in map) {
      delete map[courseId];
      safeWriteJson(STORAGE_KEYS.REVIEW_BANK_FILTER, map);
    }
    return;
  }
  map[courseId] = bank;
  safeWriteJson(STORAGE_KEYS.REVIEW_BANK_FILTER, map);
}
