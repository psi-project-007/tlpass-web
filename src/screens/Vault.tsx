import { memo, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { CATEGORIES, emptyEntry, hostOf, type Category, type Entry, type EntryData } from '../lib/entries';
import { EntryForm } from '../components/EntryForm';
import { Generator } from '../components/Generator';
import { OpenButton } from '../components/OpenButton';
import { VaultLayout } from '../vault/Layout';
import { filterEntries, isSearchShortcut } from '../vault/filter';
import { splitTrash } from '../vault/load';
import { useReveal } from '../vault/reveal';
import { createCopier } from '../vault/copy';
import { ConflictError, type ChooseFn } from '../vault/save';
import { ConflictDialog } from '../vault/ConflictDialog';
import { History } from '../vault/History';
import { pruneHistory } from '../vault/entry';
import type { Conflict, MergeField, Side } from '../vault/merge';
import { linkOf } from '../vault/links';
import { daysLeft } from '../vault/load';

const daysLeftText = (purgeAt?: string) => {
  const n = daysLeft(purgeAt);
  return n === 1 ? '1 day left' : `${n} days left`;
};
import { SORTS, loadSortOrder, saveSortOrder, sortEntries, type SortOrder } from '../vault/sort';

type View = Category | 'All' | 'Trash';

export interface VaultActions {
  add: (data: EntryData) => Promise<void>;
  /** Saves an edit; `choose` opens the merge screen when another device changed the same fields (TLP-028). */
  update: (entry: Entry, data: EntryData, choose: ChooseFn) => Promise<void>;
  trash: (entry: Entry) => Promise<void>;
  restore: (entry: Entry) => Promise<void>;
  remove: (entry: Entry) => Promise<void>;
  emptyTrash: () => Promise<void>;
  reload: () => Promise<void>;
  /** A password was copied: record 'last used' in the background (TLP-027). */
  used: (entry: Entry) => void;
  lock: () => void;
  logout: () => void;
  openSettings: () => void;
  openImport: () => void;
}

function initials(name: string) {
  return name.trim().slice(0, 2).toUpperCase() || '?';
}

/** A destructive action waiting for the user's yes (TLP-029): an in-page dialog, never window.confirm. */
interface Confirm {
  title: string;
  body: string;
  action: string;
  run: () => void;
  /** The entry it acts on: the dialog closes, and does nothing, once that entry is gone (TLP-029 purgeAt). */
  entryId?: string;
}

function ConfirmDialog({ confirm, onClose }: { confirm: Confirm; onClose: () => void }) {
  return (
    <div className="modal-backdrop" role="alertdialog" aria-modal="true" aria-label={confirm.title}>
      <div className="modal small-modal">
        <h2>{confirm.title}</h2>
        <p>{confirm.body}</p>
        <div className="actions end">
          <button className="secondary" autoFocus onClick={onClose}>Cancel</button>
          <button className="primary danger" onClick={() => { onClose(); confirm.run(); }}>{confirm.action}</button>
        </div>
      </div>
    </div>
  );
}

type CopyFn = (value: string, what: string, entry?: Entry) => void;

/** One list row. Memoized: a row whose entry and selection did not change is not rendered again. */
const EntryRow = memo(function EntryRow({ entry: e, selected, onSelect, onCopy }: {
  entry: Entry;
  selected: boolean;
  onSelect: (id: string) => void;
  onCopy: CopyFn;
}) {
  return (
    <li className="row-item">
      <button className={selected ? 'row selected' : 'row'} onClick={() => onSelect(e.id)}>
        <span className={`avatar cat-${e.category.toLowerCase()}`}>{initials(e.name)}</span>
        <span className="row-text">
          <span className="row-title">{e.name}</span>
          <span className="row-sub">
            {e.deletedAt ? daysLeftText(e.purgeAt) : [e.username, linkOf(e).host, e.category].filter(Boolean).join(' · ')}
          </span>
        </span>
      </button>
      {!e.deletedAt && (
        <span className="row-actions">
          {e.username && (
            <button className="ghost btn-sm" title="Copy username" aria-label={`Copy username of ${e.name}`} onClick={() => onCopy(e.username, 'Username')}>User</button>
          )}
          <button className="ghost btn-sm" title="Copy password" aria-label={`Copy password of ${e.name}`} onClick={() => onCopy(e.password, 'Password', e)}>Pass</button>
          <OpenButton url={e.url} href={linkOf(e).href} label="Open" ariaLabel={`Open website of ${e.name}`} className="ghost btn-sm" />
        </span>
      )}
    </li>
  );
});

function formatDate(iso?: string) {
  return iso ? new Date(iso).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }) : '';
}

