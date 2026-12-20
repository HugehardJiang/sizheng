import type React from 'react';
import { useRef } from 'react';

interface SwipeNavigationOptions {
  canGoPrev: boolean;
  canGoNext: boolean;
  onPrev: () => void;
  onNext: () => void;
  thresholdPx?: number;
}

export function useSwipeNavigation({
  canGoPrev,
  canGoNext,
  onPrev,
  onNext,
  thresholdPx = 60,
}: SwipeNavigationOptions) {
  const touchStartRef = useRef<{ x: number; y: number } | null>(null);

  const onTouchStart = (e: React.TouchEvent) => {
    if (e.touches.length !== 1) return;
    touchStartRef.current = { x: e.touches[0].clientX, y: e.touches[0].clientY };
  };

  const onTouchEnd = (e: React.TouchEvent) => {
    if (!touchStartRef.current || e.changedTouches.length !== 1) return;
    const dx = e.changedTouches[0].clientX - touchStartRef.current.x;
    const dy = e.changedTouches[0].clientY - touchStartRef.current.y;
    touchStartRef.current = null;
    if (Math.abs(dx) > thresholdPx && Math.abs(dx) > Math.abs(dy) * 1.5) {
      if (dx < 0 && canGoNext) onNext();
      else if (dx > 0 && canGoPrev) onPrev();
    }
  };

  return { onTouchStart, onTouchEnd };
}
