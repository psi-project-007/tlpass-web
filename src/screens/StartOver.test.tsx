// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';

// TPASS-234 (TLP-042). Fake data only: made-up addresses and codes.

vi.mock('../auth/breachCheck', () => ({ isBreached: vi.fn(async () => false) }));

const { ForgotPassword } = await import('./ForgotPassword');

const EMAIL = 'startover@example.test';
const NEXT = 'Purple-Lantern-Orbit-77';

function renderFlow(onStartOver = vi.fn(async (): Promise<{ done: true } | { completesAt: string }> => ({ done: true }))) {
  const props = {
    onStart: vi.fn(async () => undefined),
    onVerify: vi.fn(async (): Promise<'mfa' | 'password'> => 'mfa'),
    onMfa: vi.fn(async () => undefined),
    onStartOver,
    onComplete: vi.fn(async () => undefined),
    onBack: vi.fn(),
  };
  render(<ForgotPassword {...props} />);
  return props;
}

const click = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const type = (selector: string, value: string) => fireEvent.change(document.querySelector(selector)!, { target: { value } });

async function toStartOver() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: EMAIL } });
  click('Send code');
  await screen.findByText(/we sent it a 6-digit code/);
  click("I don't have my recovery key");
}

afterEach(cleanup);

describe('Start over (TLP-042)', () => {
  it('warns that every entry is deleted for good and goes on only once the box is ticked', async () => {
    const p = renderFlow();
    await toStartOver();
    const warning = screen.getByRole('region', { name: 'Permanent deletion warning' });
    expect(warning.textContent).toMatch(/deletes every saved password and note in this account for good/);
    expect(warning.textContent).toMatch(/cannot be recovered/);
    type('input[name=email-code]', '123456');
    const go = screen.getByRole('button', { name: 'Delete everything and start over' }) as HTMLButtonElement;
    expect(go.disabled).toBe(true);
    fireEvent.click(screen.getByRole('checkbox', { name: /deleted for good and cannot be recovered/ }));
    expect(go.disabled).toBe(false);
    type('input[name=mfa-code]', '654321');
    click('Delete everything and start over');
    await screen.findByLabelText('New master password');
    expect(p.onStartOver).toHaveBeenCalledWith(EMAIL, '123456', '654321');
    const steps = within(screen.getByRole('list', { name: 'Steps' })).getAllByRole('listitem').map((li) => li.textContent);
    expect(steps).toEqual(['1. Email', '2. Start over', '3. New password']);

    fireEvent.change(screen.getByLabelText('New master password'), { target: { value: NEXT } });
    fireEvent.change(screen.getByLabelText('Confirm new master password'), { target: { value: NEXT } });
    click('Set new master password');
    await vi.waitFor(() => expect(p.onComplete).toHaveBeenCalledWith(NEXT));
  });

  it('without the authenticator code shows the 72-hour wait and how to cancel', async () => {
    const onStartOver = vi.fn(async () => ({ completesAt: '2026-12-22T10:00:00Z' }));
    renderFlow(onStartOver);
    await toStartOver();
    type('input[name=email-code]', '123456');
    fireEvent.click(screen.getByRole('checkbox'));
    click('Delete everything and start over');
    await screen.findByText('Reset requested');
    expect(onStartOver).toHaveBeenCalledWith(EMAIL, '123456', '');
    expect(screen.getByRole('status').textContent).toMatch(/every entry is deleted for good/);
    expect(screen.getByText(/cancel it with the link in the email/)).toBeTruthy();
  });

  it('keeps the step and shows the error when the request fails', async () => {
    renderFlow(vi.fn(async () => Promise.reject(new Error('That authenticator code did not work.'))));
    await toStartOver();
    type('input[name=email-code]', '123456');
    fireEvent.click(screen.getByRole('checkbox'));
    type('input[name=mfa-code]', '000000');
    click('Delete everything and start over');
    await screen.findByText('That authenticator code did not work.');
    expect(screen.getByRole('region', { name: 'Permanent deletion warning' })).toBeTruthy();
    expect((document.querySelector('input[name=mfa-code]') as HTMLInputElement).value).toBe('');
  });
});
