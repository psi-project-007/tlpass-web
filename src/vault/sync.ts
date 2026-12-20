import type { Entry } from '../lib/entries';

/** How often an unlocked, visible vault asks for changes (TLP-033, decided 2026-10-26). */
export const SYNC_INTERVAL_MS = 60_000;

/** How far before the newest loaded change the first poll starts, to catch saves in flight. */
export const LOAD_OVERLAP_MS = 5_000;

/**
 * The sync cursor after a full load: the newest server updatedAt among the loaded records, less
 * LOAD_OVERLAP_MS, so a save stamped just before the load but stored after it still comes on
 * the next poll (merging by version makes a repeat harmless). An empty vault starts at the
 * epoch. It comes from the server's records, never the device clock, and lives only in memory.
 * After that only GET /items?since= moves the cursor, never a save, trash or restore in this
 * tab, so a change from another device before a local save is not skipped.
 */
export function cursorAfterLoad(items: { updatedAt: string }[]): string {
  let latest = '';
  for (const it of items) if (it.updatedAt > latest) latest = it.updatedAt;
  if (!latest) return new Date(0).toISOString();
  return new Date(Date.parse(latest) - LOAD_OVERLAP_MS).toISOString();
}

/**
 * Merges changed entries into the list by id. A change replaces the entry only when its version
 * is at least the one held, so an older answer never undoes a newer save from this tab. Trash
 * moves come with the entry (deletedAt), so they move it in or out of the list. Entries deleted
 * for good on another device (gone) leave the list whatever their version. An entry in
 * deletedForGood (every id deleted for good since this unlock, with the highest version known
 * deleted; Infinity when the id itself is gone) never comes back at that version or below: a save
 * whose answer arrives after the poll that removed it would otherwise add it again, and no later
 * poll would remove it. A newer version is a live entry: emptying Trash deletes only what is
 * still in Trash on the server, so an entry restored on another device first stays.
 */
export function mergeChanges(
  entries: Entry[],
  changed: Entry[],
  gone: string[] = [],
  deletedForGood: ReadonlyMap<string, number> = new Map(),
): Entry[] {
  if (!changed.length && !gone.length) return entries;
  const byId = new Map(entries.map((e) => [e.id, e]));
  for (const c of changed) {
    if (c.version <= (deletedForGood.get(c.id) ?? -Infinity)) continue;
    const cur = byId.get(c.id);
    if (!cur || c.version >= cur.version) byId.set(c.id, c);
  }
  for (const id of gone) byId.delete(id);
  return [...byId.values()];
}

/**
 * Puts the server's answer to a Trash move or restore over the entry it answers, only when that
 * version is at least the one held: a poll may have merged a newer version while the request
 * was on its way, and it would not come again. An entry no longer in the list stays out.
 */
export function replaceIfNewer(entries: Entry[], answer: Entry): Entry[] {
  return entries.map((e) => (e.id === answer.id && answer.version >= e.version ? answer : e));
}

/**
 * One poll: the changes after the cursor, then apply, and only then the new cursor. A poll
 * abandoned on its way (signal aborted by a lock or a hidden tab, even on its last page) applies
 * nothing and leaves the cursor, and so does one whose apply could not merge (the vault locked
 * meanwhile): the next poll asks again from the same place, so no change is skipped. A cursor
 * moved meanwhile by a full load stays as that load set it.
 */
export async function syncOnce<T>(
  cursor: { current: string },
  fetchChanges: (since: string, signal?: AbortSignal) => Promise<{ items: T[]; cursor: string }>,
  apply: (items: T[]) => Promise<boolean>,
  signal?: AbortSignal,
): Promise<void> {
  const since = cursor.current;
  const changes = await fetchChanges(since, signal);
  if (signal?.aborted) return;
  if (!(await apply(changes.items))) return;
  if (cursor.current === since) cursor.current = changes.cursor;
}

/**
 * Calls poll every SYNC_INTERVAL_MS while the page is visible, and at once when it becomes
 * visible again. Nothing runs while it is hidden; the caller starts this only while unlocked and
 * stops it on lock. Polls never overlap. Each poll gets a signal that is aborted when the page
 * is hidden or polling stops, so a poll part way through its pages asks for no more (the poll
 * keeps its cursor and the next one starts from there). Returns the stop function.
 */
export function startPolling(
  poll: (signal: AbortSignal) => Promise<void>,
  interval = SYNC_INTERVAL_MS,
  doc: Document = document,
): () => void {
  let current: AbortController | null = null;
  const run = async () => {
    if (current || doc.visibilityState !== 'visible') return;
    const mine = new AbortController();
    current = mine;
    try {
      await poll(mine.signal);
    } catch {
      // Aborted, or failed: the next poll tries again.
    } finally {
      if (current === mine) current = null;
    }
  };
  const timer = window.setInterval(() => void run(), interval);
  const onVisible = () => {
    if (doc.visibilityState === 'visible') void run();
    else current?.abort();
  };
  doc.addEventListener('visibilitychange', onVisible);
  return () => {
    window.clearInterval(timer);
    doc.removeEventListener('visibilitychange', onVisible);
    current?.abort();
  };
}

/**
 * A full read of the vault (unlock, Refresh, the import preview and its recount) merged into
 * the cache as it is when the read answers (TLP-033). A poll or a save may have brought a newer
 * version, or a new entry, while the read was on its way, and the poll has moved the cursor past
 * it, so it would not come again: those stay. Anything else follows the read, so an entry the
 * read no longer has is gone. One deleted for good here meanwhile is not brought back.
 */
export function mergeFullRead(
  before: Entry[],
  now: Entry[],
  read: Entry[],
  deletedForGood: ReadonlyMap<string, number> = new Map(),
): Entry[] {
  const gone = (e: Entry) => e.version <= (deletedForGood.get(e.id) ?? -Infinity);
  const byId = new Map(read.filter((e) => !gone(e)).map((e) => [e.id, e]));
  const seen = new Map(before.map((e) => [e.id, e.version]));
  for (const c of now) {
    const r = byId.get(c.id);
    if (r ? c.version > r.version : seen.get(c.id) !== c.version && !gone(c)) byId.set(c.id, c);
  }
  return [...byId.values()];
}
