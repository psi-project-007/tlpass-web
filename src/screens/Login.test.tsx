// @vitest-environment jsdom
import { cleanup, render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TPASS-137: every login failure shows one general message, and the password field is cleared.

const m = vi.hoisted(() => ({
  prelogin: vi.fn(),
  startSession: vi.fn(),
  getProfile: vi.fn(),
  listItems: vi.fn(),
  deriveKeys: vi.fn(),
  signIn: vi.fn(),
  signOut: vi.fn(async () => undefined),
  confirm: vi.fn(),
  unwrapVaultKey: vi.fn(),
}));

vi.mock('../lib/auth', () => {
  class AuthError extends Error {
    constructor(public readonly code: string) {
      super(code);
    }
  }
  return {
    AuthError,
    auth: { resume: vi.fn(async () => null), signUp: vi.fn(), signIn: m.signIn, signOut: m.signOut, userId: vi.fn(async () => 'user-1') },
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
vi.mock('@psi-project-007/tlpass-crypto', async (orig) => ({
  ...(await orig<typeof import('@psi-project-007/tlpass-crypto')>()),
  unwrapVaultKey: m.unwrapVaultKey,
}));

const { App, LOGIN_FAILED } = await import('../App');
const { HUMAN_CHECK } = await import('./AuthScreens');
const { AuthError } = await import('../lib/auth');
const { ApiError } = await import('../lib/api');

const EMAIL = 'user@example.test';
const PASSWORD = 'Correct-Horse-Battery-42';
const wrappingKey = { kind: 'wrapping' };
const profile = { kdf: { iterations: 3 }, slots: { master: 'wrapped' }, settings: { autoLockMinutes: 15 } };

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.signOut.mockResolvedValue(undefined);
  m.prelogin.mockResolvedValue({ kdf: profile.kdf });
  m.deriveKeys.mockResolvedValue({ authHash: 'A'.repeat(43), wrappingKey });
  m.confirm.mockResolvedValue(undefined);
  m.signIn.mockResolvedValue({ kind: 'mfa', submit: m.confirm });
  m.startSession.mockResolvedValue({});
  m.getProfile.mockResolvedValue(profile);
  m.unwrapVaultKey.mockResolvedValue({ kind: 'vault' });
  m.listItems.mockResolvedValue([]);
  window.history.replaceState(null, '', '/login');
});
afterEach(cleanup);

async function logIn() {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/login']}>
      <App />
    </MemoryRouter>,
  );
  await user.type(screen.getByLabelText('Email'), EMAIL);
  await user.type(document.querySelector('input[name=master]')!, PASSWORD);
  await user.click(screen.getByRole('button', { name: 'Continue' }));
  return user;
}

async function enterCode(user: ReturnType<typeof userEvent.setup>) {
  const code = await screen.findByLabelText('6-digit code');
  await user.type(code, '123456');
  await user.click(screen.getByRole('button', { name: 'Log in' }));
}

/** Back on the login form with the one message and an empty password field. */
async function expectLoginFailed() {
  expect(await screen.findByText(LOGIN_FAILED)).toBeInTheDocument();
  expect(screen.getByRole('heading', { name: 'Log in' })).toBeInTheDocument();
  expect(document.querySelector<HTMLInputElement>('input[name=master]')!.value).toBe('');
}

describe('login screen (TPASS-137)', () => {
  it('opens the vault after the password and code, without asking for the password again', async () => {
    const user = await logIn();
    await enterCode(user);
    expect(await screen.findByRole('button', { name: 'Lock' })).toBeInTheDocument();
    expect(m.prelogin).toHaveBeenCalledWith(EMAIL);
    expect(m.deriveKeys).toHaveBeenCalledWith(PASSWORD, EMAIL, profile.kdf);
    expect(m.signIn).toHaveBeenCalledWith(EMAIL, 'A'.repeat(43), undefined);
    expect(m.confirm).toHaveBeenCalledWith('123456');
    expect(m.startSession.mock.invocationCallOrder[0]).toBeLessThan(m.getProfile.mock.invocationCallOrder[0]);
    expect(m.unwrapVaultKey).toHaveBeenCalledWith('wrapped', wrappingKey);
    expect(document.querySelector('input[name=master]')).toBeNull();
  });

  const passwordStep: [string, () => void][] = [
    ['an unknown email or wrong password', () => m.signIn.mockRejectedValue(new AuthError('credentials'))],
    ['a Cognito error', () => m.signIn.mockRejectedValue(new AuthError('other'))],
    ['a throttled /prelogin', () => m.prelogin.mockRejectedValue(new ApiError(429, 'throttled'))],
    ['a failed key derivation', () => m.deriveKeys.mockRejectedValue(new Error('kdf'))],
  ];
  for (const [what, fail] of passwordStep) {
    it(`shows the one message for ${what}`, async () => {
      fail();
      await logIn();
      await expectLoginFailed();
    });
  }

  it('shows the one message for a wrong code and keeps the code screen for a retry', async () => {
    m.confirm.mockRejectedValueOnce(new AuthError('code'));
    const user = await logIn();
    await enterCode(user);
    expect(await screen.findByText(LOGIN_FAILED)).toBeInTheDocument();
    expect(screen.getByLabelText<HTMLInputElement>('6-digit code').value).toBe('');
    await enterCode(user);
    expect(await screen.findByRole('button', { name: 'Lock' })).toBeInTheDocument();
  });

  const afterCode: [string, () => void][] = [
    ['an expired sign-in', () => m.confirm.mockRejectedValue(new AuthError('expired'))],
    ['a failed POST /sessions', () => m.startSession.mockRejectedValue(new ApiError(500, 'internal'))],
    ['a failed GET /profile', () => m.getProfile.mockRejectedValue(new ApiError(500, 'internal'))],
    ['a Vault Key that will not unwrap', () => m.unwrapVaultKey.mockRejectedValue(new Error('decrypt'))],
  ];
  for (const [what, fail] of afterCode) {
    it(`shows the one message and signs out for ${what}`, async () => {
      fail();
      const user = await logIn();
      await enterCode(user);
      await expectLoginFailed();
      await waitFor(() => expect(m.signOut).toHaveBeenCalled());
    });
  }
});

describe('human check after a login lock (TPASS-140)', () => {
  /** A stand-in for Cloudflare's script: each check hands out a new token at once. */
  let rendered: string[];
  beforeEach(() => {
    rendered = [];
    window.turnstile = {
      render: vi.fn((_el: HTMLElement, options: Record<string, unknown>) => {
        const token = `token-${rendered.length + 1}`;
        rendered.push(token);
        (options.callback as (t: string) => void)(token);
        return `widget-${rendered.length}`;
      }),
      remove: vi.fn(),
    };
  });
  afterEach(() => {
    delete window.turnstile;
  });

  async function retry(user: ReturnType<typeof userEvent.setup>) {
    await user.type(document.querySelector('input[name=master]')!, PASSWORD);
    await user.click(screen.getByRole('button', { name: 'Continue' }));
  }

  it('shows the check when Cognito asks for one and sends a new token with every attempt', async () => {
    m.signIn.mockRejectedValueOnce(new AuthError('check')).mockRejectedValueOnce(new AuthError('check'));
    const user = await logIn();
    expect(await screen.findByText(HUMAN_CHECK)).toBeInTheDocument();
    expect(screen.getByTestId('human-check')).toBeInTheDocument();
    expect(m.signIn).toHaveBeenLastCalledWith(EMAIL, 'A'.repeat(43), undefined);
    await waitFor(() => expect(rendered).toEqual(['token-1']));

    // Still locked: refused again, and the used token is replaced by a new check.
    await retry(user);
    expect(await screen.findByText(HUMAN_CHECK)).toBeInTheDocument();
    expect(m.signIn).toHaveBeenLastCalledWith(EMAIL, 'A'.repeat(43), 'token-1');
    await waitFor(() => expect(rendered).toEqual(['token-1', 'token-2']));
    expect(window.turnstile!.remove).toHaveBeenCalledWith('widget-1');

    // The lock is over: the next attempt with the new token goes on to the code.
    await retry(user);
    expect(m.signIn).toHaveBeenLastCalledWith(EMAIL, 'A'.repeat(43), 'token-2');
    await enterCode(user);
    expect(await screen.findByRole('button', { name: 'Lock' })).toBeInTheDocument();
  });

  it('asks to finish the check before an attempt without a token', async () => {
    m.signIn.mockRejectedValueOnce(new AuthError('check'));
    const user = await logIn();
    expect(await screen.findByText(HUMAN_CHECK)).toBeInTheDocument();
    // From now on a check hands out no token (as when it expires or fails).
    window.turnstile!.render = vi.fn(() => 'widget-x');
    const calls = m.signIn.mock.calls.length;
    // An attempt that fails before Cognito still uses the token up and mounts a new check.
    m.prelogin.mockRejectedValueOnce(new ApiError(429, 'throttled'));
    await retry(user);
    expect(await screen.findByText(LOGIN_FAILED)).toBeInTheDocument();
    await retry(user);
    expect(await screen.findByText('Complete the human check first.')).toBeInTheDocument();
    expect(m.signIn.mock.calls.length).toBe(calls);
  });

  it('keeps the one general message for a wrong password (no check)', async () => {
    m.signIn.mockRejectedValueOnce(new AuthError('credentials'));
    await logIn();
    await expectLoginFailed();
    expect(screen.queryByTestId('human-check')).toBeNull();
  });
});
