import { createVaultKey } from '@psi-project-007/tlpass-crypto';
import { describe, expect, it, vi } from 'vitest';
import { ApiError, type StoredItem } from '../lib/api';
import { decryptItem, emptyEntry, toRecord, type Entry, type EntryData } from '../lib/entries';
import { withinHistoryRule } from './entry';
import { ConflictError, MAX_MERGE_ROUNDS, TOUCH_DEBOUNCE_MS, editBase, saveEdit, savePrunedHistory, touchDebouncer, touchLastUsed } from './save';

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

// TPASS-198/199/200: an edit saves on its version, and a conflict merges field by field.
describe('saveEdit', () => {
  const NOW = new Date('2026-12-18T12:00:00Z');
  const STAMP = '2026-12-18T12:00:00Z';
  const setup = async (theirsData?: EntryData, theirsChangedAt = '2026-12-01T00:00:00Z') => {
    const key = await createVaultKey();
    const id = crypto.randomUUID();
    const base = await decryptItem(key, USER, await stored(key, id, DATA, 1, '2026-12-01T00:00:00Z'));
    const srv = server(theirsData ? await stored(key, id, theirsData, 2, theirsChangedAt) : await stored(key, id, DATA, 1, '2026-12-01T00:00:00Z'));
    const choose = vi.fn();
    const deps = { vaultKey: key, userId: USER, updateItem: srv.updateItem, choose, now: () => NOW };
    return { key, base, srv, choose, deps };
  };

  it('keeps lastChangedAt for a notes edit and moves it with a new password, keeping the old one in history', async () => {
    const { base, deps } = await setup();
    const notes = await saveEdit(deps, base, { ...base, notes: 'only notes' });
    expect(notes).toMatchObject({ notes: 'only notes', lastChangedAt: '2026-12-01T00:00:00Z', version: 2 });
    const pw = await saveEdit(deps, notes, { ...notes, password: 'Fake-Pass-2' });
    expect(pw).toMatchObject({ password: 'Fake-Pass-2', lastChangedAt: STAMP, history: [{ password: 'Fake-Pass-1', replacedAt: STAMP }] });
  });

  it('merges different fields without asking and saves on the other copy\'s version', async () => {
    const { base, srv, choose, deps } = await setup({ ...DATA, username: 'theirs@example.test' });
    const saved = await saveEdit(deps, base, { ...base, notes: 'mine' });
    expect(choose).not.toHaveBeenCalled();
    expect(srv.updateItem.mock.calls.map((c) => c[0].version)).toEqual([1, 2]);
    expect(saved).toMatchObject({ notes: 'mine', username: 'theirs@example.test', version: 3 });
  });

  it('asks only about the field changed on both sides, and the unpicked password goes to history', async () => {
    const { base, choose, deps } = await setup({ ...DATA, password: 'Fake-Theirs', username: 'theirs@example.test' }, '2026-12-17T00:00:00Z');
    choose.mockResolvedValue({ password: 'theirs' });
    const saved = await saveEdit(deps, base, { ...base, password: 'Fake-Mine' });
    expect(choose).toHaveBeenCalledWith([{ field: 'password', mine: 'Fake-Mine', theirs: 'Fake-Theirs' }]);
    expect(saved.password).toBe('Fake-Theirs');
    expect(saved.username).toBe('theirs@example.test');
    expect(saved.lastChangedAt).toBe('2026-12-17T00:00:00Z');
    expect(saved.history?.map((h) => h.password)).toEqual(['Fake-Mine', 'Fake-Pass-1']);
  });

  it('merges again when another save lands while the person picks', async () => {
    const { key, base, srv, choose, deps } = await setup({ ...DATA, notes: 'theirs 1' });
    choose.mockImplementationOnce(async () => {
      // A third save from the other device arrives while the merge screen is open.
      const now = srv.current();
      const next = await stored(key, base.id, { ...DATA, notes: 'theirs 1', name: 'Renamed' }, now.version, now.lastChangedAt);
      await srv.updateItem({ ...next, version: now.version });
      return { notes: 'mine' };
    });
    const saved = await saveEdit(deps, base, { ...base, notes: 'mine' });
    expect(choose).toHaveBeenCalledOnce();
    expect(saved).toMatchObject({ notes: 'mine', name: 'Renamed', version: 4 });
  });

  it('saves nothing when the person cancels the merge screen', async () => {
    const { base, srv, choose, deps } = await setup({ ...DATA, notes: 'theirs' });
    choose.mockResolvedValue(null);
    await expect(saveEdit(deps, base, { ...base, notes: 'mine' })).rejects.toBeInstanceOf(ConflictError);
    expect(srv.updateItem).toHaveBeenCalledOnce();
    expect(srv.current().version).toBe(2);
  });

  it('gives up after a bounded number of rounds', async () => {
    const { key, base, deps } = await setup();
    let v = 1;
    const updateItem = vi.fn(async () => {
      v += 1;
      throw new ApiError(409, 'version_conflict', { item: await stored(key, base.id, { ...DATA, notes: `other ${v}` }, v, '2026-12-01T00:00:00Z') });
    });
    await expect(saveEdit({ ...deps, updateItem, choose: async () => ({ notes: 'mine' }) }, base, { ...base, notes: 'mine' })).rejects.toBeInstanceOf(ConflictError);
    expect(updateItem).toHaveBeenCalledTimes(MAX_MERGE_ROUNDS);
  });
});

