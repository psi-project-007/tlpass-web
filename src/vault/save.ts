import { ApiError, type StoredItem } from '../lib/api';
import { decryptItem, nowStamp, toRecord, type Entry, type EntryData } from '../lib/entries';
import { applyEdit, prunedEntry } from './entry';
import { merge, resolve, type Conflict, type MergeField, type Side } from './merge';

/**
 * A save met a newer version that could not be merged (no latest copy came back, or the person
 * closed the merge screen): the latest copies are loaded and nothing from this edit is saved.
 */
export class ConflictError extends Error {
  constructor(message = 'This entry was changed on another device. The latest version is loaded; make your change again.') {
    super(message);
    this.name = 'ConflictError';
  }
}

export interface SaveDeps {
  vaultKey: CryptoKey;
  userId: string;
  updateItem: (item: Pick<StoredItem, 'id' | 'data' | 'priority' | 'lastChangedAt' | 'version'>) => Promise<StoredItem>;
}

const later = (a?: string, b?: string) => ((a ?? '') > (b ?? '') ? a : b);

/**
 * Records that the entry's password was used (TLP-027): re-encrypts it with a new lastUsedAt and
 * saves with the version it was read at. On a version clash it takes the latest copy, keeps the
 * later of the two lastUsedAt values and saves once more, without any message. lastChangedAt
 * and every other field come from the copy being saved, so only lastUsedAt changes (and history
 * past the 30-day rule is left out).
 */
export async function touchLastUsed(deps: SaveDeps, entry: Entry, at: string = nowStamp(), now: Date = new Date()): Promise<Entry> {
  const saveFrom = async (base: Entry, usedAt: string) => {
    // History past the 30-day rule is never saved again, even if its own clean-up failed (TPASS-205).
    const data = prunedEntry(base, now) ?? base;
    const record = await toRecord(deps.vaultKey, deps.userId, base.id, { ...data, lastUsedAt: usedAt }, base.lastChangedAt);
    return decryptItem(deps.vaultKey, deps.userId, await deps.updateItem({ ...record, version: base.version }));
  };
  try {
    return await saveFrom(entry, at);
  } catch (err) {
    const latest = err instanceof ApiError && err.status === 409 ? (err.body as { item?: StoredItem } | undefined)?.item : undefined;
    if (!latest) throw err;
    const current = await decryptItem(deps.vaultKey, deps.userId, latest);
    return saveFrom(current, later(current.lastUsedAt, at)!);
  }
}

/** Several copies of one entry within a minute cause one save (TLP-027). */
export const TOUCH_DEBOUNCE_MS = 60_000;

export function touchDebouncer(now: () => number = Date.now) {
  const last = new Map<string, number>();
  return (id: string): boolean => {
    const t = now();
    const prev = last.get(id);
    if (prev !== undefined && t - prev < TOUCH_DEBOUNCE_MS) return false;
    last.set(id, t);
    return true;
  };
}

const USAGE_FIELDS = new Set(['lastUsedAt', 'version', 'updatedAt']);

/**
 * The copy an edit should be saved on top of. An edit started from `base`; if the store's copy
 * since differs only by a 'last used' save (from a copy in this tab), the edit goes on top of
 * that copy, keeping the later lastUsedAt, so copying never turns an edit into a conflict.
 * Any other change keeps `base`, and the server's version check decides.
 */
export function editBase(base: Entry, latest: Entry | undefined): { version: number; lastUsedAt?: string } {
  if (!latest || latest.version === base.version) return { version: base.version, lastUsedAt: base.lastUsedAt };
  const keys = new Set([...Object.keys(base), ...Object.keys(latest)]);
  const onlyUsage = [...keys].every((k) => USAGE_FIELDS.has(k) || base[k as keyof Entry] === latest[k as keyof Entry]);
  return onlyUsage
    ? { version: latest.version, lastUsedAt: later(base.lastUsedAt, latest.lastUsedAt) }
    : { version: base.version, lastUsedAt: base.lastUsedAt };
}


/** Asks the person to pick a value for each conflicting field; null when they cancel. */
export type ChooseFn = (conflicts: Conflict[]) => Promise<Partial<Record<MergeField, Side>> | null>;

/** Rounds of merging before giving up, when another device keeps saving the same entry. */
export const MAX_MERGE_ROUNDS = 5;

const latestOf = (err: unknown): StoredItem | undefined =>
  err instanceof ApiError && err.status === 409 ? (err.body as { item?: StoredItem } | undefined)?.item : undefined;

/**
 * Saves an edit (TLP-028). The edit is saved with the version it started from. When another
 * device saved first (409 with the stored copy), the three copies are merged field by field:
 * one-sided changes are kept without asking, and fields changed on both sides go to `choose`.
 * The result is saved on the other copy's version; a further conflict merges again, with the
 * copy just resolved against as the new starting point. lastChangedAt follows the password that
 * is saved: the stored copy's date when its password wins, the start's when unchanged, now otherwise.
 */
export async function saveEdit(
  deps: SaveDeps & { choose: ChooseFn; now?: () => Date },
  base: Entry,
  edited: EntryData,
  version: number = base.version,
): Promise<Entry> {
  const clock = deps.now ?? (() => new Date());
  const stamp = () => clock().toISOString().replace(/\.\d{3}Z$/, 'Z');
  let start: Entry = base;
  let data = applyEdit(base, edited, stamp(), clock());
  let changedAt = data.password === base.password ? base.lastChangedAt : stamp();
  for (let round = 0; ; round++) {
    const record = await toRecord(deps.vaultKey, deps.userId, base.id, data, changedAt);
    try {
      return await decryptItem(deps.vaultKey, deps.userId, await deps.updateItem({ ...record, version }));
    } catch (err) {
      const latest = latestOf(err);
      if (!latest || round + 1 >= MAX_MERGE_ROUNDS) throw latest ? new ConflictError() : err;
      const theirs = await decryptItem(deps.vaultKey, deps.userId, latest);
      const { merged, conflicts } = merge(start, data, theirs, clock());
      let next = merged;
      if (conflicts.length) {
        const picks = await deps.choose(conflicts);
        if (!picks) throw new ConflictError("Not saved. The entry shows the other device's version.");
        next = resolve(merged, conflicts, picks, stamp(), clock());
      }
      changedAt =
        next.password === theirs.password ? theirs.lastChangedAt : next.password === data.password ? changedAt : stamp();
      start = theirs;
      data = next;
      version = theirs.version;
    }
  }
}

/**
 * Saves back every entry whose history has items past the 30-day rule (TPASS-205), each with the
 * version it was read at and its own lastChangedAt. Runs in the background after the vault
 * loads; an entry that fails (another device saved first, no connection) is left for next time.
 */
export async function savePrunedHistory(deps: SaveDeps, entries: Entry[], now: Date = new Date()): Promise<Entry[]> {
  const saved: Entry[] = [];
  for (const entry of entries) {
    const pruned = prunedEntry(entry, now);
    if (!pruned) continue;
    try {
      const record = await toRecord(deps.vaultKey, deps.userId, entry.id, pruned, entry.lastChangedAt);
      saved.push(await decryptItem(deps.vaultKey, deps.userId, await deps.updateItem({ ...record, version: entry.version })));
    } catch {
      // Left as it is; the next unlock or save prunes it again.
    }
  }
  return saved;
}
