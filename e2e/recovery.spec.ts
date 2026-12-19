import { createHash } from 'node:crypto';
import { expect, test, type Page, type Response } from '@playwright/test';
import { apiBase, inboxCode, inboxNotices, logIn, master, signUpToVault, stubBreachCheck, totpCode } from './helpers';
import { captureApiSession, fakeEntries, seedEntries, vaultKeyFor } from './seed';

// TPASS-225 (TLP-038): forgot master password, with the recovery key. Email code, recovery key
// and authenticator code are all needed; a wrong key reveals nothing and 5 block recovery for
// an hour with an email; the new password meets the rules and the breach check; every entry
// opens unchanged; other sessions end; an email reports the recovery with a 'This wasn't me'
// link; the vault asks for a new recovery key first. Fake data only; offline and on dev.

const NEW_MASTER = 'Purple-Lantern-Orbit-77';
/** Meets the rules, but the stubbed breach check lists it. */
const BREACHED_STRONG = 'Orange-Window-Rocket-55';

/** stubBreachCheck, with BREACHED_STRONG listed too (offline runs only, like the stub). */
async function stubBreaches(page: Page) {
  await stubBreachCheck(page);
  if (process.env.TLPASS_E2E_LIVE_HIBP === '1') return;
  const sha1 = createHash('sha1').update(BREACHED_STRONG).digest('hex').toUpperCase();
  await page.route(`https://api.pwnedpasswords.com/range/${sha1.slice(0, 5)}`, (route) =>
    route.fulfill({ status: 200, body: `${sha1.slice(5)}:12\r\n` }),
  );
}
/** A valid 12-word key that is not this account's (a published BIP-39 test vector). */
const OTHER_KEY = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');
const WRONG_KEY = 'That recovery key is not right.';
const BLOCKED = 'Too many wrong recovery keys. For your safety this is blocked for an hour; we emailed you about it.';

/** Every answer of the recovery routes, to check that only /recovery/mfa ever holds a slot. */
function recordRecoveryAnswers(page: Page) {
  const answers: { path: string; body: string }[] = [];
  page.on('response', (res: Response) => {
    const path = new URL(res.url()).pathname;
    if (!path.startsWith('/recovery/') || res.request().method() !== 'POST') return;
    void res.text().then((body) => answers.push({ path, body }), () => undefined);
  });
  return answers;
}

async function openForgot(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Forgot master password' }).click();
  await expect(page).toHaveURL(/\/recover$/);
}

/** Asks for the email code and enters it with these words. */
async function emailAndKey(page: Page, email: string, words: string[], before: string) {
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByText(/we sent it a 6-digit code/)).toBeVisible();
  const code = await inboxCode(page, email, before);
  await page.locator('input[name=email-code]').fill(code);
  await enterWords(page, words);
  return code;
}

