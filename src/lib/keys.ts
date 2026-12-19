import {
  DEFAULT_KDF_SETTINGS,
  createVaultKey,
  deriveMasterKey,
  deriveRecoveryKeys,
  generateRecoveryWords,
  rewrapVaultKey,
  splitKeys,
  unwrapVaultKey,
  wrapVaultKey,
  type KdfSettings,
} from '@psi-project-007/tlpass-crypto';

/** Master password + email → Auth Hash (for Cognito) and the key that wraps the Vault Key. */
export async function deriveKeys(password: string, email: string, kdf: KdfSettings = DEFAULT_KDF_SETTINGS) {
  const masterKey = (await deriveMasterKey(password, email, kdf)) as Uint8Array<ArrayBuffer>;
  return splitKeys(masterKey); // overwrites masterKey
}

/**
 * Creates the Vault Key, wraps it under the master wrapping key and a new recovery key,
 * and returns the words to show once. The Vault Key handed back is non-extractable.
 */
export async function createVault(wrappingKey: CryptoKey) {
  const words = await generateRecoveryWords();
  const recovery = await deriveRecoveryKeys(words.join(' '));
  const extractable = await createVaultKey();
  const master = await wrapVaultKey(extractable, wrappingKey);
  const slots = { master, recovery: await wrapVaultKey(extractable, recovery.slotKey) };
  const vaultKey = await unwrapVaultKey(master, wrappingKey);
  return {
    words,
    vaultKey,
    profile: { kdf: { ...DEFAULT_KDF_SETTINGS }, slots, recoveryVerifier: recovery.verifier },
  };
}

/** The recovery key's verifier (TLP-008): the only part of the 12 words that leaves the browser. */
export async function recoveryVerifier(words: string[]): Promise<string> {
  return (await deriveRecoveryKeys(words.join(' '))).verifier;
}

/**
 * A new recovery key for an existing vault (TLP-040): new words, and the Vault Key from the
 * master slot wrapped again under the words' slot key. The old words stop working once the
 * server stores this. Nothing here leaves the browser but the new slot and verifier.
 */
export async function newRecoveryKey(masterSlot: string, wrappingKey: CryptoKey) {
  const words = await generateRecoveryWords();
  const recovery = await deriveRecoveryKeys(words.join(' '));
  const recoverySlot = await rewrapVaultKey(masterSlot, wrappingKey, recovery.slotKey);
  return { words, body: { recoverySlot, verifier: recovery.verifier } };
}

/**
 * The recovery key's two halves (TLP-038): the verifier, the only part that leaves the browser,
 * and the key that opens the recovery slot.
 */
export async function recoveryKeys(words: string[]) {
  const { verifier, slotKey } = await deriveRecoveryKeys(words.join(' '));
  return { verifier, slotKey };
}

/**
 * The Vault Key from the recovery slot, wrapped again under a new master password's wrapping
 * key (TLP-038). Entries are not touched.
 */
export function recoveredMasterSlot(recoverySlot: string, slotKey: CryptoKey, newWrappingKey: CryptoKey) {
  return rewrapVaultKey(recoverySlot, slotKey, newWrappingKey);
}
