import { useEffect, useState, type FormEvent } from 'react';
import { isBreached } from '../auth/breachCheck';
import { checkRules } from '../auth/passwordRules';
import { Card, ErrorText, Field, PasswordInput, RuleList, Spinner, StrengthMeter } from '../components/ui';
import { WordInput, type WordInputState } from '../recovery/WordInput';
import { resetTime } from './LostMfa';

const ALL_WORDS = Array.from({ length: 12 }, (_, i) => i);

export type ForgotStep = 'email' | 'key' | 'mfa' | 'startOver' | 'password';

/** TLP-042: what a start-over request led to. */
export type StartOverResult = { done: true } | { completesAt: string };

/** The API sends one recovery code a minute per account. */
const RESEND_GAP_MS = 60_000;

/**
 * /recover (TLP-038, TPASS-224): 'Forgot master password'. Four steps, each shown only after
 * the one before passed: an emailed code, the recovery key, an authenticator code, then a new
 * master password that meets the rules, passes the breach check and is confirmed. Only the
 * recovery key's verifier leaves the browser; the Vault Key is wrapped again here under the
 * new password. Each handler throws an Error whose message is shown.
 *
 * Without the recovery key (TLP-042, TPASS-234) the only way back in is to start over: after a
 * clear warning and a ticked box, the email code and the authenticator code delete every entry
 * at once; without the authenticator the reset waits 72 hours. Then a new master password is
 * set here, and the usual login sets up a new authenticator and a fresh vault and recovery key.
 */
