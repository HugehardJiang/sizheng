import type { SeasonalTheme } from '../features/seasonal/types';
import type { CoursePrefs, MockExamRecord, SectionNote } from '../types';

export type UserRole = 'user' | 'admin';

export interface UserDTO {
  id: number;
  username: string;
  displayName: string;
  email?: string;
  role: UserRole;
  trustLevel: number;
  syncSeq: number;
  banned: boolean;
  createdAt: number;
}

export interface SessionDTO {
  id: string;
  userAgent: string;
  ipPrefix: string;
  current: boolean;
  expiresAt: number;
  lastSeenAt: number;
}

export interface AuthUserResponse {
  ok: true;
  user: UserDTO;
}

export interface AuthMeResponse {
  ok: true;
  authenticated: boolean;
  user: UserDTO | null;
}

export interface AuthSessionsResponse {
  ok: true;
  sessions: SessionDTO[];
}

export interface OkResponse {
  ok: true;
}

/* -------------------------------------------------------------------------- */
/*  Sync & Legacy Migration                                                   */
/* -------------------------------------------------------------------------- */

export interface SyncRecordDelta {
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

export interface SyncExamDelta {
  examId: string;
  courseId: string;
  score: number;
  createdAt: number;
  payload: MockExamRecord;
}

export interface SyncNoteDelta {
  courseId: string;
  sectionId: string;
  note: SectionNote | null;
  deleted?: boolean;
  updatedAt: number;
}

export interface SyncPrefDelta {
  courseId: string;
  prefs: CoursePrefs;
  updatedAt: number;
}

export interface SyncDeltasBundle {
  records?: SyncRecordDelta[];
  exams?: SyncExamDelta[];
  notes?: SyncNoteDelta[];
  prefs?: SyncPrefDelta[];
}

export interface SyncDeltaRequest {
  lastSyncSeq: number;
  records?: SyncRecordDelta[];
  exams?: SyncExamDelta[];
  notes?: SyncNoteDelta[];
  prefs?: SyncPrefDelta[];
}

export interface RejectedSyncEntity {
  courseId: string;
  entityId: string;
  reason: string;
}

export interface SyncDeltaResponse {
  ok: true;
  ackSeq: number;
  serverTimeMs: number;
  deltas: SyncDeltasBundle;
  rejectedNotes?: RejectedSyncEntity[];
}

export type LegacySource = 'mayuan' | 'xigai';

export interface LegacyMigrateNormalized {
  examDate?: string;
  records: SyncRecordDelta[];
  exams: SyncExamDelta[];
  notes: SyncNoteDelta[];
}

export interface LegacyMigrateResponse {
  ok: true;
  source: LegacySource;
  summary: {
    recordCount: number;
    examCount: number;
    noteCount: number;
  };
  mergedToCloud: boolean;
  ackSeq?: number;
  normalized: LegacyMigrateNormalized;
}

/* -------------------------------------------------------------------------- */
/*  Vault                                                                     */
/* -------------------------------------------------------------------------- */

export type VaultScope = 'all' | 'mayuan' | 'xigai';

export interface VaultUnlockResponse {
  ok: true;
  scope: VaultScope;
  rawKeys: Record<string, string>;
  unlockedCourses: string[];
}

export interface VaultEntitlementsResponse {
  ok: true;
  rawKeys: Record<string, string>;
  unlockedCourses: string[];
}

/* -------------------------------------------------------------------------- */
/*  Question Comments                                                         */
/* -------------------------------------------------------------------------- */

export type CommentTag = 'mnemonic' | 'distinction' | 'source' | 'trap';
export type CommentStatus = 'approved' | 'pending' | 'rejected' | 'deleted';
export type CommentReportReason =
  | 'spam_ad'
  | 'abuse_flame'
  | 'political_risk'
  | 'off_topic'
  | 'misleading';

export interface CommentDTO {
  id: number;
  courseId: string;
  questionId: string;
  userId: number;
  username: string;
  displayName: string;
  role: UserRole;
  parentId: number | null;
  tag: CommentTag;
  content: string;
  status: CommentStatus;
  likeCount: number;
  likedByMe: boolean;
  reportedByMe?: boolean;
  reportCount?: number;
  topReportReason?: CommentReportReason;
  reportReasons?: CommentReportReason[];
  isMine: boolean;
  createdAt: number;
}

export interface CommentCountsResponse {
  ok: true;
  courseId: string;
  counts: Record<string, number>;
}

export interface QuestionCommentsResponse {
  ok: true;
  questionId: string;
  total: number;
  pledgeAccepted?: boolean;
  comments: CommentDTO[];
}

export interface CreateCommentRequest {
  courseId?: string;
  parentId?: number | null;
  tag: CommentTag;
  content: string;
  pledgeAccepted?: boolean;
}

export interface CommunityPledgeResponse {
  ok: true;
  accepted: boolean;
  acceptedAt: number;
}

export interface ReportCommentResponse {
  ok: true;
  autoHidden: boolean;
  reportCount: number;
}

export interface CreateCommentResponse {
  ok: true;
  comment: CommentDTO;
  shadowPending: boolean;
}

export interface ToggleLikeResponse {
  ok: true;
  liked: boolean;
  likeCount: number;
}

/* -------------------------------------------------------------------------- */
/*  Errata & Hot Patches                                                      */
/* -------------------------------------------------------------------------- */

export type ErrataCategory =
  | 'wrong_answer'
  | 'typo'
  | 'bad_explanation'
  | 'outdated'
  | 'wrong_section';

export type ErrataStatus = 'open' | 'resolved_patched' | 'rejected' | 'duplicate';
export type ErrataVoteChoice = 'agree' | 'disagree' | 'none';

export interface ErrataReportDTO {
  id: number;
  courseId: string;
  questionId: string;
  userId: number;
  username?: string;
  displayName?: string;
  category: ErrataCategory;
  suggestedAnswer?: string;
  detail: string;
  status: ErrataStatus;
  adminReply?: string;
  agreeCount?: number;
  disagreeCount?: number;
  weightedScore?: number;
  myVote?: 'agree' | 'disagree' | '';
  isMine?: boolean;
  createdAt: number;
  resolvedAt?: number | null;
}

export interface QuestionErrataResponse {
  ok: true;
  questionId: string;
  hasActivePatch: boolean;
  reports: ErrataReportDTO[];
}

export interface VoteErrataResponse {
  ok: true;
  reportId: number;
  vote: ErrataVoteChoice;
  agreeCount: number;
  disagreeCount: number;
  weightedScore: number;
}

export interface QuestionPatchOption {
  key: string;
  text: string;
}

export interface QuestionPatchFields {
  stem?: string;
  options?: QuestionPatchOption[];
  answer?: string[];
  answerStr?: string;
  explanation?: string;
  answerNote?: string;
  sectionId?: string;
  hidden?: boolean;
}

export interface CoursePatchEntry {
  patchVersion: number;
  updatedAt: number;
  fields: QuestionPatchFields;
}

export interface DisputedQuestionEntry {
  reportCount: number;
  topCategory: ErrataCategory;
}

export interface CoursePatchesResponse {
  ok: true;
  courseId: string;
  version: number;
  generatedAt: number;
  patches: Record<string, CoursePatchEntry>;
  disputed: Record<string, DisputedQuestionEntry>;
  openCounts?: Record<string, number>;
}

/* -------------------------------------------------------------------------- */
/*  Admin Workbench                                                           */
/* -------------------------------------------------------------------------- */

export type AdminAuditMode = 'auto_trust' | 'strict';
export type CommentModerationAction = 'approve' | 'reject' | 'delete';

export interface AdminCommentsResponse {
  ok: true;
  total: number;
  auditMode: AdminAuditMode;
  comments: CommentDTO[];
}

export interface AdminReportGroupDTO {
  courseId: string;
  questionId: string;
  openCount: number;
  totalCount: number;
  netWeightedScore?: number;
  latestAt: number;
  consensusAnswer?: string;
  reports: ErrataReportDTO[];
  activePatch?: QuestionPatchFields | null;
}

export interface AdminReportsResponse {
  ok: true;
  groups: AdminReportGroupDTO[];
}

export interface AdminPatchItemDTO {
  patchVersion: number;
  courseId: string;
  questionId: string;
  fields: QuestionPatchFields;
  approvedBy?: number;
  sourceReportId?: number | null;
  updatedAt: number;
}

export interface AdminPatchesResponse {
  ok: true;
  patches: AdminPatchItemDTO[];
}

export interface AdminVaultPasscodeDTO {
  id: number;
  codeMasked?: string;
  codePreview?: string;
  scope: VaultScope;
  label: string;
  enabled: boolean;
  maxUses: number;
  usedCount: number;
  expiresAt?: number | null;
  createdAt: number;
}

export interface AdminVaultPasscodesResponse {
  ok: true;
  passcodes: AdminVaultPasscodeDTO[];
}

export interface AdminVaultKeyStatusDTO {
  courseId: string;
  configured: boolean;
  vaultHash?: string;
  updatedAt?: number;
}

export interface AdminVaultKeysResponse {
  ok: true;
  keys: AdminVaultKeyStatusDTO[];
}

export interface AdminVaultKeysImportResponse {
  ok: true;
  importedCourses: string[];
  keys: AdminVaultKeyStatusDTO[];
}

export interface AdminSiteSettingsDTO {
  auditMode: AdminAuditMode;
  legacyMayuanUrl: string;
  legacyXigaiUrl: string;
  seasonalTheme?: SeasonalTheme;
}

export interface AdminSiteSettingsResponse {
  ok: true;
  settings?: AdminSiteSettingsDTO;
  auditMode?: AdminAuditMode;
  legacyMayuanUrl?: string;
  legacyXigaiUrl?: string;
  seasonalTheme?: SeasonalTheme;
}

export interface AdminUserVaultUnlockDTO {
  courseId: string;
  passcodeId?: number;
  codePreview?: string;
  passcodeLabel?: string;
  passcodeScope?: string;
  unlockedAt: number;
}

export interface AdminUserDTO {
  id: number;
  username: string;
  displayName: string;
  email?: string;
  role: UserRole;
  trustLevel: number;
  syncSeq: number;
  banned: boolean;
  createdAt: number;
  vaultUnlocks?: AdminUserVaultUnlockDTO[];
  cloudQuestionRecords?: number;
  mockExamCount?: number;
  lastSeenAt?: number;
  activeSessions?: number;
}

export interface AdminUsersSummaryDTO {
  totalUsers: number;
  vaultUnlockedUsers: number;
  bannedUsers: number;
}

export interface AdminUsersResponse {
  ok: true;
  total?: number;
  summary?: AdminUsersSummaryDTO;
  users: AdminUserDTO[];
}

export interface AdminUserSessionDTO {
  ipPrefix: string;
  userAgent: string;
  createdAt: number;
  lastSeenAt: number;
  expiresAt: number;
  active: boolean;
}

export interface AdminUserCourseStudyDTO {
  courseId: string;
  recordCount: number;
  attemptedQuestions: number;
  totalAttempts: number;
  correctCount: number;
  wrongCount: number;
  accuracyPct: number;
  masteredCount: number;
  wrongBookCount: number;
  bookmarkedCount: number;
  mockExamCount: number;
  avgExamScore?: number;
  bestExamScore?: number;
  customNoteCount: number;
  lastStudyAt?: number;
  snapshotUpdatedAt?: number;
}

export interface AdminUserRecentExamDTO {
  examId: string;
  courseId: string;
  score: number;
  createdAt: number;
}

export interface AdminUserDetailDTO {
  user: {
    id: number;
    username: string;
    displayName: string;
    email?: string;
    role: UserRole;
    banned: boolean;
    trustLevel: number;
    syncSeq: number;
    createdAt: number;
    updatedAt: number;
  };
  activity: {
    activeSessions: number;
    totalSessions: number;
    lastSeenAt?: number;
    lastLoginAt?: number;
    recentSessions: AdminUserSessionDTO[];
  };
  vaultUnlocks: AdminUserVaultUnlockDTO[];
  study: {
    totalCloudRecords: number;
    attemptedQuestions: number;
    totalAttempts: number;
    correctCount: number;
    wrongCount: number;
    accuracyPct: number;
    masteredCount: number;
    wrongBookCount: number;
    bookmarkedCount: number;
    mockExamCount: number;
    customNoteCount: number;
    lastStudyAt?: number;
    courses: AdminUserCourseStudyDTO[];
    recentExams: AdminUserRecentExamDTO[];
  };
  community: {
    pledgeAcceptedAt?: number;
    abuseStrikes: number;
    cooldownUntil?: number;
    commentsApproved: number;
    commentsPending: number;
    commentsRejected: number;
    commentLikesReceived: number;
    errataSubmitted: number;
    errataOpen: number;
    errataPatched: number;
    errataRejected: number;
    errataVotesCast: number;
    commentReportsFiled: number;
  };
}

export interface AdminUserDetailResponse {
  ok: true;
  detail: AdminUserDetailDTO;
}

export interface AdminCourseStatDTO {
  courseId: string;
  syncedUsers: number;
  cloudQuestionRecords: number;
  mockExams: number;
  telemetryAnswers: number;
  approvedComments: number;
  openErrata: number;
  activePatches: number;
  vaultUnlocks: number;
}

export interface AdminDailyTrendPoint {
  date: string;
  newUsers: number;
  activeSyncUsers: number;
  mockExams: number;
  comments: number;
}

export interface AdminDashboardStatsDTO {
  generatedAt: number;
  runtime: {
    version: string;
    dbEngine: string;
    cacheMode: string;
    uptimeSec: number;
  };
  users: {
    total: number;
    new24h: number;
    new7d: number;
    banned: number;
    pledged: number;
  };
  activity: {
    dau: number;
    wau: number;
    mau: number;
    activeSessions: number;
    stickinessPct: number;
  };
  study: {
    syncSnapshots: number;
    cloudQuestionRecords: number;
    mockExams: number;
    customNotes: number;
    telemetryAnswers: number;
    telemetryQuestions: number;
  };
  vault: {
    totalUnlocks: number;
    activePasscodes: number;
    totalRedemptions: number;
  };
  governance: {
    commentsApproved: number;
    commentsPending: number;
    commentsRejected: number;
    openCommentReports: number;
    errataOpen: number;
    errataPatched: number;
    errataVotesTotal: number;
    usersWithStrikes: number;
    telemetryRejected: number;
  };
  courses: AdminCourseStatDTO[];
  dailyTrend: AdminDailyTrendPoint[];
}

export interface AdminStatsResponse {
  ok: true;
  stats: AdminDashboardStatsDTO;
}

/* -------------------------------------------------------------------------- */
/*  Reciprocal Opt-In Study Leaderboard                                       */
/* -------------------------------------------------------------------------- */

export type LeaderboardCourseScope = 'all' | 'mayuan' | 'xigai';
export type LeaderboardSortKey = 'attempted' | 'mastered' | 'accuracy' | 'exams';

export interface LeaderboardEntryDTO {
  rank: number;
  userId: number;
  username: string;
  displayName: string;
  attemptedQuestions: number;
  masteredCount: number;
  totalAttempts: number;
  accuracyPct: number;
  mockExamCount: number;
  bestExamScore: number;
  lastStudyAt: number;
  isMe?: boolean;
}

export interface LeaderboardMyRankDTO extends LeaderboardEntryDTO {
  qualified: boolean;
  percentilePct: number;
  joinedAt: number;
}

export interface LeaderboardResponse {
  ok: true;
  authenticated: boolean;
  optedIn: boolean;
  course: LeaderboardCourseScope;
  sort: LeaderboardSortKey;
  minAccuracyQuestions: number;
  participantCount: number;
  qualifiedCount: number;
  updatedAt: number;
  entries?: LeaderboardEntryDTO[];
  me?: LeaderboardMyRankDTO | null;
}

export interface LeaderboardOptInResponse {
  ok: true;
  optedIn: boolean;
  participantCount: number;
}
