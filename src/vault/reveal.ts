import { useCallback, useEffect, useRef, useState } from 'react';

/** A revealed password hides again after this long (TLP-026). */
export const REVEAL_MS = 30_000;

/**
 * Reveal state for one entry's password. Revealing starts a 30-second timer; clicking again,
 * the timer, or a different entry (a new `entryId`) hides it. The password is rendered only
 * while revealed, so hiding takes it out of the page.
 */
export function useReveal(entryId: string | null): [boolean, () => void] {
  const [revealed, setRevealed] = useState(false);
  const timer = useRef<number | undefined>(undefined);

  const hide = useCallback(() => {
    window.clearTimeout(timer.current);
    setRevealed(false);
  }, []);

  useEffect(() => hide, [entryId, hide]);

  const toggle = useCallback(() => {
    if (revealed) return hide();
    setRevealed(true);
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setRevealed(false), REVEAL_MS);
  }, [revealed, hide]);

  return [revealed, toggle];
}
