// @vitest-environment jsdom
import { cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CODE_REFUSED, VerifyBanner, VerifyEmail } from './AuthScreens';

afterEach(cleanup);

function setup(over: Partial<Parameters<typeof VerifyEmail>[0]> = {}) {
  const props = {
    email: 'a@example.test',
    verify: vi.fn(async () => undefined),
    resend: vi.fn(async () => undefined),
    onContinue: vi.fn(async () => undefined),
    onLogin: vi.fn(),
    ...over,
  };
  render(<VerifyEmail {...props} />);
  return { props, user: userEvent.setup() };
}

describe('verify email screen (TPASS-129)', () => {
  it('takes only digits and submits a 6-digit code, then continues', async () => {
    const { props, user } = setup();
    const box = screen.getByLabelText('Verification code');
    const verify = screen.getByRole('button', { name: 'Verify email' });
    await user.type(box, '12a3 45');
    expect(box).toHaveValue('12345');
    expect(verify).toBeDisabled();
    await user.type(box, '6');
    await user.click(verify);
    expect(props.verify).toHaveBeenCalledWith('123456');
    expect(props.onContinue).toHaveBeenCalled();
  });

  it('shows the refusal, clears the code and does not continue', async () => {
    const { props, user } = setup({ verify: vi.fn(async () => Promise.reject(new Error(CODE_REFUSED))) });
    await user.type(screen.getByLabelText('Verification code'), '000000');
    await user.click(screen.getByRole('button', { name: 'Verify email' }));
    expect(await screen.findByText(CODE_REFUSED)).toBeInTheDocument();
    expect(screen.getByLabelText('Verification code')).toHaveValue('');
    expect(props.onContinue).not.toHaveBeenCalled();
  });

  it('sends a new code with the same answer whatever the email', async () => {
    const { props, user } = setup();
    await user.click(screen.getByRole('button', { name: 'Send a new code' }));
    expect(props.resend).toHaveBeenCalled();
    expect(await screen.findByRole('status')).toHaveTextContent('If this email can be registered, a new code is on its way.');
  });
});

describe('verify banner in the vault (TPASS-129)', () => {
  it('verifies with the code, shows a refusal, and resends', async () => {
    const verify = vi.fn(async (code: string) => {
      if (code !== '123456') throw new Error(CODE_REFUSED);
    });
    const resend = vi.fn(async () => undefined);
    const onVerified = vi.fn();
    render(<VerifyBanner email="a@example.test" verify={verify} resend={resend} onVerified={onVerified} />);
    const user = userEvent.setup();
    const box = screen.getByLabelText('Verification code');
    await user.type(box, '000000');
    await user.click(screen.getByRole('button', { name: 'Verify email' }));
    expect(await screen.findByText(CODE_REFUSED)).toBeInTheDocument();
    expect(onVerified).not.toHaveBeenCalled();
    await user.click(screen.getByRole('button', { name: 'Send a new code' }));
    expect(resend).toHaveBeenCalled();
    await user.type(screen.getByLabelText('Verification code'), '123456');
    await user.click(screen.getByRole('button', { name: 'Verify email' }));
    expect(onVerified).toHaveBeenCalled();
  });
});
