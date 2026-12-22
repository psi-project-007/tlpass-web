import { afterEach, describe, expect, it, vi } from 'vitest';
import { CHANNEL, announceHandover, announceLock, announceLogout, endSignIn, onHandoverElsewhere, onLogoutElsewhere } from './session';

function steps(fail: Partial<Record<'idToken' | 'signOut' | 'endSession' | 'clearStoredTokens', boolean>> = {}) {
  const order: string[] = [];
  const step = <T,>(name: keyof typeof fail, value: T) =>
    vi.fn(async () => {
      order.push(name);
      if (fail[name]) throw new Error(name);
      return value;
    });
  return {
    order,
    s: {
      idToken: step('idToken', 'id-token'),
      signOut: step('signOut', undefined),
      endSession: step('endSession', undefined),
      clearStoredTokens: step('clearStoredTokens', undefined),
    },
  };
}

describe('endSignIn (TPASS-143)', () => {
  it('revokes in Cognito, then deletes the session with the token read first, then clears storage', async () => {
    const { order, s } = steps();
    await endSignIn(s);
    expect(order).toEqual(['idToken', 'signOut', 'endSession', 'clearStoredTokens']);
    expect(s.endSession).toHaveBeenCalledWith('id-token');
  });

  it('still clears everything when the network is down', async () => {
    const { order, s } = steps({ signOut: true, endSession: true });
    await expect(endSignIn(s)).resolves.toBeUndefined();
    expect(order).toEqual(['idToken', 'signOut', 'endSession', 'clearStoredTokens']);
  });

  it('skips the API call when there is no token, and never throws', async () => {
    const { order, s } = steps({ idToken: true, clearStoredTokens: true });
    await expect(endSignIn(s)).resolves.toBeUndefined();
    expect(order).toEqual(['idToken', 'signOut', 'clearStoredTokens']);
  });
});

describe('logout across tabs', () => {
  const stops: (() => void)[] = [];
  afterEach(() => stops.splice(0).forEach((stop) => stop()));

  it('posts { type: logout } on the tlpass channel and other listeners hear it', async () => {
    const heard = vi.fn();
    stops.push(onLogoutElsewhere(heard));
    const raw = new BroadcastChannel(CHANNEL);
    const messages: unknown[] = [];
    raw.onmessage = (e) => messages.push(e.data);
    stops.push(() => raw.close());

    announceLogout();
    await vi.waitFor(() => expect(heard).toHaveBeenCalledTimes(1));
    expect(messages).toEqual([{ type: 'logout' }]);
  });

  it('ignores other messages on the channel', async () => {
    const heard = vi.fn();
    stops.push(onLogoutElsewhere(heard));
    const raw = new BroadcastChannel(CHANNEL);
    stops.push(() => raw.close());
    raw.postMessage({ type: 'something-else' });
    await new Promise((r) => setTimeout(r, 50));
    expect(heard).not.toHaveBeenCalled();
  });

  it('posts { type: lock } when a tab locks (TPASS-164), which is not a logout', async () => {
    const heard = vi.fn();
    stops.push(onLogoutElsewhere(heard));
    const raw = new BroadcastChannel(CHANNEL);
    const messages: unknown[] = [];
    raw.onmessage = (e) => messages.push(e.data);
    stops.push(() => raw.close());

    announceLock();
    await vi.waitFor(() => expect(messages).toEqual([{ type: 'lock' }]));
    expect(heard).not.toHaveBeenCalled();
  });

  it('posts handover and handover-done (TLP-007), which are not logouts', async () => {
    const loggedOut = vi.fn();
    const phases: string[] = [];
    stops.push(onLogoutElsewhere(loggedOut));
    stops.push(onHandoverElsewhere((phase) => phases.push(phase)));

    announceHandover('handover');
    announceHandover('handover-done');
    announceLock();
    await vi.waitFor(() => expect(phases).toEqual(['handover', 'handover-done']));
    expect(loggedOut).not.toHaveBeenCalled();
  });
});
