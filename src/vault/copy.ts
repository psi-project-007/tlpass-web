/** A copied password is cleared from the clipboard after this long, when the browser allows it (TLP-027). */
export const CLIPBOARD_CLEAR_MS = 30_000;

export interface ClipboardEnv {
  writeText: (text: string) => Promise<void>;
  readText?: () => Promise<string>;
  hasFocus: () => boolean;
  setTimeout: (fn: () => void, ms: number) => number;
  clearTimeout: (id: number) => void;
  /** A one-way fingerprint of a value (SHA-256, hex), so a pending clear never holds the value itself. */
  digest: (text: string) => Promise<string>;
}

async function sha256(text: string): Promise<string> {
  const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)));
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

const browser = (): ClipboardEnv => ({
  writeText: (t) => navigator.clipboard.writeText(t),
  readText: navigator.clipboard.readText ? () => navigator.clipboard.readText() : undefined,
  hasFocus: () => document.hasFocus(),
  setTimeout: (fn, ms) => window.setTimeout(fn, ms),
  clearTimeout: (id) => window.clearTimeout(id),
  digest: sha256,
});

/**
 * Copies a value. For a password, schedules the clear: after 30 seconds, if the page has focus
 * and the clipboard can be read back and still holds that password, it is emptied. Anything
 * else (other text, reading denied or not supported) is left untouched. Only the latest copy
 * keeps a timer.
 *
 * The timer and any clipboard read in flight hold only the password's SHA-256 fingerprint,
 * never the password (TLP-014: no readable data outlives a lock). dispose() (lock or leaving
 * the vault) stops the timer, clears a confirmed match at once and forgets the fingerprint.
 */
export function createCopier(env: () => ClipboardEnv = browser) {
  let timer: number | undefined;
  let fingerprint: string | undefined;
  let generation = 0;
  /** True while no copy started after this call: a clear already running never empties a newer copy. */
  const current = () => {
    const at = generation;
    return () => generation === at;
  };
  const stop = () => {
    if (timer !== undefined) env().clearTimeout(timer);
    timer = undefined;
  };
  return {
    async copy(value: string, clearAfter: boolean) {
      const e = env();
      const mine = ++generation;
      await e.writeText(value);
      if (mine !== generation) return; // disposed, or a newer copy, while writing
      stop();
      fingerprint = undefined;
      if (!clearAfter) return;
      const print = await e.digest(value);
      if (mine !== generation) return;
      fingerprint = print;
      timer = e.setTimeout(() => {
        timer = undefined;
        fingerprint = undefined;
        void clear(e, print, current());
      }, CLIPBOARD_CLEAR_MS);
    },
    cancel() {
      generation++;
      stop();
      fingerprint = undefined;
    },
    /** On lock or unmount: clear a confirmed match now, then keep nothing of the copied password. */
    dispose() {
      generation++;
      stop();
      const print = fingerprint;
      fingerprint = undefined;
      if (print) void clear(env(), print, current());
    },
  };
}

/**
 * Empties the clipboard only when it can be read back and still holds the copied value, and no
 * newer copy started while it was reading: that copy's text (a username, say) stays, even if the
 * read came back with the older password.
 */
async function clear(e: ClipboardEnv, print: string, stillCurrent: () => boolean) {
  if (!e.hasFocus() || !e.readText) return;
  let same: boolean;
  try {
    same = (await e.digest(await e.readText())) === print;
  } catch {
    // Reading was denied: the clipboard may hold something else now, so leave it alone.
    return;
  }
  if (!same || !stillCurrent()) return;
  await e.writeText('').catch(() => undefined);
}
