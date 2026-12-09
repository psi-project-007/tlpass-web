import { useState, type FormEvent } from 'react';
import { Card, ErrorText, Field, PasswordInput, Spinner } from '../components/ui';

export function Unlock({ email, onUnlock, onLogout }: { email: string; onUnlock: (password: string) => Promise<boolean>; onLogout: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError('');
    const ok = await onUnlock(password).catch(() => false);
    setBusy(false);
    if (!ok) {
      setPassword('');
      setError('Wrong master password.');
    }
  };

  return (
    <Card title="Vault locked" subtitle={<>Signed in as <strong>{email}</strong>. Enter your master password to unlock.</>}>
      <form onSubmit={submit} noValidate>
        <Field label="Master password">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" autoFocus name="master" />
        </Field>
        <ErrorText>{error}</ErrorText>
        <button className="primary block" disabled={busy}>{busy ? <Spinner label="Unlocking…" /> : 'Unlock'}</button>
      </form>
      <p className="switch"><button className="link" onClick={onLogout}>Log out</button></p>
    </Card>
  );
}
