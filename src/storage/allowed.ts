/**
 * TLP-016 (TPASS-169): what the portal may keep in the browser between visits. Keys and vault
 * data live in memory only, so closing the browser locks the vault.
 *
 * - IndexedDB: database `tlpass`, store `auth`, holding only the Cognito refresh token
 *   (src/auth/tokenStorage.ts).
 * - localStorage: the device id and UI preferences, under the keys below.
 * - Nothing in sessionStorage, Cache Storage or a service worker.
 * - window.name holds at most the fixed marker `tlpass:password-required` (TLP-007: this tab
 *   needs the master password after another tab changed it); never a secret.
 */
export const ALLOWED_LOCAL_STORAGE: readonly string[] = ['tlpass-device-id', 'tlpass-ui-preferences'];
export const ALLOWED_INDEXED_DB: Readonly<Record<string, readonly string[]>> = { tlpass: ['auth'] };

export interface BrowserStorage {
  local: Pick<Storage, 'length' | 'key' | 'removeItem'>;
  session: Pick<Storage, 'clear'>;
  /** indexedDB.databases() and deleteDatabase, where the browser has them. */
  databases?: () => Promise<{ name?: string }[]>;
  deleteDatabase?: (name: string) => void;
  /** Cache Storage and service worker registrations, where the browser has them. */
  cacheKeys?: () => Promise<string[]>;
  deleteCache?: (name: string) => Promise<boolean>;
  serviceWorkers?: () => Promise<readonly { unregister(): Promise<boolean> }[]>;
}

function browserStorage(): BrowserStorage {
  return {
    local: localStorage,
    session: sessionStorage,
    databases: typeof indexedDB?.databases === 'function' ? () => indexedDB.databases() : undefined,
    deleteDatabase: typeof indexedDB !== 'undefined' ? (name) => void indexedDB.deleteDatabase(name) : undefined,
    cacheKeys: typeof caches !== 'undefined' ? () => caches.keys() : undefined,
    deleteCache: typeof caches !== 'undefined' ? (name) => caches.delete(name) : undefined,
    serviceWorkers: navigator.serviceWorker ? () => navigator.serviceWorker.getRegistrations() : undefined,
  };
}

/**
 * Removes anything outside the allow-list, at start-up, before any screen shows. `extraLocal`
 * names further localStorage keys a build may keep (the offline build's fake accounts).
 * Returns what was removed, for tests.
 */
export async function enforceStorageAllowList(extraLocal: readonly string[] = [], storage: BrowserStorage = browserStorage()) {
  const removed: string[] = [];
  const allowed = new Set([...ALLOWED_LOCAL_STORAGE, ...extraLocal]);
  const keys: string[] = [];
  for (let i = 0; i < storage.local.length; i++) {
    const key = storage.local.key(i);
    if (key !== null && !allowed.has(key)) keys.push(key);
  }
  for (const key of keys) {
    storage.local.removeItem(key);
    removed.push(`localStorage:${key}`);
  }
  storage.session.clear();
  await Promise.allSettled([
    (async () => {
      if (!storage.databases || !storage.deleteDatabase) return;
      for (const { name } of await storage.databases()) {
        if (name && !(name in ALLOWED_INDEXED_DB)) {
          storage.deleteDatabase(name);
          removed.push(`indexedDB:${name}`);
        }
      }
    })(),
    (async () => {
      if (!storage.cacheKeys || !storage.deleteCache) return;
      for (const name of await storage.cacheKeys()) {
        await storage.deleteCache(name);
        removed.push(`cache:${name}`);
      }
    })(),
    (async () => {
      if (!storage.serviceWorkers) return;
      const registrations = await storage.serviceWorkers();
      await Promise.all(registrations.map((r) => r.unregister()));
      if (registrations.length) removed.push(`serviceWorker:${registrations.length}`);
    })(),
  ]);
  return removed;
}
