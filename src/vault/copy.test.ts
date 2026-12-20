import { afterEach, describe, expect, it, vi } from 'vitest';
import { CLIPBOARD_CLEAR_MS, createCopier, type ClipboardEnv } from './copy';

// TPASS-194: copy with a 30-second clipboard clear. Fake values only.

afterEach(() => vi.useRealTimers());

function fakeEnv(over: Partial<ClipboardEnv> = {}) {
  let clipboard = '';
  let focused = true;
  const env: ClipboardEnv = {
    writeText: vi.fn(async (t: string) => void (clipboard = t)),
    readText: vi.fn(async () => clipboard),
    hasFocus: () => focused,
    setTimeout: (fn, ms) => setTimeout(fn, ms) as unknown as number,
    clearTimeout: (id) => clearTimeout(id),
    digest: async (t: string) => `fp:${t.length}:${[...t].reduce((h, c) => (h * 31 + c.charCodeAt(0)) >>> 0, 7)}`,
    ...over,
  };
  return {
    env,
    copier: createCopier(() => env),
    clipboard: () => clipboard,
    setClipboard: (t: string) => void (clipboard = t),
    blur: () => void (focused = false),
  };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

describe('createCopier', () => {
  it('copies with navigator-style writeText and clears a password after 30 seconds', async () => {
    vi.useFakeTimers();
    const f = fakeEnv();
    await f.copier.copy('Fake-Pass-1', true);
    expect(f.clipboard()).toBe('Fake-Pass-1');
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS - 1);
    await settle();
    expect(f.clipboard()).toBe('Fake-Pass-1');
    vi.advanceTimersByTime(1);
    await settle();
    expect(f.clipboard()).toBe('');
    expect(CLIPBOARD_CLEAR_MS).toBe(30_000);
  });

  it('leaves the clipboard alone when it no longer holds that password', async () => {
    vi.useFakeTimers();
    const f = fakeEnv();
    await f.copier.copy('Fake-Pass-1', true);
    f.setClipboard('something the user copied later');
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    await settle();
    expect(f.clipboard()).toBe('something the user copied later');
  });

  it('does not clear without focus', async () => {
    vi.useFakeTimers();
    const f = fakeEnv();
    await f.copier.copy('Fake-Pass-1', true);
    f.blur();
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    await settle();
    expect(f.clipboard()).toBe('Fake-Pass-1');
  });

  it.each([
    ['reading is denied', { readText: () => Promise.reject(new Error('denied')) }],
    ['reading is not supported', { readText: undefined }],
  ] as const)('keeps text copied elsewhere when %s', async (_, over) => {
    vi.useFakeTimers();
    const f = fakeEnv(over);
    await f.copier.copy('Fake-Pass-1', true);
    f.setClipboard('unrelated text copied in another app');
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    await settle();
    expect(f.clipboard()).toBe('unrelated text copied in another app');
    expect(f.env.writeText).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['reading is denied', { readText: () => Promise.reject(new Error('denied')) }],
    ['reading is not supported', { readText: undefined }],
  ] as const)('never writes without a confirmed match when %s', async (_, over) => {
    vi.useFakeTimers();
    const f = fakeEnv(over);
    await f.copier.copy('Fake-Pass-1', true);
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    await settle();
    expect(f.env.writeText).toHaveBeenCalledTimes(1);
    expect(f.clipboard()).toBe('Fake-Pass-1');
  });

  it('clears a confirmed match exactly once', async () => {
    vi.useFakeTimers();
    const f = fakeEnv();
    await f.copier.copy('Fake-Pass-1', true);
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    await settle();
    expect(f.env.readText).toHaveBeenCalledTimes(1);
    expect(f.env.writeText).toHaveBeenLastCalledWith('');
    expect(f.clipboard()).toBe('');
  });

  it('never clears a username, and a later copy replaces the earlier timer', async () => {
    vi.useFakeTimers();
    const f = fakeEnv();
    await f.copier.copy('Fake-Pass-1', true);
    vi.advanceTimersByTime(20_000);
    await f.copier.copy('demo@example.test', false);
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    await settle();
    expect(f.clipboard()).toBe('demo@example.test');
  });

  // Codex (web #32): locking right after copying leaves no timer holding the password.
  it('on lock stops the timer and clears a copied password that is still there', async () => {
    vi.useFakeTimers();
    const f = fakeEnv();
    await f.copier.copy('Fake-Pass-1', true);
    expect(vi.getTimerCount()).toBe(1);
    f.copier.dispose();
    expect(vi.getTimerCount()).toBe(0);
    await settle();
    expect(f.clipboard()).toBe('');
  });

  it('on lock leaves text copied elsewhere alone', async () => {
    vi.useFakeTimers();
    const f = fakeEnv();
    await f.copier.copy('Fake-Pass-1', true);
    f.setClipboard('unrelated fake text');
    f.copier.dispose();
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    expect(f.clipboard()).toBe('unrelated fake text');
  });

  it('a clipboard read in flight at lock still clears only a confirmed match', async () => {
    vi.useFakeTimers();
    let release: (t: string) => void = () => undefined;
    const f = fakeEnv();
    f.env.readText = vi.fn(() => new Promise<string>((r) => void (release = r)));
    await f.copier.copy('Fake-Pass-1', true);
    f.copier.dispose();
    await settle();
    expect(f.env.readText).toHaveBeenCalledTimes(1);
    release('Fake-Pass-1');
    await settle();
    expect(f.clipboard()).toBe('');
  });

  it('a copy still being written when the vault locks schedules nothing', async () => {
    vi.useFakeTimers();
    let done: () => void = () => undefined;
    const f = fakeEnv();
    f.env.writeText = vi.fn(() => new Promise<void>((r) => void (done = r)));
    const copying = f.copier.copy('Fake-Pass-1', true);
    f.copier.dispose();
    done();
    await copying;
    expect(vi.getTimerCount()).toBe(0);
  });

  it('a disposed copier copies again after an unlock', async () => {
    vi.useFakeTimers();
    const f = fakeEnv();
    f.copier.dispose();
    await f.copier.copy('Fake-Pass-2', true);
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    await settle();
    expect(f.clipboard()).toBe('');
  });

  // Codex (web #32): a clear whose clipboard read is still on its way never empties a newer copy.
  it('a newer copy survives an older clear whose read comes back late', async () => {
    vi.useFakeTimers();
    let release: (t: string) => void = () => undefined;
    const f = fakeEnv();
    await f.copier.copy('Fake-Pass-1', true);
    f.env.readText = vi.fn(() => new Promise<string>((r) => void (release = r)));
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    await settle();
    expect(f.env.readText).toHaveBeenCalledTimes(1);
    await f.copier.copy('demo@example.test', false);
    release('Fake-Pass-1'); // the old snapshot
    await settle();
    expect(f.clipboard()).toBe('demo@example.test');
  });

  it('a newer copy survives a lock-time clear whose read comes back late', async () => {
    vi.useFakeTimers();
    let release: (t: string) => void = () => undefined;
    const f = fakeEnv();
    await f.copier.copy('Fake-Pass-1', true);
    f.env.readText = vi.fn(() => new Promise<string>((r) => void (release = r)));
    f.copier.dispose();
    await settle();
    await f.copier.copy('demo@example.test', false);
    release('Fake-Pass-1');
    await settle();
    expect(f.clipboard()).toBe('demo@example.test');
  });
});
