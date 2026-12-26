import { useState, type FormEvent } from 'react';
import { Card, ErrorText, Field, PasswordInput, Spinner } from '../components/ui';
import { ApiError } from '../lib/api';

/**
 * /settings/delete-account (TLP-011, TPASS-159). The warning first: deletion is permanent, and
 * entries can still be opened and copied one by one before going on. Then the master password
 * and an authenticator code for a fresh sign-in, and a last confirmation before anything is
 * deleted. onVerify resolves true when the fresh sign-in is in place, false when the sign-in
 * had to start again (the app has gone to the login screen).
 */
export function DeleteAccount({
  onVerify,
  onDelete,
  onCancel,
}: {
  onVerify: (password: string, code: string) => Promise<boolean>;
  onDelete: () => Promise<void>;
  onCancel: () => void;
}) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [understood, setUnderstood] = useState(false);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [verified, setVerified] = useState(false);

  const ready = understood && password !== '' && code.length === 6;

  const verify = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!ready) return;
    setBusy('Checking…');
    try {
      if (await onVerify(password, code.trim())) setVerified(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setPassword('');
      setCode('');
      setBusy('');
    }
  };

  const remove = async () => {
    setError('');
    setBusy('Deleting your account…');
    try {
      await onDelete();
    } catch (err) {
      setBusy('');
      if (err instanceof ApiError && err.code === 'reauth_required') {
        // The fresh sign-in is over 5 minutes old: a retry cannot work, so confirm again.
        setVerified(false);
        setError('It has been more than 5 minutes since you confirmed it was you. Enter your master password and a new code again.');
        return;
      }
      setError('The account could not be deleted. Check your connection and try again.');
    }
  };

  if (verified) {
    return (
      <div className="modal-backdrop" role="alertdialog" aria-label="Delete account forever?">
        <div className="modal small-modal">
          <h2>Delete your account forever?</h2>
          <p>Every entry, setting and session is deleted now. This cannot be undone.</p>
          <ErrorText>{error}</ErrorText>
          <div className="actions end">
            <button className="secondary" onClick={onCancel} disabled={!!busy}>Keep my account</button>
            <button className="danger-button" onClick={() => void remove()} disabled={!!busy} autoFocus>
              {busy ? <Spinner label={busy} /> : 'Delete my account'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <Card title="Delete account" subtitle="This deletes your account and everything in it.">
      <section className="warning" aria-label="Before you delete">
        <p><strong>Deletion is permanent.</strong> Deleted passwords cannot be recovered by anyone, including us.</p>
        <p>
          Before you go on, you can still open your vault and view or copy your entries one by one.
          Backups that contain your data are removed within 30 days.
        </p>
      </section>
      <form onSubmit={verify} noValidate>
        <Field label="Master password">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" name="master" autoFocus />
        </Field>
        <Field label="Code from your authenticator app">
          <input
            value={code}
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            maxLength={6}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
          />
        </Field>
        <label className="check">
          <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
          {' '}I understand my account and all my entries will be deleted for good.
        </label>
        <ErrorText>{error}</ErrorText>
        <div className="actions end">
          <button type="button" className="secondary" onClick={onCancel} disabled={!!busy}>Back to my vault</button>
          <button className="danger-button" disabled={!ready || !!busy}>{busy ? <Spinner label={busy} /> : 'Continue'}</button>
        </div>
      </form>
    </Card>
  );
}

/** /goodbye: after the account is deleted. Nothing of the account is left in this browser. */
export function Goodbye({ onSignup }: { onSignup: () => void }) {
  return (
    <Card title="Your account was deleted" subtitle="Thank you for trying TLPass.">
      <p role="status">
        Your entries, settings and sessions are gone, and this browser holds nothing of your account. We emailed you a
        confirmation. Backups that contain your data are removed within 30 days.
      </p>
      <div className="actions end">
        <button className="secondary" onClick={onSignup}>Create a new account</button>
      </div>
    </Card>
  );
}
