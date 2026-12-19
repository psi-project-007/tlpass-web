// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';

// TPASS-224 (TLP-038). Fake data only: a published BIP-39 test vector and made-up addresses.

const { isBreached } = vi.hoisted(() => ({ isBreached: vi.fn(async (_pw: string) => false) }));
vi.mock('../auth/breachCheck', () => ({ isBreached }));

const { ForgotPassword } = await import('./ForgotPassword');

const VECTOR = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');
const EMAIL = 'forgot@example.test';
const NEXT = 'Purple-Lantern-Orbit-77';

function renderFlow(overrides: Partial<Parameters<typeof ForgotPassword>[0]> = {}) {
  const props = {
    onStart: vi.fn(async () => undefined),
    onVerify: vi.fn(async (): Promise<'mfa' | 'password'> => 'mfa'),
    onRequestWait: vi.fn(async () => '2026-12-22T10:00:00Z'),
    onMfa: vi.fn(async () => undefined),
    onComplete: vi.fn(async () => undefined),
    onBack: vi.fn(),
    ...overrides,
  };
  render(<ForgotPassword {...props} />);
  return props;
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (selector: string, value: string) => fireEvent.change(document.querySelector(selector)!, { target: { value } });

async function toKeyStep() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: EMAIL } });
  click('Send code');
  await screen.findByText(/we sent it a 6-digit code/);
}

async function enterKey() {
  type('input[name=email-code]', '123456');
  fireEvent.paste(screen.getByRole('textbox', { name: 'Word 1' }), { clipboardData: { getData: () => VECTOR.join(' ') } });
  await waitFor(() => expect((screen.getByRole('textbox', { name: 'Word 12' }) as HTMLInputElement).value).toBe('yellow'));
  // Let the checksum check finish before submitting.
  await new Promise((r) => setTimeout(r, 50));
  click('Check recovery key');
}

beforeEach(() => isBreached.mockReset().mockResolvedValue(false));
afterEach(cleanup);

describe('ForgotPassword', () => {
  it('shows each step only after the one before passed', async () => {
    const p = renderFlow();
    expect(screen.queryByRole('textbox', { name: 'Word 1' })).toBeNull();
    await toKeyStep();
    expect(p.onStart).toHaveBeenCalledWith(EMAIL);
    expect(screen.queryByLabelText('Code from your authenticator app')).toBeNull();

    await enterKey();
    await screen.findByLabelText('Code from your authenticator app');
    expect(p.onVerify).toHaveBeenCalledWith(EMAIL, '123456', VECTOR);
    expect(screen.queryByLabelText(/^New master password/)).toBeNull();

    type('input[name=mfa-code]', '654321');
    click('Check code');
    await screen.findByLabelText(/^New master password/);
    expect(p.onMfa).toHaveBeenCalledWith('654321');
    expect(p.onComplete).not.toHaveBeenCalled();
  });

  it('keeps the step and shows the error when a check fails', async () => {
    const p = renderFlow({ onVerify: vi.fn(async (): Promise<'mfa' | 'password'> => { throw new Error('That recovery key is not right.'); }) });
    await toKeyStep();
    await enterKey();
    expect(await screen.findByText('That recovery key is not right.')).toBeTruthy();
    expect(screen.queryByLabelText('Code from your authenticator app')).toBeNull();
    expect(p.onMfa).not.toHaveBeenCalled();
  });

  // TPASS-228 (TLP-039): the authenticator is lost too.
  it('requests a timed recovery from the authenticator step and shows when it completes and how to cancel', async () => {
    const p = renderFlow();
    await toKeyStep();
    await enterKey();
    await screen.findByLabelText('Code from your authenticator app');
    click('I lost my authenticator too');
    expect(await screen.findByRole('heading', { name: 'Recovery requested' })).toBeTruthy();
    expect(p.onRequestWait).toHaveBeenCalled();
    expect(p.onMfa).not.toHaveBeenCalled();
    expect(screen.getByRole('status').textContent).toMatch(/On .*2026.* we email you that you can finish/);
    expect(screen.getByText(/cancel it with the link in the email/)).toBeTruthy();
  });

  it('goes straight to the new password once the wait is over', async () => {
    renderFlow({ onVerify: vi.fn(async (): Promise<'mfa' | 'password'> => 'password') });
    await toKeyStep();
    await enterKey();
    await screen.findByLabelText(/^New master password/);
    expect(screen.queryByLabelText('Code from your authenticator app')).toBeNull();
  });

  // TPASS-224 AC2: the new password passes checkRules, isBreached and the confirmation.
  it('sends a new password only when it meets the rules, is confirmed and is not breached', async () => {
    const p = renderFlow();
    await toKeyStep();
    await enterKey();
    await screen.findByLabelText('Code from your authenticator app');
    type('input[name=mfa-code]', '654321');
    click('Check code');
    await screen.findByLabelText(/^New master password/);
    const button = () => screen.getByRole('button', { name: 'Set new master password' });

    type('input[name=next]', 'short');
    type('input[name=confirm]', 'short');
    expect(button()).toBeDisabled();

    type('input[name=next]', NEXT);
    type('input[name=confirm]', NEXT + 'x');
    expect(button()).toBeDisabled();
    expect(screen.getByText('The two passwords do not match.')).toBeTruthy();

    type('input[name=confirm]', NEXT);
    isBreached.mockResolvedValueOnce(true);
    click('Set new master password');
    expect(await screen.findByText(/appears in a known data breach/)).toBeTruthy();
    expect(p.onComplete).not.toHaveBeenCalled();

    click('Set new master password');
    await waitFor(() => expect(p.onComplete).toHaveBeenCalledWith(NEXT));
    expect(isBreached).toHaveBeenLastCalledWith(NEXT);
  });

  it('keeps asking for a new code available after a resend, once a minute', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const p = renderFlow();
      await toKeyStep();
      click('Send a new code');
      await screen.findByText(/A new code is on its way/);
      expect(p.onStart).toHaveBeenCalledTimes(2);
      const again = () => screen.getByRole('button', { name: /^Send another code/ });
      expect(again()).toBeDisabled();
      await vi.advanceTimersByTimeAsync(61_000);
      await waitFor(() => expect(again()).toBeEnabled());
      expect(again()).toHaveTextContent('Send another code');
      fireEvent.click(again());
      await waitFor(() => expect(p.onStart).toHaveBeenCalledTimes(3));
    } finally {
      vi.useRealTimers();
    }
  });
});
