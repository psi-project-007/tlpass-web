/**
 * Logout (TLP-006). Ending a sign-in revokes the refresh token in Cognito, deletes the session
 * record on our API, and deletes the stored token, in that order. Every TLPass tab in the
 * browser hears about it on the `tlpass` BroadcastChannel and logs out too.
 */

export const CHANNEL = 'tlpass';
/**
 * Messages on the tlpass channel: logout (TLP-006), lock (TLP-014), activity (TLP-015), and
/**
 * Messages on the tlpass channel: logout (TLP-006), lock (TLP-014), activity (TLP-015),
 * unlocked (TLP-018: a right master password in one tab ends the row of wrong ones in all), and
 * handover / handover-done (TLP-007): one tab is replacing the sign-in every tab shares.
 */
export type SessionMessage =
  | { type: 'logout' }
  | { type: 'lock' }
  | { type: 'activity' }
  /** reset: the id of the wrong-unlock reset the unlocking tab sends (TLP-018). */
  | { type: 'unlocked'; reset?: string }
  | { type: 'handover' }
  | { type: 'handover-done' };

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

/** Tells every other TLPass tab that this one locked (TLP-014). TLP-019 decides what they do. */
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

/**
 * TLP-007: this tab is replacing the shared sign-in with a fresh one (the master password
 * change's step-up), or has finished. The old sign-in ends first, so other tabs get 401s in
 * between: they must step aside instead of logging out, since a logout clears the stored
 * tokens the new sign-in uses.
 */
export function announceHandover(phase: 'handover' | 'handover-done'): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage({ type: phase } satisfies SessionMessage);
  channel.close();
}

/** Calls onHandover with the phase when another tab replaces the sign-in. Returns the stop function. */
export function onHandoverElsewhere(onHandover: (phase: 'handover' | 'handover-done') => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<SessionMessage>) => {
    const type = event.data?.type;
    if (type === 'handover' || type === 'handover-done') onHandover(type);
  };
  return () => channel.close();
}

/** TLP-018: tells the other tabs a right master password ended the row of wrong ones. */
export function announceUnlocked(reset?: string): void {
  if (typeof BroadcastChannel === 'undefined') return;
  const channel = new BroadcastChannel(CHANNEL);
  channel.postMessage({ type: 'unlocked', reset } satisfies SessionMessage);
  channel.close();
}

/**
 * Calls onUnlocked when another tab unlocks with the right password, with the id of the reset
 * that tab sends. Returns the stop function.
 */
export function onUnlockedElsewhere(onUnlocked: (reset?: string) => void): () => void {
  if (typeof BroadcastChannel === 'undefined') return () => undefined;
  const channel = new BroadcastChannel(CHANNEL);
  channel.onmessage = (event: MessageEvent<SessionMessage>) => {
    if (event.data?.type === 'unlocked') onUnlocked(typeof event.data.reset === 'string' ? event.data.reset : undefined);
  };
  return () => channel.close();
}
