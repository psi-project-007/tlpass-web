import { useEffect, useState, type ClipboardEvent } from 'react';
import { checkRecoveryWords, recoveryWords, resolveWord } from './words';

export interface WordInputState {
  /** The resolved word for each asked position, or null while a box is empty, unfinished or unknown. */
  words: (string | null)[];
  /** All boxes hold known words (and, with all 12 asked, the checksum matches). */
  complete: boolean;
}

/**
 * Recovery word boxes (TPASS-219). `positions` are the word numbers to ask for, from 0:
 * all 12 to enter a key, or 3 to check one. Four letters complete a word, case and spaces
 * are ignored, unknown words are flagged at once, and pasting 12 words fills the boxes.
 */
export function WordInput({ positions, onChange, autoFocus }: {
  positions: number[];
  onChange: (state: WordInputState) => void;
  autoFocus?: boolean;
}) {
  const [list, setList] = useState<readonly string[] | null>(null);
  const [typed, setTyped] = useState<string[]>(() => positions.map(() => ''));
  const [checksumWrong, setChecksumWrong] = useState(false);

  useEffect(() => {
    let live = true;
    void recoveryWords().then((l) => live && setList(l));
    return () => {
      live = false;
    };
  }, []);

  const resolved = typed.map((t) => (list ? resolveWord(list, t) : { word: null, unknown: false }));
  const words = resolved.map((r) => r.word);
  const allKnown = words.every((w) => w !== null);
  const fullKey = positions.length === 12;
  const key = words.join(' ');

  useEffect(() => {
    let live = true;
    if (!fullKey || !allKnown) {
      setChecksumWrong(false);
      onChange({ words, complete: !fullKey && allKnown });
      return;
    }
    void checkRecoveryWords(words as string[]).then(({ checksumOk }) => {
      if (!live) return;
      setChecksumWrong(!checksumOk);
      onChange({ words, complete: checksumOk });
    });
    return () => {
      live = false;
    };
    // `words` is rebuilt each render; `key` carries its content.
  }, [key, allKnown, fullKey]);

  const set = (i: number, value: string) => setTyped((t) => t.map((v, j) => (j === i ? value : v)));

  const paste = (e: ClipboardEvent<HTMLInputElement>) => {
    // "Copy words" numbers each line ("1. word"); the numbers are dropped, so a copied key
    // pastes straight back (TPASS-219).
    const parts = e.clipboardData
      .getData('text')
      .split(/\s+/)
      .map((t) => t.replace(/^\d+[.):]*/, ''))
      .filter(Boolean);
    if (parts.length !== 12) return;
    e.preventDefault();
    setTyped(positions.map((p) => parts[p]));
  };

  return (
    <div className="word-input">
      {positions.map((p, i) => {
        const { word, unknown } = resolved[i];
        const hintId = `word-${p + 1}-hint`;
        return (
          <label className="field" key={p}>
            <span className="field-label">Word {p + 1}</span>
            <input
              value={typed[i]}
              name={`word-${p + 1}`}
              aria-label={`Word ${p + 1}`}
              autoFocus={autoFocus && i === 0}
              autoComplete="off"
              autoCapitalize="none"
              spellCheck={false}
              aria-invalid={unknown}
              aria-describedby={hintId}
              onChange={(e) => set(i, e.target.value)}
              onBlur={() => word && set(i, word)}
              onPaste={paste}
            />
            <span id={hintId} className={unknown ? 'word-hint bad' : 'word-hint'} role={unknown ? 'alert' : undefined}>
              {unknown ? 'Not a recovery word' : word && word !== typed[i] ? word : ''}
            </span>
          </label>
        );
      })}
      {checksumWrong && <p className="error" role="alert">One of the words is wrong</p>}
    </div>
  );
}
