import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation, useNavigate } from 'react-router';
import { unwrapVaultKey } from '@psi-project-007/tlpass-crypto';
import { ApiError, api, setUnauthorizedHandler, type Profile, type StoredItem } from './lib/api';
import { AuthError, auth, type SignInStep } from './lib/auth';
import { announceLock, announceLogout, announceUnlocked, endSignIn, onLogoutElsewhere, onUnlockedElsewhere } from './auth/session';
import { clearStoredTokens } from './auth/tokenStorage';
import { decryptItem, toRecord, type EntryData } from './lib/entries';
import { createVault, deriveKeys, newRecoveryKey, recoveryVerifier } from './lib/keys';
import { decryptAll } from './vault/load';
import { withinHistoryRule } from './vault/entry';
import { ConflictError, editBase, saveEdit, savePrunedHistory, touchDebouncer, touchLastUsed } from './vault/save';
import { Busy, CODE_EXPIRED, CODE_LOCKED, CODE_WRONG, LoginForm, MfaCode, MfaSetup, SignupForm, VerifyBanner, VerifyEmail, Welcome } from './screens/AuthScreens';
import { RecoveryKeyConfirm, RecoveryKeyShow, type RecoveryReason } from './screens/RecoveryScreens';
import { RecoveryReauth } from './screens/RecoveryReauth';
import { Unlock, type UnlockResult } from './screens/Unlock';
import { Vault, type VaultActions } from './screens/Vault';
import { ImportScreen } from './vault/Import';
import { ImportStoppedError, runImport } from './import/run';
import { DEFAULT_AUTO_LOCK_MINUTES, useIdleLock } from './vault/idleLock';
import { useSleepLock } from './vault/sleepLock';
import { SessionsScreen } from './vault/Sessions';
import { cursorAfterLoad, mergeChanges, mergeFullRead, replaceIfNewer, startPolling, syncOnce } from './vault/sync';
import { announceUnlock, listenToTabs, requestKey } from './vault/tabs';
import { SettingsScreen } from './vault/Settings';
import { WrongPasswordError, vaultStore } from './vault/store';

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

/** The login screen for a fresh page: with the wrong-unlock message after that logout. */
function loginScreen(): Screen {
  const reason = new URLSearchParams(window.location.search).get('reason');
  return reason === 'wrong-unlock' ? { name: 'login', error: WRONG_UNLOCK_LOGOUT } : { name: 'login' };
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
  import: '/import',
};

