import { describe, expect, it } from 'vitest';
import { emptyEntry, pickData, type EntryData } from '../lib/entries';
import { HISTORY_MAX, applyEdit, prunedEntry, pruneHistory, withReplaced } from './entry';

// TPASS-205: password history rules (TLP-030). Fake data only.

const NOW = new Date('2026-12-18T12:00:00Z');
const daysAgo = (d: number) => new Date(NOW.getTime() - d * 86_400_000).toISOString().replace(/\.\d{3}Z$/, 'Z');
const BASE: EntryData = { ...emptyEntry(), name: 'Fake Mail', password: 'Fake-Pass-1' };

describe('pruneHistory', () => {
  it('keeps the last 3 changes, newest first, with their dates (AC1)', () => {
    let data = BASE;
    for (let i = 2; i <= 5; i++) data = applyEdit(data, { ...data, password: `Fake-Pass-${i}` }, daysAgo(6 - i), NOW);
    expect(data.password).toBe('Fake-Pass-5');
    expect(data.history).toEqual([
      { password: 'Fake-Pass-4', replacedAt: daysAgo(1) },
      { password: 'Fake-Pass-3', replacedAt: daysAgo(2) },
      { password: 'Fake-Pass-2', replacedAt: daysAgo(3) },
    ]);
    expect(data.history).toHaveLength(HISTORY_MAX);
  });

  it('drops an item replaced more than 30 days ago and keeps one replaced 29 days ago (AC2)', () => {
    const items = [
      { password: 'Fake-Old', replacedAt: daysAgo(31) },
      { password: 'Fake-Recent', replacedAt: daysAgo(29) },
    ];
    expect(pruneHistory(items, NOW)).toEqual([{ password: 'Fake-Recent', replacedAt: daysAgo(29) }]);
  });

  it('keeps each password once, with its latest date', () => {
    const items = [
      { password: 'Fake-Pass-1', replacedAt: daysAgo(3) },
      { password: 'Fake-Pass-1', replacedAt: daysAgo(1) },
    ];
    expect(pruneHistory(items, NOW)).toEqual([{ password: 'Fake-Pass-1', replacedAt: daysAgo(1) }]);
  });

  it('does not keep an empty password', () => expect(withReplaced([], '', daysAgo(0), NOW)).toEqual([]));
});

describe('applyEdit', () => {
  it('moves the old password into history only when the password changed', () => {
    const notes = applyEdit(BASE, { ...BASE, notes: 'only notes' }, daysAgo(0), NOW);
    expect(notes.history).toEqual([]);
    const changed = applyEdit(BASE, { ...BASE, password: 'Fake-Pass-2' }, daysAgo(0), NOW);
    expect(changed.history).toEqual([{ password: 'Fake-Pass-1', replacedAt: daysAgo(0) }]);
  });

  it('takes the history from the copy the edit started from, not from the form', () => {
    const base = { ...BASE, history: [{ password: 'Fake-Pass-0', replacedAt: daysAgo(2) }] };
    const out = applyEdit(base, { ...base, history: [{ password: 'Fake-Injected', replacedAt: daysAgo(0) }] }, daysAgo(0), NOW);
    expect(out.history).toEqual(base.history);
  });
});

describe('prunedEntry', () => {
  it('returns the entry to save back when an item expired, and null when nothing changed (AC2 on unlock)', () => {
    const stale = { ...BASE, history: [{ password: 'Fake-Old', replacedAt: daysAgo(31) }] };
    expect(prunedEntry(stale, NOW)).toEqual({ ...BASE, history: [] });
    const fresh = { ...BASE, history: [{ password: 'Fake-New', replacedAt: daysAgo(1) }] };
    expect(prunedEntry(fresh, NOW)).toBeNull();
    expect(prunedEntry(BASE, NOW)).toBeNull();
  });
});

describe('pickData', () => {
  it('puts the history inside the encrypted data and leaves it out when empty (AC3)', () => {
    expect(pickData({ ...BASE, history: [{ password: 'Fake-Old', replacedAt: daysAgo(1) }] }).history).toHaveLength(1);
    expect('history' in pickData({ ...BASE, history: [] })).toBe(false);
  });
});
