// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { DeleteAccount, Goodbye } from './DeleteAccount';
import { ApiError } from '../lib/api';

// TPASS-159 (TLP-011). Fake data only.
afterEach(cleanup);

function fill() {
  fireEvent.change(screen.getByLabelText(/^Master password/), { target: { value: 'Fake-Master-Password-1' } });
  fireEvent.change(screen.getByLabelText('Code from your authenticator app'), { target: { value: '123456' } });
}

describe('DeleteAccount', () => {
  it('warns first: permanent, and entries can still be viewed and copied one by one', () => {
    render(<DeleteAccount onVerify={vi.fn()} onDelete={vi.fn()} onCancel={vi.fn()} />);
    const warning = screen.getByRole('region', { name: 'Before you delete' });
    expect(warning.textContent).toContain('Deletion is permanent.');
    expect(warning.textContent).toContain('view or copy your entries one by one');
  });

  it('needs the master password, a code and the checkbox before anything is checked', () => {
    const onVerify = vi.fn(async () => true);
    render(<DeleteAccount onVerify={onVerify} onDelete={vi.fn()} onCancel={vi.fn()} />);
    fill();
    expect(screen.getByRole('button', { name: 'Continue' })).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox'));
    expect(screen.getByRole('button', { name: 'Continue' })).toBeEnabled();
  });

  it('asks once more after the fresh sign-in, and deletes only then', async () => {
    const onVerify = vi.fn(async () => true);
    const onDelete = vi.fn(async () => undefined);
    render(<DeleteAccount onVerify={onVerify} onDelete={onDelete} onCancel={vi.fn()} />);
    fill();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    const dialog = await screen.findByRole('alertdialog', { name: 'Delete account forever?' });
    expect(onVerify).toHaveBeenCalledWith('Fake-Master-Password-1', '123456');
    expect(onDelete).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    await waitFor(() => expect(onDelete).toHaveBeenCalled());
    expect(dialog).toBeTruthy();
  });

  it('keeps the account from the last step, and shows a failed delete', async () => {
    const onCancel = vi.fn();
    render(<DeleteAccount onVerify={vi.fn(async () => true)} onDelete={vi.fn(async () => { throw new Error('offline'); })} onCancel={onCancel} />);
    fill();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    expect(await screen.findByText('The account could not be deleted. Check your connection and try again.')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Keep my account' }));
    expect(onCancel).toHaveBeenCalled();
  });

  it('goes back to the password and code when the fresh sign-in ran out', async () => {
    const onVerify = vi.fn(async () => true);
    const onDelete = vi.fn(async () => { throw new ApiError(403, 'reauth_required'); });
    render(<DeleteAccount onVerify={onVerify} onDelete={onDelete} onCancel={vi.fn()} />);
    fill();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('alertdialog');
    fireEvent.click(screen.getByRole('button', { name: 'Delete my account' }));
    expect(await screen.findByText(/more than 5 minutes since you confirmed it was you/)).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
    fill();
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    await screen.findByRole('alertdialog');
    expect(onVerify).toHaveBeenCalledTimes(2);
  });

  it('shows a wrong password and stays on the form', async () => {
    render(<DeleteAccount onVerify={vi.fn(async () => { throw new Error('Your master password is not right.'); })} onDelete={vi.fn()} onCancel={vi.fn()} />);
    fill();
    fireEvent.click(screen.getByRole('checkbox'));
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('Your master password is not right.')).toBeTruthy();
    expect(screen.queryByRole('alertdialog')).toBeNull();
  });
});

describe('Goodbye', () => {
  it('confirms the deletion and the 30-day backup window', () => {
    render(<Goodbye onSignup={vi.fn()} />);
    expect(screen.getByRole('status').textContent).toContain('removed within 30 days');
  });
});
