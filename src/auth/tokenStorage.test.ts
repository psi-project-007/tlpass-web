import { describe, expect, it } from 'vitest';
import { SplitTokenStorage, type PersistentStore } from './tokenStorage';

class MapStore implements PersistentStore {
  data = new Map<string, string>();
  async get(k: string) { return this.data.get(k) ?? null; }
  async set(k: string, v: string) { this.data.set(k, v); }
  async delete(k: string) { this.data.delete(k); }
  async clear() { this.data.clear(); }
  async keys() { return [...this.data.keys()]; }
}

const prefix = 'CognitoIdentityServiceProvider.client123.user-sub';

describe('SplitTokenStorage', () => {
  it('persists only the refresh token', async () => {
    const store = new MapStore();
    const storage = new SplitTokenStorage(store);
    await storage.setItem(`${prefix}.accessToken`, 'access');
    await storage.setItem(`${prefix}.idToken`, 'id');
    await storage.setItem(`${prefix}.refreshToken`, 'refresh');
    await storage.setItem('CognitoIdentityServiceProvider.client123.LastAuthUser', 'user-sub');

    expect([...store.data.keys()]).toEqual([`${prefix}.refreshToken`]);
    expect(await storage.getItem(`${prefix}.accessToken`)).toBe('access');
    expect(await storage.getItem(`${prefix}.idToken`)).toBe('id');
    expect(await storage.getItem(`${prefix}.refreshToken`)).toBe('refresh');
  });

  it('keeps access and ID tokens out of persistent storage across a reload', async () => {
    const store = new MapStore();
    await new SplitTokenStorage(store).setItem(`${prefix}.accessToken`, 'access');
    await new SplitTokenStorage(store).setItem(`${prefix}.refreshToken`, 'refresh');

    const reloaded = new SplitTokenStorage(store);
    expect(await reloaded.getItem(`${prefix}.accessToken`)).toBeNull();
    expect(await reloaded.getItem(`${prefix}.refreshToken`)).toBe('refresh');
  });

  it('removes and clears both places', async () => {
    const store = new MapStore();
    const storage = new SplitTokenStorage(store);
    await storage.setItem(`${prefix}.refreshToken`, 'refresh');
    await storage.setItem(`${prefix}.idToken`, 'id');
    await storage.removeItem(`${prefix}.refreshToken`);
    expect(store.data.size).toBe(0);
    await storage.setItem(`${prefix}.refreshToken`, 'refresh');
    await storage.clear();
    expect(store.data.size).toBe(0);
    expect(await storage.getItem(`${prefix}.idToken`)).toBeNull();
  });
});
