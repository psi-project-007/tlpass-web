import { expect, test, type Page } from '@playwright/test';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { parseCsv } from '../src/import/csv';
import { recordRequests, signUpToVault, stubBreachCheck } from './helpers';

// TPASS-211 (TLP-031): import CSV exports. Fake data only; runs offline and on dev (TLPASS_E2E_URL).

const fixture = (name: string) => fileURLToPath(new URL(`fixtures/${name}`, import.meta.url));
const SOURCES: [string, string, number][] = [
  ['Chrome', 'chrome.csv', 2],
  ['Bitwarden', 'bitwarden.csv', 2],
  ['1Password', '1password.csv', 2],
  ['LastPass', 'lastpass.csv', 2],
  ['KeePass', 'keepass.csv', 2],
];

const allCount = (page: Page) => page.locator('.nav', { hasText: 'All entries' }).locator('.count');

async function chooseFile(page: Page, file: string) {
  await page.getByRole('button', { name: 'Import', exact: true }).click();
  await page.getByLabel('CSV file').setInputFiles(fixture(file));
}

test('imports an export from each of the five sources and never sends a CSV value in the clear', async ({ page }) => {
  test.setTimeout(150_000);
  await stubBreachCheck(page);
  await signUpToVault(page);
  const sent = recordRequests(page);

  let total = 0;
  for (const [source, file, count] of SOURCES) {
    await chooseFile(page, file);
    // AC2: the count before confirming.
    await expect(page.getByText(`${source} export:`)).toBeVisible();
    await expect(page.getByTestId('import-count')).toHaveText(String(count));
    await page.getByRole('button', { name: `Import ${count}` }).click();
    // AC5: the reminder to delete the plain file.
    await expect(page.getByText(`Imported ${count} entries.`)).toBeVisible();
    await expect(page.getByText(/delete the CSV file from your computer/)).toBeVisible();
    await page.getByRole('main').getByRole('button', { name: 'Back to vault' }).click();
    total += count;
    await expect(allCount(page)).toHaveText(String(total));
  }
  await expect(page.locator('.row-title', { hasText: 'Fake KeePass Router' })).toBeVisible();
  await expect(page.locator('.row-title', { hasText: 'Fake Bitwarden Secure Note' })).toHaveCount(0);

  // AC4: no request body carries any value from the files (names, links, usernames, passwords, notes).
  const values = new Set<string>();
  for (const [, file] of SOURCES) {
    const [, ...rows] = parseCsv(readFileSync(fixture(file), 'utf8'));
    for (const row of rows) for (const v of row) if (v.trim().length >= 6) values.add(v.trim());
  }
  const itemBodies = sent.bodies.filter((b) => b.includes('"items"'));
  expect(itemBodies.length, 'batched POST /items calls').toBeGreaterThanOrEqual(SOURCES.length);
  const leaked = [...values].filter((v) => sent.bodies.some((b) => b.includes(v) || b.includes(JSON.stringify(v).slice(1, -1))));
  expect(leaked, 'CSV values found in request bodies').toEqual([]);
});

