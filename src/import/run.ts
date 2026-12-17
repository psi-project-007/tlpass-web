import type { EntryData } from '../lib/entries';

/** Entries per POST /items call (the API takes up to 25). */
export const BATCH_SIZE = 10;
/** About 10 writes a second keeps an import within the table's free write units. */
export const PER_SECOND = 10;

export class ImportStoppedError extends Error {
  constructor(
    readonly saved: number,
    readonly cause: unknown,
  ) {
    super(`Import stopped after ${saved} entries.`);
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/**
 * Saves entries in batches, paced to about PER_SECOND entries a second. Each batch is saved as
 * soon as it is sent, so when a batch fails the ones before it stay saved: the error says how
 * many, and running the import again offers those as duplicates.
 */
export async function runImport(
  entries: EntryData[],
  saveBatch: (batch: EntryData[]) => Promise<void>,
  onProgress: (saved: number) => void,
  wait: (ms: number) => Promise<void> = sleep,
  now: () => number = Date.now,
): Promise<number> {
  const started = now();
  let saved = 0;
  while (saved < entries.length) {
    const due = started + (saved * 1000) / PER_SECOND;
    if (due > now()) await wait(due - now());
    const batch = entries.slice(saved, saved + BATCH_SIZE);
    try {
      await saveBatch(batch);
    } catch (err) {
      throw new ImportStoppedError(saved, err);
    }
    saved += batch.length;
    onProgress(saved);
  }
  return saved;
}
