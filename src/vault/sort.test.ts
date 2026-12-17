import { describe, expect, it } from 'vitest';
import { emptyEntry, type Entry } from '../lib/entries';
import { loadSortOrder, saveSortOrder, sortEntries } from './sort';

// TPASS-188: three sort orders, with the choice kept as a UI preference. Fake data only.

const entry = (name: string, lastChangedAt: string, lastUsedAt?: string): Entry => ({
  ...emptyEntry(), name, lastUsedAt, id: name, version: 1, lastChangedAt, updatedAt: lastChangedAt,
});
const ENTRIES = [
  entry('beta', '2026-12-03T00:00:00Z'),
  entry('Alpha', '2026-12-01T00:00:00Z', '2026-12-10T00:00:00Z'),
  entry('gamma', '2026-12-02T00:00:00Z', '2026-12-12T00:00:00Z'),
];
const names = (order: Parameters<typeof sortEntries>[1]) => sortEntries(ENTRIES, order).map((e) => e.name);

class MemoryStorage {
  values = new Map<string, string>();
  getItem = (k: string) => this.values.get(k) ?? null;
  setItem = (k: string, v: string) => void this.values.set(k, v);
}

describe('sortEntries', () => {
  it('sorts by name, ignoring case', () => expect(names('name')).toEqual(['Alpha', 'beta', 'gamma']));
  it('sorts by recently used, never-used last', () => expect(names('used')).toEqual(['gamma', 'Alpha', 'beta']));
  it('sorts by recently changed', () => expect(names('changed')).toEqual(['beta', 'gamma', 'Alpha']));
  it('does not change the input', () => {
    sortEntries(ENTRIES, 'name');
    expect(ENTRIES.map((e) => e.name)).toEqual(['beta', 'Alpha', 'gamma']);
  });
});

describe('sort preference', () => {
  it('defaults to name and keeps the choice under tlpass-ui-preferences', () => {
    const storage = new MemoryStorage();
    expect(loadSortOrder(storage)).toBe('name');
    saveSortOrder('used', storage);
    expect(loadSortOrder(storage)).toBe('used');
    expect([...storage.values.keys()]).toEqual(['tlpass-ui-preferences']);
  });

  it('falls back to name for a broken or unknown value', () => {
    const storage = new MemoryStorage();
    storage.setItem('tlpass-ui-preferences', '{not json');
    expect(loadSortOrder(storage)).toBe('name');
    storage.setItem('tlpass-ui-preferences', '{"sort":"password"}');
    expect(loadSortOrder(storage)).toBe('name');
  });
});
