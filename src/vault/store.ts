import { DecryptError, unwrapVaultKey } from '@psi-project-007/tlpass-crypto';
import type { Profile } from '../lib/api';
import type { Entry } from '../lib/entries';
import { deriveKeys } from '../lib/keys';

/** What the screens read from the store. A new object on every change. */
export interface VaultSnapshot {
  locked: boolean;
  entries: Entry[];
}

/** The master password did not open `slots.master` (AES-GCM authentication failed). */
/**
 * The password opens only the pending slot of a master password change that stopped after
 * Cognito took the new password (TLP-007): a fresh login finishes the change.
 */
export class PendingChangeError extends Error {
  constructor() {
    super('A master password change needs a fresh login to finish.');
    this.name = 'PendingChangeError';
  }
}

export class WrongPasswordError extends Error {
  constructor() {
    super('Wrong master password.');
    this.name = 'WrongPasswordError';
  }
}

const LOCKED: VaultSnapshot = Object.freeze({ locked: true, entries: [] });

/**
 * The open vault, in memory only (TLP-013): the non-extractable Vault Key, the decrypted
 * entries and whether the vault is locked. Nothing here is written to any browser storage.
 * The profile (KDF settings and wrapped slots) is kept so that unlock needs no request.
 */
export function createVaultStore() {
  let key: CryptoKey | null = null;
  let profile: Profile | null = null;
  let snapshot: VaultSnapshot = LOCKED;
  const listeners = new Set<() => void>();

  const emit = (next: VaultSnapshot) => {
    snapshot = next;
    listeners.forEach((listener) => listener());
  };

  const store = {
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getSnapshot: () => snapshot,

    /** The open Vault Key, or null while locked. */
    get key() {
      return key;
    },
    get profile() {
      return profile;
    },
    setProfile(next: Profile | null) {
      profile = next;
    },

    /** Opens the vault with a Vault Key that cannot be exported. */
    open(vaultKey: CryptoKey, entries: Entry[] = []) {
      if (vaultKey.extractable) throw new Error('The Vault Key must be non-extractable.');
      key = vaultKey;
      emit({ locked: false, entries });
    },

    /**
     * Replaces the entries, but only while the vault is still open with `forKey`, so an answer
     * that arrives after a lock never brings decrypted data back.
     */
    setEntries(forKey: CryptoKey, update: (all: Entry[]) => Entry[]) {
      if (key === null || key !== forKey) return;
      emit({ locked: false, entries: update(snapshot.entries) });
    },

    /** Drops the Vault Key and every decrypted entry. The profile stays for the next unlock. */
    lock() {
      key = null;
      emit(LOCKED);
    },

    /** Lock and forget the profile too (logout). */
    clear() {
      profile = null;
      store.lock();
    },

    /**
     * Unlock with the master password only: derive the keys locally and unwrap `slots.master`.
     * The profile kept from login is used; after a reload it is fetched with `fetchProfile`.
     * Throws WrongPasswordError when the password does not open the slot.
     */
    async unlock(password: string, email: string, fetchProfile: () => Promise<Profile>) {
      if (!profile) profile = await fetchProfile();
      const { wrappingKey } = await deriveKeys(password, email, profile.kdf);
      let vaultKey: CryptoKey;
      try {
        vaultKey = await unwrapVaultKey(profile.slots.master, wrappingKey);
      } catch (err) {
        if (!(err instanceof DecryptError)) throw err;
        // The new password of a half-done change opens only the pending slot: not a wrong
        // password, but this resumed sign-in cannot promote it (that needs a fresh login).
        if (profile.slots.masterPending) {
          const pending = await unwrapVaultKey(profile.slots.masterPending, wrappingKey).catch(() => null);
          if (pending) throw new PendingChangeError();
        }
        throw new WrongPasswordError();
      }
      store.open(vaultKey);
      return vaultKey;
    },
  };
  return store;
}

export type VaultStore = ReturnType<typeof createVaultStore>;

/** The portal's one vault. */
export const vaultStore = createVaultStore();
