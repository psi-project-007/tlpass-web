import { useEffect, useRef } from 'react';

/** TLP-017: a beat every 5 seconds; a gap above 30 seconds means the device slept. */
export const TICK_MS = 5_000;
export const SLEEP_GAP_MS = 30_000;
/**
 * While the tab is hidden the browser slows its timers (Chrome to about one beat a minute
 * after 5 minutes), so a gap only counts as sleep above 2 minutes there.
 */
export const HIDDEN_SLEEP_GAP_MS = 120_000;
/** A tab hidden this long locks; a shorter hide (switching tabs to paste) does not. */
export const HIDDEN_LOCK_MS = 15 * 60_000;

export interface SleepEnv {
  now: () => number;
  hidden: () => boolean;
  setInterval: (fn: () => void, ms: number) => number;
  clearInterval: (id: number) => void;
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number | undefined) => void;
  /** Subscribes to visibilitychange and focus; returns the unsubscribe. */
  listen: (fn: () => void) => () => void;
}

const browser = (): SleepEnv => ({
  now: () => Date.now(),
  hidden: () => document.visibilityState === 'hidden',
  setInterval: (fn, ms) => window.setInterval(fn, ms),
  clearInterval: (id) => window.clearInterval(id),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id),
  listen: (fn) => {
    document.addEventListener('visibilitychange', fn);
    window.addEventListener('focus', fn);
    return () => {
      document.removeEventListener('visibilitychange', fn);
      window.removeEventListener('focus', fn);
    };
  },
});

/**
 * Locks when the device slept or the tab stayed hidden for 15 minutes (TLP-017). The gap is
 * checked on every beat and again when the tab shows or gets focus, since a sleeping or hidden
 * tab may miss beats. Calls `onLock` once and stops. Returns the function that stops it.
 */
export function startSleepLock(onLock: () => void, env: SleepEnv = browser()): () => void {
  let last = env.now();
  let hiddenSince: number | null = env.hidden() ? last : null;
  let hiddenTimer: number | undefined;
  let done = false;

  const fire = () => {
    if (done) return;
    stop();
    onLock();
  };
  const startHiddenTimer = () => {
    env.clearTimeout(hiddenTimer);
    hiddenTimer = env.setTimeout(fire, HIDDEN_LOCK_MS - (env.now() - (hiddenSince ?? env.now())));
  };
  const check = () => {
    const t = env.now();
    const gap = t - last;
    last = t;
    // The gap since the last beat was (partly) hidden if the tab is hidden now or was hidden at
    // that beat: on return the tab is already visible, but its last gap ran on slowed timers.
    const wasHidden = env.hidden() || hiddenSince !== null;
    if (gap > (wasHidden ? HIDDEN_SLEEP_GAP_MS : SLEEP_GAP_MS)) return fire();
    if (env.hidden()) {
      if (hiddenSince === null) {
        hiddenSince = t;
        startHiddenTimer();
      } else if (t - hiddenSince >= HIDDEN_LOCK_MS) {
        fire();
      }
    } else if (hiddenSince !== null) {
      const hiddenFor = t - hiddenSince;
      hiddenSince = null;
      env.clearTimeout(hiddenTimer);
      if (hiddenFor >= HIDDEN_LOCK_MS) fire();
    }
  };

  const interval = env.setInterval(check, TICK_MS);
  const unlisten = env.listen(check);
  if (hiddenSince !== null) startHiddenTimer();

  function stop() {
    done = true;
    env.clearInterval(interval);
    env.clearTimeout(hiddenTimer);
    unlisten();
  }
  return stop;
}

/** Runs the sleep lock while `enabled` (unlocked and the setting on). */
export function useSleepLock(enabled: boolean, onLock: () => void) {
  const lockRef = useRef(onLock);
  lockRef.current = onLock;
  useEffect(() => (enabled ? startSleepLock(() => lockRef.current()) : undefined), [enabled]);
}
