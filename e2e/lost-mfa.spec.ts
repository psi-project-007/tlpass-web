import { expect, test, type Browser, type Page } from '@playwright/test';
import { freshEmail, inboxNotices, logIn, master, readTotpKey, signUpToVault, stubBreachCheck, totpCode } from './helpers';
import { captureApiSession } from './seed';
import { SYNC_INTERVAL_MS } from '../src/vault/sync';

// TPASS-152 (TLP-008): a lost authenticator. With the recovery key, two-step login is reset at
// once; without it, a reset waits (dev RESET_WAIT=2m, offline 20 s) and can be cancelled from
// the email link or from any signed-in device. Old codes stop working, other sessions end and
// an email says so. Fake data only; runs offline and on dev (TLPASS_E2E_URL).

const offline = !process.env.TLPASS_E2E_URL;
/**
 * How late a reset timer may run past its completesAt. EventBridge Scheduler fires one-time
 * schedules late: 15 to 38 s on dev (4 parallel resets, 2026-12-26). cmd/local is on time.
 */
const TIMER_SLACK_MS = offline ? 5_000 : 60_000;
const RESET_DONE = 'two-step login was reset';
const LOGIN_FAILED = 'Email, password or code is incorrect.';
const REFUSED = 'Email, master password or recovery key is not right.';
/** A valid 12-word key that is not this account's (a published BIP-39 test vector). */
const OTHER_KEY = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');

/** Signs up to the empty vault and returns the TOTP key and the 12 recovery words. */
async function signUpWithWords(page: Page, tag: string) {
  return signUpToVault(page, freshEmail(tag));
}

/**
 * TOTP times in 30-second steps no earlier code used (Cognito refuses a code used twice): this
 * step or the next, never the last one, which can fall out of the accepted window mid-login.
 */
function codeTimes() {
  const used = new Set<number>([Math.floor(Date.now() / 30_000)]);
  return async (): Promise<number> => {
    for (;;) {
      const now = Math.floor(Date.now() / 30_000);
      const free = [now, now + 1].find((s) => !used.has(s));
      if (free !== undefined) {
        used.add(free);
        return free * 30_000 + 15_000;
      }
      await new Promise((r) => setTimeout(r, (now + 1) * 30_000 - Date.now() + 500));
    }
  };
}

/** A second browser signed in to the account, with its API session for a direct check. */
async function otherBrowser(browser: Browser, page: Page, email: string, key: string, at: number) {
  const accounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));
  const context = await browser.newContext();
  if (accounts) await context.addInitScript((v) => localStorage.setItem('tlpass-offline-accounts', v), accounts);
  const other = await context.newPage();
  await stubBreachCheck(other);
  const session = captureApiSession(other, email);
  await logIn(other, email, key, at);
  await expect(other.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
  return { context, other, api: await session };
}

async function openLostMfa(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Lost my authenticator' }).click();
  await expect(page).toHaveURL(/\/lost-mfa$/);
}

async function fillLostMfa(page: Page, email: string, words: string[] | null, password = master) {
  if (words) await page.getByRole('radio', { name: /I have my recovery key/ }).check();
  else await page.getByRole('radio', { name: /reset after 72 hours/ }).check();
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(password);
  if (words) {
    for (let i = 0; i < 12; i++) await page.getByRole('textbox', { name: `Word ${i + 1}`, exact: true }).fill(words[i]);
    await page.getByRole('textbox', { name: 'Word 12', exact: true }).blur();
  }
  await page.getByRole('button', { name: words ? 'Reset two-step login' : 'Request a reset' }).click();
}

/** Requests a reset without the key and returns when it is due (the API's completesAt). */
async function requestTimedReset(page: Page, email: string) {
  const answer = page.waitForResponse((r) => r.url().endsWith('/mfa/reset') && r.request().method() === 'POST');
  await fillLostMfa(page, email, null);
  const { completesAt } = await (await answer).json();
  await expect(page.getByRole('heading', { name: 'Reset requested' })).toBeVisible({ timeout: 30_000 });
  return Date.parse(completesAt);
}

