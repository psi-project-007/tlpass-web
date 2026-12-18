/**
 * Logout (TLP-006). Ending a sign-in revokes the refresh token in Cognito, deletes the session
 * record on our API, and deletes the stored token, in that order. Every TLPass tab in the
 * browser hears about it on the `tlpass` BroadcastChannel and logs out too.
 */

export const CHANNEL = 'tlpass';
/** Messages on the tlpass channel: logout (TLP-006), lock (TLP-014), activity (TLP-015). */
export type SessionMessage = { type: 'logout' } | { type: 'lock' } | { type: 'activity' };

export interface EndSignInSteps {
  /** This sign-in's ID token, read before signOut clears it. */
  idToken(): Promise<string>;
  /** Amplify signOut: calls Cognito RevokeToken and clears the tokens it holds. */
  signOut(): Promise<void>;
  /** DELETE /sessions/current with the token read first. */
  endSession(idToken: string): Promise<void>;
  /** Deletes whatever is left in the IndexedDB token store. */
  clearStoredTokens(): Promise<void>;
}

/**
 * Runs every step even when one fails, so a lost network still logs out on this device.
 * Never throws.
 */
export async function endSignIn(steps: EndSignInSteps): Promise<void> {
  const token = await steps.idToken().catch(() => null);
  await steps.signOut().catch(() => undefined);
  if (token) await steps.endSession(token).catch(() => undefined);
  await steps.clearStoredTokens().catch(() => undefined);
}

/** Tells every other TLPass tab in this browser to log out. */
export function announceLogout(): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage({ type: 'logout' } satisfies SessionMessage);
  channel.close();
}

/** Tells every other TLPass tab that this one locked (TLP-014); they lock too (TLP-019, src/vault/tabs.ts). */
export function announceLock(): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage({ type: 'lock' } satisfies SessionMessage);
  channel.close();
}

/** Calls onLogout when another tab logs out. Returns the function that stops listening. */
export function onLogoutElsewhere(onLogout: () => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<SessionMessage>) => {
    if (event.data?.type === 'logout') onLogout();
  };
  return () => channel.close();
}
