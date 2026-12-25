import { rewrapVaultKey, unwrapVaultKey } from '@psi-project-007/tlpass-crypto';

/**
 * Opens the Vault Key at login (TLP-007). The master slot first; if the password does not open
 * it and a change stopped half-way left a pending slot that Cognito already holds, the pending
 * slot. `pending` tells the caller to promote it. A password that opens neither throws.
 */
export async function openMasterSlot(slots: { master: string; masterPending?: string }, wrappingKey: CryptoKey) {
  try {
    return { vaultKey: await unwrapVaultKey(slots.master, wrappingKey), pending: false };
  } catch (err) {
    if (!slots.masterPending) throw err;
    return { vaultKey: await unwrapVaultKey(slots.masterPending, wrappingKey), pending: true };
  }
}

/**
 * The Vault Key under a new master password (TLP-007): the master slot wrapped again from the
 * current wrapping key to the new one. Entries are not touched; the KDF settings stay.
 */
export async function newMasterSlot(masterSlot: string, current: CryptoKey, next: CryptoKey) {
  return rewrapVaultKey(masterSlot, current, next);
}
