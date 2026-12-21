import { useEffect, useMemo, useRef, useState } from 'react';
import type { HistoryItem } from '../lib/entries';
import { REVEAL_MS } from './reveal';
import { HISTORY_DAYS, pruneHistory } from './entry';

const DAY_MS = 86_400_000;
/** setTimeout's longest delay; a later expiry is checked again after it. */
const MAX_DELAY_MS = 2 ** 31 - 1;
/** Whether an old password is still inside the 30-day rule at `at` (TLP-030). */
const live = (h: HistoryItem, at: number) => Date.parse(h.replacedAt) > at - HISTORY_DAYS * DAY_MS;

function formatDate(iso: string) {
  return new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}

/**
 * Password history in the entry view (TPASS-206): each previous password with the date it was
 * replaced, hidden until revealed and hidden again after 30 seconds. Copy goes through the vault's copy, so a copied password is
 * cleared after 30 seconds like the current one (TLP-027). Changing entry remounts it hidden.
 * A row leaves at the moment it passes the 30-day rule, also while the entry stays open, and a
 * click on an expired row reveals or copies nothing (TPASS-49 AC2).
 */
export function History({ items: all, onCopy }: { items: HistoryItem[]; onCopy: (value: string) => void }) {
  const [now, setNow] = useState(() => Date.now());
  const items = useMemo(() => pruneHistory(all, new Date(now)), [all, now]);
  // Re-render when the oldest shown row expires.
  useEffect(() => {
    if (!items.length) return;
    const next = Math.min(...items.map((h) => Date.parse(h.replacedAt) + HISTORY_DAYS * DAY_MS));
    const t = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(next - Date.now(), 0) + 1, MAX_DELAY_MS));
    return () => window.clearTimeout(t);
  }, [items]);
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
  /** False, and the list refreshed, when the row expired since it was drawn. */
  const stillLive = (h: HistoryItem) => {
    const at = Date.now();
    if (live(h, at)) return true;
    setNow(at);
    return false;
  };
  const toggle = (i: number) => {
    if (shown.has(i)) return hide(i);
    if (!stillLive(items[i])) return;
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
            <button className="secondary btn-sm" onClick={() => stillLive(h) && onCopy(h.password)} aria-label={`Copy password replaced ${formatDate(h.replacedAt)}`}>Copy</button>
          </span>
        </div>
      ))}
    </div>
  );
}
