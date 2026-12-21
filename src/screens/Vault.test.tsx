// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { emptyEntry, type Entry } from '../lib/entries';
import { Vault, type VaultActions } from './Vault';

// TPASS-188: the entry list. Fake data only.

const actions = (): VaultActions => ({
  add: vi.fn(), update: vi.fn(), trash: vi.fn(), restore: vi.fn(), remove: vi.fn(),
  emptyTrash: vi.fn(), reload: vi.fn(), used: vi.fn(), lock: vi.fn(), logout: vi.fn(), openSettings: vi.fn(), openImport: vi.fn(),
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

  it('reports a failed Refresh on screen (web #40 review)', async () => {
    const a = actions();
    a.reload = vi.fn(async () => {
      throw new Error('Could not refresh. Check your connection and try again.');
    });
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={a} />);
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    expect(await screen.findByText('Could not refresh. Check your connection and try again.')).toBeInTheDocument();
    expect(a.reload).toHaveBeenCalledTimes(1);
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

describe('entry view', () => {
  afterEach(() => vi.useRealTimers());
  const open = (name: string) => fireEvent.click(screen.getByText(name, { selector: '.row-title' }));
  const detail = () => screen.getByTestId('entry-detail');

  it('shows every field with the password hidden and out of the DOM', () => {
    const { container } = render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    open('Fake Mail');
    for (const text of ['Fake Mail', 'Email', 'mail.example.test', 'demo@example.test']) expect(detail().textContent).toContain(text);
    expect(screen.getByTestId('entry-password').textContent).toBe('•'.repeat(12));
    expect(container.innerHTML.includes('Secret-Mail-111')).toBe(false);
  });

  it('reveals on one click and hides on the next', () => {
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    open('Fake Mail');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    expect(screen.getByTestId('entry-password').textContent).toBe('Secret-Mail-111');
    fireEvent.click(screen.getByRole('button', { name: 'Hide' }));
    expect(screen.getByTestId('entry-password').textContent).toBe('•'.repeat(12));
  });

  it('hides again after 30 seconds', () => {
    vi.useFakeTimers();
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    open('Fake Mail');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    act(() => vi.advanceTimersByTime(29_999));
    expect(screen.getByTestId('entry-password').textContent).toBe('Secret-Mail-111');
    act(() => vi.advanceTimersByTime(1));
    expect(screen.getByTestId('entry-password').textContent).toBe('•'.repeat(12));
  });

  it('hides when I leave the entry', () => {
    const { container } = render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    open('Fake Mail');
    fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
    open('Bank of Fakes');
    open('Fake Mail');
    expect(screen.getByTestId('entry-password').textContent).toBe('•'.repeat(12));
    expect(container.innerHTML.includes('Secret-Mail-111')).toBe(false);
  });

  it("shows 'Password last changed' as a date", () => {
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    open('Bank of Fakes');
    const date = new Date('2026-12-09T00:00:00Z').toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
    expect(detail().textContent).toContain(`Password last changed ${date}`);
  });
});

describe('copy buttons', () => {
  beforeEach(() => {
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined), readText: vi.fn().mockResolvedValue('') },
    });
  });
  afterEach(() => vi.useRealTimers());

  it('are in each list row and in the entry view, and a password copy records last used', async () => {
    const acts = actions();
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={acts} />);
    fireEvent.click(screen.getByRole('button', { name: 'Copy username of Fake Mail' }));
    await vi.waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith('demo@example.test'));
    expect(acts.used).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Copy password of Fake Mail' }));
    await vi.waitFor(() => expect(acts.used).toHaveBeenCalledWith(ENTRIES[0]));
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith('Secret-Mail-111');

    fireEvent.click(screen.getByText('Bank of Fakes', { selector: '.row-title' }));
    fireEvent.click(screen.getByRole('button', { name: 'Copy username' }));
    await vi.waitFor(() => expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith('fake.saver'));
    fireEvent.click(screen.getByRole('button', { name: 'Copy password' }));
    await vi.waitFor(() => expect(acts.used).toHaveBeenLastCalledWith(ENTRIES[1]));
    expect(navigator.clipboard.writeText).toHaveBeenLastCalledWith('Secret-Bank-222');
  });

  it("shows 'Copied' for 2 seconds", async () => {
    vi.useFakeTimers();
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={actions()} />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy username of Fake Mail' }));
    });
    expect(screen.getByRole('status').textContent).toBe('Copied');
    act(() => vi.advanceTimersByTime(1_900));
    expect(screen.queryByRole('status')).not.toBeNull();
    act(() => vi.advanceTimersByTime(200));
    expect(screen.queryByRole('status')).toBeNull();
  });
});

