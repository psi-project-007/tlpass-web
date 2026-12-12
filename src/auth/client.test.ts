import { beforeEach, describe, expect, it, vi } from 'vitest';

const amplify = vi.hoisted(() => ({
  configure: vi.fn(),
  setKeyValueStorage: vi.fn(),
  signIn: vi.fn(),
  signUp: vi.fn(),
  signOut: vi.fn(),
  confirmSignIn: vi.fn(),
  fetchAuthSession: vi.fn(),
}));

vi.mock('aws-amplify', () => ({ Amplify: { configure: amplify.configure } }));
vi.mock('aws-amplify/auth/cognito', () => ({
  cognitoUserPoolsTokenProvider: { setKeyValueStorage: amplify.setKeyValueStorage },
}));
vi.mock('aws-amplify/auth', () => ({
  signIn: amplify.signIn,
  signUp: amplify.signUp,
  signOut: amplify.signOut,
  confirmSignIn: amplify.confirmSignIn,
  fetchAuthSession: amplify.fetchAuthSession,
}));

import { AuthClient, AuthError, totpUri } from './client';
import { SplitTokenStorage, type PersistentStore } from './tokenStorage';

const store: PersistentStore = { get: async () => null, set: async () => {}, delete: async () => {}, clear: async () => {} };
const email = 'user@example.test';
const authHash = 'auth-hash-base64';

function named(name: string) {
  return Object.assign(new Error('cognito says no'), { name });
}

describe('AuthClient', () => {
  let client: AuthClient;

  beforeEach(() => {
    vi.clearAllMocks();
    amplify.signOut.mockResolvedValue(undefined);
    client = new AuthClient('eu-central-1_pool', 'client-id', store);
  });

  it('configures Amplify with the pool and the split token storage', () => {
    expect(amplify.configure).toHaveBeenCalledWith({ Auth: { Cognito: { userPoolId: 'eu-central-1_pool', userPoolClientId: 'client-id' } } });
    expect(amplify.setKeyValueStorage.mock.calls[0][0]).toBeInstanceOf(SplitTokenStorage);
  });

  it('signs in with SRP and returns the TOTP setup step with its key', async () => {
    amplify.signIn.mockResolvedValue({
      isSignedIn: false,
      nextStep: { signInStep: 'CONTINUE_SIGN_IN_WITH_TOTP_SETUP', totpSetupDetails: { sharedSecret: 'ABCDEFGH12345678' } },
    });
    await expect(client.signIn(email, authHash)).resolves.toEqual({ step: 'totpSetup' });
    expect(amplify.signIn).toHaveBeenCalledWith({ username: email, password: authHash, options: { authFlowType: 'USER_SRP_AUTH' } });
    expect(client.setUpTotp()).toEqual({
      secret: 'ABCDEFGH12345678',
      uri: 'otpauth://totp/TLPass:user%40example.test?secret=ABCDEFGH12345678&issuer=TLPass',
    });
  });

  it('returns the TOTP code step for an enrolled user', async () => {
    amplify.signIn.mockResolvedValue({ isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_TOTP_CODE' } });
    await expect(client.signIn(email, authHash)).resolves.toEqual({ step: 'totpCode' });
    expect(() => client.setUpTotp()).toThrow(AuthError);
  });

  it('returns done when Cognito asks for nothing more', async () => {
    amplify.signIn.mockResolvedValue({ isSignedIn: true, nextStep: { signInStep: 'DONE' } });
    await expect(client.signIn(email, authHash)).resolves.toEqual({ step: 'done' });
  });

  it('refuses any other step', async () => {
    amplify.signIn.mockResolvedValue({ isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_SMS_CODE' } });
    await expect(client.signIn(email, authHash)).rejects.toMatchObject({ code: 'other' });
  });

  it('maps a wrong password to credentials', async () => {
    amplify.signIn.mockRejectedValue(named('NotAuthorizedException'));
    await expect(client.signIn(email, authHash)).rejects.toMatchObject({ code: 'credentials' });
  });

  it('verifies TOTP setup and TOTP codes through confirmSignIn', async () => {
    amplify.confirmSignIn.mockResolvedValue({ isSignedIn: true, nextStep: { signInStep: 'DONE' } });
    await expect(client.verifyTotpSetup('123456')).resolves.toEqual({ step: 'done' });
    await expect(client.confirmTotp('654321')).resolves.toEqual({ step: 'done' });
    expect(amplify.confirmSignIn.mock.calls).toEqual([[{ challengeResponse: '123456' }], [{ challengeResponse: '654321' }]]);
  });

  it('maps a wrong code to code', async () => {
    amplify.confirmSignIn.mockRejectedValue(named('CodeMismatchException'));
    await expect(client.confirmTotp('000000')).rejects.toMatchObject({ code: 'code' });
    amplify.confirmSignIn.mockRejectedValue(named('EnableSoftwareTokenMFAException'));
    await expect(client.verifyTotpSetup('000000')).rejects.toMatchObject({ code: 'code' });
  });

  it('signs up with the email attribute and maps an existing email', async () => {
    amplify.signUp.mockResolvedValue({});
    await client.signUp(email, authHash);
    expect(amplify.signUp).toHaveBeenCalledWith({ username: email, password: authHash, options: { userAttributes: { email } } });
    amplify.signUp.mockRejectedValue(named('UsernameExistsException'));
    await expect(client.signUp(email, authHash)).rejects.toMatchObject({ code: 'exists' });
  });

  it('reads the ID token and sub from the session', async () => {
    amplify.fetchAuthSession.mockResolvedValue({ tokens: { idToken: { toString: () => 'id.jwt', payload: { sub: 'sub-1' } } } });
    await expect(client.idToken()).resolves.toBe('id.jwt');
    await expect(client.userId()).resolves.toBe('sub-1');
  });

  it('reports an expired session when there are no tokens', async () => {
    amplify.fetchAuthSession.mockResolvedValue({ tokens: undefined });
    await expect(client.idToken()).rejects.toMatchObject({ code: 'expired' });
  });

  it('signs out even when the revoke call fails', async () => {
    amplify.signOut.mockRejectedValue(new Error('offline'));
    await expect(client.signOut()).resolves.toBeUndefined();
  });
});

describe('totpUri', () => {
  it('builds the otpauth URI with the TLPass issuer', () => {
    expect(totpUri('a@b.test', 'KEY')).toBe('otpauth://totp/TLPass:a%40b.test?secret=KEY&issuer=TLPass');
  });
});
