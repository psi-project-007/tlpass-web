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

function setup(onImport = vi.fn(async (e: EntryData[]) => e.length)) {
  render(
    <ImportScreen
      email="demo@example.test"
      existing={[{ url: 'mail.example.test', username: 'demo@example.test' }]}
      onImport={onImport}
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
});
