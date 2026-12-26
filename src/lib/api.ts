import type { KdfSettings } from '@psi-project-007/tlpass-crypto';
import { config } from '../config';
import { auth } from './auth';
import { deviceId } from '../auth/device';

export interface Profile {
  kdf: KdfSettings;
  /**
   * masterPending is a new master slot from a master password change that is running or
   * stopped half-way: a login whose password fails master tries it (TLP-007). GET /profile
   * never returns the recovery slot (TPASS-136).
   */
  slots: { master: string; masterPending?: string };
  settings: { autoLockMinutes: number; lockOnSleep: boolean };
  /** True until the recovery key is confirmed: after the first setup and after a new key (TLP-037, TLP-040). */
  recoveryKeyRequired: boolean;
  /**
   * A master password change is in place, but its other sign-ins may not have ended or its
   * email may not have gone out: a sign-in with the new password finishes it (TLP-007).
   */
  masterChangeUnfinished?: boolean;
  /** Empty until the email code is verified (TLP-002); entry saves are refused until then. */
  emailVerifiedAt: string;
  createdAt: string;
  /** A timed reset waiting to complete (TLP-008): every signed-in device shows it, with a cancel. */
  pendingReset?: PendingReset;
}

export interface PendingReset {
  /** 'recovery': a recovery without the authenticator (TLP-039); 'startOver': TLP-042. */
  type: 'mfa' | 'recovery' | 'startOver';
  startedAt: string;
  completesAt: string;
  /** A recovery whose wait is over (until readyUntil). */
  ready?: boolean;
  readyUntil?: string;
}

export type Priority = 'high' | 'medium' | 'low';

/** An entry as the server stores it: only dates, priority and version are readable. */
export interface StoredItem {
  id: string;
  data: string;
  priority: Priority;
  lastChangedAt: string;
  deletedAt?: string;
  purgeAt?: string;
  version: number;
  updatedAt: string;
  /** Only in a sync answer: the entry was deleted for good (Delete for good, Empty Trash). */
  gone?: boolean;
}

export class ApiError extends Error {
  constructor(public readonly status: number, public readonly code: string, public readonly body?: unknown) {
    super(`${status} ${code}`);
  }
}

/** signedIn: send the current ID token, or the given one (logout reads it before signOut clears it). */
async function request<T>(method: string, path: string, body?: unknown, signedIn: boolean | string = true): Promise<T> {
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['content-type'] = 'application/json';
  if (signedIn) {
    const token = typeof signedIn === 'string' ? signedIn : await auth.idToken();
    if (config.offline) {
      const [user, session] = token.replace(/^offline:/, '').split('#');
      headers['x-local-user'] = user;
      if (session) headers['x-local-session'] = session;
    } else headers.authorization = `Bearer ${token}`;
  }
  const res = await fetch(config.apiUrl + path, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    cache: 'no-store',
    credentials: 'omit',
  });
  // TLP-009: a 401 means this sign-in has ended (ended from another device, or expired),
  // whatever the body is. Logout sends its own token and expects a 401 for an ended session,
  // so it is left out.
  if (res.status === 401 && signedIn === true) onUnauthorized();
  const text = await res.text();
  if (!res.ok) {
    const json = parseJson(text);
    throw new ApiError(res.status, json?.error ?? 'error', json);
  }
  return (text ? JSON.parse(text) : undefined) as T;
}

