import { describe, expect, it, vi } from 'vitest';
import { ACTIVITY_THROTTLE_MS, IdleTracker, WARNING_MS } from './idleLock';

// TPASS-167: idle time, the 30-second warning and activity shared between tabs.
const MIN = 60_000;

function tracker(limitMs = 5 * MIN) {
  let t = 1_000_000;
  const announce = vi.fn();
  const idle = new IdleTracker(limitMs, () => t, announce);
  return { idle, announce, advance: (ms: number) => (t += ms) };
}

describe('IdleTracker', () => {
  it('stays active until 30 seconds before the limit, then warns with the seconds left', () => {
    const { idle, advance } = tracker();
    advance(5 * MIN - WARNING_MS - 1);
    expect(idle.state()).toEqual({ kind: 'active' });
    advance(1);
    expect(idle.state()).toEqual({ kind: 'warning', seconds: 30 });
    advance(20_500);
    expect(idle.state()).toEqual({ kind: 'warning', seconds: 10 });
  });

  it('locks once the limit has passed, even if nothing was checked meanwhile (background tab)', () => {
    const { idle, advance } = tracker();
    advance(5 * MIN);
    expect(idle.state()).toEqual({ kind: 'lock' });
    advance(60 * MIN);
    expect(idle.state()).toEqual({ kind: 'lock' });
  });

  it('activity resets the timer and is announced at most once per 5 seconds', () => {
    const { idle, announce, advance } = tracker();
    advance(4 * MIN);
    idle.activity();
    expect(announce).toHaveBeenCalledTimes(1);
    advance(ACTIVITY_THROTTLE_MS - 1);
    idle.activity();
    expect(announce).toHaveBeenCalledTimes(1);
    advance(1);
    idle.activity();
    expect(announce).toHaveBeenCalledTimes(2);
    advance(5 * MIN - WARNING_MS - 1);
    expect(idle.state()).toEqual({ kind: 'active' });
  });

  it('activity in another tab resets the timer without being announced again', () => {
    const { idle, announce, advance } = tracker();
    advance(4 * MIN + 45_000);
    expect(idle.state().kind).toBe('warning');
    idle.activityElsewhere();
    expect(idle.state()).toEqual({ kind: 'active' });
    expect(announce).not.toHaveBeenCalled();
  });

  it('"Stay unlocked" always counts, even right after other activity', () => {
    const { idle, announce, advance } = tracker();
    idle.activity();
    advance(4 * MIN + 31_000);
    idle.activity(); // counted: more than 5 s since the last one
    advance(4 * MIN + 31_000);
    expect(idle.state().kind).toBe('warning');
    advance(1_000);
    idle.stay();
    expect(idle.state()).toEqual({ kind: 'active' });
    expect(announce).toHaveBeenCalledTimes(3);
  });

  it('a new limit applies to the current idle time', () => {
    const { idle, advance } = tracker(15 * MIN);
    advance(2 * MIN);
    expect(idle.state()).toEqual({ kind: 'active' });
    idle.setLimit(1 * MIN);
    expect(idle.state()).toEqual({ kind: 'lock' });
  });
});