async function enterWords(page: Page, words: string[]) {
  for (let i = 0; i < 12; i++) await page.getByRole('textbox', { name: `Word ${i + 1}`, exact: true }).fill(words[i]);
  await page.getByRole('textbox', { name: 'Word 12', exact: true }).blur();
  await page.getByRole('button', { name: 'Check recovery key' }).click();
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

/** The code the test inbox holds now (the sign-up code), so a new one can be told apart. */
async function currentCode(page: Page, email: string) {
  const res = await page.request.get(`${apiBase}/test-inbox?email=${encodeURIComponent(email)}`);
  return res.ok() ? ((await res.json()) as { code?: string }).code ?? '' : '';
}

test('recovers with the recovery key: all three proofs, entries unchanged, others logged out, email, new key first', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await stubBreaches(page);
  const { email, key, words } = await signUpToVault(page);
  const nextCode = codeTimes();

  // Three entries through the API, as another device would have saved them.
  const session = captureApiSession(page, email);
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();
  const api = await session;
  const entries = fakeEntries(3);
  await seedEntries(api, await vaultKeyFor(api, email), entries);

  // A second browser stays signed in until the recovery (story AC6).
  const accounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));
  const context = await browser.newContext();
  if (accounts) await context.addInitScript((v) => localStorage.setItem('tlpass-offline-accounts', v), accounts);
  const other = await context.newPage();
  await stubBreachCheck(other);
  const otherSession = captureApiSession(other, email);
  await logIn(other, email, key, await nextCode());
  await expect(other.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('3', { timeout: 30_000 });
  const otherApi = await otherSession;

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
  const answers = recordRecoveryAnswers(page);
  const before = await currentCode(page, email);

  // Story AC1: the login screen offers it.
  await openForgot(page);
  await page.screenshot({ path: test.info().outputPath('forgot-master-password.png') });

  // Story AC3: a wrong key shows an error and reveals nothing; the code stays usable.
  await emailAndKey(page, email, OTHER_KEY, before);
  await expect(page.getByText(WRONG_KEY)).toBeVisible();
  await expect(page.getByLabel('Code from your authenticator app')).toHaveCount(0);
  await enterWords(page, words);

  // Story AC2: the MFA code comes last; a wrong one reveals nothing either.
  await expect(page.getByLabel('Code from your authenticator app')).toBeVisible();
  const mfaAt = await nextCode();
  await page.locator('input[name=mfa-code]').fill(totpCode(key, mfaAt) === '000000' ? '111111' : '000000');
  await page.getByRole('button', { name: 'Check code' }).click();
  await expect(page.getByText('That code did not work. Wait for the next one and try again.')).toBeVisible();
  await page.locator('input[name=mfa-code]').fill(totpCode(key, mfaAt));
  await page.getByRole('button', { name: 'Check code' }).click();

  // Story AC4: weak and breached new passwords are refused.
  const next = page.locator('input[name=next]');
  await expect(next).toBeVisible({ timeout: 30_000 });
  await next.fill('short');
  await page.locator('input[name=confirm]').fill('short');
  await expect(page.getByRole('button', { name: 'Set new master password' })).toBeDisabled();
  if (process.env.TLPASS_E2E_LIVE_HIBP !== '1') {
    await next.fill(BREACHED_STRONG);
    await page.locator('input[name=confirm]').fill(BREACHED_STRONG);
    await page.getByRole('button', { name: 'Set new master password' }).click();
    await expect(page.getByText(/appears in a known data breach/)).toBeVisible();
  }
  await next.fill(NEW_MASTER);
  await page.locator('input[name=confirm]').fill(NEW_MASTER);
  await page.getByRole('button', { name: 'Set new master password' }).click();

  // Then the usual login with a new authenticator code.
  await expect(page.locator('input[name=code]')).toBeVisible({ timeout: 30_000 });
  await page.locator('input[name=code]').fill(totpCode(key, await nextCode()));
  await page.getByRole('button', { name: 'Log in' }).click();

  // Story AC9: a new recovery key before the vault opens.
  await expect(page.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
  const newWords = await page.locator('[data-testid=recovery-words] .word').allTextContents();
  expect(newWords).toHaveLength(12);
  expect(newWords).not.toEqual(words);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  for (const input of await page.locator('input[name^=word-]').all()) {
    const n = Number((await input.getAttribute('name'))!.split('-')[1]);
    await input.fill(newWords[n - 1]);
  }
  await page.getByRole('button', { name: 'Continue' }).click();

  // Story AC5: every entry opens unchanged.
  await expect(page.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('3', { timeout: 30_000 });
  for (const e of entries) {
    await page.getByText(e.name, { exact: true }).click();
    await expect(page.getByText(e.username, { exact: true }).first()).toBeVisible();
  }

  // Story AC6: the other browser's next call is refused.
  const res = await fetch(`${otherApi.base}/profile`, { headers: otherApi.headers });
  expect(res.status).toBe(401);
  await context.close();

  // Story AC7: the email, with its 'This wasn't me' link.
  const notices = await inboxNotices(page, email);
  expect(notices.some((n) => /^Your TLPass account was recovered https?:\/\/\S+\/settings\/sessions$/.test(n))).toBe(true);

  // Story AC2, AC3: only the MFA step's answer holds the recovery slot.
  await expect.poll(() => answers.length).toBeGreaterThanOrEqual(5);
  for (const a of answers) {
    if (a.path === '/recovery/mfa' && a.body.includes('"slots"')) continue;
    expect(a.body, a.path).not.toContain('slot');
  }
  expect(answers.filter((a) => a.body.includes('"recovery":')).map((a) => a.path)).toEqual(['/recovery/mfa']);

  // The old master password no longer works; the new one does.
  await page.getByRole('button', { name: 'Log out' }).click();
  // Logging out loads /login itself; a goto now could be cut off by that navigation.
  await expect(page).toHaveURL(/\/login/, { timeout: 30_000 });
  await expect(page.getByLabel('Email')).toBeVisible();
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Email, password or code is incorrect.')).toBeVisible({ timeout: 30_000 });
});

test('5 wrong recovery keys block recovery for an hour and send an email', async ({ page }) => {
  test.setTimeout(180_000);
  await stubBreachCheck(page);
  const { email, words } = await signUpToVault(page);
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login/);
  const answers = recordRecoveryAnswers(page);
  const before = await currentCode(page, email);
  await openForgot(page);
  await emailAndKey(page, email, OTHER_KEY, before);
  await expect(page.getByText(WRONG_KEY)).toBeVisible();
  for (let i = 2; i <= 4; i++) {
    await enterWords(page, OTHER_KEY);
    await expect.poll(() => answers.filter((a) => a.path === '/recovery/verify').length).toBe(i);
    await expect(page.getByText(WRONG_KEY)).toBeVisible();
  }
  await enterWords(page, OTHER_KEY);
  await expect(page.getByText(BLOCKED)).toBeVisible();
  // Even the right key is refused now.
  await enterWords(page, words);
  await expect.poll(() => answers.filter((a) => a.path === '/recovery/verify').length).toBe(6);
  await expect(page.getByText(BLOCKED)).toBeVisible();
  await expect(page.getByLabel('Code from your authenticator app')).toHaveCount(0);
  expect(await inboxNotices(page, email)).toContain('Recovery key paths of your TLPass account are blocked for an hour');
  for (const a of answers) expect(a.body).not.toContain('slot');
});

