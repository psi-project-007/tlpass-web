import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  confirmRecoveryWords, inboxNotices, logIn, master, readTotpKey, signUpToVault, stubBreachCheck, totpCode, turnOnTwoStep,
} from './helpers';
import { codeTimes, currentCode, emailCode, openForgot } from './recovery-flow';
import { captureApiSession, fakeEntries, seedEntries, vaultKeyFor } from './seed';
import { accountLeftovers, tableName } from './table';

// TPASS-235 (TLP-042): master password and recovery key both lost. From 'Forgot master
// password', 'I don't have my recovery key' warns that every entry is deleted for good; the
// email code and the authenticator code reset the account at once, and without the
// authenticator the reset waits (dev RESET_WAIT=2m, offline 20 s) with alerts and a one-click
// cancel. Afterwards a new master password, authenticator and recovery key open an empty
// vault, and an email confirms it. Fake data only; offline and on dev (TLPASS_E2E_URL).

const offline = !process.env.TLPASS_E2E_URL;
const PAST_WAIT_MS = offline ? 25_000 : 135_000;
const NEW_MASTER = 'Purple-Lantern-Orbit-77';
const DONE = 'Your TLPass account was reset';
const REQUESTED = 'A reset of your TLPass account that deletes every entry was requested';
const READY = 'Your TLPass account was reset: set it up again';

/** Signs up, adds three entries through the API and logs out. Returns the account and its user id. */
async function accountWithEntries(page: Page) {
  const account = await signUpToVault(page);
  const session = captureApiSession(page, account.email);
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();
  const api = await session;
  await seedEntries(api, await vaultKeyFor(api, account.email), fakeEntries(3));
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
  return { ...account, userId: api.userId };
}

/** From /recover: email code, then the start-over step with the box ticked. */
async function toStartOver(page: Page, email: string) {
  await openForgot(page);
  const code = await emailCode(page, email, await currentCode(page, email));
  await page.getByRole('button', { name: "I don't have my recovery key" }).click();
  await expect(page.getByRole('region', { name: 'Permanent deletion warning' })).toContainText('cannot be recovered');
  await page.getByRole('checkbox').check();
  await page.locator('input[name=email-code]').fill(code);
}

/** New master password, then a new authenticator and recovery key, ending in the empty vault. */
async function setUpAgain(page: Page, oldKey: string) {
  const next = page.locator('input[name=next]');
  await expect(next).toBeVisible({ timeout: 30_000 });
  await next.fill(NEW_MASTER);
  await page.locator('input[name=confirm]').fill(NEW_MASTER);
  await page.getByRole('button', { name: 'Set new master password' }).click();
  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible({ timeout: 30_000 });
  expect(await readTotpKey(page)).not.toBe(oldKey);
  const { words } = await turnOnTwoStep(page);
  await confirmRecoveryWords(page, words);
  await expect(page.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('0');
}

/** Story AC5: only the profile and the sign-in records are left on the dev table, no ITEM#. */
function checkTable(userId: string, email: string, label: string) {
  if (!tableName || !userId) return;
  const left = accountLeftovers(userId, email);
  expect(left.emailRecord, `${label}: the email still signs in`).toBe(true);
  // PROFILE plus SESSION/DEVICE records; three entries would add at least three.
  expect(left.userItems, `${label}: records under the user`).toBeLessThan(6);
}

test('email code and authenticator code start over at once: entries gone, new password, MFA and key', async ({ page }) => {
  test.setTimeout(offline ? 240_000 : 480_000);
  await stubBreachCheck(page);
  const { email, key, userId } = await accountWithEntries(page);
  const at = codeTimes();

  // Story AC1-AC2: the choice and the permanent-deletion warning.
  await toStartOver(page, email);
  await page.screenshot({ path: test.info().outputPath('start-over-warning.png') });

  // Story AC3: with the authenticator code the reset runs at once.
  await page.locator('input[name=mfa-code]').fill(totpCode(key, await at()));
  await page.getByRole('button', { name: 'Delete everything and start over' }).click();
  await expect(page.locator('input[name=next]')).toBeVisible({ timeout: 30_000 });
  checkTable(userId, email, 'after the reset');

  // Story AC5-AC6: a fresh setup, an empty vault and the confirmation email.
  await setUpAgain(page, key);
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(DONE));
});

