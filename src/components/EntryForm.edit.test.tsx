// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyEntry } from '../lib/entries';
import { EntryForm } from './EntryForm';

// TPASS-198: the edit form.

afterEach(cleanup);

describe('EntryForm editing', () => {
  it('Cancel discards changes', () => {
    const onSave = vi.fn();
    const onCancel = vi.fn();
    const initial = { ...emptyEntry(), name: 'Fake Mail', password: 'Fake-Pass-1' };
    const view = render(<EntryForm title="Edit entry" initial={initial} onSave={onSave} onCancel={onCancel} onCopy={vi.fn()} />);
    fireEvent.change(view.container.querySelector('[name=notes]')!, { target: { value: 'changed' } });
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
    expect(onSave).not.toHaveBeenCalled();
    expect(initial.notes).toBe('');
  });
});
