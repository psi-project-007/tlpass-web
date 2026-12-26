import { Amplify } from 'aws-amplify';
import {
  confirmSignIn,
  fetchAuthSession,
  signIn as amplifySignIn,
  signOut as amplifySignOut,
  signUp as amplifySignUp,
  type SignInOutput,
} from 'aws-amplify/auth';
import { cognitoUserPoolsTokenProvider } from 'aws-amplify/auth/cognito';
import { IndexedDbStore, SplitTokenStorage, isRefreshTokenKey, type PersistentStore } from './tokenStorage';

/** Amplify's prefix for every Cognito token key. */
const KEY_PREFIX = 'CognitoIdentityServiceProvider';

/** What Cognito asks for after SRP accepts the Auth Hash. MFA is always required in TLPass. */
export type NextStep = { step: 'totpSetup' } | { step: 'totpCode' } | { step: 'done' };

/** 'check': the pre-authentication trigger asks for a human check (TLP-005), during a lock or after it. */
export type AuthErrorCode = 'credentials' | 'code' | 'exists' | 'expired' | 'check' | 'other';

/** The error the pre-authentication trigger refuses with (tlpass-api triggers.HumanCheckRequired). */
export const HUMAN_CHECK_REQUIRED = 'human_check_required';

export class AuthError extends Error {
  constructor(public readonly code: AuthErrorCode, message?: string) {
    super(message ?? code);
  }
}

export interface TotpSetup {
  /** The base32 key the user types into an authenticator app. */
  secret: string;
  /** The `otpauth://` URI for the QR code. */
  uri: string;
}

export const TOTP_ISSUER = 'TLPass';

export function totpUri(email: string, secret: string): string {
  return `otpauth://totp/${TOTP_ISSUER}:${encodeURIComponent(email)}?secret=${secret}&issuer=${TOTP_ISSUER}`;
}

/** Maps Cognito exception names to the few cases the screens show. Messages are never logged. */
export function mapError(err: unknown): AuthError {
  if (err instanceof AuthError) return err;
  const name = (err as { name?: string } | null)?.name;
  switch (name) {
    case 'NotAuthorizedException':
    case 'UserNotFoundException':
      return new AuthError('credentials');
    case 'CodeMismatchException':
    case 'EnableSoftwareTokenMFAException':
      return new AuthError('code');
    case 'UsernameExistsException':
      return new AuthError('exists');
    case 'UserLambdaValidationException':
      // Cognito wraps the trigger's error: "PreAuthentication failed with error human_check_required."
      if (String((err as { message?: string }).message ?? '').includes(HUMAN_CHECK_REQUIRED)) return new AuthError('check');
      return new AuthError('other');
    case 'ExpiredCodeException':
    case 'NoSessionFoundException':
    case 'UserUnAuthenticatedException':
      return new AuthError('expired');
    default:
      return new AuthError('other', (err as { message?: string } | null)?.message);
  }
}

function toNextStep(out: SignInOutput): NextStep {
  switch (out.nextStep.signInStep) {
    case 'CONTINUE_SIGN_IN_WITH_TOTP_SETUP':
      return { step: 'totpSetup' };
    case 'CONFIRM_SIGN_IN_WITH_TOTP_CODE':
      return { step: 'totpCode' };
    case 'DONE':
      return { step: 'done' };
    default:
      // Cognito is set up for TOTP only, so any other step is a misconfiguration.
      throw new AuthError('other', `Unexpected sign-in step ${out.nextStep.signInStep}`);
  }
}

/**
 * The portal's Cognito client (Amplify v6 Auth). Sign-in uses SRP, so neither the master
 * password nor the Auth Hash is sent. Used by signup, login and unlock.
 */
export class AuthClient {
  private setup: TotpSetup | null = null;
  private readonly storage: SplitTokenStorage;

  constructor(
    private readonly userPoolId: string,
    private readonly userPoolClientId: string,
    private readonly store: PersistentStore = new IndexedDbStore(),
    private readonly fetchFn: typeof fetch = (...args) => fetch(...args),
    /**
     * DEC-037: where Cognito's sign-in calls go. The deployed portal sends them through the
     * API's sign-in proxy (POST /cognito), which adds the app client's secret and counts each
     * wrong password, so the 5th real failure starts the lock. Unset means Cognito itself.
     */
    private readonly cognitoEndpoint?: string,
  ) {
    Amplify.configure({
      Auth: {
        Cognito: { userPoolId, userPoolClientId, ...(cognitoEndpoint ? { userPoolEndpoint: cognitoEndpoint } : {}) },
      },
    });
    this.storage = new SplitTokenStorage(store);
    cognitoUserPoolsTokenProvider.setKeyValueStorage(this.storage);
  }

