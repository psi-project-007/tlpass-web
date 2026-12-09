import { useEffect, useRef, useState } from 'react';

const ACTIVITY = ['mousemove', 'mousedown', 'keydown', 'scroll', 'touchstart'] as const;
const WARNING_MS = 30_000;

/**
 * Locks after `minutes` without activity, with a warning 30 seconds before (TLP-015).
 * Returns the seconds left while the warning shows, or null.
 */
export function useIdleLock(enabled: boolean, minutes: number, onLock: () => void) {
  const [warning, setWarning] = useState<number | null>(null);
  const last = useRef(Date.now());
  const lockRef = useRef(onLock);
  lockRef.current = onLock;

  useEffect(() => {
    if (!enabled) {
      setWarning(null);
      return;
    }
    last.current = Date.now();
    const limit = minutes * 60_000;
    const bump = () => {
      last.current = Date.now();
    };
    ACTIVITY.forEach((e) => window.addEventListener(e, bump, { passive: true }));
    const timer = window.setInterval(() => {
      const left = limit - (Date.now() - last.current);
      if (left <= 0) {
        setWarning(null);
        lockRef.current();
      } else {
        setWarning(left <= WARNING_MS ? Math.ceil(left / 1000) : null);
      }
    }, 1000);
    return () => {
      ACTIVITY.forEach((e) => window.removeEventListener(e, bump));
      window.clearInterval(timer);
    };
  }, [enabled, minutes]);

  return warning;
}
