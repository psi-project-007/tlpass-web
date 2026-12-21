// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Entry } from '../lib/entries';
import { cursorAfterLoad, mergeChanges, mergeFullRead, replaceIfNewer, startPolling, SYNC_INTERVAL_MS, syncOnce } from './sync';

// TPASS-213. Fake data only.
const entry = (id: string, version: number, updatedAt: string, over: Partial<Entry> = {}): Entry => ({
  id, version, updatedAt, lastChangedAt: updatedAt, name: `Fake ${id}`, url: '', username: '', password: 'p', notes: '', category: 'Other', ...over,
});

describe('mergeChanges', () => {
  it('adds new entries, replaces older versions, keeps newer local ones and moves Trash changes', () => {
    const list = [entry('a', 1, '2026-12-09T10:00:00Z'), entry('b', 3, '2026-12-09T10:00:00Z'), entry('c', 1, '2026-12-09T10:00:00Z')];
    const out = mergeChanges(list, [
      entry('a', 2, '2026-12-09T10:01:00Z', { name: 'Fake a edited' }),
      entry('b', 2, '2026-12-09T09:59:00Z', { name: 'stale' }),
      entry('c', 2, '2026-12-09T10:02:00Z', { deletedAt: '2026-12-09T10:02:00Z' }),
      entry('d', 1, '2026-12-09T10:03:00Z'),
    ]);
    const byId = Object.fromEntries(out.map((e) => [e.id, e]));
    expect(byId.a.name).toBe('Fake a edited');
    expect(byId.b.version).toBe(3);
    expect(byId.c.deletedAt).toBe('2026-12-09T10:02:00Z');
    expect(byId.d).toBeTruthy();
  });

  it('drops entries deleted for good on another device, whatever their version (web #40 review)', () => {
    const list = [entry('a', 1, '2026-12-09T10:00:00Z', { deletedAt: '2026-12-09T10:00:00Z' }), entry('b', 7, '2026-12-09T10:00:00Z')];
    const out = mergeChanges(list, [entry('c', 1, '2026-12-09T10:03:00Z')], ['a', 'b', 'not-here']);
    expect(out.map((e) => e.id)).toEqual(['c']);
  });

  it('a late save answer does not bring back an entry deleted for good meanwhile (web #40 review)', () => {
    const deleted = new Map([['a', Infinity]]);
    // The poll removed it; then the save's answer arrives.
    const afterPoll = mergeChanges([entry('a', 1, '2026-12-09T10:00:00Z')], [], ['a'], deleted);
    expect(afterPoll).toEqual([]);
    const out = mergeChanges(afterPoll, [entry('a', 2, '2026-12-09T10:01:00Z')], [], deleted);
    expect(out).toEqual([]);
  });

  it('a newer version of an entry emptied from Trash here is live and comes back (web #40 review)', () => {
    // Emptied from Trash at version 1; another device restored it first (version 2).
    const deleted = new Map([['a', 1]]);
    expect(mergeChanges([], [entry('a', 1, '2026-12-09T10:00:00Z')], [], deleted)).toEqual([]);
    const out = mergeChanges([], [entry('a', 2, '2026-12-09T10:01:00Z')], [], deleted);
    expect(out.map((e) => [e.id, e.version])).toEqual([['a', 2]]);
  });

  it('returns the same list when nothing changed', () => {
    const list = [entry('a', 1, '2026-12-09T10:00:00Z')];
    expect(mergeChanges(list, [])).toBe(list);
  });
});

describe('answers to this tab\'s own changes (web #40 review)', () => {
  it('a late save answer does not undo a newer version a poll merged meanwhile', () => {
    // This tab saved version 2; another device saved version 3, and a poll merged it first.
    const polled = [entry('a', 3, '2026-12-09T10:02:00Z', { name: 'Fake a from the other device' })];
    const out = mergeChanges(polled, [entry('a', 2, '2026-12-09T10:01:00Z', { name: 'Fake a saved here' })]);
    expect(out[0].name).toBe('Fake a from the other device');
    expect(mergeChanges([entry('a', 1, '2026-12-09T10:00:00Z')], [entry('a', 2, '2026-12-09T10:01:00Z')])[0].version).toBe(2);
  });

  it('a late Trash or restore answer replaces only an older or equal version and adds nothing', () => {
    const list = [entry('a', 4, '2026-12-09T10:02:00Z'), entry('b', 1, '2026-12-09T10:00:00Z')];
    const late = replaceIfNewer(list, entry('a', 3, '2026-12-09T10:01:00Z', { deletedAt: '2026-12-09T10:01:00Z' }));
    expect(late[0].deletedAt).toBeUndefined();
    const fresh = replaceIfNewer(list, entry('b', 2, '2026-12-09T10:03:00Z', { deletedAt: '2026-12-09T10:03:00Z' }));
    expect(fresh[1].deletedAt).toBe('2026-12-09T10:03:00Z');
    expect(replaceIfNewer(list, entry('gone', 9, '2026-12-09T10:03:00Z')).map((e) => e.id)).toEqual(['a', 'b']);
  });
});