  /**
   * TLP-016: a new page has only the refresh token (IndexedDB). Exchanges it with Cognito
   * (REFRESH_TOKEN_AUTH) for new ID and access tokens, which stay in memory, and returns the
   * account's email. Amplify cannot do this itself because it needs the access token to find
   * the session. Returns null when there is no token, Cognito refuses it (it is then deleted,
   * for example after 7 days or a revoke) or Cognito cannot be reached.
   */
  async resume(): Promise<string | null> {
    const prefix = `${KEY_PREFIX}.${this.userPoolClientId}.`;
    let key: string | undefined;
    let refreshToken: string | null = null;
    try {
      for (const k of (await this.store.keys()).filter(isRefreshTokenKey)) {
        // A token for another app client (an older deployment) can never be used again.
        if (k.startsWith(prefix)) key = k;
        else await this.store.delete(k);
      }
      if (key) refreshToken = await this.store.get(key);
    } catch {
      return null;
    }
    if (!key || !refreshToken) return null;
    const username = key.slice(prefix.length, -'.refreshToken'.length);
    const region = this.userPoolId.split('_')[0];

    let res: Response;
    try {
      res = await this.fetchFn(this.cognitoEndpoint ?? `https://cognito-idp.${region}.amazonaws.com/`, {
        method: 'POST',
        headers: {
          'content-type': 'application/x-amz-json-1.1',
          'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth',
        },
        body: JSON.stringify({
          AuthFlow: 'REFRESH_TOKEN_AUTH',
          ClientId: this.userPoolClientId,
          AuthParameters: { REFRESH_TOKEN: refreshToken },
        }),
      });
    } catch {
      return null;
    }
    if (!res.ok) {
      if (res.status === 400) await this.store.delete(key).catch(() => undefined);
      return null;
    }
    const result = ((await res.json()) as { AuthenticationResult?: { AccessToken?: string; IdToken?: string; RefreshToken?: string } })
      .AuthenticationResult;
    if (!result?.AccessToken || !result.IdToken) return null;

    // The same keys Amplify writes at sign-in, so its session and later refreshes work as usual.
    const base = `${prefix}${username}`;
    await this.storage.setItem(`${prefix}LastAuthUser`, username);
    await this.storage.setItem(`${base}.accessToken`, result.AccessToken);
    await this.storage.setItem(`${base}.idToken`, result.IdToken);
    await this.storage.setItem(`${base}.clockDrift`, '0');
    if (result.RefreshToken) await this.storage.setItem(`${base}.refreshToken`, result.RefreshToken);
    try {
      const token = await this.session();
      const email = token.payload.email;
      return typeof email === 'string' ? email : null;
    } catch {
      return null;
    }
  }

  async signUp(email: string, authHash: string): Promise<void> {
    try {
      await amplifySignUp({ username: email, password: authHash, options: { userAttributes: { email } } });
    } catch (err) {
      throw mapError(err);
    }
  }

  /**
   * Completes SRP with the Auth Hash and returns the next step: TOTP setup, TOTP code or done.
   * A Turnstile token goes to the pre-authentication trigger in ClientMetadata (TLP-005).
   */
  async signIn(email: string, authHash: string, turnstile?: string): Promise<NextStep> {
    this.setup = null;
    try {
      // A previous user may still be signed in on this page; Amplify refuses a second sign-in.
      await amplifySignOut().catch(() => undefined);
      const out = await amplifySignIn({
        username: email,
        password: authHash,
        options: { authFlowType: 'USER_SRP_AUTH', ...(turnstile ? { clientMetadata: { turnstile } } : {}) },
      });
      if (out.nextStep.signInStep === 'CONTINUE_SIGN_IN_WITH_TOTP_SETUP') {
        const secret = out.nextStep.totpSetupDetails.sharedSecret;
        this.setup = { secret, uri: totpUri(email, secret) };
      }
      return toNextStep(out);
    } catch (err) {
      throw mapError(err);
    }
  }

  /** The key and QR URI for the pending TOTP setup step. */
  setUpTotp(): TotpSetup {
    if (!this.setup) throw new AuthError('other', 'No TOTP setup is pending');
    return this.setup;
  }

  /** Finishes TOTP setup with the first code from the authenticator app. */
  async verifyTotpSetup(code: string): Promise<NextStep> {
    return this.confirm(code);
  }

  /** Answers the TOTP challenge at login. */
  async confirmTotp(code: string): Promise<NextStep> {
    return this.confirm(code);
  }

  private async confirm(code: string): Promise<NextStep> {
    try {
      const next = toNextStep(await confirmSignIn({ challengeResponse: code }));
      if (next.step === 'done') this.setup = null;
      return next;
    } catch (err) {
      throw mapError(err);
    }
  }

  /** A valid ID token, refreshed with the refresh token when needed. */
  async idToken(): Promise<string> {
    const token = await this.session();
    return token.toString();
  }

  /** The Cognito user id (sub), which binds each entry to its owner. */
  async userId(): Promise<string> {
    const token = await this.session();
    return String(token.payload.sub);
  }

  private async session() {
    try {
      const { tokens } = await fetchAuthSession();
      if (!tokens?.idToken) throw new AuthError('expired');
      return tokens.idToken;
    } catch (err) {
      throw mapError(err);
    }
  }

  /** Revokes the refresh token and clears all tokens, in memory and in IndexedDB. */
  async signOut(): Promise<void> {
    this.setup = null;
    await amplifySignOut().catch(() => undefined);
  }
}
