import { useEffect, useSyncExternalStore } from 'react';
import { playMilestoneSound, playSoftClick } from '../utils/sound';
import { type FontScale, STORAGE_KEYS, loadScratchpad, saveScratchpad } from '../utils/storage';

export type PomodoroMinutes = 25 | 15 | 5;

export const POMODORO_PRESETS: { minutes: PomodoroMinutes; label: string }[] = [
  { minutes: 25, label: '25 分钟专注' },
  { minutes: 15, label: '15 分钟速刷' },
  { minutes: 5, label: '5 分钟休息' },
];

export const FONT_SCALE_LABELS: Record<FontScale, { short: string; label: string }> = {
  normal: { short: 'A', label: '标准 (A)' },
  large: { short: 'A+', label: '偏大 (A+)' },
  xlarge: { short: 'A++', label: '大号 (A++)' },
};

export function formatMmSs(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const mm = String(Math.floor(safe / 60)).padStart(2, '0');
  const ss = String(safe % 60).padStart(2, '0');
  return `${mm}:${ss}`;
}

export interface UseFocusToolsOptions {
  soundEnabled: boolean;
  onNotify: (msg: string) => void;
}

export interface PomodoroSnapshot {
  pomoPresetMin: PomodoroMinutes;
  pomoSecondsLeft: number;
  pomoRunning: boolean;
}

export interface ScratchpadSnapshot {
  scratchpadText: string;
  copiedPad: boolean;
}

export interface FocusToolsController extends PomodoroSnapshot, ScratchpadSnapshot {
  selectPomoPreset: (minutes: PomodoroMinutes) => void;
  togglePomoRun: () => void;
  resetPomo: () => void;
  updateScratchpad: (value: string) => void;
  copyScratchpad: () => Promise<void>;
  clearScratchpad: () => void;
}

// --- Module-level isolated external store (prevents 1s timer ticks from re-rendering App) ---
let runtimeConfig: UseFocusToolsOptions = {
  soundEnabled: true,
  onNotify: () => {},
};

let pomoSnap: PomodoroSnapshot = {
  pomoPresetMin: 25,
  pomoSecondsLeft: 25 * 60,
  pomoRunning: false,
};

let padSnap: ScratchpadSnapshot = {
  scratchpadText: typeof window !== 'undefined' ? loadScratchpad() : '',
  copiedPad: false,
};

const pomoListeners = new Set<() => void>();
const padListeners = new Set<() => void>();
let pomoTimerId: number | null = null;
let copiedResetTimerId: number | null = null;
let storageListenerBound = false;

function emitPomo() {
  for (const fn of pomoListeners) fn();
}

function emitPad() {
  for (const fn of padListeners) fn();
}

function stopPomoInterval() {
  if (pomoTimerId !== null && typeof window !== 'undefined') {
    window.clearInterval(pomoTimerId);
    pomoTimerId = null;
  }
}

function startPomoInterval() {
  if (pomoTimerId !== null || typeof window === 'undefined') return;
  pomoTimerId = window.setInterval(() => {
    if (!pomoSnap.pomoRunning) {
      stopPomoInterval();
      return;
    }
    if (pomoSnap.pomoSecondsLeft <= 1) {
      stopPomoInterval();
      const finishedPreset = pomoSnap.pomoPresetMin;
      pomoSnap = {
        ...pomoSnap,
        pomoRunning: false,
        pomoSecondsLeft: 0,
      };
      emitPomo();
      playMilestoneSound(runtimeConfig.soundEnabled);
      runtimeConfig.onNotify(
        finishedPreset === 5
          ? '休息时间结束，继续高效备考'
          : `已完成 ${finishedPreset} 分钟番茄专注，休息一下吧`,
      );
      return;
    }
    pomoSnap = {
      ...pomoSnap,
      pomoSecondsLeft: pomoSnap.pomoSecondsLeft - 1,
    };
    emitPomo();
  }, 1000);
}

function bindStorageSync() {
  if (storageListenerBound || typeof window === 'undefined') return;
  storageListenerBound = true;
  window.addEventListener('storage', (e: StorageEvent) => {
    if (e.key === STORAGE_KEYS.SCRATCHPAD) {
      const nextText = loadScratchpad();
      if (nextText !== padSnap.scratchpadText) {
        padSnap = { ...padSnap, scratchpadText: nextText };
        emitPad();
      }
    }
  });
}

export function configureFocusToolsRuntime(options: UseFocusToolsOptions): void {
  runtimeConfig = options;
  bindStorageSync();
}

