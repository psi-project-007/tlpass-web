import { useEffect, useMemo, useRef, useState } from 'react';
import { CATEGORIES, emptyEntry, hostOf, matches, safeUrl, type Category, type Entry, type EntryData } from '../lib/entries';
import { EntryForm } from '../components/EntryForm';
import { Generator } from '../components/Generator';
import { Logo } from '../components/ui';

const CLIPBOARD_CLEAR_MS = 30_000;

type View = Category | 'All' | 'Trash';

export interface VaultActions {
  add: (data: EntryData) => Promise<void>;
  update: (entry: Entry, data: EntryData) => Promise<void>;
  trash: (entry: Entry) => Promise<void>;
  restore: (entry: Entry) => Promise<void>;
  remove: (entry: Entry) => Promise<void>;
  emptyTrash: () => Promise<void>;
  reload: () => Promise<void>;
  lock: () => void;
  logout: () => void;
}

function initials(name: string) {
  return name.trim().slice(0, 2).toUpperCase() || '?';
}

function formatDate(iso?: string) {
  return iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
}

export function Vault({ email, entries, actions }: { email: string; entries: Entry[]; actions: VaultActions }) {
  const [view, setView] = useState<View>('All');
  const [query, setQuery] = useState('');
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Entry | 'new' | null>(null);
  const [revealed, setRevealed] = useState(false);
  const [showGenerator, setShowGenerator] = useState(false);
  const [toast, setToast] = useState('');
  const toastTimer = useRef<number | undefined>(undefined);
  const clipTimer = useRef<number | undefined>(undefined);

  const notify = (message: string) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), 3500);
  };

  const run = async (fn: () => Promise<void>, done?: string) => {
    try {
      await fn();
      if (done) notify(done);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };

  /** Copies, then clears the clipboard after 30 seconds when the browser allows it (TLP-027). */
  const copy = async (value: string, what: string) => {
    if (!value) return;
    try {
      await navigator.clipboard.writeText(value);
      notify(`${what} copied. The clipboard clears in 30 seconds.`);
      window.clearTimeout(clipTimer.current);
      clipTimer.current = window.setTimeout(() => navigator.clipboard.writeText('').catch(() => undefined), CLIPBOARD_CLEAR_MS);
    } catch {
      notify('The browser blocked the clipboard.');
    }
  };

  useEffect(() => () => {
    window.clearTimeout(toastTimer.current);
  }, []);

  const active = entries.filter((e) => !e.deletedAt);
  const trashed = entries.filter((e) => e.deletedAt);
  const visible = useMemo(() => {
    const pool = view === 'Trash' ? trashed : view === 'All' ? active : active.filter((e) => e.category === view);
    return pool.filter((e) => matches(e, query)).sort((a, b) => a.name.localeCompare(b.name));
  }, [view, query, entries]); // eslint-disable-line react-hooks/exhaustive-deps

  const selected = entries.find((e) => e.id === selectedId) ?? null;
  useEffect(() => setRevealed(false), [selectedId]);

  const counts = (c: View) =>
    c === 'All' ? active.length : c === 'Trash' ? trashed.length : active.filter((e) => e.category === c).length;

  return (
    <div className="app">
      <header className="topbar">
        <Logo small />
        <input
          className="search"
          type="search"
          placeholder="Search name, website, username or notes"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search"
        />
        <div className="topbar-actions">
          <button className="secondary" onClick={() => setShowGenerator(!showGenerator)}>Generator</button>
          <button className="secondary" onClick={actions.lock} title="Lock the vault">Lock</button>
          <button className="ghost" onClick={actions.logout} title={email}>Log out</button>
        </div>
      </header>

      <div className="layout">
        <nav className="sidebar">
          <button className="primary block" onClick={() => setEditing('new')}>+ Add entry</button>
          {(['All', ...CATEGORIES] as View[]).map((c) => (
            <button key={c} className={view === c ? 'nav active' : 'nav'} onClick={() => { setView(c); setSelectedId(null); }}>
              <span>{c === 'All' ? 'All entries' : c}</span>
              <span className="count">{counts(c)}</span>
            </button>
          ))}
          <hr />
          <button className={view === 'Trash' ? 'nav active' : 'nav'} onClick={() => { setView('Trash'); setSelectedId(null); }}>
            <span>Trash</span>
            <span className="count">{counts('Trash')}</span>
          </button>
          <div className="sidebar-foot">
            <span className="muted small">{email}</span>
            <span className="badge">End-to-end encrypted</span>
          </div>
        </nav>

        <section className="list" aria-label="Entries">
          {view === 'Trash' && trashed.length > 0 && (
            <div className="list-head">
              <span className="muted small">Entries in Trash are deleted for good after 30 days.</span>
              <button className="link danger" onClick={() => run(actions.emptyTrash, 'Trash emptied.')}>Empty Trash</button>
            </div>
          )}
          {visible.length === 0 && (
            <div className="empty">
              {entries.length === 0 ? (
                <>
                  <h3>Your vault is empty</h3>
                  <p className="muted">Add your first login. It is encrypted before it leaves this browser.</p>
                  <button className="primary" onClick={() => setEditing('new')}>Add your first entry</button>
                </>
              ) : (
                <p className="muted">{query ? 'No entries match your search.' : view === 'Trash' ? 'Trash is empty.' : 'Nothing here yet.'}</p>
              )}
            </div>
          )}
          <ul>
            {visible.map((e) => (
              <li key={e.id}>
                <button className={selectedId === e.id ? 'row selected' : 'row'} onClick={() => setSelectedId(e.id)}>
                  <span className={`avatar cat-${e.category.toLowerCase()}`}>{initials(e.name)}</span>
                  <span className="row-text">
                    <span className="row-title">{e.name}</span>
                    <span className="row-sub">{e.username || hostOf(e.url) || e.category}</span>
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </section>

        <section className="detail" aria-label="Entry">
          {showGenerator && (
            <div className="panel">
              <div className="panel-head">
                <h2>Password generator</h2>
                <button className="icon-btn" onClick={() => setShowGenerator(false)} aria-label="Close">✕</button>
              </div>
              <Generator onCopy={copy} />
            </div>
          )}
          {selected ? (
            <div className="panel" data-testid="entry-detail">
              <div className="detail-head">
                <span className={`avatar big cat-${selected.category.toLowerCase()}`}>{initials(selected.name)}</span>
                <div>
                  <h2>{selected.name}</h2>
                  <span className="pill">{selected.category}</span>
                </div>
              </div>
              {selected.url && (
                <div className="kv">
                  <span className="k">Website</span>
                  <span className="v">{hostOf(selected.url) || selected.url}</span>
                  {safeUrl(selected.url) && (
                    <a className="secondary btn-sm" href={safeUrl(selected.url)!} target="_blank" rel="noopener noreferrer">Open</a>
                  )}
                </div>
              )}
              <div className="kv">
                <span className="k">Username</span>
                <span className="v">{selected.username || '—'}</span>
                {selected.username && <button className="secondary btn-sm" onClick={() => copy(selected.username, 'Username')}>Copy</button>}
              </div>
              <div className="kv">
                <span className="k">Password</span>
                <span className="v mono" data-testid="entry-password">{revealed ? selected.password : '•'.repeat(12)}</span>
                <span className="kv-actions">
                  <button className="secondary btn-sm" onClick={() => setRevealed(!revealed)}>{revealed ? 'Hide' : 'Reveal'}</button>
                  <button className="secondary btn-sm" onClick={() => copy(selected.password, 'Password')}>Copy</button>
                </span>
              </div>
              {selected.notes && (
                <div className="kv notes">
                  <span className="k">Notes</span>
                  <span className="v">{selected.notes}</span>
                </div>
              )}
              <p className="muted small">
                Password last changed {formatDate(selected.lastChangedAt)}
                {selected.deletedAt && <> · Moved to Trash {formatDate(selected.deletedAt)}, deleted for good {formatDate(selected.purgeAt)}</>}
              </p>
              <div className="actions">
                {selected.deletedAt ? (
                  <>
                    <button className="primary" onClick={() => run(() => actions.restore(selected), 'Entry restored.')}>Restore</button>
                    <button className="secondary danger" onClick={() => run(async () => { await actions.remove(selected); setSelectedId(null); }, 'Entry deleted for good.')}>Delete for good</button>
                  </>
                ) : (
                  <>
                    <button className="primary" onClick={() => setEditing(selected)}>Edit</button>
                    <button className="secondary danger" onClick={() => run(async () => { await actions.trash(selected); setSelectedId(null); }, 'Moved to Trash.')}>Move to Trash</button>
                  </>
                )}
              </div>
            </div>
          ) : (
            !showGenerator && (
              <div className="placeholder">
                <p className="muted">Select an entry to see its details.</p>
                <p className="muted small">Every entry is encrypted with AES-256-GCM using a key only your master password can unlock.</p>
              </div>
            )
          )}
        </section>
      </div>

      {editing && (
        <EntryForm
          title={editing === 'new' ? 'Add entry' : 'Edit entry'}
          initial={editing === 'new' ? { ...emptyEntry(), category: view !== 'All' && view !== 'Trash' ? view : 'Other' } : editing}
          onCopy={copy}
          onCancel={() => setEditing(null)}
          onSave={async (data) => {
            if (editing === 'new') {
              await actions.add(data);
              notify('Entry saved.');
            } else {
              await actions.update(editing, data);
              notify('Changes saved.');
            }
            setEditing(null);
          }}
        />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </div>
  );
}
