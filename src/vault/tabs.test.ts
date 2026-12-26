import { createVaultKey } from '@psi-project-007/tlpass-crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { announceUnlock, listenToTabs, requestKey, setTabChannelForTests, type TabChannel } from './tabs';

// TPASS-177: lock, unlock and key requests between tabs (TLP-019). Fake data only.

const USER = 'user-fake-1';

/**
 * One in-memory channel per test, delivering to every other open end like BroadcastChannel.
 * Node cannot clone a CryptoKey, so objects pass as they are; Chromium's real cloning is
 * covered by e2e/tabs.spec.ts.
 */
let ends: Set<TabChannel>;
beforeEach(() => {
  ends = new Set();
  setTabChannelForTests(() => {
    const end: TabChannel = {
      onmessage: null,
      postMessage(message) {
        for (const other of ends) if (other !== end) queueMicrotask(() => other.onmessage?.({ data: message } as MessageEvent));
      },
      close() {
        ends.delete(end);
      },
    };
    ends.add(end);
    return end;
  });
});
const stops: (() => void)[] = [];
afterEach(() => stops.splice(0).forEach((s) => s()));

/** A non-extractable Vault Key, like the one the store holds. */
async function vaultKey(): Promise<CryptoKey> {
  const raw = await crypto.subtle.exportKey('raw', await createVaultKey());
  return crypto.subtle.importKey('raw', raw, 'AES-GCM', false, ['encrypt', 'decrypt']);
}

function tab(userId: string, key: CryptoKey | null) {
  const state = { key, locks: 0, unlocks: [] as CryptoKey[] };
  stops.push(
    listenToTabs({
      userId: () => userId,
      key: () => state.key,
      onLock: () => {
        state.locks++;
        state.key = null;
      },
      onUnlock: (k) => {
        state.unlocks.push(k);
        state.key = k;
      },
    }),
  );
  return state;
}

const send = (message: unknown) => {
  const others = [...ends];
  for (const end of others) queueMicrotask(() => end.onmessage?.({ data: message } as MessageEvent));
};

describe('tabs', () => {
  it('a lock locks every unlocked tab (AC1)', async () => {
    const k = await vaultKey();
    const a = tab(USER, k);
    const b = tab(USER, k);
    send({ type: 'lock' });
    await vi.waitFor(() => expect([a.locks, b.locks]).toEqual([1, 1]));
  });

  it('an unlock opens locked tabs of the same account with a usable, non-extractable key (AC2)', async () => {
    const k = await vaultKey();
    const same = tab(USER, null);
    const other = tab('user-fake-2', null);
    announceUnlock(USER, k);
    await vi.waitFor(() => expect(same.unlocks).toHaveLength(1));
    const got = same.unlocks[0];
    expect(got.extractable).toBe(false);
    const iv = new Uint8Array(12);
    const sealed = await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, k, new TextEncoder().encode('fake'));
    expect(new TextDecoder().decode(await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, got, sealed))).toBe('fake');
    await new Promise((r) => setTimeout(r, 50));
    expect(other.unlocks).toHaveLength(0);
  });

  it('refuses to share an extractable key', async () => {
    await expect(async () => announceUnlock(USER, await createVaultKey())).rejects.toThrow(/non-extractable/);
  });

  it('a new tab gets the key from an unlocked tab, or null after the wait', async () => {
    const k = await vaultKey();
    tab(USER, k);
    const got = await requestKey(USER);
    expect(got?.extractable).toBe(false);
    expect(await requestKey('user-fake-2', 100)).toBeNull();
  });

  it('ignores an unlock that carries raw bytes in place of a CryptoKey', async () => {
    const t = tab(USER, null);
    send({ type: 'unlock', userId: USER, key: new Uint8Array(32) });
    await new Promise((r) => setTimeout(r, 50));
    expect(t.unlocks).toHaveLength(0);
  });
});

// TLP-007: after a handover this tab needs the master password, across reloads, until a
// password opens it; an error reading the marker fails closed.
describe('password requirement after a handover', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('holds across any number of reads until a password is given', async () => {
    const { requirePassword, passwordRequired, passwordGiven } = await import('./tabs');
    vi.stubGlobal('window', { name: '' });
    expect(passwordRequired()).toBe(false);
    expect(requirePassword()).toBe(true);
    for (let reload = 0; reload < 3; reload++) expect(passwordRequired()).toBe(true);
    passwordGiven();
    expect(passwordRequired()).toBe(false);
  });

  it('leaves a name it did not set, and fails closed when the name cannot be read', async () => {
    const { passwordRequired, passwordGiven, requirePassword } = await import('./tabs');
    const w = { name: 'some-target' };
    vi.stubGlobal('window', w);
    passwordGiven();
    expect(w.name).toBe('some-target');
    vi.stubGlobal('window', {
      get name(): string {
        throw new Error('blocked');
      },
      set name(_v: string) {
        throw new Error('blocked');
      },
    });
    expect(passwordRequired()).toBe(true);
    expect(requirePassword()).toBe(false);
    expect(() => passwordGiven()).not.toThrow();
  });
});
