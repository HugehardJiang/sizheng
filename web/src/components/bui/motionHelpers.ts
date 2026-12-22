export interface OtpCellMetrics {
  cellW: number;
  cellH: number;
  gap: number;
}

const MAX_LEAN_PX = 10;

/** Pure roving keyboard index helper for tablists. */
export function resolveRovingTabIndex(
  key: string,
  currentIndex: number,
  count: number,
): number | null {
  if (count <= 0) return null;
  if (key === 'ArrowRight' || key === 'ArrowDown') return (currentIndex + 1) % count;
  if (key === 'ArrowLeft' || key === 'ArrowUp') return (currentIndex - 1 + count) % count;
  if (key === 'Home') return 0;
  if (key === 'End') return count - 1;
  return null;
}

/** Computes bounded liquid pill lean toward pointer. */
export function computeLiquidLean(
  pointerX: number,
  pillLeft: number,
  pillRight: number,
  maxLean = MAX_LEAN_PX,
): { leanLeft: number; leanRight: number } {
  const center = (pillLeft + pillRight) / 2;
  const half = Math.max(12, (pillRight - pillLeft) / 2);
  const delta = pointerX - center;
  if (Math.abs(delta) <= half * 0.45) {
    return { leanLeft: 0, leanRight: 0 };
  }
  const ratio = Math.min(1, (Math.abs(delta) - half * 0.45) / 140);
  const amount = Number((ratio * maxLean).toFixed(2));
  return delta > 0 ? { leanLeft: 0, leanRight: amount } : { leanLeft: amount, leanRight: 0 };
}

/** Sanitizes raw OTP input based on mode. */
export function sanitizeOtpValue(
  raw: string,
  mode: 'numeric' | 'alphanumeric',
  maxLength: number,
): string {
  const cleaned = mode === 'numeric' ? raw.replace(/\D/g, '') : raw.replace(/\s+/g, '');
  return cleaned.slice(0, maxLength);
}

/** Responsive cell sizing so 6-cell and 8-cell trays fit comfortably on 360px mobile & modals. */
export function computeOtpMetrics(trayInnerWidth: number, length: number): OtpCellMetrics {
  const safeW = Math.max(200, trayInnerWidth);
  const gap = length > 6 ? (safeW < 300 ? 3.5 : 4.5) : 5;
  const maxCellW = length > 6 ? 38 : 42;
  const minCellW = length > 6 ? 24 : 32;
  const totalGap = Math.max(0, length - 1) * gap;
  const rawW = Math.floor((safeW - totalGap) / Math.max(1, length));
  const cellW = Math.min(maxCellW, Math.max(minCellW, rawW));
  const cellH = length > 6 ? (cellW <= 29 ? 40 : 42) : 44;
  return { cellW, cellH, gap };
}
