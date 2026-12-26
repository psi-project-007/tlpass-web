import { expect, test, type Browser, type Page } from '@playwright/test';
import { inboxNotices, logIn, master, readTotpKey, signUpToVault, stubBreachCheck, totpCode } from './helpers';
import { codeTimes, currentCode, emailAndKey, openForgot } from './recovery-flow';
import { captureApiSession, fakeEntries, seedEntries, vaultKeyFor } from './seed';

// TPASS-229 (TLP-039): master password and phone both lost. Email code and recovery key start a
// timed recovery (dev RESET_WAIT=2m, offline 20 s); during the wait the email and signed-in
// sessions are told and one click cancels it; after it, a new master password and a new
// authenticator, the old one refused, every entry unchanged. A cancelled request never
// completes. Fake data only; offline and on dev (TLPASS_E2E_URL).

const offline = !process.env.TLPASS_E2E_URL;
/** Past the reset wait, with room for the timer to run. */
/**
 * How late a reset timer may run past its completesAt. EventBridge Scheduler fires one-time
 * schedules late: 15 to 38 s on dev (4 parallel resets, 2026-12-26). cmd/local is on time.
 */
const TIMER_SLACK_MS = offline ? 5_000 : 60_000;
const NEW_MASTER = 'Purple-Lantern-Orbit-77';
const REQUESTED = 'A recovery of your TLPass account without its authenticator was requested';
const READY = 'You can finish the recovery of your TLPass account';

/** A second browser signed in to the account, with its API session for a direct check. */
async function otherBrowser(browser: Browser, page: Page, email: string, key: string, at: number) {
  const accounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));
  const context = await browser.newContext();
  if (accounts) await context.addInitScript((v) => localStorage.setItem('tlpass-offline-accounts', v), accounts);
  const other = await context.newPage();
  await stubBreachCheck(other);
  const session = captureApiSession(other, email);
  await logIn(other, email, key, at);
  await expect(other.locator('.nav', { hasText: 'All entries' })).toBeVisible({ timeout: 30_000 });
  return { context, other, api: await session };
}

/** From the authenticator step: asks for the timed recovery; returns when it is due (completesAt). */
async function requestWait(page: Page) {
  await expect(page.getByLabel('Code from your authenticator app')).toBeVisible({ timeout: 30_000 });
  const answer = page.waitForResponse((r) => r.url().endsWith('/recovery/request-wait') && r.request().method() === 'POST');
  await page.getByRole('button', { name: 'I lost my authenticator too' }).click();
  const { completesAt } = await (await answer).json();
  await expect(page.getByRole('heading', { name: 'Recovery requested' })).toBeVisible({ timeout: 30_000 });
  return Date.parse(completesAt);
}

async function waitUntil(page: Page, time: number) {
  if (time > Date.now()) await page.waitForTimeout(time - Date.now());
}

const ready = async (page: Page, email: string) => (await inboxNotices(page, email)).some((n) => n.startsWith(READY));

