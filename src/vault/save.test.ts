import { createVaultKey } from '@psi-project-007/tlpass-crypto';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type StoredItem } from '../lib/api';
import { decryptItem, emptyEntry, toRecord, type Entry, type EntryData } from '../lib/entries';
import { TOUCH_DEBOUNCE_MS, editBase, editedChangedAt, touchDebouncer, touchLastUsed } from './save';

// TPASS-195: save 'last used' without conflicts. Fake data only.

const USER = 'user-0000-fake';
const DATA: EntryData = { ...emptyEntry(), name: 'Fake Mail', password: 'Fake-Pass-1', category: 'Email' };

async function stored(key: CryptoKey, id: string, data: EntryData, version: number, lastChangedAt: string): Promise<StoredItem> {
  return { ...(await toRecord(key, USER, id, data, lastChangedAt)), version, updatedAt: '2026-12-10T00:00:00Z' };
}

/** A fake PUT /items/{id} over one stored record, with the server's version check. */
function server(initial: StoredItem) {
  let current = initial;
  const updateItem = vi.fn(async (body: Pick<StoredItem, 'id' | 'data' | 'priority' | 'lastChangedAt' | 'version'>) => {
    if (body.version !== current.version) throw new ApiError(409, 'version_conflict', { error: 'version_conflict', item: current });
    current = { ...current, ...body, version: body.version + 1 };
    return current;
  });
  return { updateItem, current: () => current };
}

describe('touchLastUsed', () => {
  it('sends one PUT with the version it read and changes only lastUsedAt', async () => {
    const key = await createVaultKey();
    const id = crypto.randomUUID();
    const item = await stored(key, id, DATA, 3, '2026-12-01T00:00:00Z');
    const entry: Entry = await decryptItem(key, USER, item);
    const srv = server(item);

    const saved = await touchLastUsed({ vaultKey: key, userId: USER, updateItem: srv.updateItem }, entry, '2026-12-14T09:00:00Z');

    expect(srv.updateItem).toHaveBeenCalledOnce();
    expect(srv.updateItem.mock.calls[0][0].version).toBe(3);
    expect(saved).toMatchObject({ ...DATA, lastUsedAt: '2026-12-14T09:00:00Z', lastChangedAt: '2026-12-01T00:00:00Z', version: 4 });
  });

  it('on 409 re-applies the newer lastUsedAt to the latest copy and retries once, keeping the other edit', async () => {
    const key = await createVaultKey();
    const id = crypto.randomUUID();
    const mine = await decryptItem(key, USER, await stored(key, id, DATA, 1, '2026-12-01T00:00:00Z'));
    // Another device changed the password and saved version 2 meanwhile.
    const theirs = await stored(key, id, { ...DATA, password: 'Fake-Pass-2', lastUsedAt: '2026-12-13T00:00:00Z' }, 2, '2026-12-12T00:00:00Z');
    const srv = server(theirs);

    const saved = await touchLastUsed({ vaultKey: key, userId: USER, updateItem: srv.updateItem }, mine, '2026-12-14T09:00:00Z');

    expect(srv.updateItem).toHaveBeenCalledTimes(2);
    expect(srv.updateItem.mock.calls[1][0].version).toBe(2);
    expect(saved).toMatchObject({ password: 'Fake-Pass-2', lastUsedAt: '2026-12-14T09:00:00Z', lastChangedAt: '2026-12-12T00:00:00Z', version: 3 });
  });

  it('keeps the later lastUsedAt when the other device used it more recently', async () => {
    const key = await createVaultKey();
    const id = crypto.randomUUID();
    const mine = await decryptItem(key, USER, await stored(key, id, DATA, 1, '2026-12-01T00:00:00Z'));
    const srv = server(await stored(key, id, { ...DATA, lastUsedAt: '2026-12-15T00:00:00Z' }, 2, '2026-12-01T00:00:00Z'));
    const saved = await touchLastUsed({ vaultKey: key, userId: USER, updateItem: srv.updateItem }, mine, '2026-12-14T09:00:00Z');
    expect(saved.lastUsedAt).toBe('2026-12-15T00:00:00Z');
  });
});

describe('touchDebouncer', () => {
  it('lets one save per entry through each minute', () => {
    let now = 0;
    const should = touchDebouncer(() => now);
    expect(should('a')).toBe(true);
    now = TOUCH_DEBOUNCE_MS - 1;
    expect(should('a')).toBe(false);
    expect(should('b')).toBe(true);
    now = TOUCH_DEBOUNCE_MS;
    expect(should('a')).toBe(true);
  });
});

describe('editBase', () => {
  const base: Entry = { ...DATA, id: 'a', version: 2, lastChangedAt: '2026-12-01T00:00:00Z', updatedAt: '2026-12-01T00:00:00Z', lastUsedAt: '2026-12-02T00:00:00Z' };

  it('keeps the base when nothing changed since', () => {
    expect(editBase(base, base)).toEqual({ version: 2, lastUsedAt: '2026-12-02T00:00:00Z' });
  });

  it("goes on top of a copy that only changed 'last used'", () => {
    const touched = { ...base, version: 3, updatedAt: '2026-12-14T00:00:00Z', lastUsedAt: '2026-12-14T00:00:00Z' };
    expect(editBase(base, touched)).toEqual({ version: 3, lastUsedAt: '2026-12-14T00:00:00Z' });
  });

  it('keeps the base, so the server reports the conflict, when anything else changed', () => {
    const edited = { ...base, version: 3, notes: 'changed elsewhere' };
    expect(editBase(base, edited)).toEqual({ version: 2, lastUsedAt: '2026-12-02T00:00:00Z' });
  });
});

describe('editedChangedAt', () => {
  const entry: Entry = { ...DATA, id: 'a', version: 1, lastChangedAt: '2026-12-01T00:00:00Z', updatedAt: '' };
  it('keeps the date when the password is unchanged', () => expect(editedChangedAt(entry, 'Fake-Pass-1')).toBe('2026-12-01T00:00:00Z'));
  it('takes a new date (now) when the password changed', () => expect(editedChangedAt(entry, 'Fake-Pass-2')).toBeUndefined());
});
