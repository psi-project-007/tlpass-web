import { deriveRecoveryKeys, unwrapVaultKey } from '@psi-project-007/tlpass-crypto';
import { describe, expect, it } from 'vitest';
import { decryptItem, emptyEntry, toRecord } from './entries';
import { createVault, deriveKeys, newRecoveryKey, recoveryVerifier } from './keys';

// TPASS-231 AC1: a new recovery slot is the master slot's Vault Key wrapped under the new
// words. Fake data only.



describe('newRecoveryKey', () => {
  it('wraps the same Vault Key under new words, and the old words open a different slot', { timeout: 30_000 }, async () => {
    const { wrappingKey } = await deriveKeys('Fake-Master-Passw0rd!', 'demo@example.test');
    const vault = await createVault(wrappingKey);
    const record = await toRecord(vault.vaultKey, 'user-fake', 'id-1', { ...emptyEntry(), name: 'Fake Mail', password: 'Fake-Pass-1' });

    const fresh = await newRecoveryKey(vault.profile.slots.master, wrappingKey);
    expect(fresh.words).toHaveLength(12);
    expect(fresh.words).not.toEqual(vault.words);
    expect(fresh.body.verifier).not.toBe(vault.profile.recoveryVerifier);

    const recovery = await deriveRecoveryKeys(fresh.words.join(' '));
    expect(recovery.verifier).toBe(fresh.body.verifier);
    // The confirmation names the words by this same verifier (TLP-040).
    expect(await recoveryVerifier(fresh.words)).toBe(fresh.body.verifier);
    expect(await recoveryVerifier(vault.words)).toBe(vault.profile.recoveryVerifier);
    const key = await unwrapVaultKey(fresh.body.recoverySlot, recovery.slotKey);
    const item = await decryptItem(key, 'user-fake', { ...record, version: 1, updatedAt: '2026-12-18T00:00:00Z' });
    expect(item.name).toBe('Fake Mail');

    const old = await deriveRecoveryKeys(vault.words.join(' '));
    await expect(unwrapVaultKey(fresh.body.recoverySlot, old.slotKey)).rejects.toThrow();
  });
});
