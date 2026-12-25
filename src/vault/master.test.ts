import { beforeEach, describe, expect, it, vi } from 'vitest';

// TPASS-145 note: a login tries slots.masterPending when slots.master does not open. Fake data only.

const { unwrapVaultKey, rewrapVaultKey } = vi.hoisted(() => ({ unwrapVaultKey: vi.fn(), rewrapVaultKey: vi.fn() }));
vi.mock('@psi-project-007/tlpass-crypto', () => ({ unwrapVaultKey, rewrapVaultKey }));
const { newMasterSlot, openMasterSlot } = await import('./master');

const key = {} as CryptoKey;
const vaultKey = { kind: 'vault' } as unknown as CryptoKey;

beforeEach(() => {
  unwrapVaultKey.mockReset();
  rewrapVaultKey.mockReset();
});

describe('openMasterSlot', () => {
  it('opens the master slot', async () => {
    unwrapVaultKey.mockResolvedValue(vaultKey);
    expect(await openMasterSlot({ master: 'm', masterPending: 'p' }, key)).toEqual({ vaultKey, pending: false });
    expect(unwrapVaultKey).toHaveBeenCalledTimes(1);
  });

  it('opens the pending slot when the master slot does not open, and says so', async () => {
    unwrapVaultKey.mockImplementation(async (slot: string) => {
      if (slot === 'm') throw new Error('wrong key');
      return vaultKey;
    });
    expect(await openMasterSlot({ master: 'm', masterPending: 'p' }, key)).toEqual({ vaultKey, pending: true });
  });

  it('throws when neither opens, or there is no pending slot', async () => {
    unwrapVaultKey.mockRejectedValue(new Error('wrong key'));
    await expect(openMasterSlot({ master: 'm', masterPending: 'p' }, key)).rejects.toThrow('wrong key');
    await expect(openMasterSlot({ master: 'm' }, key)).rejects.toThrow('wrong key');
    expect(unwrapVaultKey).toHaveBeenCalledTimes(3);
  });
});

it('newMasterSlot wraps the master slot again from the current key to the new one', async () => {
  rewrapVaultKey.mockResolvedValue('v1.new');
  const next = {} as CryptoKey;
  expect(await newMasterSlot('m', key, next)).toBe('v1.new');
  expect(rewrapVaultKey).toHaveBeenCalledWith('m', key, next);
});
