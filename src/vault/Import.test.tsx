// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ImportStoppedError } from '../import/run';
import type { EntryData } from '../lib/entries';
import { ImportScreen } from './Import';

// TPASS-209 / TPASS-211. Fake data only.
const CSV = [
  'name,url,username,password,note',
  'Fake Mail,https://mail.example.test,demo@example.test,Fake-Pass-1!,',
  'Fake Shop,https://shop.example.test,demo@example.test,Fake-Pass-2!,',
  'Fake Shop again,https://shop.example.test/cart,demo@example.test,Fake-Pass-3!,',
].join('\n');

const VAULT = [{ url: 'mail.example.test', username: 'demo@example.test' }];

function setup(
  onImport = vi.fn(async (e: EntryData[]) => e.length),
  onRecount = vi.fn(async () => 0),
  onReadVault = vi.fn(async () => VAULT),
) {
  render(
    <ImportScreen
      email="demo@example.test"
      onReadVault={onReadVault}
      onImport={onImport}
      onRecount={onRecount}
      onBack={vi.fn()}
      onLock={vi.fn()}
      onLogout={vi.fn()}
    />,
  );
  return onImport;
}

async function pick(text: string) {
  const input = screen.getByLabelText('CSV file') as HTMLInputElement;
  await act(async () => {
    fireEvent.change(input, { target: { files: [new File([text], 'export.csv', { type: 'text/csv' })] } });
  });
  await waitFor(() => expect(screen.queryByTestId('import-count') ?? screen.queryByRole('alert')).toBeTruthy());
}

afterEach(cleanup);

describe('import screen', () => {
  it('shows the count, skips duplicates by default, keeps all on request, then reminds to delete the file', async () => {
    const onImport = setup();
    await pick(CSV);
    expect(screen.getByTestId('import-count').textContent).toBe('1');
    expect(screen.getByText(/2 entries have the same link and username/)).toBeTruthy();

    fireEvent.click(screen.getByLabelText('Keep all'));
    expect(screen.getByTestId('import-count').textContent).toBe('3');
    fireEvent.click(screen.getByLabelText('Skip duplicates'));

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Import 1' })));
    expect(onImport.mock.calls[0][0].map((e: EntryData) => e.name)).toEqual(['Fake Shop']);
    expect(screen.getByText('Imported 1 entry.')).toBeTruthy();
    expect(screen.getByText(/delete the CSV file/)).toBeTruthy();
  });

  it('lists the supported sources for an unknown file', async () => {
    setup();
    await pick('site,login,secret\na,b,c');
    expect(screen.getByRole('alert').textContent).toMatch(/Chrome, Bitwarden, 1Password, LastPass and KeePass/);
  });

  it('says how many were kept when the import stops', async () => {
    setup(vi.fn(async () => {
      throw new ImportStoppedError(10, new Error('offline'));
    }));
    await pick(CSV);
    fireEvent.click(screen.getByLabelText('Keep all'));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Import 3' })));
    expect(screen.getByRole('alert').textContent).toMatch(/stopped after 10 of 3 entries\. The saved entries are kept/);
  });

  it('blocks a re-run while the saved count is unknown, until the vault is read again', async () => {
    const onRecount = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(2);
    setup(
      vi.fn(async () => {
        throw new ImportStoppedError(null, new Error('offline'), ['a', 'b', 'c']);
      }),
      onRecount,
    );
    await pick(CSV);
    fireEvent.click(screen.getByLabelText('Keep all'));
    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Import 3' })));
    expect(screen.getByRole('alert').textContent).toMatch(/could not be read to check how many of the 3 entries were saved/);
    expect(screen.queryByRole('button', { name: 'Import again' })).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check again' })));
    expect(screen.getByText(/Still offline/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: 'Import again' })).toBeNull();

    await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Check again' })));
    expect(onRecount).toHaveBeenLastCalledWith(['a', 'b', 'c']);
    expect(screen.getByRole('alert').textContent).toMatch(/stopped after 2 of 3 entries/);
    expect(screen.getByRole('button', { name: 'Import again' })).toBeTruthy();
  });

  it('reads the vault before every preview and refuses one when it cannot', async () => {
    const onReadVault = vi.fn().mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce(VAULT);
    setup(undefined, undefined, onReadVault);
    await pick(CSV);
    expect(screen.getByRole('alert').textContent).toMatch(/Could not read your vault to check for duplicates/);
    expect(screen.queryByTestId('import-count')).toBeNull();
    await pick(CSV);
    // The earlier alert satisfies pick's wait, so wait for the preview itself.
    expect((await screen.findByTestId('import-count')).textContent).toBe('1');
    expect(onReadVault).toHaveBeenCalledTimes(2);
  });
});
