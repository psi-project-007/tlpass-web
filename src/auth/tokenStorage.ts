import type { KeyValueStorageInterface } from 'aws-amplify/utils';

/** Where the refresh token is kept between visits. */
export interface PersistentStore {
  get(key: string): Promise<string | null>;
  set(key: string, value: string): Promise<void>;
  delete(key: string): Promise<void>;
  clear(): Promise<void>;
  /** Every stored key, to find the refresh token when a new page starts (TLP-016). */
  keys(): Promise<string[]>;
}

/** Amplify names the refresh token `CognitoIdentityServiceProvider.<client>.<user>.refreshToken`. */
export function isRefreshTokenKey(key: string): boolean {
  return key.endsWith('.refreshToken');
}

/**
 * Amplify token storage for TLP-016: the refresh token goes to IndexedDB, everything else
 * (access token, ID token, user and device keys) stays in page memory and is gone when the tab closes.
 */
export class SplitTokenStorage implements KeyValueStorageInterface {
  private memory = new Map<string, string>();

  constructor(private readonly persistent: PersistentStore) {}

  async setItem(key: string, value: string): Promise<void> {
    if (isRefreshTokenKey(key)) await this.persistent.set(key, value);
    else this.memory.set(key, value);
  }

  async getItem(key: string): Promise<string | null> {
    if (isRefreshTokenKey(key)) return this.persistent.get(key);
    return this.memory.get(key) ?? null;
  }

  async removeItem(key: string): Promise<void> {
    if (isRefreshTokenKey(key)) await this.persistent.delete(key);
    else this.memory.delete(key);
  }

  async clear(): Promise<void> {
    this.memory.clear();
    await this.persistent.clear();
  }
}

const DB_NAME = 'tlpass';
const STORE = 'auth';

function request<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

/** A one-store IndexedDB database that holds only the refresh token. */
export class IndexedDbStore implements PersistentStore {
  private db: Promise<IDBDatabase> | null = null;

  private open(): Promise<IDBDatabase> {
    this.db ??= new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = () => req.result.createObjectStore(STORE);
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
    return this.db;
  }

  private async store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return (await this.open()).transaction(STORE, mode).objectStore(STORE);
  }

  async get(key: string): Promise<string | null> {
    const value = await request((await this.store('readonly')).get(key));
    return typeof value === 'string' ? value : null;
  }

  async set(key: string, value: string): Promise<void> {
    await request((await this.store('readwrite')).put(value, key));
  }

  async delete(key: string): Promise<void> {
    await request((await this.store('readwrite')).delete(key));
  }

  async clear(): Promise<void> {
    await request((await this.store('readwrite')).clear());
  }

  async keys(): Promise<string[]> {
    const keys = await request((await this.store('readonly')).getAllKeys());
    return keys.filter((k): k is string => typeof k === 'string');
  }
}

/** Deletes every stored token, whatever Amplify left behind (logout, TLP-006). */
export function clearStoredTokens(): Promise<void> {
  return new IndexedDbStore().clear();
}
