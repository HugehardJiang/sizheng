import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import {
  Suspense,
  lazy,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { fetchVaultEntitlements, unlockVaultPasscode } from './api';
import { ConfettiBurst } from './components/ConfettiBurst';
import { HeaderToolsPopover, LeftFocusDock } from './components/FocusToolsDock';
import { Header } from './components/Header';
import type { SessionStats, StudySubMode } from './components/LearningRadarPanel';
import type { TourStepId } from './components/OnboardingTour';
import { PracticeView } from './components/PracticeView';
import { SplashScreen } from './components/SplashScreen';
import { StudyModule } from './components/StudyModule';
import { Button, BuugooLogo, Card, Drawer, InlineAlert, StatusPill } from './components/bui';
import type { GradedState } from './components/practice/PracticeFeedback';
import {
  CURRENT_APP_VERSION,
  compareSemver,
  loadLastSeenChangelogVersion,
  saveLastSeenChangelogVersion,
} from './data/changelog';
import {
  COURSE_LIST,
  extractCourseId,
  getCourseConfig,
  isKnownCourseId,
} from './courses';
import {
  applyPatchesToBundle,
  clearCourseVaultKey,
  type DirtyQueueItem,
  emptyPatchesPayload,
  enqueueDirtyBatch,
  enqueueExamDirty,
  enqueueNoteDirty,
  enqueueRecordDirty,
  fetchCoursePatches,
  fetchSiteManifest,
  filterExamsForCourse,
  filterNotesForCourse,
  getCoursePrefs,
  hydrateProgressFromIDB,
  loadAllCoursePrefs,
  loadAllVaultKeys,
  loadCourseBundle,
  loadCourseVaultEnvelope,
  mergeCustomNotes,
  mergeExamHistory,
  mergeLegacyNormalizedProgress,
  mergeRecordMaps,
  migrateLegacyLocalStorageIfNeeded,
  onProgressExternalUpdate,
  saveCoursePrefs,
  saveMultipleVaultKeys,
  syncProgressFromStorageEvent,
} from './db';
import { AccountPill } from './features/auth/AccountPill';
import { useAuth } from './features/auth/AuthContext';
import { AuthProvider } from './features/auth/AuthProvider';
import { useCloudDeltaSync } from './features/auth/useCloudDeltaSync';
import { QuestionCommentsSection, useCommentCounts } from './features/comments';
import { ErrataReportButton } from './features/errata/ErrataReportButton';
import { QuestionErrataSection } from './features/errata/QuestionErrataSection';
import { useMyErrataStatus } from './features/errata/useMyErrataStatus';
import { normalizeSeasonalTheme, type SeasonalTheme } from './features/seasonal';
import { useConfigureFocusTools } from './hooks/useFocusTools';
import { EASE_OUT, prefersReducedMotion } from './lib/motion';
import type {
  ActiveTab,
  BackupPayload,
  BankFilter,
  CourseBundle,
  CourseId,
  CoursePatchesPayload,
  CoursePrefs,
  KnownCourseId,
  MockExamRecord,
  Question,
  QuestionRecord,
  QuestionTelemetryStat,
  QuestionVote,
  SectionNote,
  SiteManifest,
  TelemetryAnswerMeta,
  TelemetryValueModelMeta,
  ThemeMode,
  VaultPayload,
  WrongBookMode,
} from './types';
import { resolveExcludedSectionSet } from './utils/examGenerator';
import {
  buildQuickSprintQuestions,
  dedupeStudyQuestions,
  selectStudyQuestions,
} from './utils/questionUtils';
import { playMilestoneSound, playSoftClick } from './utils/sound';
import {
  type DailyStats,
  EBBINGHAUS_INTERVALS_MS,
  type FontScale,
  QQ_GROUP_NUMBER,
  STORAGE_KEYS,
  applyAnswerRecord,
  isDueForEbbinghaus,
  loadActiveCourse,
  loadAutoAdvance,
  loadShuffleOptions,
  loadCommunityPromptSeen,
  loadCustomNotes,
  loadDailyStats,
  loadDedupeEnabled,
  loadExamHistory,
  loadFontScale,
  loadMasteredPoints,
  loadOnboardingSeen,
  loadQuestionVotes,
  loadRecords,
  loadSectionCursors,
  loadSkipLowValue,
  loadSoundEnabled,
  loadTheme,
  loadWrongBookMode,
  loadZenMode,
  onStorageError,
  recordDailyActivity,
  saveActiveCourse,
  saveAutoAdvance,
  saveShuffleOptions,
  saveCommunityPromptSeen,
  saveCustomNotes,
  saveDailyStats,
  saveDedupeEnabled,
  saveExamHistory,
  saveFontScale,
  saveMasteredPoints,
  saveOnboardingSeen,
  saveQuestionVotes,
  saveRecords,
  saveSectionCursors,
  saveSkipLowValue,
  saveSoundEnabled,
  saveTheme,
  saveWrongBookMode,
  saveZenMode,
  toggleBookmarkRecord,
} from './utils/storage';
import {
  fetchTelemetryStatsPayload,
  loadTelemetryEnabled,
  saveTelemetryEnabled,
  telemetryCollector,
} from './utils/telemetry';
import { decryptVaultWithRawKey } from './utils/vaultCrypto';

const AdminWorkbenchLazy = lazy(() => import('./features/admin'));
const SetupWizardModal = lazy(() => import('./features/setup'));
const SeasonalThemeLayerLazy = lazy(() => import('./features/seasonal/SeasonalThemeLayer'));
const MockExamModuleLazy = lazy(() =>
  import('./components/MockExamModule').then((m) => ({ default: m.MockExamModule })),
);
const ReviewModuleLazy = lazy(() =>
  import('./components/ReviewModule').then((m) => ({ default: m.ReviewModule })),
);
const VaultModuleLazy = lazy(() =>
  import('./components/VaultModule').then((m) => ({ default: m.VaultModule })),
);
const LeaderboardModuleLazy = lazy(() =>
  import('./features/leaderboard/LeaderboardModule').then((m) => ({
    default: m.LeaderboardModule,
  })),
);
const SearchModalLazy = lazy(() =>
  import('./components/SearchModal').then((m) => ({ default: m.SearchModal })),
);
const BackupModalLazy = lazy(() =>
  import('./components/BackupModal').then((m) => ({ default: m.BackupModal })),
);
const CloudSyncModalLazy = lazy(() =>
  import('./components/CloudSyncModal').then((m) => ({ default: m.CloudSyncModal })),
);
const LearningRadarPanelLazy = lazy(() =>
  import('./components/LearningRadarPanel').then((m) => ({ default: m.LearningRadarPanel })),
);
const LegacyImportModalLazy = lazy(() =>
  import('./features/auth/LegacyImportModal').then((m) => ({ default: m.LegacyImportModal })),
);
const AccountDrawerLazy = lazy(() =>
  import('./features/auth/AccountDrawer').then((m) => ({ default: m.AccountDrawer })),
);
const AuthDialogLazy = lazy(() =>
  import('./features/auth/AuthDialog').then((m) => ({ default: m.AuthDialog })),
);
const MyReportsDrawerLazy = lazy(() =>
  import('./features/errata/MyReportsDrawer').then((m) => ({ default: m.MyReportsDrawer })),
);
const ChangelogModalLazy = lazy(() =>
  import('./components/ChangelogModal').then((m) => ({ default: m.ChangelogModal })),
);
const OnboardingTourLazy = lazy(() =>
  import('./components/OnboardingTour').then((m) => ({ default: m.OnboardingTour })),
);
const VaultUnlockModalLazy = lazy(() =>
  import('./components/VaultUnlockModal').then((m) => ({ default: m.VaultUnlockModal })),
);
const CommunityModalLazy = lazy(() =>
  import('./components/CommunityModal').then((m) => ({ default: m.CommunityModal })),
);

function ModuleSuspenseFallback() {
  return (
    <div className="mx-auto max-w-md px-4 py-16">
      <Card radius="2xl" className="flex flex-col items-center gap-2.5 p-6 text-center">
        <div
          aria-hidden="true"
          className="size-5 animate-spin rounded-full border-2 border-zinc-200 border-t-zinc-900 dark:border-zinc-800 dark:border-t-zinc-100"
        />
        <span className="text-xs font-medium text-zinc-500 dark:text-zinc-400">正在加载模块…</span>
      </Card>
    </div>
  );
}

const GOAL_CYCLE = [20, 30, 50, 80] as const;
const FONT_SCALE_CYCLE: FontScale[] = ['normal', 'large', 'xlarge'];
const FONT_SCALE_TEXT: Record<FontScale, string> = {
  normal: '标准 (A)',
  large: '偏大 (A+)',
  xlarge: '大号 (A++)',
};

// Perform one-time migration from legacy single-course localStorage keys before initial state load
migrateLegacyLocalStorageIfNeeded();

function getQueryParam(key: string): string | null {
  try {
    return new URLSearchParams(window.location.search).get(key);
  } catch {
    return null;
  }
}

function getInitialCourse(): KnownCourseId {
  const param = getQueryParam('course');
  if (isKnownCourseId(param)) return param;
  return loadActiveCourse();
}

function getInitialTab(): ActiveTab {
  if (getQueryParam('tour') === '1') return 'study';
  const param = getQueryParam('tab');
  if (param === 'study' || param === 'mock' || param === 'review' || param === 'leaderboard') {
    return param;
  }
  return 'study';
}

function getInitialTheme(): ThemeMode {
  const param = getQueryParam('theme');
  if (param === 'light' || param === 'dark') return param;
  return loadTheme();
}

function shouldShowSplashOnBoot(): boolean {
  const param = getQueryParam('splash');
  if (param === '0') return false;
  if (param === '1') return true;
  try {
    return sessionStorage.getItem('sizheng_splash_seen') !== '1';
  } catch {
    return false;
  }
}

function shouldAutoOpenAdmin(): boolean {
  if (typeof window === 'undefined') return false;
  return window.location.pathname === '/admin' || getQueryParam('admin') === '1';
}

function AppShell() {
  const { user, isAdmin, refreshUser } = useAuth();
  const syncState = useCloudDeltaSync();
  const myErrata = useMyErrataStatus(user?.id ?? null);

  const [showSplash, setShowSplash] = useState<boolean>(() => shouldShowSplashOnBoot());
  const [activeCourse, setActiveCourse] = useState<KnownCourseId>(() => getInitialCourse());
  const [activeTab, setActiveTab] = useState<ActiveTab>(() => getInitialTab());

  // Course bundles, manifest, and live errata patches (lazy-loaded & cached in IndexedDB)
  const [manifest, setManifest] = useState<SiteManifest | null>(null);
  const [bundlesByCourse, setBundlesByCourse] = useState<Record<string, CourseBundle>>({});
  const [patchesByCourse, setPatchesByCourse] = useState<Record<string, CoursePatchesPayload>>({});
  const [bundleErrorsByCourse, setBundleErrorsByCourse] = useState<Record<string, string | null>>(
    {},
  );
  const [bundleRetryNonce, setBundleRetryNonce] = useState<number>(0);

  // Per-course preferences (examDate, lastSectionId, activeBank)
  const [coursePrefsMap, setCoursePrefsMap] = useState<Record<string, CoursePrefs>>(() =>
    loadAllCoursePrefs(),
  );

  // Global preferences
  const [dedupeEnabled, setDedupeEnabled] = useState<boolean>(() => loadDedupeEnabled());
  const [autoAdvance, setAutoAdvance] = useState<boolean>(() => loadAutoAdvance());
  const [shuffleOptions, setShuffleOptions] = useState<boolean>(() => loadShuffleOptions());
  const [theme, setTheme] = useState<ThemeMode>(() => getInitialTheme());
  const [soundEnabled, setSoundEnabled] = useState<boolean>(() => loadSoundEnabled());

  // Unified namespaced progress state (IDB + localStorage mirror)
  const [records, setRecords] = useState<Record<string, QuestionRecord>>(() => loadRecords());
  const recordsRef = useRef(records);

  const [dailyStats, setDailyStats] = useState<DailyStats>(() => loadDailyStats());
  const dailyStatsRef = useRef(dailyStats);

  useEffect(() => {
    recordsRef.current = records;
  }, [records]);

  useEffect(() => {
    dailyStatsRef.current = dailyStats;
  }, [dailyStats]);

  const [nowTs, setNowTs] = useState<number>(() => Date.now());
  useEffect(() => {
    const id = window.setInterval(() => setNowTs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  const [masteredPoints, setMasteredPoints] = useState<Record<string, boolean>>(() =>
    loadMasteredPoints(),
  );
  const [sectionCursors, setSectionCursors] = useState<Record<string, string>>(() =>
    loadSectionCursors(),
  );
  const [examHistory, setExamHistory] = useState<MockExamRecord[]>(() => loadExamHistory());
  const [customNotes, setCustomNotes] = useState<Record<string, SectionNote>>(() =>
    loadCustomNotes(),
  );

  // Feature modals & drawers
  const [authDialogOpen, setAuthDialogOpen] = useState(false);
  const [authDialogMode, setAuthDialogMode] = useState<'login' | 'register'>('login');
  const [accountDrawerOpen, setAccountDrawerOpen] = useState(false);
  const [legacyImportOpen, setLegacyImportOpen] = useState(false);
  const [myReportsOpen, setMyReportsOpen] = useState(false);
  const [adminOpen, setAdminOpen] = useState<boolean>(() => shouldAutoOpenAdmin());
  const [setupWizardDismissed, setSetupWizardDismissed] = useState(false);
  const [setupWizardManualOpen, setSetupWizardManualOpen] = useState(false);

  const [backupModalOpen, setBackupModalOpen] = useState(false);
  const [searchModalOpen, setSearchModalOpen] = useState(false);
  const [searchDrill, setSearchDrill] = useState<{
    title: string;
    exitLabel?: string;
    questions: Question[];
  } | null>(null);
  const [studyViewMode, setStudyViewMode] = useState<'notes' | 'practice'>('notes');
  const [studySprintActive, setStudySprintActive] = useState(false);
  const [mockExamRunning, setMockExamRunning] = useState(false);
  const [reviewDrillActive, setReviewDrillActive] = useState(false);
  const [vaultQuizActive, setVaultQuizActive] = useState(false);
  const [radarDrawerOpen, setRadarDrawerOpen] = useState(false);
  const [zenMode, setZenMode] = useState<boolean>(() => loadZenMode());
  const [fontScale, setFontScale] = useState<FontScale>(() => loadFontScale());
  const [sessionStats, setSessionStats] = useState<SessionStats>({
    answered: 0,
    correct: 0,
    streak: 0,
  });
  const [highlightPointId, setHighlightPointId] = useState<string | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const [confettiTrigger, setConfettiTrigger] = useState(0);
  const [toast, setToast] = useState<string | null>(null);

  // Telemetry state (per-course)
  const [telemetryEnabled, setTelemetryEnabled] = useState<boolean>(() => loadTelemetryEnabled());
  const [telemetryByCourse, setTelemetryByCourse] = useState<
    Record<string, Record<string, QuestionTelemetryStat>>
  >({});
  const [telemetryModelByCourse, setTelemetryModelByCourse] = useState<
    Record<string, TelemetryValueModelMeta | undefined>
  >({});
  const [questionVotes, setQuestionVotes] = useState<Record<string, QuestionVote>>(() =>
    loadQuestionVotes(),
  );
  const [skipLowValue, setSkipLowValue] = useState<boolean>(() => loadSkipLowValue());
  const [wrongBookMode, setWrongBookMode] = useState<WrongBookMode>(() => loadWrongBookMode());
  const wrongBookModeRef = useRef<WrongBookMode>(wrongBookMode);

  // User-facing cumulative changelog modal
  const [changelogOpen, setChangelogOpen] = useState(false);
  const [changelogPrevSeen, setChangelogPrevSeen] = useState<string | null>(() =>
    loadLastSeenChangelogVersion(),
  );
  const changelogAutoCheckedRef = useRef(false);

  // Onboarding tour
  const [onboardingOpen, setOnboardingOpen] = useState<boolean>(() => {
    if (getQueryParam('tour') === '1') return true;
    if (loadOnboardingSeen()) return false;
    const hasPriorProgress = Object.keys(records).length > 0 || examHistory.length > 0;
    if (hasPriorProgress) {
      saveOnboardingSeen(true);
      return false;
    }
    return true;
  });
  const [tourStep, setTourStep] = useState<TourStepId>('cloze-toggle');
  const [tourResetNonce, setTourResetNonce] = useState(0);
  const tourTimerRef = useRef<number | null>(null);
  const preTourSnapshotRef = useRef<{
    activeTab: ActiveTab;
    selectedSectionId: string;
    studyViewMode: 'notes' | 'practice';
    zenMode: boolean;
  } | null>(null);

  // Vault state (per-course DEKs & decrypted payloads)
  const [vaultKeys, setVaultKeys] = useState<Record<string, string>>(() => loadAllVaultKeys());
  const [vaultDataByCourse, setVaultDataByCourse] = useState<Record<string, VaultPayload | null>>(
    {},
  );
  const [vaultModalOpen, setVaultModalOpen] = useState<boolean>(
    () => getQueryParam('vault') === 'unlock',
  );
  const [cloudSyncModalOpen, setCloudSyncModalOpen] = useState(false);
  const [communitySeen, setCommunitySeen] = useState<boolean>(() => loadCommunityPromptSeen());
  const [communityManualOpen, setCommunityManualOpen] = useState(false);
  const [seasonalThemeOverride, setSeasonalThemeOverride] = useState<SeasonalTheme | null>(null);
  const activeSeasonalTheme: SeasonalTheme =
    seasonalThemeOverride ?? normalizeSeasonalTheme(manifest?.seasonalTheme);

  const courseConfig = useMemo(() => getCourseConfig(activeCourse), [activeCourse]);
  const commentCounts = useCommentCounts(activeCourse);

  const notify = useCallback((msg: string) => {
    setToast(msg);
    window.setTimeout(() => {
      setToast((cur) => (cur === msg ? null : cur));
    }, 3200);
  }, []);

  // Hydrate from IndexedDB on boot if localStorage was wiped/restricted
  useEffect(() => {
    let cancelled = false;
    void hydrateProgressFromIDB().then((snap) => {
      if (cancelled || !snap) return;
      recordsRef.current = snap.records;
      setRecords(snap.records);
      setExamHistory(snap.examHistory);
      setCustomNotes(snap.customNotes);
      setCoursePrefsMap(snap.coursePrefs);
      setVaultKeys(snap.vaultKeys);
    });
    return () => {
      cancelled = true;
    };
  }, []);

  // Subscribe to external progress merges (CRDT remote sync, logout reset, LegacyImportModal)
  useEffect(() => {
    return onProgressExternalUpdate((snap) => {
      recordsRef.current = snap.records;
      setRecords(snap.records);
      setExamHistory(snap.examHistory);
      setCustomNotes(snap.customNotes);
      setCoursePrefsMap(snap.coursePrefs);
      setVaultKeys(snap.vaultKeys);
      setVaultDataByCourse((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const cid of Object.keys(next)) {
          if (next[cid] && !snap.vaultKeys[cid]) {
            next[cid] = null;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      if (Object.keys(snap.vaultKeys).length === 0) {
        setActiveTab((cur) => (cur === 'vault' ? 'study' : cur));
      }
      setNowTs(Date.now());
    });
  }, []);

  // Restore cloud Vault entitlements when user signs in
  useEffect(() => {
    if (!user) return;
    let cancelled = false;
    fetchVaultEntitlements()
      .then((res) => {
        if (cancelled) return;
        if (res.rawKeys && Object.keys(res.rawKeys).length > 0) {
          const next = saveMultipleVaultKeys(res.rawKeys);
          setVaultKeys(next);
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [user]);

  // Load site manifest once on boot
  const manifestRef = useRef<SiteManifest | null>(null);
  useEffect(() => {
    manifestRef.current = manifest;
  }, [manifest]);

  // Lazy-load active course bundle + live hot-patches (cached in IndexedDB)
  const bundlesRef = useRef(bundlesByCourse);
  useEffect(() => {
    bundlesRef.current = bundlesByCourse;
  }, [bundlesByCourse]);

  useEffect(() => {
    let cancelled = false;

    const run = async () => {
      try {
        let currentManifest = manifestRef.current;
        if (!currentManifest) {
          currentManifest = await fetchSiteManifest();
          if (!cancelled && currentManifest) {
            setManifest(currentManifest);
          }
        }

        const [{ bundle }, patches] = await Promise.all([
          loadCourseBundle(activeCourse, currentManifest),
          fetchCoursePatches(activeCourse),
        ]);

        if (cancelled) return;
        setBundlesByCourse((prev) => ({ ...prev, [activeCourse]: bundle }));
        setPatchesByCourse((prev) => ({ ...prev, [activeCourse]: patches }));
        setBundleErrorsByCourse((prev) =>
          prev[activeCourse] ? { ...prev, [activeCourse]: null } : prev,
        );
      } catch (err) {
        if (cancelled) return;
        if (!bundlesRef.current[activeCourse]) {
          const msg = err instanceof Error ? err.message : '加载科目题库失败，请稍后重试';
          setBundleErrorsByCourse((prev) => ({ ...prev, [activeCourse]: msg }));
        }
      }
    };

    void run();
    return () => {
      cancelled = true;
    };
  }, [activeCourse, bundleRetryNonce]);

  // Keep document title & telemetry collector synced with active course
  useEffect(() => {
    telemetryCollector.setCourseId(activeCourse);
    document.title = `${courseConfig.shortName} · 思政备考通`;
  }, [activeCourse, courseConfig.shortName]);

  // Decrypt active course vault automatically whenever DEK is present
  const activeVaultKey = vaultKeys[activeCourse] ?? null;
  const activeVaultData = vaultDataByCourse[activeCourse] ?? null;

  useEffect(() => {
    if (!activeVaultKey || activeVaultData) return;
    let cancelled = false;
    loadCourseVaultEnvelope(activeCourse, manifest)
      .then((envelope) => {
        if (cancelled || !envelope) return;
        return decryptVaultWithRawKey(envelope, activeVaultKey).then((payload) => {
          if (!cancelled) {
            setVaultDataByCourse((prev) => ({ ...prev, [activeCourse]: payload }));
          }
        });
      })
      .catch(() => {
        if (!cancelled) {
          const next = clearCourseVaultKey(activeCourse);
          setVaultKeys(next);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [activeCourse, activeVaultKey, activeVaultData, manifest]);

  // Theme & font scale DOM sync
  useEffect(() => {
    const root = document.documentElement;
    if (theme === 'dark') {
      root.classList.add('dark');
      root.style.colorScheme = 'dark';
    } else {
      root.classList.remove('dark');
      root.style.colorScheme = 'light';
    }
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) {
      meta.setAttribute('content', theme === 'dark' ? '#000000' : '#FFFFFF');
    }
    saveTheme(theme);
  }, [theme]);

  useEffect(() => {
    document.documentElement.dataset.fontScale = fontScale;
  }, [fontScale]);

  // Telemetry lifecycle & per-course stats polling
  useEffect(() => {
    telemetryCollector.setEnabled(telemetryEnabled);
  }, [telemetryEnabled]);

  useEffect(() => {
    return telemetryCollector.bindLifecycle();
  }, []);

  useEffect(() => {
    let cancelled = false;
    const loadStats = () => {
      fetchTelemetryStatsPayload(activeCourse).then((res) => {
        if (cancelled || !res) return;
        setTelemetryByCourse((prev) => ({ ...prev, [activeCourse]: res.questions }));
        if (res.valueModel) {
          setTelemetryModelByCourse((prev) => ({ ...prev, [activeCourse]: res.valueModel }));
        }
      });
    };
    const initTimer = window.setTimeout(loadStats, 1000);
    const intervalId = window.setInterval(loadStats, 5 * 60_000);
    return () => {
      cancelled = true;
      window.clearTimeout(initTimer);
      window.clearInterval(intervalId);
    };
  }, [activeCourse]);

  // Shared mock-exam leave guard covering ALL view-replacing navigation entries
  const confirmLeaveMockExam = useCallback(
    (msg = '模拟考试正在进行中，离开当前页面将丢失本次作答进度，确定要离开吗？') => {
      if (!mockExamRunning) return true;
      if (typeof window !== 'undefined' && !window.confirm(msg)) {
        return false;
      }
      setMockExamRunning(false);
      return true;
    },
    [mockExamRunning],
  );

  // Course switch handler (header pill + Alt+1 / Alt+2)
  const handleCourseChange = useCallback(
    (nextCourse: KnownCourseId) => {
      if (nextCourse === activeCourse) return;
      if (!confirmLeaveMockExam('模拟考试正在进行中，切换科目将丢失当前作答进度，确定要离开吗？')) {
        return;
      }
      playSoftClick(soundEnabled);
      setActiveCourse(nextCourse);
      saveActiveCourse(nextCourse);
      setSearchDrill(null);
      setStudySprintActive(false);
      setHighlightPointId(null);
      setActiveTab((cur) => (cur === 'vault' && !vaultDataByCourse[nextCourse] ? 'study' : cur));
      const cfg = getCourseConfig(nextCourse);
      notify(`已切换至「${cfg.shortName}」· ${cfg.name}`);
    },
    [activeCourse, confirmLeaveMockExam, soundEnabled, vaultDataByCourse, notify],
  );

  // Global keyboard shortcuts: Cmd/Ctrl+K search, Alt+1 / Alt+2 course switch
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setSearchModalOpen((v) => !v);
        return;
      }
      if (e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey) {
        if (e.key === '1') {
          e.preventDefault();
          handleCourseChange('mayuan');
        } else if (e.key === '2') {
          e.preventDefault();
          handleCourseChange('xigai');
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [handleCourseChange]);

  // Storage quota warning
  const lastStorageWarnRef = useRef(0);
  useEffect(() => {
    return onStorageError(({ reason }) => {
      const now = Date.now();
      if (now - lastStorageWarnRef.current < 10000) return;
      lastStorageWarnRef.current = now;
      notify(
        reason === 'quota'
          ? '浏览器本地存储空间已满，建议登录云同步或立即导出 JSON 备份'
          : '浏览器限制写入本地存储（如无痕模式），建议登录云同步或随时导出 JSON 备份',
      );
    });
  }, [notify]);

  // Cross-tab localStorage sync
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (!e.key) return;
      switch (e.key) {
        case STORAGE_KEYS.RECORDS: {
          const synced = syncProgressFromStorageEvent(e.key, e.newValue);
          if (synced) {
            recordsRef.current = synced.records;
            setRecords(synced.records);
            setNowTs(Date.now());
          }
          break;
        }
        case STORAGE_KEYS.EXAM_HISTORY: {
          const synced = syncProgressFromStorageEvent(e.key, e.newValue);
          if (synced) setExamHistory(synced.examHistory);
          break;
        }
        case STORAGE_KEYS.CUSTOM_NOTES: {
          const synced = syncProgressFromStorageEvent(e.key, e.newValue);
          if (synced) setCustomNotes(synced.customNotes);
          break;
        }
        case STORAGE_KEYS.COURSE_PREFS: {
          const synced = syncProgressFromStorageEvent(e.key, e.newValue);
          if (synced) setCoursePrefsMap(synced.coursePrefs);
          break;
        }
        case STORAGE_KEYS.THEME:
          setTheme(loadTheme());
          break;
        case STORAGE_KEYS.DAILY_STATS: {
          const nextStats = loadDailyStats();
          dailyStatsRef.current = nextStats;
          setDailyStats(nextStats);
          break;
        }
        case STORAGE_KEYS.MASTERED_POINTS:
          setMasteredPoints(loadMasteredPoints());
          break;
        case STORAGE_KEYS.SOUND_ENABLED:
          setSoundEnabled(loadSoundEnabled());
          break;
        case STORAGE_KEYS.DEDUPE_ENABLED:
          setDedupeEnabled(loadDedupeEnabled());
          break;
        case STORAGE_KEYS.AUTO_ADVANCE:
          setAutoAdvance(loadAutoAdvance());
          break;
        case STORAGE_KEYS.SHUFFLE_OPTIONS:
          setShuffleOptions(loadShuffleOptions());
          break;
        case STORAGE_KEYS.SECTION_CURSORS:
          setSectionCursors(loadSectionCursors());
          break;
        case STORAGE_KEYS.ZEN_MODE:
          setZenMode(loadZenMode());
          break;
        case STORAGE_KEYS.FONT_SCALE:
          setFontScale(loadFontScale());
          break;
        case STORAGE_KEYS.WRONG_BOOK_MODE: {
          const nextMode = loadWrongBookMode();
          wrongBookModeRef.current = nextMode;
          setWrongBookMode(nextMode);
          break;
        }
      }
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  // Derive active course's patched bundle, preferences, notes, exam history, telemetry
  const baseBundle = bundlesByCourse[activeCourse] ?? null;
  const bundleError = bundleErrorsByCourse[activeCourse] ?? null;
  const bundleLoading = !baseBundle && !bundleError;
  const currentPatches = patchesByCourse[activeCourse] ?? emptyPatchesPayload(activeCourse);

  const patchedBundle = useMemo(
    () => (baseBundle ? applyPatchesToBundle(baseBundle, currentPatches) : null),
    [baseBundle, currentPatches],
  );

  const activePrefs = useMemo<CoursePrefs>(() => {
    const existing = coursePrefsMap[activeCourse];
    if (existing) return existing;
    return getCoursePrefs(activeCourse);
  }, [coursePrefsMap, activeCourse]);

  const examDate = activePrefs.examDate;
  const firstSectionId =
    patchedBundle?.chapters[0]?.sections[0]?.id ?? courseConfig.defaultSectionId;

  const selectedSectionId = useMemo(() => {
    if (getQueryParam('tour') === '1') return firstSectionId;
    const saved = activePrefs.lastSectionId;
    if (
      patchedBundle &&
      patchedBundle.chapters.some((ch) => ch.sections.some((s) => s.id === saved))
    ) {
      return saved;
    }
    return firstSectionId;
  }, [activePrefs.lastSectionId, firstSectionId, patchedBundle]);

  const activeBank = useMemo<BankFilter>(() => {
    const saved = activePrefs.activeBank;
    if (
      saved === 'all' ||
      !patchedBundle ||
      patchedBundle.banks.some((b) => b.id === saved)
    ) {
      return saved;
    }
    return 'all';
  }, [activePrefs.activeBank, patchedBundle]);

  const daysLeft = useMemo(() => {
    const [y, m, d] = examDate.split('-').map(Number);
    if (!y || !m || !d) return null;
    const now = new Date();
    const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const target = new Date(y, m - 1, d).getTime();
    return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
  }, [examDate]);

  const courseCustomNotes = useMemo(
    () => filterNotesForCourse(customNotes, activeCourse),
    [customNotes, activeCourse],
  );

  const mergedNotes = useMemo(
    () => ({ ...(patchedBundle?.notes ?? {}), ...courseCustomNotes }),
    [patchedBundle, courseCustomNotes],
  );

  const courseExamHistory = useMemo(
    () => filterExamsForCourse(examHistory, activeCourse),
    [examHistory, activeCourse],
  );

  const dedupedAllQuestions = useMemo(
    () =>
      patchedBundle
        ? dedupeStudyQuestions(patchedBundle.questions, patchedBundle.banks, activeCourse)
        : [],
    [patchedBundle, activeCourse],
  );

  const excludedChapterIds = useMemo(
    () => (Array.isArray(activePrefs.excludedChapterIds) ? activePrefs.excludedChapterIds : []),
    [activePrefs.excludedChapterIds],
  );
  const excludedSectionIds = useMemo(
    () => (Array.isArray(activePrefs.excludedSectionIds) ? activePrefs.excludedSectionIds : []),
    [activePrefs.excludedSectionIds],
  );
  const excludedSectionSet = useMemo(
    () =>
      resolveExcludedSectionSet(
        patchedBundle?.chapters ?? [],
        excludedChapterIds,
        excludedSectionIds,
      ),
    [patchedBundle, excludedChapterIds, excludedSectionIds],
  );
  const effectiveExcludedSectionIds = useMemo(
    () => Array.from(excludedSectionSet),
    [excludedSectionSet],
  );
  const activeDedupedQuestions = useMemo(
    () =>
      excludedSectionSet.size > 0
        ? dedupedAllQuestions.filter((q) => !excludedSectionSet.has(q.sectionId))
        : dedupedAllQuestions,
    [dedupedAllQuestions, excludedSectionSet],
  );

  const studyQuestions = useMemo(
    () =>
      patchedBundle
        ? selectStudyQuestions(patchedBundle, activeBank, dedupeEnabled, dedupedAllQuestions)
        : [],
    [patchedBundle, activeBank, dedupeEnabled, dedupedAllQuestions],
  );

  const telemetryMap = useMemo(
    () => telemetryByCourse[activeCourse] ?? {},
    [telemetryByCourse, activeCourse],
  );
  const telemetryValueModel = telemetryModelByCourse[activeCourse];

  // Update per-course prefs helper
  const updateActiveCoursePrefs = useCallback(
    (patch: Partial<Omit<CoursePrefs, 'courseId'>>) => {
      setCoursePrefsMap((prev) => {
        const cur = prev[activeCourse] ?? getCoursePrefs(activeCourse);
        const updated: CoursePrefs = {
          ...cur,
          ...patch,
          courseId: activeCourse,
          updatedAtMs: Date.now(),
        };
        return saveCoursePrefs(updated, true);
      });
    },
    [activeCourse],
  );

  const triggerCelebrate = useCallback(() => {
    setConfettiTrigger((n) => n + 1);
  }, []);

  const handleChangeBank = useCallback(
    (bank: BankFilter) => {
      updateActiveCoursePrefs({ activeBank: bank });
    },
    [updateActiveCoursePrefs],
  );

  const handleSelectSection = useCallback(
    (sectionId: string) => {
      updateActiveCoursePrefs({ lastSectionId: sectionId });
    },
    [updateActiveCoursePrefs],
  );

  const handleChangeExamDate = useCallback(
    (d: string) => {
      updateActiveCoursePrefs({ examDate: d });
    },
    [updateActiveCoursePrefs],
  );

  const handleToggleExcludeChapter = useCallback(
    (chapterId: string) => {
      const ch = patchedBundle?.chapters.find((c) => c.id === chapterId);
      const label = ch ? (ch.index === 0 ? '导论' : ch.title) : '该章节';
      const secIds = ch?.sections.map((s) => s.id) ?? [];
      const isFullyExcluded =
        secIds.length > 0
          ? secIds.every((sid) => excludedSectionSet.has(sid))
          : excludedChapterIds.includes(chapterId);
      const nextSet = new Set(excludedSectionSet);
      if (isFullyExcluded) {
        for (const sid of secIds) nextSet.delete(sid);
      } else {
        for (const sid of secIds) nextSet.add(sid);
      }
      updateActiveCoursePrefs({
        excludedChapterIds: [],
        excludedSectionIds: Array.from(nextSet),
      });
      notify(
        isFullyExcluded
          ? `已恢复「${label}」全部小节至考试范围`
          : `已屏蔽「${label}」全部小节，模考与快刷将自动跳过`,
      );
    },
    [patchedBundle, excludedSectionSet, excludedChapterIds, updateActiveCoursePrefs, notify],
  );

  const handleToggleExcludeSection = useCallback(
    (sectionId: string) => {
      let label = '该小节';
      if (patchedBundle) {
        for (const ch of patchedBundle.chapters) {
          const found = ch.sections.find((s) => s.id === sectionId);
          if (found) {
            label = found.title;
            break;
          }
        }
      }
      const nextSet = new Set(excludedSectionSet);
      const exists = nextSet.has(sectionId);
      if (exists) nextSet.delete(sectionId);
      else nextSet.add(sectionId);
      updateActiveCoursePrefs({
        excludedChapterIds: [],
        excludedSectionIds: Array.from(nextSet),
      });
      notify(
        exists
          ? `已恢复「${label}」至考试范围`
          : `已屏蔽「${label}」，模考与快刷将自动跳过`,
      );
    },
    [patchedBundle, excludedSectionSet, updateActiveCoursePrefs, notify],
  );

  const handleResetExcludedChapters = useCallback(() => {
    updateActiveCoursePrefs({ excludedChapterIds: [], excludedSectionIds: [] });
    notify('已恢复全部章节至考试范围');
  }, [updateActiveCoursePrefs, notify]);

  const handleToggleDedupe = useCallback(() => {
    setDedupeEnabled((prev) => {
      const next = !prev;
      saveDedupeEnabled(next);
      return next;
    });
  }, []);

  const handleToggleAutoAdvance = useCallback(() => {
    setAutoAdvance((prev) => {
      const next = !prev;
      saveAutoAdvance(next);
      notify(next ? '已开启单选/判断答对自动切下一题' : '已关闭自动连刷');
      return next;
    });
  }, [notify]);

  const handleToggleShuffleOptions = useCallback(() => {
    setShuffleOptions((prev) => {
      const next = !prev;
      saveShuffleOptions(next);
      notify(next ? '已开启选项随机排序（防位置记忆）' : '已恢复题目默认选项顺序');
      return next;
    });
  }, [notify]);

  const handleUpdateSectionCursor = useCallback((sectionId: string, questionId: string) => {
    setSectionCursors((prev) => {
      if (prev[sectionId] === questionId) return prev;
      const next = { ...prev, [sectionId]: questionId };
      saveSectionCursors(next);
      return next;
    });
  }, []);

  const handleHighlightPoint = useCallback((pointId: string | null) => {
    if (highlightTimerRef.current !== null) {
      window.clearTimeout(highlightTimerRef.current);
      highlightTimerRef.current = null;
    }
    setHighlightPointId(pointId);
    if (pointId) {
      highlightTimerRef.current = window.setTimeout(() => {
        highlightTimerRef.current = null;
        setHighlightPointId((cur) => (cur === pointId ? null : cur));
      }, 2200);
    }
  }, []);

  useEffect(() => {
    return () => {
      if (highlightTimerRef.current !== null) {
        window.clearTimeout(highlightTimerRef.current);
      }
      if (tourTimerRef.current !== null) {
        window.clearTimeout(tourTimerRef.current);
      }
    };
  }, []);

  const handleJumpToNoteFromDrill = useCallback(
    (sectionId: string, pointId?: string) => {
      if (!confirmLeaveMockExam()) return;
      setSearchDrill(null);
      setActiveTab('study');
      setStudySprintActive(false);
      setStudyViewMode('notes');
      if (sectionId) {
        updateActiveCoursePrefs({ lastSectionId: sectionId });
      }
      handleHighlightPoint(pointId ?? null);
    },
    [confirmLeaveMockExam, handleHighlightPoint, updateActiveCoursePrefs],
  );

  const handleSelectNotePoint = useCallback(
    (pointId: string) => {
      if (!confirmLeaveMockExam()) return;
      setSearchDrill(null);
      setActiveTab('study');
      setStudySprintActive(false);
      setStudyViewMode('notes');
      handleHighlightPoint(pointId);
      window.setTimeout(() => {
        const el = document.getElementById(`note-point-${pointId}`);
        if (el) {
          el.scrollIntoView({
            behavior: prefersReducedMotion() ? 'auto' : 'smooth',
            block: 'center',
          });
        }
      }, 120);
    },
    [confirmLeaveMockExam, handleHighlightPoint],
  );

  const handleGlobalQuickSprint = useCallback(() => {
    if (!confirmLeaveMockExam('模拟考试正在进行中，进入快刷专练将丢失本次作答进度，确定要离开吗？')) {
      return;
    }
    if (activeDedupedQuestions.length === 0) {
      notify('所有章节均已屏蔽，请先取消屏蔽部分章节后再开始快刷');
      return;
    }
    const picked = buildQuickSprintQuestions(
      activeDedupedQuestions,
      recordsRef.current,
      Date.now(),
      10,
      telemetryMap,
    );
    setSearchDrill({
      title: `${courseConfig.shortName} · 3 分钟智能快刷（精选 10 题）`,
      exitLabel: '返回上一视图',
      questions: picked,
    });
  }, [confirmLeaveMockExam, activeDedupedQuestions, telemetryMap, courseConfig.shortName, notify]);

  const handleToggleZenMode = useCallback(() => {
    playSoftClick(soundEnabled);
    setZenMode((prev) => {
      const next = !prev;
      saveZenMode(next);
      notify(next ? '已进入极简专注模式' : '已退出极简专注模式');
      return next;
    });
  }, [soundEnabled, notify]);

  const handleCycleFontScale = useCallback(() => {
    playSoftClick(soundEnabled);
    setFontScale((prev) => {
      const idx = FONT_SCALE_CYCLE.indexOf(prev);
      const next = FONT_SCALE_CYCLE[(idx + 1) % FONT_SCALE_CYCLE.length];
      saveFontScale(next);
      notify(`阅读字号已切换为：${FONT_SCALE_TEXT[next]}`);
      return next;
    });
  }, [soundEnabled, notify]);

  const handleSelectFontScale = useCallback(
    (next: FontScale) => {
      playSoftClick(soundEnabled);
      setFontScale(next);
      saveFontScale(next);
      notify(`阅读字号已切换为：${FONT_SCALE_TEXT[next]}`);
    },
    [soundEnabled, notify],
  );

  const handleJumpToWeakSection = useCallback(
    (sectionId: string) => {
      if (!confirmLeaveMockExam()) return;
      setSearchDrill(null);
      setStudySprintActive(false);
      setActiveTab('study');
      updateActiveCoursePrefs({ lastSectionId: sectionId });
      setStudyViewMode('practice');
      setHighlightPointId(null);
    },
    [confirmLeaveMockExam, updateActiveCoursePrefs],
  );

  const handleToggleSound = useCallback(() => {
    setSoundEnabled((prev) => {
      const next = !prev;
      saveSoundEnabled(next);
      if (next) playSoftClick(true);
      return next;
    });
  }, []);

  const handleCycleDailyGoal = useCallback(() => {
    playSoftClick(soundEnabled);
    setDailyStats((prev) => {
      const idx = GOAL_CYCLE.indexOf(prev.dailyGoal as (typeof GOAL_CYCLE)[number]);
      const nextGoal = GOAL_CYCLE[(idx + 1) % GOAL_CYCLE.length];
      const next = { ...prev, dailyGoal: nextGoal };
      dailyStatsRef.current = next;
      saveDailyStats(next);
      notify(`已将今日小目标调整为 ${nextGoal} 题`);
      return next;
    });
  }, [soundEnabled, notify]);

  const handleToggleMasteredPoint = useCallback((pointId: string) => {
    setMasteredPoints((prev) => {
      const next = { ...prev, [pointId]: !prev[pointId] };
      saveMasteredPoints(next);
      return next;
    });
  }, []);

  const handleRecordAnswer = useCallback(
    (questionId: string, isCorrect: boolean, durationSec: number, comboAfterAnswer = 0) => {
      const outcome = applyAnswerRecord(
        recordsRef.current,
        questionId,
        isCorrect,
        durationSec,
        Date.now(),
        wrongBookModeRef.current,
      );
      recordsRef.current = outcome.nextRecords;
      setRecords(outcome.nextRecords);
      saveRecords(outcome.nextRecords);
      void enqueueRecordDirty(outcome.record, activeCourse);

      const daily = recordDailyActivity(dailyStatsRef.current, isCorrect, comboAfterAnswer);
      dailyStatsRef.current = daily.nextStats;
      setDailyStats(daily.nextStats);
      saveDailyStats(daily.nextStats);
      setNowTs(Date.now());

      setSessionStats((prev) => ({
        answered: prev.answered + 1,
        correct: prev.correct + (isCorrect ? 1 : 0),
        streak: isCorrect ? prev.streak + 1 : 0,
      }));

      if (daily.justReachedDailyGoal) {
        triggerCelebrate();
        playMilestoneSound(soundEnabled);
        notify(`今日目标达成，已连续学习 ${daily.nextStats.streakDays} 天`);
      }

      return {
        removedFromWrongBook: outcome.removedFromWrongBook,
        awaitingSpacedConfirm: outcome.awaitingSpacedConfirm,
        spacedRemainingMin: outcome.spacedRemainingMin,
        record: outcome.record,
      };
    },
    [activeCourse, soundEnabled, triggerCelebrate, notify],
  );

  const handleToggleTelemetry = useCallback(() => {
    setTelemetryEnabled((prev) => {
      const next = !prev;
      saveTelemetryEnabled(next);
      telemetryCollector.setEnabled(next);
      notify(next ? '已开启匿名答题遥测' : '已关闭匿名答题遥测');
      return next;
    });
  }, [notify]);

  const handleTelemetryAnswer = useCallback(
    (meta: TelemetryAnswerMeta) => {
      telemetryCollector.record({
        ...meta,
        courseId: activeCourse,
        attemptNumber: meta.attemptNumber || 1,
      });
    },
    [activeCourse],
  );

  const handleVoteQuestion = useCallback(
    (questionId: string, vote: QuestionVote | 'none', graded: GradedState) => {
      playSoftClick(soundEnabled);
      setQuestionVotes((prev) => {
        const next = { ...prev };
        if (vote === 'none') {
          delete next[questionId];
        } else {
          next[questionId] = vote;
        }
        saveQuestionVotes(next);
        return next;
      });
      telemetryCollector.recordVote(
        {
          questionId,
          vote,
          durationMs: Math.max(0, Math.round(graded.durationSec * 1000)),
        },
        activeCourse,
      );
      notify(
        vote === 'gem'
          ? '已标记为绝世好题'
          : vote === 'trash'
            ? '已标记为垃圾题'
            : '已取消题目评价',
      );
    },
    [activeCourse, soundEnabled, notify],
  );

  const handleToggleSkipLowValue = useCallback(() => {
    setSkipLowValue((prev) => {
      const next = !prev;
      saveSkipLowValue(next);
      notify(next ? '已开启跳过低价值题' : '已显示本节全部题目');
      return next;
    });
  }, [notify]);

  const handleTelemetryExamAnswers = useCallback(
    (items: TelemetryAnswerMeta[]) => {
      for (const meta of items) {
        const attempts = recordsRef.current[meta.questionId]?.attempts ?? 1;
        if (attempts !== 1) continue;
        telemetryCollector.record({
          ...meta,
          courseId: activeCourse,
          attemptNumber: 1,
        });
      }
      telemetryCollector.flush(false);
    },
    [activeCourse],
  );

  const handleToggleBookmark = useCallback(
    (questionId: string) => {
      setRecords((prev) => {
        const next = toggleBookmarkRecord(prev, questionId);
        recordsRef.current = next;
        saveRecords(next);
        if (next[questionId]) {
          void enqueueRecordDirty(next[questionId], activeCourse);
        }
        return next;
      });
    },
    [activeCourse],
  );

  const handleRemoveFromWrongBook = useCallback(
    (questionId: string, options?: { silent?: boolean }) => {
      const now = Date.now();
      let changed = false;
      setRecords((prev) => {
        const cur = prev[questionId];
        if (!cur || !cur.inWrongBook) return prev;
        changed = true;
        const updated: QuestionRecord = {
          ...cur,
          inWrongBook: false,
          consecutiveCorrect: Math.max(cur.consecutiveCorrect, 2),
          nextReviewAt: null,
          lastAttemptAt: now,
        };
        const next = { ...prev, [questionId]: updated };
        recordsRef.current = next;
        saveRecords(next);
        void enqueueRecordDirty(updated, activeCourse);
        return next;
      });
      if (changed && !options?.silent) {
        notify('已标为已掌握（保留在「已掌握 · 曾错」档案中）');
      }
    },
    [activeCourse, notify],
  );

  const handleReturnToWrongBook = useCallback(
    (questionId: string) => {
      const now = Date.now();
      setRecords((prev) => {
        const cur = prev[questionId];
        if (!cur) return prev;
        const updated: QuestionRecord = {
          ...cur,
          inWrongBook: true,
          consecutiveCorrect: 0,
          lastCorrectAt: null,
          ebbinghausStage: 0,
          nextReviewAt: now + EBBINGHAUS_INTERVALS_MS[0],
          lastAttemptAt: now,
        };
        const next = { ...prev, [questionId]: updated };
        recordsRef.current = next;
        saveRecords(next);
        void enqueueRecordDirty(updated, activeCourse);
        return next;
      });
      notify('已放回「待攻克」队列');
    },
    [activeCourse, notify],
  );

  const handleChangeWrongBookMode = useCallback(
    (nextMode: WrongBookMode) => {
      wrongBookModeRef.current = nextMode;
      setWrongBookMode(nextMode);
      saveWrongBookMode(nextMode);
      notify(
        nextMode === 'spaced'
          ? '已切为「自动归档」：跨 30 分钟连对 2 次转入已掌握'
          : '已切为「手动掌握」：仅手动确认后才转入已掌握',
      );
    },
    [notify],
  );

  const handleFinishExam = useCallback(
    (examRecord: MockExamRecord) => {
      const taggedExam: MockExamRecord = {
        ...examRecord,
        courseId: examRecord.courseId ?? activeCourse,
      };
      setExamHistory((prev) => {
        const next = [taggedExam, ...prev].slice(0, 200);
        saveExamHistory(next);
        return next;
      });
      void enqueueExamDirty(taggedExam, activeCourse);

      const examNow = Date.now();
      const answeredItems = taggedExam.items.filter((item) => item.userAnswer.length > 0);
      let next = recordsRef.current;
      let dStats = dailyStatsRef.current;
      const dirtyItems = [];
      for (const item of answeredItems) {
        const outcome = applyAnswerRecord(
          next,
          item.questionId,
          item.isCorrect,
          item.timeSpentSec,
          examNow,
          wrongBookModeRef.current,
        );
        next = outcome.nextRecords;
        dStats = recordDailyActivity(dStats, item.isCorrect, 0).nextStats;
        dirtyItems.push({
          key: `record:${outcome.record.questionId}`,
          entityType: 'record' as const,
          courseId: activeCourse,
          entityId: outcome.record.questionId,
          payload: { ...outcome.record, courseId: activeCourse },
          updatedAtMs: examNow,
        });
      }
      recordsRef.current = next;
      setRecords(next);
      saveRecords(next);
      if (dirtyItems.length > 0) {
        void enqueueDirtyBatch(dirtyItems);
      }

      dailyStatsRef.current = dStats;
      setDailyStats(dStats);
      saveDailyStats(dStats);
      setNowTs(Date.now());

      setSessionStats((prev) => {
        let { answered, correct, streak } = prev;
        for (const item of answeredItems) {
          answered += 1;
          if (item.isCorrect) {
            correct += 1;
            streak += 1;
          } else {
            streak = 0;
          }
        }
        return { answered, correct, streak };
      });
    },
    [activeCourse],
  );

  const handleRestoreBackup = useCallback(
    (payload: BackupPayload) => {
      // Legacy single-course backups merge cleanly into current multi-course store;
      // unified `sizheng` backups replace/merge into local store and enqueue for sync.
      if (payload.app === 'mayuan-exam-prep' || payload.app === 'xigai-exam-prep') {
        const cid: KnownCourseId = payload.app === 'mayuan-exam-prep' ? 'mayuan' : 'xigai';
        mergeLegacyNormalizedProgress(
          cid,
          {
            examDate: payload.examDate,
            records: payload.records,
            exams: payload.examHistory,
            notes: payload.customNotes,
          },
          { enqueueDirty: true },
        );
        return;
      }

      // Unified `sizheng` backup: CRDT-merge into local store (never wipe missing courses)
      // and batch-enqueue all restored entities so logged-in users immediately sync to cloud.
      const now = Date.now();
      const mergedRecords = mergeRecordMaps(recordsRef.current, payload.records ?? {});
      recordsRef.current = mergedRecords;
      setRecords(mergedRecords);
      saveRecords(mergedRecords);

      let mergedExams: MockExamRecord[] = [];
      setExamHistory((prev) => {
        mergedExams = mergeExamHistory(prev, payload.examHistory ?? []);
        saveExamHistory(mergedExams);
        return mergedExams;
      });

      let mergedNotes: Record<string, SectionNote> = {};
      setCustomNotes((prev) => {
        mergedNotes = mergeCustomNotes(prev, payload.customNotes ?? {});
        saveCustomNotes(mergedNotes);
        return mergedNotes;
      });

      const dirtyItems: DirtyQueueItem[] = [];
      for (const [qid, rec] of Object.entries(payload.records ?? {})) {
        const cid = rec.courseId ?? extractCourseId(qid) ?? activeCourse;
        dirtyItems.push({
          key: `record:${qid}`,
          entityType: 'record',
          courseId: cid,
          entityId: qid,
          payload: { ...rec, courseId: cid },
          updatedAtMs: now,
        });
      }
      for (const ex of payload.examHistory ?? []) {
        const cid = ex.courseId ?? extractCourseId(ex.items[0]?.questionId ?? '') ?? activeCourse;
        dirtyItems.push({
          key: `exam:${ex.id}`,
          entityType: 'exam',
          courseId: cid,
          entityId: ex.id,
          payload: {
            examId: ex.id,
            courseId: cid,
            score: ex.score,
            createdAt: ex.createdAt,
            payload: { ...ex, courseId: cid },
          },
          updatedAtMs: now,
        });
      }
      for (const [sid, note] of Object.entries(payload.customNotes ?? {})) {
        const cid = extractCourseId(sid) ?? activeCourse;
        dirtyItems.push({
          key: `note:${sid}`,
          entityType: 'note',
          courseId: cid,
          entityId: sid,
          payload: {
            courseId: cid,
            sectionId: sid,
            note,
            deleted: false,
            updatedAt: note.updatedAtMs ?? now,
          },
          updatedAtMs: now,
        });
      }
      if (payload.coursePrefs) {
        for (const pref of Object.values(payload.coursePrefs)) {
          saveCoursePrefs(pref, true);
        }
        setCoursePrefsMap(loadAllCoursePrefs());
      } else if (payload.examDate) {
        updateActiveCoursePrefs({ examDate: payload.examDate });
      }
      if (dirtyItems.length > 0) {
        void enqueueDirtyBatch(dirtyItems);
      }
      setNowTs(now);
    },
    [activeCourse, updateActiveCoursePrefs],
  );

  const handleSaveCustomSectionNote = useCallback(
    (sectionId: string, note: SectionNote) => {
      const updated: SectionNote = { ...note, sectionId, updatedAtMs: Date.now() };
      setCustomNotes((prev) => {
        const next = { ...prev, [sectionId]: updated };
        saveCustomNotes(next);
        return next;
      });
      void enqueueNoteDirty(activeCourse, sectionId, updated, false);
    },
    [activeCourse],
  );

  const handleImportNotesJson = useCallback(
    (sections: Record<string, SectionNote>) => {
      const now = Date.now();
      const stamped: Record<string, SectionNote> = {};
      for (const [sid, n] of Object.entries(sections)) {
        stamped[sid] = { ...n, sectionId: sid, updatedAtMs: now };
        void enqueueNoteDirty(activeCourse, sid, stamped[sid], false);
      }
      setCustomNotes((prev) => {
        const next = { ...prev, ...stamped };
        saveCustomNotes(next);
        return next;
      });
    },
    [activeCourse],
  );

  const handleResetCustomNotes = useCallback(() => {
    setCustomNotes((prev) => {
      const next: Record<string, SectionNote> = {};
      const prefix = `${activeCourse}:`;
      for (const [sid, note] of Object.entries(prev)) {
        if (sid.startsWith(prefix)) {
          void enqueueNoteDirty(activeCourse, sid, null, true);
        } else {
          next[sid] = note;
        }
      }
      saveCustomNotes(next);
      return next;
    });
  }, [activeCourse]);

  const handleResetAllProgress = useCallback(() => {
    recordsRef.current = {};
    setRecords({});
    saveRecords({});
    setExamHistory([]);
    saveExamHistory([]);
    setNowTs(Date.now());
  }, []);

  // Reload live hot-patches (invoked when admin approves/deletes a patch in /admin)
  const handlePatchesChanged = useCallback(
    async (courseId: CourseId) => {
      const fresh = await fetchCoursePatches(courseId, { force: true });
      setPatchesByCourse((prev) => ({ ...prev, [courseId]: fresh }));
      notify('热补丁已刷新生效');
    },
    [notify],
  );

  // Preload all course bundles when AdminWorkbench opens so comments/errata across all courses can preview questions.
  useEffect(() => {
    if (!adminOpen) return;
    let cancelled = false;

    const preload = async () => {
      const missing = COURSE_LIST.filter((c) => !bundlesRef.current[c.id]);
      if (missing.length === 0) return;

      let currentManifest = manifestRef.current;
      if (!currentManifest) {
        currentManifest = await fetchSiteManifest();
        if (!cancelled && currentManifest) {
          setManifest(currentManifest);
        }
      }

      const loaded = await Promise.all(
        missing.map(async (c) => {
          try {
            const [{ bundle }, patches] = await Promise.all([
              loadCourseBundle(c.id, currentManifest),
              fetchCoursePatches(c.id),
            ]);
            return { courseId: c.id, bundle, patches };
          } catch {
            return null;
          }
        }),
      );
      if (cancelled) return;

      setBundlesByCourse((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const item of loaded) {
          if (item && !next[item.courseId]) {
            next[item.courseId] = item.bundle;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
      setPatchesByCourse((prev) => {
        let changed = false;
        const next = { ...prev };
        for (const item of loaded) {
          if (item && !next[item.courseId]) {
            next[item.courseId] = item.patches;
            changed = true;
          }
        }
        return changed ? next : prev;
      });
    };

    void preload();
    return () => {
      cancelled = true;
    };
  }, [adminOpen]);

  // O(1) lookup map across loaded course bundles (with live hot-patches overlaid) for AdminWorkbench.
  const questionLookupByCourse = useMemo(() => {
    const out: Record<string, Map<string, Question>> = {};
    for (const [courseId, base] of Object.entries(bundlesByCourse)) {
      const patched = applyPatchesToBundle(base, patchesByCourse[courseId]);
      const map = new Map<string, Question>();
      for (const q of patched.questions) {
        map.set(q.id, q);
      }
      out[courseId] = map;
    }
    return out;
  }, [bundlesByCourse, patchesByCourse]);

  const getQuestionById = useCallback(
    (courseId: CourseId, questionId: string): Question | undefined =>
      questionLookupByCourse[courseId]?.get(questionId),
    [questionLookupByCourse],
  );

  // Per-course statistics (strictly isolated to activeCourse & excluding shielded chapters)
  const { wrongBookCount, dueReviewCount, redListCount, bookmarkCount } = useMemo(() => {
    let wrong = 0;
    let due = 0;
    let red = 0;
    let bookmarked = 0;
    const qs = patchedBundle?.questions ?? [];
    for (const q of qs) {
      if (excludedSectionSet.has(q.sectionId)) continue;
      const r = records[q.id];
      if (!r) continue;
      if (r.inWrongBook) {
        wrong += 1;
        if (r.wrongCount >= 2) red += 1;
      }
      if (isDueForEbbinghaus(r, nowTs)) due += 1;
      if (r.bookmarked) bookmarked += 1;
    }
    return {
      wrongBookCount: wrong,
      dueReviewCount: due,
      redListCount: red,
      bookmarkCount: bookmarked,
    };
  }, [patchedBundle, excludedSectionSet, records, nowTs]);

  const masteredQuestionsCount = useMemo(() => {
    let count = 0;
    for (const q of dedupedAllQuestions) {
      if (records[q.id]?.lastResult === 'correct') count += 1;
    }
    return count;
  }, [dedupedAllQuestions, records]);

  const studySubMode: StudySubMode = studySprintActive ? 'sprint' : studyViewMode;
  const focusToolsRuntime = useMemo(
    () => ({ soundEnabled, onNotify: notify }),
    [soundEnabled, notify],
  );
  useConfigureFocusTools(focusToolsRuntime);

  const radarSessionAccuracy =
    sessionStats.answered > 0
      ? Math.round((sessionStats.correct / sessionStats.answered) * 100)
      : null;

  const needsSetup = Boolean(manifest?.needsSetup);
  const showSetupModal = needsSetup && (!setupWizardDismissed || setupWizardManualOpen);

  const tourActive = onboardingOpen && !showSplash && !showSetupModal && Boolean(patchedBundle);

  // Auto-popup cumulative changelog once per new version (never interrupts splash/setup/onboarding/admin)
  useEffect(() => {
    if (changelogAutoCheckedRef.current) return;
    if (showSplash || showSetupModal || onboardingOpen || adminOpen) return;
    changelogAutoCheckedRef.current = true;
    const lastSeen = loadLastSeenChangelogVersion();
    if (!lastSeen || compareSemver(CURRENT_APP_VERSION, lastSeen) > 0) {
      const timer = window.setTimeout(() => {
        setChangelogPrevSeen(lastSeen);
        setChangelogOpen(true);
      }, 0);
      return () => window.clearTimeout(timer);
    }
    return undefined;
  }, [showSplash, showSetupModal, onboardingOpen, adminOpen]);

  const handleCloseChangelog = useCallback(() => {
    setChangelogOpen(false);
    saveLastSeenChangelogVersion(CURRENT_APP_VERSION);
  }, []);

  const clearTourTimer = useCallback(() => {
    if (tourTimerRef.current !== null) {
      window.clearTimeout(tourTimerRef.current);
      tourTimerRef.current = null;
    }
  }, []);

  const scheduleTourStep = useCallback(
    (nextStep: TourStepId, delayMs: number) => {
      clearTourTimer();
      tourTimerRef.current = window.setTimeout(() => {
        tourTimerRef.current = null;
        setTourStep(nextStep);
      }, delayMs);
    },
    [clearTourTimer],
  );

  const finishTour = useCallback(
    (completed: boolean) => {
      clearTourTimer();
      saveOnboardingSeen(true);
      setOnboardingOpen(false);
      setRadarDrawerOpen(false);
      setTourResetNonce((n) => n + 1);
      setTourStep('cloze-toggle');

      const snapshot = preTourSnapshotRef.current;
      preTourSnapshotRef.current = null;
      if (snapshot) {
        setActiveTab(snapshot.activeTab);
        updateActiveCoursePrefs({ lastSectionId: snapshot.selectedSectionId });
        setStudyViewMode(snapshot.studyViewMode);
        setZenMode(snapshot.zenMode);
      } else {
        setActiveTab('study');
        updateActiveCoursePrefs({ lastSectionId: firstSectionId });
        setStudyViewMode('notes');
      }

      if (completed) {
        playMilestoneSound(soundEnabled);
        notify('新手引导完成，开始高效备考！');
      }
    },
    [clearTourTimer, firstSectionId, soundEnabled, notify, updateActiveCoursePrefs],
  );

  const handleSkipOnboarding = useCallback(() => finishTour(false), [finishTour]);
  const handleCompleteOnboarding = useCallback(() => finishTour(true), [finishTour]);

  const handleOpenRadar = useCallback(() => {
    const nextOpen = !radarDrawerOpen;
    if (nextOpen && tourActive && tourStep === 'open-radar') {
      scheduleTourStep('radar-opened', 260);
    }
    setRadarDrawerOpen(nextOpen);
  }, [radarDrawerOpen, tourActive, tourStep, scheduleTourStep]);

  const handleCloseRadarDrawer = useCallback(() => {
    if (tourActive && tourStep === 'radar-opened') {
      finishTour(true);
      return;
    }
    setRadarDrawerOpen(false);
  }, [tourActive, tourStep, finishTour]);

  const handleTourClozeModeChange = useCallback(
    (enabled: boolean) => {
      if (tourActive && tourStep === 'cloze-toggle' && enabled) {
        scheduleTourStep('cloze-reveal', 180);
      }
    },
    [tourActive, tourStep, scheduleTourStep],
  );

  const handleTourClozeRevealed = useCallback(() => {
    if (tourActive && tourStep === 'cloze-reveal') {
      scheduleTourStep('start-practice', 480);
    }
  }, [tourActive, tourStep, scheduleTourStep]);

  const handleStudyViewModeChange = useCallback(
    (nextMode: 'notes' | 'practice') => {
      setStudyViewMode(nextMode);
      if (tourActive && tourStep === 'start-practice' && nextMode === 'practice') {
        scheduleTourStep('practice-answer', 200);
      }
    },
    [tourActive, tourStep, scheduleTourStep],
  );

  const handleTourAdvance = useCallback(() => {
    if (!tourActive) return;
    if (tourStep === 'practice-feedback') {
      clearTourTimer();
      setTourStep('open-radar');
    } else if (tourStep === 'radar-opened') {
      finishTour(true);
    } else {
      const order: TourStepId[] = [
        'cloze-toggle',
        'cloze-reveal',
        'start-practice',
        'practice-answer',
        'practice-feedback',
        'open-radar',
        'radar-opened',
      ];
      const idx = order.indexOf(tourStep);
      if (idx >= 0 && idx < order.length - 1) {
        setTourStep(order[idx + 1]);
      }
    }
  }, [tourActive, tourStep, clearTourTimer, finishTour]);

  const handleTourRecordAnswer = useCallback(
    (questionId: string, isCorrect: boolean, durationSec: number) => {
      if (tourStep === 'practice-answer') {
        scheduleTourStep('practice-feedback', 280);
      }
      const outcome = applyAnswerRecord({}, questionId, isCorrect, durationSec);
      return {
        removedFromWrongBook: outcome.removedFromWrongBook,
        awaitingSpacedConfirm: outcome.awaitingSpacedConfirm,
        spacedRemainingMin: outcome.spacedRemainingMin,
        record: outcome.record,
      };
    },
    [tourStep, scheduleTourStep],
  );

  const handleFinishSplash = useCallback(() => setShowSplash(false), []);
  const handleToggleTheme = useCallback(
    () => setTheme((t) => (t === 'light' ? 'dark' : 'light')),
    [],
  );
  const handleTabChange = useCallback(
    (tab: ActiveTab) => {
      if (tab !== activeTab && !confirmLeaveMockExam()) {
        return;
      }
      setSearchDrill(null);
      setStudySprintActive(false);
      setActiveTab(tab);
      if (typeof window !== 'undefined' && window.scrollY > 0) {
        window.scrollTo({ top: 0, behavior: 'instant' });
      }
    },
    [activeTab, confirmLeaveMockExam],
  );
  const handleOpenSearchModal = useCallback(() => setSearchModalOpen(true), []);
  const handleCloseSearchModal = useCallback(() => setSearchModalOpen(false), []);
  const handleOpenBackupModal = useCallback(() => setBackupModalOpen(true), []);
  const handleCloseBackupModal = useCallback(() => setBackupModalOpen(false), []);

  const handleRestartOnboarding = useCallback(() => {
    clearTourTimer();
    preTourSnapshotRef.current = {
      activeTab,
      selectedSectionId,
      studyViewMode,
      zenMode,
    };
    setShowSplash(false);
    setBackupModalOpen(false);
    setSearchModalOpen(false);
    setSearchDrill(null);
    setRadarDrawerOpen(false);
    setZenMode(false);
    setActiveTab('study');
    setStudySprintActive(false);
    updateActiveCoursePrefs({ lastSectionId: firstSectionId });
    setStudyViewMode('notes');
    setTourStep('cloze-toggle');
    setTourResetNonce((n) => n + 1);
    setOnboardingOpen(true);
  }, [
    clearTourTimer,
    activeTab,
    selectedSectionId,
    studyViewMode,
    zenMode,
    firstSectionId,
    updateActiveCoursePrefs,
  ]);

  const handleExitSearchDrill = useCallback(() => setSearchDrill(null), []);
  const handleStartSearchDrill = useCallback(
    (title: string, qs: Question[]) => {
      if (!confirmLeaveMockExam('模拟考试正在进行中，进入搜题专练将丢失本次作答进度，确定要离开吗？')) {
        return;
      }
      setSearchDrill({ title, questions: qs });
    },
    [confirmLeaveMockExam],
  );

  // Vault unlock via server-managed dynamic passcodes + DEK envelope decryption
  const handleSecretTrigger = useCallback(() => {
    if (activeVaultData) {
      if (activeTab !== 'vault' && !confirmLeaveMockExam()) {
        return;
      }
      setSearchDrill(null);
      setActiveTab('vault');
      return;
    }
    setVaultModalOpen(true);
  }, [activeVaultData, activeTab, confirmLeaveMockExam]);

  const handleUnlockVault = useCallback(
    async (passcode: string) => {
      const res = await unlockVaultPasscode(passcode, activeCourse);
      if (!res.rawKeys || Object.keys(res.rawKeys).length === 0) {
        throw new Error('该口令未包含当前科目的冲刺资料权限');
      }
      const nextKeys = saveMultipleVaultKeys(res.rawKeys);
      setVaultKeys(nextKeys);

      const targetCourse: CourseId = res.rawKeys[activeCourse]
        ? activeCourse
        : (res.unlockedCourses[0] ?? Object.keys(res.rawKeys)[0]);
      const targetKey = res.rawKeys[targetCourse];
      const envelope = await loadCourseVaultEnvelope(targetCourse, manifest);
      if (!envelope) {
        throw new Error('冲刺资料密文包暂不可用，请稍后重试');
      }
      const payload = await decryptVaultWithRawKey(envelope, targetKey);
      setVaultDataByCourse((prev) => ({ ...prev, [targetCourse]: payload }));
      if (isKnownCourseId(targetCourse) && targetCourse !== activeCourse) {
        setActiveCourse(targetCourse);
        saveActiveCourse(targetCourse);
      }
      setSearchDrill(null);
      setActiveTab('vault');
      playMilestoneSound(soundEnabled);
      notify(
        res.scope === 'all'
          ? '全站冲刺资料已解锁（已离线缓存）'
          : `${getCourseConfig(targetCourse).shortName}冲刺资料已解锁`,
      );
      setVaultModalOpen(false);
    },
    [activeCourse, manifest, soundEnabled, notify],
  );

  const handleLockVault = useCallback(() => {
    const nextKeys = clearCourseVaultKey(activeCourse);
    setVaultKeys(nextKeys);
    setVaultDataByCourse((prev) => ({ ...prev, [activeCourse]: null }));
    setActiveTab((cur) => (cur === 'vault' ? 'study' : cur));
    notify('当前科目私密冲刺资料已上锁隐藏');
  }, [activeCourse, notify]);

  const handleOpenCloudSync = useCallback(() => {
    setBackupModalOpen(false);
    setCloudSyncModalOpen(true);
  }, []);

  const handleCloseCloudSync = useCallback(() => setCloudSyncModalOpen(false), []);
  const handleBackFromCloudSync = useCallback(() => {
    setCloudSyncModalOpen(false);
    setBackupModalOpen(true);
  }, []);

  const handleOpenLegacyImportFromBackup = useCallback(() => {
    setBackupModalOpen(false);
    setLegacyImportOpen(true);
  }, []);

  const handleCloseSetupModal = useCallback(() => {
    setSetupWizardDismissed(true);
    setSetupWizardManualOpen(false);
  }, []);

  const handleOpenSetupModal = useCallback(() => {
    setSetupWizardManualOpen(true);
  }, []);

  const handleSetupCompleted = useCallback(() => {
    setManifest((prev) => (prev ? { ...prev, needsSetup: false } : prev));
    setSetupWizardDismissed(false);
    setSetupWizardManualOpen(false);
    notify('系统初始化已完成并锁定配置入口');
    void fetchSiteManifest().then((fresh) => {
      if (fresh) setManifest(fresh);
    });
    void refreshUser();
    void fetchCoursePatches(activeCourse, { force: true }).then((fresh) => {
      setPatchesByCourse((prev) => ({ ...prev, [activeCourse]: fresh }));
    });
    void fetchTelemetryStatsPayload(activeCourse).then((res) => {
      if (!res) return;
      setTelemetryByCourse((prev) => ({ ...prev, [activeCourse]: res.questions }));
      if (res.valueModel) {
        setTelemetryModelByCourse((prev) => ({ ...prev, [activeCourse]: res.valueModel }));
      }
    });
  }, [activeCourse, notify, refreshUser]);

  const communityAutoOpen =
    !communitySeen &&
    !showSplash &&
    !showSetupModal &&
    !onboardingOpen &&
    !vaultModalOpen &&
    !backupModalOpen &&
    !cloudSyncModalOpen &&
    !searchModalOpen &&
    !authDialogOpen &&
    !legacyImportOpen &&
    !adminOpen &&
    getQueryParam('tour') !== '1';

  const communityModalOpen = communityManualOpen || communityAutoOpen;

  const handlePersistCommunitySeen = useCallback(() => {
    saveCommunityPromptSeen(true);
  }, []);

  const handleCloseCommunityModal = useCallback(() => {
    saveCommunityPromptSeen(true);
    setCommunitySeen(true);
    setCommunityManualOpen(false);
  }, []);

  const handleOpenCommunityModal = useCallback(() => {
    playSoftClick(soundEnabled);
    setCommunityManualOpen(true);
  }, [soundEnabled]);

  const openAuthDialog = useCallback((mode: 'login' | 'register' = 'login') => {
    setAuthDialogMode(mode);
    setAuthDialogOpen(true);
  }, []);

  // PracticeFeedback integration slots (comments + errata reporting — ONLY shown post-answer!)
  const handleRequireAuth = useCallback(() => {
    openAuthDialog('login');
  }, [openAuthDialog]);

  const handleJumpToErrataQuestion = useCallback(
    async (courseId: CourseId, questionId: string) => {
      if (!confirmLeaveMockExam('模拟考试正在进行中，回看纠错题目将丢失本次作答进度，确定要离开吗？')) {
        return;
      }
      if (isKnownCourseId(courseId) && courseId !== activeCourse) {
        setActiveCourse(courseId);
        saveActiveCourse(courseId);
      }
      let q = questionLookupByCourse[courseId]?.get(questionId);
      if (!q) {
        try {
          const [{ bundle }, patches] = await Promise.all([
            loadCourseBundle(courseId, manifestRef.current),
            fetchCoursePatches(courseId),
          ]);
          setBundlesByCourse((prev) => ({ ...prev, [courseId]: bundle }));
          setPatchesByCourse((prev) => ({ ...prev, [courseId]: patches }));
          const patched = applyPatchesToBundle(bundle, patches);
          q = patched.questions.find((item) => item.id === questionId);
        } catch {
          q = undefined;
        }
      }
      if (!q) {
        notify('未找到对应题目，可能已被管理员下架');
        return;
      }
      setSearchDrill({
        title: '纠错回看',
        exitLabel: '返回学习',
        questions: [q],
      });
    },
    [activeCourse, confirmLeaveMockExam, questionLookupByCourse, notify],
  );

  const renderFeedbackAction = useCallback(
    (question: Question) => (
      <ErrataReportButton
        courseId={activeCourse}
        question={question}
        onRequireAuth={handleRequireAuth}
        onOpenMyReports={() => setMyReportsOpen(true)}
        onSubmitted={() => {
          myErrata.refresh();
          notify('纠错反馈已提交，感谢你帮助完善题库！');
          void fetchCoursePatches(activeCourse, { force: true }).then((fresh) => {
            setPatchesByCourse((prev) => ({ ...prev, [activeCourse]: fresh }));
          });
        }}
      />
    ),
    [activeCourse, handleRequireAuth, myErrata, notify],
  );

  const renderFeedbackFooter = useCallback(
    (question: Question) => (
      <div className="space-y-2.5">
        <QuestionErrataSection
          courseId={activeCourse}
          question={question}
          openCount={currentPatches.openCounts?.[question.id] ?? 0}
          isDisputed={Boolean(currentPatches.disputed[question.id])}
          onRequireAuth={handleRequireAuth}
          onReportSubmitted={() => {
            myErrata.refresh();
            notify('纠错反馈已提交，感谢你帮助完善题库！');
            void fetchCoursePatches(activeCourse, { force: true }).then((fresh) => {
              setPatchesByCourse((prev) => ({ ...prev, [activeCourse]: fresh }));
            });
          }}
        />
        <QuestionCommentsSection
          courseId={activeCourse}
          questionId={question.id}
          initialCount={commentCounts.counts[question.id]}
          onCountChange={commentCounts.adjustCount}
          onRequireAuth={handleRequireAuth}
        />
      </div>
    ),
    [
      activeCourse,
      currentPatches.openCounts,
      currentPatches.disputed,
      commentCounts.counts,
      commentCounts.adjustCount,
      handleRequireAuth,
      myErrata,
      notify,
    ],
  );

  const currentSectionNote = mergedNotes[selectedSectionId];

  const radarSharedProps = useMemo(
    () => ({
      activeTab,
      isSearchDrill: Boolean(searchDrill),
      studySubMode,
      sessionStats,
      chapters: patchedBundle?.chapters ?? [],
      questions: dedupedAllQuestions,
      records,
      masteredQuestionsCount,
      totalQuestionsCount: dedupedAllQuestions.length,
      wrongBookCount,
      dueReviewCount,
      redListCount,
      bookmarkCount,
      currentNote: currentSectionNote,
      masteredPoints,
      onJumpToWeakSection: handleJumpToWeakSection,
      onSelectNotePoint: handleSelectNotePoint,
    }),
    [
      activeTab,
      searchDrill,
      studySubMode,
      sessionStats,
      patchedBundle,
      dedupedAllQuestions,
      records,
      masteredQuestionsCount,
      wrongBookCount,
      dueReviewCount,
      redListCount,
      bookmarkCount,
      currentSectionNote,
      masteredPoints,
      handleJumpToWeakSection,
      handleSelectNotePoint,
    ],
  );

  const toolsSlot = useMemo(
    () => (
      <HeaderToolsPopover
        zenMode={zenMode}
        fontScale={fontScale}
        isSprintActive={Boolean(searchDrill) || studySubMode === 'sprint'}
        onToggleZenMode={handleToggleZenMode}
        onSelectFontScale={handleSelectFontScale}
        onQuickSprint={handleGlobalQuickSprint}
      />
    ),
    [
      zenMode,
      fontScale,
      searchDrill,
      studySubMode,
      handleToggleZenMode,
      handleSelectFontScale,
      handleGlobalQuickSprint,
    ],
  );

  const accountSlot = useMemo(
    () => (
      <div className="flex shrink-0 items-center gap-1">
        {needsSetup && setupWizardDismissed && !setupWizardManualOpen && (
          <button
            type="button"
            onClick={handleOpenSetupModal}
            title="打开首次运行初始化配置向导"
            className="hidden h-8 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border border-amber-300 bg-amber-50 px-2.5 text-xs font-medium text-amber-800 transition-colors hover:bg-amber-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-amber-400 md:inline-flex dark:border-amber-500/40 dark:bg-amber-500/15 dark:text-amber-200 dark:hover:bg-amber-500/25"
          >
            <span aria-hidden="true" className="size-1.5 rounded-full bg-amber-500" />
            <span className="hidden xl:inline">待初始化配置</span>
            <span className="xl:hidden">待配置</span>
          </button>
        )}
        <AccountPill
          syncStatus={syncState.status}
          unreadReportCount={myErrata.unreadReports.length}
          onOpenAuth={() => openAuthDialog('login')}
          onOpenAccount={() => setAccountDrawerOpen(true)}
          onOpenAdmin={isAdmin ? () => setAdminOpen(true) : undefined}
          onOpenLegacyImport={() => setLegacyImportOpen(true)}
        />
      </div>
    ),
    [
      needsSetup,
      setupWizardDismissed,
      setupWizardManualOpen,
      handleOpenSetupModal,
      openAuthDialog,
      syncState.status,
      myErrata.unreadReports.length,
      isAdmin,
    ],
  );

  return (
    <MotionConfig reducedMotion="user">
      <div className="relative min-h-screen bg-white text-zinc-950 transition-colors duration-150 dark:bg-zinc-950 dark:text-zinc-50">
        {showSplash && (
          <SplashScreen
            courseName="思政备考通"
            daysLeft={daysLeft}
            streakDays={dailyStats.streakDays}
            onFinish={handleFinishSplash}
          />
        )}

        <div
          className={`transition-opacity duration-300 ${showSplash ? 'opacity-95' : 'opacity-100'}`}
        >
          <Header
            activeCourse={activeCourse}
            onCourseChange={handleCourseChange}
            courses={COURSE_LIST}
            activeTab={activeTab}
            onTabChange={handleTabChange}
            theme={theme}
            onToggleTheme={handleToggleTheme}
            soundEnabled={soundEnabled}
            onToggleSound={handleToggleSound}
            examDate={examDate}
            onChangeExamDate={handleChangeExamDate}
            wrongBookCount={wrongBookCount}
            dueReviewCount={dueReviewCount}
            onOpenSearchModal={handleOpenSearchModal}
            onOpenBackupModal={handleOpenBackupModal}
            toolsSlot={toolsSlot}
            accountSlot={accountSlot}
            radarOpen={radarDrawerOpen}
            radarSessionAccuracy={radarSessionAccuracy}
            onOpenRadar={handleOpenRadar}
            vaultUnlocked={Boolean(activeVaultData)}
            onSecretTrigger={handleSecretTrigger}
            fontScale={fontScale}
            onCycleFontScale={handleCycleFontScale}
            zenMode={zenMode}
            onToggleZenMode={handleToggleZenMode}
            onQuickSprint={handleGlobalQuickSprint}
            isAdmin={isAdmin}
            onOpenAdmin={isAdmin ? () => setAdminOpen(true) : undefined}
            needsSetupPending={Boolean(
              needsSetup && setupWizardDismissed && !setupWizardManualOpen,
            )}
            onOpenSetup={handleOpenSetupModal}
          />

          <main className="pb-12">
            {user && !showSplash && !showSetupModal && myErrata.unreadReports.length > 0 && (
              <div className="mx-auto max-w-6xl px-3 pt-3 sm:px-6">
                <InlineAlert
                  tone={myErrata.unreadAdoptedCount > 0 ? 'success' : 'info'}
                  title={
                    myErrata.unreadAdoptedCount > 0
                      ? `你的 ${myErrata.unreadAdoptedCount} 条错题反馈已被采纳并全网热修`
                      : `你的 ${myErrata.unreadReports.length} 条错题反馈已有处理结果`
                  }
                  description={
                    myErrata.unreadAdoptedCount > 0
                      ? '感谢你为全站同学排雷！点击查看管理员回复，或一键重刷已修正的题目。'
                      : '管理员已完成核查并留下说明回复，点击即可查看详情。'
                  }
                  onDismiss={myErrata.markAllSeen}
                  action={
                    <Button
                      variant="outline"
                      size="xs"
                      onClick={() => {
                        setMyReportsOpen(true);
                      }}
                    >
                      {myErrata.unreadAdoptedCount > 0 ? '查看处理结果' : '查看回复'}
                    </Button>
                  }
                  className="p-3"
                />
              </div>
            )}
            {activeTab === 'leaderboard' ? (
              <div key={`leaderboard:${user?.id ?? 'guest'}`} className="animate-page-in">
                <Suspense fallback={<ModuleSuspenseFallback />}>
                  <LeaderboardModuleLazy
                    key={user?.id ?? 'guest'}
                    activeCourse={activeCourse}
                    onRequireAuth={() => openAuthDialog('login')}
                    onSyncNow={() => syncState.syncNow()}
                    syncing={syncState.status === 'syncing'}
                  />
                </Suspense>
              </div>
            ) : !patchedBundle ? (
              <div className="mx-auto max-w-md px-4 py-20">
                {bundleError ? (
                  <InlineAlert
                    tone="danger"
                    title={`加载「${courseConfig.shortName}」题库失败`}
                    description={bundleError}
                    action={
                      <Button
                        size="xs"
                        onClick={() => {
                          setBundleErrorsByCourse((prev) => ({ ...prev, [activeCourse]: null }));
                          setBundleRetryNonce((n) => n + 1);
                        }}
                      >
                        重新加载
                      </Button>
                    }
                  />
                ) : (
                  <Card radius="2xl" className="flex flex-col items-center gap-3 p-8 text-center">
                    <div
                      aria-hidden="true"
                      className="size-6 animate-spin rounded-full border-2 border-zinc-200 border-t-zinc-900 dark:border-zinc-800 dark:border-t-zinc-100"
                    />
                    <div className="text-sm font-semibold text-zinc-900 dark:text-zinc-100">
                      正在加载「{courseConfig.shortName}」题库与考点…
                    </div>
                    <p className="text-xs text-zinc-500 dark:text-zinc-400">
                      {bundleLoading
                        ? '首次加载后将缓存至本地 IndexedDB，二次秒开且支持离线刷题'
                        : '正在初始化题库…'}
                    </p>
                  </Card>
                )}
              </div>
            ) : searchDrill ? (
              <div className="animate-page-in mx-auto max-w-3xl px-2.5 py-4 sm:px-6 sm:py-6">
                <PracticeView
                  title={searchDrill.title}
                  questions={searchDrill.questions}
                  records={records}
                  notesMap={mergedNotes}
                  telemetryMap={telemetryMap}
                  questionVotes={tourActive ? undefined : questionVotes}
                  telemetryEnabled={telemetryEnabled}
                  disputedMap={currentPatches.disputed}
                  renderFeedbackAction={tourActive ? undefined : renderFeedbackAction}
                  renderFeedbackFooter={tourActive ? undefined : renderFeedbackFooter}
                  source="practice"
                  soundEnabled={soundEnabled}
                  autoAdvance={autoAdvance}
                  onToggleAutoAdvance={handleToggleAutoAdvance}
                  shuffleOptions={shuffleOptions}
                  onToggleShuffleOptions={handleToggleShuffleOptions}
                  onCelebrate={triggerCelebrate}
                  onRecordAnswer={handleRecordAnswer}
                  onTelemetryAnswer={handleTelemetryAnswer}
                  onVoteQuestion={tourActive ? undefined : handleVoteQuestion}
                  onToggleBookmark={handleToggleBookmark}
                  onMarkWrongMastered={handleRemoveFromWrongBook}
                  onJumpToNote={handleJumpToNoteFromDrill}
                  exitLabel={searchDrill.exitLabel ?? '结束搜题专练'}
                  onExit={handleExitSearchDrill}
                />
              </div>
            ) : (
              <div key={`${activeCourse}:${activeTab}`} className="animate-page-in">
                {activeTab === 'study' && (
                  <StudyModule
                    chapters={patchedBundle.chapters}
                    banks={patchedBundle.banks}
                    activeBank={activeBank}
                    onChangeBank={handleChangeBank}
                    dedupeEnabled={dedupeEnabled}
                    onToggleDedupe={handleToggleDedupe}
                    rawAllCount={patchedBundle.questions.length}
                    dedupedAllCount={dedupedAllQuestions.length}
                    questions={studyQuestions}
                    allQuestions={dedupedAllQuestions}
                    notesMap={mergedNotes}
                    telemetryMap={telemetryMap}
                    telemetryValueModel={telemetryValueModel}
                    telemetryEnabled={telemetryEnabled}
                    questionVotes={tourActive ? undefined : questionVotes}
                    skipLowValue={skipLowValue}
                    onToggleSkipLowValue={handleToggleSkipLowValue}
                    records={records}
                    dailyStats={dailyStats}
                    masteredPoints={masteredPoints}
                    soundEnabled={soundEnabled}
                    autoAdvance={autoAdvance}
                    onToggleAutoAdvance={handleToggleAutoAdvance}
                    shuffleOptions={shuffleOptions}
                    onToggleShuffleOptions={handleToggleShuffleOptions}
                    sectionCursors={sectionCursors}
                    onUpdateSectionCursor={handleUpdateSectionCursor}
                    onCycleDailyGoal={handleCycleDailyGoal}
                    onToggleMasteredPoint={handleToggleMasteredPoint}
                    onCelebrate={triggerCelebrate}
                    selectedSectionId={selectedSectionId}
                    onSelectSection={handleSelectSection}
                    viewMode={studyViewMode}
                    onChangeViewMode={handleStudyViewModeChange}
                    highlightPointId={highlightPointId}
                    onHighlightPoint={handleHighlightPoint}
                    onSprintActiveChange={setStudySprintActive}
                    zenMode={zenMode}
                    onExitZenMode={handleToggleZenMode}
                    tourActive={tourActive}
                    tourResetNonce={tourResetNonce}
                    onTourClozeModeChange={handleTourClozeModeChange}
                    onTourClozeRevealed={handleTourClozeRevealed}
                    onRecordAnswer={tourActive ? handleTourRecordAnswer : handleRecordAnswer}
                    onTelemetryAnswer={tourActive ? undefined : handleTelemetryAnswer}
                    onVoteQuestion={tourActive ? undefined : handleVoteQuestion}
                    onToggleBookmark={handleToggleBookmark}
                    onMarkWrongMastered={handleRemoveFromWrongBook}
                    excludedChapterIds={[]}
                    excludedSectionIds={effectiveExcludedSectionIds}
                    onToggleExcludeChapter={handleToggleExcludeChapter}
                    onToggleExcludeSection={handleToggleExcludeSection}
                    onResetExcludedChapters={handleResetExcludedChapters}
                    disputedMap={currentPatches.disputed}
                    renderFeedbackAction={tourActive ? undefined : renderFeedbackAction}
                    renderFeedbackFooter={tourActive ? undefined : renderFeedbackFooter}
                  />
                )}

                {activeTab === 'mock' && (
                  <Suspense fallback={<ModuleSuspenseFallback />}>
                    <MockExamModuleLazy
                      key={activeCourse}
                      courseId={activeCourse}
                      mockConfig={courseConfig.mockConfig}
                      curatedBank={patchedBundle.curatedBank}
                      banks={patchedBundle.banks}
                      chapters={patchedBundle.chapters}
                      questions={patchedBundle.questions}
                      notesMap={mergedNotes}
                      telemetryMap={telemetryMap}
                      questionVotes={tourActive ? undefined : questionVotes}
                      telemetryEnabled={telemetryEnabled}
                      disputedMap={currentPatches.disputed}
                      records={records}
                      examHistory={courseExamHistory}
                      soundEnabled={soundEnabled}
                      autoAdvance={autoAdvance}
                      onToggleAutoAdvance={handleToggleAutoAdvance}
                      onCelebrate={triggerCelebrate}
                      onFinishExam={handleFinishExam}
                      onTelemetryAnswers={handleTelemetryExamAnswers}
                      onRecordAnswer={handleRecordAnswer}
                      onTelemetryAnswer={handleTelemetryAnswer}
                      onVoteQuestion={tourActive ? undefined : handleVoteQuestion}
                      onToggleBookmark={handleToggleBookmark}
                      onMarkWrongMastered={handleRemoveFromWrongBook}
                      onJumpToNote={handleJumpToNoteFromDrill}
                      renderFeedbackAction={tourActive ? undefined : renderFeedbackAction}
                      renderFeedbackFooter={tourActive ? undefined : renderFeedbackFooter}
                      onExamActiveChange={setMockExamRunning}
                      shuffleOptions={shuffleOptions}
                      onToggleShuffleOptions={handleToggleShuffleOptions}
                      excludedChapterIds={[]}
                      excludedSectionIds={effectiveExcludedSectionIds}
                      onToggleExcludeChapter={handleToggleExcludeChapter}
                      onToggleExcludeSection={handleToggleExcludeSection}
                      onResetExcludedChapters={handleResetExcludedChapters}
                    />
                  </Suspense>
                )}

                {activeTab === 'review' && (
                  <Suspense fallback={<ModuleSuspenseFallback />}>
                    <ReviewModuleLazy
                      courseId={activeCourse}
                      curatedBank={patchedBundle.curatedBank}
                      banks={patchedBundle.banks}
                      chapters={patchedBundle.chapters}
                      questions={patchedBundle.questions}
                      notesMap={mergedNotes}
                      telemetryMap={telemetryMap}
                      questionVotes={tourActive ? undefined : questionVotes}
                      telemetryEnabled={telemetryEnabled}
                      records={records}
                      wrongBookMode={wrongBookMode}
                      onChangeWrongBookMode={handleChangeWrongBookMode}
                      soundEnabled={soundEnabled}
                      autoAdvance={autoAdvance}
                      onToggleAutoAdvance={handleToggleAutoAdvance}
                      shuffleOptions={shuffleOptions}
                      onToggleShuffleOptions={handleToggleShuffleOptions}
                      onCelebrate={triggerCelebrate}
                      onRecordAnswer={handleRecordAnswer}
                      onTelemetryAnswer={handleTelemetryAnswer}
                      onVoteQuestion={tourActive ? undefined : handleVoteQuestion}
                      onToggleBookmark={handleToggleBookmark}
                      onRemoveFromWrongBook={handleRemoveFromWrongBook}
                      onReturnToWrongBook={handleReturnToWrongBook}
                      excludedChapterIds={[]}
                      excludedSectionIds={effectiveExcludedSectionIds}
                      onResetExcludedChapters={handleResetExcludedChapters}
                      onDrillActiveChange={setReviewDrillActive}
                      disputedMap={currentPatches.disputed}
                      renderFeedbackAction={tourActive ? undefined : renderFeedbackAction}
                      renderFeedbackFooter={tourActive ? undefined : renderFeedbackFooter}
                    />
                  </Suspense>
                )}

                {activeTab === 'vault' && activeVaultData && (
                  <Suspense fallback={<ModuleSuspenseFallback />}>
                    <VaultModuleLazy
                      key={activeCourse}
                      data={activeVaultData}
                      records={records}
                      telemetryMap={telemetryMap}
                      questionVotes={tourActive ? undefined : questionVotes}
                      telemetryEnabled={telemetryEnabled}
                      soundEnabled={soundEnabled}
                      autoAdvance={autoAdvance}
                      onToggleAutoAdvance={handleToggleAutoAdvance}
                      shuffleOptions={shuffleOptions}
                      onToggleShuffleOptions={handleToggleShuffleOptions}
                      onCelebrate={triggerCelebrate}
                      onRecordAnswer={handleRecordAnswer}
                      onTelemetryAnswer={handleTelemetryAnswer}
                      onVoteQuestion={tourActive ? undefined : handleVoteQuestion}
                      onToggleBookmark={handleToggleBookmark}
                      onQuizActiveChange={setVaultQuizActive}
                      onLock={handleLockVault}
                      disputedMap={currentPatches.disputed}
                      renderFeedbackAction={tourActive ? undefined : renderFeedbackAction}
                      renderFeedbackFooter={tourActive ? undefined : renderFeedbackFooter}
                    />
                  </Suspense>
                )}
              </div>
            )}

            <footer className="mx-auto mt-10 flex max-w-[1380px] flex-col items-center justify-center gap-1.5 border-t border-black/[0.06] px-4 pt-6 text-xs text-zinc-400 sm:flex-row sm:gap-3 sm:px-6 dark:border-white/[0.08] dark:text-zinc-500">
              <div className="flex items-center gap-2">
                <BuugooLogo size={14} />
                <span>由布谷 (Buugoo) 出品 · 马原 / 习概统一备考 · 离线优先</span>
              </div>
              <span
                aria-hidden="true"
                className="hidden text-zinc-300 sm:inline dark:text-zinc-700"
              >
                ·
              </span>
              <button
                type="button"
                onClick={handleOpenCommunityModal}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-zinc-500 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
              >
                <span>QQ 交流群：</span>
                <span className="bui-mono font-medium tabular-nums">{QQ_GROUP_NUMBER}</span>
              </button>
              <span
                aria-hidden="true"
                className="hidden text-zinc-300 sm:inline dark:text-zinc-700"
              >
                ·
              </span>
              <button
                type="button"
                onClick={() => setChangelogOpen(true)}
                className="inline-flex cursor-pointer items-center gap-1 rounded-full px-2.5 py-0.5 text-zinc-500 transition-colors duration-150 hover:bg-zinc-100 hover:text-zinc-900 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-zinc-400 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-100"
              >
                <span className="bui-mono font-medium tabular-nums">v{CURRENT_APP_VERSION}</span>
                <span>更新日志</span>
              </button>
            </footer>
          </main>

          <LeftFocusDock
            zenMode={zenMode}
            fontScale={fontScale}
            isSprintActive={Boolean(searchDrill) || studySubMode === 'sprint'}
            onToggleZenMode={handleToggleZenMode}
            onCycleFontScale={handleCycleFontScale}
            onQuickSprint={handleGlobalQuickSprint}
          />

          <Drawer
            open={radarDrawerOpen}
            onClose={handleCloseRadarDrawer}
            side="right"
            panelDataTour="radar-panel"
            title="学习雷达"
            description="实时刷题状态与当前上下文助手"
          >
            <div className="p-4">
              {radarDrawerOpen && (
                <Suspense fallback={<ModuleSuspenseFallback />}>
                  <LearningRadarPanelLazy
                    variant="drawer"
                    onAfterNavigate={handleCloseRadarDrawer}
                    {...radarSharedProps}
                  />
                </Suspense>
              )}
            </div>
          </Drawer>
        </div>

        {searchModalOpen && (
          <Suspense fallback={null}>
            <SearchModalLazy
              open={searchModalOpen}
              courseId={activeCourse}
              questions={dedupedAllQuestions}
              chapters={patchedBundle?.chapters ?? []}
              notesMap={mergedNotes}
              onClose={handleCloseSearchModal}
              onStartDrill={handleStartSearchDrill}
              onSelectNotePoint={handleJumpToNoteFromDrill}
            />
          </Suspense>
        )}

        {backupModalOpen && (
          <Suspense fallback={null}>
            <BackupModalLazy
              open={backupModalOpen}
              initialSectionId={null}
              chapters={patchedBundle?.chapters ?? []}
              notesMap={mergedNotes}
              customNotesMap={courseCustomNotes}
              allCustomNotesMap={customNotes}
              records={records}
              examHistory={examHistory}
              examDate={examDate}
              telemetryEnabled={telemetryEnabled}
              onToggleTelemetry={handleToggleTelemetry}
              onClose={handleCloseBackupModal}
              onRestoreBackup={handleRestoreBackup}
              onSaveCustomSectionNote={handleSaveCustomSectionNote}
              onImportNotesJson={handleImportNotesJson}
              onResetCustomNotes={handleResetCustomNotes}
              onResetAllProgress={handleResetAllProgress}
              onOpenCloudSync={handleOpenCloudSync}
              onOpenLegacyImport={handleOpenLegacyImportFromBackup}
              onRestartOnboarding={handleRestartOnboarding}
              onNotify={notify}
            />
          </Suspense>
        )}

        {cloudSyncModalOpen && (
          <Suspense fallback={null}>
            <CloudSyncModalLazy
              open={cloudSyncModalOpen}
              records={records}
              examHistory={examHistory}
              customNotesMap={customNotes}
              examDate={examDate}
              onClose={handleCloseCloudSync}
              onBackToSettings={handleBackFromCloudSync}
              onRestoreBackup={handleRestoreBackup}
              onNotify={notify}
            />
          </Suspense>
        )}

        {authDialogOpen && (
          <Suspense fallback={null}>
            <AuthDialogLazy
              key={authDialogMode}
              open={authDialogOpen}
              defaultMode={authDialogMode}
              onClose={() => setAuthDialogOpen(false)}
              onAuthenticated={(u) => {
                notify(`欢迎回来，${u.displayName || u.username}！正在同步云端进度…`);
              }}
              onOpenLegacyImport={() => {
                setAuthDialogOpen(false);
                setLegacyImportOpen(true);
              }}
            />
          </Suspense>
        )}

        {accountDrawerOpen && (
          <Suspense fallback={null}>
            <AccountDrawerLazy
              open={accountDrawerOpen}
              onClose={() => setAccountDrawerOpen(false)}
              syncStatus={syncState.status}
              lastSyncedAt={syncState.lastSyncedAt}
              pendingCount={syncState.pendingCount}
              syncError={syncState.error}
              unreadReportCount={myErrata.unreadReports.length}
              onSyncNow={() => void syncState.syncNow()}
              onOpenLegacyImport={() => {
                setAccountDrawerOpen(false);
                setLegacyImportOpen(true);
              }}
              onOpenMyReports={() => {
                setAccountDrawerOpen(false);
                setMyReportsOpen(true);
              }}
              onOpenAdmin={
                isAdmin
                  ? () => {
                      setAccountDrawerOpen(false);
                      setAdminOpen(true);
                    }
                  : undefined
              }
              onLogoutNotice={notify}
            />
          </Suspense>
        )}

        {legacyImportOpen && (
          <Suspense fallback={null}>
            <LegacyImportModalLazy
              open={legacyImportOpen}
              onClose={() => setLegacyImportOpen(false)}
              defaultSource={activeCourse}
              onImportSuccess={(summary) => {
                const label = summary.source === 'mayuan' ? '马原' : '习概';
                notify(
                  `已成功迁入${label}进度：${summary.recordCount} 题记录、${summary.examCount} 次模考`,
                );
              }}
              onSyncAfterImport={() => void syncState.syncNow()}
              onPromptAuth={(mode) => {
                setLegacyImportOpen(false);
                openAuthDialog(mode);
              }}
            />
          </Suspense>
        )}

        {myReportsOpen && (
          <Suspense fallback={null}>
            <MyReportsDrawerLazy
              open={myReportsOpen}
              onClose={() => setMyReportsOpen(false)}
              unreadIds={myErrata.unreadIds}
              getQuestionById={getQuestionById}
              onJumpToQuestion={(cid, qid) => void handleJumpToErrataQuestion(cid, qid)}
              onViewed={myErrata.markAllSeen}
            />
          </Suspense>
        )}

        {showSetupModal && (
          <Suspense fallback={null}>
            <SetupWizardModal
              open={showSetupModal}
              onClose={handleCloseSetupModal}
              onCompleted={handleSetupCompleted}
            />
          </Suspense>
        )}

        {isAdmin && adminOpen && (
          <Suspense fallback={null}>
            <AdminWorkbenchLazy
              open={adminOpen}
              onClose={() => setAdminOpen(false)}
              courses={COURSE_LIST}
              getQuestionById={getQuestionById}
              onPatchesChanged={handlePatchesChanged}
              seasonalTheme={activeSeasonalTheme}
              onSeasonalThemeChanged={(next) => {
                setSeasonalThemeOverride(next);
                setManifest((prev) => (prev ? { ...prev, seasonalTheme: next } : prev));
              }}
            />
          </Suspense>
        )}

        {changelogOpen && (
          <Suspense fallback={null}>
            <ChangelogModalLazy
              open={changelogOpen}
              lastSeenVersion={changelogPrevSeen}
              currentVersion={CURRENT_APP_VERSION}
              onClose={handleCloseChangelog}
            />
          </Suspense>
        )}

        {tourActive && (
          <Suspense fallback={null}>
            <OnboardingTourLazy
              open={tourActive}
              step={tourStep}
              soundEnabled={soundEnabled}
              onAdvance={handleTourAdvance}
              onSkip={handleSkipOnboarding}
              onComplete={handleCompleteOnboarding}
            />
          </Suspense>
        )}

        {vaultModalOpen && (
          <Suspense fallback={null}>
            <VaultUnlockModalLazy
              open={vaultModalOpen}
              courseName={courseConfig.shortName}
              onClose={() => setVaultModalOpen(false)}
              onSubmitPasscode={handleUnlockVault}
            />
          </Suspense>
        )}

        {communityModalOpen && (
          <Suspense fallback={null}>
            <CommunityModalLazy
              open={communityModalOpen}
              onClose={handleCloseCommunityModal}
              onPersistSeen={handlePersistCommunitySeen}
              onNotify={notify}
            />
          </Suspense>
        )}

        <ConfettiBurst trigger={confettiTrigger} />

        {activeSeasonalTheme !== 'none' && (
          <Suspense fallback={null}>
            <SeasonalThemeLayerLazy
              key={activeSeasonalTheme}
              theme={activeSeasonalTheme}
              paused={mockExamRunning}
              hideWidget={
                mockExamRunning ||
                Boolean(searchDrill) ||
                studySprintActive ||
                (activeTab === 'study' && studyViewMode === 'practice') ||
                reviewDrillActive ||
                vaultQuizActive
              }
            />
          </Suspense>
        )}

        <AnimatePresence>
          {toast && (
            <motion.div
              role="status"
              aria-live="polite"
              initial={{ opacity: 0, y: 8, filter: 'blur(4px)' }}
              animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }}
              exit={{ opacity: 0, y: 8, filter: 'blur(4px)' }}
              transition={{ duration: 0.2, ease: EASE_OUT }}
              className="fixed right-4 bottom-[calc(4.75rem+env(safe-area-inset-bottom))] z-50 sm:right-5 sm:bottom-5"
            >
              <StatusPill
                tone="neutral"
                className="border-zinc-800 bg-zinc-950/95 px-3.5 py-2 text-xs text-white shadow-lg backdrop-blur-md dark:border-zinc-200 dark:bg-zinc-100 dark:text-zinc-950"
              >
                {toast}
              </StatusPill>
            </motion.div>
          )}
        </AnimatePresence>
      </div>
    </MotionConfig>
  );
}

export default function App() {
  return (
    <AuthProvider>
      <AppShell />
    </AuthProvider>
  );
}
