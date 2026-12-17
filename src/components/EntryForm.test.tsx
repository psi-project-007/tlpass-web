// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { emptyEntry } from '../lib/entries';
import { EntryForm } from './EntryForm';

// TPASS-181: the add entry form. Fake data only.

afterEach(cleanup);

function renderForm(onSave = vi.fn().mockResolvedValue(undefined)) {
  const view = render(
    <EntryForm title="Add entry" initial={emptyEntry()} onSave={onSave} onCancel={vi.fn()} onCopy={vi.fn()} />,
  );
  const input = (name: string) => view.container.querySelector(`[name=${name}]`) as HTMLInputElement;
  return { onSave, input, save: () => screen.getByRole('button', { name: 'Save' }) as HTMLButtonElement };
}

describe('EntryForm', () => {
  it('keeps Save disabled until name and password are filled', () => {
    const { input, save } = renderForm();
    expect(save().disabled).toBe(true);
    fireEvent.change(input('name'), { target: { value: 'Fake Mail' } });
    expect(save().disabled).toBe(true);
    fireEvent.change(input('name'), { target: { value: '   ' } });
    fireEvent.change(input('password'), { target: { value: 'Fake-Pass-4821!' } });
    expect(save().disabled).toBe(true);
    fireEvent.change(input('name'), { target: { value: 'Fake Mail' } });
    expect(save().disabled).toBe(false);
  });

  it('lists the six categories', () => {
    const { input } = renderForm();
    const options = [...(input('category') as unknown as HTMLSelectElement).options].map((o) => o.value);
    expect(options).toEqual(['Email', 'Banking', 'Social', 'Work', 'Shopping', 'Other']);
  });

  it('fills the password from the generator', () => {
    const { input } = renderForm();
    const generated = screen.getByTestId('generated-password').textContent!;
    expect(generated).toHaveLength(20);
    fireEvent.click(screen.getByRole('button', { name: 'Use this password' }));
    expect(input('password').value).toBe(generated);
  });

  it('saves every field, trimmed', async () => {
    const { input, save, onSave } = renderForm();
    fireEvent.change(input('name'), { target: { value: ' Fake Mail ' } });
    fireEvent.change(input('category'), { target: { value: 'Email' } });
    fireEvent.change(input('url'), { target: { value: ' mail.example.test ' } });
    fireEvent.change(input('username'), { target: { value: 'demo@example.test' } });
    fireEvent.change(input('password'), { target: { value: 'Fake-Pass-4821!' } });
    fireEvent.change(input('notes'), { target: { value: 'fake note' } });
    fireEvent.click(save());
    await waitFor(() => expect(onSave).toHaveBeenCalledOnce());
    expect(onSave.mock.calls[0][0]).toEqual({
      name: 'Fake Mail',
      category: 'Email',
      url: 'mail.example.test',
      username: 'demo@example.test',
      password: 'Fake-Pass-4821!',
      notes: 'fake note',
    });
  });
});