test('a lost phone too: the wait, alerts, a new password and authenticator, entries unchanged', { tag: '@waits' }, async ({ page, browser }) => {
  test.setTimeout(offline ? 360_000 : 720_000);
  await stubBreachCheck(page);
  const { email, key, words } = await signUpToVault(page);
  const at = codeTimes();

  // Three entries through the API.
  const session = captureApiSession(page, email);
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();
  const api = await session;
  const entries = fakeEntries(3);
  await seedEntries(api, await vaultKeyFor(api, email), entries);
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);

  // Story AC1: email code and recovery key start the request.
  await openForgot(page);
  await emailAndKey(page, email, words, await currentCode(page, email));
  const due = await requestWait(page);
  await page.screenshot({ path: test.info().outputPath('recovery-requested.png') });

  // Story AC2: the email has the cancel link, and a signed-in session shows the request.
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(REQUESTED));
  const link = (await inboxNotices(page, email)).find((n) => n.startsWith(REQUESTED))!.split(' ').pop()!;
  expect(link).toMatch(/\/reset\/cancel#/);
  const { context, other, api: otherApi } = await otherBrowser(browser, page, email, key, await at());
  await expect(other.getByRole('region', { name: 'Account recovery pending' })).toContainText('ready for recovery');

  // Story AC2: nothing completes early: no 'finish' email yet, and the signed-in session still
  // works. (A second email code needs a minute, longer than the offline wait; the cancel test
  // checks that the key alone still needs the authenticator.)
  expect(await inboxNotices(page, email)).not.toContainEqual(expect.stringContaining(READY));
  expect((await fetch(`${otherApi.base}/items`, { headers: otherApi.headers })).status, 'other session during the wait').toBe(200);

  // Not before the wait (5 s for the clocks)...
  await waitUntil(page, due - 5_000);
  expect(await ready(page, email)).toBe(false);
  // ...but after it: the old authenticator is off, other sessions ended, and an email says so.
  await expect.poll(() => ready(page, email), { timeout: due + TIMER_SLACK_MS - Date.now(), intervals: [3_000] }).toBe(true);
  expect((await fetch(`${otherApi.base}/items`, { headers: otherApi.headers })).status, 'other session after the wait').toBe(401);
  await context.close();

  // Story AC3: email code and key now lead straight to a new master password.
  await openForgot(page);
  await emailAndKey(page, email, words, await currentCode(page, email));
  const next = page.locator('input[name=next]');
  await expect(next).toBeVisible({ timeout: 30_000 });
  await next.fill(NEW_MASTER);
  await page.locator('input[name=confirm]').fill(NEW_MASTER);
  await page.getByRole('button', { name: 'Set new master password' }).click();

  // Then a new authenticator (TLP-003); story AC4: the old one's code is refused.
  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible({ timeout: 30_000 });
  const newKey = await readTotpKey(page);
  expect(newKey).not.toBe(key);
  await page.locator('input[name=code]').fill(totpCode(key, await at()));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 30_000 });
  await page.locator('input[name=code]').fill(totpCode(newKey, await at()));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();

  // A new recovery key (TLP-040), then story AC5: every entry opens unchanged.
  await expect(page.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
  const newWords = await page.locator('[data-testid=recovery-words] .word').allTextContents();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  for (const input of await page.locator('input[name^=word-]').all()) {
    const n = Number((await input.getAttribute('name'))!.split('-')[1]);
    await input.fill(newWords[n - 1]);
  }
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('3', { timeout: 30_000 });
  for (const e of entries) {
    await page.getByText(e.name, { exact: true }).click();
    await expect(page.getByText(e.username, { exact: true }).first()).toBeVisible();
  }
  await expect(page.getByRole('region', { name: 'Account recovery pending' })).toHaveCount(0);
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining('Your TLPass account was recovered'));
});

test('a cancelled request never completes and the account stays as it was', { tag: '@waits' }, async ({ page }) => {
  test.setTimeout(offline ? 240_000 : 480_000);
  await stubBreachCheck(page);
  const { email, key, words } = await signUpToVault(page);
  const at = codeTimes();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);

  await openForgot(page);
  await emailAndKey(page, email, words, await currentCode(page, email));
  const due = await requestWait(page);
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(REQUESTED));
  const link = (await inboxNotices(page, email)).find((n) => n.startsWith(REQUESTED))!.split(' ').pop()!;
  await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));
  await page.getByRole('button', { name: 'Cancel the reset' }).click();
  await expect(page.getByRole('heading', { name: 'Reset cancelled' })).toBeVisible({ timeout: 30_000 });

  // Story AC6: past the timer and its slack nothing changed: the key still needs the
  // authenticator, and the old password and authenticator still log in.
  await waitUntil(page, due + TIMER_SLACK_MS);
  expect(await ready(page, email)).toBe(false);
  await openForgot(page);
  await emailAndKey(page, email, words, await currentCode(page, email));
  await expect(page.getByLabel('Code from your authenticator app')).toBeVisible({ timeout: 30_000 });
  await logIn(page, email, key, await at());
  await expect(page.locator('.nav', { hasText: 'All entries' })).toBeVisible({ timeout: 30_000 });
});
