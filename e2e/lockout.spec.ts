import { expect, test, type Page } from '@playwright/test';
import { apiBase, freshEmail, logIn, master, signUpToVault, stubBreachCheck, totpCode } from './helpers';
import { backdateLoginLock, tableName } from './table';

// TLP-005 login lockout (TPASS-141). Offline, cmd/local runs the real authentication
// triggers; on dev (TLPASS_E2E_URL) Cognito does. The human check always uses Cloudflare's
// always-pass test site key, never a real challenge. Offline the browser cannot reach
// Cloudflare, so its script is replaced by a stand-in that behaves like the test key.

const dev = !!process.env.TLPASS_E2E_URL;
const HUMAN_CHECK = 'Too many login attempts. Complete the human check, then try again. During a lock this takes up to 15 minutes.';
const LOGIN_FAILED = 'Email, password or code is incorrect.';
const LOCK_SUBJECT = 'Your TLPass account is locked for 15 minutes';
// The token Turnstile's test site keys hand out.
const TEST_TOKEN = 'XXXX.DUMMY.TOKEN.XXXX';

/** Offline only: Cloudflare's script, as the always-pass test site key behaves. */
async function stubTurnstile(page: Page) {
  if (dev) return;
  await page.route('https://challenges.cloudflare.com/turnstile/v0/api.js*', (route) =>
    route.fulfill({
      contentType: 'text/javascript',
      body: `window.turnstile = {
        render(el, o) {
          if (o.sitekey !== '1x00000000000000000000AA') throw new Error('not a test site key');
          el.textContent = 'Testing only. Success!';
          setTimeout(() => o.callback(${JSON.stringify(TEST_TOKEN)}), 50);
          return 'w' + Math.random();
        },
        remove() {},
      };`,
    }),
  );
}

/** Waits for the human check on screen to hand out its token. */
async function checkPassed(page: Page) {
  await expect(page.locator('[data-testid=human-check][data-passed=true]')).toBeVisible({ timeout: 30_000 });
}

async function attempt(page: Page, email: string, password: string) {
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
}

async function wrong(page: Page, email: string) {
  await attempt(page, email, master + 'x');
  await expect(page.getByRole('alert')).toHaveText(LOGIN_FAILED, { timeout: 30_000 });
}

/** The lock notices in the test inbox for a .test address. */
async function lockNotices(page: Page, email: string): Promise<string[]> {
  const res = await page.request.get(`${apiBase}/test-inbox?email=${encodeURIComponent(email)}`);
  if (res.status() === 404) return [];
  const body = (await res.json()) as { notifications?: string[] };
  return (body.notifications ?? []).filter((n) => n === LOCK_SUBJECT);
}

/** Ends the running lock: on dev by backdating lockedUntil, offline through cmd/local. */
async function endLock(page: Page, email: string) {
  if (dev) {
    test.skip(!tableName, 'backdating the lock on dev needs TLPASS_E2E_TABLE and AWS credentials');
    backdateLoginLock(email);
    return;
  }
  const res = await page.request.post(`${apiBase}/local/end-login-lock`, { data: { email } });
  expect(res.status()).toBe(204);
}

async function newAccount(page: Page, tag: string) {
  await stubBreachCheck(page);
  await stubTurnstile(page);
  const account = await signUpToVault(page, freshEmail(tag));
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  return account;
}

test.describe.configure({ mode: 'serial' });

test('5 failures lock the account: the right password is refused, one email, and a human check appears', async ({ page }) => {
  test.setTimeout(240_000);
  const { email, key } = await newAccount(page, 'lockout');
  for (let i = 0; i < 5; i++) await wrong(page, email);

  // AC1: the right password is refused during the lock. AC3: the human check appears.
  await attempt(page, email, master);
  await expect(page.getByRole('alert')).toHaveText(HUMAN_CHECK, { timeout: 30_000 });
  await expect(page.getByTestId('human-check')).toBeVisible();
  await expect(page.locator('input[name=code]')).toHaveCount(0);

  // Still locked: the check passes, but the attempt is refused all the same.
  await checkPassed(page);
  await attempt(page, email, master);
  await expect(page.getByRole('alert')).toHaveText(HUMAN_CHECK, { timeout: 30_000 });
  await expect(page.locator('input[name=code]')).toHaveCount(0);

  // AC2: exactly one lock email.
  await expect(async () => expect(await lockNotices(page, email)).toEqual([LOCK_SUBJECT])).toPass({ timeout: 20_000 });

  // AC4: the lock ends by itself (backdated here); after the check the right password works.
  await endLock(page, email);
  await checkPassed(page);
  await attempt(page, email, master);
  await page.locator('input[name=code]').fill(totpCode(key, Date.now() + 30_000));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('button', { name: 'Lock' })).toBeVisible({ timeout: 60_000 });
  expect(await lockNotices(page, email)).toEqual([LOCK_SUBJECT]);
});

test('without a token the attempt after a lock is refused before the password is checked', async ({ page }) => {
  test.setTimeout(240_000);
  const { email } = await newAccount(page, 'notoken');
  for (let i = 0; i < 5; i++) await wrong(page, email);
  await attempt(page, email, master);
  await expect(page.getByRole('alert')).toHaveText(HUMAN_CHECK, { timeout: 30_000 });
  await endLock(page, email);
  // A new page has no check on screen, so its first attempt carries no token.
  await page.goto('/login');
  await attempt(page, email, master);
  await expect(page.getByRole('alert')).toHaveText(HUMAN_CHECK, { timeout: 30_000 });
  await expect(page.getByTestId('human-check')).toBeVisible();
});

test('AC5: a successful login resets the count (4 wrong, 1 right, 4 wrong does not lock)', async ({ page }) => {
  test.setTimeout(240_000);
  const { email, key } = await newAccount(page, 'reset');
  for (let i = 0; i < 4; i++) await wrong(page, email);
  const firstCodeAt = Date.now() + 30_000;
  await logIn(page, email, key, firstCodeAt);
  await expect(page.getByRole('button', { name: 'Lock' })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  for (let i = 0; i < 4; i++) await wrong(page, email);
  // The 5th attempt since the success is the right one: it starts a lock before the password
  // is checked, and its success ends it, so no check comes after it (api #20, lock early and
  // undo on success).
  // A code is used only once: wait until the next 30-second step is the current one's neighbour.
  const wait = firstCodeAt - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  await logIn(page, email, key, Date.now() + 30_000);
  await expect(page.getByRole('button', { name: 'Lock' })).toBeVisible({ timeout: 60_000 });
  await expect(page.getByTestId('human-check')).toHaveCount(0);
  // Each right 5th attempt sent the lock email before its password was checked (the email says
  // to ignore it if that attempt worked): one after the first 4 wrong, one after the next 4.
  expect(await lockNotices(page, email)).toEqual([LOCK_SUBJECT, LOCK_SUBJECT]);
  // Unlocked: 4 more wrong attempts still do not lock.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  for (let i = 0; i < 4; i++) await wrong(page, email);
  await expect(page.getByTestId('human-check')).toHaveCount(0);
});
