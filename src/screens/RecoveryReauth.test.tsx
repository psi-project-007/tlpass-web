// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { RecoveryReauth } from './RecoveryReauth';

// TPASS-231 / TLP-040 AC1: the master password and an MFA code come first. Fake data only.

afterEach(cleanup);

const fill = (password: string, code: string) => {
  fireEvent.change(screen.getByLabelText('Master password'), { target: { value: password } });
  fireEvent.change(screen.getByLabelText('Code from your authenticator app'), { target: { value: code } });
};

describe('RecoveryReauth', () => {
  it('asks for both and sends them only when both are filled', async () => {
    const onSubmit = vi.fn().mockResolvedValue(undefined);
    render(<RecoveryReauth onSubmit={onSubmit} onCancel={vi.fn()} />);
    const go = screen.getByRole('button', { name: 'Continue' });
    expect(go).toBeDisabled();
    fill('Fake-Master-Passw0rd!', '12a34');
    expect(go).toBeDisabled();
    fill('Fake-Master-Passw0rd!', '123456');
    fireEvent.click(go);
    await vi.waitFor(() => expect(onSubmit).toHaveBeenCalledWith('Fake-Master-Passw0rd!', '123456'));
  });

  it('shows the reason a step failed and lets the person try again', async () => {
    const onSubmit = vi.fn().mockRejectedValue(new Error('That master password is not right.'));
    render(<RecoveryReauth onSubmit={onSubmit} onCancel={vi.fn()} />);
    fill('Wrong-Fake-Password', '123456');
    fireEvent.click(screen.getByRole('button', { name: 'Continue' }));
    expect(await screen.findByText('That master password is not right.')).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Continue' })).not.toBeDisabled();
  });
});
