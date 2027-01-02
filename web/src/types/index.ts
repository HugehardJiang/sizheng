import type { SeasonalTheme } from '../features/seasonal/types';
import type { VaultBankId } from './vault';

export type KnownCourseId = 'mayuan' | 'xigai';
export type CourseId = KnownCourseId | (string & {});

export type BankId = string;
export type AnyBankId = BankId | VaultBankId;
export type BankFilter = 'all' | BankId;
export type QuestionType = 'judge' | 'single' | 'multiple';
export type WrongBookMode = 'spaced' | 'manual';

export interface OptionItem {
  key: string;
  text: string;
}

export interface TextbookPassage {
  location: string;
  text: string;
}

export interface TextbookExcerpt {
  /** Present when mode === 'per_option'; canonical option key (A/B/C/D) */
  optionKey?: string;
  /** Canonical paragraph IDs in bundle.textbookPassages */
  pids?: string[];
  /** Hydrated textbook location path from bundle.textbookPassages */
  location?: string;
  /** Hydrated verbatim textbook paragraphs (joined by newline) */
  quote?: string;
  /** Exact verbatim substring inside quote to emphasize */
  highlight?: string;
  /** True when this specific option in per_option mode has no textbook text */
  none?: boolean;
  /** Concise note when none === true */
  note?: string;
}

export interface TextbookQuote {
  mode: 'whole' | 'per_option' | 'none';
  excerpts?: TextbookExcerpt[];
  /** Explanation when mode === 'none' (starts with 无教材原文) */
  note?: string;
}

export interface Question {
  id: string;
  courseId?: CourseId;
  bankId: AnyBankId;
  bankName: string;
  chapterId: string;
  chapterTitle: string;
  sectionId: string;
  sectionTitle: string;
  type: QuestionType;
  number: number;
  stem: string;
  options: OptionItem[];
  answer: string[];
  answerStr: string;
  subTopic?: string;
  explanation?: string;
  textbookQuote?: TextbookQuote;
  answerNote?: string;
  notePointIds?: string[];
  mergedBankNames?: string[];
  /** Present on virtual/curated banks or after patch overlay */
  patched?: boolean;
}

export interface BankMeta {
  id: BankId;
  name: string;
  sourceFile: string;
  description: string;
  judgeCount: number;
  singleCount: number;
  multipleCount: number;
  totalCount: number;
  isCurated?: boolean;
  virtualOnly?: boolean;
}

export interface SectionMeta {
  id: string;
  chapterId: string;
  index: number;
  title: string;
  judgeCount: number;
  singleCount: number;
  multipleCount: number;
  totalCount: number;
}

export interface ChapterMeta {
  id: string;
  index: number;
  title: string;
  subtitle: string;
  sections: SectionMeta[];
}

export interface QuestionBankMeta {
  title: string;
  totalBanks: number;
  totalChapters: number;
  totalSections: number;
  totalQuestions: number;
  judgeCount: number;
  singleCount: number;
  multipleCount: number;
  generatedAt: string;
}

export interface QuestionBank {
  meta: QuestionBankMeta;
  banks: BankMeta[];
  chapters: ChapterMeta[];
  questions: Question[];
}

export interface NotePoint {
  id: string;
  heading: string;
  content: string;
  tags?: string[];
}

export interface SectionNote {
  sectionId: string;
  title: string;
  overview: string;
  points: NotePoint[];
  mnemonics?: string[];
  updatedAtMs?: number;
}

export interface KnowledgeNotesFile {
  meta?: {
    title?: string;
    version?: string;
    clozeSyntax?: string;
    description?: string;
  };
  sections: Record<string, SectionNote>;
}

export interface CuratedBankSpec {
  bankId: BankId;
  selectedIds: string[];
  synthesizedQuestionIds: string[];
}

export interface CourseBundle extends QuestionBank {
  courseId: CourseId;
  courseName?: string;
  shortName?: string;
  hash?: string;
  generatedAt?: string;
  notes: Record<string, SectionNote>;
  /** Deduplicated textbook paragraph dictionary referenced by Question.textbookQuote.excerpts[].pids */
  textbookPassages?: Record<string, TextbookPassage>;
  /** Virtual curated bank definition (e.g. mayuan:curated referencing selectedIds + synthesizedQuestionIds) */
  curatedBank?: CuratedBankSpec | null;
}

export interface ManifestCourseEntry {
  id: CourseId;
  name?: string;
  shortName?: string;
  bundleHash: string;
  bundleUrl: string;
  bundleBytes?: number;
  vaultHash?: string;
  vaultUrl?: string;
  vaultBytes?: number;
  questionCount?: number;
  curatedCount?: number;
  vaultQuestionCount?: number;
  patchesVersion?: number;
}

export interface SiteManifest {
  version: number;
  generatedAt: string;
  needsSetup?: boolean;
  seasonalTheme?: SeasonalTheme;
  courses: Record<string, ManifestCourseEntry>;
}

