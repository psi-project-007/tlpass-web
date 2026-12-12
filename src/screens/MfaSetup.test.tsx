// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { toCanvas } = vi.hoisted(() => ({ toCanvas: vi.fn(async () => undefined) }));
vi.mock('qrcode', () => ({ default: { toCanvas } }));

import { MfaSetup, groupKey } from './AuthScreens';

const email = 'user@example.test';
const secret = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

describe('MfaSetup', () => {
  beforeEach(() => {
    toCanvas.mockClear();
  });
  afterEach(cleanup);

  it('draws the QR code locally from the otpauth URI', () => {
    render(<MfaSetup email={email} secret={secret} onSubmit={vi.fn()} />);
    expect(toCanvas).toHaveBeenCalledTimes(1);
    const [canvas, uri] = toCanvas.mock.calls[0] as unknown as [HTMLCanvasElement, string];
    expect(canvas).toBeInstanceOf(HTMLCanvasElement);
    expect(uri).toBe(`otpauth://totp/TLPass:user%40example.test?secret=${secret}&issuer=TLPass`);
    expect(screen.getByRole('img', { name: 'QR code for your authenticator app' })).toBe(canvas);
  });

  it('shows the key in groups of 4 and copies it without spaces', async () => {
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);
    render(<MfaSetup email={email} secret={secret} onSubmit={vi.fn()} />);
    expect(screen.getByTestId('totp-secret')).toHaveTextContent('JBSW Y3DP EHPK 3PXP JBSW Y3DP EHPK 3PXP');
    await user.click(screen.getByText("Can't scan? Enter this key instead"));
    await user.click(screen.getByRole('button', { name: 'Copy key' }));
    expect(writeText).toHaveBeenCalledWith(secret);
    expect(screen.getByRole('status')).toHaveTextContent('Key copied.');
  });

  it('keeps the same QR code and shows an error after a wrong code', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn().mockRejectedValueOnce(new Error('That code did not work. Wait for the next one and try again.'));
    render(<MfaSetup email={email} secret={secret} onSubmit={onSubmit} />);
    const canvas = screen.getByRole('img', { name: 'QR code for your authenticator app' });

    await user.type(screen.getByLabelText('6-digit code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Turn on two-step login' }));

    expect(await screen.findByText('That code did not work. Wait for the next one and try again.')).toBeInTheDocument();
    expect(onSubmit).toHaveBeenCalledWith('000000');
    expect(screen.getByRole('img', { name: 'QR code for your authenticator app' })).toBe(canvas);
    expect(toCanvas).toHaveBeenCalledTimes(1);
    expect(screen.getByLabelText('6-digit code')).toHaveValue('');

    await user.type(screen.getByLabelText('6-digit code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Turn on two-step login' }));
    expect(onSubmit).toHaveBeenLastCalledWith('123456');
  });

  it('asks for 6 digits before calling Cognito', async () => {
    const user = userEvent.setup();
    const onSubmit = vi.fn();
    render(<MfaSetup email={email} secret={secret} onSubmit={onSubmit} />);
    await user.type(screen.getByLabelText('6-digit code'), '12');
    await user.click(screen.getByRole('button', { name: 'Turn on two-step login' }));
    expect(screen.getByText('Enter the 6-digit code from your authenticator app.')).toBeInTheDocument();
    expect(onSubmit).not.toHaveBeenCalled();
  });
});

describe('groupKey', () => {
  it('groups by 4 and keeps a short tail', () => {
    expect(groupKey('ABCDEFGHIJ')).toBe('ABCD EFGH IJ');
  });
});