export function Vault({ email, entries, actions }: { email: string; entries: Entry[]; actions: VaultActions }) {
  const [view, setView] = useState<View>('All');
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<SortOrder>(() => loadSortOrder());
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [editing, setEditing] = useState<Entry | 'new' | null>(null);
  // The merge screen waits on the person's picks; the save resumes with them (TPASS-200).
  const [merging, setMerging] = useState<{ conflicts: Conflict[]; done: (picks: Partial<Record<MergeField, Side>> | null) => void } | null>(null);
  const choose: ChooseFn = (conflicts) => new Promise((done) => setMerging({ conflicts, done }));
  const [showGenerator, setShowGenerator] = useState(false);
  const [toast, setToast] = useState('');
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  const toastTimer = useRef<number | undefined>(undefined);
  const copier = useRef(createCopier()).current;

  const notify = (message: string, ms = 3500) => {
    setToast(message);
    window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(''), ms);
  };

  const run = async (fn: () => Promise<void>, done?: string) => {
    try {
      await fn();
      if (done) notify(done);
    } catch (err) {
      notify(err instanceof Error ? err.message : 'Something went wrong.');
    }
  };

  /** Copies with a 2-second 'Copied' note; a password is cleared from the clipboard after 30 seconds (TLP-027). */
  const copy = async (value: string, what: string, entry?: Entry) => {
    if (!value) return;
    const isPassword = what === 'Password';
    try {
      await copier.copy(value, isPassword);
      notify(isPassword ? 'Copied. The clipboard clears in 30 seconds.' : 'Copied', 2000);
      if (isPassword && entry) actions.used(entry);
    } catch {
      notify('The browser blocked the clipboard.');
    }
  };

  // Rows get a stable function so a search keystroke re-renders only rows that changed (TPASS-191).
  const latestCopy = useRef(copy);
  latestCopy.current = copy;
  const copyRef = useCallback((value: string, what: string, entry?: Entry) => latestCopy.current(value, what, entry), []);

  // Locking or leaving the vault unmounts it: the clipboard timer goes too, clearing a copied
  // password that is still there, so nothing of it outlives the lock (TLP-014).
  useEffect(() => () => {
    window.clearTimeout(toastTimer.current);
    copier.dispose();
  }, [copier]);

  const searchBox = useRef<HTMLInputElement>(null);
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isSearchShortcut(event)) return;
      event.preventDefault();
      searchBox.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // A Trash entry leaves the list, and an open detail, the moment purgeAt passes (TLP-029):
  // `now` moves at the next purgeAt, and every action on a Trash entry checks it again.
  const [now, setNow] = useState(() => Date.now());
  const { active, trash: trashed } = useMemo(() => splitTrash(entries, new Date(now)), [entries, now]);
  useEffect(() => {
    if (!trashed.length) return;
    const next = Math.min(...trashed.map((e) => (e.purgeAt ? Date.parse(e.purgeAt) : Infinity)));
    if (!Number.isFinite(next)) return;
    const t = window.setTimeout(() => setNow(Date.now()), Math.min(Math.max(next - Date.now(), 0) + 1, 2 ** 31 - 1));
    return () => window.clearTimeout(t);
  }, [trashed]);
  /** Runs `fn` unless `e` is a Trash entry whose purgeAt has passed; then the views catch up instead. */
  const whileKept = (e: Entry, fn: () => void) => {
    const at = Date.now();
    if (e.deletedAt && e.purgeAt && Date.parse(e.purgeAt) <= at) return setNow(at);
    fn();
  };
  const visible = useMemo(() => {
    const pool = view === 'Trash' ? filterEntries(trashed, query, 'All') : filterEntries(active, query, view);
    return sortEntries(pool, sort);
  }, [view, query, sort, active, trashed]);
  const chooseSort = (order: SortOrder) => {
    setSort(order);
    saveSortOrder(order);
  };

  const selected = active.find((e) => e.id === selectedId) ?? trashed.find((e) => e.id === selectedId) ?? null;
  // A pending confirmation follows the same rule: once its entry is purged it closes, and a click
  // that lands after purgeAt but before the views catch up does nothing.
  const confirmEntry = confirm?.entryId ? (active.find((e) => e.id === confirm.entryId) ?? trashed.find((e) => e.id === confirm.entryId)) : undefined;
  useEffect(() => {
    if (confirm?.entryId && !confirmEntry) setConfirm(null);
  }, [confirm, confirmEntry]);
  // Only history within the 30-day rule is shown or copied, also when the entry still holds an
  // older item (its clean-up save failed, or the 30 days ended while the vault was open, TPASS-205).
  const selectedHistory = selected?.history;
  const liveHistory = useMemo(() => pruneHistory(selectedHistory), [selectedHistory]);
  const [revealed, toggleReveal] = useReveal(selectedId);

  const counts = (c: View) =>
    c === 'All' ? active.length : c === 'Trash' ? trashed.length : active.filter((e) => e.category === c).length;

  return (
    <VaultLayout
      email={email}
      onLock={actions.lock}
      onLogout={actions.logout}
      search={
        <input
          className="search"
          type="search"
          placeholder="Search name, website or username (press /)"
          ref={searchBox}
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          aria-label="Search"
        />
      }
      tools={
        <>
          <button className="secondary" onClick={() => setShowGenerator(!showGenerator)}>Generator</button>
          <button className="secondary" onClick={() => run(actions.reload)} title="Load the latest changes from your other devices">Refresh</button>
          <button className="secondary" onClick={actions.openImport}>Import</button>
          <button className="secondary" onClick={actions.openSettings}>Settings</button>
        </>
      }
    >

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
          <div className="list-head">
            <label className="muted small">
              Sort by{' '}
              <select value={sort} name="sort" aria-label="Sort by" onChange={(e) => chooseSort(e.target.value as SortOrder)}>
                {SORTS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
              </select>
            </label>
          </div>
          {view === 'Trash' && trashed.length > 0 && (
            <div className="list-head">
              <span className="muted small">Entries in Trash are deleted for good after 30 days.</span>
              <button
                className="link danger"
                onClick={() =>
                  setConfirm({
                    title: 'Empty Trash?',
                    body: `The ${trashed.length === 1 ? 'entry' : `${trashed.length} entries`} in Trash will be deleted for good. This cannot be undone.`,
                    action: 'Empty Trash',
                    run: () => run(actions.emptyTrash, 'Trash emptied.'),
                  })
                }
              >
                Empty Trash
              </button>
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
              <EntryRow key={e.id} entry={e} selected={selectedId === e.id} onSelect={setSelectedId} onCopy={copyRef} />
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
                  <OpenButton url={selected.url} ariaLabel="Open website" />
                </div>
              )}
              <div className="kv">
                <span className="k">Username</span>
                <span className="v">{selected.username || '—'}</span>
                {selected.username && <button className="secondary btn-sm" aria-label="Copy username" onClick={() => whileKept(selected, () => copy(selected.username, 'Username'))}>Copy</button>}
              </div>
              <div className="kv">
                <span className="k">Password</span>
                <span className="v mono" data-testid="entry-password">{revealed ? selected.password : '•'.repeat(12)}</span>
                <span className="kv-actions">
                  <button className="secondary btn-sm" onClick={() => whileKept(selected, toggleReveal)}>{revealed ? 'Hide' : 'Reveal'}</button>
                  <button className="secondary btn-sm" aria-label="Copy password" onClick={() => whileKept(selected, () => copy(selected.password, 'Password', selected))}>Copy</button>
                </span>
              </div>
              <History key={selected.id} items={liveHistory} onCopy={(p) => whileKept(selected, () => copy(p, 'Password'))} />
              {selected.notes && (
                <div className="kv notes">
                  <span className="k">Notes</span>
                  <span className="v">{selected.notes}</span>
                </div>
              )}
              <p className="muted small">
                Password last changed {formatDate(selected.lastChangedAt)}
                {selected.deletedAt && <> · Moved to Trash {formatDate(selected.deletedAt)}, deleted for good {formatDate(selected.purgeAt)} ({daysLeftText(selected.purgeAt)})</>}
              </p>
              <div className="actions">
                {selected.deletedAt ? (
                  <>
                    <button className="primary" onClick={() => whileKept(selected, () => run(() => actions.restore(selected), 'Entry restored.'))}>Restore</button>
                    <button
                      className="secondary danger"
                      onClick={() =>
                        whileKept(selected, () => setConfirm({
                          entryId: selected.id,
                          title: 'Delete for good?',
                          body: `"${selected.name}" will be deleted for good. This cannot be undone.`,
                          action: 'Delete for good',
                          run: () => run(async () => { await actions.remove(selected); setSelectedId(null); }, 'Entry deleted for good.'),
                        }))
                      }
                    >
                      Delete for good
                    </button>
                  </>
                ) : (
                  <>
                    <button className="primary" onClick={() => setEditing(selected)}>Edit</button>
                    <button
                      className="secondary danger"
                      onClick={() =>
                        setConfirm({
                          title: 'Move to Trash?',
                          body: `"${selected.name}" moves to Trash. You can restore it for 30 days.`,
                          action: 'Move to Trash',
                          run: () => run(async () => { await actions.trash(selected); setSelectedId(null); }, 'Moved to Trash.'),
                        })
                      }
                    >
                      Move to Trash
                    </button>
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
            try {
              if (editing === 'new') {
                await actions.add(data);
                notify('Entry saved.');
              } else {
                await actions.update(editing, data, choose);
                notify('Changes saved.');
              }
            } catch (err) {
              // The form was based on an old copy: close it, so the change is made again on the latest one.
              if (!(err instanceof ConflictError)) throw err;
              notify(err.message, 8000);
            }
            setEditing(null);
          }}
        />
      )}

      {confirm && (!confirm.entryId || confirmEntry) && (
        <ConfirmDialog
          confirm={confirmEntry ? { ...confirm, run: () => whileKept(confirmEntry, confirm.run) } : confirm}
          onClose={() => setConfirm(null)}
        />
      )}
      {merging && (
        <ConflictDialog
          conflicts={merging.conflicts}
          onSave={(picks) => { merging.done(picks); setMerging(null); }}
          onCancel={() => { merging.done(null); setMerging(null); }}
        />
      )}

      {toast && <div className="toast" role="status">{toast}</div>}
    </VaultLayout>
  );
}
