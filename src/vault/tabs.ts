import { CHANNEL } from '../auth/session';

/**
 * Lock, unlock and key requests between the TLPass tabs of one browser (TLP-019), on the same
 * `tlpass` BroadcastChannel as logout and activity. The Vault Key travels only as a
 * non-extractable CryptoKey object (structured clone): never raw bytes, never stored. Messages
 * name the account, so a tab signed in to another account ignores them.
 */
export type TabMessage =
  | { type: 'lock' }
  | { type: 'unlock'; userId: string; key: CryptoKey }
  | { type: 'key-request'; userId: string };

/** How long a new tab waits for another tab's key before showing the unlock screen. */
export const KEY_REQUEST_MS = 300;

/** The part of BroadcastChannel used here. */
export interface TabChannel {
  postMessage(message: unknown): void;
  onmessage: ((event: MessageEvent) => void) | null;
  close(): void;
}

let open = (): TabChannel | null => (typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(CHANNEL));

/** Tests only: Node's BroadcastChannel cannot clone a CryptoKey (browsers can), so tests pass a fake. */
export function setTabChannelForTests(factory: () => TabChannel | null) {
  open = factory;
}

function channel(): TabChannel | null {
  return open();
}

function post(message: TabMessage) {
  const c = channel();
  if (!c) return;
  c.postMessage(message);
  c.close();
}

/** Tells the other tabs that this one unlocked, with the key they can open the vault with. */
export function announceUnlock(userId: string, key: CryptoKey) {
  if (key.extractable) throw new Error('Only a non-extractable Vault Key may be shared between tabs.');
  post({ type: 'unlock', userId, key });
}

export interface TabHandlers {
  /** The account this tab is signed in to, or '' when it is not. */
  userId: () => string;
  /** The open Vault Key, or null while locked. */
  key: () => CryptoKey | null;
  onLock: () => void;
  onUnlock: (key: CryptoKey) => void;
}

/**
 * Listens for the other tabs: a lock locks this tab, an unlock for this account opens it, and a
 * key request for this account is answered when this tab is unlocked. Returns the stop function.
 */
export function listenToTabs(h: TabHandlers): () => void {
  const c = channel();
  if (!c) return () => undefined;
  c.onmessage = (event: MessageEvent<TabMessage | { type: string }>) => {
    const m = event.data as TabMessage;
    const me = h.userId();
    switch (m?.type) {
      case 'lock':
        if (h.key()) h.onLock();
        break;
      case 'unlock':
        if (me && m.userId === me && m.key instanceof CryptoKey && !m.key.extractable && !h.key()) h.onUnlock(m.key);
        break;
      case 'key-request': {
        const key = h.key();
        if (me && m.userId === me && key) announceUnlock(me, key);
        break;
      }
    }
  };
  return () => c.close();
}

/**
 * A newly opened tab asks the others for the key (TLP-019). Resolves with it, or null when no
 * unlocked tab of the same account answers within `ms`.
 */
export function requestKey(userId: string, ms = KEY_REQUEST_MS): Promise<CryptoKey | null> {
  const c = channel();
  if (!c) return Promise.resolve(null);
  return new Promise((resolve) => {
    const done = (key: CryptoKey | null) => {
      clearTimeout(timer);
      c.close();
      resolve(key);
    };
    const timer = setTimeout(() => done(null), ms);
    c.onmessage = (event: MessageEvent<TabMessage>) => {
      const m = event.data;
      if (m?.type === 'unlock' && m.userId === userId && m.key instanceof CryptoKey && !m.key.extractable) done(m.key);
    };
    c.postMessage({ type: 'key-request', userId } satisfies TabMessage);
  });
}

/** window.name while this tab needs the master password (see requirePassword). */
export const PASSWORD_REQUIRED_NAME = 'tlpass:password-required';

/**
 * After another tab replaced the shared sign-in for a master password change (TLP-007), this
 * tab must be opened with the master password typed here, not with a key another tab shares.
 * The requirement is kept in the tab's window.name until a password opens the vault: it is the
 * tab's own, survives any number of reloads, and is not browser storage (TLP-016 clears
 * sessionStorage at every start). It holds no secret, only this fixed marker.
 */
export function requirePassword(): boolean {
  try {
    window.name = PASSWORD_REQUIRED_NAME;
    return window.name === PASSWORD_REQUIRED_NAME;
  } catch {
    return false;
  }
}

/** Whether this tab must be opened with the master password. Fails closed on an error. */
export function passwordRequired(): boolean {
  try {
    return window.name === PASSWORD_REQUIRED_NAME;
  } catch {
    return true;
  }
}

/** A master password opened the vault in this tab: shared keys open it again (TLP-019). */
export function passwordGiven() {
  try {
    if (window.name === PASSWORD_REQUIRED_NAME) window.name = '';
  } catch {
    // Nothing kept that could be removed.
  }
}