export function useConfigureFocusTools(options: UseFocusToolsOptions): void {
  useEffect(() => {
    configureFocusToolsRuntime(options);
  }, [options]);
}

export const selectPomoPreset = (minutes: PomodoroMinutes): void => {
  playSoftClick(runtimeConfig.soundEnabled);
  stopPomoInterval();
  pomoSnap = {
    pomoPresetMin: minutes,
    pomoSecondsLeft: minutes * 60,
    pomoRunning: false,
  };
  emitPomo();
};

export const togglePomoRun = (): void => {
  playSoftClick(runtimeConfig.soundEnabled);
  if (pomoSnap.pomoRunning) {
    stopPomoInterval();
    pomoSnap = { ...pomoSnap, pomoRunning: false };
    emitPomo();
    return;
  }
  const nextSec =
    pomoSnap.pomoSecondsLeft <= 0 ? pomoSnap.pomoPresetMin * 60 : pomoSnap.pomoSecondsLeft;
  pomoSnap = {
    ...pomoSnap,
    pomoSecondsLeft: nextSec,
    pomoRunning: true,
  };
  emitPomo();
  startPomoInterval();
};

export const resetPomo = (): void => {
  playSoftClick(runtimeConfig.soundEnabled);
  stopPomoInterval();
  pomoSnap = {
    ...pomoSnap,
    pomoRunning: false,
    pomoSecondsLeft: pomoSnap.pomoPresetMin * 60,
  };
  emitPomo();
};

export const updateScratchpad = (value: string): void => {
  if (value === padSnap.scratchpadText) return;
  padSnap = { ...padSnap, scratchpadText: value };
  saveScratchpad(value);
  emitPad();
};

export const copyScratchpad = async (): Promise<void> => {
  if (!padSnap.scratchpadText) return;
  try {
    await navigator.clipboard.writeText(padSnap.scratchpadText);
    padSnap = { ...padSnap, copiedPad: true };
    emitPad();
    runtimeConfig.onNotify('速记便签已复制到剪贴板');
    if (copiedResetTimerId !== null && typeof window !== 'undefined') {
      window.clearTimeout(copiedResetTimerId);
    }
    if (typeof window !== 'undefined') {
      copiedResetTimerId = window.setTimeout(() => {
        copiedResetTimerId = null;
        if (padSnap.copiedPad) {
          padSnap = { ...padSnap, copiedPad: false };
          emitPad();
        }
      }, 1800);
    }
  } catch {
    runtimeConfig.onNotify('剪贴板不可用，请手动全选复制');
  }
};

export const clearScratchpad = (): void => {
  playSoftClick(runtimeConfig.soundEnabled);
  padSnap = { ...padSnap, scratchpadText: '' };
  saveScratchpad('');
  emitPad();
};

const subscribePomo = (listener: () => void) => {
  pomoListeners.add(listener);
  return () => {
    pomoListeners.delete(listener);
  };
};

const subscribePad = (listener: () => void) => {
  bindStorageSync();
  padListeners.add(listener);
  return () => {
    padListeners.delete(listener);
  };
};

const getPomoSnapshot = () => pomoSnap;
const getPomoRunningSnapshot = () => pomoSnap.pomoRunning;
const getPadSnapshot = () => padSnap;
const getHasScratchpadSnapshot = () => padSnap.scratchpadText.trim().length > 0;

export function usePomodoroState(): PomodoroSnapshot {
  return useSyncExternalStore(subscribePomo, getPomoSnapshot, getPomoSnapshot);
}

export function usePomodoroRunning(): boolean {
  return useSyncExternalStore(subscribePomo, getPomoRunningSnapshot, getPomoRunningSnapshot);
}

export function useScratchpadState(): ScratchpadSnapshot {
  return useSyncExternalStore(subscribePad, getPadSnapshot, getPadSnapshot);
}

export function useHasScratchpadText(): boolean {
  return useSyncExternalStore(subscribePad, getHasScratchpadSnapshot, getHasScratchpadSnapshot);
}

export function useFocusTools(options: UseFocusToolsOptions): FocusToolsController {
  useConfigureFocusTools(options);
  const pomo = usePomodoroState();
  const pad = useScratchpadState();
  return {
    ...pomo,
    ...pad,
    selectPomoPreset,
    togglePomoRun,
    resetPomo,
    updateScratchpad,
    copyScratchpad,
    clearScratchpad,
  };
}
