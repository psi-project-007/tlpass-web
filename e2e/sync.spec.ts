import { expect, test, type Page } from '@playwright/test';
import { logIn, master, signUpToVault, stubBreachCheck } from './helpers';

// TPASS-214 (TLP-033): sync between two sessions of one account. Fake data only; runs offline
// and on dev (TLPASS_E2E_URL). It waits for the real 60-second poll, so it takes about 6 minutes.

/** Counts GET /items calls (full loads and polls) made by a page. */
function countItemReads(page: Page) {
  const counter = { reads: 0 };
  page.on('request', (r) => {
    if (r.method() === 'GET' && new URL(r.url()).pathname.endsWith('/items')) counter.reads++;
  });
  return counter;
}

/** Makes the page report itself hidden or visible, as switching tabs does. */
async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate((h) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

async function addEntry(page: Page, name: string) {
  await page.getByRole('button', { name: '+ Add entry' }).click();
  await page.locator('input[name=name]').fill(name);
  await page.locator('input[name=url]').fill('sync.example.test');
  await page.locator('input[name=password]').fill('Fake-Sync-Pass-1!');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Entry saved.')).toBeVisible();
}

const row = (page: Page, name: string) => page.locator('.row .row-title', { hasText: name });

test('changes reach a second session on refresh, within a minute while open, and never by polling while hidden or locked', async ({ page, browser }) => {
  test.setTimeout(480_000);
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page);

  const otherContext = await browser.newContext({ permissions: ['clipboard-read', 'clipboard-write'] });
  // The offline build keeps its fake accounts in localStorage; carry them to the second device.
  const offlineAccounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));
  if (offlineAccounts) await otherContext.addInitScript((value) => localStorage.setItem('tlpass-offline-accounts', value), offlineAccounts);
  const other = await otherContext.newPage();
  await stubBreachCheck(other);
  await logIn(other, email, key);
  await expect(other.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
  const reads = countItemReads(other);

  // AC1: saved in the first session, shown in the second after Refresh.
  await addEntry(page, 'Fake Sync Mail');
  await other.getByRole('button', { name: 'Refresh' }).click();
  await expect(row(other, 'Fake Sync Mail')).toBeVisible();

  // AC3: no polling while the tab is hidden, even across a full poll interval.
  await setHidden(other, true);
  const hiddenAt = reads.reads;
  await page.locator('.row', { hasText: 'Fake Sync Mail' }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.locator('input[name=name]').fill('Fake Sync Mail edited');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('entry-detail')).toContainText('Fake Sync Mail edited');
  await other.waitForTimeout(65_000);
  expect(reads.reads - hiddenAt, 'GET /items while hidden').toBe(0);

  // Visible again: it polls at once and shows the edit.
  await setHidden(other, false);
  await expect(row(other, 'Fake Sync Mail edited')).toBeVisible({ timeout: 10_000 });

  // AC2 and TLP-029 AC5: a move to Trash shows on the open, visible page within 70 seconds.
  const trashedAt = Date.now();
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await page.getByRole('alertdialog', { name: 'Move to Trash?' }).getByRole('button', { name: 'Move to Trash' }).click();
  await expect(row(other, 'Fake Sync Mail edited')).toHaveCount(0, { timeout: 70_000 });
  await other.getByRole('button', { name: /^Trash/ }).click();
  await expect(row(other, 'Fake Sync Mail edited')).toBeVisible();
  console.log(`TPASS-214 trash reached the other session after ${Math.round((Date.now() - trashedAt) / 1000)} s`);

  // AC3: no polling while locked.
  await other.getByRole('button', { name: 'Lock' }).click();
  await expect(other.getByRole('heading', { name: 'Vault locked' })).toBeVisible();
  const lockedAt = reads.reads;
  await other.waitForTimeout(65_000);
  expect(reads.reads - lockedAt, 'GET /items while locked').toBe(0);

  // Unlock loads the latest state: restored in the first session, back in the list in the second.
  await page.getByRole('button', { name: /^Trash/ }).click();
  await page.locator('.row', { hasText: 'Fake Sync Mail edited' }).click();
  await page.getByRole('button', { name: 'Restore' }).click();
  await other.locator('input[name=master]').fill(master);
  await other.getByRole('button', { name: 'Unlock' }).click();
  await other.getByRole('button', { name: /^All entries/ }).click();
  await expect(row(other, 'Fake Sync Mail edited')).toBeVisible({ timeout: 20_000 });

  // Delete for good in the first session: the entry leaves the second session's Trash at the
  // next poll, without a Refresh (web #40 review).
  await other.getByRole('button', { name: /^Trash/ }).click();
  await page.getByRole('button', { name: /^All entries/ }).click();
  await page.locator('.row', { hasText: 'Fake Sync Mail edited' }).click();
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await page.getByRole('alertdialog', { name: 'Move to Trash?' }).getByRole('button', { name: 'Move to Trash' }).click();
  await expect(row(other, 'Fake Sync Mail edited')).toBeVisible({ timeout: 70_000 });
  await page.getByRole('button', { name: /^Trash/ }).click();
  await page.locator('.row', { hasText: 'Fake Sync Mail edited' }).click();
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await page.getByRole('alertdialog', { name: 'Delete for good?' }).getByRole('button', { name: 'Delete for good' }).click();
  await expect(page.getByText('Entry deleted for good.')).toBeVisible();
  await expect(row(other, 'Fake Sync Mail edited')).toHaveCount(0, { timeout: 70_000 });
  await other.context().close();
});

