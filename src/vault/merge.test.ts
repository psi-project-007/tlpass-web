import { describe, expect, it } from 'vitest';
import { emptyEntry, type EntryData } from '../lib/entries';
import { merge, resolve, type MergeField } from './merge';

// TPASS-199: field-by-field merge (TLP-028). Fake data only.

const NOW = new Date('2026-12-18T12:00:00Z');
const AT = '2026-12-18T12:00:00Z';
const BASE: EntryData = { ...emptyEntry(), name: 'Fake Mail', username: 'base@example.test', password: 'Fake-Pass-1', notes: 'base', category: 'Email' };

describe('merge', () => {
  // AC1: a field changed on one side only merges without a conflict.
  it.each<[string, Partial<EntryData>, Partial<EntryData>, Partial<EntryData>]>([
    ['different fields on each side', { notes: 'mine' }, { username: 'theirs@example.test' }, { notes: 'mine', username: 'theirs@example.test' }],
    ['only this device changed', { name: 'Fake Mail 2' }, {}, { name: 'Fake Mail 2' }],
    ['only the other device changed', {}, { category: 'Work' }, { category: 'Work' }],
    ['password on one side, notes on the other', { password: 'Fake-Pass-2' }, { notes: 'theirs' }, { password: 'Fake-Pass-2', notes: 'theirs' }],
    ['url on one side, category on the other', { url: 'mail.example.test' }, { category: 'Other' }, { url: 'mail.example.test', category: 'Other' }],
  ])('%s', (_, mine, theirs, expected) => {
    const { merged, conflicts } = merge(BASE, { ...BASE, ...mine }, { ...BASE, ...theirs }, NOW);
    expect(conflicts).toEqual([]);
    expect(merged).toMatchObject({ ...BASE, ...expected });
  });

  // AC2: changed on both sides to different values is a conflict; to the same value is not.
  it('reports a field changed on both sides to different values, and only that field', () => {
    const { conflicts, merged } = merge(BASE, { ...BASE, notes: 'mine', name: 'Same' }, { ...BASE, notes: 'theirs', name: 'Same', username: 'theirs@example.test' }, NOW);
    expect(conflicts).toEqual([{ field: 'notes', mine: 'mine', theirs: 'theirs' }]);
    expect(merged).toMatchObject({ name: 'Same', username: 'theirs@example.test' });
  });

  it('treats the same new password on both sides as no conflict and keeps the old one in history once', () => {
    const mine = { ...BASE, password: 'Fake-Pass-2', history: [{ password: 'Fake-Pass-1', replacedAt: '2026-12-18T11:00:00Z' }] };
    const theirs = { ...BASE, password: 'Fake-Pass-2', history: [{ password: 'Fake-Pass-1', replacedAt: '2026-12-18T10:00:00Z' }] };
    const { conflicts, merged } = merge(BASE, mine, theirs, NOW);
    expect(conflicts).toEqual([]);
    expect(merged.password).toBe('Fake-Pass-2');
    expect(merged.history).toEqual([{ password: 'Fake-Pass-1', replacedAt: '2026-12-18T11:00:00Z' }]);
  });

  it('takes the later lastUsedAt and never reports it', () => {
    const { conflicts, merged } = merge(BASE, { ...BASE, lastUsedAt: '2026-12-18T09:00:00Z' }, { ...BASE, lastUsedAt: '2026-12-18T10:00:00Z' }, NOW);
    expect(conflicts).toEqual([]);
    expect(merged.lastUsedAt).toBe('2026-12-18T10:00:00Z');
  });

  it('unions both histories under the 3-item rule', () => {
    const h = (p: string, d: string) => ({ password: p, replacedAt: `2026-12-${d}T00:00:00Z` });
    const { merged } = merge(BASE, { ...BASE, history: [h('Fake-A', '17'), h('Fake-B', '10')] }, { ...BASE, history: [h('Fake-C', '16'), h('Fake-D', '15')] }, NOW);
    expect(merged.history).toEqual([h('Fake-A', '17'), h('Fake-C', '16'), h('Fake-D', '15')]);
  });
});

describe('resolve', () => {
  const both = () => merge(BASE, { ...BASE, password: 'Fake-Mine', notes: 'mine' }, { ...BASE, password: 'Fake-Theirs', notes: 'theirs' }, NOW);

  // AC3: the password not picked goes to history.
  it.each<['mine' | 'theirs', string, string]>([
    ['mine', 'Fake-Mine', 'Fake-Theirs'],
    ['theirs', 'Fake-Theirs', 'Fake-Mine'],
  ])('picking %s keeps %s and puts %s in history', (side, kept, other) => {
    const { merged, conflicts } = both();
    const out = resolve(merged, conflicts, { password: side, notes: 'theirs' }, AT, NOW);
    expect(out.password).toBe(kept);
    expect(out.notes).toBe('theirs');
    expect(out.history?.[0]).toEqual({ password: other, replacedAt: AT });
  });

  it('refuses to resolve while a field has no pick', () => {
    const { merged, conflicts } = both();
    expect(() => resolve(merged, conflicts, { password: 'mine' } as Partial<Record<MergeField, 'mine'>>, AT, NOW)).toThrow(/notes/);
  });
});
