// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ConflictDialog } from './ConflictDialog';

// TPASS-200: the merge screen. Fake data only.

afterEach(cleanup);

const CONFLICTS = [
  { field: 'password' as const, mine: 'Fake-Mine-111', theirs: 'Fake-Theirs-222' },
  { field: 'notes' as const, mine: 'note mine', theirs: 'note theirs' },
];

describe('ConflictDialog', () => {
  it('shows only the conflicting fields, each with This device and Other device (AC1)', () => {
    render(<ConflictDialog conflicts={[CONFLICTS[1]]} onSave={vi.fn()} onCancel={vi.fn()} />);
    const dialog = screen.getByRole('dialog', { name: 'Merge changes' });
    expect(within(dialog).getAllByRole('group')).toHaveLength(1);
    expect(within(dialog).getByTestId('conflict-notes')).toHaveTextContent(/This device.*note mine.*Other device.*note theirs/);
    expect(within(dialog).queryByText(/Username|Website|Name/)).toBeNull();
  });

  it('hides passwords until revealed (AC3)', () => {
    render(<ConflictDialog conflicts={CONFLICTS} onSave={vi.fn()} onCancel={vi.fn()} />);
    const pw = screen.getByTestId('conflict-password');
    expect(pw).not.toHaveTextContent('Fake-Mine-111');
    expect(pw).not.toHaveTextContent('Fake-Theirs-222');
    fireEvent.click(within(pw).getByRole('button', { name: 'Reveal' }));
    expect(pw).toHaveTextContent('Fake-Mine-111');
    expect(pw).toHaveTextContent('Fake-Theirs-222');
    fireEvent.click(within(pw).getByRole('button', { name: 'Hide' }));
    expect(pw).not.toHaveTextContent('Fake-Mine-111');
  });

  it('saves only once every field has a pick, and passes the picks', () => {
    const onSave = vi.fn();
    render(<ConflictDialog conflicts={CONFLICTS} onSave={onSave} onCancel={vi.fn()} />);
    const save = screen.getByRole('button', { name: 'Save' });
    expect(save).toBeDisabled();
    fireEvent.click(within(screen.getByTestId('conflict-password')).getAllByRole('radio')[1]);
    expect(save).toBeDisabled();
    fireEvent.click(within(screen.getByTestId('conflict-notes')).getAllByRole('radio')[0]);
    fireEvent.click(save);
    expect(onSave).toHaveBeenCalledWith({ password: 'theirs', notes: 'mine' });
  });

  it('cancels without picks', () => {
    const onCancel = vi.fn();
    render(<ConflictDialog conflicts={CONFLICTS} onSave={vi.fn()} onCancel={onCancel} />);
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(onCancel).toHaveBeenCalledOnce();
  });
});
