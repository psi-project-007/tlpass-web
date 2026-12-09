import { useEffect, useState, type FormEvent } from 'react';
import QRCode from 'qrcode';
import { checkMasterPassword, isPwned } from '@psi-project-007/tlpass-crypto';
import { Card, ErrorText, Field, PasswordInput, RuleList, Spinner, StrengthMeter } from '../components/ui';

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function Welcome({ onSignup, onLogin }: { onSignup: () => void; onLogin: () => void }) {
  return (
    <Card title="Your passwords, only yours" subtitle="TLPass encrypts every entry in your browser before it is saved. Not even our servers can read your vault.">
      <ul className="features">
        <li>
          <strong>Zero-knowledge</strong> One master password unlocks everything, and it never leaves your device.
        </li>
        <li>
          <strong>Two-step login</strong> An authenticator app code is required on every new sign-in.
        </li>
        <li>
          <strong>Recovery key</strong> Twelve words that get you back in if you forget your master password.
        </li>
      </ul>
      <div className="actions">
        <button className="primary" onClick={onSignup}>Create an account</button>
        <button className="secondary" onClick={onLogin}>Log in</button>
      </div>
    </Card>
  );
}

export function SignupForm(props: {
  onSubmit: (email: string, password: string) => Promise<void>;
  onLogin: () => void;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [confirm, setConfirm] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!EMAIL.test(email.trim())) return setError('Enter a valid email address.');
    if (checkMasterPassword(password).length) return setError('Your master password does not meet every rule yet.');
    if (password !== confirm) return setError('The two passwords do not match.');
    try {
      setBusy('Checking known data breaches…');
      const pwned = await isPwned(password);
      if (pwned.status === 'pwned') {
        setBusy('');
        return setError('This password appears in known data breaches. Choose another one.');
      }
      setBusy('Creating your keys…');
      await props.onSubmit(email.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy('');
    }
  };

  return (
    <Card title="Create your account" subtitle="Your master password is the only key to your vault. We can't reset it for you, so pick one you will remember.">
      <form onSubmit={submit} noValidate>
        <Field label="Email">
          <input type="email" value={email} autoComplete="username" autoFocus onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Master password">
          <PasswordInput value={password} onChange={setPassword} autoComplete="new-password" name="master" />
        </Field>
        <StrengthMeter password={password} />
        <RuleList password={password} />
        <Field label="Confirm master password">
          <PasswordInput value={confirm} onChange={setConfirm} autoComplete="new-password" name="confirm" />
        </Field>
        <p className="muted small">We check your master password against known breaches using k-anonymity: only the first 5 characters of its SHA-1 hash leave this browser.</p>
        <ErrorText>{error}</ErrorText>
        <button className="primary block" disabled={!!busy}>{busy ? <Spinner label={busy} /> : 'Continue'}</button>
      </form>
      <p className="switch">Already have an account? <button className="link" onClick={props.onLogin}>Log in</button></p>
    </Card>
  );
}

export function LoginForm(props: {
  onSubmit: (email: string, password: string) => Promise<void>;
  onSignup: () => void;
  initialError?: string;
}) {
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(props.initialError ?? '');

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!email.trim() || !password) return setError('Enter your email and master password.');
    setBusy(true);
    try {
      await props.onSubmit(email.trim(), password);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Something went wrong. Try again.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <Card title="Log in" subtitle="Your keys are derived here in the browser. Only a login hash is sent.">
      <form onSubmit={submit} noValidate>
        <Field label="Email">
          <input type="email" value={email} autoComplete="username" autoFocus onChange={(e) => setEmail(e.target.value)} />
        </Field>
        <Field label="Master password">
          <PasswordInput value={password} onChange={setPassword} autoComplete="current-password" name="master" />
        </Field>
        <ErrorText>{error}</ErrorText>
        <button className="primary block" disabled={busy}>{busy ? <Spinner label="Deriving your keys…" /> : 'Continue'}</button>
      </form>
      <p className="switch">New to TLPass? <button className="link" onClick={props.onSignup}>Create an account</button></p>
    </Card>
  );
}

function CodeForm({ onSubmit, label }: { onSubmit: (code: string) => Promise<void>; label: string }) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError('');
    if (!/^\d{6}$/.test(code)) return setError('Enter the 6-digit code from your authenticator app.');
    setBusy(true);
    try {
      await onSubmit(code);
    } catch (err) {
      setCode('');
      setError(err instanceof Error ? err.message : 'That code did not work. Try the next one.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <form onSubmit={submit} noValidate>
      <Field label="6-digit code">
        <input
          className="code-input"
          inputMode="numeric"
          autoComplete="one-time-code"
          maxLength={6}
          autoFocus
          value={code}
          name="code"
          onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
        />
      </Field>
      <ErrorText>{error}</ErrorText>
      <button className="primary block" disabled={busy}>{busy ? <Spinner label="Checking…" /> : label}</button>
    </form>
  );
}

export function MfaSetup({ email, secret, onSubmit }: { email: string; secret: string; onSubmit: (code: string) => Promise<void> }) {
  const [qr, setQr] = useState('');
  const uri = `otpauth://totp/TLPass:${encodeURIComponent(email)}?secret=${secret}&issuer=TLPass`;
  useEffect(() => {
    QRCode.toDataURL(uri, { margin: 1, width: 200 }).then(setQr, () => setQr(''));
  }, [uri]);
  return (
    <Card title="Set up two-step login" subtitle="Scan this code with an authenticator app (Google Authenticator, Microsoft Authenticator, 1Password, Authy…), then enter the code it shows.">
      <div className="qr">
        {qr ? <img src={qr} alt="QR code for your authenticator app" width={200} height={200} /> : <Spinner label="" />}
      </div>
      <details className="secret">
        <summary>Can't scan? Enter this key instead</summary>
        <code data-testid="totp-secret">{secret}</code>
      </details>
      <CodeForm onSubmit={onSubmit} label="Turn on two-step login" />
    </Card>
  );
}

export function MfaCode({ onSubmit, onCancel }: { onSubmit: (code: string) => Promise<void>; onCancel: () => void }) {
  return (
    <Card title="Two-step login" subtitle="Enter the code from your authenticator app.">
      <CodeForm onSubmit={onSubmit} label="Log in" />
      <p className="switch"><button className="link" onClick={onCancel}>Use a different account</button></p>
    </Card>
  );
}

export function Busy({ label }: { label: string }) {
  return (
    <Card title={label}>
      <p className="center"><Spinner label="" /></p>
    </Card>
  );
}
