import { expect, test, type Page } from '@playwright/test';
import { freshEmail, logIn, master, signUpToVault, stubBreachCheck } from './helpers';

// TPASS-178 (TLP-019): lock, unlock and logout across tabs of one browser; another browser
// is not affected. Fake data only.

const lockedHeading = (page: Page) => page.getByRole('heading', { name: 'Vault locked' });
const vaultHeading = (page: Page) => page.getByRole('heading', { name: 'Your vault is empty' });

const STEP_MS = 30_000;
const stepOf = (ms: number) => Math.floor(ms / STEP_MS);

/**
 * A time inside a 30-second code step that no sign-in of this test has used yet (a code is
 * accepted only once), taken as the current step or the next, with at least 8 seconds left in
 * the current one so the code is still valid when the form is sent. Waits for a new step when
 * both are taken. The chosen step is marked used.
 */
async function unusedCodeTime(page: Page, used: Set<number>): Promise<number> {
  for (;;) {
    const now = Date.now();
    const left = STEP_MS - (now % STEP_MS);
    if (left >= 8_000) {
      const step = [stepOf(now), stepOf(now) + 1].find((s) => !used.has(s));
      if (step !== undefined) {
        used.add(step);
        return step * STEP_MS + 1_000;
      }
    }
    await page.waitForTimeout(left + 250);
  }
}

test('three tabs lock, unlock and log out together; another browser stays unlocked', async ({ browser }) => {
  test.setTimeout(180_000);
  const context = await browser.newContext();
  const first = await context.newPage();
  await stubBreachCheck(first);
  const signUpFrom = Date.now();
  const account = await signUpToVault(first, freshEmail('tabs'));
  // Every step the sign-up's codes may have come from.
  const used = new Set<number>();
  for (let s = stepOf(signUpFrom); s <= stepOf(Date.now()); s++) used.add(s);
  const offlineAccounts = await first.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));

  // Two more tabs in the same browser, each signed in with a code of its own.
  const tabs = [first];
  for (let i = 0; i < 2; i++) {
    const page = await context.newPage();
    await stubBreachCheck(page);
    await logIn(page, account.email, account.key, await unusedCodeTime(page, used));
    await expect(vaultHeading(page)).toBeVisible({ timeout: 30_000 });
    tabs.push(page);
  }

  // Another browser (its own context) on the same account.
  const elsewhere = await browser.newContext();
  if (offlineAccounts) await elsewhere.addInitScript((v) => localStorage.setItem('tlpass-offline-accounts', v), offlineAccounts);
  const other = await elsewhere.newPage();
  await stubBreachCheck(other);
  await logIn(other, account.email, account.key, await unusedCodeTime(other, used));
  await expect(vaultHeading(other)).toBeVisible({ timeout: 30_000 });

  // AC1: lock in one tab; the others lock within 1 second.
  await tabs[1].getByRole('button', { name: 'Lock', exact: true }).click();
  for (const page of tabs) await expect(lockedHeading(page)).toBeVisible({ timeout: 1_000 });
  // AC4: the other browser is not affected.
  await expect(vaultHeading(other)).toBeVisible();

  // AC2: unlock in one tab; the others open without asking.
  await tabs[2].locator('input[name=master]').fill(master);
  await tabs[2].getByRole('button', { name: 'Unlock', exact: true }).click();
  for (const page of tabs) await expect(vaultHeading(page)).toBeVisible({ timeout: 5_000 });

  // AC3: log out in one tab; every tab shows login. The other browser stays.
  await tabs[0].getByRole('button', { name: 'Log out' }).click();
  for (const page of tabs) await expect(page).toHaveURL(/\/login$/, { timeout: 5_000 });
  await expect(vaultHeading(other)).toBeVisible();

  await elsewhere.close();
  await context.close();
});