export interface QuestionPatchFields {
  stem?: string;
  options?: OptionItem[];
  answer?: string[];
  answerStr?: string;
  explanation?: string;
  answerNote?: string;
  sectionId?: string;
  hidden?: boolean;
}

export interface QuestionPatchEntry {
  patchVersion: number;
  updatedAt: number;
  fields: QuestionPatchFields;
}

export interface DisputedQuestionInfo {
  reportCount: number;
  topCategory?: string;
}

export interface CoursePatchesPayload {
  courseId: CourseId;
  version: number;
  generatedAt?: number;
  patches: Record<string, QuestionPatchEntry>;
  disputed: Record<string, DisputedQuestionInfo>;
  openCounts?: Record<string, number>;
}

export type AnswerSource =
  | 'practice'
  | 'exam'
  | 'wrong_book'
  | 'ebbinghaus'
  | 'multi_drill'
  | 'judge_drill'
  | 'bookmark';

export interface QuestionRecord {
  questionId: string;
  courseId?: CourseId;
  attempts: number;
  correctCount: number;
  wrongCount: number;
  consecutiveCorrect: number;
  inWrongBook: boolean;
  bookmarked: boolean;
  ebbinghausStage: number; // 0..6
  nextReviewAt: number | null;
  lastAttemptAt: number;
  lastCorrectAt?: number | null;
  lastWrongAt: number | null;
  bookmarkUpdatedAt?: number;
  lastResult: 'correct' | 'wrong';
  lastDurationSec?: number;
}

export interface MockExamChapterStat {
  chapterId: string;
  chapterTitle: string;
  total: number;
  correct: number;
  wrong: number;
  unanswered?: number;
}

export interface MockExamItemResult {
  questionId: string;
  userAnswer: string[];
  correctAnswer: string[];
  isCorrect: boolean;
  flagged: boolean;
  timeSpentSec: number;
}

export interface MockExamRecord {
  id: string;
  courseId?: CourseId;
  sourceLabel?: string;
  createdAt: number;
  durationUsedSec: number;
  totalLimitSec: number;
  singleTotal: number;
  singleCorrect: number;
  multipleTotal: number;
  multipleCorrect: number;
  score: number;
  maxScore: number;
  avgTimePerQuestionSec: number;
  chapterStats: MockExamChapterStat[];
  items: MockExamItemResult[];
}

export interface CoursePrefs {
  courseId: CourseId;
  examDate: string;
  lastSectionId: string;
  activeBank: BankFilter;
  excludedChapterIds?: string[];
  excludedSectionIds?: string[];
  updatedAtMs?: number;
}

export type ActiveTab = 'study' | 'mock' | 'review' | 'leaderboard' | 'vault';
export type ThemeMode = 'light' | 'dark';

export * from './vault';

export type QuestionVote = 'gem' | 'trash';
export type QuestionValueTier = 'gem' | 'normal' | 'low';
export type QuestionValueReason =
  | 'consensus_trash'
  | 'negative_disc'
  | 'trivial'
  | 'consensus_gem'
  | 'high_disc';

export interface TelemetryTrap {
  key: string;
  kind: 'wrong' | 'missed';
  pct: number;
}

export interface QuestionTelemetryStat {
  n: number;
  accuracy: number;
  avgSec: number;
  optionDist: Record<string, number>;
  topTrap?: TelemetryTrap;
  valueScore?: number;
  valueTier?: QuestionValueTier;
  valueReason?: QuestionValueReason;
  gemCount?: number;
  trashCount?: number;
}

export interface TelemetryValueModelMeta {
  minAnswers: number;
  minVotes: number;
  readyQuestions: number;
  gemQuestions: number;
  lowValueQuestions: number;
}

export interface TelemetryStatsPayload {
  enabled?: boolean;
  needsSetup?: boolean;
  generatedAt: number;
  minSamples: number;
  valueModel?: TelemetryValueModelMeta;
  questions: Record<string, QuestionTelemetryStat>;
}

export interface TelemetryAnswerMeta {
  questionId: string;
  selected: string[];
  durationMs: number;
  attemptNumber: number;
  source: AnswerSource;
  optionChangedCount?: number;
  tabHidden?: boolean;
}

export interface TelemetryVoteMeta {
  questionId: string;
  vote: QuestionVote | 'none';
  durationMs?: number;
}

export interface BackupPayload {
  app: 'sizheng' | 'xigai-exam-prep' | 'mayuan-exam-prep';
  version: number;
  exportedAt: string;
  courseId?: CourseId;
  examDate: string;
  coursePrefs?: Record<string, CoursePrefs>;
  records: Record<string, QuestionRecord>;
  examHistory: MockExamRecord[];
  customNotes: Record<string, SectionNote>;
}
