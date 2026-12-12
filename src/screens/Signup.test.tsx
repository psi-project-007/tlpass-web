// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { signUp, isBreached } = vi.hoisted(() => ({ signUp: vi.fn(), isBreached: vi.fn(async (_pw: string) => false) }));
vi.mock('../lib/auth', () => {
  class AuthError extends Error {
    constructor(public readonly code: string) {
      super(code);
    }
  }
  return { AuthError, auth: { resume: vi.fn(async () => null), signUp, signIn: vi.fn(), signOut: vi.fn(async () => undefined) } };
});
vi.mock('../lib/keys', () => ({
  deriveKeys: vi.fn(async () => ({ authHash: 'A'.repeat(43), wrappingKey: {} })),
  createVault: vi.fn(),
}));
vi.mock('../auth/breachCheck', () => ({ isBreached }));

const { App } = await import('../App');
const { AuthError } = await import('../lib/auth');

const GOOD = 'Correct-Horse-Battery-42';

async function fill(email: string, pw: string, confirm: string) {
  const user = userEvent.setup();
  render(
    <MemoryRouter initialEntries={['/signup']}>
      <App />
    </MemoryRouter>,
  );
  if (email) await user.type(screen.getByLabelText('Email'), email);
  if (pw) await user.type(document.querySelector('input[name=master]')!, pw);
  if (confirm) await user.type(document.querySelector('input[name=confirm]')!, confirm);
  return { user, submit: screen.getByRole('button', { name: 'Continue' }) };
}

beforeEach(() => {
  signUp.mockReset();
  isBreached.mockReset().mockResolvedValue(false);
  window.history.replaceState(null, '', '/signup');
});
afterEach(cleanup);

describe('signup screen (TPASS-123)', () => {
  it('keeps submit disabled until every rule is met', async () => {
    for (const weak of ['Short-1a', 'alllowercase-123', 'ALLUPPERCASE-123', 'No-Numbers-Here-x']) {
      const { submit } = await fill('a@example.test', weak, weak);
      expect(submit).toBeDisabled();
      cleanup();
    }
  });

  it('keeps submit disabled while the two fields differ, and sends nothing', async () => {
    const { submit, user } = await fill('a@example.test', GOOD, GOOD + 'x');
    expect(screen.getByText('The two passwords do not match.')).toBeInTheDocument();
    expect(submit).toBeDisabled();
    await user.click(submit);
    expect(signUp).not.toHaveBeenCalled();
  });

  it('shows the no-recovery warning before submit', async () => {
    await fill('', '', '');
    expect(screen.getByRole('note')).toHaveTextContent('Your master password cannot be recovered without a recovery method.');
  });

  it('rejects a breached password before Cognito', async () => {
    isBreached.mockResolvedValue(true);
    const { submit, user } = await fill('a@example.test', GOOD, GOOD);
    await user.click(submit);
    expect(await screen.findByText(/known data breach/)).toBeInTheDocument();
    expect(signUp).not.toHaveBeenCalled();
  });

  it('shows the same next screen for a new and an existing email', async () => {
    signUp.mockResolvedValue(undefined);
    let r = await fill('new@example.test', GOOD, GOOD);
    await r.user.click(r.submit);
    const fresh = await screen.findByRole('heading', { name: 'Check your inbox' });
    const freshText = fresh.closest('.card')!.textContent!.replace('new@example.test', '<email>');
    cleanup();

    signUp.mockRejectedValue(new (AuthError as unknown as new (c: string) => Error)('exists'));
    r = await fill('old@example.test', GOOD, GOOD);
    await r.user.click(r.submit);
    const existing = await screen.findByRole('heading', { name: 'Check your inbox' });
    expect(existing.closest('.card')!.textContent!.replace('old@example.test', '<email>')).toBe(freshText);
  });

  it('sends Cognito the Auth Hash, never the master password', async () => {
    signUp.mockResolvedValue(undefined);
    const { submit, user } = await fill('a@example.test', GOOD, GOOD);
    await user.click(submit);
    await screen.findByRole('heading', { name: 'Check your inbox' });
    expect(signUp).toHaveBeenCalledWith('a@example.test', 'A'.repeat(43));
    expect(JSON.stringify(signUp.mock.calls)).not.toContain(GOOD);
  });
});
