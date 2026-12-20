import { describe, expect, it, vi } from 'vitest';
import { HIDDEN_LOCK_MS, TICK_MS, startSleepLock, type SleepEnv } from './sleepLock';

// TPASS-172: the sleep and hidden-tab detector (TLP-017), on a fake clock.

function fakeEnv() {
  let now = 1_000_000;
  let hidden = false;
  let nextId = 1;
  const intervals = new Map<number, { fn: () => void; ms: number; next: number }>();
  const timeouts = new Map<number, { fn: () => void; at: number }>();
  const listeners = new Set<() => void>();
  const env: SleepEnv = {
    now: () => now,
    hidden: () => hidden,
    setInterval: (fn, ms) => (intervals.set(nextId, { fn, ms, next: now + ms }), nextId++),
    clearInterval: (id) => void intervals.delete(id),
    setTimeout: (fn, ms) => (timeouts.set(nextId, { fn, at: now + ms }), nextId++),
    clearTimeout: (id) => void (id !== undefined && timeouts.delete(id)),
    listen: (fn) => (listeners.add(fn), () => void listeners.delete(fn)),
  };
  return {
    env,
    /** Time passes with timers running (awake). */
    run(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = [...intervals.values()].map((i) => i.next).concat([...timeouts.values()].map((t) => t.at)).filter((t) => t <= end);
        if (!due.length) break;
        now = Math.min(...due);
        for (const [id, t] of [...timeouts]) if (t.at <= now) (timeouts.delete(id), t.fn());
        for (const i of [...intervals.values()]) if (i.next <= now) (i.next += i.ms, i.fn());
      }
      now = end;
    },
    /** Time passes with no timer running (asleep), then the page wakes. */
    sleep(ms: number) {
      now += ms;
      for (const i of intervals.values()) i.next = now + 0;
    },
    setHidden(h: boolean) {
      hidden = h;
      listeners.forEach((fn) => fn());
    },
  };
}

describe('startSleepLock', () => {
  it('locks after a gap above 30 seconds (AC1)', () => {
    const f = fakeEnv();
    const onLock = vi.fn();
    startSleepLock(onLock, f.env);
    f.run(60_000);
    expect(onLock).not.toHaveBeenCalled();
    f.sleep(31_000);
    f.run(TICK_MS);
    expect(onLock).toHaveBeenCalledOnce();
  });

  it('does not lock for a gap of 30 seconds or less', () => {
    const f = fakeEnv();
    const onLock = vi.fn();
    startSleepLock(onLock, f.env);
    f.sleep(25_000);
    f.run(TICK_MS);
    expect(onLock).not.toHaveBeenCalled();
  });

  it('checks again when the tab shows, before the next beat', () => {
    const f = fakeEnv();
    const onLock = vi.fn();
    startSleepLock(onLock, f.env);
    f.sleep(40_000);
    f.setHidden(false);
    expect(onLock).toHaveBeenCalledOnce();
  });

  it('does not lock a tab hidden for 3 minutes, even with slowed timers (AC2)', () => {
    const f = fakeEnv();
    const onLock = vi.fn();
    startSleepLock(onLock, f.env);
    f.setHidden(true);
    for (let i = 0; i < 3; i++) {
      f.sleep(60_000); // Chrome runs a hidden tab's timers about once a minute.
      f.run(1);
    }
    f.setHidden(false);
    f.run(30_000);
    expect(onLock).not.toHaveBeenCalled();
  });

  it('does not lock on return 40 seconds after a slowed hidden beat', () => {
    const f = fakeEnv();
    const onLock = vi.fn();
    startSleepLock(onLock, f.env);
    f.setHidden(true);
    for (let i = 0; i < 6; i++) {
      f.sleep(60_000);
      f.run(1);
    }
    f.sleep(40_000);
    f.setHidden(false);
    f.run(30_000);
    expect(onLock).not.toHaveBeenCalled();
  });

  it('still locks when a hidden tab slept longer than 2 minutes and then shows', () => {
    const f = fakeEnv();
    const onLock = vi.fn();
    startSleepLock(onLock, f.env);
    f.setHidden(true);
    f.run(TICK_MS);
    f.sleep(121_000);
    f.setHidden(false);
    expect(onLock).toHaveBeenCalledOnce();
  });

  it('locks a tab hidden for 15 minutes, by its timer or when it shows (AC3)', () => {
    const f = fakeEnv();
    const onLock = vi.fn();
    startSleepLock(onLock, f.env);
    f.setHidden(true);
    f.run(HIDDEN_LOCK_MS - 1_000);
    expect(onLock).not.toHaveBeenCalled();
    f.run(1_000);
    expect(onLock).toHaveBeenCalledOnce();

    const g = fakeEnv();
    const second = vi.fn();
    startSleepLock(second, g.env);
    g.setHidden(true);
    for (let i = 0; i < 15; i++) {
      g.sleep(60_000);
      g.run(1);
    }
    g.setHidden(false);
    expect(second).toHaveBeenCalledOnce();
  });

  it('calls onLock once and stops', () => {
    const f = fakeEnv();
    const onLock = vi.fn();
    startSleepLock(onLock, f.env);
    f.sleep(40_000);
    f.run(TICK_MS * 3);
    f.setHidden(true);
    f.run(HIDDEN_LOCK_MS);
    expect(onLock).toHaveBeenCalledOnce();
  });

  it('stops when the returned function is called', () => {
    const f = fakeEnv();
    const onLock = vi.fn();
    const stop = startSleepLock(onLock, f.env);
    stop();
    f.sleep(60_000);
    f.run(TICK_MS);
    f.setHidden(false);
    expect(onLock).not.toHaveBeenCalled();
  });
});
