import type { OptionItem, Question } from '../types';

export interface DisplayOptionItem {
  canonicalKey: string;
  displayKey: string;
  text: string;
}

export interface ShuffledOptionsResult {
  options: DisplayOptionItem[];
  isShuffled: boolean;
  canonicalToDisplay: Record<string, string>;
  displayToCanonical: Record<string, string>;
}

const DISPLAY_LETTERS = ['A', 'B', 'C', 'D', 'E', 'F'] as const;

const TERMINAL_ABOVE_PATTERNS = [
  /^(?:以上|上述)(?:都|均|全|皆|各项|选项|说法|表述|观点)/,
  /^(?:全选|全部正确|全部错误|均正确|均错误|都不对|都不是|都是)$/u,
];

const EXPLICIT_LETTER_REF_PATTERNS = [
  /(?:^|[^A-Za-z0-9])[A-E]\s*(?:项|[、和与及或]\s*[A-E])/,
  /(?:前[两三四234]项|后[两三四234]项|第[一二三四五1-5]项)/,
];

/**
 * Generates a non-zero uint32 seed for option permutation within a session.
 */
export function createShuffleSeed(): number {
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    return buf[0] || 0x9e3779b9;
  }
  const fallback = ((Date.now() ^ Math.floor(Math.random() * 0x100000000)) >>> 0) || 0x9e3779b9;
  return fallback;
}

/**
 * Matches standalone terminal options like "以上都是", "以上都正确", "以上都不是", "全选".
 * Intentionally does NOT match content phrases such as "两个以上的垄断组织联合".
 */
export function isTerminalAboveOption(text: string): boolean {
  const trimmed = text.trim();
  if (!trimmed) return false;
  return TERMINAL_ABOVE_PATTERNS.some((re) => re.test(trimmed));
}

/**
 * Detects options that explicitly reference option letters (e.g. "A和B", "B项")
 * or relative ordering (e.g. "前两项", "第三项"), where shuffling would corrupt semantics.
 */
export function hasExplicitLetterReference(options: readonly OptionItem[]): boolean {
  return options.some((opt) => {
    const trimmed = (opt.text ?? '').trim();
    if (!trimmed) return false;
    return EXPLICIT_LETTER_REF_PATTERNS.some((re) => re.test(trimmed));
  });
}

function fnv1a32(input: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function buildIdentityResult(options: readonly OptionItem[]): ShuffledOptionsResult {
  const canonicalToDisplay: Record<string, string> = {};
  const displayToCanonical: Record<string, string> = {};
  const mapped: DisplayOptionItem[] = options.map((opt) => {
    canonicalToDisplay[opt.key] = opt.key;
    displayToCanonical[opt.key] = opt.key;
    return {
      canonicalKey: opt.key,
      displayKey: opt.key,
      text: opt.text,
    };
  });
  return {
    options: mapped,
    isShuffled: false,
    canonicalToDisplay,
    displayToCanonical,
  };
}

/**
 * Returns display-layer option ordering and bijective key maps for a question.
 * Canonical keys remain completely untouched for grading, storage, telemetry, and errata.
 */
export function getShuffledOptions(
  question: Pick<Question, 'id' | 'type' | 'options'>,
  enabled: boolean,
  seed: number,
): ShuffledOptionsResult {
  const srcOptions = question.options;
  if (!enabled || question.type === 'judge' || srcOptions.length < 2) {
    return buildIdentityResult(srcOptions);
  }
  if (hasExplicitLetterReference(srcOptions)) {
    return buildIdentityResult(srcOptions);
  }

  let shuffleLen = srcOptions.length;
  if (srcOptions.length >= 3) {
    const lastIsTerminal = isTerminalAboveOption(srcOptions[srcOptions.length - 1].text);
    const earlierHasTerminal = srcOptions
      .slice(0, -1)
      .some((opt) => isTerminalAboveOption(opt.text));
    if (lastIsTerminal && !earlierHasTerminal) {
      shuffleLen = srcOptions.length - 1;
    }
  }
  if (shuffleLen < 2) {
    return buildIdentityResult(srcOptions);
  }

  const indices = srcOptions.map((_, idx) => idx);
  const rand = mulberry32(fnv1a32(`${seed >>> 0}:${question.id}`));

  for (let i = shuffleLen - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    const tmp = indices[i];
    indices[i] = indices[j];
    indices[j] = tmp;
  }

  // Guarantee non-identity permutation within the shuffled prefix so toggling ON always feels effective.
  let isIdentity = true;
  for (let i = 0; i < shuffleLen; i++) {
    if (indices[i] !== i) {
      isIdentity = false;
      break;
    }
  }
  if (isIdentity) {
    const swapIdx = 1 + (Math.floor(rand() * 0x100000000) % (shuffleLen - 1));
    const tmp = indices[0];
    indices[0] = indices[swapIdx];
    indices[swapIdx] = tmp;
  }

  const canonicalToDisplay: Record<string, string> = {};
  const displayToCanonical: Record<string, string> = {};
  const options: DisplayOptionItem[] = indices.map((origIdx, visualIdx) => {
    const orig = srcOptions[origIdx];
    const displayKey = visualIdx < DISPLAY_LETTERS.length ? DISPLAY_LETTERS[visualIdx] : orig.key;
    canonicalToDisplay[orig.key] = displayKey;
    displayToCanonical[displayKey] = orig.key;
    return {
      canonicalKey: orig.key,
      displayKey,
      text: orig.text,
    };
  });

  return {
    options,
    isShuffled: options.some((opt) => opt.displayKey !== opt.canonicalKey),
    canonicalToDisplay,
    displayToCanonical,
  };
}

/**
 * Maps canonical option keys to their displayed letters and sorts them in visual option order.
 */
export function mapCanonicalKeysToDisplay(
  keys: readonly string[],
  view: ShuffledOptionsResult,
): string[] {
  const orderByDisplay = new Map<string, number>();
  view.options.forEach((opt, idx) => {
    orderByDisplay.set(opt.displayKey, idx);
  });
  return keys
    .map((k) => view.canonicalToDisplay[k] ?? k)
    .sort((a, b) => {
      const ia = orderByDisplay.get(a) ?? Number.MAX_SAFE_INTEGER;
      const ib = orderByDisplay.get(b) ?? Number.MAX_SAFE_INTEGER;
      if (ia !== ib) return ia - ib;
      return a.localeCompare(b);
    });
}
