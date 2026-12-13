import type { Entry } from '../lib/entries';

/** TLP-024: name (default), recently used, recently changed. */
export const SORTS = [
  ['name', 'Name'],
  ['used', 'Recently used'],
  ['changed', 'Recently changed'],
] as const;
export type SortOrder = (typeof SORTS)[number][0];

const PREFS_KEY = 'tlpass-ui-preferences';

const byName = (a: Entry, b: Entry) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
/** Newest first; entries without the date go last, by name. */
const byDate = (field: 'lastUsedAt' | 'lastChangedAt') => (a: Entry, b: Entry) =>
  (b[field] ?? '').localeCompare(a[field] ?? '') || byName(a, b);

export function sortEntries(entries: Entry[], order: SortOrder): Entry[] {
  const compare = order === 'used' ? byDate('lastUsedAt') : order === 'changed' ? byDate('lastChangedAt') : byName;
  return [...entries].sort(compare);
}

/** The chosen sort is a UI preference, kept in localStorage under the allowed key (TLP-016). */
export function loadSortOrder(storage: Pick<Storage, 'getItem'> = localStorage): SortOrder {
  try {
    const sort = JSON.parse(storage.getItem(PREFS_KEY) ?? '{}').sort;
    return SORTS.some(([s]) => s === sort) ? sort : 'name';
  } catch {
    return 'name';
  }
}

export function saveSortOrder(order: SortOrder, storage: Pick<Storage, 'getItem' | 'setItem'> = localStorage) {
  let prefs: Record<string, unknown> = {};
  try {
    prefs = JSON.parse(storage.getItem(PREFS_KEY) ?? '{}') ?? {};
  } catch {
    // A broken value is replaced.
  }
  storage.setItem(PREFS_KEY, JSON.stringify({ ...prefs, sort: order }));
}
