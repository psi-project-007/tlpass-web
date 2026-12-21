import { createVaultKey, encryptEntry } from '@psi-project-007/tlpass-crypto';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { StoredItem } from '../lib/api';
import { emptyEntry, type Entry } from '../lib/entries';
import { BATCH, decryptAll, splitTrash } from './load';

// TPASS-187: load and decrypt the vault on unlock. Fake data only.

const USER = 'user-0000-fake';

async function record(key: CryptoKey, n: number, extra: Partial<StoredItem> = {}): Promise<StoredItem> {
  const id = crypto.randomUUID();
  return {
    id,
    data: await encryptEntry(key, USER, id, { ...emptyEntry(), name: `Fake ${n}`, password: `pw-${n}` }),
    priority: 'low',
    lastChangedAt: '2026-12-01T00:00:00Z',
    version: 1,
    updatedAt: `2026-12-${String((n % 28) + 1).padStart(2, '0')}T00:00:00Z`,
    ...extra,
  };
}

afterEach(() => vi.restoreAllMocks());

describe('decryptAll', () => {
  it('decrypts every record in batches of 100, yielding between batches', async () => {
    const key = await createVaultKey();
    const items = await Promise.all(Array.from({ length: 250 }, (_, n) => record(key, n)));
    const yields = vi.spyOn(globalThis, 'setTimeout');
    const { entries, failed, latestUpdatedAt } = await decryptAll(key, USER, items);
    expect(BATCH).toBe(100);
    expect(entries.map((e) => e.name)).toEqual(items.map((_, n) => `Fake ${n}`));
    expect(failed).toBe(0);
    expect(yields).toHaveBeenCalledTimes(2);
    expect(latestUpdatedAt).toBe('2026-12-28T00:00:00Z');
  });

  it('skips and counts records that fail to decrypt', async () => {
    const key = await createVaultKey();
    const good = await record(key, 1);
    const otherKey = await record(await createVaultKey(), 2);
    const movedId = { ...(await record(key, 3)), id: crypto.randomUUID() };
    const { entries, failed } = await decryptAll(key, USER, [good, otherKey, movedId]);
    expect(entries.map((e) => e.name)).toEqual(['Fake 1']);
    expect(failed).toBe(2);
  });
});

describe('splitTrash', () => {
  const entry = (name: string, deletedAt?: string, purgeAt?: string): Entry => ({
    ...emptyEntry(), name, id: name, version: 1, lastChangedAt: '', updatedAt: '', deletedAt, purgeAt,
  });

  it('keeps Trash apart from the main list and hides Trash past purgeAt', () => {
    const now = new Date('2026-12-14T00:00:00Z');
    const { active, trash } = splitTrash(
      [
        entry('kept'),
        entry('in trash', '2026-12-10T00:00:00Z', '2027-01-09T00:00:00Z'),
        entry('expired', '2026-11-01T00:00:00Z', '2026-12-01T00:00:00Z'),
      ],
      now,
    );
    expect(active.map((e) => e.name)).toEqual(['kept']);
    expect(trash.map((e) => e.name)).toEqual(['in trash']);
  });
});

describe('daysLeft', () => {
  const now = new Date('2026-12-14T12:00:00Z');
  it('rounds up to whole days and never goes below 0', async () => {
    const { daysLeft } = await import('./load');
    expect(daysLeft('2027-01-13T12:00:00Z', now)).toBe(30);
    expect(daysLeft('2026-12-14T12:00:01Z', now)).toBe(1);
    expect(daysLeft('2026-12-01T00:00:00Z', now)).toBe(0);
  });
});
