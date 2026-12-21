// @vitest-environment jsdom
import { act, cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation, useNavigate, type NavigateFunction } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TPASS-161: unlock with the master password only, from the profile kept in memory.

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

/** Lets a test move the router the way Back, Forward or a link would. */
const router: { navigate?: NavigateFunction; path?: string } = {};
function RouterProbe() {
  router.navigate = useNavigate();
  router.path = useLocation().pathname;
  return null;
}

/** Logs in, then locks with the Lock button. */
async function loginAndLock() {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/login']}>
      <App />
      <RouterProbe />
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
  for (const fn of Object.values(m)) fn.mockClear();
  return user;
}

async function unlockWith(user: ReturnType<typeof userEvent.setup>, password: string) {
  await user.type(document.querySelector('input[name=master]')!, password);
  await user.click(screen.getByRole('button', { name: 'Unlock' }));
}

describe('unlock screen (TPASS-161)', () => {
  it('locking drops the key and every decrypted entry', async () => {
    await loginAndLock();
    expect(vaultStore.key).toBeNull();
    expect(vaultStore.getSnapshot()).toEqual({ locked: true, entries: [] });
    expect(screen.queryByText('Bank')).toBeNull();
  });

  it('unlocks with the master password only: no code, no Cognito call, settings refreshed only after', async () => {
    const user = await loginAndLock();
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    expect(screen.queryByLabelText('6-digit code')).toBeNull();
    expect(m.signIn).not.toHaveBeenCalled();
    expect(m.confirm).not.toHaveBeenCalled();
    expect(m.prelogin).not.toHaveBeenCalled();
    // TPASS-167: the profile is fetched again only to pick up settings saved on another device,
    // after the key is unwrapped from the copy kept in memory.
    expect(m.deriveKeys).toHaveBeenCalledWith(PASSWORD, EMAIL, profile.kdf);
    expect(m.getProfile).toHaveBeenCalledTimes(1);
    expect(m.unwrapVaultKey.mock.invocationCallOrder[0]).toBeLessThan(m.getProfile.mock.invocationCallOrder[0]);
    expect(m.unwrapVaultKey).toHaveBeenCalledWith('wrapped', { password: PASSWORD });
    // Deriving and unwrapping happen before anything is fetched.
    expect(m.unwrapVaultKey.mock.invocationCallOrder[0]).toBeLessThan(m.listItems.mock.invocationCallOrder[0]);
  });

  it('a wrong password shows the error, clears the field and leaves the store empty', async () => {
    const user = await loginAndLock();
    await unlockWith(user, 'Wrong-Horse-Battery-42');
    expect(await screen.findByText('Wrong master password.')).toBeInTheDocument();
    expect(document.querySelector<HTMLInputElement>('input[name=master]')!.value).toBe('');
    expect(vaultStore.key).toBeNull();
    expect(vaultStore.getSnapshot()).toEqual({ locked: true, entries: [] });
    expect(m.listItems).not.toHaveBeenCalled();
    expect(screen.queryByText('Bank')).toBeNull();
  });

  it('Ctrl+Shift+L locks from the vault, empties the store and shows /unlock (TPASS-164)', async () => {
    const user = await loginAndLock();
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    await user.keyboard('{Control>}{Shift>}L{/Shift}{/Control}');
    expect(await screen.findByRole('heading', { name: 'Vault locked' })).toBeInTheDocument();
    expect(router.path).toBe('/unlock');
    expect(vaultStore.key).toBeNull();
    expect(vaultStore.getSnapshot()).toEqual({ locked: true, entries: [] });
    expect(screen.queryByText('Bank')).toBeNull();
  });

  it('sends a vault URL back to /unlock while locked', async () => {
    await loginAndLock();
    expect(router.path).toBe('/unlock');
    act(() => void router.navigate!('/vault'));
    await waitFor(() => expect(router.path).toBe('/unlock'));
    expect(screen.getByRole('heading', { name: 'Vault locked' })).toBeInTheDocument();
    expect(screen.queryByText('Bank')).toBeNull();
  });
});