/** Screens that need no state, so they open straight from their URL. */
const PUBLIC: Partial<Record<string, Screen>> = {
  '/': { name: 'welcome' },
  '/signup': { name: 'signup' },
  '/login': { name: 'login' },
};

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
    resumable: location.pathname !== '/login' && location.pathname !== '/signup',
  }));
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
  // The Vault Key, decrypted entries and profile live in the in-memory vault store (TLP-013).
  // Locking drops the Vault Key and entries. The wrapping key is held only during sign-in.
  const { entries } = useSyncExternalStore(vaultStore.subscribe, vaultStore.getSnapshot);
  const wrappingKey = useRef<CryptoKey | null>(null);
  const userId = useRef('');
  // The account settings from the last GET /profile, kept in state so a change applies at once.
  const [settings, setSettings] = useState<Profile['settings'] | null>(null);
  const applyProfile = useCallback((p: Profile) => {
    vaultStore.setProfile(p);
    setSettings(p.settings);
    setEmailVerified(Boolean(p.emailVerifiedAt));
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
    setScreen({ name: 'vault' });
  }, [loadEntries]);

  /** After Cognito accepts the code: load the profile, or create the vault on first sign-in. */
  const afterSignIn = useCallback(async () => {
    const wk = wrappingKey.current!;
    userId.current = await auth.userId();
    await api.startSession();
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
    vaultStore.open(await unwrapVaultKey(profile.slots.master, wk));
    wrappingKey.current = null;
    if (profile.recoveryKeyRequired) {
      // The recovery key was never confirmed (setup or a new key was left before the word
      // check). Its words were shown once and are gone, so a new key replaces it now, while
      // this sign-in is fresh; the vault opens after the check (TPASS-217 AC2, TLP-040).
      setScreen({ name: 'busy', label: 'Creating a new recovery key…' });
      const fresh = await newRecoveryKey(profile.slots.master, wk);
      applyProfile(await api.replaceRecoveryKey(fresh.body));
      setScreen({ name: 'recoveryShow', words: fresh.words, reason: 'unfinished' });
      return;
    }
    await openVault();
  }, [openVault, applyProfile]);

  /**
   * Shows the code step. At login every failure gives LOGIN_FAILED: a wrong code keeps the
   * code screen for a retry, anything else signs out and starts the login again.
   */
  const toStep = useCallback(
    (step: SignInStep, mode: 'signup' | 'login') => {
      const failLogin = async () => {
        wrappingKey.current = null;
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
          await auth.signOut().catch(() => undefined);
          setScreen({ name: 'login', error: 'Signed in, but the vault could not be opened. Check your connection and log in again.' });
        }
      };
      setScreen(step.kind === 'mfaSetup' ? { name: 'mfaSetup', secret: step.secret, submit } : { name: 'mfa', submit });
    },
    [afterSignIn, setScreen],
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
    setEmail(mail);
    toStep(step, 'login');
  };

  /**
   * Lock (TLP-014): drop the Vault Key, any wrapping key and every decrypted entry, unmount the
   * vault views, and show /unlock in place of /vault. The session stays, so unlock needs only
   * the master password. Other tabs hear about it on the tlpass channel.
   */
  const lockTab = useCallback(
    (announce: boolean) => {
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
  const openSharedKey = useCallback(
    async (key: CryptoKey) => {
      vaultStore.open(key);
      setScreen({ name: 'busy', label: 'Decrypting your vault…' });
      try {
        const profile = await api.getProfile();
        if (vaultStore.key !== key) return;
        applyProfile(profile);
        await loadEntries();
        if (vaultStore.key !== key) return;
        setScreen({ name: 'vault' });
      } catch {
        if (vaultStore.key === key) lockTab(false);
      }
    },
    [setScreen, applyProfile, loadEntries, lockTab],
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
        // Another tab that is unlocked shares its key (TLP-019); else the unlock screen.
        const key = await requestKey(sub);
        if (!current) return;
        if (key) {
          await openSharedKey(key);
          return;
        }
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
  const screenNameRef = useRef(screen.name);
  screenNameRef.current = screen.name;
  useEffect(
    () =>
      listenToTabs({
        userId: () => userId.current,
        key: () => vaultStore.key,
        onLock: () => lockTab(false),
        onUnlock: (key) => {
          if (screenNameRef.current !== 'locked') return;
          void openSharedKey(key);
        },
      }),
    [lockTab, openSharedKey],
  );

  // TPASS-154: any 401 from a signed-in API call means this sign-in has ended (for example from
  // the sessions list on another device), so the portal logs out.
  useEffect(() => {
    setUnauthorizedHandler(() => void logout());
    return () => setUnauthorizedHandler(() => undefined);
  }, [logout]);

  // Another tab logged out: this one ends its own sign-in too, without announcing it again.
  useEffect(() => onLogoutElsewhere(() => void logout(false)), [logout]);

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
    } catch (err) {
      if (err instanceof WrongPasswordError) return wrongUnlock();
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
    if (target) setScreenState(target);
    else navigate(PATHS[current.name], { replace: true });
  }, [location.pathname, navigate]);

  // The new-recovery-key form keeps the vault open behind it, so it auto-locks like the vault.
  const unlocked = screen.name === 'vault' || screen.name === 'settings' || screen.name === 'recoveryReauth' || screen.name === 'sessions' || screen.name === 'import';

  /**
   * Sync (TLP-033): while unlocked and visible, every 60 seconds and when the tab becomes visible
   * again, fetch the entries changed after the sync cursor and merge them in. Unlock already does
   * a full load, and so does Refresh; they set the cursor. An empty vault polls from the epoch,
   * the same way. A 401 ends the sign-in.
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
      await syncOnce(syncCursor, api.listChangedItems, apply, signal);
    } catch (err) {
      if (err instanceof AuthError || (err instanceof ApiError && err.status === 401)) await logout();
      throw err;
    }
  }, [loadEntries, logout]);
  useEffect(() => (unlocked ? startPolling(syncNow) : undefined), [unlocked, syncNow]);
  const autoLockMinutes = settings?.autoLockMinutes ?? DEFAULT_AUTO_LOCK_MINUTES;
  const { warning, stay } = useIdleLock(unlocked, autoLockMinutes, lock);
  // TLP-017: lock after the device sleeps or the tab stays hidden for 15 minutes; on by default.
  useSleepLock(unlocked && (settings?.lockOnSleep ?? true), lock);

  /**
   * A new recovery key from Settings (TLP-040). The master password is checked here first, so a
   * typo changes nothing. Then this sign-in ends and a new one starts with the MFA code, so the
   * server sees a sign-in from the last 5 minutes; a wrong code can be retried. The new words
   * replace the old ones at once and are shown and checked like the first setup.
   */
  const stepUp = useRef<{ authHash: string; step: SignInStep } | null>(null);
  // Leaving the form (cancel, auto-lock, logout) abandons a half-done step-up, so a later try
  // starts a new sign-in instead of answering a challenge that no longer exists.
  useEffect(() => {
    if (screen.name !== 'recoveryReauth') stepUp.current = null;
  }, [screen.name]);
  const replaceRecoveryKey = async (password: string, code: string) => {
    const profile = vaultStore.profile;
    if (!profile) throw new Error('Something went wrong. Try again.');
    const keys = await deriveKeys(password, email, profile.kdf);
    try {
      await unwrapVaultKey(profile.slots.master, keys.wrappingKey);
    } catch {
      throw new Error('That master password is not right.');
    }
    if (stepUp.current?.authHash !== keys.authHash) {
      const token = await auth.idToken().catch(() => '');
      if (token) await api.endSession(token).catch(() => undefined);
      await auth.signOut();
      try {
        stepUp.current = { authHash: keys.authHash, step: await auth.signIn(email, keys.authHash) };
      } catch {
        stepUp.current = null;
        return relogin('Log in again to create a new recovery key.');
      }
    }
    if (stepUp.current.step.kind !== 'mfa') return relogin('Log in again to create a new recovery key.');
    try {
      await stepUp.current.step.submit(code);
    } catch (err) {
      if (err instanceof AuthError && err.code === 'code') throw new Error('That code did not work. Wait for the next one and try again.');
      stepUp.current = null;
      return relogin('Log in again to create a new recovery key.');
    }
    stepUp.current = null;
    await api.startSession();
    setScreen({ name: 'busy', label: 'Creating your new recovery key…' });
    try {
      const fresh = await newRecoveryKey(profile.slots.master, keys.wrappingKey);
      applyProfile(await api.replaceRecoveryKey(fresh.body));
      setScreen({ name: 'recoveryShow', words: fresh.words, reason: 'replace' });
    } catch {
      setScreen({ name: 'settings' });
    }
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
          <button className="secondary" onClick={lock}>Lock now</button>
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
      return <LoginForm onSubmit={login} initialError={screen.error} onSignup={() => setScreen({ name: 'signup' })} />;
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
        <RecoveryKeyShow
          words={screen.words}
          reason={screen.reason}
          onNext={() => setScreen({ name: 'recoveryConfirm', words: screen.words, reason: screen.reason })}
        />
      );
    case 'recoveryConfirm':
      return (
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
      );
    case 'recoveryReauth':
      return (
        <>
          <RecoveryReauth
            onSubmit={replaceRecoveryKey}
            onCancel={() => {
              const signedOut = stepUp.current !== null;
              stepUp.current = null;
              if (signedOut) void relogin('Log in again to continue.');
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
            onLock={lock}
            onLogout={() => void logout()}
          />
          {idleWarning}
        </>
      );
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
