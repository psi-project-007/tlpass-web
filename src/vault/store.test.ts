import { describe, expect, it, vi } from 'vitest';
import type { Profile } from '../lib/api';
import type { Entry } from '../lib/entries';
import { createVault, deriveKeys } from '../lib/keys';
import { newMasterSlot } from './master';
import { PendingChangeError, WrongPasswordError, createVaultStore } from './store';

// TPASS-161: the in-memory vault store, with real Argon2id and AES-GCM.

const EMAIL = 'unlock@example.test';
const PASSWORD = 'Correct-Horse-Battery-42';

async function makeProfile(): Promise<Profile> {
  const { wrappingKey } = await deriveKeys(PASSWORD, EMAIL);
  const vault = await createVault(wrappingKey);
  return { ...vault.profile, settings: { autoLockMinutes: 5 } } as unknown as Profile;
}

const entry = { id: 'e1', name: 'Bank', password: 'secret' } as unknown as Entry;

describe('vault store', () => {
  it('reports a half-done master password change instead of a wrong password (TLP-007)', async () => {
    const profile = await makeProfile();
    const NEW = 'Fake-New-Master-Password-9';
    const old = await deriveKeys(PASSWORD, EMAIL, profile.kdf);
    const next = await deriveKeys(NEW, EMAIL, profile.kdf);
    const pending = await newMasterSlot(profile.slots.master, old.wrappingKey, next.wrappingKey);
    const store = createVaultStore();
    store.setProfile({ ...profile, slots: { ...profile.slots, masterPending: pending } });
    await expect(store.unlock(NEW, EMAIL, vi.fn())).rejects.toBeInstanceOf(PendingChangeError);
    expect(store.key).toBeNull();
    await expect(store.unlock('Fake-Wrong-Password-1', EMAIL, vi.fn())).rejects.toBeInstanceOf(WrongPasswordError);
    await store.unlock(PASSWORD, EMAIL, vi.fn());
    expect(store.key).not.toBeNull();
  }, 60_000);

  it('unlocks with the master password using the profile in memory, with no request', async () => {
    const profile = await makeProfile();
    const store = createVaultStore();
    store.setProfile(profile);
    const fetchProfile = vi.fn();
    const key = await store.unlock(PASSWORD, EMAIL, fetchProfile);
    expect(fetchProfile).not.toHaveBeenCalled();
    expect(key.extractable).toBe(false);
    expect(store.key).toBe(key);
    expect(store.getSnapshot().locked).toBe(false);
  }, 30_000);

  it('fetches the profile when none is in memory (after a reload)', async () => {
    const profile = await makeProfile();
    const store = createVaultStore();
    const fetchProfile = vi.fn(async () => profile);
    await store.unlock(PASSWORD, EMAIL, fetchProfile);
    expect(fetchProfile).toHaveBeenCalledOnce();
  }, 30_000);

  it('refuses a wrong password and stays locked and empty', async () => {
    const profile = await makeProfile();
    const store = createVaultStore();
    store.setProfile(profile);
    await expect(store.unlock('Wrong-Horse-Battery-42', EMAIL, vi.fn())).rejects.toBeInstanceOf(WrongPasswordError);
    expect(store.key).toBeNull();
    expect(store.getSnapshot()).toEqual({ locked: true, entries: [] });
  }, 30_000);

  it('lock() drops the key and every decrypted entry but keeps the profile', async () => {
    const store = createVaultStore();
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    store.setProfile({} as Profile);
    store.open(key, [entry]);
    const seen = vi.fn();
    store.subscribe(seen);
    store.lock();
    expect(store.key).toBeNull();
    expect(store.getSnapshot()).toEqual({ locked: true, entries: [] });
    expect(store.profile).not.toBeNull();
    expect(seen).toHaveBeenCalledOnce();
    store.clear();
    expect(store.profile).toBeNull();
  });

  it('ignores entries that arrive after a lock', async () => {
    const store = createVaultStore();
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, false, ['encrypt', 'decrypt']);
    store.open(key);
    store.lock();
    store.setEntries(key, () => [entry]);
    expect(store.getSnapshot().entries).toEqual([]);
  });

  it('refuses a Vault Key that can be exported', async () => {
    const store = createVaultStore();
    const key = await crypto.subtle.generateKey({ name: 'AES-GCM', length: 256 }, true, ['encrypt', 'decrypt']);
    expect(() => store.open(key)).toThrow(/non-extractable/);
    expect(store.key).toBeNull();
  });
});
