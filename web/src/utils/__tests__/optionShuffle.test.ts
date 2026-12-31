import { describe, expect, it } from 'vitest';
import {
  getShuffledOptions,
  hasExplicitLetterReference,
  isTerminalAboveOption,
  mapCanonicalKeysToDisplay,
} from '../optionShuffle';

const SINGLE_Q = {
  id: 'mayuan:q-single-1',
  type: 'single' as const,
  options: [
    { key: 'A', text: '选项一内容' },
    { key: 'B', text: '选项二内容' },
    { key: 'C', text: '选项三内容' },
    { key: 'D', text: '选项四内容' },
  ],
};

const MULTI5_Q = {
  id: 'mayuan:q-multi-5',
  type: 'multiple' as const,
  options: [
    { key: 'A', text: '甲' },
    { key: 'B', text: '乙' },
    { key: 'C', text: '丙' },
    { key: 'D', text: '丁' },
    { key: 'E', text: '戊' },
  ],
};

const JUDGE_Q = {
  id: 'mayuan:q-judge-1',
  type: 'judge' as const,
  options: [
    { key: 'T', text: '正确' },
    { key: 'F', text: '错误' },
  ],
};

describe('optionShuffle', () => {
  it('returns canonical identity when disabled', () => {
    const res = getShuffledOptions(SINGLE_Q, false, 12345);
    expect(res.isShuffled).toBe(false);
    expect(res.options.map((o) => o.canonicalKey)).toEqual(['A', 'B', 'C', 'D']);
    expect(res.options.map((o) => o.displayKey)).toEqual(['A', 'B', 'C', 'D']);
    expect(res.canonicalToDisplay).toEqual({ A: 'A', B: 'B', C: 'C', D: 'D' });
    expect(res.displayToCanonical).toEqual({ A: 'A', B: 'B', C: 'C', D: 'D' });
  });

  it('never shuffles judge questions', () => {
    const res = getShuffledOptions(JUDGE_Q, true, 999);
    expect(res.isShuffled).toBe(false);
    expect(res.options.map((o) => o.canonicalKey)).toEqual(['T', 'F']);
  });

  it('shuffles deterministically per seed+id, guarantees non-identity, and preserves bijection', () => {
    for (const q of [SINGLE_Q, MULTI5_Q]) {
      const a = getShuffledOptions(q, true, 42);
      const b = getShuffledOptions(q, true, 42);
      expect(a).toEqual(b);
      expect(a.isShuffled).toBe(true);
      expect(a.options.map((o) => o.canonicalKey)).not.toEqual(q.options.map((o) => o.key));
      expect(a.options.map((o) => o.displayKey)).toEqual(q.options.map((_, i) => String.fromCharCode(65 + i)));

      // Bijection and text integrity
      expect(new Set(a.options.map((o) => o.canonicalKey))).toEqual(
        new Set(q.options.map((o) => o.key)),
      );
      for (const opt of a.options) {
        expect(a.canonicalToDisplay[opt.canonicalKey]).toBe(opt.displayKey);
        expect(a.displayToCanonical[opt.displayKey]).toBe(opt.canonicalKey);
        expect(opt.text).toBe(q.options.find((o) => o.key === opt.canonicalKey)?.text);
      }
    }

    // Different seeds should produce at least two distinct orders across a small batch.
    const orders = new Set<string>();
    for (let s = 1; s <= 12; s++) {
      orders.add(
        getShuffledOptions(MULTI5_Q, true, s)
          .options.map((o) => o.canonicalKey)
          .join(''),
      );
    }
    expect(orders.size).toBeGreaterThan(2);
  });

  it('pins standalone terminal "above" options while shuffling preceding options', () => {
    const cases = ['以上都是', '以上都不是', '以上都对', '以上都正确', '全选'];
    for (const lastText of cases) {
      expect(isTerminalAboveOption(lastText)).toBe(true);
      const q = {
        id: `xigai:term-${lastText}`,
        type: 'single' as const,
        options: [
          { key: 'A', text: '社会文明进步' },
          { key: 'B', text: '民族昌盛和国家富强' },
          { key: 'C', text: '社会主义现代化' },
          { key: 'D', text: lastText },
        ],
      };
      const res = getShuffledOptions(q, true, 77);
      expect(res.isShuffled).toBe(true);
      expect(res.options[3].canonicalKey).toBe('D');
      expect(res.options[3].displayKey).toBe('D');
      expect(res.options[3].text).toBe(lastText);
      expect(res.options.slice(0, 3).map((o) => o.canonicalKey)).not.toEqual(['A', 'B', 'C']);
    }
  });

  it('does NOT pin non-terminal content phrases containing "以上" or "上述"', () => {
    expect(isTerminalAboveOption('两个以上的垄断组织联合')).toBe(false);
    expect(isTerminalAboveOption('上述事实以世界范围内五种社会形态依次更替为前提')).toBe(false);

    const q = {
      id: 'mayuan:1jikao-ch3-s1-s-033',
      type: 'single' as const,
      options: [
        { key: 'A', text: '五种社会形态划分的理论是错误的' },
        { key: 'B', text: '社会形态更替没有任何规律可以遵循' },
        { key: 'C', text: '它们违背了历史发展规律' },
        { key: 'D', text: '上述事实以世界范围内五种社会形态依次更替为前提' },
      ],
    };
    let moved = false;
    for (let s = 1; s <= 10; s++) {
      const res = getShuffledOptions(q, true, s);
      if (res.options[3].canonicalKey !== 'D') moved = true;
    }
    expect(moved).toBe(true);
  });

  it('skips shuffling when options reference explicit letters or relative positions', () => {
    const samples = [
      [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: 'A和B' }, { key: 'D', text: '丙' }],
      [{ key: 'A', text: '甲' }, { key: 'B', text: 'B、C两项' }, { key: 'C', text: '乙' }, { key: 'D', text: '丙' }],
      [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: 'A项正确' }, { key: 'D', text: '丙' }],
      [{ key: 'A', text: '甲' }, { key: 'B', text: '乙' }, { key: 'C', text: '前两项都对' }, { key: 'D', text: '丙' }],
    ];
    for (const opts of samples) {
      expect(hasExplicitLetterReference(opts)).toBe(true);
      const res = getShuffledOptions({ id: 'ref-q', type: 'single', options: opts }, true, 123);
      expect(res.isShuffled).toBe(false);
      expect(res.options.map((o) => o.canonicalKey)).toEqual(['A', 'B', 'C', 'D']);
    }
  });

  it('maps canonical answer keys to display letters sorted by visual order', () => {
    const res = getShuffledOptions(MULTI5_Q, true, 19);
    const picked = [res.options[4].canonicalKey, res.options[1].canonicalKey, res.options[0].canonicalKey];
    expect(mapCanonicalKeysToDisplay(picked, res)).toEqual(['A', 'B', 'E']);
  });
});