describe('mergeFullRead (web #40 review: a late full read)', () => {
  const t = '2026-12-09T10:00:00Z';
  it('keeps a newer version a poll merged while the read was on its way', () => {
    const before = [entry('a', 1, t)];
    const now = [entry('a', 2, '2026-12-09T10:01:00Z', { name: 'Fake a v2' })];
    const out = mergeFullRead(before, now, [entry('a', 1, t)]);
    expect(out.map((e) => [e.id, e.version])).toEqual([['a', 2]]);
  });

  it('keeps an entry a poll or save added meanwhile, and drops one the read no longer has', () => {
    const before = [entry('a', 1, t), entry('old', 1, t)];
    const now = [entry('a', 1, t), entry('old', 1, t), entry('new', 1, '2026-12-09T10:01:00Z')];
    const out = mergeFullRead(before, now, [entry('a', 1, t)]);
    expect(out.map((e) => e.id).sort()).toEqual(['a', 'new']);
  });

  it('does not bring back an entry deleted for good meanwhile', () => {
    const before = [entry('a', 1, t), entry('b', 2, t)];
    const now = [entry('b', 2, t)];
    const out = mergeFullRead(before, now, [entry('a', 1, t), entry('b', 2, t)], new Map([['a', Infinity]]));
    expect(out.map((e) => e.id)).toEqual(['b']);
  });

  it('follows the read where nothing changed meanwhile', () => {
    const before = [entry('a', 3, t)];
    const out = mergeFullRead(before, before, [entry('a', 4, '2026-12-09T10:01:00Z'), entry('b', 1, t)]);
    expect(out.map((e) => [e.id, e.version])).toEqual([['a', 4], ['b', 1]]);
  });
});

describe('cursorAfterLoad', () => {
  it('starts 5 seconds (the API settle window) before the newest loaded change, in either time layout', () => {
    expect(cursorAfterLoad([{ updatedAt: '2026-12-09T10:00:00Z' }, { updatedAt: '2026-12-09T10:00:05.300000Z' }])).toBe('2026-12-09T10:00:00.300Z');
    expect(cursorAfterLoad([{ updatedAt: '2026-12-09T10:00:05Z' }])).toBe('2026-12-09T10:00:00.000Z');
  });

  it('starts an empty vault at the epoch, so its polls use the same since path', () => {
    expect(cursorAfterLoad([])).toBe('1970-01-01T00:00:00.000Z');
  });
});

