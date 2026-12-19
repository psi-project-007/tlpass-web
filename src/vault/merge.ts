import type { EntryData, HistoryItem } from '../lib/entries';
import { pruneHistory, withReplaced } from './entry';

/** The fields a person edits; a conflict is about one of these (TLP-028). */
export const MERGE_FIELDS = ['name', 'category', 'url', 'username', 'password', 'notes'] as const;
export type MergeField = (typeof MERGE_FIELDS)[number];

export interface Conflict {
  field: MergeField;
  mine: string;
  theirs: string;
}

export type Side = 'mine' | 'theirs';

const later = (a?: string, b?: string) => ((a ?? '') > (b ?? '') ? a : b);

/**
 * Three-way merge (TPASS-199) of the copy an edit started from (`base`), this device's edit
 * (`mine`) and the copy now stored (`theirs`). A field changed on one side only takes that side;
 * the same value on both sides is no conflict; different values on both sides are returned as
 * conflicts, and `merged` holds this device's value for them until the person picks.
 * lastUsedAt takes the later time and is never a conflict. History is the union of both sides
 * under the 3-item and 30-day rules.
 */
export function merge(base: EntryData, mine: EntryData, theirs: EntryData, now: Date = new Date()): { merged: EntryData; conflicts: Conflict[] } {
  const merged: EntryData = { ...theirs };
  const conflicts: Conflict[] = [];
  for (const field of MERGE_FIELDS) {
    const b = base[field];
    const m = mine[field];
    const t = theirs[field];
    if (m === t || m === b) continue;
    (merged as unknown as Record<MergeField, string>)[field] = m;
    if (t !== b) conflicts.push({ field, mine: m, theirs: t });
  }
  merged.lastUsedAt = later(mine.lastUsedAt, theirs.lastUsedAt);
  if (!merged.lastUsedAt) delete merged.lastUsedAt;
  merged.history = pruneHistory([...(mine.history ?? []), ...(theirs.history ?? [])] as HistoryItem[], now);
  return { merged, conflicts };
}

/**
 * Applies the person's picks (TPASS-200). When the password was in conflict, the value not
 * picked goes into the history with the time of the pick (TLP-028 AC6).
 */
export function resolve(merged: EntryData, conflicts: Conflict[], picks: Partial<Record<MergeField, Side>>, at: string, now: Date = new Date()): EntryData {
  const out: EntryData = { ...merged };
  for (const c of conflicts) {
    const pick = picks[c.field];
    if (!pick) throw new Error(`No value picked for ${c.field}`);
    (out as unknown as Record<MergeField, string>)[c.field] = pick === 'mine' ? c.mine : c.theirs;
    if (c.field === 'password') out.history = withReplaced(out.history, pick === 'mine' ? c.theirs : c.mine, at, now);
  }
  return out;
}
