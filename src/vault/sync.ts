import type { Entry } from '../lib/entries';

/** How often an unlocked, visible vault asks for changes (TLP-033, decided 2026-10-26). */
export const SYNC_INTERVAL_MS = 60_000;

/**
 * The newest server updatedAt among these entries: the sync point for GET /items?since=.
 * It comes from the server's records, never the device clock, and lives only in memory.
 */
export function latestUpdatedAt(entries: Entry[]): string {
  let latest = '';
  for (const e of entries) if (e.updatedAt > latest) latest = e.updatedAt;
  return latest;
}

/**
 * Merges changed entries into the list by id. A change replaces the entry only when its version
 * is at least the one held, so an older answer never undoes a newer save from this tab. Trash
 * moves come with the entry (deletedAt), so they move it in or out of the list.
 */
export function mergeChanges(entries: Entry[], changed: Entry[]): Entry[] {
  if (!changed.length) return entries;
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const c of changed) {
    const cur = byId.get(c.id);
    if (!cur || c.version >= cur.version) byId.set(c.id, c);
  }
  return [...byId.values()];
}

/**
 * Calls poll every SYNC_INTERVAL_MS while the page is visible, and at once when it becomes
 * visible again. Nothing runs while it is hidden; the caller starts this only while unlocked and
 * stops it on lock. Polls never overlap. Returns the stop function.
 */
export function startPolling(poll: () => Promise<void>, interval = SYNC_INTERVAL_MS, doc: Document = document): () => void {
  let running = false;
  const run = async () => {
    if (running || doc.visibilityState !== 'visible') return;
    running = true;
    try {
      await poll();
    } catch {
      // The next poll tries again.
    } finally {
      running = false;
    }
  };
  const timer = window.setInterval(() => void run(), interval);
  const onVisible = () => {
    if (doc.visibilityState === 'visible') void run();
  };
  doc.addEventListener('visibilitychange', onVisible);
  return () => {
    window.clearInterval(timer);
    doc.removeEventListener('visibilitychange', onVisible);
  };
}
