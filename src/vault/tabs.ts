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

const HANDOVER_RELOAD = 'tlpass-handover-reload';

/**
 * Reloads a tab that stepped aside while another tab replaced the shared sign-in (TLP-007). The
 * reload is marked in this tab's sessionStorage, so it shows the unlock screen instead of taking
 * the key from a tab that is still unlocked: without the mark, whether it asked again depended on
 * how fast the reload was (a slower resume found the changing tab unlocked again).
 */
export function reloadAfterHandover() {
  try {
    sessionStorage.setItem(HANDOVER_RELOAD, '1');
  } catch {
    // Without sessionStorage the reload may take a shared key, as before.
  }
  window.location.reload();
}

/** True once after reloadAfterHandover: the mark is removed as it is read. */
export function takeHandoverReload(): boolean {
  try {
    const marked = sessionStorage.getItem(HANDOVER_RELOAD) === '1';
    sessionStorage.removeItem(HANDOVER_RELOAD);
    return marked;
  } catch {
    return false;
  }
}
