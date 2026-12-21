import { useState, type FormEvent } from 'react';
import { Card, ErrorText, Field, PasswordInput, Spinner } from '../components/ui';

/** What an unlock attempt gives back: true, or how many tries are left before logout (TLP-018). */
export type UnlockResult = true | { attemptsLeft?: number };

/** "Wrong master password. 3 attempts left." */
export function wrongPasswordMessage(attemptsLeft?: number): string {
  if (attemptsLeft === undefined) return 'Wrong master password.';
  return `Wrong master password. ${attemptsLeft} ${attemptsLeft === 1 ? 'attempt' : 'attempts'} left.`;
}

export function Unlock({ email, onUnlock, onLogout }: { email: string; onUnlock: (password: string) => Promise<UnlockResult>; onLogout: () => void }) {
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password) return;
    setBusy(true);
    setError('');
    const result = await onUnlock(password).catch(() => ({ attemptsLeft: undefined }));
    setBusy(false);
    if (result !== true) {
      setPassword('');
      setError(wrongPasswordMessage(result.attemptsLeft));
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
