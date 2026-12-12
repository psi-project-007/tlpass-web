import { useCallback, useEffect, useRef, useState } from 'react';
import { CHANNEL, type SessionMessage } from '../auth/session';

/** The auto-lock periods the portal offers (TLP-015). The API refuses any other. */
export const AUTO_LOCK_CHOICES = [1, 5, 15, 30, 60] as const;
export const DEFAULT_AUTO_LOCK_MINUTES = 5;
/** The warning shows this long before the lock. */
export const WARNING_MS = 30_000;
/** Activity is counted, and told to the other tabs, at most once per this period. */
export const ACTIVITY_THROTTLE_MS = 5_000;

const ACTIVITY_EVENTS = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'scroll', 'touchstart'] as const;

export type IdleState = { kind: 'active' } | { kind: 'warning'; seconds: number } | { kind: 'lock' };

/**
 * Idle time from timestamps, not from one long setTimeout, because timers pause in background
 * tabs: whenever it is asked, it compares the clock with the last activity (TLP-015).
 */
export class IdleTracker {
  private last: number;
  private lastCounted = -Infinity;

  constructor(
    private limitMs: number,
    private readonly now: () => number = Date.now,
    /** Called for each activity that is counted here, to tell the other tabs. */
    private readonly announce: () => void = () => undefined,
  ) {
    this.last = now();
  }

  setLimit(limitMs: number) {
    this.limitMs = limitMs;
  }

  /** Activity in this tab, counted at most once per ACTIVITY_THROTTLE_MS. */
  activity() {
    const t = this.now();
    if (t - this.lastCounted < ACTIVITY_THROTTLE_MS) return;
    this.lastCounted = t;
    this.last = t;
    this.announce();
  }

  /** "Stay unlocked": always counted, and told to the other tabs. */
  stay() {
    this.lastCounted = -Infinity;
    this.activity();
  }

  /** Activity in another tab. Not told again, so tabs never echo each other. */
  activityElsewhere() {
    this.last = Math.max(this.last, this.now());
  }

  state(): IdleState {
    const left = this.limitMs - (this.now() - this.last);
    if (left <= 0) return { kind: 'lock' };
    if (left <= WARNING_MS) return { kind: 'warning', seconds: Math.ceil(left / 1000) };
    return { kind: 'active' };
  }
}

/**
 * Locks after `minutes` without activity in any TLPass tab, with a warning 30 seconds before
 * (TLP-015). Returns the seconds left while the warning shows (else null) and `stay`, which
 * the warning's "Stay unlocked" button calls.
 */
export function useIdleLock(enabled: boolean, minutes: number, onLock: () => void) {
  const [warning, setWarning] = useState<number | null>(null);
  const tracker = useRef<IdleTracker | null>(null);
  const lockRef = useRef(onLock);
  lockRef.current = onLock;

  useEffect(() => {
    if (!enabled) {
      tracker.current = null;
      setWarning(null);
      return;
    }
    const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL);
    const idle = new IdleTracker(minutes * 60_000, Date.now, () =>
      channel?.postMessage({ type: 'activity' } satisfies SessionMessage),
    );
    tracker.current = idle;

    const check = () => {
      const state = idle.state();
      if (state.kind === 'lock') {
        setWarning(null);
        lockRef.current();
      } else {
        setWarning(state.kind === 'warning' ? state.seconds : null);
      }
    };
    // Checked at once, so a key press or click hides the warning without waiting for the next tick.
    const onActivity = () => {
      idle.activity();
      check();
    };
    if (channel) {
      channel.onmessage = (event: MessageEvent<SessionMessage>) => {
        if (event.data?.type === 'activity') {
          idle.activityElsewhere();
          check();
        }
      };
    }
    ACTIVITY_EVENTS.forEach((e) => window.addEventListener(e, onActivity, { passive: true, capture: true }));
    // A tab coming back from the background checks at once, in case its timers were paused.
    document.addEventListener('visibilitychange', check);
    const timer = window.setInterval(check, 1000);
    return () => {
      ACTIVITY_EVENTS.forEach((e) => window.removeEventListener(e, onActivity, { capture: true }));
      document.removeEventListener('visibilitychange', check);
      window.clearInterval(timer);
      channel?.close();
      tracker.current = null;
    };
  }, [enabled, minutes]);

  const stay = useCallback(() => {
    tracker.current?.stay();
    setWarning(null);
  }, []);

  return { warning, stay };
}