async function waitUntil(page: Page, time: number) {
  if (time > Date.now()) await page.waitForTimeout(time - Date.now());
}

const resetDone = async (page: Page, email: string) => (await inboxNotices(page, email)).some((n) => n.includes(RESET_DONE));

/** Changes auto-lock in Settings and goes back to the vault, with no reload. */
async function saveAutoLock(page: Page, minutes: string) {
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('combobox', { name: /Lock after inactivity/ }).selectOption(minutes);
  await expect(page.getByRole('status')).toContainText('Saved.', { timeout: 30_000 });
  await page.getByRole('button', { name: 'Back to vault' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible();
}

/** Logs in with a code from key and expects the given result. */
async function tryLogin(page: Page, email: string, key: string, at: number) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  const code = page.locator('input[name=code]');
  await expect(code).toBeVisible({ timeout: 30_000 });
  const setup = await page.getByRole('heading', { name: 'Set up two-step login' }).isVisible();
  if (setup) return 'setup';
  await code.fill(totpCode(key, at));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' }).or(page.getByText(LOGIN_FAILED))).toBeVisible({ timeout: 30_000 });
  return (await page.getByText(LOGIN_FAILED).isVisible()) ? 'refused' : 'vault';
}

test('with the recovery key: wrong details change nothing, the right key resets at once, old codes fail', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await stubBreachCheck(page);
  const { email, key, words } = await signUpWithWords(page, 'lost-key');
  const at = codeTimes();
  const { context, api } = await otherBrowser(browser, page, email, key, await at());
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });

  // Story AC6: a wrong password or a wrong key reveal nothing and change nothing.
  await openLostMfa(page);
  await fillLostMfa(page, email, words, 'Not-The-Master-Password-9');
  await expect(page.getByText(REFUSED)).toBeVisible({ timeout: 30_000 });
  await fillLostMfa(page, email, OTHER_KEY);
  await expect(page.getByText(REFUSED)).toBeVisible({ timeout: 30_000 });
  await fillLostMfa(page, 'nobody-' + email, words);
  await expect(page.getByText(REFUSED)).toBeVisible({ timeout: 30_000 });
  expect((await fetch(`${api.base}/items`, { headers: api.headers })).status, 'other session after refusals').toBe(200);
  expect(await inboxNotices(page, email)).not.toContainEqual(expect.stringContaining('two-step login was reset'));

  // Story AC1: email, password and the recovery key lead straight to a new authenticator.
  await fillLostMfa(page, email, words);
  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible({ timeout: 30_000 });
  const newKey = await readTotpKey(page);
  expect(newKey).not.toBe(key);
  // Story AC4: the old authenticator's code is refused.
  await page.locator('input[name=code]').fill(totpCode(key, await at()));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByRole('alert')).toBeVisible({ timeout: 30_000 });
  await page.locator('input[name=code]').fill(totpCode(newKey, await at()));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });

  // Every other session ended (TPASS-148), and the email arrived (story AC5).
  expect((await fetch(`${api.base}/items`, { headers: api.headers })).status, 'other session after the reset').toBe(401);
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining('two-step login was reset'));

  // Story AC4: at the next login the old code is refused and the new one works.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  expect(await tryLogin(page, email, key, await at())).toBe('refused');
  expect(await tryLogin(page, email, newKey, await at())).toBe('vault');
  await context.close();
});

