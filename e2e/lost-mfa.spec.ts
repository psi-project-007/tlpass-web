import { expect, test, type Browser, type Page } from '@playwright/test';
import { freshEmail, inboxNotices, logIn, master, readTotpKey, signUpToMfaSetup, stubBreachCheck, totpCode } from './helpers';
import { captureApiSession } from './seed';

// TPASS-152 (TLP-008): a lost authenticator. With the recovery key, two-step login is reset at
// once; without it, a reset waits (dev RESET_WAIT=2m, offline 20 s) and can be cancelled from
// the email link or from any signed-in device. Old codes stop working, other sessions end and
// an email says so. Fake data only; runs offline and on dev (TLPASS_E2E_URL).

const offline = !process.env.TLPASS_E2E_URL;
/** Past the reset wait, with room for the timer to run. */
const PAST_WAIT_MS = offline ? 25_000 : 135_000;
const LOGIN_FAILED = 'Email, password or code is incorrect.';
const REFUSED = 'Email, master password or recovery key is not right.';
/** A valid 12-word key that is not this account's (a published BIP-39 test vector). */
const OTHER_KEY = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');

/** Signs up to the empty vault and returns the TOTP key and the 12 recovery words. */
async function signUpWithWords(page: Page, tag: string) {
  const email = await signUpToMfaSetup(page, freshEmail(tag));
  const key = await readTotpKey(page);
  await page.locator('input[name=code]').fill(totpCode(key));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
  const words = await page.locator('[data-testid=recovery-words] .word').allTextContents();
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  for (const input of await page.locator('input[name^=word-]').all()) {
    const n = Number((await input.getAttribute('name'))!.split('-')[1]);
    await input.fill(words[n - 1]);
  }
  await page.getByRole('button', { name: 'Open my vault' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
  return { email, key, words };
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

test('without the key: a cancelled reset never completes, the banner cancels too, and a reset left alone completes', async ({ page, browser }) => {
  test.setTimeout(offline ? 240_000 : 600_000);
  await stubBreachCheck(page);
  const { email, key } = await signUpWithWords(page, 'lost-wait');
  const at = codeTimes();
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });

  // Story AC2: the request waits, and AC3: the email has a one-click cancel.
  await openLostMfa(page);
  await fillLostMfa(page, email, null);
  await expect(page.getByRole('heading', { name: 'Reset requested' })).toBeVisible({ timeout: 30_000 });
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

  // TPASS-152 AC2: past the wait, the cancelled reset has not completed: the old code works.
  await page.waitForTimeout(PAST_WAIT_MS);
  expect(await tryLogin(page, email, key, await at())).toBe('vault');

  // Story AC3: a signed-in device shows the banner with the time, and cancels from it.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await openLostMfa(page);
  await fillLostMfa(page, email, null);
  await expect(page.getByRole('heading', { name: 'Reset requested' })).toBeVisible({ timeout: 30_000 });
  const { context, other } = await otherBrowser(browser, page, email, key, await at());
  const banner = other.getByRole('region', { name: 'Two-step login reset pending' });
  await expect(banner).toContainText('will be reset on');
  await banner.getByRole('button', { name: 'Cancel the reset' }).click();
  await expect(banner).toBeHidden({ timeout: 30_000 });
  await context.close();

  // Story AC2: a reset left alone completes after the wait; the old code no longer logs in.
  await openLostMfa(page);
  await fillLostMfa(page, email, null);
  await expect(page.getByRole('heading', { name: 'Reset requested' })).toBeVisible({ timeout: 30_000 });
  await page.waitForTimeout(PAST_WAIT_MS);
  expect(await tryLogin(page, email, key, await at())).toBe('setup');
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining('two-step login was reset'));
});