/** An error body, or undefined when it is empty or not JSON (a gateway's plain-text 401). */
function parseJson(text: string): { error?: string } | undefined {
  try {
    return text ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
}

let onUnauthorized: () => void = () => undefined;

/** The portal logs out on any 401 from a signed-in API call (TPASS-154). */
export function setUnauthorizedHandler(handler: () => void): void {
  onUnauthorized = handler;
}

/** One sign-in as the sessions list shows it (TLP-009). */
export interface Session {
  id: string;
  device: string;
  browser: string;
  location: string;
  createdAt: string;
  lastActiveAt: string;
  expiresAt: string;
  /** True on the caller's own sign-in (GET /sessions). */
  current?: boolean;
}

export const api = {
  /** Records this sign-in. Every other route refuses a token whose session is not recorded. */
  startSession: () => request<Session>('POST', '/sessions', { deviceId: deviceId() }),
  /** Logout: deletes this sign-in's session record, so its tokens are refused from now on. */
  endSession: (idToken: string) => request<void>('DELETE', '/sessions/current', undefined, idToken),
  /** The account's active sessions, this one first with current: true (TLP-009). */
  listSessions: () => request<{ sessions: Session[] }>('GET', '/sessions').then((r) => r.sessions),
  /** Ends another sign-in: its next API call gets 401 and that browser logs out. */
  endOneSession: (id: string) => request<void>('DELETE', `/sessions/${encodeURIComponent(id)}`),
  /** Ends every sign-in of this account except this one. */
  endOtherSessions: () => request<{ ended: number }>('DELETE', '/sessions?others=true'),
  /** TLP-018: counts a wrong master password on the server; the 5th in a row ends this sign-in. */
  /**
   * TLP-018: counts one wrong master password. attempt is this wrong password's own id, so the
   * server counts a report sent again (its answer was lost) only once.
   */
  /**
   * TLP-018: one wrong master password. since is the last reset this page knows ('' for none):
   * a report that a newer reset overtook is not counted, and the answer says stale and gives
   * the last reset.
   */
  reportUnlockFailed: (attempt: string, since: string) =>
    request<{ attemptsLeft: number; ended: boolean; stale?: boolean; reset?: string }>('POST', '/unlock/failed', {
      attempt,
      since,
    }),
  /**
   * TLP-018: a right master password resets the count. reset is this right password's own id,
   * so a reset sent again (its answer was lost) cannot clear wrong passwords counted after it.
   */
  reportUnlockSucceeded: (reset: string) => request<void>('POST', '/unlock/succeeded', { reset }),
  prelogin: (email: string) =>
    request<{ kdf: KdfSettings }>('GET', `/prelogin?email=${encodeURIComponent(email)}`, undefined, false),
  /** TLP-002: checks the emailed code. A wrong, expired or unknown one is 400 invalid_code. */
  verifyEmail: (email: string, code: string) => request<void>('POST', '/verify-email', { email, code }, false),
  /** Sends a new code that replaces the old one. Always 202, known email or not. */
  /**
   * TLP-008, no sign-in: with the recovery key's verifier the TOTP device is turned off at once
   * ({reset: 'done'}); without it a reset is started that completes later ({reset: 'pending'}).
   * 403 reset_refused for any wrong detail, 409 reset_pending (with completesAt), 429
   * recovery_blocked after 5 wrong keys.
   */
  resetMfa: (body: { email: string; authHash: string; verifier?: string }) =>
    request<{ reset: 'done' } | { reset: 'pending'; completesAt: string }>('POST', '/mfa/reset', body, false),
  /** TLP-008: the emailed cancel link, no sign-in. 404 invalid_link when nothing waits for it. */
  cancelResetByLink: (token: string) => request<{ cancelled: string }>('POST', '/reset/cancel', { token }, false),
  /**
   * TLP-038 forgot master password, no sign-in. start always answers 202. verify needs the
   * emailed code and the recovery key's verifier: 400 invalid_code, 410 code_expired, 429
   * code_locked, 403 wrong_recovery_key, 429 recovery_blocked. mfa returns the recovery slot only
   * for a right authenticator code: 400 invalid_mfa_code, 429 mfa_locked. complete stores the
   * new master slot and Auth Hash and ends every session.
   */
  recoveryStart: (email: string) => request<void>('POST', '/recovery/start', { email }, false),
  recoveryVerify: (body: { email: string; code: string; verifier: string }) =>
    request<{ recoveryToken: string; waited?: boolean; kdf?: KdfSettings; slots?: { recovery: string } }>('POST', '/recovery/verify', body, false),
  /**
   * TLP-039: the authenticator is lost too. Starts a timed recovery (72 hours) with an emailed
   * cancel link; after it, verify releases the slot without MFA. 409 reset_pending.
   */
  recoveryRequestWait: (recoveryToken: string) =>
    request<{ completesAt: string }>('POST', '/recovery/request-wait', { recoveryToken }, false),
  recoveryMfa: (body: { recoveryToken: string; code: string }) =>
    request<{ kdf: KdfSettings; slots: { recovery: string } }>('POST', '/recovery/mfa', body, false),
  recoveryComplete: (body: { recoveryToken: string; kdf?: KdfSettings; masterSlot?: string; authHash: string }) =>
    request<void>('POST', '/recovery/complete', body, false),
  /**
   * TLP-042: the master password and the recovery key are both lost. With the authenticator
   * code every entry is deleted at once (200 with a token that sets only the new password);
   * without it the reset waits 72 hours (202 completesAt, 409 reset_pending). Once that wait is
   * over and the account was emptied, the email code alone gives the token.
   */
  recoveryStartOver: (body: { email: string; code: string }) =>
    request<{ recoveryToken?: string; completesAt?: string }>('POST', '/recovery/start-over', body, false),
  /** TLP-008: cancels the pending reset from a signed-in device. 404 nothing_pending. */
  cancelPendingReset: () => request<void>('DELETE', '/profile/pending-reset'),
  /**
   * TLP-011: deletes the account and everything in it. Needs a sign-in with MFA in the last 5
   * minutes (403 reauth_required). 204 when done; a failure can be sent again.
   */
  deleteAccount: () => request<void>('DELETE', '/account'),
  resendCode: (email: string) => request<void>('POST', '/verify-email/resend', { email }, false),
  getProfile: () => request<Profile>('GET', '/profile'),
  createProfile: (body: { kdf: KdfSettings; slots: Profile['slots']; recoveryVerifier: string }) =>
    request<Profile>('POST', '/profile', body),
  /**
   * The user typed the recovery words back (TLP-037, TLP-040). The verifier names those words:
   * if a newer key replaced them meanwhile, the API answers 409 recovery_key_replaced.
   */
  confirmRecovery: (verifier: string) => request<void>('POST', '/profile/recovery-confirmed', { verifier }),
  /**
   * TLP-007: a new master password. Needs a sign-in with MFA in the last 5 minutes, or 403
   * reauth_required. The answer is the profile with the new master slot. Every other sign-in
   * of the account ends.
   */
  changeMasterPassword: (body: { kdf: KdfSettings; masterSlot: string; authHash: string; oldAuthHash: string }) =>
    request<Profile>('PUT', '/profile/master-password', body),
  /** TLP-007: makes slots.masterPending the master slot after a login opened it. */
  promoteMasterPassword: (authHash: string) => request<Profile>('POST', '/profile/master-password/promote', { authHash }),
  /** TLP-040: needs a sign-in with MFA in the last 5 minutes, or 403 reauth_required. */
  replaceRecoveryKey: (body: { recoverySlot: string; verifier: string }) => request<Profile>('PUT', '/profile/recovery-key', body),
  /** Auto-lock period and lock-on-sleep (TLP-015, TLP-017); other devices read them at their next unlock. */
  updateSettings: (settings: Profile['settings']) => request<Profile['settings']>('PUT', '/profile/settings', settings),

  /**
   * Every item, following nextToken page by page (TPASS-186). The list also carries the cursor
   * the last page ends with (TLP-033): the since for the first sync poll, taken by the server
   * before the first page. An older API sends none.
   */
  listItems: async (): Promise<StoredItem[] & { cursor?: string }> => {
    const all: StoredItem[] = [];
    let token: string | undefined;
    let cursor: string | undefined;
    do {
      const query = token ? `?nextToken=${encodeURIComponent(token)}` : '';
      const page = await request<{ items: StoredItem[]; nextToken?: string; cursor?: string }>('GET', `/items${query}`);
      all.push(...page.items);
      token = page.nextToken;
      cursor = page.cursor;
    } while (token);
    return Object.assign(all, { cursor });
  },
  /**
   * Entries changed strictly after a server sync cursor, Trash included (TLP-033 sync), every
   * page, and the cursor for the next poll. An API without cursors keeps since.
   */
  /**
   * Every change after since, page by page. Once signal is aborted (the vault locked or the tab
   * was hidden) no further page is asked for: it throws an AbortError, so the caller keeps its
   * cursor and the next poll asks again from there.
   */
  listChangedItems: async (since: string, signal?: AbortSignal): Promise<{ items: StoredItem[]; cursor: string }> => {
    const items: StoredItem[] = [];
    let token: string | undefined;
    for (;;) {
      signal?.throwIfAborted();
      const query = `since=${encodeURIComponent(since)}${token ? `&nextToken=${encodeURIComponent(token)}` : ''}`;
      const page = await request<{ items: StoredItem[]; nextToken?: string; cursor?: string }>('GET', `/items?${query}`);
      items.push(...page.items);
      token = page.nextToken;
      if (!token) return { items, cursor: page.cursor ?? since };
    }
  },
  createItem: (item: Pick<StoredItem, 'id' | 'data' | 'priority' | 'lastChangedAt'>) =>
    request<StoredItem>('POST', '/items', item),
  /** Up to 25 new entries in one call (CSV import); ids already stored come back in existing. */
  createItems: (items: Pick<StoredItem, 'id' | 'data' | 'priority' | 'lastChangedAt'>[]) =>
    request<{ items: StoredItem[]; existing: string[] }>('POST', '/items', { items }),
  updateItem: (item: Pick<StoredItem, 'id' | 'data' | 'priority' | 'lastChangedAt' | 'version'>) =>
    request<StoredItem>('PUT', `/items/${item.id}`, item),
  trashItem: (id: string) => request<StoredItem>('POST', `/items/${id}/trash`),
  restoreItem: (id: string) => request<StoredItem>('POST', `/items/${id}/restore`),
  deleteItem: (id: string) => request<void>('DELETE', `/items/${id}`),
  emptyTrash: () => request<void>('DELETE', '/items/trash'),
};