// Mohamed (web #40, TPASS-51 AC2): this session still shows an entry in Trash, another device
// restores it, then Empty Trash here. The server keeps the restored entry, and the next poll
// shows it here again instead of leaving the list empty.
test('an entry restored elsewhere survives Empty Trash from a stale Trash view', async ({ page, browser }) => {
  test.setTimeout(180_000);
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page);
  await addEntry(page, 'Fake Restored Elsewhere');
  await page.locator('.row', { hasText: 'Fake Restored Elsewhere' }).click();
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await page.getByRole('alertdialog', { name: 'Move to Trash?' }).getByRole('button', { name: 'Move to Trash' }).click();
  await page.getByRole('button', { name: /^Trash/ }).click();
  await expect(row(page, 'Fake Restored Elsewhere')).toBeVisible();

  const otherContext = await browser.newContext();
  const offlineAccounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));
  if (offlineAccounts) await otherContext.addInitScript((value) => localStorage.setItem('tlpass-offline-accounts', value), offlineAccounts);
  const other = await otherContext.newPage();
  await stubBreachCheck(other);
  await logIn(other, email, key);
  await other.getByRole('button', { name: /^Trash/ }).click({ timeout: 30_000 });
  await other.locator('.row', { hasText: 'Fake Restored Elsewhere' }).click();
  await other.getByRole('button', { name: 'Restore', exact: true }).click();
  await other.getByRole('button', { name: /^All entries/ }).click();
  await expect(row(other, 'Fake Restored Elsewhere')).toBeVisible();

  // This page has not polled since: its Trash still lists the entry.
  await page.getByRole('button', { name: 'Empty Trash' }).click();
  await page.getByRole('alertdialog', { name: 'Empty Trash?' }).getByRole('button', { name: 'Empty Trash' }).click();
  await expect(page.getByText('Trash emptied.')).toBeVisible();
  // Becoming visible again polls at once.
  await setHidden(page, true);
  await setHidden(page, false);
  await page.getByRole('button', { name: /^All entries/ }).click();
  await expect(row(page, 'Fake Restored Elsewhere')).toBeVisible({ timeout: 15_000 });
  await other.getByRole('button', { name: 'Refresh' }).click();
  await expect(row(other, 'Fake Restored Elsewhere')).toBeVisible();
  await otherContext.close();
});
