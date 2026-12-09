import { useState, type ReactNode } from 'react';
import { checkMasterPassword, strengthScore, type MasterPasswordRule } from '@psi-project-007/tlpass-crypto';

export function Logo({ small = false }: { small?: boolean }) {
  return (
    <div className={small ? 'logo logo-small' : 'logo'}>
      <span className="logo-mark" aria-hidden="true">
        <svg viewBox="0 0 24 24" width="100%" height="100%">
          <path
            fill="currentColor"
            d="M12 2 4 5v6c0 5 3.4 9.7 8 11 4.6-1.3 8-6 8-11V5l-8-3Zm0 6a3 3 0 0 1 1 5.83V17h-2v-3.17A3 3 0 0 1 12 8Z"
          />
        </svg>
      </span>
      <span className="logo-text">TLPass</span>
    </div>
  );
}

export function Card({ title, subtitle, children, wide = false }: { title: string; subtitle?: ReactNode; children: ReactNode; wide?: boolean }) {
  return (
    <div className="auth-page">
      <div className={wide ? 'card card-wide' : 'card'}>
        <Logo />
        <h1>{title}</h1>
        {subtitle && <p className="muted">{subtitle}</p>}
        {children}
      </div>
      <p className="footnote">Zero-knowledge: your master password and keys never leave this browser. Demo build, use fake data only.</p>
    </div>
  );
}

export function Field({ label, children, hint }: { label: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <label className="field">
      <span className="field-label">{label}</span>
      {children}
      {hint && <span className="field-hint">{hint}</span>}
    </label>
  );
}

export function PasswordInput(props: {
  value: string;
  onChange: (v: string) => void;
  autoComplete?: string;
  autoFocus?: boolean;
  name?: string;
  placeholder?: string;
}) {
  const [shown, setShown] = useState(false);
  return (
    <div className="input-group">
      <input
        type={shown ? 'text' : 'password'}
        value={props.value}
        name={props.name}
        placeholder={props.placeholder}
        autoComplete={props.autoComplete ?? 'off'}
        autoFocus={props.autoFocus}
        spellCheck={false}
        onChange={(e) => props.onChange(e.target.value)}
      />
      <button type="button" className="icon-btn" onClick={() => setShown(!shown)} aria-label={shown ? 'Hide' : 'Show'}>
        {shown ? 'Hide' : 'Show'}
      </button>
    </div>
  );
}

export function ErrorText({ children }: { children: ReactNode }) {
  return children ? <p className="error" role="alert">{children}</p> : null;
}

const STRENGTH = ['Very weak', 'Weak', 'Fair', 'Strong', 'Very strong'];

export function StrengthMeter({ password }: { password: string }) {
  const score = password ? strengthScore(password) : 0;
  return (
    <div className="strength" aria-label={`Strength: ${STRENGTH[score]}`}>
      <div className="strength-bars">
        {[0, 1, 2, 3].map((i) => (
          <span key={i} className={password && i < Math.max(score, 1) ? `on s${score}` : ''} />
        ))}
      </div>
      <span className="strength-label">{password ? STRENGTH[score] : ' '}</span>
    </div>
  );
}

const RULES: Record<MasterPasswordRule, string> = {
  length: 'At least 12 characters',
  upper: 'An uppercase letter',
  lower: 'A lowercase letter',
  digit: 'A number',
};

export function RuleList({ password }: { password: string }) {
  const failing = new Set(checkMasterPassword(password));
  return (
    <ul className="rules">
      {(Object.keys(RULES) as MasterPasswordRule[]).map((r) => (
        <li key={r} className={failing.has(r) ? '' : 'ok'}>
          {RULES[r]}
        </li>
      ))}
    </ul>
  );
}

export function Spinner({ label }: { label: string }) {
  return (
    <span className="spinner-row">
      <span className="spinner" aria-hidden="true" /> {label}
    </span>
  );
}