describe('startPolling', () => {
  let visibility: DocumentVisibilityState = 'visible';
  const setVisibility = (v: DocumentVisibilityState) => {
    visibility = v;
    document.dispatchEvent(new Event('visibilitychange'));
  };
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => visibility });
  afterEach(() => {
    vi.useRealTimers();
    visibility = 'visible';
  });

  it('polls every 60 seconds only while visible, at once when visible again, and never after stop', async () => {
    vi.useFakeTimers();
    const poll = vi.fn(async () => undefined);
    const stop = startPolling(poll);
    await vi.advanceTimersByTimeAsync(SYNC_INTERVAL_MS - 1);
    expect(poll).toHaveBeenCalledTimes(0);
    await vi.advanceTimersByTimeAsync(1);
    expect(poll).toHaveBeenCalledTimes(1);

    setVisibility('hidden');
    await vi.advanceTimersByTimeAsync(3 * SYNC_INTERVAL_MS);
    expect(poll).toHaveBeenCalledTimes(1);

    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(poll).toHaveBeenCalledTimes(2);

    stop();
    await vi.advanceTimersByTimeAsync(3 * SYNC_INTERVAL_MS);
    setVisibility('hidden');
    setVisibility('visible');
    expect(poll).toHaveBeenCalledTimes(2);
  });

  it('does not overlap polls and keeps going after a failed one', async () => {
    vi.useFakeTimers();
    let release!: () => void;
    const poll = vi
      .fn<() => Promise<void>>()
      .mockImplementationOnce(() => new Promise<void>((r) => (release = r)))
      .mockRejectedValueOnce(new Error('offline'))
      .mockResolvedValue(undefined);
    const stop = startPolling(poll, 1000);
    await vi.advanceTimersByTimeAsync(3000);
    expect(poll).toHaveBeenCalledTimes(1);
    release();
    await vi.advanceTimersByTimeAsync(2000);
    expect(poll).toHaveBeenCalledTimes(3);
    stop();
  });

  // Codex (web #40): a poll part way through its pages is told to stop when polling stops (lock)
  // or the page is hidden, so it asks for no further page.
  async function pagedPoll() {
    const requests: string[] = [];
    let release!: () => void;
    const poll = vi.fn(async (signal: AbortSignal) => {
      for (let page = 0; ; page++) {
        signal.throwIfAborted();
        requests.push(`page ${page}`);
        await new Promise<void>((r) => (release = r)); // the page is on its way
      }
    });
    return { poll, requests, release: () => release() };
  }

  it.each([
    ['the vault locks (polling stops)', (stop: () => void) => stop()],
    ['the page is hidden', () => setVisibility('hidden')],
  ])('asks for no further page once %s', async (_, end) => {
    vi.useFakeTimers();
    const p = await pagedPoll();
    const stop = startPolling(p.poll, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    expect(p.requests).toEqual(['page 0']);
    end(stop);
    p.release();
    await vi.advanceTimersByTimeAsync(0);
    expect(p.requests).toEqual(['page 0']);
    stop();
  });

  it('polls again from the start once visible after an aborted poll', async () => {
    vi.useFakeTimers();
    const p = await pagedPoll();
    const stop = startPolling(p.poll, 1000);
    await vi.advanceTimersByTimeAsync(1000);
    setVisibility('hidden');
    p.release();
    await vi.advanceTimersByTimeAsync(5000);
    expect(p.poll).toHaveBeenCalledTimes(1);
    setVisibility('visible');
    await vi.advanceTimersByTimeAsync(0);
    expect(p.poll).toHaveBeenCalledTimes(2);
    expect(p.requests).toEqual(['page 0', 'page 0']);
    stop();
  });
});

// Codex (web #40): an abandoned poll never moves the cursor past changes the vault did not apply.
describe('syncOnce', () => {
  const C0 = '2026-12-20T10:00:00.000000Z';
  const C1 = '2026-12-20T10:05:00.000000Z';

  it('a poll hidden or locked during its last page applies nothing and keeps the cursor', async () => {
    const cursor = { current: C0 };
    const stop = new AbortController();
    let answer!: (v: { items: string[]; cursor: string }) => void;
    const apply = vi.fn(async () => true);
    const poll = syncOnce<string>(cursor, () => new Promise((r) => (answer = r)), apply, stop.signal);
    stop.abort(); // the tab is hidden (or the vault locks) while the last page is on its way
    answer({ items: ['changed row'], cursor: C1 });
    await poll;
    expect(apply).not.toHaveBeenCalled();
    expect(cursor.current).toBe(C0);

    // The next poll asks from C0 again and gets the row.
    const since: string[] = [];
    await syncOnce(cursor, async (s) => (since.push(s), { items: ['changed row'], cursor: C1 }), apply, new AbortController().signal);
    expect(since).toEqual([C0]);
    expect(apply).toHaveBeenCalledWith(['changed row']);
    expect(cursor.current).toBe(C1);
  });

  it('keeps the cursor when the changes could not be merged (the vault locked meanwhile)', async () => {
    const cursor = { current: C0 };
    await syncOnce(cursor, async () => ({ items: ['changed row'], cursor: C1 }), async () => false);
    expect(cursor.current).toBe(C0);
  });

  it('leaves a cursor that a full load set meanwhile', async () => {
    const cursor = { current: C0 };
    const reloaded = '2026-12-20T10:09:00.000000Z';
    await syncOnce(cursor, async () => ({ items: [], cursor: C1 }), async () => ((cursor.current = reloaded), true));
    expect(cursor.current).toBe(reloaded);
  });
});