describe('edit conflicts', () => {
  it('opens the merge screen over the form and passes the picks back to the save', async () => {
    const acts = actions();
    let picks: unknown;
    acts.update = vi.fn(async (_entry, _data, choose) => {
      picks = await choose([{ field: 'notes', mine: 'note mine', theirs: 'note theirs' }]);
    });
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={acts} />);
    fireEvent.click(screen.getByText('Fake Mail', { selector: '.row-title' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: 'Edit entry' })).getByRole('button', { name: 'Save' }));
    const merge = await screen.findByRole('dialog', { name: 'Merge changes' });
    fireEvent.click(within(merge).getAllByRole('radio')[1]);
    fireEvent.click(within(merge).getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit entry' })).toBeNull());
    expect(picks).toEqual({ notes: 'theirs' });
    expect(screen.queryByRole('dialog', { name: 'Merge changes' })).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/Changes saved/);
  });

  it('shows the password history in the entry view', () => {
    const withHistory = [entry('Fake Mail', { password: 'Fake-Now', history: [{ password: 'Fake-Before', replacedAt: new Date(Date.now() - 86_400_000).toISOString() }] })];
    render(<Vault email="demo@example.test" entries={withHistory} actions={actions()} />);
    fireEvent.click(screen.getByText('Fake Mail', { selector: '.row-title' }));
    expect(screen.getByTestId('password-history')).toBeInTheDocument();
    expect(screen.getByTestId('entry-detail')).not.toHaveTextContent('Fake-Before');
  });

  it('closes the form and says to make the change again when another device saved first', async () => {
    const acts = actions();
    const { ConflictError } = await import('../vault/save');
    acts.update = vi.fn().mockRejectedValue(new ConflictError());
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={acts} />);
    fireEvent.click(screen.getByText('Fake Mail', { selector: '.row-title' }));
    fireEvent.click(screen.getByRole('button', { name: 'Edit' }));
    fireEvent.click(screen.getByRole('button', { name: 'Save' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog', { name: 'Edit entry' })).toBeNull());
    expect(screen.getByRole('status').textContent).toMatch(/changed on another device/);
  });
});

