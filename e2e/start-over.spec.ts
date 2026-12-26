import { expect, test, type Browser, type Page } from '@playwright/test';
import {
  confirmRecoveryWords, inboxNotices, logIn, master, readTotpKey, signUpToVault, stubBreachCheck, turnOnTwoStep,
} from './helpers';
import { codeTimes, currentCode, emailCode, openForgot } from './recovery-flow';
import { captureApiSession, fakeEntries, seedEntries, vaultKeyFor } from './seed';
import { accountLeftovers, tableName } from './table';

// TPASS-235 (TLP-042): master password and recovery key both lost. From 'Forgot master
// password', 'I don't have my recovery key' warns that every entry is deleted for good; the
// reset always waits (72 hours; dev RESET_WAIT=2m, offline 20 s) with alerts and a one-click
// cancel, also when the authenticator is at hand (Mohamed, 2026-12-20). Afterwards a new master password, authenticator and recovery key open an empty
// vault, and an email confirms it. Fake data only; offline and on dev (TLPASS_E2E_URL).

const offline = !process.env.TLPASS_E2E_URL;
/**
 * How late a reset timer may run past its completesAt. EventBridge Scheduler fires one-time
 * schedules late: 15 to 38 s on dev (4 parallel resets, 2026-12-26). cmd/local is on time.
 */
const TIMER_SLACK_MS = offline ? 5_000 : 60_000;
const NEW_MASTER = 'Purple-Lantern-Orbit-77';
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

/** Clicks the start-over button and returns when the reset is due (the API's completesAt). */
async function requestStartOver(page: Page) {
  const answer = page.waitForResponse((r) => r.url().endsWith('/recovery/start-over') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'Delete everything and start over' }).click();
  const { completesAt } = await (await answer).json();
  await expect(page.getByRole('heading', { name: 'Reset requested' })).toBeVisible({ timeout: 30_000 });
  return Date.parse(completesAt);
}

async function waitUntil(page: Page, time: number) {
  if (time > Date.now()) await page.waitForTimeout(time - Date.now());
}

const ready = async (page: Page, email: string) => (await inboxNotices(page, email)).some((n) => n.startsWith(READY));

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

test('the reset waits, with alerts, then the email code finishes it', { tag: '@waits' }, async ({ page, browser }) => {
  test.setTimeout(offline ? 360_000 : 720_000);
  await stubBreachCheck(page);
  const { email, key, userId } = await accountWithEntries(page);
  const at = codeTimes();

  // Story AC1-AC2: the choice and the permanent-deletion warning, with no authenticator
  // code to skip the wait.
  await toStartOver(page, email);
  await expect(page.locator('input[name=mfa-code]')).toHaveCount(0);
  await page.screenshot({ path: test.info().outputPath('start-over-warning.png') });
  const due = await requestStartOver(page);

  // Story AC4: the email has a cancel link and a signed-in session shows the reset; nothing
  // is deleted before the wait.
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(REQUESTED));
  expect((await inboxNotices(page, email)).find((n) => n.startsWith(REQUESTED))!.split(' ').pop()).toMatch(/\/reset\/cancel#/);
  const { context, other } = await otherBrowser(browser, page, email, key, await at());
  await expect(other.getByRole('region', { name: 'Account reset pending' })).toContainText('deleted for good');
  await expect(other.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('3');
  expect(await inboxNotices(page, email)).not.toContainEqual(expect.stringContaining(READY));

  // Not before the wait (5 s for the clocks)...
  await waitUntil(page, due - 5_000);
  expect(await ready(page, email)).toBe(false);
  // ...but after it: entries gone, sessions ended, and an email says to set the account up again.
  await expect.poll(() => ready(page, email), { timeout: due + TIMER_SLACK_MS - Date.now(), intervals: [3_000] }).toBe(true);
  checkTable(userId, email, 'after the wait');
  await context.close();

  // Story AC5: the email code alone now leads to the new master password and a fresh setup.
  await toStartOver(page, email);
  await page.getByRole('button', { name: 'Delete everything and start over' }).click();
  await setUpAgain(page, key);
});

test('a cancelled reset never runs and every entry stays', { tag: '@waits' }, async ({ page }) => {
  test.setTimeout(offline ? 240_000 : 480_000);
  await stubBreachCheck(page);
  const { email, key } = await accountWithEntries(page);
  const at = codeTimes();

  await toStartOver(page, email);
  const due = await requestStartOver(page);
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(REQUESTED));
  const link = (await inboxNotices(page, email)).find((n) => n.startsWith(REQUESTED))!.split(' ').pop()!;
  await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));
  await page.getByRole('button', { name: 'Cancel the reset' }).click();
  await expect(page.getByRole('heading', { name: 'Reset cancelled' })).toBeVisible({ timeout: 30_000 });

  // Past the timer and its slack nothing ran.
  await waitUntil(page, due + TIMER_SLACK_MS);
  expect(await ready(page, email)).toBe(false);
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
