// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// TPASS-146 AC2: the new password passes the rules, the breach check and the confirmation
// before anything is sent. Fake data only.

const { isBreached } = vi.hoisted(() => ({ isBreached: vi.fn(async (_pw: string) => false) }));
vi.mock('../auth/breachCheck', () => ({ isBreached }));

const { MasterPasswordChange } = await import('./MasterPasswordChange');

const CURRENT = 'Correct-Horse-Battery-42';
const NEXT = 'Purple-Lantern-Orbit-77';

function renderForm(onSubmit = vi.fn(async (): Promise<string[] | null> => [])) {
  const user = userEvent.setup();
  const onDone = vi.fn();
  render(<MasterPasswordChange onSubmit={onSubmit} onDone={onDone} onCancel={vi.fn()} />);
  const button = () => screen.getByRole('button', { name: 'Change master password' });
  const fill = async (current: string, next: string, confirm: string, code = '123456') => {
    if (current) await user.type(document.querySelector('input[name=current]')!, current);
    if (next) await user.type(document.querySelector('input[name=next]')!, next);
    if (confirm) await user.type(document.querySelector('input[name=confirm]')!, confirm);
    if (code) await user.type(document.querySelector('input[name=code]')!, code);
  };
  return { user, button, fill, onSubmit, onDone };
}

beforeEach(() => isBreached.mockReset().mockResolvedValue(false));
afterEach(cleanup);

describe('change master password form', () => {
  it('keeps the button disabled for a weak, unconfirmed or unchanged password, or without a code', async () => {
    const weak = renderForm();
    await weak.fill(CURRENT, 'short', 'short');
    expect(weak.button()).toBeDisabled();
    cleanup();

    const mismatch = renderForm();
    await mismatch.fill(CURRENT, NEXT, NEXT + 'x');
    expect(mismatch.button()).toBeDisabled();
    expect(screen.getByText('The two new passwords do not match.')).toBeInTheDocument();
    cleanup();

    const same = renderForm();
    await same.fill(CURRENT, CURRENT, CURRENT);
    expect(same.button()).toBeDisabled();
    expect(screen.getByText('The new master password must be different from the current one.')).toBeInTheDocument();
    cleanup();

    const noCode = renderForm();
    await noCode.fill(CURRENT, NEXT, NEXT, '');
    expect(noCode.button()).toBeDisabled();
    expect(isBreached).not.toHaveBeenCalled();
    expect(noCode.onSubmit).not.toHaveBeenCalled();
  });

  it('refuses a breached password before anything is sent', async () => {
    isBreached.mockResolvedValue(true);
    const f = renderForm();
    await f.fill(CURRENT, NEXT, NEXT);
    await f.user.click(f.button());
    expect(await screen.findByText('This password appears in a known data breach. Choose a different master password.')).toBeInTheDocument();
    expect(isBreached).toHaveBeenCalledWith(NEXT);
    expect(f.onSubmit).not.toHaveBeenCalled();
  });

  it('sends a good password with the current one and the code, then shows the result', async () => {
    const f = renderForm();
    await f.fill(CURRENT, NEXT, NEXT);
    await f.user.click(f.button());
    expect(await screen.findByRole('heading', { name: 'Master password changed' })).toBeInTheDocument();
    expect(f.onSubmit).toHaveBeenCalledWith(CURRENT, NEXT, '123456');
    await f.user.click(screen.getByRole('button', { name: 'Back to settings' }));
    expect(f.onDone).toHaveBeenCalled();
  });

  it('shows the error of a failed change and keeps the form for another try with a new code', async () => {
    const f = renderForm(vi.fn(async () => {
      throw new Error('Your current master password is not right.');
    }));
    await f.fill(CURRENT, NEXT, NEXT);
    await f.user.click(f.button());
    expect(await screen.findByText('Your current master password is not right.')).toBeInTheDocument();
    expect((document.querySelector('input[name=code]') as HTMLInputElement).value).toBe('');
    expect(f.button()).toBeDisabled();
  });

  it('says which steps after the change did not happen', async () => {
    const f = renderForm(vi.fn(async (): Promise<string[] | null> => ['sessions', 'email']));
    await f.fill(CURRENT, NEXT, NEXT);
    await f.user.click(f.button());
    expect(await screen.findByText('Some other devices could not be logged out. End them from Settings, under active sessions.')).toBeInTheDocument();
    expect(screen.getByText('We could not send the email about this change.')).toBeInTheDocument();
    expect(screen.queryByText(/Every other device was logged out/)).not.toBeInTheDocument();
  });

  it('does not claim other devices were logged out when the answer to the change was lost', async () => {
    const f = renderForm(vi.fn(async (): Promise<string[] | null> => ['unconfirmed']));
    await f.fill(CURRENT, NEXT, NEXT);
    await f.user.click(f.button());
    expect(await screen.findByText(/cannot confirm that other devices were logged out/)).toBeInTheDocument();
    expect(screen.queryByText(/Every other device was logged out/)).not.toBeInTheDocument();
  });
});
