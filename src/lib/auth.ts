import { AuthClient as CognitoClient, AuthError } from '../auth/client';
import { config } from '../config';

export { AuthError };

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

/** The screens' view of src/auth/client.ts (Amplify v6, SRP). */
export class CognitoAuth implements AuthClient {
  private client = new CognitoClient(config.userPoolId, config.userPoolClientId);

  signUp(email: string, authHash: string) {
    return this.client.signUp(email, authHash);
  }

  async signIn(email: string, authHash: string): Promise<SignInStep> {
    const next = await this.client.signIn(email, authHash);
    const finish = (confirm: (code: string) => Promise<{ step: string }>) => async (code: string) => {
      const after = await confirm(code);
      if (after.step !== 'done') throw new AuthError('other', 'Sign-in did not finish');
    };
    switch (next.step) {
      case 'totpSetup':
        return { kind: 'mfaSetup', secret: this.client.setUpTotp().secret, submit: finish((c) => this.client.verifyTotpSetup(c)) };
      case 'totpCode':
        return { kind: 'mfa', submit: finish((c) => this.client.confirmTotp(c)) };
      default:
        throw new AuthError('other', 'MFA is required but Cognito did not ask for it');
    }
  }

  idToken() {
    return this.client.idToken();
  }

  userId() {
    return this.client.userId();
  }

  signOut() {
    return this.client.signOut();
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
