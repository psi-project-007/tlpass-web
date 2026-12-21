import type { StoredItem } from '../lib/api';
import { decryptItem, type Entry } from '../lib/entries';

/** Entries are decrypted in batches of this size, yielding to the page between batches (TPASS-187). */
export const BATCH = 100;

export interface LoadedVault {
  entries: Entry[];
  /** Records that failed to decrypt: skipped, never shown. */
  failed: number;
  /** The largest updatedAt seen, for sync (TLP-033). */
  latestUpdatedAt: string;
}

const nextTask = () => new Promise<void>((resolve) => setTimeout(resolve, 0));

export async function decryptAll(vaultKey: CryptoKey, userId: string, items: StoredItem[]): Promise<LoadedVault> {
  const entries: Entry[] = [];
  let failed = 0;
  let latestUpdatedAt = '';
  for (let i = 0; i < items.length; i += BATCH) {
    if (i > 0) await nextTask();
    const batch = items.slice(i, i + BATCH);
    const results = await Promise.all(batch.map((it) => decryptItem(vaultKey, userId, it).catch(() => null)));
    for (const entry of results) {
      if (entry) entries.push(entry);
      else failed += 1;
    }
    for (const it of batch) if (it.updatedAt > latestUpdatedAt) latestUpdatedAt = it.updatedAt;
  }
  return { entries, failed, latestUpdatedAt };
}

/**
 * Splits the main list from Trash. A Trash entry past purgeAt is hidden at once,
 * even if DynamoDB TTL has not removed it yet (TLP-029).
 */
export function splitTrash(entries: Entry[], now = new Date()): { active: Entry[]; trash: Entry[] } {
  const active: Entry[] = [];
  const trash: Entry[] = [];
  // Compared as times: purgeAt has whole seconds, toISOString milliseconds, so as strings
  // "12:00:00Z" would still sort after "12:00:00.001Z".
  const at = now.getTime();
  for (const e of entries) {
    if (!e.deletedAt) active.push(e);
    else if (!e.purgeAt || Date.parse(e.purgeAt) > at) trash.push(e);
  }
  return { active, trash };
}

/** Whole days until a Trash entry is deleted for good, rounded up (TLP-029). */
export function daysLeft(purgeAt: string | undefined, now = new Date()): number {
  if (!purgeAt) return 0;
  return Math.max(0, Math.ceil((Date.parse(purgeAt) - now.getTime()) / 86_400_000));
}
