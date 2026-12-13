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

  it('clears when reading is refused but the page has focus', async () => {
    vi.useFakeTimers();
    const f = fakeEnv({ readText: () => Promise.reject(new Error('denied')) });
    await f.copier.copy('Fake-Pass-1', true);
    vi.advanceTimersByTime(CLIPBOARD_CLEAR_MS);
    await settle();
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
});
