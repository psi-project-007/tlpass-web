// @vitest-environment jsdom
import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TPASS-231: the new-recovery-key form auto-locks like the vault, and Cancel abandons a
// half-done step-up. Fake data only.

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
  endSession: vi.fn(async () => undefined),
  reportUnlockFailed: vi.fn(),
  reportUnlockSucceeded: vi.fn(),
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
    api: {
      prelogin: m.prelogin,
      startSession: m.startSession,
      getProfile: m.getProfile,
      listItems: m.listItems,
      endSession: m.endSession,
      reportUnlockFailed: m.reportUnlockFailed,
      reportUnlockSucceeded: m.reportUnlockSucceeded,
    },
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
const { AuthError } = await import('../lib/auth');

const EMAIL = 'user@example.test';
const PASSWORD = 'Correct-Horse-Battery-42';
const profile = { kdf: { iterations: 3 }, slots: { master: 'wrapped' }, settings: { autoLockMinutes: 1, lockOnSleep: false } };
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
  m.endSession.mockResolvedValue(undefined);
  m.idToken.mockResolvedValue('token');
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
  m.reportUnlockFailed.mockResolvedValue({ ended: false, attemptsLeft: 4 });
  m.reportUnlockSucceeded.mockResolvedValue(undefined);
  window.history.replaceState(null, '', '/login');
});
afterEach(cleanup);


async function logIn(user: ReturnType<typeof userEvent.setup>) {
  await user.type(screen.getByLabelText('Email'), EMAIL);
  await user.type(document.querySelector('input[name=master]')!, PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  await user.type(await screen.findByLabelText('6-digit code'), '123456');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
  expect(await screen.findByText('Bank')).toBeInTheDocument();
}

async function openNewKeyForm(user: ReturnType<typeof userEvent.setup>) {
  await user.click(screen.getByRole('button', { name: 'Settings' }));
  await user.click(await screen.findByRole('button', { name: 'Create a new recovery key' }));
  expect(await screen.findByLabelText('Code from your authenticator app')).toBeInTheDocument();
}

function renderApp() {
  render(
    <MemoryRouter initialEntries={['/login']}>
      <App />
    </MemoryRouter>,
  );
}

describe('new recovery key form (TPASS-231)', () => {
  it('auto-locks after the idle time, so Cancel cannot reopen the vault', async () => {
    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      renderApp();
      await logIn(user);
      await openNewKeyForm(user);
      await act(async () => void vi.advanceTimersByTime(61_000));
      expect(await screen.findByRole('heading', { name: 'Vault locked' })).toBeInTheDocument();
      expect(vaultStore.key).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('Cancel after a wrong code abandons the step-up: the next try signs in again', async () => {
    const user = userEvent.setup();
    renderApp();
    await logIn(user);
    expect(m.signIn).toHaveBeenCalledTimes(1);
    await openNewKeyForm(user);
    m.confirm.mockRejectedValueOnce(new AuthError('code'));
    await user.type(screen.getByLabelText('Master password'), PASSWORD);
    await user.type(screen.getByLabelText('Code from your authenticator app'), '000000');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/That code did not work/)).toBeInTheDocument();
    expect(m.signIn).toHaveBeenCalledTimes(2);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(await screen.findByText('Log in again to continue.')).toBeInTheDocument();
    await logIn(user);
    expect(m.signIn).toHaveBeenCalledTimes(3);

    // A new try starts its own sign-in instead of answering the old challenge.
    await openNewKeyForm(user);
    m.confirm.mockRejectedValueOnce(new AuthError('code'));
    await user.type(screen.getByLabelText('Master password'), PASSWORD);
    await user.type(screen.getByLabelText('Code from your authenticator app'), '111111');
    await user.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText(/That code did not work/)).toBeInTheDocument();
    expect(m.signIn).toHaveBeenCalledTimes(4);
  });

  it('a right unlock with an unconfirmed recovery key resets the wrong-unlock count and then asks for a fresh login (TLP-018, TLP-040)', async () => {
    const user = userEvent.setup();
    renderApp();
    await logIn(user);
    await user.click(screen.getByRole('button', { name: 'Lock' }));
    // As after a page reload: the unlock reads the profile again, and meanwhile the recovery
    // key was left unconfirmed (another device started a new one).
    act(() => vaultStore.clear());
    m.getProfile.mockResolvedValue({ ...profile, recoveryKeyRequired: true });

    for (let i = 0; i < 2; i++) {
      await user.type(await screen.findByLabelText('Master password'), 'Wrong-Password-1');
      await user.click(screen.getByRole('button', { name: 'Unlock' }));
      await vi.waitFor(() => expect(m.reportUnlockFailed).toHaveBeenCalledTimes(i + 1));
      await user.clear(screen.getByLabelText('Master password'));
    }
    await user.type(screen.getByLabelText('Master password'), PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Unlock' }));

    // Both happen: the count is reset on the server, and the vault stays closed for a fresh login.
    expect(await screen.findByText('Your recovery key is not set up yet. Log in again to finish it.')).toBeInTheDocument();
    await vi.waitFor(() => expect(m.reportUnlockSucceeded).toHaveBeenCalledOnce());
    expect(m.reportUnlockSucceeded.mock.calls[0][0]).toMatch(/^[0-9a-f-]{36}$/);
    expect(vaultStore.key).toBeNull();
    expect(screen.queryByText('Bank')).toBeNull();
  });
});
