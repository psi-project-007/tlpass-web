import type { EntryData, HistoryItem } from '../lib/entries';

/** Password history rules (TLP-030): at most 3 previous passwords, each for 30 days after it was replaced. */
export const HISTORY_MAX = 3;
export const HISTORY_DAYS = 30;
const DAY_MS = 86_400_000;

const same = (a: HistoryItem[] = [], b: HistoryItem[] = []) =>
  a.length === b.length && a.every((x, i) => x.password === b[i].password && x.replacedAt === b[i].replacedAt);

/**
 * The history to keep: items replaced within the last 30 days, newest first, each password once
 * (with its latest date), at most 3. It is a pure function of the items and the clock, so it
 * also serves as the union step of a merge (TPASS-199).
 */
export function pruneHistory(items: HistoryItem[] | undefined, now: Date = new Date()): HistoryItem[] {
  const cutoff = now.getTime() - HISTORY_DAYS * DAY_MS;
  const seen = new Set<string>();
  return (items ?? [])
    .filter((h) => Date.parse(h.replacedAt) > cutoff)
    .sort((a, b) => (a.replacedAt < b.replacedAt ? 1 : a.replacedAt > b.replacedAt ? -1 : 0))
    .filter((h) => !seen.has(h.password) && !!seen.add(h.password))
    .slice(0, HISTORY_MAX);
}

/** Adds a replaced password to the history (empty passwords are not kept), then applies the rules. */
export function withReplaced(history: HistoryItem[] | undefined, password: string, at: string, now: Date = new Date()): HistoryItem[] {
  return pruneHistory(password ? [{ password, replacedAt: at }, ...(history ?? [])] : history, now);
}

/**
 * The data an edit saves (TLP-028 AC3): when the password changed, the old one goes into the
 * history with the time it was replaced. The history always comes from the copy the edit
 * started from, never from the form.
 */
export function applyEdit(base: EntryData, edited: EntryData, at: string, now: Date = new Date()): EntryData {
  const history = edited.password !== base.password ? withReplaced(base.history, base.password, at, now) : pruneHistory(base.history, now);
  return { ...edited, history };
}

/** The entry with its history pruned, or null when nothing changed (TPASS-205: saved back on unlock). */
export function prunedEntry<T extends EntryData>(entry: T, now: Date = new Date()): T | null {
  if (!entry.history?.length) return null;
  const history = pruneHistory(entry.history, now);
  return same(history, entry.history) ? null : { ...entry, history };
}

/**
 * The entries as the vault shows and saves them: history past the 30-day rule is dropped
 * locally at once (TPASS-205), whether or not saving the pruned copies back succeeds.
 */
export function withinHistoryRule<T extends EntryData>(entries: T[], now: Date = new Date()): T[] {
  return entries.map((e) => prunedEntry(e, now) ?? e);
}
