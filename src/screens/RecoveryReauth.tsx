import { useState, type FormEvent } from 'react';
import { Card, ErrorText, Field, PasswordInput, Spinner } from '../components/ui';

/**
 * Step-up before a new recovery key (TLP-040 AC1): the master password and a code from the
 * authenticator app. The password is checked here first; then this sign-in ends and a new one
 * starts with MFA, so the server sees a sign-in from the last few minutes.
 */
export function RecoveryReauth({ onSubmit, onCancel }: { onSubmit: (password: string, code: string) => Promise<void>; onCancel: () => void }) {
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError('');
    try {
      await onSubmit(password, code.trim());
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
      setBusy(false);
    }
  };

  return (
    <Card
      title="Create a new recovery key"
      subtitle="Confirm it's you. Your current recovery words stop working as soon as the new key is made."
    >
      <form onSubmit={submit} noValidate>
        <Field label="Master password">
          <PasswordInput value={password} onChange={setPassword} name="master" autoComplete="current-password" autoFocus />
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
        <ErrorText>{error}</ErrorText>
        <div className="actions end">
          <button type="button" className="secondary" onClick={onCancel} disabled={busy}>Cancel</button>
          <button className="primary" disabled={busy || !password || code.length !== 6}>{busy ? <Spinner label="Checking…" /> : 'Continue'}</button>
        </div>
      </form>
    </Card>
  );
}
