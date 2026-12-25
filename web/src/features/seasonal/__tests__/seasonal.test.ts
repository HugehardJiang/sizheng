import { describe, expect, it } from 'vitest';
import {
  CHRISTMAS_BLESSINGS,
  NEWYEAR_2027_FORTUNES,
  NEW_YEAR_2027_CELEBRATE_END_MS,
  NEW_YEAR_2027_START_MS,
  getNewYear2027Countdown,
  pickNextIndex,
} from '../fortunes';
import { SEASONAL_THEME_OPTIONS, normalizeSeasonalTheme } from '../types';

describe('seasonal theme module helpers', () => {
  it('normalizes valid and invalid theme values safely', () => {
    expect(normalizeSeasonalTheme('christmas')).toBe('christmas');
    expect(normalizeSeasonalTheme(' CHRISTMAS ')).toBe('christmas');
    expect(normalizeSeasonalTheme('newyear2027')).toBe('newyear2027');
    expect(normalizeSeasonalTheme('NewYear2027')).toBe('newyear2027');
    expect(normalizeSeasonalTheme('none')).toBe('none');
    expect(normalizeSeasonalTheme('')).toBe('none');
    expect(normalizeSeasonalTheme('halloween')).toBe('none');
    expect(normalizeSeasonalTheme(null)).toBe('none');
    expect(normalizeSeasonalTheme(undefined)).toBe('none');
    expect(SEASONAL_THEME_OPTIONS.map((o) => o.id)).toEqual([
      'none',
      'christmas',
      'newyear2027',
    ]);
  });

  it('computes New Year 2027 countdown phases accurately', () => {
    const beforeDays = getNewYear2027Countdown(NEW_YEAR_2027_START_MS - (3 * 24 + 5) * 3600000);
    expect(beforeDays.phase).toBe('before');
    expect(beforeDays.days).toBe(3);
    expect(beforeDays.hours).toBe(5);
    expect(beforeDays.label).toContain('3 天 5 小时');

    const beforeHours = getNewYear2027Countdown(NEW_YEAR_2027_START_MS - 90 * 60000);
    expect(beforeHours.phase).toBe('before');
    expect(beforeHours.days).toBe(0);
    expect(beforeHours.hours).toBe(1);
    expect(beforeHours.minutes).toBe(30);

    const celebrating = getNewYear2027Countdown(NEW_YEAR_2027_START_MS + 3600000);
    expect(celebrating.phase).toBe('celebrating');
    expect(celebrating.label).toContain('2027 元旦快乐');

    const after = getNewYear2027Countdown(NEW_YEAR_2027_CELEBRATE_END_MS + 60000);
    expect(after.phase).toBe('after');
    expect(after.label).toContain('2027');
  });

  it('never repeats the same blessing index back-to-back and keeps arrays populated', () => {
    expect(CHRISTMAS_BLESSINGS.length).toBeGreaterThanOrEqual(8);
    expect(NEWYEAR_2027_FORTUNES.length).toBeGreaterThanOrEqual(8);
    for (let i = 0; i < 6; i++) {
      expect(pickNextIndex(i, 6, 0)).not.toBe(i);
      expect(pickNextIndex(i, 6, 4)).not.toBe(i);
    }
    expect(pickNextIndex(0, 1)).toBe(0);
  });
});