export function ForgotPassword({
  onStart,
  onVerify,
  onMfa,
  onRequestWait,
  onStartOver,
  onComplete,
  onBack,
}: {
  onStart: (email: string) => Promise<void>;
  /** Resolves to the next step: 'password' straight away after a waited recovery (TLP-039). */
  onVerify: (email: string, code: string, words: string[]) => Promise<'mfa' | 'password'>;
  onMfa: (code: string) => Promise<void>;
  /** TLP-039: the authenticator is lost too; resolves to when the wait ends. */
  onRequestWait?: () => Promise<string>;
  /** TLP-042: the recovery key is lost too; the authenticator code is '' when it is lost. */
  onStartOver?: (email: string, code: string, mfaCode: string) => Promise<StartOverResult>;
  onComplete: (password: string) => Promise<void>;
  onBack: () => void;
}) {
  const [step, setStep] = useState<ForgotStep>('email');
  const [email, setEmail] = useState('');
  const [code, setCode] = useState('');
  const [words, setWords] = useState<WordInputState>({ words: [], complete: false });
  const [mfa, setMfa] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  /** When the last new code was asked; the server sends at most one a minute. */
  const [resentAt, setResentAt] = useState<number | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const resendWait = resentAt === null ? 0 : Math.max(0, Math.ceil((resentAt + RESEND_GAP_MS - now) / 1000));
  useEffect(() => {
    if (resentAt === null) return;
    const id = setInterval(() => {
      setNow(Date.now());
      if (Date.now() >= resentAt + RESEND_GAP_MS) clearInterval(id);
    }, 1000);
    return () => clearInterval(id);
  }, [resentAt]);
  const [waitUntil, setWaitUntil] = useState('');
  const [startingOver, setStartingOver] = useState(false);
  const [understood, setUnderstood] = useState(false);

  /** Runs one step; the error message stays on the same step. */
  const run = async (label: string, work: () => Promise<void>, next?: ForgotStep) => {
    setError('');
    setBusy(label);
    try {
      await work();
      if (next) setStep(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy('');
    }
  };

  const rules = checkRules(password);
  const mismatch = confirm !== '' && password !== confirm;

  const submit = (e: FormEvent) => {
    e.preventDefault();
    switch (step) {
      case 'email':
        if (!email.includes('@')) return setError('Enter the email of your account.');
        return void run('Sending a code…', () => onStart(email.trim()), 'key');
      case 'key':
        if (code.length !== 6 || !words.complete) return setError('Enter the 6-digit code and all 12 recovery words.');
        return void run('Checking your recovery key…', async () => {
          setStep(await onVerify(email.trim(), code, words.words as string[]));
        });
      case 'mfa':
        if (mfa.length !== 6) return setError('Enter the 6-digit code from your authenticator app.');
        return void run('Checking the code…', () => onMfa(mfa), 'password').finally(() => setMfa(''));
      case 'startOver':
        if (!onStartOver || !understood) return;
        if (code.length !== 6) return setError('Enter the 6-digit code from the email.');
        if (mfa !== '' && mfa.length !== 6) return setError('Enter the 6-digit code from your authenticator app, or leave it empty.');
        return void run(mfa ? 'Deleting your entries…' : 'Requesting a reset…', async () => {
          const res = await onStartOver(email.trim(), code, mfa);
          if ('completesAt' in res) setWaitUntil(res.completesAt);
          else setStep('password');
        }).finally(() => setMfa(''));
      case 'password':
        if (!rules.allMet || password !== confirm) return;
        return void run('Checking known data breaches…', async () => {
          let breached: boolean;
          try {
            breached = await isBreached(password);
          } catch {
            throw new Error("We couldn't check known data breaches. Check your connection and try again.");
          }
          if (breached) throw new Error('This password appears in a known data breach. Choose a different master password.');
          setBusy('Setting your new master password…');
          await onComplete(password);
        });
    }
  };

  const resend = () =>
    void run('Sending a new code…', async () => {
      await onStart(email.trim());
      setResentAt(Date.now());
      setNow(Date.now());
    });

  const requestWait = () =>
    onRequestWait &&
    void run('Requesting a recovery without your authenticator…', async () => {
      setWaitUntil(await onRequestWait());
    });

  if (waitUntil && startingOver) {
    return (
      <Card title="Reset requested" subtitle="Without your authenticator, starting over waits 72 hours for your safety.">
        <p role="status">
          On {resetTime(waitUntil)} every entry is deleted for good and we email you. Then come back here, enter a new email code,
          choose a new master password and set up your new authenticator and recovery key.
        </p>
        <p>
          If you did not ask for this, cancel it with the link in the email we just sent, or from any device where you are logged
          in.
        </p>
        <div className="actions end">
          <button className="primary" onClick={onBack} autoFocus>Back to log in</button>
        </div>
      </Card>
    );
  }

  if (waitUntil) {
    return (
      <Card title="Recovery requested" subtitle="Without your authenticator, recovery waits 72 hours for your safety.">
        <p role="status">
          On {resetTime(waitUntil)} we email you that you can finish. Then come back here, enter a new email code and your recovery
          key, choose a new master password and set up your new authenticator. Your old authenticator stops working then.
        </p>
        <p>
          If you did not ask for this, cancel it with the link in the email we just sent, or from any device where you are logged
          in.
        </p>
        <div className="actions end">
          <button className="primary" onClick={onBack} autoFocus>Back to log in</button>
        </div>
      </Card>
    );
  }

  const button = (label: string, disabled = false) => (
    <button className="primary block" disabled={!!busy || disabled}>{busy ? <Spinner label={busy} /> : label}</button>
  );
  const digits = (value: string, set: (v: string) => void, label: string, name: string) => (
    <Field label={label}>
      <input
        value={value}
        name={name}
        inputMode="numeric"
        autoComplete="one-time-code"
        maxLength={6}
        autoFocus
        onChange={(e) => set(e.target.value.replace(/\D/g, ''))}
      />
    </Field>
  );

  return (
    <Card
      title={startingOver ? 'Start over' : 'Forgot master password'}
      subtitle={startingOver && step === 'password' ? 'Choose a new master password for your fresh vault.' : SUBTITLES[step]}
    >
      <ol className="steps muted small" aria-label="Steps">
        {(startingOver ? (['email', 'startOver', 'password'] as const) : (['email', 'key', 'mfa', 'password'] as const)).map((s, i) => (
          <li key={s} aria-current={s === step ? 'step' : undefined}>{i + 1}. {STEP_NAMES[s]}</li>
        ))}
      </ol>
      <form onSubmit={submit} noValidate>
        {step === 'email' && (
          <>
            <Field label="Email">
              <input type="email" value={email} autoComplete="username" autoFocus onChange={(e) => setEmail(e.target.value)} />
            </Field>
            <p className="muted small">
              You need your 12-word recovery key and your authenticator app. Nobody, not even TLPass, can open your vault without them.
            </p>
            <ErrorText>{error}</ErrorText>
            {button('Send code')}
          </>
        )}
        {step === 'key' && (
          <>
            <p role="status">If {email.trim()} has an account, we sent it a 6-digit code. It works for 15 minutes.</p>
            {digits(code, setCode, 'Code from the email', 'email-code')}
            <fieldset className="plain">
              <legend className="field-label">Recovery key</legend>
              <WordInput positions={ALL_WORDS} onChange={setWords} />
            </fieldset>
            <ErrorText>{error}</ErrorText>
            {button('Check recovery key')}
            <p className="switch">
              {resentAt !== null && 'A new code is on its way. '}
              {/* Stays available: a lost, expired or locked code needs another (TLP-038). */}
              <button type="button" className="link" onClick={resend} disabled={!!busy || resendWait > 0}>
                {resendWait > 0 ? `Send another code in ${resendWait} s` : resentAt !== null ? 'Send another code' : 'Send a new code'}
              </button>
            </p>
            {onStartOver && (
              <p className="switch">
                <button
                  type="button"
                  className="link"
                  disabled={!!busy}
                  onClick={() => {
                    setError('');
                    setStartingOver(true);
                    setStep('startOver');
                  }}
                >
                  I don't have my recovery key
                </button>
              </p>
            )}
          </>
        )}
        {step === 'startOver' && (
          <>
            <section className="warning" aria-label="Permanent deletion warning">
              <p>
                <strong>Starting over deletes every saved password and note in this account for good.</strong> Without your master
                password or recovery key nobody, not even TLPass, can open them, so they cannot be recovered.
              </p>
              <p>Your account and email stay. You then set a new master password, authenticator and recovery key.</p>
            </section>
            <label className="check">
              <input type="checkbox" checked={understood} onChange={(e) => setUnderstood(e.target.checked)} />
              I understand every entry will be deleted for good and cannot be recovered
            </label>
            {digits(code, setCode, 'Code from the email', 'email-code')}
            <Field label="Code from your authenticator app (optional)">
              <input
                value={mfa}
                name="mfa-code"
                inputMode="numeric"
                autoComplete="one-time-code"
                maxLength={6}
                onChange={(e) => setMfa(e.target.value.replace(/\D/g, ''))}
              />
            </Field>
            <p className="muted small">
              With the code the entries are deleted now. If you lost your authenticator too, leave it empty: the reset then waits 72
              hours and can be cancelled from the email we send.
            </p>
            <ErrorText>{error}</ErrorText>
            {button('Delete everything and start over', !understood)}
          </>
        )}
        {step === 'mfa' && (
          <>
            {digits(mfa, setMfa, 'Code from your authenticator app', 'mfa-code')}
            <ErrorText>{error}</ErrorText>
            {button('Check code')}
            {onRequestWait && (
              <p className="switch">
                <button type="button" className="link" onClick={requestWait} disabled={!!busy}>I lost my authenticator too</button>
              </p>
            )}
          </>
        )}
        {step === 'password' && (
          <>
            <Field label="New master password">
              <PasswordInput value={password} onChange={setPassword} name="next" autoComplete="new-password" autoFocus />
            </Field>
            <StrengthMeter password={password} />
            <RuleList password={password} />
            <Field label="Confirm new master password">
              <PasswordInput value={confirm} onChange={setConfirm} name="confirm" autoComplete="new-password" />
            </Field>
            {mismatch && <ErrorText>The two passwords do not match.</ErrorText>}
            <p className="muted small">
              We check it against known breaches using k-anonymity: only the first 5 characters of its SHA-1 hash leave this browser.
            </p>
            <ErrorText>{error}</ErrorText>
            {button('Set new master password', !rules.allMet || password !== confirm)}
          </>
        )}
      </form>
      <p className="switch"><button className="link" onClick={onBack} disabled={!!busy}>Back to log in</button></p>
    </Card>
  );
}

const STEP_NAMES: Record<ForgotStep, string> = {
  email: 'Email',
  key: 'Recovery key',
  mfa: 'Authenticator',
  startOver: 'Start over',
  password: 'New password',
};

const SUBTITLES: Record<ForgotStep, string> = {
  email: 'Get back in with your recovery key. Your entries stay as they are.',
  key: 'Prove the email is yours and enter your recovery key.',
  mfa: 'Enter a code from your authenticator app.',
  startOver: 'Without your recovery key, the only way back in is a fresh, empty vault.',
  password: 'Choose a new master password.',
};
