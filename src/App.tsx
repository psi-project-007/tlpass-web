import type { KdfSettings } from '@psi-project-007/tlpass-crypto';
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { ApiError, api, setUnauthorizedHandler, type PendingReset, type Profile, type StoredItem } from './lib/api';
import { AuthError, auth, type SignInStep } from './lib/auth';
import {
  announceHandover,
  announceLock,
  announceLogout,
  announceUnlocked,
  endSignIn,
  onHandoverElsewhere,
  onLogoutElsewhere,
  onUnlockedElsewhere,
} from './auth/session';
import { clearStoredTokens } from './auth/tokenStorage';
import { decryptItem, toRecord, type EntryData } from './lib/entries';
import { createVault, deriveKeys, newRecoveryKey, recoveredMasterSlot, recoveryKeys, recoveryVerifier } from './lib/keys';
import { ForgotPassword, type StartOverResult } from './screens/ForgotPassword';
import { LostMfa, ResetBanner, ResetCancel, ResetCancelError, resetTime } from './screens/LostMfa';
import { DeleteAccount, Goodbye } from './screens/DeleteAccount';
import { decryptAll } from './vault/load';
import { withinHistoryRule } from './vault/entry';
import { ConflictError, editBase, saveEdit, savePrunedHistory, touchDebouncer, touchLastUsed } from './vault/save';
import { Busy, CODE_EXPIRED, CODE_LOCKED, CODE_WRONG, LoginForm, MfaCode, MfaSetup, SignupForm, VerifyBanner, VerifyEmail, Welcome } from './screens/AuthScreens';
import { RecoveryKeyConfirm, RecoveryKeyShow, type RecoveryReason } from './screens/RecoveryScreens';
import { RecoveryReauth } from './screens/RecoveryReauth';
import { MasterPasswordChange } from './screens/MasterPasswordChange';
import { VaultLayout } from './vault/Layout';
import { Unlock, type UnlockResult } from './screens/Unlock';
import { Vault, type VaultActions } from './screens/Vault';
import { ImportScreen } from './vault/Import';
import { ImportStoppedError, runImport } from './import/run';
import { DEFAULT_AUTO_LOCK_MINUTES, useIdleLock } from './vault/idleLock';
import { useSleepLock } from './vault/sleepLock';
import { SessionsScreen } from './vault/Sessions';
import { newMasterSlot, openMasterSlot } from './vault/master';
import { cursorAfterLoad, mergeChanges, mergeFullRead, replaceIfNewer, startPolling, syncOnce } from './vault/sync';
import { announceUnlock, listenToTabs, passwordGiven, passwordRequired, requestKey, requirePassword } from './vault/tabs';
import { SettingsScreen } from './vault/Settings';

/**
 * TLP-007: set while this tab must be opened with the master password (it stepped aside for
 * another tab's master password change). Kept in window.name across reloads; this copy also
 * holds it when the name cannot be written.
 */
let mustTypePassword = passwordRequired();
function needPassword(): boolean {
  return mustTypePassword || passwordRequired();
}
function gavePassword() {
  mustTypePassword = false;
  passwordGiven();
}
import { PendingChangeError, WrongPasswordError, vaultStore } from './vault/store';

type Screen =
  | { name: 'welcome' }
  | { name: 'signup' }
  | { name: 'verifyEmail'; email: string; next: () => Promise<void> }
  | { name: 'login'; error?: string }
  | { name: 'mfaSetup'; secret: string; submit: (code: string) => Promise<void> }
  | { name: 'mfa'; submit: (code: string) => Promise<void> }
  | { name: 'busy'; label: string }
  | { name: 'recoveryShow'; words: string[]; reason?: RecoveryReason }
  | { name: 'recoveryConfirm'; words: string[]; reason?: RecoveryReason }
  | { name: 'recoveryReauth' }
  | { name: 'locked' }
  | { name: 'vault' }
  | { name: 'settings' }
  | { name: 'sessions' }
  | { name: 'masterPassword' }
  | { name: 'deleteAccount' }
  | { name: 'goodbye' }
  | { name: 'lostMfa' }
  | { name: 'resetCancel' }
  | { name: 'forgotPassword' }
  | { name: 'import' };

/**
 * The one login message (TLP-004): a wrong email, password or code, a throttled /prelogin or a
 * vault that will not open all look the same, so a failure never shows which part was wrong.
 */
export const LOGIN_FAILED = 'Email, password or code is incorrect.';

/** Shown when a vault opens with a recovery key that was never confirmed (TLP-040). */
export const UNFINISHED_RECOVERY = 'Your recovery key is not set up yet. Log in again to finish it.';
/** TLP-018: wrong master passwords in a row on the unlock screen that end the sign-in. */
export const MAX_WRONG_UNLOCKS = 5;
/** Shown on /login after that logout (the page loads /login?reason=wrong-unlock). */
export const WRONG_UNLOCK_LOGOUT = 'Too many wrong master passwords. For your safety you were logged out. Log in again.';
/** Shown on /login when the sign-in for a master password change could not finish (TLP-007). */
/** TLP-008: the same answer for a wrong email, password or recovery key. */
export /** 409 reset_completing: the wait is over and the reset's steps are running (TLP-039). */
const RESET_COMPLETING = 'The wait is over and the reset is running now, so it can no longer be cancelled.';
const RESET_REFUSED = 'Email, master password or recovery key is not right.';
/** TLP-008: after 5 wrong recovery keys in a row. */
/** TLP-038: a wrong recovery key on 'forgot master password'. */
export const WRONG_RECOVERY_KEY = 'That recovery key is not right.';
export const RECOVERY_BLOCKED = 'Too many wrong recovery keys. For your safety this is blocked for an hour; we emailed you about it.';
export const REAUTH_LOGOUT = 'Log in again to change your master password.';
/** Shown on /login when the answer to a master password change was lost (TLP-007). */
export const CHANGE_UNKNOWN_LOGOUT =
  'We could not confirm whether your master password changed. Log in with your new master password; if it is refused, use your old one.';

/** Shown on /login when an unlock used the new password of a half-done change (TLP-007). */
export const CHANGE_PENDING_LOGOUT = 'Your master password change is not finished yet. Log in with your new master password to finish it.';

/** The login screen for a fresh page: with the wrong-unlock message after that logout. */
function loginScreen(): Screen {
  const reason = new URLSearchParams(window.location.search).get('reason');
  if (reason === 'wrong-unlock') return { name: 'login', error: WRONG_UNLOCK_LOGOUT };
  if (reason === 'reauth') return { name: 'login', error: REAUTH_LOGOUT };
  if (reason === 'change-unknown') return { name: 'login', error: CHANGE_UNKNOWN_LOGOUT };
  if (reason === 'change-pending') return { name: 'login', error: CHANGE_PENDING_LOGOUT };
  return { name: 'login' };
}

/** Messages for signup and MFA setup, where the user already knows the email and password. */
function authMessage(err: unknown): string {
  if (err instanceof AuthError) {
    switch (err.code) {
      case 'credentials':
        return 'Email, master password or code is not right.';
      case 'code':
        return 'That code did not work. Wait for the next one and try again.';
      case 'exists':
        return 'An account with this email already exists. Log in instead.';
      case 'expired':
        return 'Your session ended. Log in again.';
    }
  }
  return 'Something went wrong. Try again.';
}

/** Each screen has its own URL. Busy keeps the URL of the step it belongs to. */
const PATHS: Record<Exclude<Screen['name'], 'busy'>, string> = {
  welcome: '/',
  signup: '/signup',
  verifyEmail: '/verify-email',
  login: '/login',
  mfaSetup: '/setup-mfa',
  mfa: '/mfa',
  recoveryShow: '/setup-recovery',
  recoveryConfirm: '/setup-recovery',
  recoveryReauth: '/settings/recovery-key',
  locked: '/unlock',
  vault: '/vault',
  settings: '/settings',
  sessions: '/settings/sessions',
  masterPassword: '/settings/master-password',
  deleteAccount: '/settings/delete-account',
  goodbye: '/goodbye',
  lostMfa: '/lost-mfa',
  resetCancel: '/reset/cancel',
  forgotPassword: '/recover',
  import: '/import',
};

/** Screens that need no state, so they open straight from their URL. */
const PUBLIC: Partial<Record<string, Screen>> = {
  '/': { name: 'welcome' },
  '/signup': { name: 'signup' },
  '/login': { name: 'login' },
  '/lost-mfa': { name: 'lostMfa' },
  '/reset/cancel': { name: 'resetCancel' },
  '/recover': { name: 'forgotPassword' },
  '/goodbye': { name: 'goodbye' },
};

/**
 * Signed-in pages that can be opened by their address, such as the new-device email's Sessions
 * link (TLP-010 AC3): after the resume, or the login and unlock it needs, they open in place of
 * the vault, once.
 */
const DEEP_LINKS: Partial<Record<string, Screen>> = {
  '/settings/sessions': { name: 'sessions' },
};

/** Pages that work without a sign-in, so a new page does not try to resume one first. */
const NO_RESUME = new Set(['/login', '/signup', '/lost-mfa', '/reset/cancel', '/goodbye', '/recover']);

/**
 * TLP-016: a new page (reopened browser, reload, typed address) holds no keys, only the refresh
 * token. Anything but /login and /signup first tries to sign in again from it, once per page.
 */
let resuming: Promise<string | null> | null = null;
const resumeOnce = () => (resuming ??= auth.resume().catch(() => null));

