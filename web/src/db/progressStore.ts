import {
  extractCourseId,
  getCourseConfig,
  isKnownCourseId,
  toCanonicalId,
} from '../courses/registry';
import type {
  CourseId,
  CoursePrefs,
  MockExamRecord,
  QuestionRecord,
  SectionNote,
} from '../types';
import { idbDelete, idbDeleteMany, idbGet, idbGetAll, idbPut, STORE_NAMES } from './schema';

export const MAX_NOTE_BYTES = 128 * 1024;
const UNSYNCED_STASH_PREFIX = 'unsynced_stash:';
const utf8Encoder = new TextEncoder();

export function utf8ByteLength(text: string): number {
  return utf8Encoder.encode(text).byteLength;
}

export type DirtyEntityType = 'record' | 'exam' | 'note' | 'pref';

export interface DirtyQueueItem {
  key: string;
  entityType: DirtyEntityType;
  courseId: CourseId;
  entityId: string;
  payload: unknown;
  deleted?: boolean;
  updatedAtMs: number;
}

export interface SyncMeta {
  lastSyncSeq: number;
  lastSyncedAtMs: number | null;
  userId: number | null;
}

export interface SyncDeltaRecordDTO {
  courseId: string;
  questionId: string;
  attempts: number;
  correctCount: number;
  wrongCount: number;
  consecutiveCorrect: number;
  inWrongBook: boolean;
  bookmarked: boolean;
  ebbinghausStage: number;
  nextReviewAt: number | null;
  lastAttemptAt: number;
  lastCorrectAt?: number | null;
  lastWrongAt: number | null;
  bookmarkUpdatedAt?: number;
  lastResult: 'correct' | 'wrong';
  lastDurationSec?: number;
}

export interface SyncDeltaExamDTO {
  examId: string;
  courseId: string;
  score: number;
  createdAt: number;
  payload: MockExamRecord;
}

export interface SyncDeltaNoteDTO {
  courseId: string;
  sectionId: string;
  note: SectionNote | null;
  deleted?: boolean;
  updatedAt: number;
}

export interface SyncDeltaPrefDTO {
  courseId: string;
  prefs: CoursePrefs;
  updatedAt: number;
}

export interface SyncDeltaPayload {
  records?: SyncDeltaRecordDTO[];
  exams?: SyncDeltaExamDTO[];
  notes?: SyncDeltaNoteDTO[];
  prefs?: SyncDeltaPrefDTO[];
}

export interface ProgressSnapshot {
  records: Record<string, QuestionRecord>;
  examHistory: MockExamRecord[];
  customNotes: Record<string, SectionNote>;
  coursePrefs: Record<string, CoursePrefs>;
  vaultKeys: Record<string, string>;
}

const PROGRESS_LS_KEYS = {
  RECORDS: 'sizheng_v1_records',
  EXAM_HISTORY: 'sizheng_v1_exam_history',
  CUSTOM_NOTES: 'sizheng_v1_custom_notes',
  COURSE_PREFS: 'sizheng_v1_course_prefs',
  VAULT_KEYS: 'sizheng_v1_vault_keys',
  SYNC_META: 'sizheng_v1_sync_meta',
  LEGACY_MIGRATED: 'sizheng_v1_legacy_migrated',
} as const;

const KV_KEYS = {
  RECORDS: 'progress:records',
  EXAM_HISTORY: 'progress:examHistory',
  CUSTOM_NOTES: 'progress:customNotes',
  COURSE_PREFS: 'progress:coursePrefs',
  VAULT_KEYS: 'progress:vaultKeys',
  SYNC_META: 'progress:syncMeta',
} as const;

const dirtyListeners = new Set<() => void>();
const progressUpdateListeners = new Set<(snapshot: ProgressSnapshot) => void>();

/**
 * Authoritative in-memory snapshot mirror so localStorage QuotaExceededError
 * can never cause stale localStorage reads to overwrite newer IDB/in-memory state.
 */
let latestSnapshot: ProgressSnapshot | null = null;

function cloneSnapshot(snap: ProgressSnapshot): ProgressSnapshot {
  return {
    records: { ...snap.records },
    examHistory: [...snap.examHistory],
    customNotes: { ...snap.customNotes },
    coursePrefs: { ...snap.coursePrefs },
    vaultKeys: { ...snap.vaultKeys },
  };
}

function readSnapshotFromLS(): ProgressSnapshot {
  return {
    records: safeReadLS<Record<string, QuestionRecord>>(PROGRESS_LS_KEYS.RECORDS, {}),
    examHistory: safeReadLS<MockExamRecord[]>(PROGRESS_LS_KEYS.EXAM_HISTORY, []),
    customNotes: safeReadLS<Record<string, SectionNote>>(PROGRESS_LS_KEYS.CUSTOM_NOTES, {}),
    coursePrefs: safeReadLS<Record<string, CoursePrefs>>(PROGRESS_LS_KEYS.COURSE_PREFS, {}),
    vaultKeys: safeReadLS<Record<string, string>>(PROGRESS_LS_KEYS.VAULT_KEYS, {}),
  };
}

function ensureLatestSnapshot(): ProgressSnapshot {
  if (!latestSnapshot) {
    latestSnapshot = readSnapshotFromLS();
  }
  return latestSnapshot;
}

function safeRemoveLS(key: string): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.removeItem(key);
  } catch {
    // ignore storage errors
  }
}

/**
 * Test helper to reset the in-memory snapshot cache between Vitest cases.
 */
export function __resetProgressStoreMemoryForTests(): void {
  latestSnapshot = null;
}

export function onDirtyQueueChange(listener: () => void): () => void {
  dirtyListeners.add(listener);
  return () => {
    dirtyListeners.delete(listener);
  };
}

