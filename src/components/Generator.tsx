import { useCallback, useEffect, useState } from 'react';
import { charsetSize, generatePassword, type GeneratorOptions } from '@psi-project-007/tlpass-crypto';
import { StrengthMeter } from './ui';

/** One click gives 20 characters with every type (TLP-023). */
export const GENERATOR_DEFAULTS: GeneratorOptions = {
  length: 20,
  upper: true,
  lower: true,
  digits: true,
  symbols: true,
  excludeLookAlikes: false,
};

export function Generator({ onUse, onCopy }: { onUse?: (password: string) => void; onCopy: (value: string, what: string) => void }) {
  const [options, setOptions] = useState<GeneratorOptions>(GENERATOR_DEFAULTS);
  const [password, setPassword] = useState('');

  const regenerate = useCallback((o: GeneratorOptions) => {
    setPassword(charsetSize(o) > 0 ? generatePassword(o) : '');
  }, []);

  useEffect(() => regenerate(options), [options, regenerate]);

  const toggle = (key: keyof Omit<GeneratorOptions, 'length'>) => {
    const next = { ...options, [key]: !options[key] };
    // At least one character set stays on.
    if (charsetSize(next) > 0) setOptions(next);
  };

  return (
    <div className="generator">
      <div className="gen-output">
        <code data-testid="generated-password">{password}</code>
        <button type="button" className="icon-btn" onClick={() => regenerate(options)} title="Generate another">↻</button>
      </div>
      <StrengthMeter password={password} />
      <label className="range">
        <span>Length <strong>{options.length}</strong></span>
        <input
          type="range"
          min={8}
          max={64}
          value={options.length}
          onChange={(e) => setOptions({ ...options, length: Number(e.target.value) })}
        />
      </label>
      <div className="toggles">
        {([
          ['upper', 'A–Z'],
          ['lower', 'a–z'],
          ['digits', '0–9'],
          ['symbols', '!@#'],
          ['excludeLookAlikes', 'No look-alikes'],
        ] as const).map(([key, label]) => (
          <label key={key} className="toggle">
            <input type="checkbox" checked={options[key]} onChange={() => toggle(key)} />
            {label}
          </label>
        ))}
      </div>
      <div className="actions">
        <button type="button" className="secondary" onClick={() => onCopy(password, 'Password')}>Copy</button>
        {onUse && <button type="button" className="primary" onClick={() => onUse(password)}>Use this password</button>}
      </div>
    </div>
  );
}
