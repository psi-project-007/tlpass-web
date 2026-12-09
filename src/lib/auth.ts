import {
  AuthenticationDetails,
  CognitoUser,
  CognitoUserAttribute,
  CognitoUserPool,
  type CognitoUserSession,
  type ICognitoStorage,
} from 'amazon-cognito-identity-js';
import { config } from '../config';

/** What Cognito needs next after the Auth Hash is accepted. */
export type SignInStep =
  | { kind: 'mfaSetup'; secret: string; submit: (code: string) => Promise<void> }
  | { kind: 'mfa'; submit: (code: string) => Promise<void> };

export interface AuthClient {
  signUp(email: string, authHash: string): Promise<void>;
  /** Starts a sign-in with the Auth Hash as the Cognito password. MFA is always required. */
  signIn(email: string, authHash: string): Promise<SignInStep>;
  /** A valid ID token, refreshed when needed. The API reads the user id and email from it. */
  idToken(): Promise<string>;
  /** The Cognito user id (sub), which binds each entry to its owner. */
  userId(): Promise<string>;
  signOut(): Promise<void>;
}

export class AuthError extends Error {
  constructor(public readonly code: 'credentials' | 'code' | 'exists' | 'expired' | 'other', message?: string) {
    super(message ?? code);
  }
}

/**
 * Tokens live in memory only, so closing the tab ends the session and nothing readable
 * stays in browser storage (TLP-016).
 */
class MemoryStorage implements ICognitoStorage {
  private data = new Map<string, string>();
  setItem(key: string, value: string) { this.data.set(key, value); }
  getItem(key: string) { return this.data.get(key) ?? null; }
  removeItem(key: string) { this.data.delete(key); }
  clear() { this.data.clear(); }
}

type CognitoErr = { code?: string; name?: string; message?: string };

function mapError(err: unknown): AuthError {
  const e = (err ?? {}) as CognitoErr;
  switch (e.code ?? e.name) {
    case 'NotAuthorizedException':
    case 'UserNotFoundException':
      return new AuthError('credentials');
    case 'CodeMismatchException':
    case 'EnableSoftwareTokenMFAException':
      return new AuthError('code');
    case 'UsernameExistsException':
      return new AuthError('exists');
    case 'ExpiredCodeException':
      return new AuthError('expired');
    default:
      return new AuthError('other', e.message);
  }
}

export class CognitoAuth implements AuthClient {
  private storage = new MemoryStorage();
  private pool = new CognitoUserPool({
    UserPoolId: config.userPoolId,
    ClientId: config.userPoolClientId,
    Storage: this.storage,
  });
  private user: CognitoUser | null = null;
  private session: CognitoUserSession | null = null;

  signUp(email: string, authHash: string): Promise<void> {
    return new Promise((resolve, reject) => {
      this.pool.signUp(email, authHash, [new CognitoUserAttribute({ Name: 'email', Value: email })], [], (err) =>
        err ? reject(mapError(err)) : resolve(),
      );
    });
  }

  signIn(email: string, authHash: string): Promise<SignInStep> {
    const user = new CognitoUser({ Username: email, Pool: this.pool, Storage: this.storage });
    this.user = user;
    const done = (session: CognitoUserSession) => {
      this.session = session;
    };

    return new Promise((resolve, reject) => {
      user.authenticateUser(new AuthenticationDetails({ Username: email, Password: authHash }), {
        onSuccess: () => reject(new AuthError('other', 'MFA is required but Cognito did not ask for it')),
        onFailure: (err) => reject(mapError(err)),
        totpRequired: () =>
          resolve({
            kind: 'mfa',
            submit: (code) =>
              new Promise((ok, fail) =>
                user.sendMFACode(
                  code,
                  { onSuccess: (s) => { done(s); ok(); }, onFailure: (err) => fail(mapError(err)) },
                  'SOFTWARE_TOKEN_MFA',
                ),
              ),
          }),
        mfaSetup: () =>
          user.associateSoftwareToken({
            associateSecretCode: (secret) =>
              resolve({
                kind: 'mfaSetup',
                secret,
                submit: (code) =>
                  new Promise((ok, fail) =>
                    user.verifySoftwareToken(code, 'TLPass', {
                      onSuccess: (s) => { done(s); ok(); },
                      onFailure: (err) => fail(mapError(err)),
                    }),
                  ),
              }),
            onFailure: (err) => reject(mapError(err)),
          }),
      });
    });
  }

  async idToken(): Promise<string> {
    const user = this.user;
    if (!user || !this.session) throw new AuthError('expired');
    if (this.session.isValid()) return this.session.getIdToken().getJwtToken();
    const refreshed = await new Promise<CognitoUserSession>((ok, fail) =>
      user.refreshSession(this.session!.getRefreshToken(), (err: unknown, s: CognitoUserSession) =>
        err ? fail(new AuthError('expired')) : ok(s),
      ),
    );
    this.session = refreshed;
    return refreshed.getIdToken().getJwtToken();
  }

  async userId(): Promise<string> {
    await this.idToken();
    return this.session!.getIdToken().payload.sub as string;
  }

  async signOut(): Promise<void> {
    const user = this.user;
    this.user = null;
    this.session = null;
    if (user) {
      // Revokes the refresh token; a failure still leaves this browser signed out.
      await new Promise<void>((ok) => user.signOut(() => ok()));
    }
    this.storage.clear();
  }
}

/**
 * A stand-in for Cognito when running against tlpass-api's cmd/local. It accepts any
 * 6-digit code and keeps accounts in memory. Never used in a deployed build.
 */
export class OfflineAuth implements AuthClient {
  private accounts = new Map<string, { authHash: string; mfa: boolean }>();
  private current: string | null = null;

  async signUp(email: string, authHash: string) {
    if (this.accounts.has(email)) throw new AuthError('exists');
    this.accounts.set(email, { authHash, mfa: false });
  }

  async signIn(email: string, authHash: string): Promise<SignInStep> {
    const account = this.accounts.get(email);
    if (!account || account.authHash !== authHash) throw new AuthError('credentials');
    const submit = async (code: string) => {
      if (!/^\d{6}$/.test(code)) throw new AuthError('code');
      account.mfa = true;
      this.current = email;
    };
    return account.mfa ? { kind: 'mfa', submit } : { kind: 'mfaSetup', secret: 'JBSWY3DPEHPK3PXP', submit };
  }

  async idToken() {
    if (!this.current) throw new AuthError('expired');
    return `offline:${this.current}`;
  }

  /** Matches cmd/local, which derives the user id from the email. */
  async userId() {
    if (!this.current) throw new AuthError('expired');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(this.current.trim().toLowerCase()));
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('').slice(0, 32);
  }

  async signOut() {
    this.current = null;
  }
}

export const auth: AuthClient = config.offline ? new OfflineAuth() : new CognitoAuth();