describe('savePrunedHistory', () => {
  it('saves back only entries with an expired history item, with their own version and lastChangedAt (TPASS-205 AC2)', async () => {
    const key = await createVaultKey();
    const id = crypto.randomUUID();
    const stale = { ...DATA, history: [{ password: 'Fake-Old', replacedAt: '2026-11-01T00:00:00Z' }, { password: 'Fake-Kept', replacedAt: '2026-12-10T00:00:00Z' }] };
    const entry = await decryptItem(key, USER, await stored(key, id, stale, 5, '2026-12-10T00:00:00Z'));
    const fresh = await decryptItem(key, USER, await stored(key, crypto.randomUUID(), DATA, 1, '2026-12-01T00:00:00Z'));
    const srv = server(await stored(key, id, stale, 5, '2026-12-10T00:00:00Z'));
    const saved = await savePrunedHistory({ vaultKey: key, userId: USER, updateItem: srv.updateItem }, [entry, fresh], new Date('2026-12-18T00:00:00Z'));
    expect(srv.updateItem).toHaveBeenCalledOnce();
    expect(srv.updateItem.mock.calls[0][0]).toMatchObject({ version: 5, lastChangedAt: '2026-12-10T00:00:00Z' });
    expect(saved[0].history).toEqual([{ password: 'Fake-Kept', replacedAt: '2026-12-10T00:00:00Z' }]);
  });

  it('keeps an expired password out of the shown entry and the next usage save when the clean-up save fails (TPASS-205 AC2)', async () => {
    const key = await createVaultKey();
    const id = crypto.randomUUID();
    const now = new Date('2026-12-21T00:00:00Z');
    const stale = { ...DATA, history: [{ password: 'Fake-Expired', replacedAt: '2026-11-20T00:00:00Z' }, { password: 'Fake-Recent', replacedAt: '2026-12-20T00:00:00Z' }] };
    const item = await stored(key, id, stale, 2, '2026-12-20T00:00:00Z');
    const entry = await decryptItem(key, USER, item);
    const failing = vi.fn(async () => {
      throw new ApiError(503, 'unavailable', {});
    });
    expect(await savePrunedHistory({ vaultKey: key, userId: USER, updateItem: failing }, [entry], now)).toEqual([]);

    // What the vault shows does not wait for that save.
    const [shown] = withinHistoryRule([entry], now);
    expect(shown.history).toEqual([{ password: 'Fake-Recent', replacedAt: '2026-12-20T00:00:00Z' }]);

    // A later usage save, even from a copy that still holds the expired item, leaves it out.
    const srv = server(item);
    const saved = await touchLastUsed({ vaultKey: key, userId: USER, updateItem: srv.updateItem }, entry, '2026-12-21T00:00:00Z', now);
    const sent = await decryptItem(key, USER, { ...item, ...srv.updateItem.mock.calls[0][0] });
    expect(JSON.stringify(sent)).not.toContain('Fake-Expired');
    expect(saved.history).toEqual([{ password: 'Fake-Recent', replacedAt: '2026-12-20T00:00:00Z' }]);
    expect(saved.lastUsedAt).toBe('2026-12-21T00:00:00Z');
  });
});
