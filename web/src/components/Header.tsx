import {
  AlertTriangle,
  BookOpen,
  CalendarDays,
  ChevronRight,
  Clock,
  Database,
  Maximize2,
  Minimize2,
  Moon,
  PanelRightOpen,
  RotateCcw,
  Search,
  Shield,
  SlidersHorizontal,
  Sparkles,
  Sun,
  Type,
  Volume2,
  VolumeX,
  Zap,
} from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import { COURSE_LIST, type CourseConfig } from '../courses';
import { FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import type { ActiveTab, KnownCourseId, ThemeMode } from '../types';
import type { FontScale } from '../utils/storage';
import { Badge, BuugooLogo, Drawer, SmoothTabs, type SmoothTabItem, ThemeSwitch } from './bui';

const FONT_SCALE_LABELS: Record<FontScale, string> = {
  normal: '标准 A',
  large: '偏大 A+',
  xlarge: '大号 A++',
};

interface HeaderProps {
  activeCourse: KnownCourseId;
  onCourseChange: (courseId: KnownCourseId) => void;
  courses?: readonly CourseConfig[];
  activeTab: ActiveTab;
  onTabChange: (tab: ActiveTab) => void;
  theme: ThemeMode;
  onToggleTheme: () => void;
  soundEnabled: boolean;
  onToggleSound: () => void;
  examDate: string;
  onChangeExamDate: (date: string) => void;
  wrongBookCount: number;
  dueReviewCount: number;
  onOpenSearchModal: () => void;
  onOpenBackupModal: () => void;
  toolsSlot?: React.ReactNode;
  accountSlot?: React.ReactNode;
  radarOpen?: boolean;
  radarSessionAccuracy?: number | null;
  onOpenRadar: () => void;
  vaultUnlocked?: boolean;
  onSecretTrigger?: () => void;
  // Mobile Control Sheet extras
  fontScale?: FontScale;
  onCycleFontScale?: () => void;
  zenMode?: boolean;
  onToggleZenMode?: () => void;
  onQuickSprint?: () => void;
  isAdmin?: boolean;
  onOpenAdmin?: () => void;
  needsSetupPending?: boolean;
  onOpenSetup?: () => void;
}

export const Header: React.FC<HeaderProps> = React.memo(
  ({
    activeCourse,
    onCourseChange,
    courses = COURSE_LIST,
    activeTab,
    onTabChange,
    theme,
    onToggleTheme,
    soundEnabled,
    onToggleSound,
    examDate,
    onChangeExamDate,
    wrongBookCount,
    dueReviewCount,
    onOpenSearchModal,
    onOpenBackupModal,
    toolsSlot,
    accountSlot,
    radarOpen = false,
    radarSessionAccuracy,
    onOpenRadar,
    vaultUnlocked = false,
    onSecretTrigger,
    fontScale = 'normal',
    onCycleFontScale,
    zenMode = false,
    onToggleZenMode,
    onQuickSprint,
    isAdmin = false,
    onOpenAdmin,
    needsSetupPending = false,
    onOpenSetup,
  }) => {
    const [editingDate, setEditingDate] = useState(false);
    const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
    const logoClickTimestampsRef = useRef<number[]>([]);
    const lastTriggerAtRef = useRef<number>(0);

    const handleLogoTap = () => {
      if (!onSecretTrigger) return;
      const now = Date.now();
      if (now - lastTriggerAtRef.current < 600) return;
      const recent = logoClickTimestampsRef.current.filter((t) => now - t <= 4000);
      recent.push(now);
      if (recent.length >= 5) {
        logoClickTimestampsRef.current = [];
        lastTriggerAtRef.current = now;
        onSecretTrigger();
      } else {
        logoClickTimestampsRef.current = recent;
      }
    };

    const daysLeft = useMemo(() => {
      const [y, m, d] = examDate.split('-').map(Number);
      if (!y || !m || !d) return null;
      const now = new Date();
      const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
      const target = new Date(y, m - 1, d).getTime();
      return Math.ceil((target - today) / (1000 * 60 * 60 * 24));
    }, [examDate]);

    const badgeCount = dueReviewCount > 0 ? dueReviewCount : wrongBookCount;

    const navItems: SmoothTabItem[] = useMemo(() => {
      const base: SmoothTabItem[] = [
        { id: 'study', title: '学习刷题', icon: BookOpen },
        { id: 'mock', title: '全真模考', icon: Clock },
        {
          id: 'review',
          title: '错题复习',
          icon: RotateCcw,
          badge: badgeCount > 0 ? badgeCount : undefined,
          badgeTone: dueReviewCount > 0 ? 'danger' : 'default',
        },
      ];
      if (vaultUnlocked) {
        base.push({ id: 'vault', title: '冲刺资料', icon: Sparkles });
      }
      return base;
    }, [badgeCount, dueReviewCount, vaultUnlocked]);

    const countdownLabel =
      daysLeft === null
        ? '设置考期'
        : daysLeft > 0
          ? `距机考 ${daysLeft} 天`
          : daysLeft === 0
            ? '今日机考'
            : '重设考期';

    return (
      <header className="sticky top-0 z-30 overflow-x-clip border-b border-black/[0.13] bg-white/85 backdrop-blur-md dark:border-white/[0.14] dark:bg-zinc-950/85">
        <div className="mx-auto flex h-12 max-w-[1440px] items-center justify-between gap-2 px-3 sm:px-5 md:h-14 xl:gap-3 xl:px-6">
          {/* Left: Logo + Compact Course Pill Switcher + Exam Countdown Pill */}
          <div className="flex min-w-0 shrink-0 items-center gap-2">
            <button
              type="button"
              onClick={handleLogoTap}
              aria-label="思政备考通"
              className="flex shrink-0 touch-manipulation select-none items-center bg-transparent py-1 text-left cursor-default focus:outline-none"
            >
              <span className="inline-flex shrink-0">
                <BuugooLogo size={22} className="md:size-6" />
              </span>
            </button>

            {/* Compact BUI Course Pill Switcher (Alt+1 / Alt+2) */}
            <div
              role="group"
              aria-label="切换思政科目"
              className="inline-flex shrink-0 items-center rounded-full border border-zinc-200 bg-zinc-100/90 p-0.5 dark:border-zinc-800 dark:bg-zinc-900"
            >
              {courses.map((course) => {
                const isActive = course.id === activeCourse;
                return (
                  <button
                    key={course.id}
                    type="button"
                    aria-pressed={isActive}
                    title={`${course.name} (${course.hotkey})`}
                    onClick={() => onCourseChange(course.id)}
                    className={cn(
                      'rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition-colors duration-150 ease-out whitespace-nowrap',
                      isActive
                        ? 'bg-zinc-950 text-white shadow-xs dark:bg-zinc-100 dark:text-zinc-950'
                        : 'text-zinc-600 hover:text-zinc-950 dark:text-zinc-400 dark:hover:text-zinc-100',
                      FOCUS_RING,
                    )}
                  >
                    {course.shortName}
                  </button>
                );
              })}
            </div>

            {editingDate ? (
              <input
                type="date"
                value={examDate}
                autoFocus
                aria-label="设置机考日期"
                onChange={(e) => {
                  if (e.target.value) onChangeExamDate(e.target.value);
                }}
                onBlur={() => setEditingDate(false)}
                className={cn(
                  'h-7 rounded-md border border-zinc-300 bg-white px-2 text-xs text-zinc-900 tabular-nums dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100',
                  FOCUS_RING,
                )}
              />
            ) : (
              <button
                type="button"
                onClick={() => setEditingDate(true)}
                title="点击修改当前科目机考日期"
                className={cn(
                  'hidden shrink-0 whitespace-nowrap rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-[11px] font-medium text-zinc-600 tabular-nums transition-colors duration-150 ease-out hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 md:inline-flex dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                  FOCUS_RING,
                )}
              >
                {countdownLabel}
              </button>
            )}
          </div>

          {/* Center (Desktop >= 1280px): BUI SmoothTabs Primary Navigation */}
          <nav aria-label="主导航" className="hidden xl:flex xl:shrink-0">
            <SmoothTabs
              items={navItems}
              value={activeTab}
              onChange={(id) => onTabChange(id as ActiveTab)}
              label="主导航"
              tabClassName="px-2.5 py-1.5 text-xs min-[1440px]:px-3.5"
            />
          </nav>

          {/* Right: Mobile = Search + Account + Control Sheet | Desktop = full bar */}
          <div className="flex min-w-0 shrink-0 items-center gap-1 sm:gap-1.5">
            <button
              type="button"
              onClick={onOpenSearchModal}
              aria-label="全局搜题"
              title="全局搜题 (⌘K / Ctrl+K)"
              className={cn(
                'inline-flex size-8 shrink-0 touch-manipulation items-center justify-center gap-2 whitespace-nowrap rounded-full border border-zinc-200 bg-zinc-50 px-0 text-xs text-zinc-600 transition-colors duration-150 ease-out hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 lg:w-auto lg:px-2.5 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                FOCUS_RING,
              )}
            >
              <Search aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="hidden lg:inline">搜题</span>
              <kbd className="bui-mono hidden shrink-0 rounded border border-zinc-200 bg-white px-1 py-0.2 text-[10px] font-medium text-zinc-500 lg:inline-block dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400">
                ⌘K
              </kbd>
            </button>

            <div className="hidden md:flex md:items-center md:gap-1.5">
              {toolsSlot}

              <button
                type="button"
                data-tour="radar-btn"
                onClick={onOpenRadar}
                aria-expanded={radarOpen}
                aria-label="打开学习雷达"
                title="学习雷达"
                className={cn(
                  'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-transparent px-2 text-xs font-medium transition-colors duration-150 ease-out hover:bg-zinc-100 hover:text-zinc-950 dark:hover:bg-zinc-900 dark:hover:text-zinc-50',
                  radarOpen
                    ? 'bg-zinc-100 text-zinc-950 dark:bg-zinc-900 dark:text-zinc-50'
                    : 'text-zinc-600 dark:text-zinc-400',
                  FOCUS_RING,
                )}
              >
                <PanelRightOpen aria-hidden="true" className="size-4 shrink-0" />
                <span className="hidden min-[1440px]:inline">学习雷达</span>
                {radarSessionAccuracy !== null && radarSessionAccuracy !== undefined && (
                  <span className="hidden shrink-0 rounded-full bg-zinc-100 px-1.5 py-0.2 text-[10px] font-semibold text-[#5b7a4a] tabular-nums md:inline dark:bg-zinc-900 dark:text-[#7fa36b]">
                    {radarSessionAccuracy}%
                  </span>
                )}
              </button>

              <button
                type="button"
                onClick={onOpenBackupModal}
                aria-label="备份与设置"
                title="备份与笔记设置"
                className={cn(
                  'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-transparent px-2 text-xs font-medium text-zinc-600 transition-colors duration-150 ease-out hover:bg-zinc-100 hover:text-zinc-950 min-[1440px]:px-2.5 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-50',
                  FOCUS_RING,
                )}
              >
                <Database aria-hidden="true" className="size-3.5 shrink-0" />
                <span className="hidden min-[1440px]:inline">备份与设置</span>
              </button>
            </div>

            {accountSlot}

            <div className="hidden md:flex md:items-center md:gap-1.5">
              <button
                type="button"
                onClick={onToggleSound}
                aria-label={soundEnabled ? '关闭答题音效' : '开启答题音效'}
                aria-pressed={soundEnabled}
                title={soundEnabled ? '音效已开启（点击静音）' : '音效已静音（点击开启）'}
                className={cn(
                  'flex size-8 shrink-0 items-center justify-center rounded-lg border border-transparent transition-colors duration-150 ease-out hover:bg-zinc-100 dark:hover:bg-zinc-900',
                  soundEnabled
                    ? 'text-zinc-900 dark:text-zinc-100'
                    : 'text-zinc-400 dark:text-zinc-500',
                  FOCUS_RING,
                )}
              >
                {soundEnabled ? (
                  <Volume2 aria-hidden="true" className="size-4 shrink-0" />
                ) : (
                  <VolumeX aria-hidden="true" className="size-4 shrink-0" />
                )}
              </button>

              <ThemeSwitch size="sm" theme={theme} onThemeChange={() => onToggleTheme()} />
            </div>

            {/* Mobile Control Sheet Trigger */}
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              aria-label="打开学习控制中心"
              aria-expanded={mobileMenuOpen}
              className={cn(
                'relative inline-flex size-8 shrink-0 touch-manipulation items-center justify-center rounded-full border border-zinc-200 bg-zinc-50 text-zinc-700 transition-colors hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 md:hidden dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-300 dark:hover:border-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-50',
                FOCUS_RING,
              )}
            >
              <SlidersHorizontal aria-hidden="true" className="size-3.5 shrink-0" />
              {needsSetupPending ? (
                <span
                  aria-hidden="true"
                  className="absolute top-1 right-1 size-1.5 rounded-full bg-amber-500"
                />
              ) : (
                radarSessionAccuracy !== null &&
                radarSessionAccuracy !== undefined && (
                  <span
                    aria-hidden="true"
                    className="absolute top-1 right-1 size-1.5 rounded-full bg-emerald-500"
                  />
                )
              )}
            </button>
          </div>
        </div>

        {/* Mobile & Tablet/Half-Screen Primary Navigation Row (< 1280px) */}
        <nav
          aria-label="主导航"
          className="flex justify-center border-t border-black/[0.06] px-2.5 py-1.5 xl:hidden dark:border-white/[0.08]"
        >
          <SmoothTabs
            items={navItems}
            value={activeTab}
            onChange={(id) => onTabChange(id as ActiveTab)}
            label="主导航"
            tablistClassName="w-full justify-between md:w-auto md:justify-center"
            tabClassName="flex-1 justify-center gap-1 whitespace-nowrap px-1.5 py-1.5 text-[11px] sm:text-xs md:flex-none md:px-3.5 max-[380px]:[&_svg]:hidden"
          />
        </nav>

        {/* Mobile Control Sheet Drawer */}
        <Drawer
          open={mobileMenuOpen}
          onClose={() => setMobileMenuOpen(false)}
          side="bottom"
          title="学习控制中心"
          description="快捷设置与常用工具"
        >
          <div className="space-y-4 p-4 pb-[calc(1rem+env(safe-area-inset-bottom))]">
            {/* Exam Countdown Card */}
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-zinc-50/80 px-3.5 py-3 dark:border-zinc-800 dark:bg-zinc-900/60">
              <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-zinc-200 bg-white text-zinc-700 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-300">
                  <CalendarDays aria-hidden="true" className="size-4" />
                </span>
                <div className="min-w-0">
                  <div className="text-[11px] text-zinc-500 dark:text-zinc-400">
                    {courses.find((c) => c.id === activeCourse)?.shortName ?? '当前科目'}机考倒计时
                  </div>
                  <div className="text-sm font-semibold tabular-nums text-zinc-950 dark:text-zinc-50">
                    {countdownLabel}
                  </div>
                </div>
              </div>
              <input
                type="date"
                value={examDate}
                aria-label="设置当前科目机考日期"
                onChange={(e) => {
                  if (e.target.value) onChangeExamDate(e.target.value);
                }}
                className={cn(
                  'h-9 rounded-lg border border-zinc-200 bg-white px-2.5 text-xs text-zinc-900 tabular-nums dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-100',
                  FOCUS_RING,
                )}
              />
            </div>

            {/* 2x2 Quick Toggle Grid */}
            <div className="grid grid-cols-2 gap-2.5">
              <button
                type="button"
                onClick={onToggleTheme}
                className={cn(
                  'flex min-h-[56px] touch-manipulation items-center gap-2.5 rounded-2xl border border-zinc-200 bg-white px-3.5 py-2.5 text-left transition-colors active:scale-[0.98] dark:border-zinc-800 dark:bg-zinc-950',
                  FOCUS_RING,
                )}
              >
                {theme === 'dark' ? (
                  <Moon aria-hidden="true" className="size-4 shrink-0 text-zinc-300" />
                ) : (
                  <Sun aria-hidden="true" className="size-4 shrink-0 text-zinc-700" />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                    {theme === 'dark' ? '深色模式' : '浅色模式'}
                  </div>
                  <div className="text-[10px] text-zinc-500 dark:text-zinc-400">点击切换主题</div>
                </div>
              </button>

              <button
                type="button"
                onClick={onToggleSound}
                aria-pressed={soundEnabled}
                className={cn(
                  'flex min-h-[56px] touch-manipulation items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 text-left transition-colors active:scale-[0.98]',
                  soundEnabled
                    ? 'border-zinc-900 bg-zinc-950 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                    : 'border-zinc-200 bg-white text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100',
                  FOCUS_RING,
                )}
              >
                {soundEnabled ? (
                  <Volume2 aria-hidden="true" className="size-4 shrink-0" />
                ) : (
                  <VolumeX aria-hidden="true" className="size-4 shrink-0 opacity-60" />
                )}
                <div className="min-w-0">
                  <div className="text-xs font-semibold">答题音效</div>
                  <div className="text-[10px] opacity-75">{soundEnabled ? '已开启' : '已静音'}</div>
                </div>
              </button>

              {onToggleZenMode && (
                <button
                  type="button"
                  onClick={() => {
                    onToggleZenMode();
                    setMobileMenuOpen(false);
                  }}
                  aria-pressed={zenMode}
                  className={cn(
                    'flex min-h-[56px] touch-manipulation items-center gap-2.5 rounded-2xl border px-3.5 py-2.5 text-left transition-colors active:scale-[0.98]',
                    zenMode
                      ? 'border-zinc-900 bg-zinc-950 text-white dark:border-zinc-100 dark:bg-zinc-100 dark:text-zinc-950'
                      : 'border-zinc-200 bg-white text-zinc-900 dark:border-zinc-800 dark:bg-zinc-950 dark:text-zinc-100',
                    FOCUS_RING,
                  )}
                >
                  {zenMode ? (
                    <Minimize2 aria-hidden="true" className="size-4 shrink-0" />
                  ) : (
                    <Maximize2 aria-hidden="true" className="size-4 shrink-0" />
                  )}
                  <div className="min-w-0">
                    <div className="text-xs font-semibold">专注模式</div>
                    <div className="text-[10px] opacity-75">{zenMode ? '已开启' : '点击开启'}</div>
                  </div>
                </button>
              )}

              {onCycleFontScale && (
                <button
                  type="button"
                  onClick={onCycleFontScale}
                  className={cn(
                    'flex min-h-[56px] touch-manipulation items-center gap-2.5 rounded-2xl border border-zinc-200 bg-white px-3.5 py-2.5 text-left transition-colors active:scale-[0.98] dark:border-zinc-800 dark:bg-zinc-950',
                    FOCUS_RING,
                  )}
                >
                  <Type aria-hidden="true" className="size-4 shrink-0 text-zinc-700 dark:text-zinc-300" />
                  <div className="min-w-0">
                    <div className="text-xs font-semibold text-zinc-950 dark:text-zinc-50">
                      阅读字号
                    </div>
                    <div className="text-[10px] text-zinc-500 dark:text-zinc-400">
                      {FONT_SCALE_LABELS[fontScale]}
                    </div>
                  </div>
                </button>
              )}
            </div>

            {/* Action List */}
            <div className="divide-y divide-zinc-200/80 overflow-hidden rounded-2xl border border-zinc-200 bg-white dark:divide-zinc-800/80 dark:border-zinc-800 dark:bg-zinc-950">
              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onOpenRadar();
                }}
                className="flex min-h-[46px] w-full touch-manipulation items-center justify-between gap-3 px-3.5 text-left text-xs font-medium text-zinc-900 transition-colors active:bg-zinc-100 dark:text-zinc-100 dark:active:bg-zinc-900"
              >
                <span className="flex items-center gap-2.5">
                  <PanelRightOpen aria-hidden="true" className="size-4 text-zinc-500" />
                  <span>学习雷达</span>
                </span>
                <span className="flex items-center gap-1.5">
                  {radarSessionAccuracy !== null && radarSessionAccuracy !== undefined && (
                    <Badge variant="success" size="sm" className="tabular-nums">
                      {radarSessionAccuracy}%
                    </Badge>
                  )}
                  <ChevronRight aria-hidden="true" className="size-3.5 text-zinc-400" />
                </span>
              </button>

              <button
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false);
                  onOpenBackupModal();
                }}
                className="flex min-h-[46px] w-full touch-manipulation items-center justify-between gap-3 px-3.5 text-left text-xs font-medium text-zinc-900 transition-colors active:bg-zinc-100 dark:text-zinc-100 dark:active:bg-zinc-900"
              >
                <span className="flex items-center gap-2.5">
                  <Database aria-hidden="true" className="size-4 text-zinc-500" />
                  <span>备份、云同步与自定义笔记</span>
                </span>
                <ChevronRight aria-hidden="true" className="size-3.5 text-zinc-400" />
              </button>

              {onQuickSprint && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onQuickSprint();
                  }}
                  className="flex min-h-[46px] w-full touch-manipulation items-center justify-between gap-3 px-3.5 text-left text-xs font-medium text-zinc-900 transition-colors active:bg-zinc-100 dark:text-zinc-100 dark:active:bg-zinc-900"
                >
                  <span className="flex items-center gap-2.5">
                    <Zap aria-hidden="true" className="size-4 text-zinc-500" />
                    <span>3 分钟智能快刷（10 题）</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-3.5 text-zinc-400" />
                </button>
              )}

              {isAdmin && onOpenAdmin && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenAdmin();
                  }}
                  className="flex min-h-[46px] w-full touch-manipulation items-center justify-between gap-3 px-3.5 text-left text-xs font-medium text-zinc-900 transition-colors active:bg-zinc-100 dark:text-zinc-100 dark:active:bg-zinc-900"
                >
                  <span className="flex items-center gap-2.5">
                    <Shield aria-hidden="true" className="size-4 text-zinc-500" />
                    <span>进入管理后台</span>
                  </span>
                  <span className="flex items-center gap-1.5">
                    <Badge variant="outline" size="sm">
                      Admin
                    </Badge>
                    <ChevronRight aria-hidden="true" className="size-3.5 text-zinc-400" />
                  </span>
                </button>
              )}

              {needsSetupPending && onOpenSetup && (
                <button
                  type="button"
                  onClick={() => {
                    setMobileMenuOpen(false);
                    onOpenSetup();
                  }}
                  className="flex min-h-[46px] w-full touch-manipulation items-center justify-between gap-3 bg-amber-50/70 px-3.5 text-left text-xs font-medium text-amber-800 transition-colors active:bg-amber-100 dark:bg-amber-500/10 dark:text-amber-200 dark:active:bg-amber-500/20"
                >
                  <span className="flex items-center gap-2.5">
                    <AlertTriangle aria-hidden="true" className="size-4" />
                    <span>完成服务器初始化配置</span>
                  </span>
                  <ChevronRight aria-hidden="true" className="size-3.5" />
                </button>
              )}
            </div>
          </div>
        </Drawer>
      </header>
    );
  },
);