test('without the authenticator the reset waits, with alerts, then the email code finishes it', async ({ page, browser }) => {
  test.setTimeout(offline ? 360_000 : 720_000);
  await stubBreachCheck(page);
  const { email, key, userId } = await accountWithEntries(page);
  const at = codeTimes();

  await toStartOver(page, email);
  await page.getByRole('button', { name: 'Delete everything and start over' }).click();
  await expect(page.getByRole('heading', { name: 'Reset requested' })).toBeVisible({ timeout: 30_000 });

  // Story AC4: the email has a cancel link and a signed-in session shows the reset; nothing
  // is deleted before the wait.
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(REQUESTED));
  expect((await inboxNotices(page, email)).find((n) => n.startsWith(REQUESTED))!.split(' ').pop()).toMatch(/\/reset\/cancel#/);
  const { context, other } = await otherBrowser(browser, page, email, key, await at());
  await expect(other.getByRole('region', { name: 'Account reset pending' })).toContainText('deleted for good');
  await expect(other.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('3');
  expect(await inboxNotices(page, email)).not.toContainEqual(expect.stringContaining(READY));

  // After the wait: entries gone, sessions ended, and an email says to set the account up again.
  await page.waitForTimeout(PAST_WAIT_MS);
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(READY));
  checkTable(userId, email, 'after the wait');
  await context.close();

  // Story AC5: the email code alone now leads to the new master password and a fresh setup.
  await toStartOver(page, email);
  await page.getByRole('button', { name: 'Delete everything and start over' }).click();
  await setUpAgain(page, key);
});

test('a cancelled reset never runs and every entry stays', async ({ page }) => {
  test.setTimeout(offline ? 240_000 : 480_000);
  await stubBreachCheck(page);
  const { email, key } = await accountWithEntries(page);
  const at = codeTimes();

  await toStartOver(page, email);
  await page.getByRole('button', { name: 'Delete everything and start over' }).click();
  await expect(page.getByRole('heading', { name: 'Reset requested' })).toBeVisible({ timeout: 30_000 });
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(REQUESTED));
  const link = (await inboxNotices(page, email)).find((n) => n.startsWith(REQUESTED))!.split(' ').pop()!;
  await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));
  await page.getByRole('button', { name: 'Cancel the reset' }).click();
  await expect(page.getByRole('heading', { name: 'Reset cancelled' })).toBeVisible({ timeout: 30_000 });

  await page.waitForTimeout(PAST_WAIT_MS);
  expect(await inboxNotices(page, email)).not.toContainEqual(expect.stringContaining(READY));
  await logIn(page, email, key, await at());
  await expect(page.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('3', { timeout: 30_000 });
});

/** A second browser signed in to the account. */
async function otherBrowser(browser: Browser, page: Page, email: string, key: string, at: number) {
  const accounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));
  const context = await browser.newContext();
  if (accounts) await context.addInitScript((v) => localStorage.setItem('tlpass-offline-accounts', v), accounts);
  const other = await context.newPage();
  await stubBreachCheck(other);
  await logIn(other, email, key, at);
  await expect(other.locator('.nav', { hasText: 'All entries' })).toBeVisible({ timeout: 30_000 });
  return { context, other };
}

// Codex (web #54): leaving the new-password step after an immediate start-over (Back to log in)
// releases the other tabs of this browser, which then stop waiting for a new sign-in.
test('leaving the new-password step releases the other tabs', async ({ context }) => {
  test.setTimeout(offline ? 180_000 : 420_000);
  const page = await context.newPage();
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page);
  const at = codeTimes();

  const other = await context.newPage();
  await stubBreachCheck(other);
  await toStartOver(other, email);
  await other.locator('input[name=mfa-code]').fill(totpCode(key, await at()));
  await other.getByRole('button', { name: 'Delete everything and start over' }).click();
  await expect(other.locator('input[name=next]')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('Your sign-in is being renewed in another tab…')).toBeVisible({ timeout: 10_000 });

  await other.getByRole('button', { name: 'Back to log in' }).click();
  await expect(page.getByText('Your sign-in is being renewed in another tab…')).toHaveCount(0, { timeout: 15_000 });
});
