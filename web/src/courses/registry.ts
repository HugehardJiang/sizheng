import type { BankFilter, CourseId, KnownCourseId } from '../types';

export interface CourseMockConfig {
  singleTarget: number;
  multipleTarget: number;
  durationSec: number;
  singlePoints: number;
  multiplePoints: number;
  paceLimitSec: number;
  defaultSource: string;
  /** Optional preferred source ordering in mock lobby */
  preferredSourceOrder?: string[];
  /** Bank IDs that receive a "推荐" badge */
  recommendedBankIds?: string[];
  /** Bank IDs that receive a "新" badge */
  newBadgeBankIds?: string[];
}

export interface CourseConfig {
  id: KnownCourseId;
  shortName: string;
  name: string;
  fullTitle: string;
  subtitle: string;
  hotkey: string;
  hotkeyDigit: '1' | '2';
  defaultSectionId: string;
  defaultBankFilter: BankFilter;
  /** Explicit bank ordering priority for deduplication (lower = higher priority) */
  bankPriority: Record<string, number>;
  /** Bank IDs considered curated sprint banks (deprioritized behind source banks during dedup) */
  curatedBankIds: string[];
  mockConfig: CourseMockConfig;
  getDefaultExamDate: (now?: Date) => string;
}

export function computeNextJanExamDate(day = 6, now = new Date()): string {
  const year = now.getFullYear();
  const candidate = new Date(year, 0, day);
  const today = new Date(year, now.getMonth(), now.getDate());
  if (candidate.getTime() < today.getTime()) {
    return `${year + 1}-01-${String(day).padStart(2, '0')}`;
  }
  return `${year}-01-${String(day).padStart(2, '0')}`;
}

export const COURSE_LIST: readonly CourseConfig[] = [
  {
    id: 'mayuan',
    shortName: '马原',
    name: '马克思主义基本原理',
    fullTitle: '马原备考通',
    subtitle: '《马克思主义基本原理》期末机考备考系统',
    hotkey: 'Alt+1',
    hotkeyDigit: '1',
    defaultSectionId: 'mayuan:ch0-s1',
    defaultBankFilter: 'all',
    bankPriority: {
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
    },
    curatedBankIds: ['mayuan:curated', 'curated'],
    mockConfig: {
      singleTarget: 40,
      multipleTarget: 10,
      durationSec: 30 * 60,
      singlePoints: 2,
      multiplePoints: 2,
      paceLimitSec: 24,
      defaultSource: 'mayuan:1jikao',
      preferredSourceOrder: [
        'mayuan:1jikao',
        'mayuan:moti210',
        'mayuan:curated',
        'all_dedup',
        'mayuan:103',
      ],
      recommendedBankIds: ['mayuan:1jikao'],
      newBadgeBankIds: ['mayuan:moti210', 'mayuan:curated'],
    },
    getDefaultExamDate: (now) => computeNextJanExamDate(6, now),
  },
  {
    id: 'xigai',
    shortName: '习概',
    name: '习近平新时代中国特色社会主义思想概论',
    fullTitle: '习概备考通',
    subtitle: '《习近平新时代中国特色社会主义思想概论》期末机考备考系统',
    hotkey: 'Alt+2',
    hotkeyDigit: '2',
    defaultSectionId: 'xigai:ch0-s1',
    defaultBankFilter: 'all',
    bankPriority: {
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
    },
    curatedBankIds: ['xigai:jingxuan', 'jingxuan'],
    mockConfig: {
      singleTarget: 50,
      multipleTarget: 10,
      durationSec: 30 * 60,
      singlePoints: 1.5,
      multiplePoints: 2.5,
      paceLimitSec: 24,
      defaultSource: 'all_dedup',
      preferredSourceOrder: ['all_dedup', 'xigai:jingxuan'],
      recommendedBankIds: [],
      newBadgeBankIds: ['xigai:jingxuan'],
    },
    getDefaultExamDate: (now) => computeNextJanExamDate(14, now),
  },
] as const;

export const COURSES_BY_ID: Readonly<Record<KnownCourseId, CourseConfig>> = {
  mayuan: COURSE_LIST[0],
  xigai: COURSE_LIST[1],
};

export const DEFAULT_COURSE_ID: KnownCourseId = 'mayuan';

export function isKnownCourseId(value: string | null | undefined): value is KnownCourseId {
  return value === 'mayuan' || value === 'xigai';
}

export function getCourseConfig(courseId: CourseId): CourseConfig {
  if (isKnownCourseId(courseId)) {
    return COURSES_BY_ID[courseId];
  }
  return COURSES_BY_ID[DEFAULT_COURSE_ID];
}

/**
 * Idempotently prefix a raw entity ID with `{courseId}:`.
 * Example: toCanonicalId('mayuan', 'ch0-s1') -> 'mayuan:ch0-s1'
 * Example: toCanonicalId('mayuan', 'mayuan:ch0-s1') -> 'mayuan:ch0-s1'
 */
export function toCanonicalId(courseId: CourseId, rawId: string): string {
  const trimmed = rawId.trim();
  if (!trimmed) return trimmed;
  const prefix = `${courseId}:`;
  if (trimmed.startsWith(prefix)) return trimmed;
  // Preserve already-namespaced IDs belonging to another known course
  const colonIdx = trimmed.indexOf(':');
  if (colonIdx > 0 && isKnownCourseId(trimmed.slice(0, colonIdx))) {
    return trimmed;
  }
  return `${prefix}${trimmed}`;
}

/**
 * Strip `{courseId}:` (or any known course prefix when courseId is omitted) from a canonical ID.
 */
export function stripCoursePrefix(canonicalId: string, courseId?: CourseId): string {
  if (courseId) {
    const prefix = `${courseId}:`;
    return canonicalId.startsWith(prefix) ? canonicalId.slice(prefix.length) : canonicalId;
  }
  const colonIdx = canonicalId.indexOf(':');
  if (colonIdx > 0 && isKnownCourseId(canonicalId.slice(0, colonIdx))) {
    return canonicalId.slice(colonIdx + 1);
  }
  return canonicalId;
}

/**
 * Extract the courseId namespace from a canonical ID, or null if unprefixed.
 */
export function extractCourseId(canonicalId: string): KnownCourseId | null {
  const colonIdx = canonicalId.indexOf(':');
  if (colonIdx <= 0) return null;
  const candidate = canonicalId.slice(0, colonIdx);
  return isKnownCourseId(candidate) ? candidate : null;
}

/**
 * Determine whether an entity ID belongs to the given course.
 */
export function belongsToCourse(canonicalId: string, courseId: CourseId): boolean {
  return canonicalId.startsWith(`${courseId}:`);
}
