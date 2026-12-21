import { useState } from 'react';
import type { Conflict, MergeField, Side } from './merge';

const LABEL: Record<MergeField, string> = {
  name: 'Name',
  category: 'Category',
  url: 'Website',
  username: 'Username or email',
  password: 'Password',
  notes: 'Notes',
};

/**
 * The merge screen (TPASS-200): only the fields changed on both devices, each with 'This device'
 * and 'Other device'. The person picks one value per field; Save stays off until every field has
 * a pick. Passwords stay hidden until revealed here too.
 */
export function ConflictDialog({ conflicts, onSave, onCancel }: {
  conflicts: Conflict[];
  onSave: (picks: Partial<Record<MergeField, Side>>) => void;
  onCancel: () => void;
}) {
  const [picks, setPicks] = useState<Partial<Record<MergeField, Side>>>({});
  const [shown, setShown] = useState(false);
  const complete = conflicts.every((c) => picks[c.field]);
  const value = (c: Conflict, side: Side) => {
    const v = side === 'mine' ? c.mine : c.theirs;
    if (c.field === 'password' && !shown) return '•'.repeat(12);
    return v || '(empty)';
  };

  return (
    <div className="modal-backdrop" role="dialog" aria-modal="true" aria-label="Merge changes">
      <div className="modal">
        <h2>Merge changes</h2>
        <p className="muted small">
          This entry was also changed on another device. Changes to other fields are kept. Pick the value to keep for each field below.
        </p>
        {conflicts.map((c) => (
          <fieldset className="conflict" key={c.field} data-testid={`conflict-${c.field}`}>
            <h3>{LABEL[c.field]}</h3>
            {(['mine', 'theirs'] as const).map((side) => (
              <label className="conflict-choice" key={side}>
                <input
                  type="radio"
                  name={`pick-${c.field}`}
                  checked={picks[c.field] === side}
                  onChange={() => setPicks({ ...picks, [c.field]: side })}
                />
                <span className="k">{side === 'mine' ? 'This device' : 'Other device'}</span>
                <span className={c.field === 'password' ? 'v mono' : 'v'}>{value(c, side)}</span>
              </label>
            ))}
            {c.field === 'password' && (
              <button type="button" className="secondary btn-sm" onClick={() => setShown(!shown)}>{shown ? 'Hide' : 'Reveal'}</button>
            )}
          </fieldset>
        ))}
        {conflicts.some((c) => c.field === 'password') && (
          <p className="muted small">The password you don't keep is saved in this entry's password history.</p>
        )}
        <div className="actions end">
          <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
          <button type="button" className="primary" disabled={!complete} onClick={() => onSave(picks)}>Save</button>
        </div>
      </div>
    </div>
  );
}