test('duplicates can be skipped or kept, and an unknown file lists the supported sources', async ({ page }) => {
  await stubBreachCheck(page);
  await signUpToVault(page);

  await chooseFile(page, 'chrome.csv');
  await page.getByRole('button', { name: 'Import 2' }).click();
  await expect(page.getByText('Imported 2 entries.')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Back to vault' }).click();

  // AC3: the same file again: both rows match entries in the vault.
  await chooseFile(page, 'chrome.csv');
  await expect(page.getByText('2 entries have the same link and username')).toBeVisible();
  await expect(page.getByLabel('Skip duplicates')).toBeChecked();
  await expect(page.getByTestId('import-count')).toHaveText('0');
  await expect(page.getByRole('button', { name: 'Import 0' })).toBeDisabled();
  await page.getByLabel('Keep all').check();
  await expect(page.getByTestId('import-count')).toHaveText('2');

  await page.getByRole('button', { name: 'Choose another file' }).click();
  await page.getByLabel('CSV file').setInputFiles({ name: 'other.csv', mimeType: 'text/csv', buffer: Buffer.from('site,login,secret\nfake,fake,fake\n') });
  await expect(page.getByRole('alert')).toContainText('Chrome, Bitwarden, 1Password, LastPass and KeePass');
});

test('an import stopped half-way keeps the saved entries and a re-run offers them as duplicates', async ({ page }) => {
  test.setTimeout(120_000);
  await stubBreachCheck(page);
  await signUpToVault(page);

  // AC6: batch two reaches the server with only 3 of its 10 entries, and its answer is lost,
  // as when a write stops part way. Nothing after it is sent.
  let batches = 0;
  await page.route('**/items', async (route) => {
    const request = route.request();
    if (request.method() !== 'POST') return route.fallback();
    batches++;
    if (batches === 1) return route.fallback();
    offline = true;
    if (batches === 2) {
      const body = JSON.parse(request.postData() ?? '{}') as { items: unknown[] };
      await route.fetch({ postData: JSON.stringify({ items: body.items.slice(0, 3) }) });
    }
    return route.abort('internetdisconnected');
  });
  // The disconnect lasts: once batch two is sent, reading the vault back fails too.
  let offline = false;
  await page.route('**/items', (route) => (offline && route.request().method() === 'GET' ? route.abort('internetdisconnected') : route.fallback()));
  await chooseFile(page, 'chrome-30.csv');
  await page.getByRole('button', { name: 'Import 30' }).click();
  // Without a fresh read the count is unknown, and a re-run is blocked.
  await expect(page.getByRole('alert')).toContainText('could not be read to check how many of the 30 entries were saved');
  await expect(page.getByRole('button', { name: 'Import again' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByText('Still offline')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Import again' })).toHaveCount(0);
  expect(batches).toBe(2);

  // Reconnected: the count comes from the vault as stored, 10 + 3.
  offline = false;
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(page.getByRole('alert')).toContainText('stopped after 13 of 30 entries. The saved entries are kept');

  await page.unrouteAll({ behavior: 'wait' });
  await page.getByRole('button', { name: 'Import again' }).click();
  await page.getByLabel('CSV file').setInputFiles(fixture('chrome-30.csv'));
  await expect(page.getByText('13 entries have the same link and username')).toBeVisible();
  await expect(page.getByTestId('import-count')).toHaveText('17');
  await page.getByRole('button', { name: 'Import 17' }).click();
  await expect(page.getByText('Imported 17 entries.')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Back to vault' }).click();
  await expect(allCount(page)).toHaveText('30');
  // 30 unique rows: every fixture name once.
  const names = await page.locator('.row-title').allTextContents();
  expect(names.filter((n) => n.startsWith('Fake Bulk'))).toHaveLength(30);
  expect(new Set(names).size).toBe(names.length);
});

test('leaving Import after a lost answer and choosing the file again still finds every saved entry', async ({ page }) => {
  test.setTimeout(120_000);
  await stubBreachCheck(page);
  await signUpToVault(page);

  // Batch two is stored in full but its answer is lost, and reading the vault fails too.
  let batches = 0;
  let offline = false;
  await page.route('**/items', async (route) => {
    const request = route.request();
    if (request.method() === 'GET') return offline ? route.abort('internetdisconnected') : route.fallback();
    if (request.method() !== 'POST') return route.fallback();
    batches++;
    if (batches === 2) {
      offline = true;
      await route.fetch();
      return route.abort('internetdisconnected');
    }
    return offline ? route.abort('internetdisconnected') : route.fallback();
  });
  await chooseFile(page, 'chrome-30.csv');
  await page.getByRole('button', { name: 'Import 30' }).click();
  await expect(page.getByRole('alert')).toContainText('could not be read to check how many');

  // Leave the screen and come back while still offline: no preview without a fresh read.
  await page.getByRole('button', { name: 'Back to vault' }).click();
  await chooseFile(page, 'chrome-30.csv');
  await expect(page.getByRole('alert')).toContainText('Could not read your vault to check for duplicates');
  await expect(page.getByTestId('import-count')).toHaveCount(0);

  // Reconnected: the preview reads the vault and finds all 20 saved entries.
  offline = false;
  await page.getByLabel('CSV file').setInputFiles(fixture('chrome-30.csv'));
  await expect(page.getByText('20 entries have the same link and username')).toBeVisible();
  await expect(page.getByTestId('import-count')).toHaveText('10');
  await page.getByRole('button', { name: 'Import 10' }).click();
  await expect(page.getByText('Imported 10 entries.')).toBeVisible();
  await page.getByRole('main').getByRole('button', { name: 'Back to vault' }).click();
  await expect(allCount(page)).toHaveText('30');
  const names = await page.locator('.row-title').allTextContents();
  expect(names.filter((n) => n.startsWith('Fake Bulk'))).toHaveLength(30);
  expect(new Set(names).size).toBe(names.length);
});
