import { useMemo, useState, type FormEvent } from 'react';
import { Card, ErrorText, Spinner } from '../components/ui';
import { WordInput, type WordInputState } from '../recovery/WordInput';
import { numberedWords } from '../recovery/words';

export const LOSS_WARNING =
  'If you lose both your master password and this recovery key, your passwords cannot be recovered. TLPass cannot reset or rebuild them.';

/** Why the words are shown: the first setup, a setup that was not finished, or a new key (TLP-040). */
export type RecoveryReason = 'setup' | 'unfinished' | 'replace';

const SUBTITLE: Record<RecoveryReason, string> = {
  setup: "If you forget your master password, these 12 words are the only way back into your vault. We can't see them and can't show them again.",
  unfinished:
    "Your recovery key was not confirmed last time, so here is a new one. Your vault opens after you check it. We can't see these words and can't show them again.",
  replace: "This is your new recovery key. The old words no longer work. Your vault opens after you check it. We can't show these words again.",
};

export function RecoveryKeyShow({ words, onNext, reason = 'setup' }: { words: string[]; onNext: () => void; reason?: RecoveryReason }) {
  const [saved, setSaved] = useState(false);
  const [copied, setCopied] = useState(false);
  const text = numberedWords(words);

  const copy = async () => {
    await navigator.clipboard.writeText(text);
    setCopied(true);
  };

  return (
    <Card
      wide
      title={reason === 'replace' ? 'Save your new recovery key' : 'Save your recovery key'}
      subtitle={SUBTITLE[reason]}
    >
      <ol className="words" data-testid="recovery-words">
        {words.map((w, i) => (
          <li key={i}>
            <span className="word-n">{i + 1}</span>
            <span className="word">{w}</span>
          </li>
        ))}
      </ol>
      <p className="warning" role="note">{LOSS_WARNING}</p>
      <div className="actions">
        <button className="secondary" onClick={copy}>{copied ? 'Copied' : 'Copy words'}</button>
        <button className="secondary" onClick={() => window.print()}>Download printable page</button>
      </div>
      {/* Built here and printed with window.print: nothing is sent anywhere (TPASS-218). */}
      <section className="print-only" data-testid="printable-key" aria-hidden="true">
        <h1>TLPass recovery key</h1>
        <ol>
          {words.map((w, i) => (
            <li key={i}>{w}</li>
          ))}
        </ol>
        <h2>Where to keep it</h2>
        <ul>
          <li>Keep this page offline, somewhere safe: a locked drawer, a safe or a sealed envelope with your important papers.</li>
          <li>Do not save it as a photo, in email, in cloud notes or in your password manager.</li>
          <li>Anyone who has these words can open your vault if they also get into your account, so do not share them.</li>
          <li>{LOSS_WARNING}</li>
        </ul>
      </section>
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
  const [state, setState] = useState<WordInputState>({ words: [null, null, null], complete: false });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);

  const right = state.complete && positions.every((p, i) => state.words[i] === words[p]);
  const wrong = state.complete && !right ? positions.filter((p, i) => state.words[i] !== words[p]) : [];

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!right) return;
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
        <WordInput positions={positions} onChange={setState} autoFocus />
        {wrong.length > 0 && (
          <p className="error" role="alert">Word {wrong.map((p) => p + 1).join(', ')} does not match. Check your copy.</p>
        )}
        <ErrorText>{error}</ErrorText>
        <button className="primary block" disabled={!right || busy}>{busy ? <Spinner label="Saving…" /> : 'Continue'}</button>
      </form>
      <p className="switch"><button className="link" onClick={onBack}>Show the words again</button></p>
    </Card>
  );
}
