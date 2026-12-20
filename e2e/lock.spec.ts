import { expect, test, type Page } from '@playwright/test';
import { heapSnapshot, master, signUpToVault, stubBreachCheck } from './helpers';

// TLP-014 manual lock (TPASS-165). Runs against the offline build in CI and against dev with
// TLPASS_E2E_URL. Seeds two entries with values that appear nowhere else, then locks.

const tag = Math.random().toString(36).slice(2, 10);
const seeded = [
  { name: `Lock-bank-${tag}`, url: `https://lock-bank-${tag}.example.test/login`, username: `lock.user.${tag}`, password: `Lock-Pass-${tag}-A1`, notes: `lock note ${tag}` },
  { name: `Lock-mail-${tag}`, url: `https://lock-mail-${tag}.example.test/inbox`, username: `mail.user.${tag}`, password: `Mail-Pass-${tag}-B2`, notes: `mail note ${tag}` },
];
const values = seeded.flatMap((e) => Object.values(e));

test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await stubBreachCheck(page);
  await signUpToVault(page);
  for (const entry of seeded) {
    await page.getByRole('button', { name: '+ Add entry' }).click();
    for (const [field, value] of Object.entries(entry)) await page.locator(`[name=${field}]`).fill(value);
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.locator('.row', { hasText: entry.name })).toBeVisible();
  }
});

test.afterAll(async () => {
  await page.close();
});

const lockButton = () => page.getByRole('button', { name: 'Lock', exact: true });

test('the lock button is on the list, the entry view and the edit form', async () => {
  await expect(lockButton()).toBeVisible();
  await page.locator('.row', { hasText: seeded[0].name }).click();
  await page.getByRole('button', { name: 'Reveal' }).click();
  await expect(page.getByTestId('entry-password')).toHaveText(seeded[0].password);
  await expect(lockButton()).toBeVisible();
  await page.getByRole('button', { name: 'Edit' }).click();
  await expect(page.locator('input[name=name]')).toHaveValue(seeded[0].name);
  await expect(lockButton()).toBeVisible();
});

test('locking from the open edit form leaves no entry value on screen or in memory', async () => {
  // The values are in the page before locking, so the checks below mean something.
  // Searching parses every row's link (TPASS-191); those parsed links must go with the entries.
  await page.getByRole('button', { name: 'Cancel' }).click();
  await page.getByLabel('Search').fill('lock');
  await page.getByLabel('Search').fill('');
  await page.locator('.row', { hasText: seeded[0].name }).click();
  // Codex (web #32): a copied password's 30-second clipboard clear must not keep the password
  // after the lock, also while its clipboard read is still on its way (held here).
  await page.getByTestId('entry-detail').getByRole('button', { name: 'Copy password' }).click();
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe(seeded[0].password);
  await page.evaluate(() => {
    const w = window as unknown as { realRead: () => Promise<string>; releaseRead?: () => void };
    w.realRead = navigator.clipboard.readText.bind(navigator.clipboard);
    navigator.clipboard.readText = () => new Promise((resolve) => (w.releaseRead = () => void w.realRead().then(resolve)));
  });
  await page.getByRole('button', { name: 'Edit' }).click();
  const before = await heapSnapshot(page);
  expect(before).toContain(seeded[1].name);
  expect(before).toContain(seeded[1].url);
  await lockButton().click();
  await expect(page.getByRole('heading', { name: 'Vault locked' })).toBeVisible();
  await expect(page).toHaveURL(/\/unlock$/);

  const text = await page.locator('body').innerText();
  const html = await page.content();
  for (const value of values) {
    expect(text).not.toContain(value);
    expect(html).not.toContain(value);
  }
  const heap = await heapSnapshot(page);
  expect(values.filter((value) => heap.includes(value))).toEqual([]);

  // The lock's own clipboard check was in flight; once it reads back, the password is cleared.
  expect(await page.evaluate(() => typeof (window as unknown as { releaseRead?: () => void }).releaseRead)).toBe('function');
  await page.evaluate(() => {
    const w = window as unknown as { realRead: () => Promise<string>; releaseRead: () => void };
    w.releaseRead();
    navigator.clipboard.readText = w.realRead;
  });
  await expect.poll(() => page.evaluate(() => navigator.clipboard.readText())).toBe('');
});

test('Back after locking stays on the unlock screen', async () => {
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Vault locked' })).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain(seeded[0].name);
});

test('I stay logged in and unlock with the master password only', async () => {
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  for (const entry of seeded) await expect(page.locator('.row', { hasText: entry.name })).toBeVisible();
  await expect(page.locator('input[name=code]')).toHaveCount(0);
});

test('Ctrl+Shift+L locks too', async () => {
  await page.keyboard.press('Control+Shift+L');
  await expect(page.getByRole('heading', { name: 'Vault locked' })).toBeVisible();
  expect(await page.locator('body').innerText()).not.toContain(seeded[0].name);
});
