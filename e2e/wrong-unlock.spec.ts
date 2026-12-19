import { expect, test, type Page } from '@playwright/test';
import { freshEmail, inboxNotices, logIn, master, signUpToVault, stubBreachCheck } from './helpers';

// TPASS-176 (TLP-018): 5 wrong master passwords in a row on the unlock screen log out completely.
// The count is kept on the server, so a reload between attempts does not reset it. Fake data
// only; runs offline and on dev (TLPASS_E2E_URL). The logout email to the fake .test address
// lands in the test inbox (GET /test-inbox notifications), which the test reads (AC4).

const lockedHeading = (page: Page) => page.getByRole('heading', { name: 'Vault locked' });

async function lock(page: Page) {
  await page.getByRole('button', { name: 'Lock', exact: true }).click();
  await expect(lockedHeading(page)).toBeVisible();
}

async function wrongUnlock(page: Page, n: number, message: RegExp | string) {
  await page.locator('input[name=master]').fill(`Wrong-Fake-Password-${n}`);
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  if (message) await expect(page.getByText(message)).toBeVisible({ timeout: 20_000 });
}

test('five wrong unlocks log out completely, and a reload between them does not reset the count', async ({ page }) => {
  test.setTimeout(180_000);
  await stubBreachCheck(page);
  const account = await signUpToVault(page, freshEmail('wrong-unlock'));
  const notice = 'TLPass logged you out after wrong master passwords';
  await lock(page);
  await wrongUnlock(page, 1, 'Wrong master password. 4 attempts left.');
  await wrongUnlock(page, 2, 'Wrong master password. 3 attempts left.');

  // AC2: a reload keeps the count. On dev the page signs in again from the refresh token and
  // shows /unlock. The offline fake login keeps no token, so there it logs in again: a new
  // sign-in, but the server keeps the count per account (only a right password on the unlock
  // screen resets it), so it carries over the same way.
  await page.reload();
  const loginHeading = page.getByRole('heading', { name: 'Log in' });
  await expect(lockedHeading(page).or(loginHeading)).toBeVisible({ timeout: 30_000 });
  if (await loginHeading.isVisible()) {
    await logIn(page, account.email, account.key, Date.now() + 30_000);
    await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
    await lock(page);
  }
  await expect(lockedHeading(page)).toBeVisible({ timeout: 30_000 });
  await wrongUnlock(page, 3, 'Wrong master password. 2 attempts left.');
  await wrongUnlock(page, 4, 'Wrong master password. 1 attempt left.');
  expect(await inboxNotices(page, account.email)).toEqual([]);

  // AC1: the 5th ends at the login page, with the reason.
  await wrongUnlock(page, 5, '');
  await expect(page).toHaveURL(/\/login\?reason=wrong-unlock$/, { timeout: 20_000 });
  await expect(page.getByText('Too many wrong master passwords.')).toBeVisible();

  // AC4: one notice reached the account's (fake) inbox, and none before the 5th.
  await expect.poll(() => inboxNotices(page, account.email), { timeout: 20_000 }).toEqual([notice]);

  // AC3: a full login is needed: master password, then the authenticator code. A reload does
  // not bring back the unlock screen.
  await page.goto('/vault');
  await expect(page).toHaveURL(/\/login$/, { timeout: 20_000 });
  await page.getByLabel('Email').fill(account.email);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('input[name=code]')).toBeVisible({ timeout: 30_000 });
});

test('a right unlock before the 5th resets the count: 4 wrong, 1 right, 4 wrong stays signed in', async ({ page }) => {
  test.setTimeout(180_000);
  await stubBreachCheck(page);
  const account = await signUpToVault(page, freshEmail('wrong-unlock-reset'));
  await lock(page);
  for (let i = 1; i <= 4; i++) await wrongUnlock(page, i, `Wrong master password. ${5 - i} ${i === 4 ? 'attempt' : 'attempts'} left.`);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 20_000 });

  await lock(page);
  for (let i = 1; i <= 4; i++) await wrongUnlock(page, i, `Wrong master password. ${5 - i} ${i === 4 ? 'attempt' : 'attempts'} left.`);
  await expect(page).toHaveURL(/\/unlock$/);
  await expect(lockedHeading(page)).toBeVisible();
  expect(await inboxNotices(page, account.email)).toEqual([]);
});
