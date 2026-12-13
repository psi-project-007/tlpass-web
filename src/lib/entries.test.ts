import { DecryptError, createVaultKey } from '@psi-project-007/tlpass-crypto';
import { describe, expect, it } from 'vitest';
import type { StoredItem } from './api';
import { CATEGORIES, PRIORITY, decryptItem, hostOf, matches, safeUrl, toRecord, type Entry, type EntryData } from './entries';

describe('safeUrl', () => {
  it('adds https to a bare host', () => expect(safeUrl('mail.google.com')).toBe('https://mail.google.com/'));
  it('keeps http and https', () => expect(safeUrl('http://example.test/a')).toBe('http://example.test/a'));
  it('refuses other schemes', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('data:text/html,hi')).toBeNull();
  });
  it('returns null for empty input', () => expect(safeUrl('  ')).toBeNull());
});

describe('hostOf', () => {
  it('drops www', () => expect(hostOf('https://www.linkedin.com/feed')).toBe('linkedin.com'));
});

describe('matches', () => {
  const e = { name: 'Gmail', url: 'mail.google.com', username: 'maya', notes: 'work account' } as Entry;
  it('searches name, url, username and notes, ignoring case', () => {
    expect(matches(e, 'GMAIL')).toBe(true);
    expect(matches(e, 'google')).toBe(true);
    expect(matches(e, 'work')).toBe(true);
    expect(matches(e, 'bank')).toBe(false);
  });
});

describe('PRIORITY', () => {
  it('covers every category', () => expect(Object.keys(PRIORITY).sort()).toEqual([...CATEGORIES].sort()));

  it.each([
    ['Email', 'high'],
    ['Banking', 'high'],
    ['Social', 'medium'],
    ['Work', 'medium'],
    ['Shopping', 'low'],
    ['Other', 'low'],
  ] as const)('%s is %s', (category, priority) => expect(PRIORITY[category]).toBe(priority));
});

describe('toRecord', () => {
  // Fake data only.
  const USER = 'user-0000-fake';
  const DATA: EntryData = {
    name: 'Fake Mail',
    url: 'mail.example.test',
    username: 'demo@example.test',
    password: 'Fake-Pass-4821!',
    notes: 'تجربة',
    category: 'Banking',
  };
  const stored = (r: Awaited<ReturnType<typeof toRecord>>, id = r.id): StoredItem => ({
    ...r,
    id,
    version: 1,
    updatedAt: '2026-12-14T00:00:00Z',
  });

  it('returns id, data, lastChangedAt and priority, and round-trips through decryptItem', async () => {
    const key = await createVaultKey();
    const id = crypto.randomUUID();
    const record = await toRecord(key, USER, id, { ...DATA, ui: 'not stored' } as EntryData, '2026-12-01T10:00:00Z');

    expect(Object.keys(record).sort()).toEqual(['data', 'id', 'lastChangedAt', 'priority']);
    expect(record).toMatchObject({ id, lastChangedAt: '2026-12-01T10:00:00Z', priority: 'high' });
    expect(record.data.startsWith('v1.')).toBe(true);
    expect(record.data.includes(DATA.password)).toBe(false);

    const entry = await decryptItem(key, USER, stored(record));
    expect(entry).toMatchObject({ ...DATA, id, version: 1, lastChangedAt: '2026-12-01T10:00:00Z' });
    expect('ui' in entry).toBe(false);
  });

  it('stamps lastChangedAt with the current time in seconds when none is given', async () => {
    const record = await toRecord(await createVaultKey(), USER, crypto.randomUUID(), DATA);
    expect(record.lastChangedAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/);
    expect(Math.abs(Date.parse(record.lastChangedAt) - Date.now())).toBeLessThan(5_000);
  });

  it('fails to decrypt under another item id or another user', async () => {
    const key = await createVaultKey();
    const record = await toRecord(key, USER, crypto.randomUUID(), DATA);
    await expect(decryptItem(key, USER, stored(record, crypto.randomUUID()))).rejects.toThrow(DecryptError);
    await expect(decryptItem(key, 'user-1111-fake', stored(record))).rejects.toThrow(DecryptError);
  });
});
