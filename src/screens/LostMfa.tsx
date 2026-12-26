import { useEffect, useMemo, useState, type FormEvent } from 'react';
import { Card, ErrorText, Field, PasswordInput, Spinner } from '../components/ui';
import { WordInput, type WordInputState } from '../recovery/WordInput';

const ALL_WORDS = Array.from({ length: 12 }, (_, i) => i);

/** A reset time as the user's own local date and time. */
export function resetTime(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

/**
 * /lost-mfa (TLP-008, TPASS-151): two ways back in without the authenticator. With the
 * recovery key, two-step login is turned off at once and the login goes on to set up a new
 * authenticator. Without it, a reset is requested that completes after a wait, with an email
 * to cancel it. Only the Auth Hash and the recovery key's verifier leave the browser.
 * onSubmit resolves to the pending reset's completion time, or null when the login has moved
 * on to the new authenticator.
 */
export function LostMfa({
  onSubmit,
  onBack,
}: {
  onSubmit: (email: string, password: string, words: string[] | null) => Promise<string | null>;
  onBack: () => void;
}) {
  const [path, setPath] = useState<'key' | 'wait'>('key');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [words, setWords] = useState<WordInputState>({ words: [], complete: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [pendingUntil, setPendingUntil] = useState('');

  const ready = email.trim() !== '' && password !== '' && (path === 'wait' || words.complete);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!ready) return setError(path === 'key' ? 'Enter your email, master password and all 12 recovery words.' : 'Enter your email and master password.');
    setBusy(true);
    try {
      const until = await onSubmit(email.trim(), password, path === 'key' ? (words.words as string[]) : null);
      if (until) setPendingUntil(until);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setPassword('');
      setBusy(false);
    }
  };

  if (pendingUntil) {
    return (
      <Card title="Reset requested" subtitle="For your safety, two-step login is reset only after a wait.">
        <p role="status">
          Two-step login on this account will be reset on {resetTime(pendingUntil)}. Then log in with your master
          password to set up a new authenticator.
        </p>
        <p>We emailed you a link to cancel it. If you did not ask for this, use that link.</p>
        <div className="actions end">
          <button className="primary" onClick={onBack} autoFocus>Back to log in</button>
        </div>
      </Card>
    );
  }

  return (
    <Card title="Lost your authenticator?" subtitle="Get back in with your master password and either your recovery key or a wait.">
      <div className="choice" role="radiogroup" aria-label="How to get back in">
        <label>
          <input type="radio" name="path" checked={path === 'key'} onChange={() => setPath('key')} />
          {' '}I have my recovery key: reset now
        </label>
        <label>
          <input type="radio" name="path" checked={path === 'wait'} onChange={() => setPath('wait')} />
          {' '}I don't have it: reset after 72 hours
        </label>
      </div>
      <form onSubmit={submit} noValidate>
        <Field label="Email">
          <input type="email" value={email} autoComplete="username" autoFocus onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Master password">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" name="master" />
        </Field>
        {path === 'key' ? (
          <fieldset className="plain">
            <legend className="field-label">Recovery key</legend>
            <WordInput positions={ALL_WORDS} onChange={setWords} />
          </fieldset>
        ) : (
          <p className="muted small">
            We email you when the reset starts, with a link to cancel it. Every device you are logged in on shows it too.
          </p>
        )}
        <ErrorText>{error}</ErrorText>
        <button className="primary block" disabled={busy}>
          {busy ? <Spinner label="Checking…" /> : path === 'key' ? 'Reset two-step login' : 'Request a reset'}
        </button>
      </form>
      <p className="switch"><button className="link" onClick={onBack}>Back to log in</button></p>
    </Card>
  );
}

/**
 * /reset/cancel#<link> (TLP-008): the link from the reset email cancels the pending reset in
 * one click, without logging in. The link part after # never reaches a server log.
 */
export function ResetCancel({ cancel, onLogin }: { cancel: (link: string) => Promise<boolean>; onLogin: () => void }) {
  const link = useMemo(() => window.location.hash.replace(/^#/, ''), []);
  const [state, setState] = useState<'ready' | 'busy' | 'done' | 'invalid' | 'error' | 'refused'>(link ? 'ready' : 'invalid');
  const [refusal, setRefusal] = useState('');

  // The address no longer needs the link once it is read.
  useEffect(() => {
    if (window.location.hash) history.replaceState(history.state, '', window.location.pathname);
  }, []);

  const run = async () => {
    setState('busy');
    try {
      setState((await cancel(link)) ? 'done' : 'invalid');
    } catch (err) {
      // The server's refusal (the reset is already running) is final; anything else may pass.
      if (err instanceof ResetCancelError) {
        setRefusal(err.message);
        setState('refused');
      } else setState('error');
    }
  };

  if (state === 'done') {
    return (
      <Card title="Reset cancelled" subtitle="Two-step login stays as it was.">
        <p role="status">
          Your authenticator keeps working. If you did not ask for the reset, change your master password; if it was a recovery,
          someone has your recovery key, so create a new one in Settings.
        </p>
        <div className="actions end"><button className="primary" onClick={onLogin}>Log in</button></div>
      </Card>
    );
  }
  if (state === 'refused') {
    return (
      <Card title="Reset not cancelled" subtitle="It can no longer be stopped.">
        <p role="alert">{refusal}</p>
        <div className="actions end"><button className="primary" onClick={onLogin}>Log in</button></div>
      </Card>
    );
  }
  if (state === 'invalid') {
    return (
      <Card title="Link not valid" subtitle="This cancel link has expired or was already used.">
        <p role="alert">There is no reset waiting for this link. Log in to see whether a reset is pending.</p>
        <div className="actions end"><button className="primary" onClick={onLogin}>Log in</button></div>
      </Card>
    );
  }
  return (
    <Card
      title="Cancel the reset?"
      subtitle="Someone asked to reset two-step login on your account, or to recover it without its authenticator."
    >
      {state === 'error' && <ErrorText>Could not cancel. Check your connection and try again.</ErrorText>}
      <div className="actions end">
        <button className="primary" onClick={() => void run()} disabled={state === 'busy'} autoFocus>
          {state === 'busy' ? <Spinner label="Cancelling…" /> : 'Cancel the reset'}
        </button>
      </div>
    </Card>
  );
}

/** A cancel the server refused for a reason the banner shows as it is (its message). */
export class ResetCancelError extends Error {}

/** TLP-008: shown above the vault on every signed-in device while a reset is pending. */
export function ResetBanner({
  completesAt,
  onCancel,
  type = 'mfa',
  ready = false,
}: {
  completesAt: string;
  onCancel: () => Promise<void>;
  /** 'recovery': a recovery without the authenticator (TLP-039); 'startOver': TLP-042. */
  type?: string;
  /** The recovery's wait is over and it can be finished. */
  ready?: boolean;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const cancel = async () => {
    setBusy(true);
    setError('');
    try {
      await onCancel();
    } catch (err) {
      setError(err instanceof ResetCancelError ? err.message : 'Could not cancel. Try again.');
      setBusy(false);
    }
  };
  return (
    <section
      className="warning verify-banner"
      aria-label={
        type === 'startOver' ? 'Account reset pending' : type === 'recovery' ? 'Account recovery pending' : 'Two-step login reset pending'
      }
    >
      <p>
        {type === 'startOver' ? (
          <strong>Every entry in this account will be deleted for good on {resetTime(completesAt)}, to start the account over.</strong>
        ) : type !== 'recovery' ? (
          <strong>Two-step login will be reset on {resetTime(completesAt)}.</strong>
        ) : ready ? (
          <strong>A recovery of your account without its authenticator can now be finished.</strong>
        ) : (
          <strong>Your account will be ready for recovery without its authenticator on {resetTime(completesAt)}.</strong>
        )}{' '}
        If you did not ask for this, cancel it now.
      </p>
      <ErrorText>{error}</ErrorText>
      <button className="primary" onClick={() => void cancel()} disabled={busy}>
        {busy ? <Spinner label="Cancelling…" /> : 'Cancel the reset'}
      </button>
    </section>
  );
}
