import { useCallback, useEffect, useState } from 'react';
import type { Session } from '../lib/api';
import { VaultLayout } from './Layout';

/** "Active just now", "Active 5 minutes ago", "Active 3 hours ago", "Active 2 days ago". */
export function activeAgo(iso: string, now: number): string {
  const seconds = Math.max(0, (now - Date.parse(iso)) / 1000);
  if (!Number.isFinite(seconds) || seconds < 60) return 'Active just now';
  const unit = (n: number, word: string) => `Active ${n} ${word}${n === 1 ? '' : 's'} ago`;
  if (seconds < 3600) return unit(Math.floor(seconds / 60), 'minute');
  if (seconds < 86_400) return unit(Math.floor(seconds / 3600), 'hour');
  return unit(Math.floor(seconds / 86_400), 'day');
}

/**
 * /settings/sessions (TLP-009): every active sign-in of the account with device, browser,
 * approximate location and last activity. This browser is marked "This device" and has no end
 * button. Ending a session deletes its record, so that browser logs out at its next API call.
 * Ending all others asks first.
 */
export function SessionsScreen({
  email,
  load,
  endOne,
  endOthers,
  onBack,
  onLock,
  onLogout,
  now = Date.now,
}: {
  email: string;
  load: () => Promise<Session[]>;
  endOne: (id: string) => Promise<void>;
  endOthers: () => Promise<void>;
  onBack: () => void;
  onLock: () => void;
  onLogout: () => void;
  now?: () => number;
}) {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [message, setMessage] = useState<{ error: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirming, setConfirming] = useState(false);

  const refresh = useCallback(async () => {
    try {
      setSessions(await load());
    } catch {
      setMessage({ error: true, text: 'Could not load your sessions. Check your connection and try again.' });
    }
  }, [load]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const run = async (action: () => Promise<void>, done: string) => {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      setMessage({ error: false, text: done });
    } catch {
      setMessage({ error: true, text: 'Could not end the session. Check your connection and try again.' });
    }
    await refresh();
    setBusy(false);
  };

  const others = sessions?.filter((s) => !s.current) ?? [];
  const at = now();

  return (
    <VaultLayout
      email={email}
      onLock={onLock}
      onLogout={onLogout}
      tools={<button className="secondary" onClick={onBack}>Back to settings</button>}
    >
      <main className="settings">
        <h1>Active sessions</h1>
        <section className="panel" aria-labelledby="sessions-heading">
          <h2 id="sessions-heading">Where you are logged in</h2>
          <p className="muted small">An ended session is logged out within about a minute. Locations are approximate.</p>
          {sessions === null && !message && <p className="muted">Loading…</p>}
          {sessions && (
            <ul className="session-list">
              {sessions.map((s) => (
                <li key={s.id} className="session-row" data-testid="session-row">
                  <div>
                    <strong>
                      {s.device} · {s.browser}
                    </strong>
                    {s.current && <span className="badge">This device</span>}
                    <div className="muted small">
                      {s.location} · {activeAgo(s.lastActiveAt, at)}
                    </div>
                  </div>
                  {!s.current && (
                    <button
                      className="secondary"
                      disabled={busy}
                      onClick={() => void run(() => endOne(s.id), `Ended the session on ${s.device} · ${s.browser}.`)}
                    >
                      End session
                    </button>
                  )}
                </li>
              ))}
            </ul>
          )}
          {others.length > 0 && (
            <div className="actions">
              <button className="secondary danger" disabled={busy} onClick={() => setConfirming(true)}>
                End all other sessions
              </button>
            </div>
          )}
          {message && (
            <p role="status" className={message.error ? 'error' : 'muted small'}>
              {message.text}
            </p>
          )}
        </section>
      </main>
      {confirming && (
        <div className="modal-backdrop" role="alertdialog" aria-label="End all other sessions">
          <div className="modal small-modal">
            <h2>End all other sessions?</h2>
            <p>
              {others.length === 1 ? 'The other session' : `The ${others.length} other sessions`} will be logged out within about a
              minute. You stay logged in here.
            </p>
            <div className="actions end">
              <button className="secondary" onClick={() => setConfirming(false)}>
                Cancel
              </button>
              <button
                className="secondary danger"
                onClick={() => {
                  setConfirming(false);
                  void run(endOthers, 'Ended all other sessions.');
                }}
              >
                End sessions
              </button>
            </div>
          </div>
        </div>
      )}
    </VaultLayout>
  );
}
