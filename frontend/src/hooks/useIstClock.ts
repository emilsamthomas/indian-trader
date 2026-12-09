import { useEffect, useState } from 'react';
import { getCurrentIstParts } from '../utils/format';

/**
 * Ticking 1-second IST clock (pauses ticks when tab is hidden).
 */
export function useIstClock(active = true): {
  nowMs: number;
  date: string;
  hhmm: string;
  hhmmss: string;
} {
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  useEffect(() => {
    if (!active) return undefined;
    const id = window.setInterval(() => {
      setNowMs(Date.now());
    }, 1000);
    return () => window.clearInterval(id);
  }, [active]);

  const parts = getCurrentIstParts(nowMs);
  return {
    nowMs,
    date: parts.date,
    hhmm: parts.hhmm,
    hhmmss: parts.hhmmss,
  };
}
