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
  /** TLP-016: on a new page, signs in again from the stored refresh token. Returns the email, or null. */
  resume(): Promise<string | null>;
  /**
   * TLP-007: the server has set a new Cognito password. Cognito needs nothing more; the
   * offline build keeps its fake passwords in the browser and updates its copy.
   */
  passwordChanged(email: string, authHash: string): Promise<void>;
  /** TLP-011: the account was deleted. Cognito needs nothing more; the offline build forgets its copy. */
  accountDeleted(email: string): Promise<void>;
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

  resume() {
    return this.client.resume();
  }

  async passwordChanged() {}

  async accountDeleted() {}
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
interface OfflineAccount {
  authHash: string;
  mfa: boolean;
  /** The authenticator secret of the last setup (older accounts use OFFLINE_TOTP_SECRET). */
  secret?: string;
}

/** A random 32-character base32 TOTP secret, like the one Cognito hands out. */
function newTotpSecret(): string {
  const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => alphabet[b % 32]).join('');
}

export class OfflineAuth implements AuthClient {
  private current: string | null = null;
  /** A new id per sign-in, sent as X-Local-Session: cmd/local's stand-in for origin_jti (TLP-009). */
  private session = '';

  /**
   * The test accounts live in localStorage, like Cognito's user list, so they outlive the page
   * reload that logout does and are shared by every tab. Only the offline build has them.
   */
  private accounts(): Record<string, OfflineAccount> {
    return JSON.parse(localStorage.getItem(OFFLINE_ACCOUNTS_KEY) ?? '{}');
  }

  private save(email: string, account: OfflineAccount) {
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
    // cmd/local stands in for Cognito in the lost MFA device paths, so it needs the Auth Hash.
    await fetch(`${config.apiUrl}/local/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, authHash }),
    }).catch(() => undefined);
  }

  async signIn(email: string, authHash: string): Promise<SignInStep> {
    let account = this.accounts()[email];
    if (!account || account.authHash !== authHash) throw new AuthError('credentials');
    // A lost MFA device reset (TLP-008) turned the authenticator off in cmd/local.
    const res = await fetch(`${config.apiUrl}/local/mfa`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email }),
    }).catch(() => null);
    if (res?.ok && ((await res.json()) as { reset?: boolean }).reset) {
      account = { ...account, mfa: false };
      this.save(email, account);
    }
    // Like Cognito, each setup has its own secret, so an old authenticator stops working.
    const secret = account.mfa ? (account.secret ?? OFFLINE_TOTP_SECRET) : newTotpSecret();
    const submit = async (code: string) => {
      if (!(await totpMatches(secret, code))) throw new AuthError('code');
      this.save(email, { ...this.accounts()[email], mfa: true, secret });
      this.current = email;
      this.session = crypto.randomUUID();
      // cmd/local checks this authenticator's codes in 'forgot master password' (TLP-038).
      await fetch(`${config.apiUrl}/local/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ email, authHash, secret }),
      }).catch(() => undefined);
    };
    return account.mfa ? { kind: 'mfa', submit } : { kind: 'mfaSetup', secret, submit };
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

  async accountDeleted(email: string) {
    const { [email]: _gone, ...rest } = this.accounts();
    localStorage.setItem(OFFLINE_ACCOUNTS_KEY, JSON.stringify(rest));
    this.current = null;
  }

  /** The fake login keeps no token between pages, so a new page always asks to log in. */
  async resume() {
    return null;
  }
}

export const auth: AuthClient = config.offline ? new OfflineAuth() : new CognitoAuth();
