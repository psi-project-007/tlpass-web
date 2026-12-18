/** A copied password is cleared from the clipboard after this long, when the browser allows it (TLP-027). */
export const CLIPBOARD_CLEAR_MS = 30_000;

export interface ClipboardEnv {
  writeText: (text: string) => Promise<void>;
  readText?: () => Promise<string>;
  hasFocus: () => boolean;
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
}

const browser = (): ClipboardEnv => ({
  writeText: (t) => navigator.clipboard.writeText(t),
  readText: navigator.clipboard.readText ? () => navigator.clipboard.readText() : undefined,
  hasFocus: () => document.hasFocus(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id),
});

/**
 * Copies a value. For a password, schedules the clear: after 30 seconds, if the page has focus
 * and the clipboard can be read back and still holds that password, it is emptied. Anything
 * else (other text, reading denied or not supported) is left untouched. Only the latest copy
 * keeps a timer.
 */
export function createCopier(env: () => ClipboardEnv = browser) {
  let timer: number | undefined;
  return {
    async copy(value: string, clearAfter: boolean) {
      const e = env();
      await e.writeText(value);
      if (timer !== undefined) e.clearTimeout(timer);
      timer = undefined;
      if (!clearAfter) return;
      timer = e.setTimeout(() => {
        timer = undefined;
        void clear(e, value);
      }, CLIPBOARD_CLEAR_MS);
    },
    cancel() {
      if (timer !== undefined) env().clearTimeout(timer);
      timer = undefined;
    },
  };
}

/** Empties the clipboard only when it can be read back and still holds the copied value. */
async function clear(e: ClipboardEnv, value: string) {
  if (!e.hasFocus() || !e.readText) return;
  let current: string;
  try {
    current = await e.readText();
  } catch {
    // Reading was denied: the clipboard may hold something else now, so leave it alone.
    return;
  }
  if (current !== value) return;
  await e.writeText('').catch(() => undefined);
}
