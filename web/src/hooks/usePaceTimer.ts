import { useEffect, useState } from 'react';

interface TimerTick {
  key: string | null;
  seconds: number;
}

/**
 * Counts elapsed seconds for the given active key (e.g. current ungraded question ID).
 * Automatically displays 0 immediately when activeKey changes without synchronous setState in effects.
 */
export function usePaceTimer(activeKey: string | null): number {
  const [tick, setTick] = useState<TimerTick>({ key: activeKey, seconds: 0 });

  useEffect(() => {
    if (!activeKey) return;
    const id = window.setInterval(() => {
      setTick((prev) => ({
        key: activeKey,
        seconds: prev.key === activeKey ? prev.seconds + 1 : 1,
      }));
    }, 1000);
    return () => window.clearInterval(id);
  }, [activeKey]);

  if (!activeKey) return 0;
  return tick.key === activeKey ? tick.seconds : 0;
}
