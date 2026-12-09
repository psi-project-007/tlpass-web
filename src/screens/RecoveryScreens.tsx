import { useMemo, useState, type FormEvent } from 'react';
import { Card, ErrorText, Spinner } from '../components/ui';

export function RecoveryKeyShow({ words, onNext }: { words: string[]; onNext: () => void }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = words.map((w, i) => `${i + 1}. ${w}`).join('\n');

  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
  };

  return (
    <Card
      wide
      title="Save your recovery key"
      subtitle="If you forget your master password, these 12 words are the only way back into your vault. We can't see them and can't show them again."
    >
      <ol className="words" data-testid="recovery-words">
        {words.map((w, i) => (
          <li key={i}>
            <span className="word-n">{i + 1}</span>
            <span className="word">{w}</span>
          </li>
        ))}
      </ol>
      <div className="actions">
        <button className="secondary" onClick={copy}>{copied ? 'Copied' : 'Copy words'}</button>
        <button className="secondary" onClick={() => window.print()}>Print</button>
      </div>
      <label className="check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        I wrote down or printed my recovery key and keep it somewhere safe.
      </label>
      <button className="primary block" disabled={!saved} onClick={onNext}>Continue</button>
    </Card>
  );
}

/** Picks 3 different word positions at random for the check. */
function pickPositions(): number[] {
  const all = Array.from({ length: 12 }, (_, i) => i);
  const picked: number[] = [];
  const bytes = crypto.getRandomValues(new Uint8Array(3));
  for (let i = 0; i < 3; i++) picked.push(all.splice(bytes[i] % all.length, 1)[0]);
  return picked.sort((a, b) => a - b);
}

export function RecoveryKeyConfirm({ words, onDone, onBack }: { words: string[]; onDone: () => Promise<void>; onBack: () => void }) {
  const positions = useMemo(pickPositions, []);
  const [answers, setAnswers] = useState<string[]>(['', '', '']);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const wrong = positions.filter((p, i) => answers[i].trim().toLowerCase() !== words[p]);
    if (wrong.length) return setError(`Word ${wrong.map((p) => p + 1).join(', ')} does not match. Check your copy.`);
    setError('');
    setBusy(true);
    try {
      await onDone();
    } catch {
      setError('Could not save that. Try again.');
      setBusy(false);
    }
  };

  return (
    <Card title="Check your recovery key" subtitle="Type these words from your copy to make sure it is complete.">
      <form onSubmit={submit} noValidate>
        {positions.map((p, i) => (
          <label className="field" key={p}>
            <span className="field-label">Word {p + 1}</span>
            <input
              value={answers[i]}
              autoFocus={i === 0}
              autoComplete="off"
              spellCheck={false}
              name={`word-${p + 1}`}
              onChange={(e) => setAnswers(answers.map((a, j) => (j === i ? e.target.value : a)))}
            />
          </label>
        ))}
        <ErrorText>{error}</ErrorText>
        <button className="primary block" disabled={busy}>{busy ? <Spinner label="Saving…" /> : 'Open my vault'}</button>
      </form>
      <p className="switch"><button className="link" onClick={onBack}>Show the words again</button></p>
    </Card>
  );
}
