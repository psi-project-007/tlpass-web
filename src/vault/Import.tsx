import { useRef, useState } from 'react';
import { findDuplicates, readExport, SUPPORTED, UnknownSourceError } from '../import/csv';
import { ImportStoppedError } from '../import/run';
import type { EntryData } from '../lib/entries';
import { VaultLayout } from './Layout';

type Step =
  | { name: 'choose'; error?: string }
  | { name: 'preview'; source: string; entries: EntryData[]; duplicates: boolean[]; skipped: number }
  | { name: 'importing'; saved: number; total: number }
  | { name: 'done'; saved: number }
  | { name: 'stopped'; saved: number | null; total: number; ids: string[]; checking?: boolean; recheckFailed?: boolean };

/** Reads the chosen file in the browser; it is never uploaded. */
function readFile(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result ?? ''));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
}

/**
 * /import (TLP-031): choose a CSV export, see how many entries it holds and which are
 * duplicates, then import. Entries are encrypted in the browser and saved in small batches.
 */
export function ImportScreen({
  email,
  onReadVault,
  onImport,
  onRecount,
  onBack,
  onLock,
  onLogout,
}: {
  email: string;
  /**
   * Reads the vault from the server and returns its entries (not in Trash). Every preview uses a
   * fresh read, so entries saved by an interrupted import are always found as duplicates, even
   * after leaving this screen (TPASS-210).
   */
  onReadVault: () => Promise<Pick<EntryData, 'url' | 'username'>[]>;
  onImport: (entries: EntryData[], onProgress: (saved: number) => void) => Promise<number>;
  /** Reads the vault again and counts how many of these ids are stored. */
  onRecount: (ids: string[]) => Promise<number>;
  onBack: () => void;
  onLock: () => void;
  onLogout: () => void;
}) {
  const [step, setStep] = useState<Step>({ name: 'choose' });
  const [skipDuplicates, setSkipDuplicates] = useState(true);
  const fileInput = useRef<HTMLInputElement>(null);

  const choose = async (file: File | undefined) => {
    if (!file) return;
    try {
      const { source, entries, skipped } = readExport(await readFile(file));
      if (!entries.length) {
        setStep({ name: 'choose', error: 'This file has no logins to import.' });
        return;
      }
      let existing: Pick<EntryData, 'url' | 'username'>[];
      try {
        existing = await onReadVault();
      } catch {
        setStep({ name: 'choose', error: 'Could not read your vault to check for duplicates. Check your connection and choose the file again.' });
        return;
      }
      setSkipDuplicates(true);
      setStep({ name: 'preview', source, entries, duplicates: findDuplicates(entries, existing), skipped });
    } catch (err) {
      setStep({ name: 'choose', error: err instanceof UnknownSourceError ? err.message : 'Could not read this file.' });
    } finally {
      if (fileInput.current) fileInput.current.value = '';
    }
  };

  const start = async (entries: EntryData[]) => {
    setStep({ name: 'importing', saved: 0, total: entries.length });
    try {
      const saved = await onImport(entries, (n) => setStep({ name: 'importing', saved: n, total: entries.length }));
      setStep({ name: 'done', saved });
    } catch (err) {
      const stopped = err instanceof ImportStoppedError ? err : new ImportStoppedError(null, err);
      setStep({ name: 'stopped', saved: stopped.saved, total: entries.length, ids: stopped.ids });
    }
  };

  /** After a stop whose count is unknown: read the vault again before a re-run is allowed. */
  const recount = async () => {
    if (step.name !== 'stopped') return;
    const current = step;
    setStep({ ...current, checking: true, recheckFailed: false });
    try {
      setStep({ ...current, saved: await onRecount(current.ids), checking: false });
    } catch {
      setStep({ ...current, checking: false, recheckFailed: true });
    }
  };

  const busy = step.name === 'importing';
  return (
    <VaultLayout
      email={email}
      onLock={onLock}
      onLogout={onLogout}
      tools={
        <button className="secondary" onClick={onBack} disabled={busy}>
          Back to vault
        </button>
      }
    >
      <main className="settings">
        <h1>Import passwords</h1>
        <section className="panel" aria-label="Import">
          {step.name === 'choose' && (
            <>
              <p>Choose a CSV export from {SUPPORTED}. The file is read in this browser and never uploaded; each entry is encrypted before it is saved.</p>
              <label className="field">
                <span className="field-label">CSV file</span>
                <input ref={fileInput} type="file" accept=".csv,text/csv" onChange={(e) => void choose(e.target.files?.[0])} />
              </label>
              {step.error && <p role="alert" className="error">{step.error}</p>}
            </>
          )}

          {step.name === 'preview' && (() => {
            const dupes = step.duplicates.filter(Boolean).length;
            const chosen = skipDuplicates ? step.entries.filter((_, i) => !step.duplicates[i]) : step.entries;
            return (
              <>
                <p>
                  {step.source} export: <strong data-testid="import-count">{chosen.length}</strong> {chosen.length === 1 ? 'entry' : 'entries'} will be imported into Other.
                </p>
                {step.skipped > 0 && <p className="muted small">{step.skipped} {step.skipped === 1 ? 'row is' : 'rows are'} skipped (not a login, empty or too large).</p>}
                {dupes > 0 && (
                  <fieldset className="field">
                    <legend>
                      {dupes} {dupes === 1 ? 'entry has' : 'entries have'} the same link and username as one in your vault or earlier in the file.
                    </legend>
                    <label>
                      <input type="radio" name="duplicates" checked={skipDuplicates} onChange={() => setSkipDuplicates(true)} /> Skip duplicates
                    </label>
                    <label>
                      <input type="radio" name="duplicates" checked={!skipDuplicates} onChange={() => setSkipDuplicates(false)} /> Keep all
                    </label>
                  </fieldset>
                )}
                <div className="actions end">
                  <button className="secondary" onClick={() => setStep({ name: 'choose' })}>Choose another file</button>
                  <button className="primary" disabled={!chosen.length} onClick={() => void start(chosen)}>
                    Import {chosen.length}
                  </button>
                </div>
              </>
            );
          })()}

          {step.name === 'importing' && (
            <>
              <p role="status">Importing {step.saved} of {step.total}…</p>
              <progress max={step.total} value={step.saved} aria-label="Import progress" />
              <p className="muted small">Keep this tab open until it finishes.</p>
            </>
          )}

          {step.name === 'done' && (
            <>
              <p role="status">Imported {step.saved} {step.saved === 1 ? 'entry' : 'entries'}.</p>
              <p className="error" role="note">
                Now delete the CSV file from your computer, and empty the recycle bin or Trash. It holds your passwords in plain text.
              </p>
              <div className="actions end">
                <button className="primary" onClick={onBack}>Back to vault</button>
              </div>
            </>
          )}

          {step.name === 'stopped' && step.saved !== null && (
            <>
              <p role="alert" className="error">
                The import stopped after {step.saved} of {step.total} entries. The saved entries are kept. Check your connection and import the same file again, skipping duplicates, to add the rest.
              </p>
              <div className="actions end">
                <button className="primary" onClick={() => setStep({ name: 'choose' })}>Import again</button>
              </div>
            </>
          )}

          {step.name === 'stopped' && step.saved === null && (
            <>
              <p role="alert" className="error">
                The import stopped, and the vault could not be read to check how many of the {step.total} entries were saved. Saved entries are kept. Reconnect, then check again before importing the file again, so nothing is imported twice.
              </p>
              {step.recheckFailed && <p className="muted small">Still offline. Check your connection and try again.</p>}
              <div className="actions end">
                <button className="primary" disabled={step.checking} onClick={() => void recount()}>
                  {step.checking ? 'Checking…' : 'Check again'}
                </button>
              </div>
            </>
          )}
        </section>
      </main>
    </VaultLayout>
  );
}
