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

const store: PersistentStore = { get: async () => null, set: async () => {}, delete: async () => {}, clear: async () => {}, keys: async () => [] };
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

  it('sends a human check token to the pre-authentication trigger in ClientMetadata (TPASS-140)', async () => {
    amplify.signIn.mockResolvedValue({ isSignedIn: false, nextStep: { signInStep: 'CONFIRM_SIGN_IN_WITH_TOTP_CODE' } });
    await client.signIn(email, authHash, 'XXXX.DUMMY.TOKEN.XXXX');
    expect(amplify.signIn).toHaveBeenCalledWith({
      username: email,
      password: authHash,
      options: { authFlowType: 'USER_SRP_AUTH', clientMetadata: { turnstile: 'XXXX.DUMMY.TOKEN.XXXX' } },
    });
  });

  it('maps the trigger asking for a human check to check, and other trigger errors to other (TPASS-140)', async () => {
    amplify.signIn.mockRejectedValue(
      Object.assign(new Error('PreAuthentication failed with error human_check_required.'), { name: 'UserLambdaValidationException' }),
    );
    await expect(client.signIn(email, authHash)).rejects.toMatchObject({ code: 'check' });
    amplify.signIn.mockRejectedValue(
      Object.assign(new Error('PreAuthentication failed with error Task timed out.'), { name: 'UserLambdaValidationException' }),
    );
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

// TPASS-169 (TLP-016): a new page signs in again from the refresh token alone.
describe('AuthClient.resume', () => {
  const prefix = 'CognitoIdentityServiceProvider.client-id.user-sub';

  class MapStore implements PersistentStore {
    data = new Map<string, string>();
    async get(k: string) { return this.data.get(k) ?? null; }
    async set(k: string, v: string) { this.data.set(k, v); }
    async delete(k: string) { this.data.delete(k); }
    async clear() { this.data.clear(); }
    async keys() { return [...this.data.keys()]; }
  }

  function setup(response: () => Promise<Response>) {
    vi.clearAllMocks();
    const persistent = new MapStore();
    const fetchFn = vi.fn(response);
    const client = new AuthClient('eu-central-1_pool', 'client-id', persistent, fetchFn as unknown as typeof fetch);
    const storage = amplify.setKeyValueStorage.mock.calls[0][0] as SplitTokenStorage;
    return { client, persistent, fetchFn, storage };
  }

  const ok = (result: object) => async () => new Response(JSON.stringify({ AuthenticationResult: result }), { status: 200 });

  it('returns null without a stored refresh token and calls nothing', async () => {
    const { client, fetchFn } = setup(ok({}));
    await expect(client.resume()).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('exchanges the refresh token with Cognito and keeps the new tokens where Amplify reads them', async () => {
    const { client, persistent, fetchFn, storage } = setup(ok({ AccessToken: 'access.jwt', IdToken: 'id.jwt' }));
    await persistent.set(`${prefix}.refreshToken`, 'refresh-1');
    amplify.fetchAuthSession.mockResolvedValue({ tokens: { idToken: { toString: () => 'id.jwt', payload: { sub: 'user-sub', email } } } });

    await expect(client.resume()).resolves.toBe(email);

    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe('https://cognito-idp.eu-central-1.amazonaws.com/');
    expect((init.headers as Record<string, string>)['x-amz-target']).toBe('AWSCognitoIdentityProviderService.InitiateAuth');
    expect(JSON.parse(init.body as string)).toEqual({
      AuthFlow: 'REFRESH_TOKEN_AUTH',
      ClientId: 'client-id',
      AuthParameters: { REFRESH_TOKEN: 'refresh-1' },
    });
    expect(await storage.getItem('CognitoIdentityServiceProvider.client-id.LastAuthUser')).toBe('user-sub');
    expect(await storage.getItem(`${prefix}.accessToken`)).toBe('access.jwt');
    expect(await storage.getItem(`${prefix}.idToken`)).toBe('id.jwt');
    // Only the refresh token is persisted; the new tokens stay in memory.
    expect(await persistent.keys()).toEqual([`${prefix}.refreshToken`]);
  });

  it('sends sign-in and refresh calls through the API sign-in proxy when one is given (DEC-037)', async () => {
    vi.clearAllMocks();
    const persistent = new MapStore();
    const fetchFn = vi.fn(ok({ AccessToken: 'a', IdToken: 'i' }));
    const proxy = 'https://api.example.test/cognito';
    const client = new AuthClient('eu-central-1_pool', 'client-id', persistent, fetchFn as unknown as typeof fetch, proxy);
    expect(amplify.configure).toHaveBeenCalledWith({
      Auth: { Cognito: { userPoolId: 'eu-central-1_pool', userPoolClientId: 'client-id', userPoolEndpoint: proxy } },
    });
    await persistent.set(`${prefix}.refreshToken`, 'refresh-1');
    amplify.fetchAuthSession.mockResolvedValue({ tokens: { idToken: { toString: () => 'i', payload: { email } } } });
    await expect(client.resume()).resolves.toBe(email);
    expect((fetchFn.mock.calls[0] as unknown as [string])[0]).toBe(proxy);
  });

  it('stores a rotated refresh token', async () => {
    const { client, persistent } = setup(ok({ AccessToken: 'a', IdToken: 'i', RefreshToken: 'refresh-2' }));
    await persistent.set(`${prefix}.refreshToken`, 'refresh-1');
    amplify.fetchAuthSession.mockResolvedValue({ tokens: { idToken: { toString: () => 'i', payload: { email } } } });
    await client.resume();
    expect(await persistent.get(`${prefix}.refreshToken`)).toBe('refresh-2');
  });

  it('deletes a refresh token that Cognito refuses (expired or revoked)', async () => {
    const { client, persistent } = setup(async () => new Response(JSON.stringify({ __type: 'NotAuthorizedException' }), { status: 400 }));
    await persistent.set(`${prefix}.refreshToken`, 'old');
    await expect(client.resume()).resolves.toBeNull();
    expect(await persistent.keys()).toEqual([]);
  });

  it('keeps the token when Cognito cannot be reached', async () => {
    const { client, persistent } = setup(async () => {
      throw new TypeError('offline');
    });
    await persistent.set(`${prefix}.refreshToken`, 'refresh-1');
    await expect(client.resume()).resolves.toBeNull();
    expect(await persistent.keys()).toEqual([`${prefix}.refreshToken`]);
  });

  it('drops a refresh token of another app client without sending it', async () => {
    const { client, persistent, fetchFn } = setup(ok({}));
    await persistent.set('CognitoIdentityServiceProvider.old-client.user-sub.refreshToken', 'x');
    await expect(client.resume()).resolves.toBeNull();
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await persistent.keys()).toEqual([]);
  });
});

describe('totpUri', () => {
  it('builds the otpauth URI with the TLPass issuer', () => {
    expect(totpUri('a@b.test', 'KEY')).toBe('otpauth://totp/TLPass:a%40b.test?secret=KEY&issuer=TLPass');
  });
});
