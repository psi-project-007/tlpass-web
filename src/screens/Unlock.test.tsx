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
  reportUnlockFailed: vi.fn(),
  reportUnlockSucceeded: vi.fn(),
  endSession: vi.fn(),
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
      reportUnlockFailed: m.reportUnlockFailed,
      reportUnlockSucceeded: m.reportUnlockSucceeded,
      endSession: m.endSession,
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
  m.reportUnlockSucceeded.mockResolvedValue(undefined);
  m.endSession.mockResolvedValue(undefined);
  m.idToken.mockResolvedValue('token');
  let left = 5;
  m.reportUnlockFailed.mockImplementation(async () => ({ attemptsLeft: --left, ended: left === 0 }));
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
    expect(await screen.findByText('Wrong master password. 4 attempts left.')).toBeInTheDocument();
    expect(m.reportUnlockFailed).toHaveBeenCalledTimes(1);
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

describe('wrong unlock limit (TPASS-175)', () => {
  it('a right password reports the success in the background, after the vault opens', async () => {
    const user = await loginAndLock();
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    expect(m.reportUnlockSucceeded).toHaveBeenCalledTimes(1);
    expect(m.reportUnlockFailed).not.toHaveBeenCalled();
  });

  it('shows the attempts the server has left, which a reload cannot reset', async () => {
    const user = await loginAndLock();
    // The server already counted 2 on an earlier page.
    m.reportUnlockFailed.mockResolvedValueOnce({ attemptsLeft: 2, ended: false });
    await unlockWith(user, 'Wrong-1');
    expect(await screen.findByText('Wrong master password. 2 attempts left.')).toBeInTheDocument();
    m.reportUnlockFailed.mockResolvedValueOnce({ attemptsLeft: 1, ended: false });
    await unlockWith(user, 'Wrong-2');
    expect(await screen.findByText('Wrong master password. 1 attempt left.')).toBeInTheDocument();
  });

  it('keeps the server\'s lower count when a later call fails', async () => {
    const user = await loginAndLock();
    // 3 counted before a reload: the server says 1 left after this one.
    m.reportUnlockFailed.mockResolvedValueOnce({ attemptsLeft: 1, ended: false });
    await unlockWith(user, 'Wrong-4');
    expect(await screen.findByText('Wrong master password. 1 attempt left.')).toBeInTheDocument();
    // The 5th call fails: the page count still logs out.
    m.reportUnlockFailed.mockRejectedValueOnce(new Error('offline'));
    await unlockWith(user, 'Wrong-5');
    await waitFor(() => expect(m.signOut).toHaveBeenCalled());
  });

  it('follows a server reset from another tab: 4 wrong here, a right unlock there, then 1 wrong here stays signed in', async () => {
    const user = await loginAndLock();
    for (let left = 4; left >= 1; left--) {
      m.reportUnlockFailed.mockResolvedValueOnce({ attemptsLeft: left, ended: false });
      await unlockWith(user, `Wrong-${5 - left}`);
    }
    // Another tab unlocked with the right password: the server count starts again.
    m.reportUnlockFailed.mockResolvedValueOnce({ attemptsLeft: 4, ended: false });
    await unlockWith(user, 'Wrong-again');
    expect(await screen.findByText('Wrong master password. 4 attempts left.')).toBeInTheDocument();
    expect(m.signOut).not.toHaveBeenCalled();
  });

  it('drops failures it could not report when another tab unlocks with the right password', async () => {
    const user = await loginAndLock();
    m.reportUnlockFailed.mockRejectedValue(new Error('offline'));
    for (let i = 1; i <= 4; i++) await unlockWith(user, `Wrong-${i}`);
    expect(await screen.findByText('Wrong master password. 1 attempt left.')).toBeInTheDocument();
    // Another tab unlocks: the 4 kept reports came before it and are not sent.
    const other = new BroadcastChannel('tlpass');
    other.postMessage({ type: 'unlocked' });
    other.close();
    await new Promise((r) => setTimeout(r, 50));
    m.reportUnlockFailed.mockReset();
    m.reportUnlockFailed.mockResolvedValue({ attemptsLeft: 4, ended: false });
    await unlockWith(user, 'Wrong-5');
    expect(await screen.findByText('Wrong master password. 4 attempts left.')).toBeInTheDocument();
    expect(m.reportUnlockFailed).toHaveBeenCalledTimes(1);
    expect(m.signOut).not.toHaveBeenCalled();
  });

  it("sends another tab's reset before its next failure, so that failure cannot overtake it", async () => {
    const user = await loginAndLock();
    // Another tab unlocked with the right password; its reset may not have reached the server.
    const other = new BroadcastChannel('tlpass');
    other.postMessage({ type: 'unlocked', reset: 'reset-from-other-tab' });
    other.close();
    await new Promise((r) => setTimeout(r, 50));
    const order: string[] = [];
    m.reportUnlockSucceeded.mockImplementation(async (id: string) => void order.push(`reset ${id}`));
    m.reportUnlockFailed.mockImplementation(async () => (order.push('failed'), { attemptsLeft: 4, ended: false }));
    await unlockWith(user, 'Wrong-1');
    expect(await screen.findByText('Wrong master password. 4 attempts left.')).toBeInTheDocument();
    expect(order).toEqual(['reset reset-from-other-tab', 'failed']);
  });

  it("keeps another tab's reset ahead of its own after a right password here", async () => {
    const user = await loginAndLock();
    const other = new BroadcastChannel('tlpass');
    other.postMessage({ type: 'unlocked', reset: 'reset-from-other-tab' });
    other.close();
    await new Promise((r) => setTimeout(r, 50));
    const sent: string[] = [];
    m.reportUnlockSucceeded.mockImplementation(async (id: string) => void sent.push(id));
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[0]).toBe('reset-from-other-tab');
  });

  it("does not count a failure that another tab's right password overtook on its way", async () => {
    const user = await loginAndLock();
    // A server that applies each reset id once, remembers the last, and does not count a
    // failure that names an older reset (stale).
    const server = { last: '', applied: new Set<string>(), counted: new Set<string>() };
    m.reportUnlockSucceeded.mockImplementation(async (id: string) => {
      if (server.applied.has(id)) return;
      server.applied.add(id);
      server.last = id;
      server.counted.clear();
    });
    let arrive!: () => void;
    let first = true;
    m.reportUnlockFailed.mockImplementation(async (attempt: string, since?: string) => {
      if (first) {
        first = false;
        await new Promise<void>((resolve) => (arrive = resolve));
      }
      if (since !== undefined && since !== server.last) {
        return { attemptsLeft: 5 - server.counted.size, ended: false, stale: true, reset: server.last };
      }
      server.counted.add(attempt);
      return { attemptsLeft: Math.max(0, 5 - server.counted.size), ended: server.counted.size >= 5 };
    });
    const wrong = unlockWith(user, 'Wrong-1');
    await waitFor(() => expect(m.reportUnlockFailed).toHaveBeenCalledTimes(1));
    // Another tab unlocks, and its reset reaches the server before this failure does.
    const other = new BroadcastChannel('tlpass');
    other.postMessage({ type: 'unlocked', reset: 'reset-from-other-tab' });
    other.close();
    await new Promise((r) => setTimeout(r, 50));
    await m.reportUnlockSucceeded('reset-from-other-tab');
    arrive();
    await wrong;
    for (let i = 2; i <= 5; i++) await unlockWith(user, `Wrong-${i}`);
    expect(await screen.findByText('Wrong master password. 1 attempt left.')).toBeInTheDocument();
    expect(server.counted.size).toBe(4);
    expect(m.signOut).not.toHaveBeenCalled();
  });

  it('takes the reset the server names when it did not know of it, and counts the failure', async () => {
    const user = await loginAndLock();
    const sent: Array<string | undefined> = [];
    m.reportUnlockFailed.mockImplementation(async (_attempt: string, since?: string) => {
      sent.push(since);
      if (since !== 'reset-from-another-device') {
        return { attemptsLeft: 5, ended: false, stale: true, reset: 'reset-from-another-device' };
      }
      return { attemptsLeft: 4, ended: false };
    });
    await unlockWith(user, 'Wrong-1');
    expect(await screen.findByText('Wrong master password. 4 attempts left.')).toBeInTheDocument();
    expect(sent).toEqual(['', 'reset-from-another-device']);
  });

  it('takes the count of a reset the server names, so a retry that fails cannot bring back older failures', async () => {
    const user = await loginAndLock();
    let count = 0;
    m.reportUnlockFailed.mockImplementation(async () => {
      count += 1;
      return { attemptsLeft: 5 - count, ended: false };
    });
    for (let i = 1; i <= 4; i++) await unlockWith(user, `Wrong-${i}`);
    expect(await screen.findByText('Wrong master password. 1 attempt left.')).toBeInTheDocument();
    // Another device unlocked: the server answers stale with a fresh allowance, then the retry
    // naming that reset gets no answer.
    m.reportUnlockFailed
      .mockResolvedValueOnce({ attemptsLeft: 5, ended: false, stale: true, reset: 'reset-from-another-device' })
      .mockRejectedValueOnce(new Error('offline'));
    await unlockWith(user, 'Wrong-5');
    expect(await screen.findByText('Wrong master password. 4 attempts left.')).toBeInTheDocument();
    expect(m.signOut).not.toHaveBeenCalled();
  });

  it('sends failures that did not reach the server with the next one, so they still count', async () => {
    const user = await loginAndLock();
    m.reportUnlockFailed.mockRejectedValue(new Error('offline'));
    for (let i = 1; i <= 4; i++) await unlockWith(user, `Wrong-${i}`);
    // Back online: the 4 kept reports go first, then this one, and the server ends the sign-in.
    let count = 0;
    m.reportUnlockFailed.mockImplementation(async () => {
      count += 1;
      return { attemptsLeft: Math.max(0, 5 - count), ended: count >= 5 };
    });
    await unlockWith(user, 'Wrong-5');
    await waitFor(() => expect(m.signOut).toHaveBeenCalled());
    expect(m.reportUnlockFailed).toHaveBeenCalledTimes(4 + 5);
  });

  it('sends a reset that did not reach the server before the next failure', async () => {
    const user = await loginAndLock();
    m.reportUnlockSucceeded.mockRejectedValueOnce(new Error('offline'));
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Lock' }));
    const order: string[] = [];
    m.reportUnlockSucceeded.mockImplementation(async () => void order.push('reset'));
    m.reportUnlockFailed.mockImplementation(async () => (order.push('failed'), { attemptsLeft: 4, ended: false }));
    await unlockWith(user, 'Wrong-1');
    expect(await screen.findByText('Wrong master password. 4 attempts left.')).toBeInTheDocument();
    expect(order).toEqual(['reset', 'failed']);
  });

  it('sends a report whose answer was lost again with the same id, so the server counts it once', async () => {
    const user = await loginAndLock();
    // A server that counts each attempt id once; the answer to the first report is lost.
    const counted = new Set<string>();
    let lose = true;
    m.reportUnlockFailed.mockImplementation(async (attempt: string) => {
      counted.add(attempt);
      if (lose) {
        lose = false;
        throw new Error('answer lost');
      }
      return { attemptsLeft: 5 - counted.size, ended: counted.size >= 5 };
    });
    for (let i = 1; i <= 4; i++) {
      await unlockWith(user, `Wrong-${i}`);
      const left = 5 - i;
      expect(await screen.findByText(`Wrong master password. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`)).toBeInTheDocument();
    }
    expect(counted.size).toBe(4);
    expect(m.signOut).not.toHaveBeenCalled();
    const ids = m.reportUnlockFailed.mock.calls.map(([id]) => id);
    expect(ids[0]).toBe(ids[1]);
    expect(new Set(ids).size).toBe(4);
  });

  it('waits for a reset that is still on its way before reporting a failure, and sends it once', async () => {
    const user = await loginAndLock();
    let arrive!: () => void;
    const order: string[] = [];
    m.reportUnlockSucceeded.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          arrive = () => {
            order.push('reset');
            resolve();
          };
        }),
    );
    m.reportUnlockFailed.mockImplementation(async () => (order.push('failed'), { attemptsLeft: 4, ended: false }));
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Lock' }));
    await unlockWith(user, 'Wrong-1');
    await new Promise((r) => setTimeout(r, 50));
    expect(order).toEqual([]);
    arrive();
    expect(await screen.findByText('Wrong master password. 4 attempts left.')).toBeInTheDocument();
    expect(order).toEqual(['reset', 'failed']);
    expect(m.reportUnlockSucceeded).toHaveBeenCalledTimes(1);
  });

  it('sends a reset whose answer was lost again with the same id, so later failures from another tab still count', async () => {
    const user = await loginAndLock();
    // A server that applies each reset id once and counts each attempt id once.
    const applied = new Set<string>();
    const counted = new Set<string>();
    let lose = true;
    m.reportUnlockSucceeded.mockImplementation(async (reset: string) => {
      if (!applied.has(reset)) {
        applied.add(reset);
        counted.clear();
      }
      if (lose) {
        lose = false;
        throw new Error('answer lost');
      }
    });
    m.reportUnlockFailed.mockImplementation(async (attempt: string) => {
      counted.add(attempt);
      return { attemptsLeft: Math.max(0, 5 - counted.size), ended: counted.size >= 5 };
    });
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Lock' }));
    // Another tab enters 4 wrong passwords.
    for (let i = 1; i <= 4; i++) counted.add(`other-tab-${i}`);
    await unlockWith(user, 'Wrong-5');
    await waitFor(() => expect(m.signOut).toHaveBeenCalled());
    const resets = m.reportUnlockSucceeded.mock.calls.map(([id]) => id);
    expect(resets).toHaveLength(2);
    expect(resets[0]).toBe(resets[1]);
  });

  it('sends a separate reset for each right password, in order', async () => {
    const user = await loginAndLock();
    const arrivals: Array<() => void> = [];
    const order: string[] = [];
    m.reportUnlockSucceeded.mockImplementation(
      (reset: string) =>
        new Promise<void>((resolve) => {
          order.push(`sent ${reset.slice(0, 8)}`);
          arrivals.push(() => {
            order.push(`done ${reset.slice(0, 8)}`);
            resolve();
          });
        }),
    );
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Lock' }));
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    // The second reset waits for the first; it is not folded into it.
    expect(m.reportUnlockSucceeded).toHaveBeenCalledTimes(1);
    arrivals[0]();
    await waitFor(() => expect(m.reportUnlockSucceeded).toHaveBeenCalledTimes(2));
    arrivals[1]();
    const [first, second] = m.reportUnlockSucceeded.mock.calls.map(([id]) => id);
    expect(first).not.toBe(second);
    await waitFor(() => expect(order).toHaveLength(4));
    expect(order).toEqual([`sent ${first.slice(0, 8)}`, `done ${first.slice(0, 8)}`, `sent ${second.slice(0, 8)}`, `done ${second.slice(0, 8)}`]);
  });

  it('logs out completely when the server ends the sign-in', async () => {
    const user = await loginAndLock();
    m.reportUnlockFailed.mockResolvedValueOnce({ attemptsLeft: 0, ended: true });
    await unlockWith(user, 'Wrong-5');
    await waitFor(() => expect(m.signOut).toHaveBeenCalled());
    expect(vaultStore.getSnapshot()).toEqual({ locked: true, entries: [] });
    expect(screen.queryByRole('heading', { name: 'Vault locked' })).toBeNull();
  });

  it('counts in the page too: 5 wrong passwords log out even when the calls fail', async () => {
    const user = await loginAndLock();
    m.reportUnlockFailed.mockRejectedValue(new Error('offline'));
    for (let i = 1; i < 5; i++) {
      await unlockWith(user, `Wrong-${i}`);
      const left = 5 - i;
      expect(await screen.findByText(`Wrong master password. ${left} ${left === 1 ? 'attempt' : 'attempts'} left.`)).toBeInTheDocument();
    }
    expect(m.signOut).not.toHaveBeenCalled();
    await unlockWith(user, 'Wrong-5');
    await waitFor(() => expect(m.signOut).toHaveBeenCalled());
  });

  it('a right password resets the page count: 4 wrong, 1 right, 4 wrong stays signed in', async () => {
    const user = await loginAndLock();
    m.reportUnlockFailed.mockRejectedValue(new Error('offline'));
    for (let i = 1; i < 5; i++) await unlockWith(user, `Wrong-${i}`);
    await unlockWith(user, PASSWORD);
    expect(await screen.findByText('Bank')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Lock' }));
    for (let i = 1; i < 5; i++) await unlockWith(user, `Wrong-${i}`);
    expect(await screen.findByText('Wrong master password. 1 attempt left.')).toBeInTheDocument();
    expect(m.signOut).not.toHaveBeenCalled();
  });

  it('the login page after that logout says why', async () => {
    window.history.replaceState(null, '', '/login?reason=wrong-unlock');
    render(
      <MemoryRouter initialEntries={['/login']}>
        <App />
      </MemoryRouter>,
    );
    expect(await screen.findByText(/Too many wrong master passwords/)).toBeInTheDocument();
    expect(screen.getByLabelText('Email')).toBeInTheDocument();
  });
});