export function App() {
  const navigate = useNavigate();
  const location = useLocation();
  const [{ startPath, resumable }] = useState(() => ({
    startPath: location.pathname,
    resumable: !NO_RESUME.has(location.pathname),
  }));
  /** The page this page was opened at, while it waits for the vault to open (DEEP_LINKS). */
  const deepLink = useRef<Screen | null>(DEEP_LINKS[location.pathname] ?? null);
  const vaultScreen = useCallback((): Screen => {
    const next = deepLink.current ?? { name: 'vault' };
    deepLink.current = null;
    return next;
  }, []);
  const [screen, setScreenState] = useState<Screen>(() =>
    // Without a session, any URL that needs one asks to log in.
    resumable ? { name: 'busy', label: 'Opening TLPass…' } : (startPath === '/login' ? loginScreen() : (PUBLIC[startPath] ?? loginScreen())),
  );

  const setScreen = useCallback(
    (next: Screen, options?: { replace?: boolean }) => {
      setScreenState(next);
      if (next.name === 'busy') return;
      const search = next.name === 'verifyEmail' ? `?email=${encodeURIComponent(next.email)}` : '';
      navigate(PATHS[next.name] + search, options);
    },
    [navigate],
  );
  const [email, setEmail] = useState('');
  /** From the profile: false shows the verify banner in the vault (TLP-002). */
  const [emailVerified, setEmailVerified] = useState<boolean | null>(null);
  /** TLP-008: a reset waiting to complete, shown above the vault with a cancel. */
  const [pendingReset, setPendingReset] = useState<PendingReset | null>(null);
  // The Vault Key, decrypted entries and profile live in the in-memory vault store (TLP-013).
  // Locking drops the Vault Key and entries. The wrapping key is held only during sign-in.
  const { entries } = useSyncExternalStore(vaultStore.subscribe, vaultStore.getSnapshot);
  const wrappingKey = useRef<CryptoKey | null>(null);
  /**
   * The Auth Hash of the login on its way, kept only until afterSignIn: finishing a master
   * password change that stopped half-way names it (TLP-007).
   */
  const loginAuthHash = useRef<string | null>(null);
  const userId = useRef('');
  // The account settings from the last GET /profile, kept in state so a change applies at once.
  const [settings, setSettings] = useState<Profile['settings'] | null>(null);
  /**
   * Counts every change of the shown reset made here (a profile applied, a cancel), so a sync
   * poll's profile read that started before one does not bring back an older state.
   */
  const resetChanges = useRef(0);
  const applyProfile = useCallback((p: Profile) => {
    vaultStore.setProfile(p);
    setSettings(p.settings);
    setEmailVerified(Boolean(p.emailVerifiedAt));
    resetChanges.current++;
    setPendingReset(p.pendingReset ?? null);
  }, []);
  /**
   * Shows a reset learned apart from a whole profile (a sync poll, this tab's cancel). The cached
   * profile gets it too: a later apply of that cache with one field changed (a settings save)
   * must not bring back the earlier reset state.
   */
  const showReset = useCallback((r: PendingReset | null) => {
    const p = vaultStore.profile;
    if (p) {
      const { pendingReset: _old, ...rest } = p;
      vaultStore.setProfile(r ? { ...rest, pendingReset: r } : rest);
    }
    resetChanges.current++;
    setPendingReset(r);
  }, []);

  /** TLP-002: checks a code for the given email. A wrong (400), expired (410) and locked
   *  (429) code each get their own message (TPASS-129 AC2). */
  const checkCode = async (mail: string, code: string) => {
    try {
      await api.verifyEmail(mail, code);
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.status === 400) throw new Error(CODE_WRONG);
        if (err.status === 410) throw new Error(CODE_EXPIRED);
        if (err.status === 429) throw new Error(CODE_LOCKED);
      }
      throw new Error('Could not check the code. Check your connection and try again.');
    }
  };

  /** After verifying from the vault: the cached profile says so too, so a later
   *  applyProfile (saving settings) cannot bring the banner back. */
  const markVerified = () => {
    const p = vaultStore.profile;
    if (p) vaultStore.setProfile({ ...p, emailVerifiedAt: p.emailVerifiedAt || new Date().toISOString() });
    setEmailVerified(true);
    void api.getProfile().then(applyProfile, () => undefined);
  };

  /** Where the next sync poll starts (TLP-033); set by a full load and moved only by polls. */
  const syncCursor = useRef('');
  /**
   * Ids deleted for good since this unlock (here or on another device), with the highest
   * version known deleted (Infinity once the id is gone): a save answer that arrives after the
   * deletion must not add the entry again. Kept per vault key in a WeakMap, so the map never
   * holds the key itself: locking drops the key, and a new key starts afresh.
   */
  const deleted = useRef(new WeakMap<CryptoKey, Map<string, number>>());
  const deletedForGood = (key: CryptoKey) => {
    let ids = deleted.current.get(key);
    if (!ids) deleted.current.set(key, (ids = new Map()));
    return ids;
  };
  const loadEntries = useCallback(async () => {
    const key = vaultStore.key;
    if (!key) return;
    const before = vaultStore.getSnapshot().entries;
    const items = await api.listItems();
    const { entries } = await decryptAll(key, userId.current, items);
    // Expired history leaves the shown entries at once; saving the pruned copies back may fail.
    vaultStore.setEntries(key, (now) => mergeFullRead(before, now, withinHistoryRule(entries), deletedForGood(key)));
    // The server's cursor was taken before the first page, so an edit saved on another device to
    // a page already read comes with the first poll. Without one (an older API), the newest change
    // read less the settle window.
    syncCursor.current = items.cursor ?? cursorAfterLoad(items);
    // Old passwords past 30 days leave the history on unlock (TPASS-205), saved in the background.
    void savePrunedHistory({ vaultKey: key, userId: userId.current, updateItem: api.updateItem }, entries).then((saved) => {
      if (!saved.length || vaultStore.key !== key) return;
      const byId = new Map(saved.map((e) => [e.id, e]));
      vaultStore.setEntries(key, (all) => all.map((e) => (byId.get(e.id)?.version ?? 0) > e.version ? byId.get(e.id)! : e));
    });
  }, []);

  /**
   * Shows the vault once its entries are loaded. A lock that arrives during the load (another
   * tab, the button, idle or sleep) wins: the locked screen stays, as for a shared unlock.
   */
  const openVault = useCallback(async () => {
    const key = vaultStore.key;
    setScreen({ name: 'busy', label: 'Decrypting your vault…' });
    await loadEntries();
    if (!key || vaultStore.key !== key) return;
    setScreen(vaultScreen());
  }, [loadEntries, vaultScreen]);

  /**
   * A completed recovery ended every sign-in in this browser; the other tabs wait (handover)
   * until the login that follows has its session, or until it cannot go on.
   */
  const recoveryHandover = useRef(false);
  const releaseRecoveryHandover = useCallback(() => {
    if (!recoveryHandover.current) return;
    recoveryHandover.current = false;
    replacingSignIn.current = false;
    announceHandover('handover-done');
  }, []);

  /** After Cognito accepts the code: load the profile, or create the vault on first sign-in. */
  const afterSignIn = useCallback(async () => {
    const wk = wrappingKey.current!;
    const authHash = loginAuthHash.current;
    loginAuthHash.current = null;
    userId.current = await auth.userId();
    await api.startSession();
    releaseRecoveryHandover();
    let profile;
    try {
      profile = await api.getProfile();
    } catch (err) {
      if (!(err instanceof ApiError && err.status === 404)) throw err;
      setScreen({ name: 'busy', label: 'Creating your vault…' });
      const vault = await createVault(wk);
      applyProfile(await api.createProfile(vault.profile));
      vaultStore.open(vault.vaultKey);
      wrappingKey.current = null;
      setScreen({ name: 'recoveryShow', words: vault.words });
      return;
    }
    applyProfile(profile);
    const opened = await openMasterSlot(profile.slots, wk);
    vaultStore.open(opened.vaultKey);
    gavePassword();
    wrappingKey.current = null;
    if ((opened.pending || profile.masterChangeUnfinished) && authHash) {
      // A master password change stopped half-way, and this login used its new password: the
      // API sets that password in Cognito again and makes its slot the master slot, or (when
      // that was done) ends the other sign-ins and sends the email (TLP-007, TPASS-145).
      try {
        applyProfile(await api.promoteMasterPassword(authHash));
      } catch (err) {
        // 409: the change that made the slot finished it first, or may still be running (then
        // this session keeps the pending slot open and a later login finishes it).
        if (!(err instanceof ApiError && err.status === 409)) throw err;
        applyProfile(await api.getProfile());
      }
    }
    if (profile.recoveryKeyRequired) {
      // The recovery key was never confirmed (setup or a new key was left before the word
      // check). Its words were shown once and are gone, so a new key replaces it now, while
      // this sign-in is fresh; the vault opens after the check (TPASS-217 AC2, TLP-040).
      setScreen({ name: 'busy', label: 'Creating a new recovery key…' });
      // After a promote the slot this login opened is the master slot.
      const masterSlot = opened.pending ? profile.slots.masterPending! : profile.slots.master;
      const fresh = await newRecoveryKey(masterSlot, wk);
      applyProfile(await api.replaceRecoveryKey(fresh.body));
      setScreen({ name: 'recoveryShow', words: fresh.words, reason: 'unfinished' });
      return;
    }
    await openVault();
  }, [openVault, applyProfile, releaseRecoveryHandover]);

  /**
   * Shows the code step. At login every failure gives LOGIN_FAILED: a wrong code keeps the
   * code screen for a retry, anything else signs out and starts the login again.
   */
  const toStep = useCallback(
    (step: SignInStep, mode: 'signup' | 'login') => {
      const failLogin = async () => {
        // The login after a completed recovery cannot go on: the other tabs stop waiting.
        releaseRecoveryHandover();
        wrappingKey.current = null;
        loginAuthHash.current = null;
        vaultStore.clear();
        setSettings(null);
        await auth.signOut().catch(() => undefined);
        setScreen({ name: 'login', error: LOGIN_FAILED });
      };
      const submit = async (code: string) => {
        try {
          await step.submit(code);
        } catch (err) {
          if (mode === 'signup') throw new Error(authMessage(err));
          if (err instanceof AuthError && err.code === 'code') throw new Error(LOGIN_FAILED);
          return failLogin();
        }
        try {
          await afterSignIn();
        } catch {
          if (mode === 'login') return failLogin();
          releaseRecoveryHandover();
          await auth.signOut().catch(() => undefined);
          setScreen({ name: 'login', error: 'Signed in, but the vault could not be opened. Check your connection and log in again.' });
        }
      };
      setScreen(step.kind === 'mfaSetup' ? { name: 'mfaSetup', secret: step.secret, submit } : { name: 'mfa', submit });
    },
    [afterSignIn, setScreen, releaseRecoveryHandover],
  );

  /**
   * Signup (TLP-001): only the Auth Hash goes to Cognito. An email that is already
   * registered gets exactly the same next screen as a new one.
   */
  const signup = async (mail: string, password: string) => {
    const keys = await deriveKeys(password, mail);
    try {
      await auth.signUp(mail, keys.authHash);
    } catch (err) {
      if (!(err instanceof AuthError && err.code === 'exists')) throw new Error(authMessage(err));
    }
    setScreen({
      name: 'verifyEmail',
      email: mail,
      next: async () => {
        try {
          const step = await auth.signIn(mail, keys.authHash);
          wrappingKey.current = keys.wrappingKey;
          setEmail(mail);
          toStep(step, 'signup');
        } catch (err) {
          throw new Error(authMessage(err));
        }
      },
    });
  };

  /** Login (TLP-004): /prelogin, derive the keys here, then only the Auth Hash goes to Cognito. */
  const login = async (mail: string, password: string) => {
    let step: SignInStep;
    let keys: Awaited<ReturnType<typeof deriveKeys>>;
    try {
      const { kdf } = await api.prelogin(mail);
      keys = await deriveKeys(password, mail, kdf);
      step = await auth.signIn(mail, keys.authHash);
    } catch {
      throw new Error(LOGIN_FAILED);
    }
    wrappingKey.current = keys.wrappingKey;
    loginAuthHash.current = keys.authHash;
    setEmail(mail);
    toStep(step, 'login');
  };

  /**
   * Lost MFA device (TLP-008). The Auth Hash is derived as at login; the recovery key's
   * verifier is derived here from the words, and only the two are sent. With the key the TOTP
   * device is off at once, and the usual login goes on to set up a new authenticator. Without
   * it a reset is requested: resolves to its completion time. Any wrong detail gets the same
   * message.
   */
  const lostMfa = async (mail: string, password: string, words: string[] | null): Promise<string | null> => {
    let authHash: string;
    let verifier: string | undefined;
    try {
      const { kdf } = await api.prelogin(mail);
      authHash = (await deriveKeys(password, mail, kdf)).authHash;
      if (words) verifier = await recoveryVerifier(words);
    } catch {
      throw new Error(RESET_REFUSED);
    }
    let res;
    try {
      res = await api.resetMfa({ email: mail, authHash, verifier });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'reset_pending') {
        const at = (err.body as { completesAt?: string } | undefined)?.completesAt;
        throw new Error(at ? `A reset is already waiting. It completes on ${resetTime(at)}.` : 'A reset is already waiting.');
      }
      if (err instanceof ApiError && err.status === 429) throw new Error(RECOVERY_BLOCKED);
      if (err instanceof ApiError && err.status === 403) throw new Error(RESET_REFUSED);
      throw new Error('Something went wrong. Try again.');
    }
    if (res.reset === 'pending') return res.completesAt;
    try {
      await login(mail, password);
    } catch {
      // Two-step login is off; a plain login sets up the new authenticator.
      setScreen({ name: 'login', error: 'Two-step login was reset. Log in to set up your new authenticator.' });
    }
    return null;
  };

  /**
   * Forgot master password (TLP-038). The steps keep what they prove here, never in the UI:
   * the token from the email code and recovery key, the key that opens the recovery slot, and
   * the slot the server releases only after the authenticator code. The new master password
   * wraps the same Vault Key, so every entry stays as it is; then the usual login (with a new
   * authenticator code) opens the vault, which first asks for a new recovery key (TLP-040).
   */
  const forgot = useRef<{
    email: string;
    token: string;
    slotKey?: CryptoKey;
    slot?: { kdf: KdfSettings; recovery: string };
    /** TLP-042: the token only sets the new master password of an emptied account. */
    startOver?: boolean;
  } | null>(null);

  const forgotStart = async (mail: string) => {
    try {
      await api.recoveryStart(mail);
    } catch (err) {
      if (err instanceof ApiError && err.status === 400) throw new Error('Enter the email of your account.');
      throw new Error('Something went wrong. Try again.');
    }
  };

  /** Resolves to the next step: the authenticator code, or straight to the new password after a waited recovery (TLP-039). */
  const forgotVerify = async (mail: string, code: string, words: string[]): Promise<'mfa' | 'password'> => {
    const keys = await recoveryKeys(words);
    let res: Awaited<ReturnType<typeof api.recoveryVerify>>;
    try {
      res = await api.recoveryVerify({ email: mail, code, verifier: keys.verifier });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'invalid_code') throw new Error('That code is not right. Check the email and try again.');
        if (err.code === 'code_expired') throw new Error('That code has expired. Send a new code.');
        if (err.code === 'code_locked') throw new Error('Too many wrong codes. Send a new code.');
        if (err.code === 'wrong_recovery_key') throw new Error(WRONG_RECOVERY_KEY);
        if (err.code === 'recovery_blocked') throw new Error(RECOVERY_BLOCKED);
      }
      throw new Error('Something went wrong. Try again.');
    }
    forgot.current = { email: mail, token: res.recoveryToken, slotKey: keys.slotKey };
    if (res.waited && res.kdf && res.slots) {
      forgot.current.slot = { kdf: res.kdf, recovery: res.slots.recovery };
      return 'password';
    }
    return 'mfa';
  };

  /** TLP-039: the authenticator is lost too. Resolves to when the wait ends. */
  const forgotRequestWait = async (): Promise<string> => {
    const f = forgot.current;
    if (!f) throw new Error('Start again from the first step.');
    try {
      const { completesAt } = await api.recoveryRequestWait(f.token);
      forgot.current = null;
      return completesAt;
    } catch (err) {
      if (err instanceof ApiError && err.code === 'reset_pending') {
        const at = (err.body as { completesAt?: string } | undefined)?.completesAt;
        throw new Error(at ? `A reset is already waiting. It completes on ${resetTime(at)}.` : 'A reset is already waiting.');
      }
      if (err instanceof ApiError && err.code === 'invalid_token') throw new Error('This recovery has expired. Start again from the first step.');
      throw new Error('Something went wrong. Try again.');
    }
  };

  const forgotMfa = async (code: string) => {
    const f = forgot.current;
    if (!f) throw new Error('Start again from the first step.');
    let res;
    try {
      res = await api.recoveryMfa({ recoveryToken: f.token, code });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'invalid_mfa_code') throw new Error('That code did not work. Wait for the next one and try again.');
        if (err.code === 'mfa_locked') throw new Error('Too many wrong codes. Start again from the first step.');
        if (err.code === 'invalid_token') throw new Error('This recovery has expired. Start again from the first step.');
        if (err.code === 'no_mfa_device') throw new Error('This account has no authenticator set up, so it cannot be recovered this way.');
      }
      throw new Error('Something went wrong. Try again.');
    }
    f.slot = { kdf: res.kdf, recovery: res.slots.recovery };
  };

  /**
   * TLP-042 (TPASS-234): the recovery key is lost too. The reset always waits 72 hours, also
   * when the authenticator is still at hand (Mohamed, 2026-12-20): proving an authenticator
   * code would replace the password at Cognito before the owner could cancel. After the wait
   * the email code alone goes on to the new master password.
   */
  const forgotStartOver = async (mail: string, code: string): Promise<StartOverResult> => {
    let res: Awaited<ReturnType<typeof api.recoveryStartOver>>;
    try {
      res = await api.recoveryStartOver({ email: mail, code });
    } catch (err) {
      if (err instanceof ApiError) {
        if (err.code === 'invalid_code') throw new Error('That code is not right. Check the email and try again.');
        if (err.code === 'code_expired') throw new Error('That code has expired. Go back to log in and start again.');
        if (err.code === 'code_locked') throw new Error('Too many wrong codes. Go back to log in and start again.');
        if (err.code === 'start_over_in_progress') throw new Error('The reset is still deleting your entries. Try again in a minute.');
        if (err.code === 'change_in_progress') throw new Error('A master password change is still running. Try again in a few minutes.');
        if (err.code === 'reset_pending') {
          const at = (err.body as { completesAt?: string } | undefined)?.completesAt;
          throw new Error(at ? `A reset is already waiting. It completes on ${resetTime(at)}.` : 'A reset is already waiting.');
        }
      }
      throw new Error('Something went wrong. Try again.');
    }
    if (res.recoveryToken) {
      forgot.current = { email: mail, token: res.recoveryToken, startOver: true };
      return { done: true };
    }
    return { completesAt: res.completesAt ?? '' };
  };

  /** TLP-042: the new master password of an emptied account; the usual login then sets up a fresh vault. */
  const startOverComplete = async (f: { email: string; token: string }, password: string) => {
    const { kdf } = await api.prelogin(f.email);
    const keys = await deriveKeys(password, f.email, kdf);
    try {
      await api.recoveryComplete({ recoveryToken: f.token, authHash: keys.authHash });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'invalid_token') {
        releaseRecoveryHandover();
        throw new Error('This reset has expired. Start again from the first step.');
      }
      throw new Error('Something went wrong. Try again.');
    }
    forgot.current = null;
    await auth.passwordChanged(f.email, keys.authHash);
    try {
      await login(f.email, password);
    } catch {
      releaseRecoveryHandover();
      setScreen({ name: 'login', error: 'Your master password was set. Log in with it to set up your fresh vault.' });
    }
  };

  const forgotComplete = async (password: string) => {
    const f = forgot.current;
    if (f?.startOver) return startOverComplete(f, password);
    if (!f?.slot || !f.slotKey) throw new Error('Start again from the first step.');
    const keys = await deriveKeys(password, f.email, f.slot.kdf);
    let masterSlot: string;
    try {
      masterSlot = await recoveredMasterSlot(f.slot.recovery, f.slotKey, keys.wrappingKey);
    } catch {
      throw new Error('Your recovery key does not open this vault.');
    }
    // Completing ends every sign-in, other tabs' in this browser too. They step aside
    // (handover) until this tab's login with the new password has its session, so the 401 of
    // an old sign-in there cannot log out (and clear the stored tokens of) the new one here;
    // then they reload on it (afterSignIn releases them).
    replacingSignIn.current = true;
    recoveryHandover.current = true;
    announceHandover('handover');
    try {
      await api.recoveryComplete({ recoveryToken: f.token, kdf: f.slot.kdf, masterSlot, authHash: keys.authHash });
    } catch (err) {
      releaseRecoveryHandover();
      if (err instanceof ApiError && err.code === 'invalid_token') {
        throw new Error('This recovery has expired. Start again from the first step.');
      }
      throw new Error('Something went wrong. Try again.');
    }
    forgot.current = null;
    await auth.passwordChanged(f.email, keys.authHash);
    try {
      await login(f.email, password);
    } catch {
      releaseRecoveryHandover();
      setScreen({ name: 'login', error: 'Your master password was changed. Log in with the new one.' });
    }
  };

  /** TLP-008: the emailed link; false when nothing waits for it. */
  const cancelByLink = async (link: string) => {
    try {
      await api.cancelResetByLink(link);
      return true;
    } catch (err) {
      if (err instanceof ApiError && err.status === 404) return false;
      if (err instanceof ApiError && err.code === 'reset_completing') throw new ResetCancelError(RESET_COMPLETING);
      throw err;
    }
  };

  /** TLP-008: the banner's cancel, from a signed-in device. */
  const cancelPendingReset = async () => {
    try {
      await api.cancelPendingReset();
    } catch (err) {
      if (err instanceof ApiError && err.code === 'reset_completing') throw new ResetCancelError(RESET_COMPLETING);
      if (!(err instanceof ApiError && err.status === 404)) throw err;
    }
    showReset(null);
    void api.getProfile().then(applyProfile, () => undefined);
  };

  /**
   * Lock (TLP-014): drop the Vault Key, any wrapping key and every decrypted entry, unmount the
   * vault views, and show /unlock in place of /vault. The session stays, so unlock needs only
   * the master password. Other tabs hear about it on the tlpass channel.
   */
  /** Goes up at every lock, so a long operation can tell that the page locked meanwhile. */
  const locks = useRef(0);
  const lockTab = useCallback(
    (announce: boolean) => {
      locks.current += 1;
      wrappingKey.current = null;
      vaultStore.lock();
      setScreen({ name: 'locked' }, { replace: true });
      if (announce) announceLock();
    },
    [setScreen],
  );
  const lock = useCallback(() => lockTab(true), [lockTab]);

  /**
   * TLP-019: opens this tab with a key another tab shared. The profile is fetched and applied
   * first, like a password unlock, so this tab uses the account's settings. A lock that arrives
   * while it loads wins (the key is no longer this one), and a failure locks properly, dropping
   * the key, so this tab neither answers key requests nor ignores the next shared unlock.
   */
  // Set while this tab steps aside for another tab's sign-in replacement (TLP-007).
  const handedOverRef = useRef(false);
  const openSharedKey = useCallback(
    async (key: CryptoKey) => {
      // Never while this tab needs the master password typed here (TLP-007), whichever path
      // the shared key came by.
      if (needPassword()) return;
      vaultStore.open(key);
      setScreen({ name: 'busy', label: 'Decrypting your vault…' });
      try {
        const profile = await api.getProfile();
        if (vaultStore.key !== key) return;
        applyProfile(profile);
        await loadEntries();
        if (vaultStore.key !== key) return;
        setScreen(vaultScreen());
      } catch {
        if (vaultStore.key === key) lockTab(false);
      }
    },
    [setScreen, applyProfile, loadEntries, lockTab, vaultScreen],
  );

  /**
   * Logout (TLP-006): drop the keys and entries, end the sign-in (RevokeToken, DELETE
   * /sessions/current, stored token), tell the other tabs, then load /login in place of this
   * page, so no vault page is left in history and nothing decrypted survives in memory.
   */
  const loggingOut = useRef(false);
  const logout = useCallback(async (announce = true, to = '/login') => {
    // Once per page: this page's own logout broadcast, or a 401 on the way out, must not start
    // a second one that would load another URL over the first.
    if (loggingOut.current) return;
    loggingOut.current = true;
    vaultStore.clear();
    setSettings(null);
    wrappingKey.current = null;
    userId.current = '';
    setEmail('');
    setScreenState({ name: 'busy', label: 'Logging out…' });
    await endSignIn({
      idToken: () => auth.idToken(),
      signOut: () => auth.signOut(),
      endSession: (token) => api.endSession(token),
      clearStoredTokens,
    });
    if (announce) announceLogout();
    window.location.replace(to);
  }, []);

  /**
   * Ends this sign-in like logout, but stays on the page and shows the login screen with a
   * message: for a step that needs a fresh sign-in (TLP-040), not for leaving TLPass.
   */
  const relogin = useCallback(async (message: string) => {
    vaultStore.clear();
    setSettings(null);
    wrappingKey.current = null;
    setScreenState({ name: 'busy', label: 'Signing out…' });
    await endSignIn({
      idToken: () => auth.idToken(),
      signOut: () => auth.signOut(),
      endSession: (token) => api.endSession(token),
      clearStoredTokens,
    }).catch(() => undefined);
    setScreen({ name: 'login', error: message });
  }, [setScreen]);

  // A valid refresh token opens the unlock screen (the vault stays locked: the keys were in the
  // closed page's memory); without one, the page the URL names, or the login page.
  // Runs once per page: navigate changes with every URL, so the effect must not act again.
  const resumed = useRef(false);
  useEffect(() => {
    if (!resumable || resumed.current) return;
    let current = true;
    void (async () => {
      const mail = await resumeOnce();
      let sub = '';
      if (mail) sub = await auth.userId().catch(() => '');
      if (!current) return;
      resumed.current = true;
      if (mail && sub) {
        userId.current = sub;
        setEmail(mail);
        // Another tab that is unlocked shares its key (TLP-019); else the unlock screen. Not on
        // the reload that ends a handover: that tab asks for the master password again.
        const key = needPassword() ? null : await requestKey(sub);
        if (!current) return;
        // A handover that began while the request was out makes its answer void (TLP-007).
        if (key && !needPassword()) {
          await openSharedKey(key);
          return;
        }
        // Stepped aside meanwhile: the handover's busy screen stays, and its end reloads.
        if (handedOverRef.current) return;
        setScreen({ name: 'locked' }, { replace: true });
      } else {
        setScreen(startPath === '/login' ? loginScreen() : (PUBLIC[startPath] ?? loginScreen()), { replace: true });
      }
    })();
    return () => {
      current = false;
    };
  }, [setScreen, resumable, startPath, openSharedKey]);

  // TLP-019: another tab's lock locks this one; its unlock opens this one with the same key;
  // a new tab's key request is answered while this one is unlocked. Nothing is announced back.
  const halfSteppedUpRef = useRef<() => boolean>(() => false);
  const screenNameRef = useRef(screen.name);
  screenNameRef.current = screen.name;
  useEffect(
    () =>
      listenToTabs({
        userId: () => userId.current,
        key: () => vaultStore.key,
        // A step-up already under way has ended this tab's sign-in: log out to a fresh login.
        onLock: () => halfSteppedUpRef.current() || lockTab(false),
        onUnlock: (key) => {
          // A tab that stepped aside for a master password change takes no shared key.
          if (screenNameRef.current !== 'locked' || needPassword()) return;
          void openSharedKey(key);
        },
      }),
    [lockTab, openSharedKey],
  );

  // TPASS-154: any 401 from a signed-in API call means this sign-in has ended (for example from
  // the sessions list on another device), so the portal logs out.
  // While a tab replaces the shared sign-in (TLP-007), the old one's 401s are expected: a
  // logout then would clear the stored tokens of the new sign-in.
  const replacingSignIn = useRef(false);
  const handedOver = handedOverRef;
  useEffect(() => {
    setUnauthorizedHandler(() => {
      if (!replacingSignIn.current && !handedOver.current) void logout();
    });
    return () => setUnauthorizedHandler(() => undefined);
  }, [logout]);

  // Another tab logged out: this one ends its own sign-in too, without announcing it again.
  // Not while this tab is replacing the sign-in: a tab still on the old one logs out on its
  // 401 if it missed the handover, and that must not end the new sign-in here.
  useEffect(
    () =>
      onLogoutElsewhere(() => {
        if (!replacingSignIn.current) void logout(false);
      }),
    [logout],
  );

  // Another tab is replacing the sign-in for a master password change (TLP-007): this one
  // drops its keys and waits, then loads afresh on the new sign-in (the unlock screen). A
  // failed step-up there logs out, which this tab hears as a logout.
  useEffect(() => {
    let fallback: ReturnType<typeof setTimeout> | undefined;
    let stored = false;
    // Loads afresh. When the requirement could not be stored, a reload would forget it: the
    // tab stays on this page, locked, and the unlock reads the profile afresh instead.
    const afterHandover = () => {
      clearTimeout(fallback);
      if (stored) return window.location.reload();
      handedOver.current = false;
      setScreenState({ name: 'locked' });
    };
    const stop = onHandoverElsewhere((phase) => {
      if (!userId.current || replacingSignIn.current) return;
      if (phase === 'handover') {
        handedOver.current = true;
        vaultStore.clear();
        wrappingKey.current = null;
        setScreenState({ name: 'busy', label: 'Your sign-in is being renewed in another tab…' });
        // From now until a master password is typed here, no shared key opens this tab.
        mustTypePassword = true;
        stored = requirePassword();
        fallback = setTimeout(afterHandover, 10 * 60_000);
      } else if (handedOver.current) {
        afterHandover();
      }
    });
    return () => {
      stop();
      clearTimeout(fallback);
    };
  }, []);

  // A page restored from the back-forward cache could still hold the vault: load it afresh.
  useEffect(() => {
    const reload = (event: PageTransitionEvent) => {
      if (event.persisted) window.location.reload();
    };
    window.addEventListener('pageshow', reload);
    return () => window.removeEventListener('pageshow', reload);
  }, []);

  /**
   * TLP-018: a wrong master password is counted on the server (POST /unlock/failed), so a reload
   * does not reset it. The server's count is the count for the whole sign-in: it includes
   * failures before a reload, and a right password in another tab resets it. Each wrong
   * password has its own id. A report whose answer did not arrive is kept and sent again, with
   * the same id, before the next one; the server counts an id once, so a report that reached
   * it but lost its answer is not counted twice. Until then kept reports count in this page,
   * so 5 in a row log out even when every call fails. A right password resets the count, with
   * its own id: resets go one at a time, in order, and the server applies an id once, so one sent
   * again cannot clear wrong passwords counted after it (in another tab). A wrong password waits
   * for the resets before it, and sends again one that did not arrive. The
   * 5th ends the sign-in: the server deletes its session record and emails the user, and the
   * portal logs out completely, to a login that asks for the password and code again.
   */
  const unlockReports = useRef({
    server: 0,
    pending: [] as string[],
    /** Resets not yet answered, oldest first; the first may be on its way. */
    resets: [] as string[],
    sending: null as Promise<void> | null,
    /** Moves on with every right password, here or in another tab; older reports are dropped. */
    generation: 0,
    /**
     * The last reset the server has applied, as far as this page knows: every failure names
     * it, so the server does not count one that a newer reset overtook on its way (a right
     * password in another tab). '' before any.
     */
    since: '',
  });
  /** Sends the resets in order, one at a time; callers share the run that is on its way. */
  const sendResets = useCallback((): Promise<void> => {
    const r = unlockReports.current;
    r.sending ??= (async () => {
      try {
        while (r.resets.length > 0) {
          const id = r.resets[0];
          await api.reportUnlockSucceeded(id);
          r.since = id;
          if (r.resets[0] === id) r.resets.shift();
        }
      } finally {
        r.sending = null;
      }
    })();
    return r.sending;
  }, []);
  // A right password in another tab ends the row too: failures this tab had not reported yet
  // came before it and must not count against the new allowance. That tab's reset clears the
  // server count, and this tab queues the same reset id, so its next failure cannot reach the
  // server before that reset, even if the other tab's send is slow, fails or the tab closes.
  // The server applies an id once, so the reset sent from both tabs counts once.
  useEffect(
    () =>
      onUnlockedElsewhere((reset) => {
        const r = unlockReports.current;
        r.generation += 1;
        Object.assign(r, { server: 0, pending: [] });
        if (reset && !r.resets.includes(reset)) r.resets = [...r.resets, reset];
      }),
    [],
  );
  const wrongUnlock = async (): Promise<UnlockResult> => {
    const r = unlockReports.current;
    r.pending.push(crypto.randomUUID());
    let ended = false;
    try {
      if (r.sending) await r.sending.catch(() => undefined);
      if (r.resets.length > 0) await sendResets();
      let adopted = 0;
      while (r.pending.length > 0 && !ended) {
        const generation = r.generation;
        const id = r.pending[0];
        const reported = await api.reportUnlockFailed(id, r.since);
        ended = reported.ended;
        // A right password elsewhere while this was on its way has already dropped the rest.
        if (r.generation !== generation) continue;
        if (reported.stale) {
          // Not counted: the server has applied a reset this page did not know of (another
          // device's, or one from before this page loaded). This failure came after it, so it
          // is sent again naming that reset.
          // The server's count is that reset's, so failures this page counted before it no
          // longer apply, even if the retry below gets no answer.
          if (++adopted > 3) throw new Error('wrong-unlock reset kept changing');
          r.since = reported.reset ?? '';
          r.server = MAX_WRONG_UNLOCKS - reported.attemptsLeft;
          continue;
        }
        if (r.pending[0] === id) r.pending.shift();
        r.server = ended ? MAX_WRONG_UNLOCKS : MAX_WRONG_UNLOCKS - reported.attemptsLeft;
      }
    } catch (err) {
      // A 401 means the sign-in has already ended; the 401 handler logs out.
      if (err instanceof ApiError && err.status === 401) return { attemptsLeft: 0 };
    }
    const attemptsLeft = ended ? 0 : MAX_WRONG_UNLOCKS - r.server - r.pending.length;
    if (attemptsLeft <= 0) {
      Object.assign(r, { server: 0, pending: [], resets: [] });
      await logout(true, '/login?reason=wrong-unlock');
      return { attemptsLeft: 0 };
    }
    return { attemptsLeft };
  };

  /**
   * Unlock inside the session (TLP-013): master password only, no MFA and no Cognito call.
   * The keys are derived here from the profile kept in memory; nothing is sent.
   */
  const unlock = async (password: string): Promise<UnlockResult> => {
    try {
      await vaultStore.unlock(password, email, () => api.getProfile());
      gavePassword();
    } catch (err) {
      if (err instanceof WrongPasswordError) return wrongUnlock();
      if (err instanceof PendingChangeError) {
        // Not a wrong password: a fresh login promotes the pending slot (afterSignIn).
        await logout(true, '/login?reason=change-pending');
        return true;
      }
      throw err;
    }
    // TLP-018: a right password resets the count, in the background. Failures this page had not
    // reported are dropped. Resets already queued stay ahead of this one and are sent first: one
    // may be another tab's, still on its way from that tab, and only once its id is applied can
    // it no longer clear failures counted after this one. A reset that does not arrive is sent
    // again, with the same id, before the next failure.
    const r = unlockReports.current;
    const reset = crypto.randomUUID();
    r.resets = [...r.resets, reset];
    r.generation += 1;
    Object.assign(r, { server: 0, pending: [] });
    void sendResets().catch(() => undefined);
    announceUnlocked(reset);
    // A recovery key that was never confirmed needs a fresh sign-in to be replaced (TLP-040):
    // the vault stays closed until then.
    if (vaultStore.profile?.recoveryKeyRequired) {
      await relogin(UNFINISHED_RECOVERY);
      return true;
    }
    // Settings changed on another device apply from this unlock on (TLP-015). The unlock itself
    // used the profile in memory; a failed refresh keeps the settings this tab already has.
    void api.getProfile().then(applyProfile, () => undefined);
    if (vaultStore.key) announceUnlock(userId.current, vaultStore.key);
    try {
      await openVault();
    } catch {
      await logout();
    }
    return true;
  };

  const save = async (id: string, data: EntryData, version?: number, lastChangedAt?: string) => {
    const key = vaultStore.key!;
    const body = await toRecord(key, userId.current, id, data, lastChangedAt);
    const stored = version === undefined ? await api.createItem(body) : await api.updateItem({ ...body, version });
    const entry = await decryptItem(key, userId.current, stored);
    // By version, like a poll: a newer version a poll merged while this save was on its way
    // stays (TLP-033); the poll has moved the cursor past it, so it would not come again.
    vaultStore.setEntries(key, (all) => mergeChanges(all, [entry], [], deletedForGood(key)));
  };

  /**
   * CSV import (TLP-031): each batch is encrypted here and saved with one POST /items call.
   * Imported entries go to Other with priority low, and their last-changed date is today.
   * When a batch fails, the vault is read again and the imported ids that are really stored
   * are counted (a batch can stop part way, or its answer can be lost), so the count is right
   * and a re-run offers exactly those entries as duplicates (TPASS-210).
   */
  const importEntries = async (entries: EntryData[], onProgress: (saved: number) => void) => {
    const key = vaultStore.key!;
    const sent = new Set<string>();
    // A lock (button, shortcut, idle, sleep or another tab) stops the import: no new batch, and
    // the rows not yet saved are dropped (TLP-014). Saved batches stay for duplicate detection.
    const locked = new AbortController();
    const unsubscribe = vaultStore.subscribe(() => {
      if (vaultStore.key !== key) locked.abort(new Error('locked'));
    });
    const addStored = async (items: StoredItem[]) => {
      if (locked.signal.aborted) return;
      const added = await Promise.all(items.map((item) => decryptItem(key, userId.current, item)));
      vaultStore.setEntries(key, (all) => [...all.filter((e) => !added.some((a) => a.id === e.id)), ...added]);
    };
    try {
      return await runImport(
        entries,
        async (batch) => {
          locked.signal.throwIfAborted();
          const records = await Promise.all(batch.map((data) => toRecord(key, userId.current, crypto.randomUUID(), data)));
          locked.signal.throwIfAborted();
          records.forEach((r) => sent.add(r.id));
          try {
            await addStored((await api.createItems(records)).items);
          } catch (err) {
            const partial = (err instanceof ApiError && (err.body as { items?: StoredItem[] } | undefined)?.items) || [];
            await addStored(partial);
            throw err;
          }
        },
        onProgress,
        undefined,
        undefined,
        locked.signal,
      );
    } catch (err) {
      if (!(err instanceof ImportStoppedError)) throw err;
      // Locked: nothing more is read or decrypted; the screen is gone with the vault.
      if (locked.signal.aborted) throw err;
      if (err.cause instanceof AuthError) {
        await logout();
        throw err;
      }
      const ids = [...sent];
      // Without a fresh read of the vault the count is unknown, and the screen blocks a re-run.
      const stored = await countStored(ids).catch(() => null);
      throw new ImportStoppedError(stored, err.cause, ids);
    } finally {
      unsubscribe();
    }
  };

  /** Reads the vault from the server into the cache and returns it; throws when it cannot. */
  const readVault = async () => {
    const key = vaultStore.key;
    if (!key) throw new Error('locked');
    const before = vaultStore.getSnapshot().entries;
    const { entries } = await decryptAll(key, userId.current, await api.listItems());
    // Merged, not replaced: a newer version a poll applied meanwhile stays (TLP-033).
    vaultStore.setEntries(key, (now) => mergeFullRead(before, now, entries, deletedForGood(key)));
    return vaultStore.key === key ? vaultStore.getSnapshot().entries : entries;
  };

  /** Reads the vault again and counts which of these imported ids are stored. */
  const countStored = async (ids: string[]) => {
    const sent = new Set(ids);
    return (await readVault()).filter((e) => sent.has(e.id)).length;
  };
  const shouldTouch = useRef(touchDebouncer());
  const pendingTouch = useRef(new Map<string, Promise<void>>());

  const conflictAware = async (fn: () => Promise<void>) => {
    try {
      await fn();
    } catch (err) {
      if (err instanceof ApiError && err.status === 403 && err.code === 'email_unverified') {
        setEmailVerified(false);
        throw new Error('Verify your email before saving entries: enter the code from your email at the top of the vault.');
      }
      if (err instanceof ConflictError || (err instanceof ApiError && err.status === 409)) {
        await loadEntries();
        throw err instanceof ConflictError ? err : new ConflictError();
      }
      if (err instanceof AuthError) {
        await logout();
      }
      throw new Error('Could not save. Check your connection and try again.');
    }
  };

  const replace = async (stored: Promise<StoredItem>) => {
    const item = await stored;
    const key = vaultStore.key!;
    const entry = await decryptItem(key, userId.current, item);
    vaultStore.setEntries(key, (all) => replaceIfNewer(all, entry));
  };

  const actions: VaultActions = {
    add: (data) => conflictAware(() => save(crypto.randomUUID(), data)),
    update: (entry, data, choose) =>
      conflictAware(async () => {
        // A 'last used' save from a copy in this tab is not a conflict with this edit.
        await pendingTouch.current.get(entry.id);
        const latest = vaultStore.getSnapshot().entries.find((e) => e.id === entry.id);
        const { version, lastUsedAt } = editBase(entry, latest);
        const withUse = lastUsedAt ? { ...data, lastUsedAt } : data;
        const key = vaultStore.key!;
        const saved = await saveEdit({ vaultKey: key, userId: userId.current, updateItem: api.updateItem, choose }, entry, withUse, version);
        vaultStore.setEntries(key, (all) => all.map((e) => (e.id === saved.id ? saved : e)));
      }),
    trash: (entry) => conflictAware(() => replace(api.trashItem(entry.id))),
    restore: (entry) => conflictAware(() => replace(api.restoreItem(entry.id))),
    remove: (entry) =>
      conflictAware(async () => {
        await api.deleteItem(entry.id);
        deletedForGood(vaultStore.key!).set(entry.id, Infinity);
        vaultStore.setEntries(vaultStore.key!, (all) => all.filter((e) => e.id !== entry.id));
      }),
    emptyTrash: () =>
      conflictAware(async () => {
        // Only the entries in Trash when the request went out are known deleted, and only at the
        // version seen there: the server skips one restored on another device first (a newer
        // version), so a poll that brings it back live is merged. One trashed on another device
        // while the answer was on its way stays until a poll says otherwise.
        const sent = new Map(
          vaultStore
            .getSnapshot()
            .entries.filter((e) => e.deletedAt)
            .map((e) => [e.id, e.version] as const),
        );
        await api.emptyTrash();
        const key = vaultStore.key;
        if (!key) return;
        const ids = deletedForGood(key);
        for (const [id, version] of sent) ids.set(id, Math.max(ids.get(id) ?? -Infinity, version));
        vaultStore.setEntries(key, (all) => all.filter((e) => !(sent.has(e.id) && e.version <= sent.get(e.id)!)));
      }),
    // Refresh: a failure is reported on screen; one that means the sign-in has ended logs out.
    reload: async () => {
      try {
        await loadEntries();
      } catch (err) {
        if (err instanceof AuthError || (err instanceof ApiError && err.status === 401)) {
          await logout();
          return;
        }
        throw new Error('Could not refresh. Check your connection and try again.');
      }
    },
    used: (entry) => {
      const key = vaultStore.key;
      if (!key || !shouldTouch.current(entry.id)) return;
      // In the background and silent: a failure only means 'last used' is not updated.
      const latest = vaultStore.getSnapshot().entries.find((e) => e.id === entry.id) ?? entry;
      const touch = touchLastUsed({ vaultKey: key, userId: userId.current, updateItem: api.updateItem }, latest)
        // A poll may have merged a newer version meanwhile: keep it.
        .then((saved) => vaultStore.setEntries(key, (all) => replaceIfNewer(all, saved)))
        .catch(() => undefined)
        .finally(() => pendingTouch.current.delete(entry.id));
      pendingTouch.current.set(entry.id, touch);
    },
    lock,
    openSettings: () => setScreen({ name: 'settings' }),
    openImport: () => setScreen({ name: 'import' }),
    logout: () => void logout(),
  };

  // When the URL changes by itself (Back, Forward, a typed address): a public URL opens its
  // screen; any other URL goes back to the screen the app is on, so no step can be skipped.
  const screenRef = useRef(screen);
  screenRef.current = screen;
  useEffect(() => {
    const current = screenRef.current;
    if (current.name === 'busy' || PATHS[current.name] === location.pathname) return;
    const target = PUBLIC[location.pathname];
    if (target && current.name === 'forgotPassword') {
      // Leaving the recovery form by the address abandons it, as Back does.
      releaseRecoveryHandover();
      forgot.current = null;
    }
    if (target) setScreenState(target);
    else navigate(PATHS[current.name], { replace: true });
  }, [location.pathname, navigate, releaseRecoveryHandover]);

  /** True while a new recovery key is being stored after its step-up (the busy screen). */
  const keyBusy = useRef(false);
  // Auto-lock runs on every screen that holds the Vault Key, the recovery words screens and the
  // wait while a new recovery key is stored included.
  const unlocked =
    screen.name === 'vault' ||
    screen.name === 'settings' ||
    screen.name === 'sessions' ||
    screen.name === 'masterPassword' ||
    screen.name === 'deleteAccount' ||
    screen.name === 'import' ||
    screen.name === 'recoveryReauth' ||
    screen.name === 'recoveryShow' ||
    screen.name === 'recoveryConfirm' ||
    (screen.name === 'busy' && keyBusy.current);

  /**
   * Sync (TLP-033): while unlocked and visible, every 60 seconds and when the tab becomes visible
   * again, fetch the entries changed after the sync cursor and merge them in. Unlock already does
   * a full load, and so does Refresh; they set the cursor. An empty vault polls from the epoch,
   * the same way. A 401 ends the sign-in. Each poll also reads the profile, so an open vault shows
   * an MFA reset requested on another device, and drops one cancelled elsewhere, within a poll
   * (TLP-008 AC3).
   */
  const syncNow = useCallback(async (signal?: AbortSignal) => {
    const key = vaultStore.key;
    if (!key) return;
    /** Merges one poll's changes; false when the vault locked (or changed key) meanwhile. */
    const apply = async (items: StoredItem[]) => {
      // An entry deleted for good elsewhere comes as {id, gone} with nothing to decrypt.
      const gone = items.filter((it) => it.gone).map((it) => it.id);
      const live = items.filter((it) => !it.gone);
      const changed = (await Promise.all(live.map((it) => decryptItem(key, userId.current, it).catch(() => null)))).filter(
        (e): e is NonNullable<typeof e> => e !== null,
      );
      if (vaultStore.key !== key) return false;
      const ids = deletedForGood(key);
      for (const id of gone) ids.set(id, Infinity);
      vaultStore.setEntries(key, (all) => mergeChanges(all, withinHistoryRule(changed), gone, ids));
      return true;
    };
    try {
      if (!syncCursor.current) await loadEntries();
      // Lock or a hidden tab aborts signal: no further page is asked for, and a poll abandoned
      // on its way (even on its last page) applies nothing and leaves the cursor.
      const seen = resetChanges.current;
      const [profile] = await Promise.all([api.getProfile(), syncOnce(syncCursor, api.listChangedItems, apply, signal)]);
      if (signal?.aborted || vaultStore.key !== key || resetChanges.current !== seen) return;
      showReset(profile.pendingReset ?? null);
    } catch (err) {
      if (err instanceof AuthError || (err instanceof ApiError && err.status === 401)) await logout();
      throw err;
    }
  }, [loadEntries, logout, showReset]);
  // No polls on the master password form: its step-up ends this sign-in for a moment, and a
  // poll then would get 401 and log out (TLP-007).
  // The screens that replace the sign-in (a fresh sign-in may leave it signed out for a retry)
  // do not poll; they still auto-lock.
  const polling =
    unlocked && screen.name !== 'masterPassword' && screen.name !== 'deleteAccount' && screen.name !== 'recoveryReauth';
  useEffect(() => (polling ? startPolling(syncNow) : undefined), [polling, syncNow]);
  /**
   * A fresh sign-in with MFA for the master password change (TLP-007), account deletion (TLP-011)
   * and a new recovery key (TLP-040): the server needs one from the last 5 minutes. This sign-in
   * ends and a new one starts with the current password and the code; a wrong code can be
   * retried with the same challenge. Leaving the form (cancel, auto-lock, logout) abandons a
   * half-done step-up.
   */
  const stepUp = useRef<{ authHash: string; step: SignInStep | null } | null>(null);
  useEffect(() => {
    if (screen.name !== 'masterPassword' && screen.name !== 'deleteAccount' && screen.name !== 'recoveryReauth') {
      stepUp.current = null;
    }
  }, [screen.name]);
  /**
   * A step-up already started has ended the sign-in the vault was opened with, so leaving the
   * form then logs out to a fresh login (which also releases the other tabs). True when it did.
   */
  const halfSteppedUp = () => {
    if (stepUp.current === null) return false;
    // A step-up still on its way sees this and stops (freshSignIn).
    stepUp.current = null;
    void logout(true, '/login?reason=reauth');
    return true;
  };
  /**
   * Every lock (the button, its shortcut, auto-lock) goes through this. On the recovery words
   * screens the words are dropped and the setup finishes at a fresh login, which makes and
   * checks a new key.
   */
  const lockOrReauth = () => {
    if (screen.name === 'recoveryShow' || screen.name === 'recoveryConfirm') {
      void relogin(
        screen.reason === 'replace'
          ? 'Log in again to finish setting up your new recovery key.'
          : 'Log in again to finish setting up your recovery key.',
      );
      return;
    }
    if (!halfSteppedUp()) lock();
  };
  // Another tab's lock takes the same way out (recovery words, a step-up under way) when it has
  // one; otherwise the tab locks without announcing it again.
  halfSteppedUpRef.current = () => {
    if (screen.name === 'recoveryShow' || screen.name === 'recoveryConfirm') {
      lockOrReauth();
      return true;
    }
    return halfSteppedUp();
  };
  const autoLockMinutes = settings?.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES;
  const { warning, stay } = useIdleLock(unlocked, autoLockMinutes, lockOrReauth);
  // TLP-017: lock after the device sleeps or the tab stays hidden for 15 minutes; on by default.
  useSleepLock(unlocked && (settings?.lockOnSleep ?? true), lockOrReauth);
  /**
   * Returns false when the sign-in could not go on; `away` then leaves the page signed out (by
   * default a logout to /login with the reauth message).
   */
  const freshSignIn = async (
    authHash: string,
    code: string,
    away: () => Promise<void> = () => logout(true, '/login?reason=reauth'),
  ): Promise<boolean> => {
    if (stepUp.current?.authHash !== authHash || !stepUp.current.step) {
      // Tracked before the old sign-in ends, so a lock from here on logs out (halfSteppedUp)
      // and this run stops at its next step instead of going on under a logged-out page.
      const mine = { authHash, step: null as SignInStep | null };
      stepUp.current = mine;
      replacingSignIn.current = true;
      announceHandover('handover');
      const token = await auth.idToken().catch(() => '');
      if (token) await api.endSession(token).catch(() => undefined);
      if (stepUp.current !== mine) return false;
      await auth.signOut();
      if (stepUp.current !== mine) return false;
      let step: SignInStep;
      try {
        step = await auth.signIn(email, authHash);
      } catch {
        if (stepUp.current !== mine) return false;
        stepUp.current = null;
        await away();
        return false;
      }
      if (stepUp.current !== mine) {
        await auth.signOut().catch(() => undefined);
        return false;
      }
      mine.step = step;
    }
    const current = stepUp.current;
    const step = current.step!;
    if (step.kind !== 'mfa') {
      stepUp.current = null;
      await away();
      return false;
    }
    try {
      await step.submit(code);
    } catch (err) {
      if (stepUp.current !== current) return false;
      if (err instanceof AuthError && err.code === 'code') throw new Error('That code did not work. Wait for the next one and try again.');
      stepUp.current = null;
      await away();
      return false;
    }
    if (stepUp.current !== current) {
      // Locked or left while the code was checked: the page is logging out already.
      await auth.signOut().catch(() => undefined);
      return false;
    }
    stepUp.current = null;
    // The new sign-in needs its session record, or the next request is refused. Tried twice;
    // without it the page logs out (which also releases the other tabs) instead of leaving
    // the handover open.
    const registered = await api
      .startSession()
      .catch(() => api.startSession())
      .then(
        () => true,
        () => false,
      );
    if (!registered) {
      await logout(true, '/login?reason=reauth');
      return false;
    }
    // The other tabs keep waiting until the caller has finished with the new sign-in (the
    // password change's outcome is known), so none loads the profile from before it.
    replacingSignIn.current = false;
    return true;
  };

  /**
   * A new master password from Settings (TLP-007). The new password has passed the rules, the
   * breach check and the confirmation in the form. The current password is checked here, so a
   * typo changes nothing; then a fresh sign-in with the MFA code. The Vault Key is wrapped
   * again under the new password in this browser (entries are not touched) and sent with both
   * Auth Hashes. Every other sign-in ends; this one stays. Resolves to the steps the server
   * could not finish after the change ("sessions", "email"; "unconfirmed" when the answer was
   * lost and only the stored slot shows the change), or null when the page is logging out.
   */
  const changeMasterPassword = async (current: string, next: string, code: string): Promise<string[] | null> => {
    const profile = vaultStore.profile;
    if (!profile) throw new Error('Something went wrong. Try again.');
    const old = await deriveKeys(current, email, profile.kdf);
    try {
      await openMasterSlot({ master: profile.slots.master }, old.wrappingKey);
    } catch {
      throw new Error('Your current master password is not right.');
    }
    if (!(await freshSignIn(old.authHash, code))) return null;
    // Other tabs wait (handover) until the change's outcome is known here, then reload against
    // the final profile, so none unlocks with a master slot the change replaces.
    try {
      return await changeOnNewSignIn(old, next, profile);
    } finally {
      announceHandover('handover-done');
    }
  };
  const changeOnNewSignIn = async (
    old: Awaited<ReturnType<typeof deriveKeys>>,
    next: string,
    profile: Profile,
  ): Promise<string[] | null> => {
    const fresh = await deriveKeys(next, email, profile.kdf);
    const masterSlot = await newMasterSlot(profile.slots.master, old.wrappingKey, fresh.wrappingKey);
    let changed: Profile & { incomplete?: string[] };
    try {
      changed = await api.changeMasterPassword({ kdf: profile.kdf, masterSlot, authHash: fresh.authHash, oldAuthHash: old.authHash });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'change_in_progress') {
        throw new Error('Another master password change is running. Wait a minute and try again.');
      }
      if (err instanceof ApiError && err.status < 500) {
        throw new Error('The change did not go through. Your current master password still works; try again.');
      }
      // No answer, a gateway error, or a failed change whose rollback failed too: Cognito may
      // have the new password. The profile says which: the new slot as master (done), or as
      // pending (Cognito has it, and a login with the new password finishes the change).
      const now = await api.getProfile().catch(() => null);
      if (now?.slots.master === masterSlot) {
        // The slot proves the password change. If the API marks it unfinished, this fresh
        // sign-in finishes it (other sign-ins end, the email goes out); otherwise whether those
        // happened is unknown.
        const finished = now.masterChangeUnfinished
          ? await api.promoteMasterPassword(fresh.authHash).catch(() => null)
          : null;
        changed = finished ?? { ...now, incomplete: ['unconfirmed'] };
      } else if (now && now.slots.masterPending !== masterSlot) {
        applyProfile(now);
        throw new Error('The change did not go through. Your current master password still works; try again.');
      } else {
        await logout(true, '/login?reason=change-unknown');
        return null;
      }
    }
    await auth.passwordChanged(email, fresh.authHash);
    const { incomplete = [], ...stored } = changed;
    applyProfile(stored);
    return incomplete;
  };

  /**
   * Delete my account (TLP-011). The master password is checked against the vault here, so a
   * typo changes nothing; then the fresh sign-in with the code that DELETE /account needs.
   */
  const verifyForDelete = async (password: string, code: string): Promise<boolean> => {
    const profile = vaultStore.profile;
    if (!profile) throw new Error('Something went wrong. Try again.');
    const keys = await deriveKeys(password, email, profile.kdf);
    try {
      await openMasterSlot({ master: profile.slots.master }, keys.wrappingKey);
    } catch {
      throw new Error('Your master password is not right.');
    }
    const ok = await freshSignIn(keys.authHash, code);
    // Nothing else waits on the new sign-in: the other tabs reload on it now.
    if (ok) announceHandover('handover-done');
    return ok;
  };

  /**
   * After the last confirmation: DELETE /account, then the logout cleanup without the API
   * call (the account and its sessions are gone): keys and entries dropped, tokens cleared,
   * the other tabs told, and /goodbye loaded in place of this page.
   */
  const deleteAccount = async () => {
    await api.deleteAccount();
    loggingOut.current = true;
    vaultStore.clear();
    setSettings(null);
    wrappingKey.current = null;
    await auth.signOut().catch(() => undefined);
    await clearStoredTokens().catch(() => undefined);
    await auth.accountDeleted(email).catch(() => undefined);
    announceLogout();
    window.location.replace('/goodbye');
  };

  /**
   * A new recovery key from Settings (TLP-040). The master password is checked here first, so a
   * typo changes nothing; then the fresh sign-in with the MFA code. The new words replace the
   * old ones at once and are shown and checked like the first setup.
   */
  const replaceRecoveryKey = async (password: string, code: string) => {
    const startLocks = locks.current;
    const profile = vaultStore.profile;
    if (!profile) throw new Error('Something went wrong. Try again.');
    const keys = await deriveKeys(password, email, profile.kdf);
    try {
      await openMasterSlot({ master: profile.slots.master }, keys.wrappingKey);
    } catch {
      throw new Error('That master password is not right.');
    }
    const signedIn = await freshSignIn(keys.authHash, code, async () => {
      // Other tabs waiting for this sign-in reload and find it ended.
      replacingSignIn.current = false;
      announceHandover('handover-done');
      await relogin('Log in again to create a new recovery key.');
    });
    if (!signedIn) return;
    // Other tabs wait (handover) until the new key's outcome is known here, then reload.
    keyBusy.current = true;
    try {
      await replaceOnNewSignIn(startLocks, profile, keys);
    } finally {
      keyBusy.current = false;
      announceHandover('handover-done');
    }
  };
  const replaceOnNewSignIn = async (
    startLocks: number,
    profile: Profile,
    keys: Awaited<ReturnType<typeof deriveKeys>>,
  ) => {
    // The page may have locked (auto-lock) while the sign-in ran: nothing more is done, and no
    // recovery words are shown on a locked page.
    if (locks.current !== startLocks) return;
    setScreen({ name: 'busy', label: 'Creating your new recovery key…' });
    const finishByLogin = () => relogin('Log in again to finish setting up your new recovery key.');
    // Back to Settings, unless the page locked meanwhile: then the locked screen stays.
    const backToSettings = () => {
      if (locks.current === startLocks) setScreen({ name: 'settings' });
    };
    let fresh;
    try {
      fresh = await newRecoveryKey(profile.slots.master, keys.wrappingKey);
      applyProfile(await api.replaceRecoveryKey(fresh.body));
    } catch (err) {
      if (err instanceof ApiError && err.status < 500) {
        // Refused: the current recovery key still works.
        backToSettings();
        return;
      }
      // No answer: the new key may be stored, which makes the old one useless and the vault
      // wait for the new one. Only a fresh login (which makes and checks a new key) can finish
      // that; if the profile shows no change, nothing happened.
      const now = await api.getProfile().catch(() => null);
      if (now && !now.recoveryKeyRequired) {
        applyProfile(now);
        backToSettings();
      } else {
        await finishByLogin();
      }
      return;
    }
    if (locks.current !== startLocks) {
      // Locked while the new key was stored: its words are not shown on a locked page, so the
      // setup finishes at a fresh login.
      await finishByLogin();
      return;
    }
    setScreen({ name: 'recoveryShow', words: fresh.words, reason: 'replace' });
  };

  /** Saves through PUT /profile/settings, then uses the stored value in this tab at once. */
  const saveSettings = async (next: Profile['settings']) => {
    const stored = await api.updateSettings(next);
    const p = vaultStore.profile;
    if (p) applyProfile({ ...p, settings: stored });
    else setSettings(stored);
  };

  const idleWarning = warning !== null && (
    <div className="modal-backdrop" role="alertdialog" aria-label="Auto-lock warning">
      <div className="modal small-modal">
        <h2>Still there?</h2>
        <p>Your vault locks in {warning} seconds because of inactivity.</p>
        <div className="actions end">
          <button className="secondary" onClick={lockOrReauth}>Lock now</button>
          <button className="primary" onClick={stay}>Stay unlocked</button>
        </div>
      </div>
    </div>
  );

  if (screen.name === 'busy') return <Busy label={screen.label} />;

  switch (screen.name) {
    case 'welcome':
      return <Welcome onSignup={() => setScreen({ name: 'signup' })} onLogin={() => setScreen({ name: 'login' })} />;
    case 'signup':
      return <SignupForm onSubmit={signup} onLogin={() => setScreen({ name: 'login' })} />;
    case 'login':
      return (
        <LoginForm
          onSubmit={login}
          initialError={screen.error}
          onSignup={() => setScreen({ name: 'signup' })}
          onLostMfa={() => setScreen({ name: 'lostMfa' })}
          onForgotPassword={() => setScreen({ name: 'forgotPassword' })}
        />
      );
    case 'forgotPassword':
      return (
        <ForgotPassword
          onStart={forgotStart}
          onVerify={forgotVerify}
          onMfa={forgotMfa}
          onRequestWait={forgotRequestWait}
          onStartOver={forgotStartOver}
          onComplete={forgotComplete}
          onBack={() => {
            // A recovery's login may have asked the other tabs to wait: they stop waiting.
            releaseRecoveryHandover();
            forgot.current = null;
            setScreen({ name: 'login' });
          }}
        />
      );
    case 'lostMfa':
      return <LostMfa onSubmit={lostMfa} onBack={() => setScreen({ name: 'login' })} />;
    case 'resetCancel':
      return <ResetCancel cancel={cancelByLink} onLogin={() => setScreen({ name: 'login' })} />;
    case 'mfaSetup':
      return <MfaSetup email={email} secret={screen.secret} onSubmit={screen.submit} />;
    case 'mfa':
      return <MfaCode onSubmit={screen.submit} onCancel={() => void logout()} />;
    case 'verifyEmail':
      return (
        <VerifyEmail
          email={screen.email}
          verify={(code) => checkCode(screen.email, code)}
          resend={() => api.resendCode(screen.email)}
          onContinue={screen.next}
          onLogin={() => setScreen({ name: 'login' })}
        />
      );
    case 'recoveryShow':
      return (
        <>
          <RecoveryKeyShow
            words={screen.words}
            reason={screen.reason}
            onNext={() => setScreen({ name: 'recoveryConfirm', words: screen.words, reason: screen.reason })}
          />
          {idleWarning}
        </>
      );
    case 'recoveryConfirm':
      return (
        <>
          <RecoveryKeyConfirm
            words={screen.words}
            onBack={() => setScreen({ name: 'recoveryShow', words: screen.words, reason: screen.reason })}
            onDone={async () => {
              try {
                await api.confirmRecovery(await recoveryVerifier(screen.words));
              } catch (err) {
                // A newer recovery key (from another tab or device) replaced these words: they
                // no longer open anything, and the vault stays closed until a login makes and
                // checks a new key (TPASS-217 AC2).
                if (err instanceof ApiError && err.status === 409) return void (await relogin(UNFINISHED_RECOVERY));
                throw err;
              }
              const p = vaultStore.profile;
              if (p) applyProfile({ ...p, recoveryKeyRequired: false });
              await openVault();
            }}
          />
          {idleWarning}
        </>
      );
    case 'recoveryReauth':
      return (
        <>
          <RecoveryReauth
            onSubmit={replaceRecoveryKey}
            onCancel={() => {
              const signedOut = stepUp.current !== null;
              stepUp.current = null;
              if (signedOut) {
                replacingSignIn.current = false;
                announceHandover('handover-done');
                void relogin('Log in again to continue.');
              }
              else setScreen({ name: 'settings' });
            }}
          />
          {idleWarning}
        </>
      );
    case 'locked':
      return <Unlock email={email} onUnlock={unlock} onLogout={() => void logout()} />;
    case 'vault':
      return (
        <>
          {emailVerified === false && (
            <VerifyBanner
              email={email}
              verify={(code) => checkCode(email, code)}
              resend={() => api.resendCode(email)}
              onVerified={markVerified}
            />
          )}
          {pendingReset && (
            <ResetBanner
              completesAt={pendingReset.completesAt}
              type={pendingReset.type}
              ready={pendingReset.ready}
              onCancel={cancelPendingReset}
            />
          )}
          <Vault email={email} entries={entries} actions={actions} />
          {idleWarning}
        </>
      );
    case 'import':
      return (
        <>
          <ImportScreen
            email={email}
            onReadVault={async () => (await readVault()).filter((e) => !e.deletedAt)}
            onImport={importEntries}
            onRecount={countStored}
            onBack={() => setScreen({ name: 'vault' })}
            onLock={lock}
            onLogout={() => void logout()}
          />
          {idleWarning}
        </>
      );
    case 'settings':
      return (
        <>
          <SettingsScreen
            email={email}
            settings={settings ?? { autoLockMinutes: DEFAULT_AUTO_LOCK_MINUTES, lockOnSleep: true }}
            onSave={saveSettings}
            onNewRecoveryKey={() => setScreen({ name: 'recoveryReauth' })}
            onBack={() => setScreen({ name: 'vault' })}
            onSessions={() => setScreen({ name: 'sessions' })}
            onChangeMasterPassword={() => setScreen({ name: 'masterPassword' })}
            onDeleteAccount={() => setScreen({ name: 'deleteAccount' })}
            onLock={lock}
            onLogout={() => void logout()}
          />
          {idleWarning}
        </>
      );
    case 'masterPassword': {
      // Leaving the form after a step-up started (Cancel, Lock, its shortcut or auto-lock) logs
      // out to a fresh login instead (halfSteppedUp).
      return (
        <VaultLayout email={email} onLock={lockOrReauth} onLogout={() => void logout()}>
          <MasterPasswordChange
            onSubmit={changeMasterPassword}
            onDone={() => setScreen({ name: 'settings' })}
            onCancel={() => halfSteppedUp() || setScreen({ name: 'settings' })}
          />
          {idleWarning}
        </VaultLayout>
      );
    }
    case 'deleteAccount':
      // As on the master password form: Lock, its shortcut and auto-lock work here, and leaving
      // after a step-up started logs out to a fresh login (halfSteppedUp).
      return (
        <VaultLayout email={email} onLock={lockOrReauth} onLogout={() => void logout()}>
          <DeleteAccount
            onVerify={verifyForDelete}
            onDelete={deleteAccount}
            onCancel={() => halfSteppedUp() || setScreen({ name: 'vault' })}
          />
          {idleWarning}
        </VaultLayout>
      );
    case 'goodbye':
      return <Goodbye onSignup={() => setScreen({ name: 'signup' })} />;
    case 'sessions':
      return (
        <>
          <SessionsScreen
            email={email}
            load={api.listSessions}
            endOne={(id) => api.endOneSession(id)}
            endOthers={async () => {
              await api.endOtherSessions();
            }}
            onBack={() => setScreen({ name: 'settings' })}
            onLock={lock}
            onLogout={() => void logout()}
          />
          {idleWarning}
        </>
      );
  }
}
