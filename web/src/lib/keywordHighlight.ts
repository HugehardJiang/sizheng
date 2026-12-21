import { useCallback, useEffect, useState } from 'react';

export type KeywordHighlightPreset = 'amber' | 'emerald' | 'sky' | 'rose' | 'mono';

export interface KeywordHighlightOption {
  id: KeywordHighlightPreset;
  label: string;
  swatchClass: string;
}

export const DEFAULT_KEYWORD_HIGHLIGHT: KeywordHighlightPreset = 'amber';
const STORAGE_KEY = 'sizheng_kw_highlight_v1';

export const KEYWORD_HIGHLIGHT_PRESETS: readonly KeywordHighlightOption[] = [
  {
    id: 'amber',
    label: '暖黄荧光',
    swatchClass: 'bg-amber-300 dark:bg-amber-400',
  },
  {
    id: 'emerald',
    label: '护眼青绿',
    swatchClass: 'bg-emerald-300 dark:bg-emerald-400',
  },
  {
    id: 'sky',
    label: '清透天蓝',
    swatchClass: 'bg-sky-300 dark:bg-sky-400',
  },
  {
    id: 'rose',
    label: '醒目赤红',
    swatchClass: 'bg-rose-300 dark:bg-rose-400',
  },
  {
    id: 'mono',
    label: '极简黑白',
    swatchClass: 'bg-zinc-400 dark:bg-zinc-500',
  },
];

const VALID_IDS = new Set<string>(KEYWORD_HIGHLIGHT_PRESETS.map((p) => p.id));

const listeners = new Set<(preset: KeywordHighlightPreset) => void>();

export function loadKeywordHighlight(): KeywordHighlightPreset {
  if (typeof window === 'undefined') return DEFAULT_KEYWORD_HIGHLIGHT;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw && VALID_IDS.has(raw)) {
      return raw as KeywordHighlightPreset;
    }
  } catch {
    // Ignore storage errors
  }
  return DEFAULT_KEYWORD_HIGHLIGHT;
}

export function applyKeywordHighlightToDocument(preset: KeywordHighlightPreset): void {
  if (typeof document === 'undefined') return;
  document.documentElement.dataset.kwHighlight = preset;
}

export function saveKeywordHighlight(preset: KeywordHighlightPreset): void {
  applyKeywordHighlightToDocument(preset);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, preset);
    } catch {
      // Ignore storage errors
    }
  }
  listeners.forEach((fn) => fn(preset));
}

export function useKeywordHighlight(): [
  KeywordHighlightPreset,
  (preset: KeywordHighlightPreset) => void,
] {
  const [preset, setPresetState] = useState<KeywordHighlightPreset>(() => loadKeywordHighlight());

  useEffect(() => {
    const onChange = (next: KeywordHighlightPreset) => setPresetState(next);
    listeners.add(onChange);
    return () => {
      listeners.delete(onChange);
    };
  }, []);

  const setPreset = useCallback((next: KeywordHighlightPreset) => {
    saveKeywordHighlight(next);
  }, []);

  return [preset, setPreset];
}
