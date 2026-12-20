import {
  BookOpen,
  Clock,
  Database,
  PanelRightOpen,
  RotateCcw,
  Search,
  Sparkles,
  Volume2,
  VolumeX,
} from 'lucide-react';
import React, { useMemo, useRef, useState } from 'react';
import { COURSE_LIST, type CourseConfig } from '../courses';
import { FOCUS_RING } from '../lib/motion';
import { cn } from '../lib/utils';
import type { ActiveTab, KnownCourseId, ThemeMode } from '../types';
import { BuugooLogo, SmoothTabs, type SmoothTabItem, ThemeSwitch } from './bui';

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
  }) => {
    const [editingDate, setEditingDate] = useState(false);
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
      <header className="sticky top-0 z-30 border-b border-black/[0.13] bg-white/85 backdrop-blur-md dark:border-white/[0.14] dark:bg-zinc-950/85">
        <div className="mx-auto flex h-14 max-w-[1380px] items-center justify-between gap-1.5 px-3 sm:gap-2 sm:px-6 lg:grid lg:grid-cols-[1fr_auto_1fr] lg:items-center">
          {/* Left: Logo + Brand + Compact Course Pill Switcher + Exam Countdown Pill */}
          <div className="flex min-w-0 items-center gap-1.5 sm:gap-2 lg:justify-self-start">
            <button
              type="button"
              onClick={handleLogoTap}
              aria-label="布谷思政通"
              className="flex shrink-0 touch-manipulation select-none items-center gap-1.5 bg-transparent py-1 text-left cursor-default focus:outline-none sm:gap-2"
            >
              <span className="inline-flex shrink-0">
                <BuugooLogo size={24} />
              </span>
              <span className="hidden truncate text-[15px] leading-none font-semibold tracking-tight text-zinc-950 sm:inline dark:text-white">
                布谷思政
              </span>
            </button>

            <span
              aria-hidden="true"
              className="hidden text-zinc-300 select-none sm:inline dark:text-zinc-700"
            >
              ·
            </span>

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
                  'hidden shrink-0 whitespace-nowrap rounded-full border border-zinc-200 bg-zinc-50 px-2.5 py-0.5 text-[11px] font-medium text-zinc-600 tabular-nums transition-colors duration-150 ease-out hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 xl:inline-flex dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                  FOCUS_RING,
                )}
              >
                {countdownLabel}
              </button>
            )}
          </div>

          {/* Center (Desktop): BUI SmoothTabs Primary Navigation */}
          <nav aria-label="主导航" className="hidden md:flex lg:justify-self-center">
            <SmoothTabs
              items={navItems}
              value={activeTab}
              onChange={(id) => onTabChange(id as ActiveTab)}
              label="主导航"
            />
          </nav>

          {/* Right: ⌘K Search + Narrow Tools + Radar + Backup + Account Slot + Sound + ThemeSwitch */}
          <div className="flex shrink-0 items-center gap-0.5 sm:gap-1.5 lg:justify-self-end">
            <button
              type="button"
              onClick={onOpenSearchModal}
              aria-label="全局搜题"
              title="全局搜题 (⌘K / Ctrl+K)"
              className={cn(
                'inline-flex size-8 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-full border border-zinc-200 bg-zinc-50 px-0 text-xs text-zinc-600 transition-colors duration-150 ease-out hover:border-zinc-300 hover:bg-zinc-100 hover:text-zinc-950 sm:w-auto sm:px-2.5 dark:border-zinc-800 dark:bg-zinc-900 dark:text-zinc-400 dark:hover:border-zinc-700 dark:hover:bg-zinc-800 dark:hover:text-zinc-100',
                FOCUS_RING,
              )}
            >
              <Search aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="hidden sm:inline">搜题</span>
              <kbd className="bui-mono hidden shrink-0 rounded border border-zinc-200 bg-white px-1 py-0.2 text-[10px] font-medium text-zinc-500 sm:inline-block dark:border-zinc-700 dark:bg-zinc-950 dark:text-zinc-400">
                ⌘K
              </kbd>
            </button>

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
              <span className="hidden min-[1360px]:inline">学习雷达</span>
              {radarSessionAccuracy !== null && radarSessionAccuracy !== undefined && (
                <span className="hidden shrink-0 rounded-full bg-zinc-100 px-1.5 py-0.2 text-[10px] font-semibold text-[#5b7a4a] tabular-nums sm:inline dark:bg-zinc-900 dark:text-[#7fa36b]">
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
                'inline-flex h-8 shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg border border-transparent px-2 text-xs font-medium text-zinc-600 transition-colors duration-150 ease-out hover:bg-zinc-100 hover:text-zinc-950 sm:px-2.5 dark:text-zinc-400 dark:hover:bg-zinc-900 dark:hover:text-zinc-50',
                FOCUS_RING,
              )}
            >
              <Database aria-hidden="true" className="size-3.5 shrink-0" />
              <span className="hidden min-[1360px]:inline">备份与设置</span>
            </button>

            {accountSlot}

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
        </div>

        {/* Mobile Primary Navigation Row */}
        <nav
          aria-label="移动端主导航"
          className="flex justify-center border-t border-black/[0.06] px-2.5 py-2 md:hidden dark:border-white/[0.08]"
        >
          <SmoothTabs
            items={navItems}
            value={activeTab}
            onChange={(id) => onTabChange(id as ActiveTab)}
            label="移动端主导航"
            tablistClassName="w-full justify-between"
            tabClassName="flex-1 justify-center gap-1 whitespace-nowrap px-1.5 py-1.5 text-[11px] sm:text-xs max-[380px]:[&_svg]:hidden"
          />
        </nav>
      </header>
    );
  },
);
