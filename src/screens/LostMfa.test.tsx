// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LostMfa, ResetBanner, ResetCancel, ResetCancelError } from './LostMfa';

// TPASS-151 (TLP-008). Fake data only: a published BIP-39 test vector and made-up addresses.
const VECTOR = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');
const EMAIL = 'lost@example.test';
const PASSWORD = 'Fake-Master-Password-1';
const COMPLETES = '2026-12-22T10:00:00Z';

afterEach(() => {
  cleanup();
  window.history.replaceState(null, '', '/');
});

function fill() {
  fireEvent.change(screen.getByLabelText('Email'), { target: { value: EMAIL } });
  fireEvent.change(screen.getByLabelText(/^Master password/), { target: { value: PASSWORD } });
}

describe('LostMfa', () => {
  it('offers both paths, and sends the 12 words only when they are complete and valid', async () => {
    const onSubmit = vi.fn(async () => null);
    render(<LostMfa onSubmit={onSubmit} onBack={vi.fn()} />);
    expect(screen.getByRole('radio', { name: /I have my recovery key/ })).toBeChecked();
    expect(screen.getByRole('radio', { name: /reset after 72 hours/ })).toBeTruthy();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Reset two-step login' }));
    expect(await screen.findByText('Enter your email, master password and all 12 recovery words.')).toBeTruthy();
    expect(onSubmit).not.toHaveBeenCalled();

    fill();
    const first = screen.getByRole('textbox', { name: 'Word 1' });
    fireEvent.paste(first, { clipboardData: { getData: () => VECTOR.join(' ') } });
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'Word 12' }) as HTMLInputElement).value).toBe('yellow'));
    // Let the checksum check finish before submitting.
    await new Promise((r) => setTimeout(r, 50));
    fireEvent.click(screen.getByRole('button', { name: 'Reset two-step login' }));
    await waitFor(() => expect(onSubmit).toHaveBeenCalledWith(EMAIL, PASSWORD, VECTOR));
  });

  it('requests a timed reset without the key and shows when it completes', async () => {
    const onSubmit = vi.fn(async () => COMPLETES);
    render(<LostMfa onSubmit={onSubmit} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: /reset after 72 hours/ }));
    expect(screen.queryByRole('textbox', { name: 'Word 1' })).toBeNull();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Request a reset' }));
    expect(await screen.findByRole('heading', { name: 'Reset requested' })).toBeTruthy();
    expect(onSubmit).toHaveBeenCalledWith(EMAIL, PASSWORD, null);
    expect(screen.getByRole('status').textContent).toContain('will be reset on');
  });

  it('shows the error and clears the password after a refusal', async () => {
    render(<LostMfa onSubmit={vi.fn(async () => { throw new Error('Email, master password or recovery key is not right.'); })} onBack={vi.fn()} />);
    fireEvent.click(screen.getByRole('radio', { name: /reset after 72 hours/ }));
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Request a reset' }));
    expect(await screen.findByText('Email, master password or recovery key is not right.')).toBeTruthy();
    expect((screen.getByLabelText(/^Master password/) as HTMLInputElement).value).toBe('');
  });
});

describe('ResetCancel', () => {
  it('cancels with the link from the address and then drops it from the address', async () => {
    window.history.replaceState(null, '', '/reset/cancel#user1.secret');
    const cancel = vi.fn(async () => true);
    render(<ResetCancel cancel={cancel} onLogin={vi.fn()} />);
    expect(window.location.hash).toBe('');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the reset' }));
    expect(await screen.findByRole('heading', { name: 'Reset cancelled' })).toBeTruthy();
    expect(cancel).toHaveBeenCalledWith('user1.secret');
  });

  it('says a used or unknown link is not valid', async () => {
    window.history.replaceState(null, '', '/reset/cancel#user1.used');
    render(<ResetCancel cancel={vi.fn(async () => false)} onLogin={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the reset' }));
    expect(await screen.findByRole('heading', { name: 'Link not valid' })).toBeTruthy();
  });

  it('shows that a running reset can no longer be cancelled, and not a connection error', async () => {
    window.history.replaceState(null, '', '/reset/cancel#user1.secret');
    const cancel = vi.fn(async () => {
      throw new ResetCancelError('The wait is over and the reset is running now, so it can no longer be cancelled.');
    });
    render(<ResetCancel cancel={cancel} onLogin={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the reset' }));
    expect(await screen.findByText('The wait is over and the reset is running now, so it can no longer be cancelled.')).toBeTruthy();
    expect(screen.queryByText(/Check your connection/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Cancel the reset' })).toBeNull();
  });

  it('keeps the retry for a connection failure', async () => {
    window.history.replaceState(null, '', '/reset/cancel#user1.secret');
    render(<ResetCancel cancel={vi.fn(async () => Promise.reject(new Error('offline')))} onLogin={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the reset' }));
    expect(await screen.findByText('Could not cancel. Check your connection and try again.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Cancel the reset' })).toBeTruthy();
  });

  it('without a link, says so at once', () => {
    window.history.replaceState(null, '', '/reset/cancel');
    render(<ResetCancel cancel={vi.fn()} onLogin={vi.fn()} />);
    expect(screen.getByRole('heading', { name: 'Link not valid' })).toBeTruthy();
  });
});

describe('ResetBanner', () => {
  it('shows the completion time and cancels in one click', async () => {
    const onCancel = vi.fn(async () => undefined);
    render(<ResetBanner completesAt={COMPLETES} onCancel={onCancel} />);
    expect(screen.getByRole('region', { name: 'Two-step login reset pending' }).textContent).toContain('will be reset on');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the reset' }));
    await waitFor(() => expect(onCancel).toHaveBeenCalled());
  });

  it('keeps the banner with an error when the cancel fails', async () => {
    render(<ResetBanner completesAt={COMPLETES} onCancel={vi.fn(async () => { throw new Error('offline'); })} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel the reset' }));
    expect(await screen.findByText('Could not cancel. Try again.')).toBeTruthy();
  });
});

describe('ResetBanner cancel errors', () => {
  it('says why a cancel that came too late did not go through', async () => {
    const onCancel = vi.fn(async () => {
      throw new ResetCancelError('The wait is over and the reset is running now, so it can no longer be cancelled.');
    });
    render(<ResetBanner completesAt="2026-12-19T10:00:00Z" type="recovery" onCancel={onCancel} />);
    fireEvent.click(screen.getByRole("button", { name: "Cancel the reset" }));
    expect(await screen.findByText('The wait is over and the reset is running now, so it can no longer be cancelled.')).toBeInTheDocument();
  });
});