function notifyDirtyChange(): void {
  for (const fn of dirtyListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

export function onProgressExternalUpdate(listener: (snapshot: ProgressSnapshot) => void): () => void {
  progressUpdateListeners.add(listener);
  return () => {
    progressUpdateListeners.delete(listener);
  };
}

function notifyProgressUpdate(snapshot: ProgressSnapshot): void {
  for (const fn of progressUpdateListeners) {
    try {
      fn(snapshot);
    } catch {
      // ignore listener errors
    }
  }
}

function safeReadLS<T>(key: string, fallback: T): T {
  try {
    if (typeof localStorage === 'undefined') return fallback;
    const raw = localStorage.getItem(key);
    if (!raw) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function safeWriteLS<T>(key: string, value: T): void {
  try {
    if (typeof localStorage === 'undefined') return;
    localStorage.setItem(key, JSON.stringify(value));
  } catch {
    // IDB holds the durable copy even if localStorage quota is hit
  }
}

export function loadSyncMeta(): SyncMeta {
  return safeReadLS<SyncMeta>(PROGRESS_LS_KEYS.SYNC_META, {
    lastSyncSeq: 0,
    lastSyncedAtMs: null,
    userId: null,
  });
}

export function saveSyncMeta(meta: SyncMeta): void {
  safeWriteLS(PROGRESS_LS_KEYS.SYNC_META, meta);
  void idbPut(STORE_NAMES.KV, { key: KV_KEYS.SYNC_META, value: meta });
}

export function loadAllVaultKeys(): Record<string, string> {
  return { ...ensureLatestSnapshot().vaultKeys };
}

export function saveCourseVaultKey(courseId: CourseId, rawKeyB64: string): Record<string, string> {
  const cur = ensureLatestSnapshot();
  const next = { ...cur.vaultKeys, [courseId]: rawKeyB64 };
  latestSnapshot = { ...cur, vaultKeys: next };
  safeWriteLS(PROGRESS_LS_KEYS.VAULT_KEYS, next);
  void idbPut(STORE_NAMES.KV, { key: KV_KEYS.VAULT_KEYS, value: next });
  return next;
}

export function saveMultipleVaultKeys(keysMap: Record<string, string>): Record<string, string> {
  const cur = ensureLatestSnapshot();
  const next = { ...cur.vaultKeys, ...keysMap };
  latestSnapshot = { ...cur, vaultKeys: next };
  safeWriteLS(PROGRESS_LS_KEYS.VAULT_KEYS, next);
  void idbPut(STORE_NAMES.KV, { key: KV_KEYS.VAULT_KEYS, value: next });
  return next;
}

export function clearCourseVaultKey(courseId: CourseId): Record<string, string> {
  const cur = ensureLatestSnapshot();
  const next = { ...cur.vaultKeys };
  delete next[courseId];
  latestSnapshot = { ...cur, vaultKeys: next };
  safeWriteLS(PROGRESS_LS_KEYS.VAULT_KEYS, next);
  void idbPut(STORE_NAMES.KV, { key: KV_KEYS.VAULT_KEYS, value: next });
  return next;
}

export function loadAllCoursePrefs(): Record<string, CoursePrefs> {
  return { ...ensureLatestSnapshot().coursePrefs };
}

export function getCoursePrefs(courseId: CourseId): CoursePrefs {
  const all = loadAllCoursePrefs();
  const existing = all[courseId];
  const cfg = getCourseConfig(courseId);
  return {
    courseId,
    examDate:
      existing?.examDate && /^\d{4}-\d{2}-\d{2}$/.test(existing.examDate)
        ? existing.examDate
        : cfg.getDefaultExamDate(),
    lastSectionId: existing?.lastSectionId || cfg.defaultSectionId,
    activeBank: existing?.activeBank || cfg.defaultBankFilter,
    excludedChapterIds: Array.isArray(existing?.excludedChapterIds)
      ? existing.excludedChapterIds
      : [],
    excludedSectionIds: Array.isArray(existing?.excludedSectionIds)
      ? existing.excludedSectionIds
      : [],
    updatedAtMs: existing?.updatedAtMs,
  };
}

export function saveCoursePrefs(prefs: CoursePrefs, enqueue = true): Record<string, CoursePrefs> {
  const cur = ensureLatestSnapshot();
  const updated: CoursePrefs = { ...prefs, updatedAtMs: prefs.updatedAtMs ?? Date.now() };
  const next = { ...cur.coursePrefs, [prefs.courseId]: updated };
  latestSnapshot = { ...cur, coursePrefs: next };
  safeWriteLS(PROGRESS_LS_KEYS.COURSE_PREFS, next);
  void idbPut(STORE_NAMES.KV, { key: KV_KEYS.COURSE_PREFS, value: next });
  if (enqueue) {
    void enqueueCoursePrefDirty(updated);
  }
  return next;
}

export function persistProgressSnapshot(
  partial: Partial<Pick<ProgressSnapshot, 'records' | 'examHistory' | 'customNotes' | 'coursePrefs'>>,
): void {
  const cur = ensureLatestSnapshot();
  const next: ProgressSnapshot = { ...cur };
  if (partial.records !== undefined) {
    next.records = partial.records;
    safeWriteLS(PROGRESS_LS_KEYS.RECORDS, partial.records);
    void idbPut(STORE_NAMES.KV, { key: KV_KEYS.RECORDS, value: partial.records });
  }
  if (partial.examHistory !== undefined) {
    next.examHistory = partial.examHistory;
    safeWriteLS(PROGRESS_LS_KEYS.EXAM_HISTORY, partial.examHistory);
    void idbPut(STORE_NAMES.KV, { key: KV_KEYS.EXAM_HISTORY, value: partial.examHistory });
  }
  if (partial.customNotes !== undefined) {
    next.customNotes = partial.customNotes;
    safeWriteLS(PROGRESS_LS_KEYS.CUSTOM_NOTES, partial.customNotes);
    void idbPut(STORE_NAMES.KV, { key: KV_KEYS.CUSTOM_NOTES, value: partial.customNotes });
  }
  if (partial.coursePrefs !== undefined) {
    next.coursePrefs = partial.coursePrefs;
    safeWriteLS(PROGRESS_LS_KEYS.COURSE_PREFS, partial.coursePrefs);
    void idbPut(STORE_NAMES.KV, { key: KV_KEYS.COURSE_PREFS, value: partial.coursePrefs });
  }
  latestSnapshot = next;
}

export function getLocalProgressSnapshot(): ProgressSnapshot {
  return cloneSnapshot(ensureLatestSnapshot());
}

/**
 * Hydrate local state from IndexedDB using full CRDT merge regardless of key counts,
 * so newer IndexedDB entries survive even when localStorage quota prevented a write.
 */
export async function hydrateProgressFromIDB(): Promise<ProgressSnapshot | null> {
  const [recKv, examKv, noteKv, prefKv, vaultKv] = await Promise.all([
    idbGet<{ key: string; value: Record<string, QuestionRecord> }>(STORE_NAMES.KV, KV_KEYS.RECORDS),
    idbGet<{ key: string; value: MockExamRecord[] }>(STORE_NAMES.KV, KV_KEYS.EXAM_HISTORY),
    idbGet<{ key: string; value: Record<string, SectionNote> }>(STORE_NAMES.KV, KV_KEYS.CUSTOM_NOTES),
    idbGet<{ key: string; value: Record<string, CoursePrefs> }>(STORE_NAMES.KV, KV_KEYS.COURSE_PREFS),
    idbGet<{ key: string; value: Record<string, string> }>(STORE_NAMES.KV, KV_KEYS.VAULT_KEYS),
  ]);

  const current = getLocalProgressSnapshot();

  const mergedRecords =
    recKv?.value && Object.keys(recKv.value).length > 0
      ? mergeRecordMaps(current.records, recKv.value)
      : current.records;
  const mergedExams =
    examKv?.value && examKv.value.length > 0
      ? mergeExamHistory(current.examHistory, examKv.value)
      : current.examHistory;
  const mergedNotes =
    noteKv?.value && Object.keys(noteKv.value).length > 0
      ? mergeCustomNotes(current.customNotes, noteKv.value)
      : current.customNotes;
  const mergedPrefs =
    prefKv?.value && Object.keys(prefKv.value).length > 0
      ? mergeCoursePrefsMap(current.coursePrefs, prefKv.value)
      : current.coursePrefs;
  const mergedVaultKeys = { ...(vaultKv?.value ?? {}), ...current.vaultKeys };

  const recordsChanged = JSON.stringify(mergedRecords) !== JSON.stringify(current.records);
  const examsChanged = JSON.stringify(mergedExams) !== JSON.stringify(current.examHistory);
  const notesChanged = JSON.stringify(mergedNotes) !== JSON.stringify(current.customNotes);
  const prefsChanged = JSON.stringify(mergedPrefs) !== JSON.stringify(current.coursePrefs);
  const vaultChanged = JSON.stringify(mergedVaultKeys) !== JSON.stringify(current.vaultKeys);

  if (!recordsChanged && !examsChanged && !notesChanged && !prefsChanged && !vaultChanged) {
    return null;
  }

  const snapshot: ProgressSnapshot = {
    records: mergedRecords,
    examHistory: mergedExams,
    customNotes: mergedNotes,
    coursePrefs: mergedPrefs,
    vaultKeys: mergedVaultKeys,
  };
  latestSnapshot = snapshot;
  persistProgressSnapshot(snapshot);
  if (vaultChanged) {
    safeWriteLS(PROGRESS_LS_KEYS.VAULT_KEYS, mergedVaultKeys);
    void idbPut(STORE_NAMES.KV, { key: KV_KEYS.VAULT_KEYS, value: mergedVaultKeys });
  }
  notifyProgressUpdate(snapshot);
  return snapshot;
}

/**
 * Clears all local account-bound progress, dirty sync queue, syncMeta, and Vault DEKs.
 * Used on logout and when switching directly from Account A to Account B on a shared browser.
 */
export async function resetLocalUserSessionData(): Promise<ProgressSnapshot> {
  const existingQueue = await getDirtyQueue().catch(() => []);
  if (existingQueue.length > 0) {
    await clearDirtyKeys(existingQueue.map((item) => item.key)).catch(() => undefined);
    notifyDirtyChange();
  }

  const empty: ProgressSnapshot = {
    records: {},
    examHistory: [],
    customNotes: {},
    coursePrefs: {},
    vaultKeys: {},
  };
  latestSnapshot = empty;

  safeRemoveLS(PROGRESS_LS_KEYS.RECORDS);
  safeRemoveLS(PROGRESS_LS_KEYS.EXAM_HISTORY);
  safeRemoveLS(PROGRESS_LS_KEYS.CUSTOM_NOTES);
  safeRemoveLS(PROGRESS_LS_KEYS.COURSE_PREFS);
  safeRemoveLS(PROGRESS_LS_KEYS.VAULT_KEYS);
  safeRemoveLS(PROGRESS_LS_KEYS.SYNC_META);

  const emptyMeta: SyncMeta = { lastSyncSeq: 0, lastSyncedAtMs: null, userId: null };
  await Promise.all([
    idbPut(STORE_NAMES.KV, { key: KV_KEYS.RECORDS, value: {} }),
    idbPut(STORE_NAMES.KV, { key: KV_KEYS.EXAM_HISTORY, value: [] }),
    idbPut(STORE_NAMES.KV, { key: KV_KEYS.CUSTOM_NOTES, value: {} }),
    idbPut(STORE_NAMES.KV, { key: KV_KEYS.COURSE_PREFS, value: {} }),
    idbPut(STORE_NAMES.KV, { key: KV_KEYS.VAULT_KEYS, value: {} }),
    idbPut(STORE_NAMES.KV, { key: KV_KEYS.SYNC_META, value: emptyMeta }),
  ]).catch(() => undefined);

  notifyProgressUpdate(cloneSnapshot(empty));
  return cloneSnapshot(empty);
}

interface UnsyncedStashRecord {
  key: string;
  userId: number;
  snapshot: Omit<ProgressSnapshot, 'vaultKeys'>;
  dirtyItems: DirtyQueueItem[];
  savedAtMs: number;
}

/**
 * Seals unsynced dirty items + local progress under an account-scoped IndexedDB slot
 * before logout clears the shared workspace, preventing data loss on offline/timed-out logout.
 * Guests and other user IDs never read this slot.
 */
export async function stashUnsyncedProgressForUser(userId: number): Promise<number> {
  if (!userId || userId <= 0) return 0;
  const dirtyItems = await getDirtyQueue().catch(() => []);
  if (dirtyItems.length === 0) return 0;

  const snap = getLocalProgressSnapshot();
  const key = `${UNSYNCED_STASH_PREFIX}${userId}`;
  const prev = await idbGet<UnsyncedStashRecord>(STORE_NAMES.KV, key);

  const mergedDirtyMap = new Map<string, DirtyQueueItem>();
  for (const it of prev?.dirtyItems ?? []) {
    mergedDirtyMap.set(it.key, it);
  }
  for (const it of dirtyItems) {
    const existing = mergedDirtyMap.get(it.key);
    if (!existing || it.updatedAtMs >= existing.updatedAtMs) {
      mergedDirtyMap.set(it.key, it);
    }
  }
  const mergedDirty = Array.from(mergedDirtyMap.values());

  const mergedSnap = prev
    ? {
        records: mergeRecordMaps(prev.snapshot.records, snap.records),
        examHistory: mergeExamHistory(prev.snapshot.examHistory, snap.examHistory),
        customNotes: mergeCustomNotes(prev.snapshot.customNotes, snap.customNotes),
        coursePrefs: mergeCoursePrefsMap(prev.snapshot.coursePrefs, snap.coursePrefs),
      }
    : {
        records: snap.records,
        examHistory: snap.examHistory,
        customNotes: snap.customNotes,
        coursePrefs: snap.coursePrefs,
      };

  await idbPut<UnsyncedStashRecord>(STORE_NAMES.KV, {
    key,
    userId,
    snapshot: mergedSnap,
    dirtyItems: mergedDirty,
    savedAtMs: Date.now(),
  });
  return mergedDirty.length;
}

/**
 * Restores and removes any account-scoped unsynced stash when the SAME user signs back in.
 */
export async function restoreStashedProgressForUser(userId: number): Promise<number> {
  if (!userId || userId <= 0) return 0;
  const key = `${UNSYNCED_STASH_PREFIX}${userId}`;
  const stash = await idbGet<UnsyncedStashRecord>(STORE_NAMES.KV, key);
  if (!stash || stash.userId !== userId) return 0;

  const cur = getLocalProgressSnapshot();
  const merged: ProgressSnapshot = {
    records: mergeRecordMaps(cur.records, stash.snapshot.records ?? {}),
    examHistory: mergeExamHistory(cur.examHistory, stash.snapshot.examHistory ?? []),
    customNotes: mergeCustomNotes(cur.customNotes, stash.snapshot.customNotes ?? {}),
    coursePrefs: mergeCoursePrefsMap(cur.coursePrefs, stash.snapshot.coursePrefs ?? {}),
    vaultKeys: cur.vaultKeys,
  };
  latestSnapshot = merged;
  persistProgressSnapshot(merged);
  if (stash.dirtyItems.length > 0) {
    await enqueueDirtyBatch(stash.dirtyItems);
  }
  await idbDelete(STORE_NAMES.KV, key);
  notifyProgressUpdate(cloneSnapshot(merged));
  return stash.dirtyItems.length;
}

/**
 * Safely reconciles a cross-tab localStorage `storage` event directly from `newValue`
 * using CRDT merging (instead of reading stale in-memory latestSnapshot).
 * When `newValue === null` (explicit logout/reset in another tab), resets that slice cleanly.
 */
export function syncProgressFromStorageEvent(
  storageKey: string,
  newValue: string | null,
): ProgressSnapshot | null {
  const cur = ensureLatestSnapshot();
  let next: ProgressSnapshot;

  const parseOrNull = <T,>(raw: string | null): T | null => {
    if (!raw) return null;
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  };

  if (storageKey === PROGRESS_LS_KEYS.RECORDS) {
    const incoming = newValue === null ? null : parseOrNull<Record<string, QuestionRecord>>(newValue);
    next = {
      ...cur,
      records: newValue === null ? {} : incoming ? mergeRecordMaps(cur.records, incoming) : cur.records,
    };
  } else if (storageKey === PROGRESS_LS_KEYS.EXAM_HISTORY) {
    const incoming = newValue === null ? null : parseOrNull<MockExamRecord[]>(newValue);
    next = {
      ...cur,
      examHistory: newValue === null ? [] : incoming ? mergeExamHistory(cur.examHistory, incoming) : cur.examHistory,
    };
  } else if (storageKey === PROGRESS_LS_KEYS.CUSTOM_NOTES) {
    const incoming = newValue === null ? null : parseOrNull<Record<string, SectionNote>>(newValue);
    next = {
      ...cur,
      customNotes: newValue === null ? {} : incoming ? mergeCustomNotes(cur.customNotes, incoming) : cur.customNotes,
    };
  } else if (storageKey === PROGRESS_LS_KEYS.COURSE_PREFS) {
    const incoming = newValue === null ? null : parseOrNull<Record<string, CoursePrefs>>(newValue);
    next = {
      ...cur,
      coursePrefs: newValue === null ? {} : incoming ? mergeCoursePrefsMap(cur.coursePrefs, incoming) : cur.coursePrefs,
    };
  } else {
    return null;
  }

  latestSnapshot = next;
  return cloneSnapshot(next);
}

// ============================================================================
// Dirty Queue (for CRDT Delta Sync)
// ============================================================================

export async function enqueueDirty(item: DirtyQueueItem): Promise<void> {
  await idbPut(STORE_NAMES.DIRTY_QUEUE, item);
  notifyDirtyChange();
}

export async function enqueueDirtyBatch(items: readonly DirtyQueueItem[]): Promise<void> {
  if (items.length === 0) return;
  await Promise.all(items.map((item) => idbPut(STORE_NAMES.DIRTY_QUEUE, item)));
  notifyDirtyChange();
}

export async function enqueueRecordDirty(record: QuestionRecord, courseId?: CourseId): Promise<void> {
  const cid = courseId ?? record.courseId ?? extractCourseId(record.questionId) ?? 'xigai';
  const canonicalQid = toCanonicalId(cid, record.questionId);
  const dto: SyncDeltaRecordDTO = {
    courseId: cid,
    questionId: canonicalQid,
    attempts: record.attempts,
    correctCount: record.correctCount,
    wrongCount: record.wrongCount,
    consecutiveCorrect: record.consecutiveCorrect,
    inWrongBook: record.inWrongBook,
    bookmarked: record.bookmarked,
    ebbinghausStage: record.ebbinghausStage,
    nextReviewAt: record.nextReviewAt,
    lastAttemptAt: record.lastAttemptAt,
    lastCorrectAt: record.lastCorrectAt ?? null,
    lastWrongAt: record.lastWrongAt,
    bookmarkUpdatedAt: record.bookmarkUpdatedAt,
    lastResult: record.lastResult,
    lastDurationSec: record.lastDurationSec,
  };
  await enqueueDirty({
    key: `record:${canonicalQid}`,
    entityType: 'record',
    courseId: cid,
    entityId: canonicalQid,
    payload: dto,
    updatedAtMs: Date.now(),
  });
}

export async function enqueueExamDirty(exam: MockExamRecord, courseId?: CourseId): Promise<void> {
  const cid = courseId ?? exam.courseId ?? 'xigai';
  const dto: SyncDeltaExamDTO = {
    examId: exam.id,
    courseId: cid,
    score: exam.score,
    createdAt: exam.createdAt,
    payload: { ...exam, courseId: cid },
  };
  await enqueueDirty({
    key: `exam:${exam.id}`,
    entityType: 'exam',
    courseId: cid,
    entityId: exam.id,
    payload: dto,
    updatedAtMs: Date.now(),
  });
}

export async function enqueueNoteDirty(
  courseId: CourseId,
  sectionId: string,
  note: SectionNote | null,
  deleted = false,
): Promise<void> {
  const canonicalSid = toCanonicalId(courseId, sectionId);
  const now = note?.updatedAtMs ?? Date.now();
  const dto: SyncDeltaNoteDTO = {
    courseId,
    sectionId: canonicalSid,
    note: deleted ? null : note ? { ...note, sectionId: canonicalSid, updatedAtMs: now } : null,
    deleted,
    updatedAt: now,
  };
  await enqueueDirty({
    key: `note:${canonicalSid}`,
    entityType: 'note',
    courseId,
    entityId: canonicalSid,
    payload: dto,
    deleted,
    updatedAtMs: now,
  });
}

export async function enqueueCoursePrefDirty(prefs: CoursePrefs): Promise<void> {
  const now = prefs.updatedAtMs ?? Date.now();
  const dto: SyncDeltaPrefDTO = {
    courseId: prefs.courseId,
    prefs: { ...prefs, updatedAtMs: now },
    updatedAt: now,
  };
  await enqueueDirty({
    key: `pref:${prefs.courseId}`,
    entityType: 'pref',
    courseId: prefs.courseId,
    entityId: prefs.courseId,
    payload: dto,
    updatedAtMs: now,
  });
}

export async function getDirtyQueue(): Promise<DirtyQueueItem[]> {
  return idbGetAll<DirtyQueueItem>(STORE_NAMES.DIRTY_QUEUE);
}

export async function clearDirtyKeys(keys: readonly string[]): Promise<void> {
  await idbDeleteMany(STORE_NAMES.DIRTY_QUEUE, keys);
}

export function buildDeltaPayloadFromQueue(items: readonly DirtyQueueItem[]): SyncDeltaPayload {
  const records: SyncDeltaRecordDTO[] = [];
  const exams: SyncDeltaExamDTO[] = [];
  const notes: SyncDeltaNoteDTO[] = [];
  const prefs: SyncDeltaPrefDTO[] = [];

  for (const item of items) {
    if (item.entityType === 'record') {
      records.push(item.payload as SyncDeltaRecordDTO);
    } else if (item.entityType === 'exam') {
      exams.push(item.payload as SyncDeltaExamDTO);
    } else if (item.entityType === 'note') {
      notes.push(item.payload as SyncDeltaNoteDTO);
    } else if (item.entityType === 'pref') {
      prefs.push(item.payload as SyncDeltaPrefDTO);
    }
  }

  return {
    ...(records.length > 0 ? { records } : {}),
    ...(exams.length > 0 ? { exams } : {}),
    ...(notes.length > 0 ? { notes } : {}),
    ...(prefs.length > 0 ? { prefs } : {}),
  };
}

export interface DeltaChunkOptions {
  maxBytes?: number;
  maxRecords?: number;
  maxExams?: number;
  maxNotes?: number;
  maxPrefs?: number;
}

/**
 * Splits a SyncDeltaPayload into sequential chunks strictly bounded by both item count
 * and UTF-8 JSON byte size so large initial merges never hit the server's 4 MiB HTTP 413 cap.
 */
export function splitDeltaPayloadIntoChunks(
  payload: SyncDeltaPayload,
  opts: DeltaChunkOptions = {},
): SyncDeltaPayload[] {
  const maxBytes = opts.maxBytes ?? Math.floor(1.5 * 1024 * 1024);
  const maxRecords = opts.maxRecords ?? 1000;
  const maxExams = opts.maxExams ?? 40;
  const maxNotes = opts.maxNotes ?? 20;
  const maxPrefs = opts.maxPrefs ?? 20;

  const chunks: SyncDeltaPayload[] = [];
  let cur: SyncDeltaPayload = {};
  let curBytes = 64;

  const hasContent = (p: SyncDeltaPayload) =>
    Boolean(p.records?.length || p.exams?.length || p.notes?.length || p.prefs?.length);

  const flush = () => {
    if (hasContent(cur)) {
      chunks.push(cur);
      cur = {};
      curBytes = 64;
    }
  };

  const pushItem = <K extends keyof SyncDeltaPayload>(
    field: K,
    item: NonNullable<SyncDeltaPayload[K]>[number],
    maxCount: number,
  ) => {
    const itemBytes = utf8ByteLength(JSON.stringify(item)) + 2;
    const curLen = cur[field]?.length ?? 0;
    if (hasContent(cur) && (curLen >= maxCount || curBytes + itemBytes > maxBytes)) {
      flush();
    }
    const list = (cur[field] ?? []) as Array<NonNullable<SyncDeltaPayload[K]>[number]>;
    list.push(item);
    cur[field] = list as SyncDeltaPayload[K];
    curBytes += itemBytes;
  };

  for (const r of payload.records ?? []) pushItem('records', r, maxRecords);
  for (const ex of payload.exams ?? []) pushItem('exams', ex, maxExams);
  for (const n of payload.notes ?? []) pushItem('notes', n, maxNotes);
  for (const p of payload.prefs ?? []) pushItem('prefs', p, maxPrefs);
  flush();

  if (chunks.length === 0) {
    return [{}];
  }
  return chunks;
}

/**
 * Build a full delta payload representing all local progress (used on first login when lastSyncSeq === 0).
 */
export function buildFullDeltaPayload(): SyncDeltaPayload {
  const snap = getLocalProgressSnapshot();
  const records: SyncDeltaRecordDTO[] = [];
  for (const [qid, rec] of Object.entries(snap.records)) {
    const cid = rec.courseId ?? extractCourseId(qid) ?? 'xigai';
    records.push({
      courseId: cid,
      questionId: toCanonicalId(cid, rec.questionId || qid),
      attempts: rec.attempts,
      correctCount: rec.correctCount,
      wrongCount: rec.wrongCount,
      consecutiveCorrect: rec.consecutiveCorrect,
      inWrongBook: rec.inWrongBook,
      bookmarked: rec.bookmarked,
      ebbinghausStage: rec.ebbinghausStage,
      nextReviewAt: rec.nextReviewAt,
      lastAttemptAt: rec.lastAttemptAt,
      lastCorrectAt: rec.lastCorrectAt ?? null,
      lastWrongAt: rec.lastWrongAt,
      bookmarkUpdatedAt: rec.bookmarkUpdatedAt,
      lastResult: rec.lastResult,
      lastDurationSec: rec.lastDurationSec,
    });
  }

  const exams: SyncDeltaExamDTO[] = snap.examHistory.map((ex) => {
    const cid = ex.courseId ?? extractCourseId(ex.items[0]?.questionId ?? '') ?? 'xigai';
    return {
      examId: ex.id,
      courseId: cid,
      score: ex.score,
      createdAt: ex.createdAt,
      payload: { ...ex, courseId: cid },
    };
  });

  const notes: SyncDeltaNoteDTO[] = Object.entries(snap.customNotes).map(([sid, note]) => {
    const cid = extractCourseId(sid) ?? 'xigai';
    return {
      courseId: cid,
      sectionId: toCanonicalId(cid, sid),
      note,
      deleted: false,
      updatedAt: note.updatedAtMs ?? Date.now(),
    };
  });

  const prefs: SyncDeltaPrefDTO[] = Object.values(snap.coursePrefs).map((p) => ({
    courseId: p.courseId,
    prefs: p,
    updatedAt: p.updatedAtMs ?? Date.now(),
  }));

  return {
    ...(records.length > 0 ? { records } : {}),
    ...(exams.length > 0 ? { exams } : {}),
    ...(notes.length > 0 ? { notes } : {}),
    ...(prefs.length > 0 ? { prefs } : {}),
  };
}

// ============================================================================
// Deterministic Commutative CRDT Merge Rules
// ============================================================================

export function mergeQuestionRecord(
  local: QuestionRecord | undefined,
  remote: QuestionRecord,
): QuestionRecord {
  if (!local) return remote;

  const remoteWinsState =
    remote.lastAttemptAt > local.lastAttemptAt ||
    (remote.lastAttemptAt === local.lastAttemptAt && remote.attempts >= local.attempts);
  const winner = remoteWinsState ? remote : local;

  const localBmTs = local.bookmarkUpdatedAt ?? local.lastAttemptAt ?? 0;
  const remoteBmTs = remote.bookmarkUpdatedAt ?? remote.lastAttemptAt ?? 0;
  const bookmarked = remoteBmTs >= localBmTs ? remote.bookmarked : local.bookmarked;
  const bookmarkUpdatedAt = Math.max(localBmTs, remoteBmTs);

  return {
    questionId: winner.questionId || local.questionId,
    courseId: winner.courseId ?? local.courseId ?? remote.courseId,
    attempts: Math.max(local.attempts, remote.attempts),
    correctCount: Math.max(local.correctCount, remote.correctCount),
    wrongCount: Math.max(local.wrongCount, remote.wrongCount),
    consecutiveCorrect: winner.consecutiveCorrect,
    inWrongBook: winner.inWrongBook,
    bookmarked,
    bookmarkUpdatedAt,
    ebbinghausStage: winner.ebbinghausStage,
    nextReviewAt: winner.nextReviewAt,
    lastAttemptAt: Math.max(local.lastAttemptAt, remote.lastAttemptAt),
    lastCorrectAt:
      winner.lastCorrectAt !== undefined
        ? winner.lastCorrectAt
        : (local.lastCorrectAt ?? remote.lastCorrectAt ?? null),
    lastWrongAt: winner.lastWrongAt,
    lastResult: winner.lastResult,
    lastDurationSec: winner.lastDurationSec,
  };
}

export function mergeRecordMaps(
  local: Record<string, QuestionRecord>,
  remote: Record<string, QuestionRecord>,
): Record<string, QuestionRecord> {
  const next: Record<string, QuestionRecord> = { ...local };
  for (const [qid, rec] of Object.entries(remote)) {
    next[qid] = mergeQuestionRecord(next[qid], rec);
  }
  return next;
}

export function mergeExamHistory(
  local: readonly MockExamRecord[],
  remote: readonly MockExamRecord[],
  maxCount = 200,
): MockExamRecord[] {
  const byId = new Map<string, MockExamRecord>();
  for (const ex of local) byId.set(ex.id, ex);
  for (const ex of remote) {
    if (!byId.has(ex.id)) {
      byId.set(ex.id, ex);
    }
  }
  return Array.from(byId.values())
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, maxCount);
}

export function mergeCustomNotes(
  local: Record<string, SectionNote>,
  remote: Record<string, SectionNote>,
  deletedSectionIds?: ReadonlySet<string>,
): Record<string, SectionNote> {
  const next: Record<string, SectionNote> = { ...local };
  if (deletedSectionIds) {
    for (const sid of deletedSectionIds) {
      delete next[sid];
    }
  }
  for (const [sid, note] of Object.entries(remote)) {
    const existing = next[sid];
    if (!existing || (note.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
      next[sid] = note;
    }
  }
  return next;
}

export function mergeCoursePrefsMap(
  local: Record<string, CoursePrefs>,
  remote: Record<string, CoursePrefs>,
): Record<string, CoursePrefs> {
  const next: Record<string, CoursePrefs> = { ...local };
  for (const [cid, pref] of Object.entries(remote)) {
    const existing = next[cid];
    if (!existing || (pref.updatedAtMs ?? 0) >= (existing.updatedAtMs ?? 0)) {
      next[cid] = pref;
    }
  }
  return next;
}

/**
 * Apply remote CRDT deltas returned by `POST /api/v1/sync/delta` into local storage & notify React.
 */
export function applyRemoteSyncDeltas(
  deltas: SyncDeltaPayload | undefined,
  ackSeq?: number,
  userId?: number | null,
): ProgressSnapshot {
  const current = getLocalProgressSnapshot();
  let nextRecords = current.records;
  let nextExams = current.examHistory;
  let nextNotes = current.customNotes;
  let nextPrefs = current.coursePrefs;

  if (deltas?.records && deltas.records.length > 0) {
    const incoming: Record<string, QuestionRecord> = {};
    for (const r of deltas.records) {
      const qid = toCanonicalId(r.courseId, r.questionId);
      incoming[qid] = {
        questionId: qid,
        courseId: r.courseId,
        attempts: r.attempts,
        correctCount: r.correctCount,
        wrongCount: r.wrongCount,
        consecutiveCorrect: r.consecutiveCorrect,
        inWrongBook: r.inWrongBook,
        bookmarked: r.bookmarked,
        bookmarkUpdatedAt: r.bookmarkUpdatedAt,
        ebbinghausStage: r.ebbinghausStage,
        nextReviewAt: r.nextReviewAt,
        lastAttemptAt: r.lastAttemptAt,
        lastCorrectAt: r.lastCorrectAt ?? null,
        lastWrongAt: r.lastWrongAt,
        lastResult: r.lastResult,
        lastDurationSec: r.lastDurationSec,
      };
    }
    nextRecords = mergeRecordMaps(nextRecords, incoming);
  }

  if (deltas?.exams && deltas.exams.length > 0) {
    const incomingExams: MockExamRecord[] = deltas.exams.map((ex) => ({
      ...ex.payload,
      id: ex.examId || ex.payload.id,
      courseId: ex.courseId || ex.payload.courseId,
    }));
    nextExams = mergeExamHistory(nextExams, incomingExams);
  }

  if (deltas?.notes && deltas.notes.length > 0) {
    const incomingNotes: Record<string, SectionNote> = {};
    const deletedIds = new Set<string>();
    for (const n of deltas.notes) {
      const sid = toCanonicalId(n.courseId, n.sectionId);
      if (n.deleted || !n.note) {
        deletedIds.add(sid);
      } else {
        incomingNotes[sid] = {
          ...n.note,
          sectionId: sid,
          updatedAtMs: n.updatedAt || n.note.updatedAtMs,
        };
      }
    }
    nextNotes = mergeCustomNotes(nextNotes, incomingNotes, deletedIds);
  }

  if (deltas?.prefs && deltas.prefs.length > 0) {
    const incomingPrefs: Record<string, CoursePrefs> = {};
    for (const p of deltas.prefs) {
      if (p.prefs) {
        incomingPrefs[p.courseId] = {
          ...p.prefs,
          courseId: p.courseId,
          updatedAtMs: p.updatedAt || p.prefs.updatedAtMs,
        };
      }
    }
    nextPrefs = mergeCoursePrefsMap(nextPrefs, incomingPrefs);
  }

  const snapshot: ProgressSnapshot = {
    records: nextRecords,
    examHistory: nextExams,
    customNotes: nextNotes,
    coursePrefs: nextPrefs,
    vaultKeys: current.vaultKeys,
  };

  persistProgressSnapshot(snapshot);

  if (typeof ackSeq === 'number') {
    const prevMeta = loadSyncMeta();
    saveSyncMeta({
      lastSyncSeq: Math.max(prevMeta.lastSyncSeq, ackSeq),
      lastSyncedAtMs: Date.now(),
      userId: userId !== undefined ? userId : prevMeta.userId,
    });
  }

  notifyProgressUpdate(snapshot);
  return snapshot;
}

/**
 * Merge normalized legacy data (from `/api/v1/migrate/legacy-code` or `/api/v1/migrate/legacy-json`
 * or local legacy JSON import) into local progress and optionally enqueue dirty deltas.
 */
export function mergeLegacyNormalizedProgress(
  courseId: CourseId,
  data: {
    examDate?: string;
    records?: Record<string, QuestionRecord>;
    exams?: MockExamRecord[];
    notes?: Record<string, SectionNote>;
  },
  options?: { enqueueDirty?: boolean; ackSeq?: number; preserveCursor?: boolean },
): ProgressSnapshot {
  const current = getLocalProgressSnapshot();

  const normalizedRecords: Record<string, QuestionRecord> = {};
  for (const [rawId, rec] of Object.entries(data.records ?? {})) {
    const qid = toCanonicalId(courseId, rec.questionId || rawId);
    normalizedRecords[qid] = {
      ...rec,
      questionId: qid,
      courseId,
    };
  }

  const normalizedExams: MockExamRecord[] = (data.exams ?? []).map((ex) => ({
    ...ex,
    courseId,
    chapterStats: (ex.chapterStats ?? []).map((cs) => ({
      ...cs,
      chapterId: toCanonicalId(courseId, cs.chapterId),
    })),
    items: (ex.items ?? []).map((it) => ({
      ...it,
      questionId: toCanonicalId(courseId, it.questionId),
    })),
  }));

  const normalizedNotes: Record<string, SectionNote> = {};
  for (const [rawSid, note] of Object.entries(data.notes ?? {})) {
    const sid = toCanonicalId(courseId, note.sectionId || rawSid);
    normalizedNotes[sid] = {
      ...note,
      sectionId: sid,
      updatedAtMs: note.updatedAtMs ?? Date.now(),
    };
  }

  let nextPrefs = current.coursePrefs;
  if (data.examDate && /^\d{4}-\d{2}-\d{2}$/.test(data.examDate)) {
    const existing = getCoursePrefs(courseId);
    nextPrefs = {
      ...nextPrefs,
      [courseId]: {
        ...existing,
        examDate: data.examDate,
        updatedAtMs: Date.now(),
      },
    };
  }

  const snapshot: ProgressSnapshot = {
    records: mergeRecordMaps(current.records, normalizedRecords),
    examHistory: mergeExamHistory(current.examHistory, normalizedExams),
    customNotes: mergeCustomNotes(current.customNotes, normalizedNotes),
    coursePrefs: nextPrefs,
    vaultKeys: current.vaultKeys,
  };

  persistProgressSnapshot(snapshot);

  if (options?.enqueueDirty) {
    const items: DirtyQueueItem[] = [];
    const now = Date.now();
    for (const rec of Object.values(normalizedRecords)) {
      items.push({
        key: `record:${rec.questionId}`,
        entityType: 'record',
        courseId,
        entityId: rec.questionId,
        payload: { ...rec, courseId },
        updatedAtMs: now,
      });
    }
    for (const ex of normalizedExams) {
      items.push({
        key: `exam:${ex.id}`,
        entityType: 'exam',
        courseId,
        entityId: ex.id,
        payload: {
          examId: ex.id,
          courseId,
          score: ex.score,
          createdAt: ex.createdAt,
          payload: ex,
        },
        updatedAtMs: now,
      });
    }
    for (const [sid, note] of Object.entries(normalizedNotes)) {
      items.push({
        key: `note:${sid}`,
        entityType: 'note',
        courseId,
        entityId: sid,
        payload: {
          courseId,
          sectionId: sid,
          note,
          deleted: false,
          updatedAt: note.updatedAtMs ?? now,
        },
        updatedAtMs: now,
      });
    }
    void enqueueDirtyBatch(items);
  }

  if (typeof options?.ackSeq === 'number' && !options.preserveCursor) {
    const prevMeta = loadSyncMeta();
    saveSyncMeta({
      ...prevMeta,
      lastSyncSeq: Math.max(prevMeta.lastSyncSeq, options.ackSeq),
      lastSyncedAtMs: Date.now(),
    });
  }

  notifyProgressUpdate(snapshot);
  return snapshot;
}

/**
 * One-time automatic migration from legacy single-course localStorage keys
 * (`mayuan_prep_v1_*` and `xigai_prep_v1_*`) on the same origin.
 */
export function migrateLegacyLocalStorageIfNeeded(): boolean {
  try {
    if (typeof localStorage === 'undefined') return false;
    if (localStorage.getItem(PROGRESS_LS_KEYS.LEGACY_MIGRATED) === '1') return false;

    const prefixes: Array<{ courseId: 'mayuan' | 'xigai'; prefix: string }> = [
      { courseId: 'mayuan', prefix: 'mayuan_prep_v1_' },
      { courseId: 'xigai', prefix: 'xigai_prep_v1_' },
    ];

    let migratedAny = false;
    for (const { courseId, prefix } of prefixes) {
      const rawRecords = safeReadLS<Record<string, QuestionRecord> | null>(
        `${prefix}records`,
        null,
      );
      const rawExams = safeReadLS<MockExamRecord[] | null>(`${prefix}exam_history`, null);
      const rawNotes = safeReadLS<Record<string, SectionNote> | null>(
        `${prefix}custom_notes`,
        null,
      );
      const rawExamDate = localStorage.getItem(`${prefix}exam_date`) ?? undefined;
      const rawLastSec = localStorage.getItem(`${prefix}last_section`) ?? undefined;
      const rawActiveBank = localStorage.getItem(`${prefix}active_bank`) ?? undefined;

      const hasData =
        (rawRecords && Object.keys(rawRecords).length > 0) ||
        (rawExams && rawExams.length > 0) ||
        (rawNotes && Object.keys(rawNotes).length > 0) ||
        Boolean(rawExamDate);

      if (hasData) {
        migratedAny = true;
        mergeLegacyNormalizedProgress(courseId, {
          examDate: rawExamDate,
          records: rawRecords ?? {},
          exams: rawExams ?? [],
          notes: rawNotes ?? {},
        });
        if (rawLastSec || rawActiveBank) {
          const pref = getCoursePrefs(courseId);
          saveCoursePrefs(
            {
              ...pref,
              lastSectionId: rawLastSec ? toCanonicalId(courseId, rawLastSec) : pref.lastSectionId,
              activeBank:
                rawActiveBank && rawActiveBank !== 'all'
                  ? toCanonicalId(courseId, rawActiveBank)
                  : pref.activeBank,
            },
            false,
          );
        }
      }
    }

    // Copy global preferences if unified keys not yet set
    const globalMappings: Array<[string, string]> = [
      ['theme', 'sizheng_v1_theme'],
      ['daily_stats', 'sizheng_v1_daily_stats'],
      ['sound_enabled', 'sizheng_v1_sound_enabled'],
      ['auto_advance', 'sizheng_v1_auto_advance'],
      ['font_scale', 'sizheng_v1_font_scale'],
      ['onboarding_seen', 'sizheng_v1_onboarding_seen'],
    ];
    for (const [suffix, targetKey] of globalMappings) {
      if (!localStorage.getItem(targetKey)) {
        const val =
          localStorage.getItem(`xigai_prep_v1_${suffix}`) ??
          localStorage.getItem(`mayuan_prep_v1_${suffix}`);
        if (val !== null) {
          localStorage.setItem(targetKey, val);
        }
      }
    }

    localStorage.setItem(PROGRESS_LS_KEYS.LEGACY_MIGRATED, '1');
    return migratedAny;
  } catch {
    return false;
  }
}

export function filterRecordsForCourse(
  records: Record<string, QuestionRecord>,
  courseId: CourseId,
): Record<string, QuestionRecord> {
  const prefix = `${courseId}:`;
  const out: Record<string, QuestionRecord> = {};
  for (const [qid, rec] of Object.entries(records)) {
    if (qid.startsWith(prefix) || rec.courseId === courseId) {
      out[qid] = rec;
    }
  }
  return out;
}

export function filterExamsForCourse(
  exams: readonly MockExamRecord[],
  courseId: CourseId,
): MockExamRecord[] {
  const prefix = `${courseId}:`;
  return exams.filter((ex) => {
    if (ex.courseId) return ex.courseId === courseId;
    const firstQid = ex.items[0]?.questionId ?? '';
    if (firstQid.startsWith(prefix)) return true;
    return !isKnownCourseId(extractCourseId(firstQid) ?? undefined);
  });
}

export function filterNotesForCourse(
  notes: Record<string, SectionNote>,
  courseId: CourseId,
): Record<string, SectionNote> {
  const prefix = `${courseId}:`;
  const out: Record<string, SectionNote> = {};
  for (const [sid, note] of Object.entries(notes)) {
    if (sid.startsWith(prefix)) {
      out[sid] = note;
    }
  }
  return out;
}
