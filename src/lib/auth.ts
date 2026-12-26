import { AuthClient as CognitoClient, AuthError } from '../auth/client';
import { config } from '../config';

export { AuthError };

/** What Cognito needs next after the Auth Hash is accepted. */
export type SignInStep =
  | { kind: 'mfaSetup'; secret: string; submit: (code: string) => Promise<void> }
  | { kind: 'mfa'; submit: (code: string) => Promise<void> };

export interface AuthClient {
  signUp(email: string, authHash: string): Promise<void>;
  /**
   * Starts a sign-in with the Auth Hash as the Cognito password. MFA is always required.
   * turnstile is the human check's token, asked for during and after a login lock (TLP-005).
   */
  signIn(email: string, authHash: string, turnstile?: string): Promise<SignInStep>;
  /** A valid ID token, refreshed when needed. The API reads the user id and email from it. */
  idToken(): Promise<string>;
  /** The Cognito user id (sub), which binds each entry to its owner. */
  userId(): Promise<string>;
  signOut(): Promise<void>;
  /** TLP-016: on a new page, signs in again from the stored refresh token. Returns the email, or null. */
  resume(): Promise<string | null>;
  /**
   * TLP-007: the server has set a new Cognito password. Cognito needs nothing more; the
   * offline build keeps its fake passwords in the browser and updates its copy.
   */
  passwordChanged(email: string, authHash: string): Promise<void>;
}

/** The screens' view of src/auth/client.ts (Amplify v6, SRP). */
export class CognitoAuth implements AuthClient {
  private client = new CognitoClient(
    config.userPoolId,
    config.userPoolClientId,
    undefined,
    undefined,
    `${config.apiUrl}/cognito`,
  );

  signUp(email: string, authHash: string) {
    return this.client.signUp(email, authHash);
  }

  async signIn(email: string, authHash: string, turnstile?: string): Promise<SignInStep> {
    const next = await this.client.signIn(email, authHash, turnstile);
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

  resume() {
    return this.client.resume();
  }

  async passwordChanged() {}
}

/** The fixed authenticator key of every offline account (20 bytes, like Cognito's). */
/** Where the offline build keeps its test accounts (never in a deployed build). */
export const OFFLINE_ACCOUNTS_KEY = 'tlpass-offline-accounts';

export const OFFLINE_TOTP_SECRET = 'JBSWY3DPEHPK3PXPJBSWY3DPEHPK3PXP';

function base32Decode(text: string): Uint8Array<ArrayBuffer> {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  let bits = '';
  for (const c of text.replace(/=+$/, '')) bits += alphabet.indexOf(c).toString(2).padStart(5, '0');
  const out = new Uint8Array(Math.floor(bits.length / 8));
  for (let i = 0; i < out.length; i++) out[i] = parseInt(bits.slice(i * 8, i * 8 + 8), 2);
  return out;
}

/** RFC 6238 check (SHA-1, 30 s, 6 digits, one step of drift), so offline runs refuse wrong codes like Cognito. */
export async function totpMatches(secret: string, code: string, now = Date.now()): Promise<boolean> {
  if (!/^\d{6}$/.test(code)) return false;
  const key = await crypto.subtle.importKey('raw', base32Decode(secret), { name: 'HMAC', hash: 'SHA-1' }, false, ['sign']);
  const step = Math.floor(now / 30_000);
  for (const counter of [step - 1, step, step + 1]) {
    const msg = new DataView(new ArrayBuffer(8));
    msg.setUint32(4, counter);
    const mac = new Uint8Array(await crypto.subtle.sign('HMAC', key, msg.buffer));
    const offset = mac[mac.length - 1] & 15;
    const value = (new DataView(mac.buffer).getUint32(offset) & 0x7fffffff) % 1_000_000;
    if (value.toString().padStart(6, '0') === code) return true;
  }
  return false;
}

/**
 * A stand-in for Cognito when running against tlpass-api's cmd/local. It checks real
 * TOTP codes for a fixed key and keeps accounts in memory. Never used in a deployed build.
 */
export class OfflineAuth implements AuthClient {
  private current: string | null = null;
  /** A new id per sign-in, sent as X-Local-Session: cmd/local's stand-in for origin_jti (TLP-009). */
  private session = '';

  /**
   * The test accounts live in localStorage, like Cognito's user list, so they outlive the page
   * reload that logout does and are shared by every tab. Only the offline build has them.
   */
  private accounts(): Record<string, { authHash: string; mfa: boolean }> {
    return JSON.parse(localStorage.getItem(OFFLINE_ACCOUNTS_KEY) ?? '{}');
  }

  private save(email: string, account: { authHash: string; mfa: boolean }) {
    localStorage.setItem(OFFLINE_ACCOUNTS_KEY, JSON.stringify({ ...this.accounts(), [email]: account }));
  }

  async signUp(email: string, authHash: string) {
    if (this.accounts()[email]) throw new AuthError('exists');
    // cmd/local runs the real pre-signup trigger, which sends the code to its test inbox.
    const res = await fetch(`${config.apiUrl}/local/signup`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    if (!res.ok && res.status !== 409) throw new AuthError('other', `local sign-up failed: ${res.status}`);
    this.save(email, { authHash, mfa: false });
  }

  /**
   * Runs one of cmd/local's stand-ins for the Cognito authentication triggers (TLP-005). A
   * refusal is the human check; an API without them (404) has nothing to run.
   */
  private async trigger(name: 'preauth' | 'postauth', body: { email: string; turnstile?: string }) {
    const res = await fetch(`${config.apiUrl}/local/${name}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
    if (res.status === 403) throw new AuthError('check');
    if (!res.ok && res.status !== 404) throw new AuthError('other', `local ${name} failed: ${res.status}`);
  }

  private async reportFailure(email: string) {
    const res = await fetch(`${config.apiUrl}/local/failed`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    if (!res.ok && res.status !== 404) throw new AuthError('other', `local failed report: ${res.status}`);
  }

  async signIn(email: string, authHash: string, turnstile?: string): Promise<SignInStep> {
    const account = this.accounts()[email];
    // Like Cognito: the pre-authentication trigger runs before the password is checked.
    if (account) await this.trigger('preauth', { email, ...(turnstile ? { turnstile } : {}) });
    if (!account || account.authHash !== authHash) {
      // DEC-037: the sign-in proxy counts each wrong password; cmd/local stands in for it.
      if (account) await this.reportFailure(email);
      throw new AuthError('credentials');
    }
    const submit = async (code: string) => {
      if (!(await totpMatches(OFFLINE_TOTP_SECRET, code))) throw new AuthError('code');
      await this.trigger('postauth', { email });
      this.save(email, { ...account, mfa: true });
      this.current = email;
      this.session = crypto.randomUUID();
    };
    return account.mfa ? { kind: 'mfa', submit } : { kind: 'mfaSetup', secret: OFFLINE_TOTP_SECRET, submit };
  }

  async idToken() {
    if (!this.current) throw new AuthError('expired');
    return `offline:${this.current}#${this.session}`;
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

  async passwordChanged(email: string, authHash: string) {
    const account = this.accounts()[email];
    if (account) this.save(email, { ...account, authHash });
  }

  /** The fake login keeps no token between pages, so a new page always asks to log in. */
  async resume() {
    return null;
  }
}

export const auth: AuthClient = config.offline ? new OfflineAuth() : new CognitoAuth();