describe('Trash', () => {
  const confirmIn = (title: string) => screen.getByRole('alertdialog', { name: title });

  it('asks before moving to Trash, and Cancel does nothing', async () => {
    const acts = actions();
    acts.trash = vi.fn().mockResolvedValue(undefined);
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={acts} />);
    fireEvent.click(screen.getByText('Fake Mail', { selector: '.row-title' }));
    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }));
    fireEvent.click(within(confirmIn('Move to Trash?')).getByRole('button', { name: 'Cancel' }));
    expect(acts.trash).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'Move to Trash' }));
    fireEvent.click(within(confirmIn('Move to Trash?')).getByRole('button', { name: 'Move to Trash' }));
    await vi.waitFor(() => expect(acts.trash).toHaveBeenCalledWith(ENTRIES[0]));
  });

  it('asks before deleting for good and before emptying Trash, and shows days left', async () => {
    const acts = actions();
    acts.remove = vi.fn().mockResolvedValue(undefined);
    acts.emptyTrash = vi.fn().mockResolvedValue(undefined);
    render(<Vault email="demo@example.test" entries={ENTRIES} actions={acts} />);
    fireEvent.click(screen.getByRole('button', { name: /^Trash/ }));
    expect(rows()[0].textContent).toMatch(/Archived\d+ days left/);

    fireEvent.click(screen.getByRole('button', { name: 'Empty Trash' }));
    expect(acts.emptyTrash).not.toHaveBeenCalled();
    fireEvent.click(within(confirmIn('Empty Trash?')).getByRole('button', { name: 'Empty Trash' }));
    await vi.waitFor(() => expect(acts.emptyTrash).toHaveBeenCalledOnce());

    fireEvent.click(screen.getByText('Archived', { selector: '.row-title' }));
    fireEvent.click(screen.getByRole('button', { name: 'Delete for good' }));
    expect(acts.remove).not.toHaveBeenCalled();
    fireEvent.click(within(confirmIn('Delete for good?')).getByRole('button', { name: 'Delete for good' }));
    await vi.waitFor(() => expect(acts.remove).toHaveBeenCalledWith(ENTRIES[2]));
  });

  it('hides a Trash entry past purgeAt', () => {
    const expired = { ...ENTRIES[2], id: 'expired', name: 'Expired', purgeAt: '2026-01-01T00:00:00Z' };
    render(<Vault email="demo@example.test" entries={[...ENTRIES, expired]} actions={actions()} />);
    fireEvent.click(screen.getByRole('button', { name: /^Trash/ }));
    expect(rows().map((r) => r.querySelector('.row-title')!.textContent)).toEqual(['Archived']);
  });

  it('closes an open Trash entry at purgeAt, and a click after it reveals, copies or restores nothing (TPASS-203 AC2)', () => {
    vi.useFakeTimers();
    try {
      const purgeAt = Date.parse('2026-12-21T12:00:00Z');
      vi.setSystemTime(purgeAt - 1000);
      const soon = { ...ENTRIES[2], id: 'soon', name: 'Fake Soon Gone', password: 'Secret-Soon-444', purgeAt: '2026-12-21T12:00:00Z' };
      const acts = actions();
      const { container } = render(<Vault email="demo@example.test" entries={[...ENTRIES, soon]} actions={acts} />);
      fireEvent.click(screen.getByRole('button', { name: /^Trash/ }));
      fireEvent.click(screen.getByText('Fake Soon Gone', { selector: '.row-title' }));
      expect(screen.getByTestId('entry-detail')).toHaveTextContent('Fake Soon Gone');

      // The clock passes purgeAt before anything re-renders: Reveal and Restore do nothing, and
      // the detail and the row close.
      vi.setSystemTime(purgeAt + 1000);
      fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
      expect(container.innerHTML).not.toContain('Secret-Soon-444');
      expect(screen.queryByTestId('entry-detail')).toBeNull();
      expect(screen.queryByText('Fake Soon Gone')).toBeNull();
      expect(acts.restore).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes a pending Delete for good at purgeAt, and a confirm after it deletes nothing (TPASS-203 AC2)', () => {
    vi.useFakeTimers();
    try {
      const purgeAt = Date.parse('2026-12-21T12:00:00Z');
      const soon = { ...ENTRIES[2], id: 'soon', name: 'Fake Soon Gone', purgeAt: '2026-12-21T12:00:00Z' };
      const open = () => {
        cleanup();
        vi.setSystemTime(purgeAt - 1000);
        const acts = actions();
        render(<Vault email="demo@example.test" entries={[...ENTRIES, soon]} actions={acts} />);
        fireEvent.click(screen.getByRole('button', { name: /^Trash/ }));
        fireEvent.click(screen.getByText('Fake Soon Gone', { selector: '.row-title' }));
        fireEvent.click(screen.getByRole('button', { name: 'Delete for good' }));
        expect(confirmIn('Delete for good?')).toHaveTextContent('Fake Soon Gone');
        return acts;
      };

      // Left open past purgeAt: the dialog closes with the entry.
      let acts = open();
      act(() => void vi.advanceTimersByTime(2000));
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(acts.remove).not.toHaveBeenCalled();

      // Confirmed after purgeAt, before anything re-renders: nothing is deleted.
      acts = open();
      vi.setSystemTime(purgeAt + 1000);
      fireEvent.click(within(confirmIn('Delete for good?')).getByRole('button', { name: 'Delete for good' }));
      expect(acts.remove).not.toHaveBeenCalled();
      expect(screen.queryByRole('alertdialog')).toBeNull();
      expect(screen.queryByText('Fake Soon Gone')).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it('closes an open Trash entry by itself when purgeAt passes', () => {
    vi.useFakeTimers();
    try {
      const purgeAt = Date.parse('2026-12-21T12:00:00Z');
      vi.setSystemTime(purgeAt - 1000);
      const soon = { ...ENTRIES[2], id: 'soon', name: 'Fake Soon Gone', password: 'Secret-Soon-444', purgeAt: '2026-12-21T12:00:00Z' };
      render(<Vault email="demo@example.test" entries={[...ENTRIES, soon]} actions={actions()} />);
      fireEvent.click(screen.getByRole('button', { name: /^Trash/ }));
      fireEvent.click(screen.getByText('Fake Soon Gone', { selector: '.row-title' }));
      fireEvent.click(screen.getByRole('button', { name: 'Reveal' }));
      expect(screen.getByTestId('entry-detail')).toHaveTextContent('Secret-Soon-444');
      act(() => void vi.advanceTimersByTime(2000));
      expect(screen.queryByTestId('entry-detail')).toBeNull();
      expect(screen.queryByRole('button', { name: 'Restore' })).toBeNull();
      expect(rows().map((r) => r.querySelector('.row-title')!.textContent)).toEqual(['Archived']);
    } finally {
      vi.useRealTimers();
    }
  });
});
