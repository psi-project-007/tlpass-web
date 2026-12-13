import { ApiError, type StoredItem } from '../lib/api';
import { decryptItem, nowStamp, toRecord, type Entry } from '../lib/entries';

/**
 * A save met a newer version from another device (TLP-028 without the merge screen, DEC-024):
 * the latest copies are loaded and the user makes the change again on top of them.
 */
export class ConflictError extends Error {
  constructor() {
    super('This entry was changed on another device. The latest version is loaded; make your change again.');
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
 * and every other field come from the copy being saved, so only lastUsedAt changes.
 */
export async function touchLastUsed(deps: SaveDeps, entry: Entry, at: string = nowStamp()): Promise<Entry> {
  const saveFrom = async (base: Entry, usedAt: string) => {
    const record = await toRecord(deps.vaultKey, deps.userId, base.id, { ...base, lastUsedAt: usedAt }, base.lastChangedAt);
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

/**
 * The lastChangedAt an edit is saved with (TLP-028): kept when the password is the same,
 * undefined (now) when the password changed.
 */
export const editedChangedAt = (entry: Entry, password: string): string | undefined =>
  password === entry.password ? entry.lastChangedAt : undefined;
