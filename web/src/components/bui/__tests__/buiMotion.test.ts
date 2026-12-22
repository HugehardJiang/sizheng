import { describe, expect, it } from 'vitest';
import {
  computeLiquidLean,
  computeOtpMetrics,
  resolveRovingTabIndex,
  sanitizeOtpValue,
} from '../index';

describe('BUI motion helpers', () => {
  it('resolves roving keyboard tab indices with wrap-around', () => {
    expect(resolveRovingTabIndex('ArrowRight', 0, 3)).toBe(1);
    expect(resolveRovingTabIndex('ArrowRight', 2, 3)).toBe(0);
    expect(resolveRovingTabIndex('ArrowLeft', 0, 3)).toBe(2);
    expect(resolveRovingTabIndex('Home', 2, 4)).toBe(0);
    expect(resolveRovingTabIndex('End', 0, 4)).toBe(3);
    expect(resolveRovingTabIndex('Enter', 1, 3)).toBeNull();
    expect(resolveRovingTabIndex('ArrowRight', 0, 0)).toBeNull();
  });

  it('computes bounded liquid pill lean toward pointer', () => {
    // Near pill center -> no lean
    expect(computeLiquidLean(100, 50, 150)).toEqual({ leanLeft: 0, leanRight: 0 });
    // Far right -> leans right, clamped to maxLean
    const right = computeLiquidLean(400, 50, 150, 10);
    expect(right.leanLeft).toBe(0);
    expect(right.leanRight).toBeGreaterThan(0);
    expect(right.leanRight).toBeLessThanOrEqual(10);
    // Far left -> leans left, clamped to maxLean
    const left = computeLiquidLean(-50, 50, 150, 10);
    expect(left.leanRight).toBe(0);
    expect(left.leanLeft).toBeGreaterThan(0);
    expect(left.leanLeft).toBeLessThanOrEqual(10);
  });

  it('sanitizes 6-digit numeric and 8-char alphanumeric OTP inputs', () => {
    expect(sanitizeOtpValue('12a-34 5678', 'numeric', 6)).toBe('123456');
    expect(sanitizeOtpValue('2006 1228 extra', 'alphanumeric', 8)).toBe('20061228');
    expect(sanitizeOtpValue('ab cd', 'alphanumeric', 8)).toBe('abcd');
  });

  it('keeps 6-slot and 8-slot OTP cell metrics fitting within 360px mobile tray', () => {
    const mobileInnerW = 300;
    const m6 = computeOtpMetrics(mobileInnerW, 6);
    expect(6 * m6.cellW + 5 * m6.gap).toBeLessThanOrEqual(mobileInnerW);
    expect(m6.cellH).toBe(44);

    const m8 = computeOtpMetrics(mobileInnerW, 8);
    expect(8 * m8.cellW + 7 * m8.gap).toBeLessThanOrEqual(mobileInnerW);
    expect(m8.cellW).toBeGreaterThanOrEqual(24);
  });
});
