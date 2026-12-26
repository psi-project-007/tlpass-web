// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TPASS-177 (TLP-019): opening this tab with a key another tab shared. Fake data only.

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
}));

vi.mock('../lib/auth', () => {
  class AuthError extends Error {
    constructor(public readonly code: string) {
      super(code);
    }
  }
  return {
    AuthError,
    auth: { resume: vi.fn(async () => null), signUp: vi.fn(), signIn: m.signIn, signOut: m.signOut, idToken: m.idToken, userId: vi.fn(async () => 'user-1') },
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
  requestKey: vi.fn(async () => null),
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


async function loginAndLock() {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/login']}>
      <App />
    </MemoryRouter>,
  );
  await user.type(screen.getByLabelText('Email'), EMAIL);
  await user.type(document.querySelector('input[name=master]')!, PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.type(await screen.findByLabelText('6-digit code'), '123456');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(await screen.findByText('Bank')).toBeInTheDocument();
  await user.click(screen.getByRole('button', { name: 'Lock' }));
  expect(await screen.findByRole('heading', { name: 'Vault locked' })).toBeInTheDocument();
  return user;
}

const sharedKey = { kind: 'shared' } as unknown as CryptoKey;

describe('shared unlock from another tab (TPASS-177)', () => {
  it('fetches and applies the profile before opening the vault', async () => {
    const user = await loginAndLock();
    m.getProfile.mockClear();
    const saved = { ...profile, settings: { autoLockMinutes: 5, lockOnSleep: false } };
    m.getProfile.mockResolvedValue(saved);
    await act(async () => tabs.handlers!.onUnlock(sharedKey));
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    expect(m.getProfile).toHaveBeenCalledTimes(1);
    expect(vaultStore.profile?.settings).toEqual(saved.settings);
    await user.click(screen.getByRole('button', { name: 'Settings' }));
    await waitFor(() => expect((document.querySelector('select[name=autoLockMinutes]') as HTMLSelectElement).value).toBe('5'));
  });

  it('a lock that arrives while the shared unlock loads wins', async () => {
    await loginAndLock();
    let release!: (items: unknown[]) => void;
    m.listItems.mockReturnValueOnce(new Promise((r) => (release = r)));
    await act(async () => void tabs.handlers!.onUnlock(sharedKey));
    await waitFor(() => expect(m.listItems).toHaveBeenCalled());
    act(() => tabs.handlers!.onLock());
    await act(async () => release([{ id: 'e1' }]));
    expect(await screen.findByRole('heading', { name: 'Vault locked' })).toBeInTheDocument();
    expect(screen.queryByText('Bank')).toBeNull();
    expect(vaultStore.key).toBeNull();
  });

  it('a failed load locks properly and drops the key, so a later shared unlock still opens', async () => {
    await loginAndLock();
    m.listItems.mockRejectedValueOnce(new Error('offline'));
    await act(async () => tabs.handlers!.onUnlock(sharedKey));
    expect(await screen.findByRole('heading', { name: 'Vault locked' })).toBeInTheDocument();
    expect(vaultStore.key).toBeNull();
    await act(async () => tabs.handlers!.onUnlock(sharedKey));
    expect(await screen.findByText('Bank')).toBeInTheDocument();
  });

  // Codex (web #44): the tab that unlocks with the password stays locked when a lock arrives
  // while its own entries load.
  it('a lock that arrives while this tab\'s own password unlock loads wins', async () => {
    const user = await loginAndLock();
    let release!: (items: unknown[]) => void;
    m.listItems.mockReturnValueOnce(new Promise((r) => (release = r)));
    await user.type(document.querySelector('input[name=master]')!, PASSWORD);
    await user.click(screen.getByRole('button', { name: /^Unlock$/ }));
    await waitFor(() => expect(m.listItems).toHaveBeenCalledTimes(2));
    act(() => tabs.handlers!.onLock());
    await act(async () => release([{ id: 'e1' }]));
    expect(await screen.findByRole('heading', { name: 'Vault locked' })).toBeInTheDocument();
    expect(screen.queryByText('Bank')).toBeNull();
    expect(vaultStore.key).toBeNull();
  });

  it('a lock that arrives while the login loads the vault wins', async () => {
    const user = userEvent.setup();
    let release!: (items: unknown[]) => void;
    m.listItems.mockReturnValueOnce(new Promise((r) => (release = r)));
    render(
      <MemoryRouter initialEntries={['/login']}>
        <App />
      </MemoryRouter>,
    );
    await user.type(screen.getByLabelText('Email'), EMAIL);
    await user.type(document.querySelector('input[name=master]')!, PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    await user.type(await screen.findByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Log in' }));
    await waitFor(() => expect(m.listItems).toHaveBeenCalled());
    act(() => tabs.handlers!.onLock());
    await act(async () => release([{ id: 'e1' }]));
    expect(await screen.findByRole('heading', { name: 'Vault locked' })).toBeInTheDocument();
    expect(screen.queryByText('Bank')).toBeNull();
    expect(vaultStore.key).toBeNull();
  });
});
