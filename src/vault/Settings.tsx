import { useState } from 'react';
import type { Profile } from '../lib/api';
import { AUTO_LOCK_CHOICES } from './idleLock';
import { VaultLayout } from './Layout';

type Settings = Profile['settings'];

/**
 * /settings (TLP-015, TLP-017): Security → auto-lock period and lock on sleep. A change is saved at once through
 * PUT /profile/settings and applies in this tab straight away.
 */
export function SettingsScreen({
  email,
  settings,
  onSave,
  onChangeMasterPassword,
  onDeleteAccount,
  onNewRecoveryKey,
  onBack,
  onSessions,
  onLock,
  onLogout,
}: {
  email: string;
  settings: Settings;
  onSave: (next: Settings) => Promise<void>;
  /** Opens the master password change (TLP-007). */
  onChangeMasterPassword: () => void;
  /** Opens /settings/delete-account (TLP-011). */
  onDeleteAccount?: () => void;
  /** Opens the new recovery key flow (TLP-040). */
  onNewRecoveryKey: () => void;
  onBack: () => void;
  /** Opens /settings/sessions (TLP-009). */
  onSessions?: () => void;
  onLock: () => void;
  onLogout: () => void;
}) {
  const [status, setStatus] = useState<{ kind: 'idle' | 'saving' | 'saved' | 'error'; text?: string }>({ kind: 'idle' });

  const change = async (next: Partial<Settings>) => {
    setStatus({ kind: 'saving' });
    try {
      await onSave({ ...settings, ...next });
      setStatus({ kind: 'saved', text: 'Saved. Your other devices use it after their next unlock.' });
    } catch {
      setStatus({ kind: 'error', text: 'Could not save. Check your connection and try again.' });
    }
  };

  return (
    <VaultLayout
      email={email}
      onLock={onLock}
      onLogout={onLogout}
      tools={<button className="secondary" onClick={onBack}>Back to vault</button>}
    >
      <main className="settings">
        <h1>Settings</h1>
        <section className="panel" aria-labelledby="security-heading">
          <h2 id="security-heading">Security</h2>
          <label className="field">
            <span className="field-label">Lock after inactivity</span>
            <select
              name="autoLockMinutes"
              value={settings.autoLockMinutes}
              disabled={status.kind === 'saving'}
              onChange={(e) => void change({ autoLockMinutes: Number(e.target.value) })}
            >
              {AUTO_LOCK_CHOICES.map((m) => (
                <option key={m} value={m}>
                  {m === 1 ? '1 minute' : `${m} minutes`}
                </option>
              ))}
            </select>
            <span className="field-hint">The vault locks when no TLPass tab has been used for this long. A warning shows 30 seconds before.</span>
          </label>
          <label className="check">
            <input
              type="checkbox"
              name="lockOnSleep"
              checked={settings.lockOnSleep}
              disabled={status.kind === 'saving'}
              onChange={(e) => void change({ lockOnSleep: e.target.checked })}
            />
            Lock when my device sleeps
          </label>
          <p className="field-hint">Also locks when the TLPass tab stays in the background for 15 minutes. Switching tabs for a moment does not lock.</p>
          {status.text && (
            <p role="status" className={status.kind === 'error' ? 'error' : 'muted small'}>
              {status.text}
            </p>
          )}
        </section>
        <section className="panel" aria-labelledby="recovery-heading">
          <h2 id="recovery-heading">Recovery key</h2>
          <p className="muted small">
            Make a new recovery key if the old one was lost or someone else may have seen it. The old words stop working at once. You
            confirm with your master password and an authenticator code.
          </p>
          <button className="secondary" onClick={onNewRecoveryKey}>Create a new recovery key</button>
        </section>
        {onSessions && (
          <section className="panel" aria-labelledby="sessions-heading">
            <h2 id="sessions-heading">Sessions</h2>
            <p className="muted small">See where your account is logged in and end any session you do not trust.</p>
            <button className="secondary" onClick={onSessions}>See active sessions</button>
          </section>
        )}
        <section className="panel" aria-labelledby="master-heading">
          <h2 id="master-heading">Master password</h2>
          <p className="muted small">
            Change it if you think someone else may know it. Your entries stay as they are, and every other device is logged out.
          </p>
          <button className="secondary" onClick={onChangeMasterPassword}>Change master password</button>
        </section>
        {onDeleteAccount && (
          <section className="panel" aria-labelledby="delete-heading">
            <h2 id="delete-heading">Delete account</h2>
            <p className="muted small">Deletes your account and every entry in it, for good.</p>
            <button className="secondary danger" onClick={onDeleteAccount}>Delete account</button>
          </section>
        )}
      </main>
    </VaultLayout>
  );
}
