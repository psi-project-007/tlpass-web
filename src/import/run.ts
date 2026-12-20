import type { EntryData } from '../lib/entries';

/** Entries per POST /items call (the API takes up to 25). */
export const BATCH_SIZE = 10;
/**
 * About 5 entries a second keeps an import within the table's free write units: each batch is
 * one create-only TransactWriteItems call, which costs 2 write units per entry (TPASS-210).
 */
export const PER_SECOND = 5;

export class ImportStoppedError extends Error {
  constructor(
    /** How many entries are stored; null while that could not be checked against the vault. */
    readonly saved: number | null,
    readonly cause: unknown,
    /** The ids this import sent, to count again once the vault can be read. */
    readonly ids: string[] = [],
  ) {
    super(saved === null ? 'Import stopped; the saved count is unknown.' : `Import stopped after ${saved} entries.`);
  }
}

/** Waits ms, or less when signal is aborted (a lock ends the wait at once). */
const sleep = (ms: number, signal?: AbortSignal) =>
  new Promise<void>((r) => {
    const t = setTimeout(done, ms);
    function done() {
      clearTimeout(t);
      signal?.removeEventListener('abort', done);
      r();
    }
    signal?.addEventListener('abort', done);
  });

/**
 * Saves entries in batches, paced to about PER_SECOND entries a second. Each batch is saved as
 * soon as it is sent, so when a batch fails the ones before it stay saved: the error says how
 * many, and running the import again offers those as duplicates.
 *
 * signal is aborted when the vault locks (TLP-014): no new batch starts, a wait ends at once,
 * and the rows not yet saved are dropped from entries (emptied in place, so no screen or
 * closure keeps the plaintext). The batches already saved stay on the server, so after unlock
 * the next import finds them as duplicates.
 */
export async function runImport(
  entries: EntryData[],
  saveBatch: (batch: EntryData[]) => Promise<void>,
  onProgress: (saved: number) => void,
  wait: (ms: number, signal?: AbortSignal) => Promise<void> = sleep,
  now: () => number = Date.now,
  signal?: AbortSignal,
): Promise<number> {
  const started = now();
  let saved = 0;
  let batch: EntryData[] = [];
  // On lock the rows are dropped at once, the batch on its way included, without waiting for
  // its request to finish: what was sent is already ciphertext.
  const drop = () => {
    entries.length = 0;
    batch.length = 0;
  };
  signal?.addEventListener('abort', drop, { once: true });
  const stopIfLocked = () => {
    if (!signal?.aborted) return;
    drop();
    throw new ImportStoppedError(saved, signal.reason);
  };
  try {
    stopIfLocked();
    while (saved < entries.length) {
      const due = started + (saved * 1000) / PER_SECOND;
      if (due > now()) await wait(due - now(), signal);
      stopIfLocked();
      batch = entries.slice(saved, saved + BATCH_SIZE);
      const size = batch.length;
      try {
        await saveBatch(batch);
      } catch (err) {
        stopIfLocked();
        throw new ImportStoppedError(saved, err);
      }
      saved += size;
      stopIfLocked();
      onProgress(saved);
    }
    // A lock during the last progress report empties entries and ends the loop: still a stop.
    stopIfLocked();
    return saved;
  } finally {
    signal?.removeEventListener('abort', drop);
    batch = [];
  }
}
