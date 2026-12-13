import { useState, type FormEvent } from 'react';
import { CATEGORIES, type Category, type EntryData } from '../lib/entries';
import { ErrorText, Field, PasswordInput, Spinner, StrengthMeter } from './ui';
import { Generator } from './Generator';

export function EntryForm(props: {
  initial: EntryData;
  title: string;
  onSave: (data: EntryData) => Promise<void>;
  onCancel: () => void;
  onCopy: (value: string, what: string) => void;
}) {
  const [data, setData] = useState<EntryData>(props.initial);
  const [showGen, setShowGen] = useState(!props.initial.password);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const set = <K extends keyof EntryData>(key: K, value: EntryData[K]) => setData({ ...data, [key]: value });
  // Name and password are required (TLP-022): Save stays off until both are filled.
  const complete = data.name.trim() !== '' && data.password !== '';

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!complete) return;
    setBusy(true);
    setError('');
    try {
      await props.onSave({ ...data, name: data.name.trim(), url: data.url.trim(), username: data.username.trim() });
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save. Try again.');
      setBusy(false);
    }
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label={props.title}>
      <form className="modal" onSubmit={submit} noValidate>
        <h2>{props.title}</h2>
        <div className="grid-2">
          <Field label="Name">
            <input value={data.name} autoFocus placeholder="e.g. Gmail" name="name" onChange={(e) => set('name', e.target.value)} />
          </Field>
          <Field label="Category">
            <select value={data.category} name="category" onChange={(e) => set('category', e.target.value as Category)}>
              {CATEGORIES.map((c) => <option key={c}>{c}</option>)}
            </select>
          </Field>
        </div>
        <Field label="Website">
          <input value={data.url} placeholder="https://example.com" name="url" onChange={(e) => set('url', e.target.value)} />
        </Field>
        <Field label="Username or email">
          <input value={data.username} autoComplete="off" name="username" onChange={(e) => set('username', e.target.value)} />
        </Field>
        <Field label="Password">
          <PasswordInput value={data.password} onChange={(v) => set('password', v)} name="password" />
        </Field>
        <StrengthMeter password={data.password} />
        <button type="button" className="link" onClick={() => setShowGen(!showGen)}>
          {showGen ? 'Hide generator' : 'Generate a strong password'}
        </button>
        {showGen && <Generator onCopy={props.onCopy} onUse={(p) => { set('password', p); setShowGen(false); }} />}
        <Field label="Notes">
          <textarea value={data.notes} rows={3} name="notes" onChange={(e) => set('notes', e.target.value)} />
        </Field>
        {!complete && <p className="muted small">Name and password are required.</p>}
        <ErrorText>{error}</ErrorText>
        <div className="actions end">
          <button type="button" className="secondary" onClick={props.onCancel}>Cancel</button>
          <button className="primary" disabled={busy || !complete}>{busy ? <Spinner label="Encrypting…" /> : 'Save'}</button>
        </div>
      </form>
    </div>
  );
}