test('without the key: a cancelled reset never completes, the banner cancels too, and a reset left alone completes', { tag: '@waits' }, async ({ page, browser }) => {
  // Two sync polls (up to a minute each) for the banner on an open vault come on top of the waits.
  test.setTimeout(offline ? 420_000 : 780_000);
  await stubBreachCheck(page);
  const { email, key } = await signUpWithWords(page, 'lost-wait');
  const at = codeTimes();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });

  // Story AC2: the request waits, and AC3: the email has a one-click cancel.
  await openLostMfa(page);
  const due = await requestTimedReset(page, email);
  const requested = 'A reset of your TLPass two-step login was requested';
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(requested));
  const link = (await inboxNotices(page, email)).find((n) => n.startsWith(requested))!.split(' ').pop()!;
  expect(link).toMatch(/\/reset\/cancel#/);
  await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));
  await page.getByRole('button', { name: 'Cancel the reset' }).click();
  await expect(page.getByRole('heading', { name: 'Reset cancelled' })).toBeVisible({ timeout: 30_000 });
  // A used link does nothing more.
  await page.goto('about:blank');
  await page.goto(link.replace(/^https?:\/\/[^/]+/, ''));
  await page.getByRole('button', { name: 'Cancel the reset' }).click();
  await expect(page.getByRole('heading', { name: 'Link not valid' })).toBeVisible({ timeout: 30_000 });

  // TPASS-152 AC2: past the wait and the timer's slack, the cancelled reset has not completed:
  // no reset email, and the old code works.
  await waitUntil(page, due + TIMER_SLACK_MS);
  expect(await resetDone(page, email)).toBe(false);
  expect(await tryLogin(page, email, key, await at())).toBe('vault');

  // Story AC3: a device that is already signed in and unlocked before the request shows the
  // banner with the completion time at its next sync poll, with no reload, unlock or login; a
  // cancel elsewhere clears it the same way, and the banner itself cancels.
  const { context, other } = await otherBrowser(browser, page, email, key, await at());
  const banner = other.getByRole('region', { name: 'Two-step login reset pending' });
  // On dev the 60-second poll comes well inside the 2-minute wait. Offline the reset completes
  // after 20 s, so there the tab is brought back into view, which polls at once.
  const nextPoll = async () => {
    if (offline) await other.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    return { timeout: offline ? 15_000 : SYNC_INTERVAL_MS + 15_000 };
  };
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await openLostMfa(page);
  const dueBanner = await requestTimedReset(page, email);
  const when = await other.evaluate(
    (iso) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }),
    new Date(dueBanner).toISOString(),
  );
  await expect(banner).toContainText(`will be reset on ${when}`, await nextPoll());
  // A settings change right after (before the next poll) keeps the banner.
  await saveAutoLock(other, '30');
  await expect(banner).toContainText(`will be reset on ${when}`);
  await expect.poll(async () => (await inboxNotices(page, email)).filter((n) => n.startsWith(requested)).length, { timeout: 30_000 }).toBe(2);
  const secondLink = (await inboxNotices(page, email)).filter((n) => n.startsWith(requested)).pop()!.split(' ').pop()!;
  await page.goto(secondLink.replace(/^https?:\/\/[^/]+/, ''));
  await page.getByRole('button', { name: 'Cancel the reset' }).click();
  await expect(page.getByRole('heading', { name: 'Reset cancelled' })).toBeVisible({ timeout: 30_000 });
  await expect(banner).toBeHidden(await nextPoll());
  // ...and a settings change right after does not bring it back.
  await saveAutoLock(other, '15');
  await expect(banner).toBeHidden();
  await openLostMfa(page);
  await requestTimedReset(page, email);
  // Coming back to the tab polls at once.
  await other.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(banner).toContainText('will be reset on', { timeout: 30_000 });
  await banner.getByRole('button', { name: 'Cancel the reset' }).click();
  await expect(banner).toBeHidden({ timeout: 30_000 });
  await expect(other.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible();
  await context.close();

  // Story AC2: a reset left alone completes after the wait; the old code no longer logs in.
  await openLostMfa(page);
  const dueLast = await requestTimedReset(page, email);
  // Not before the wait (5 s for the clocks)...
  await waitUntil(page, dueLast - 5_000);
  expect(await resetDone(page, email)).toBe(false);
  // ...but after it: the 'MFA was reset' email (story AC5) is sent just before the device is
  // deleted, then the old code no longer logs in.
  await expect.poll(() => resetDone(page, email), { timeout: dueLast + TIMER_SLACK_MS - Date.now(), intervals: [3_000] }).toBe(true);
  expect(await tryLogin(page, email, key, await at())).toBe('setup');
});
