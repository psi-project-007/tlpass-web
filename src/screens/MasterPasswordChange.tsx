import { useState, type FormEvent } from 'react';
import { isBreached } from '../auth/breachCheck';
import { checkRules } from '../auth/passwordRules';
import { Card, ErrorText, Field, PasswordInput, RuleList, Spinner, StrengthMeter } from '../components/ui';

/**
 * /settings/master-password (TLP-007, TPASS-146): the current master password and an
 * authenticator code, and the new password, which must meet the rules, pass the breach check
 * and be confirmed before anything is sent. onSubmit resolves once the change is stored, to the
 * steps after it that did not happen ("sessions", "email"), or to null when the sign-in had to
 * start again (the app has gone to the login screen).
 */
export function MasterPasswordChange({
  onSubmit,
  onDone,
  onCancel,
}: {
  onSubmit: (current: string, next: string, code: string) => Promise<string[] | null>;
  onDone: () => void;
  onCancel: () => void;
}) {
  const [current, setCurrent] = useState('');
  const [next, setNext] = useState('');
  const [confirm, setConfirm] = useState('');
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [done, setDone] = useState<string[] | null>(null);

  const rules = checkRules(next);
  const mismatch = confirm !== '' && next !== confirm;
  const same = next !== '' && next === current;
  const ready = current !== '' && rules.allMet && next === confirm && !same && code.length === 6;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    // The button is disabled until this holds; nothing is sent otherwise.
    if (!ready) return;
    try {
      setBusy('Checking known data breaches…');
      let breached: boolean;
      try {
        breached = await isBreached(next);
      } catch {
        setError("We couldn't check known data breaches. Check your connection and try again.");
        return;
      }
      if (breached) {
        setError('This password appears in a known data breach. Choose a different master password.');
        return;
      }
      setBusy('Changing your master password…');
      const incomplete = await onSubmit(current, next, code.trim());
      if (incomplete) {
        setCurrent('');
        setNext('');
        setConfirm('');
        setDone(incomplete);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy('');
      setCode('');
    }
  };

  if (done !== null) {
    return (
      <Card title="Master password changed" subtitle="Use your new master password from now on.">
        <p role="status">
          Your entries open with the new password.
          {done.includes('sessions') || done.includes('unconfirmed') ? '' : ' Every other device was logged out.'}
        </p>
        {done.includes('unconfirmed') && (
          <ErrorText>
            The answer to the change was lost, so we cannot confirm that other devices were logged out or that the email about it was
            sent. Check active sessions in Settings and end any you do not recognise.
          </ErrorText>
        )}
        {done.includes('sessions') && <ErrorText>Some other devices could not be logged out. End them from Settings, under active sessions.</ErrorText>}
        {done.includes('email') && <ErrorText>We could not send the email about this change.</ErrorText>}
        <div className="actions end">
          <button className="primary" onClick={onDone} autoFocus>Back to settings</button>
        </div>
      </Card>
    );
  }

  return (
    <Card title="Change master password" subtitle="Confirm it's you, then choose the new password. Your entries are not changed.">
      <form onSubmit={submit} noValidate>
        <Field label="Current master password">
          <PasswordInput value={current} onChange={setCurrent} name="current" autoComplete="current-password" autoFocus />
        </Field>
        <Field label="New master password">
          <PasswordInput value={next} onChange={setNext} name="next" autoComplete="new-password" />
        </Field>
        <StrengthMeter password={next} />
        <RuleList password={next} />
        <Field label="Confirm new master password">
          <PasswordInput value={confirm} onChange={setConfirm} name="confirm" autoComplete="new-password" />
        </Field>
        {mismatch && <ErrorText>The two new passwords do not match.</ErrorText>}
        {same && <ErrorText>The new master password must be different from the current one.</ErrorText>}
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
        <p className="muted small">We check the new password against known breaches using k-anonymity: only the first 5 characters of its SHA-1 hash leave this browser.</p>
        <ErrorText>{error}</ErrorText>
        <div className="actions end">
          <button type="button" className="secondary" onClick={onCancel} disabled={!!busy}>Cancel</button>
          <button className="primary" disabled={!ready || !!busy}>{busy ? <Spinner label={busy} /> : 'Change master password'}</button>
        </div>
      </form>
    </Card>
  );
}
