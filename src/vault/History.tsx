import { useEffect, useRef, useState } from 'react';
import type { HistoryItem } from '../lib/entries';
import { REVEAL_MS } from './reveal';

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Password history in the entry view (TPASS-206): each previous password with the date it was
 * replaced, hidden until revealed and hidden again after 30 seconds. Copy goes through the vault's copy, so a copied password is
 * cleared after 30 seconds like the current one (TLP-027). Changing entry remounts it hidden.
 */
export function History({ items, onCopy }: { items: HistoryItem[]; onCopy: (value: string) => void }) {
  const [shown, setShown] = useState<Set<number>>(new Set());
  const timers = useRef(new Map<number, number>());
  // Reveals belong to rows by position, so new history (a password just changed) starts all
  // hidden: reset in this render, so a new row never shows a password it did not reveal.
  const [revealedIn, setRevealedIn] = useState(items);
  if (revealedIn !== items) {
    setRevealedIn(items);
    setShown(new Set());
  }
  useEffect(() => {
    const pending = timers.current;
    return () => {
      pending.forEach((t) => window.clearTimeout(t));
      pending.clear();
    };
  }, [items]);
  if (!items.length) return null;
  const hide = (i: number) => {
    window.clearTimeout(timers.current.get(i));
    timers.current.delete(i);
    setShown((s) => { const n = new Set(s); n.delete(i); return n; });
  };
  // A revealed old password hides again after 30 seconds, like the current one (TLP-026).
  const toggle = (i: number) => {
    if (shown.has(i)) return hide(i);
    setShown((s) => new Set(s).add(i));
    timers.current.set(i, window.setTimeout(() => hide(i), REVEAL_MS));
  };
  return (
    <div className="history" data-testid="password-history">
      <h3>Password history</h3>
      {items.map((h, i) => (
        <div className="kv" key={`${h.replacedAt}-${i}`}>
          <span className="k">{formatDate(h.replacedAt)}</span>
          <span className="v mono" data-testid="history-password">{shown.has(i) ? h.password : '•'.repeat(12)}</span>
          <span className="kv-actions">
            <button className="secondary btn-sm" onClick={() => toggle(i)} aria-label={`${shown.has(i) ? 'Hide' : 'Reveal'} password replaced ${formatDate(h.replacedAt)}`}>
              {shown.has(i) ? 'Hide' : 'Reveal'}
            </button>
            <button className="secondary btn-sm" onClick={() => onCopy(h.password)} aria-label={`Copy password replaced ${formatDate(h.replacedAt)}`}>Copy</button>
          </span>
        </div>
      ))}
    </div>
  );
}
