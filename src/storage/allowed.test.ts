import { describe, expect, it, vi } from 'vitest';
import { ALLOWED_INDEXED_DB, ALLOWED_LOCAL_STORAGE, enforceStorageAllowList, type BrowserStorage } from './allowed';

// TPASS-169 (TLP-016): only the allowed items stay in browser storage.

function fakeLocal(entries: Record<string, string>) {
  const data = new Map(Object.entries(entries));
  return {
    data,
    get length() {
      return data.size;
    },
    key: (i: number) => [...data.keys()][i] ?? null,
    removeItem: (k: string) => void data.delete(k),
  };
}

describe('enforceStorageAllowList', () => {
  it('keeps the device id and UI preferences and removes every other localStorage key', async () => {
    const local = fakeLocal({ 'tlpass-device-id': 'd1', 'tlpass-ui-preferences': '{}', vault: 'secret', 'amplify-x': 'y' });
    const removed = await enforceStorageAllowList([], { local, session: { clear: vi.fn() } });
    expect([...local.data.keys()]).toEqual([...ALLOWED_LOCAL_STORAGE]);
    expect(removed).toEqual(['localStorage:vault', 'localStorage:amplify-x']);
  });

  it('keeps extra keys a build allows', async () => {
    const local = fakeLocal({ 'tlpass-offline-accounts': '{}' });
    await enforceStorageAllowList(['tlpass-offline-accounts'], { local, session: { clear: vi.fn() } });
    expect([...local.data.keys()]).toEqual(['tlpass-offline-accounts']);
  });

  it('clears sessionStorage, deletes other databases, every cache and any service worker', async () => {
    const session = { clear: vi.fn() };
    const deleteDatabase = vi.fn();
    const deleteCache = vi.fn(async () => true);
    const unregister = vi.fn(async () => true);
    const storage: BrowserStorage = {
      local: fakeLocal({}),
      session,
      databases: async () => [{ name: 'tlpass' }, { name: 'old-cache-db' }],
      deleteDatabase,
      cacheKeys: async () => ['api-v1'],
      deleteCache,
      serviceWorkers: async () => [{ unregister }],
    };
    const removed = await enforceStorageAllowList([], storage);
    expect(session.clear).toHaveBeenCalled();
    expect(Object.keys(ALLOWED_INDEXED_DB)).toEqual(['tlpass']);
    expect(deleteDatabase).toHaveBeenCalledWith('old-cache-db');
    expect(deleteDatabase).not.toHaveBeenCalledWith('tlpass');
    expect(deleteCache).toHaveBeenCalledWith('api-v1');
    expect(unregister).toHaveBeenCalled();
    expect(removed.sort()).toEqual(['cache:api-v1', 'indexedDB:old-cache-db', 'serviceWorker:1']);
  });
});
