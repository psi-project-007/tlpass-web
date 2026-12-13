// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyEntry, type Entry } from '../lib/entries';
import { Vault, type VaultActions } from './Vault';

// TPASS-188: the entry list. Fake data only.

const actions = (): VaultActions => ({
  add: vi.fn(), update: vi.fn(), trash: vi.fn(), restore: vi.fn(), remove: vi.fn(),
  emptyTrash: vi.fn(), reload: vi.fn(), lock: vi.fn(), logout: vi.fn(), openSettings: vi.fn(),
});

const entry = (name: string, over: Partial<Entry> = {}): Entry => ({
  ...emptyEntry(),
  name,
  id: name,
  version: 1,
  lastChangedAt: '2026-12-01T00:00:00Z',
  updatedAt: '2026-12-01T00:00:00Z',
  ...over,
});

const ENTRIES = [
  entry('Fake Mail', { username: 'demo@example.test', url: 'https://www.mail.example.test/inbox', category: 'Email', password: 'Secret-Mail-111', lastUsedAt: '2026-12-05T00:00:00Z' }),
  entry('Bank of Fakes', { username: 'fake.saver', url: 'javascript:alert(1)', category: 'Banking', password: 'Secret-Bank-222', lastChangedAt: '2026-12-09T00:00:00Z' }),
  entry('Archived', { password: 'Secret-Trash-333', deletedAt: '2026-12-10T00:00:00Z', purgeAt: '2099-01-01T00:00:00Z' }),
];

const rows = () => within(screen.getByRole('region', { name: 'Entries' })).getAllByRole('listitem');

beforeEach(() => localStorage.clear());
afterEach(cleanup);

describe('entry list', () => {
  it('shows name, username, link domain and category, never a password', () => {
    const { container } = render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    expect(rows().map((r) => r.textContent)).toEqual([
      expect.stringContaining('Bank of Fakesfake.saver · Banking'),
      expect.stringContaining('Fake Maildemo@example.test · mail.example.test · Email'),
    ]);
    expect(['Secret-Mail-111', 'Secret-Bank-222', 'Secret-Trash-333'].some((p) => container.innerHTML.includes(p))).toBe(false);
  });

  it('sorts by name by default, then by recently used or recently changed, and remembers the choice', () => {
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    const names = () => rows().map((r) => r.querySelector('.row-title')!.textContent);
    expect(names()).toEqual(['Bank of Fakes', 'Fake Mail']);
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'used' } });
    expect(names()).toEqual(['Fake Mail', 'Bank of Fakes']);
    fireEvent.change(screen.getByLabelText('Sort by'), { target: { value: 'changed' } });
    expect(names()).toEqual(['Bank of Fakes', 'Fake Mail']);
    expect(JSON.parse(localStorage.getItem('tlpass-ui-preferences')!)).toEqual({ sort: 'changed' });

    cleanup();
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    expect((screen.getByLabelText('Sort by') as HTMLSelectElement).value).toBe('changed');
  });

  it('shows a guide to add the first entry when the vault is empty', () => {
    render(<Vault email="demo@example.test" entries={[]} actions={actions()} />);
    expect(screen.getByRole('heading', { name: 'Your vault is empty' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Add your first entry' })).toBeTruthy();
  });
});

describe('search box', () => {
  it("gets focus from '/' unless another field is in use, and filters with the category", () => {
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    const search = screen.getByLabelText('Search');
    fireEvent.keyDown(window, { key: '/' });
    expect(document.activeElement).toBe(search);

    const sort = screen.getByLabelText('Sort by');
    sort.focus();
    fireEvent.keyDown(sort, { key: '/' });
    expect(document.activeElement).toBe(sort);

    fireEvent.change(search, { target: { value: 'fake' } });
    expect(rows()).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: /^Banking/ }));
    expect(rows().map((r) => r.querySelector('.row-title')!.textContent)).toEqual(['Bank of Fakes']);
  });
});