test('another tab of this browser steps aside while a recovery completes, so its old sign-in cannot log out the new one', async ({ context }) => {
  test.setTimeout(180_000);
  const page = await context.newPage();
  await stubBreaches(page);
  const { email, key, words } = await signUpToVault(page);
  const nextCode = codeTimes();
  const before = await currentCode(page, email);

  // The same browser recovers the account in a second tab while the first is unlocked.
  const recovering = await context.newPage();
  await stubBreaches(recovering);
  await recovering.goto('/recover');
  await emailAndKey(recovering, email, words, before);
  await recovering.locator('input[name=mfa-code]').fill(totpCode(key, await nextCode()));
  await recovering.getByRole('button', { name: 'Check code' }).click();
  await expect(recovering.locator('input[name=next]')).toBeVisible({ timeout: 30_000 });
  await recovering.locator('input[name=next]').fill(NEW_MASTER);
  await recovering.locator('input[name=confirm]').fill(NEW_MASTER);
  await recovering.getByRole('button', { name: 'Set new master password' }).click();
  await expect(recovering.locator('input[name=code]')).toBeVisible({ timeout: 30_000 });

  // The first tab checks for changes now, on the sign-in the recovery ended.
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await page.waitForTimeout(2_000);
  await expect(page.getByText('Your sign-in is being renewed in another tab…')).toBeVisible();

  // The new login goes on, and the first tab then loads afresh on it.
  await recovering.locator('input[name=code]').fill(totpCode(key, await nextCode()));
  await recovering.getByRole('button', { name: 'Log in' }).click();
  await expect(recovering.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('input[name=master]')).toBeVisible({ timeout: 30_000 });
});

// Codex (web #52): when the login after a completed recovery cannot go on (here its session
// record is refused), the other tab stops waiting instead of keeping "being renewed" for ten
// minutes.
test('the other tab stops waiting when the login after a recovery fails', async ({ context }) => {
  test.setTimeout(180_000);
  const page = await context.newPage();
  await stubBreaches(page);
  const { email, key, words } = await signUpToVault(page);
  const nextCode = codeTimes();
  const before = await currentCode(page, email);

  const recovering = await context.newPage();
  await stubBreaches(recovering);
  await recovering.goto('/recover');
  await emailAndKey(recovering, email, words, before);
  await recovering.locator('input[name=mfa-code]').fill(totpCode(key, await nextCode()));
  await recovering.getByRole('button', { name: 'Check code' }).click();
  await expect(recovering.locator('input[name=next]')).toBeVisible({ timeout: 30_000 });
  await recovering.locator('input[name=next]').fill(NEW_MASTER);
  await recovering.locator('input[name=confirm]').fill(NEW_MASTER);
  await recovering.getByRole('button', { name: 'Set new master password' }).click();
  await expect(recovering.locator('input[name=code]')).toBeVisible({ timeout: 30_000 });
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('Your sign-in is being renewed in another tab…')).toBeVisible({ timeout: 10_000 });

  await recovering.route(/\/sessions$/, (route) =>
    route.request().method() === 'POST' ? route.abort('connectionreset') : route.continue(),
  );
  await recovering.locator('input[name=code]').fill(totpCode(key, await nextCode()));
  await recovering.getByRole('button', { name: 'Log in' }).click();
  await expect(recovering.getByText('Email, password or code is incorrect.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByText('Your sign-in is being renewed in another tab…')).toHaveCount(0, { timeout: 15_000 });
});
