// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

// TPASS-151 (TLP-008 AC3): a vault that is already open shows an MFA reset requested on another
// device at the next sync poll, with no reload, unlock or login, and drops it when the reset is
// cancelled elsewhere. A profile read that started before a cancel here cannot bring the banner
// back, and neither can a settings save made before the next poll (it reapplies the cached
// profile). Mocks follow HandoverDuringResume.test.tsx; the page resumes once per module load, so
// one test walks through every step. Fake data only.

const m = vi.hoisted(() => ({
  prelogin: vi.fn(),
  startSession: vi.fn(),
  getProfile: vi.fn(),
  listItems: vi.fn(),
  listChangedItems: vi.fn(),
  cancelPendingReset: vi.fn(),
  updateSettings: vi.fn(),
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
    api: {
      prelogin: m.prelogin,
      startSession: m.startSession,
      getProfile: m.getProfile,
      listItems: m.listItems,
      listChangedItems: m.listChangedItems,
      cancelPendingReset: m.cancelPendingReset,
      updateSettings: m.updateSettings,
    },
  };
});
const tabs = vi.hoisted(() => ({
  handlers: null as null | { onLock: () => void; onUnlock: (key: CryptoKey) => void },
  requestKey: vi.fn(),
  required: false,
  handover: null as null | ((phase: 'handover' | 'handover-done') => void),
}));
vi.mock('../auth/session', async (orig) => ({
  ...(await orig<typeof import('../auth/session')>()),
  onHandoverElsewhere: (cb: (phase: 'handover' | 'handover-done') => void) => {
    tabs.handover = cb;
    return () => undefined;
  },
}));
vi.mock('../vault/tabs', () => ({
  announceUnlock: vi.fn(),
  requirePassword: () => {
    tabs.required = true;
    return true;
  },
  passwordRequired: () => tabs.required,
  passwordGiven: () => {
    tabs.required = false;
  },
  requestKey: tabs.requestKey,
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
const { resetTime } = await import('./LostMfa');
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
  m.listChangedItems.mockResolvedValue({ items: [], cursor: '2026-12-26T00:00:00.000000Z' });
  m.cancelPendingReset.mockResolvedValue(undefined);
  m.updateSettings.mockImplementation(async (next: unknown) => next);
  window.history.replaceState(null, '', '/login');
});
afterEach(cleanup);

const BANNER = 'Two-step login reset pending';
const reset = { id: 'r1', type: 'mfa', startedAt: '2026-12-26T00:00:00Z', completesAt: '2026-12-29T00:00:00Z' };
const later = { id: 'r2', type: 'mfa', startedAt: '2026-12-27T00:00:00Z', completesAt: '2026-12-30T06:00:00Z' };
/** One sync poll, as when the tab becomes visible again. */
const poll = async () => {
  const before = m.listChangedItems.mock.calls.length;
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  await vi.waitFor(() => expect(m.listChangedItems.mock.calls.length).toBe(before + 1));
  await act(async () => undefined);
};

/** Changes auto-lock in Settings and goes back to the vault, with no poll in between. */
const saveAutoLock = async (minutes: string) => {
  const polls = m.listChangedItems.mock.calls.length;
  fireEvent.click(screen.getByRole('button', { name: 'Settings' }));
  fireEvent.change(await screen.findByRole('combobox', { name: /Lock after inactivity/ }), { target: { value: minutes } });
  await vi.waitFor(() => expect(screen.getByRole('status').textContent).toContain('Saved.'));
  fireEvent.click(screen.getByRole('button', { name: 'Back to vault' }));
  expect(await screen.findByText('Bank')).toBeInTheDocument();
  expect(m.listChangedItems.mock.calls.length).toBe(polls);
};

it('an open vault shows and drops resets made elsewhere; settings saves and stale reads cannot undo that', async () => {
  m.resume.mockResolvedValue(EMAIL);
  m.userId.mockResolvedValue('user-1');
  tabs.requestKey.mockResolvedValue({ kind: 'shared' } as unknown as CryptoKey);
  m.getProfile.mockResolvedValue({ ...profile, pendingReset: reset });
  window.history.replaceState(null, '', '/vault');
  render(
    <MemoryRouter initialEntries={['/vault']}>
      <App />
    </MemoryRouter>,
  );
  // The vault opens with a reset already pending (it is in the cached profile).
  expect(await screen.findByText('Bank')).toBeInTheDocument();
  expect(await screen.findByRole('region', { name: BANNER })).toHaveTextContent(`will be reset on ${resetTime(reset.completesAt)}`);

  // Cancelled elsewhere: the next poll drops it, and a settings save before the following poll
  // does not bring it back.
  m.getProfile.mockResolvedValue(profile);
  await poll();
  await vi.waitFor(() => expect(screen.queryByRole('region', { name: BANNER })).toBeNull());
  await saveAutoLock('30');
  expect(screen.queryByRole('region', { name: BANNER })).toBeNull();

  // Another device requests a new reset: the next poll shows it with its completion time, and a
  // settings save before the following poll keeps it (not the cached earlier state).
  m.getProfile.mockResolvedValue({ ...profile, pendingReset: later });
  await poll();
  expect(await screen.findByRole('region', { name: BANNER })).toHaveTextContent(`will be reset on ${resetTime(later.completesAt)}`);
  await saveAutoLock('5');
  expect(screen.getByRole('region', { name: BANNER })).toHaveTextContent(`will be reset on ${resetTime(later.completesAt)}`);
  m.getProfile.mockResolvedValue(profile);
  await poll();
  await vi.waitFor(() => expect(screen.queryByRole('region', { name: BANNER })).toBeNull());

  // A new reset, then a poll whose profile read is still out when this tab cancels it.
  m.getProfile.mockResolvedValue({ ...profile, pendingReset: reset });
  await poll();
  const banner = await screen.findByRole('region', { name: BANNER });
  let answer: (p: unknown) => void = () => undefined;
  m.getProfile.mockImplementationOnce(() => new Promise((resolve) => (answer = resolve)));
  const before = m.listChangedItems.mock.calls.length;
  await act(async () => document.dispatchEvent(new Event('visibilitychange')));
  await vi.waitFor(() => expect(m.listChangedItems.mock.calls.length).toBe(before + 1));
  m.getProfile.mockResolvedValue(profile);
  await act(async () => within(banner).getByRole('button', { name: 'Cancel the reset' }).click());
  await vi.waitFor(() => expect(screen.queryByRole('region', { name: BANNER })).toBeNull());
  expect(m.cancelPendingReset).toHaveBeenCalledOnce();
  await act(async () => answer({ ...profile, pendingReset: reset }));
  expect(screen.queryByRole('region', { name: BANNER })).toBeNull();
});
