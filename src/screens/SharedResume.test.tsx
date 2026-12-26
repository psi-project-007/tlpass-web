// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// TPASS-177 (TLP-019): a new page resumes, gets a key from an unlocked tab, and its load
// fails. Own file: the page resumes once per module load. Fake data only.

const m = vi.hoisted(() => ({
  prelogin: vi.fn(),
  startSession: vi.fn(),
  getProfile: vi.fn(),
  listItems: vi.fn(),
  deriveKeys: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(async () => undefined),
  idToken: vi.fn(),
  confirm: vi.fn(),
  unwrapVaultKey: vi.fn(),
  decryptItem: vi.fn(),
  resume: vi.fn(),
  userId: vi.fn(),
}));

vi.mock('../lib/auth', () => {
  class AuthError extends Error {
    constructor(public readonly code: string) {
      super(code);
    }
  }
  return {
    AuthError,
    auth: { resume: m.resume, signUp: vi.fn(), signIn: m.signIn, signOut: m.signOut, idToken: m.idToken, userId: m.userId },
  };
});
vi.mock('../lib/api', () => {
  class ApiError extends Error {
    constructor(public readonly status: number, public readonly code: string) {
      super(`${status} ${code}`);
    }
  }
  return {
    ApiError,
    setUnauthorizedHandler: () => undefined,
    api: { prelogin: m.prelogin, startSession: m.startSession, getProfile: m.getProfile, listItems: m.listItems },
  };
});
const tabs = vi.hoisted(() => ({ handlers: null as null | { onLock: () => void; onUnlock: (key: CryptoKey) => void } }));
vi.mock('../vault/tabs', () => ({
  announceUnlock: vi.fn(),
  requirePassword: () => true,
  passwordRequired: () => false,
  passwordGiven: () => undefined,
  requestKey: vi.fn(async () => ({ kind: 'shared' })),
  listenToTabs: (h: { onLock: () => void; onUnlock: (key: CryptoKey) => void }) => {
    tabs.handlers = h;
    return () => undefined;
  },
}));
vi.mock('../lib/keys', () => ({ deriveKeys: m.deriveKeys, createVault: vi.fn() }));
vi.mock('../lib/entries', async (orig) => ({
  ...(await orig<typeof import('../lib/entries')>()),
  decryptItem: m.decryptItem,
}));
vi.mock('@psi-project-007/tlpass-crypto', async (orig) => ({
  ...(await orig<typeof import('@psi-project-007/tlpass-crypto')>()),
  unwrapVaultKey: m.unwrapVaultKey,
}));

const { App } = await import('../App');
const { vaultStore } = await import('../vault/store');
const { DecryptError } = await import('@psi-project-007/tlpass-crypto');

const EMAIL = 'user@example.test';
const PASSWORD = 'Correct-Horse-Battery-42';
const profile = { kdf: { iterations: 3 }, slots: { master: 'wrapped' }, settings: { autoLockMinutes: 15 } };
const entry = {
  id: 'e1',
  name: 'Bank',
  url: 'https://bank.example',
  username: 'me',
  password: 'secret',
  notes: '',
  category: 'Banking',
  version: 1,
  lastChangedAt: '2026-12-12T00:00:00Z',
};

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  vaultStore.clear();
  m.signOut.mockResolvedValue(undefined);
  m.prelogin.mockResolvedValue({ kdf: profile.kdf });
  m.deriveKeys.mockImplementation(async (password: string) => ({ authHash: 'A'.repeat(43), wrappingKey: { password } }));
  m.confirm.mockResolvedValue(undefined);
  m.signIn.mockResolvedValue({ kind: 'mfa', submit: m.confirm });
  m.startSession.mockResolvedValue({});
  m.getProfile.mockResolvedValue(profile);
  m.unwrapVaultKey.mockImplementation(async (_slot: string, wk: { password: string }) => {
    if (wk.password !== PASSWORD) throw new DecryptError();
    return { kind: 'vault', extractable: false };
  });
  m.listItems.mockResolvedValue([{ id: 'e1' }]);
  m.decryptItem.mockResolvedValue(entry);
  window.history.replaceState(null, '', '/login');
});
afterEach(cleanup);



it('a failed load after a shared key locks properly, and a later shared unlock still opens', async () => {
  m.resume.mockResolvedValue(EMAIL);
  m.userId.mockResolvedValue('user-1');
  m.listItems.mockRejectedValueOnce(new Error('offline'));
  window.history.replaceState(null, '', '/vault');
  render(
    <MemoryRouter initialEntries={['/vault']}>
      <App />
    </MemoryRouter>,
  );
  expect(await screen.findByRole('heading', { name: 'Vault locked' })).toBeInTheDocument();
  expect(vaultStore.key).toBeNull();
  await act(async () => tabs.handlers!.onUnlock({ kind: 'shared' } as unknown as CryptoKey));
  expect(await screen.findByText('Bank')).toBeInTheDocument();
});
