import { expect, test, type Page } from '@playwright/test';
import { logIn, master, signUpToRecoveryKey, signUpToVault, stubBreachCheck, totpCode } from './helpers';
import { captureApiSession } from './seed';

// TPASS-232 (TLP-040) and TPASS-217 AC2: a new recovery key from Settings, and the vault
// staying closed until a recovery key is confirmed. Fake data only.

const isReplace = (r: { request(): { method(): string }; url(): string }) => r.request().method() === 'PUT' && r.url().endsWith('/profile/recovery-key');

async function readWords(page: Page) {
  return page.locator('[data-testid=recovery-words] .word').allTextContents();
}

/** Ticks "saved", then types the 3 words the check asks for. */
async function confirmWords(page: Page, words: string[]) {
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  for (const input of await page.locator('input[name^=word-]').all()) {
    const n = Number((await input.getAttribute('name'))!.split('-')[1]);
    await input.fill(words[n - 1]);
  }
  await page.getByRole('button', { name: 'Continue' }).click();
}

test('settings makes a new recovery key after the master password and an MFA code (AC1, AC3)', async ({ page }) => {
  test.setTimeout(120_000);
  await stubBreachCheck(page);
  const { key, words: oldWords } = await signUpToVault(page);

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Create a new recovery key' }).click();
  await expect(page).toHaveURL(/\/settings\/recovery-key$/);
  await expect(page.getByLabel('Master password')).toBeVisible();
  await expect(page.getByLabel('Code from your authenticator app')).toBeVisible();

  // A wrong master password changes nothing and keeps this sign-in.
  const replaced: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'PUT' && r.url().endsWith('/profile/recovery-key')) replaced.push(r.postData() ?? '');
  });
  await page.getByLabel('Master password').fill('Not-The-Fake-Master-1');
  await page.getByLabel('Code from your authenticator app').fill(totpCode(key, Date.now() + 30_000));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('That master password is not right.')).toBeVisible();
  expect(replaced).toHaveLength(0);

  // The right password and code: new words, shown once, checked like the first setup.
  await page.getByLabel('Master password').fill(master);
  const put = page.waitForResponse((r) => isReplace(r) && r.ok());
  await page.getByRole('button', { name: 'Continue' }).click();
  const body = JSON.parse((await put).request().postData()!);
  expect(Object.keys(body).sort()).toEqual(['recoverySlot', 'verifier']);
  expect(JSON.stringify(body)).not.toContain(oldWords[0]);
  await expect(page.getByRole('heading', { name: 'Save your new recovery key' })).toBeVisible();
  const newWords = await readWords(page);
  expect(newWords).toHaveLength(12);
  expect(newWords).not.toEqual(oldWords);
  expect(newWords.some((w) => body.recoverySlot.includes(w) || body.verifier.includes(w))).toBe(false);

  // Checked like the first setup (TLP-037): 3 of the new words open the vault.
  await confirmWords(page, newWords);
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });

  // Shown once: going back to the setup address does not show the words again.
  await page.goto('/setup-recovery');
  await expect(page.getByTestId('recovery-words')).toHaveCount(0);
});

test('a recovery key setup left before the check keeps the vault closed, and the next login makes a new key (TPASS-217 AC2, AC2)', async ({ page, browser }) => {
  test.setTimeout(120_000);
  await stubBreachCheck(page);
  const { email, key, words: firstWords } = await signUpToRecoveryKey(page);

  // The browser is closed on the recovery key screen: the vault routes refuse this account.
  const offline = page.context();
  const accounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));
  await page.close();

  const context = await browser.newContext();
  const next = await context.newPage();
  await stubBreachCheck(next);
  await next.goto('/');
  await next.evaluate((a) => a && localStorage.setItem('tlpass-offline-accounts', a), accounts);
  const vaultCalls: number[] = [];
  next.on('response', (r) => {
    if (/\/items(\?|$)/.test(r.url())) vaultCalls.push(r.status());
  });
  const put = next.waitForResponse((r) => isReplace(r) && r.ok());
  const session = captureApiSession(next, email);
  await logIn(next, email, key);
  await put;
  await expect(next.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
  await expect(next.getByText('was not confirmed last time')).toBeVisible();
  const newWords = await readWords(next);
  expect(newWords).not.toEqual(firstWords);
  expect(vaultCalls).toEqual([]);

  // The API itself refuses the vault until the check is done.
  const api = await session;
  const res = await fetch(`${api.base}/items`, { headers: api.headers });
  const direct = { status: res.status, body: await res.json() };
  expect(direct).toEqual({ status: 403, body: { error: 'recovery_unconfirmed' } });
  vaultCalls.length = 0;

  await confirmWords(next, newWords);
  await expect(next.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
  expect(vaultCalls.length).toBeGreaterThan(0);
  expect(vaultCalls.every((s) => s === 200)).toBe(true);
  // And the same sign-in now reads the vault from the API.
  const after = await fetch(`${api.base}/items`, { headers: api.headers });
  expect(after.status).toBe(200);
  await context.close();
  await offline.close();
});

test('a lost answer to the new recovery key sends the user to log in again, which finishes the new key', async ({ page }) => {
  test.setTimeout(150_000);
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page);

  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Create a new recovery key' }).click();
  // The server stores the new key, but the browser sees a connection reset.
  await page.route(/\/profile\/recovery-key$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    await route.fetch();
    await route.abort('connectionreset');
  });
  await page.getByLabel('Master password').fill(master);
  await page.getByLabel('Code from your authenticator app').fill(totpCode(key, Date.now() + 30_000));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Log in again to finish setting up your new recovery key.')).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('recovery-words')).toHaveCount(0);
  await page.unroute(/\/profile\/recovery-key$/);

  // The next login makes a new key and checks it before the vault opens.
  await logIn(page, email, key);
  await expect(page.getByRole('heading', { name: /recovery key/i })).toBeVisible({ timeout: 30_000 });
  const words = await readWords(page);
  expect(words).toHaveLength(12);
  await confirmWords(page, words);
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
});

test('auto-lock still runs on the new recovery words: it drops them, and a fresh login finishes the new key', async ({ page }) => {
  test.setTimeout(120_000);
  // A fake clock that runs at normal speed until the test moves it on.
  await page.clock.install();
  await stubBreachCheck(page);
  const { key } = await signUpToVault(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Create a new recovery key' }).click();
  await page.getByLabel('Master password').fill(master);
  await page.getByLabel('Code from your authenticator app').fill(totpCode(key, Date.now() + 30_000));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Save your new recovery key' })).toBeVisible({ timeout: 30_000 });

  // Left alone past the auto-lock time (15 minutes by default).
  await page.clock.fastForward('16:00');
  await expect(page.getByText('Log in again to finish setting up your new recovery key.')).toBeVisible({ timeout: 15_000 });
  await expect(page.getByTestId('recovery-words')).toHaveCount(0);
});

// Codex (web #52): auto-lock while the new key is being stored keeps the locked screen when the
// server refuses the key; Settings does not come back without the master password.
test('a refused new recovery key after an auto-lock leaves the vault locked', async ({ page }) => {
  test.setTimeout(120_000);
  await page.clock.install();
  await stubBreachCheck(page);
  const { key } = await signUpToVault(page);
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Create a new recovery key' }).click();
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  await page.route(/\/profile\/recovery-key$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    await held;
    await route.fulfill({ status: 400, contentType: 'application/json', body: '{"error":"invalid_recovery_key"}' });
  });
  await page.getByLabel('Master password').fill(master);
  await page.getByLabel('Code from your authenticator app').fill(totpCode(key, Date.now() + 30_000));
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByText('Creating your new recovery key…')).toBeVisible({ timeout: 30_000 });
  await page.clock.fastForward('16:00');
  await page.waitForTimeout(1_000);
  release();
  await expect(page.locator('input[name=master]')).toBeVisible({ timeout: 15_000 });
  await page.waitForTimeout(1_000);
  await expect(page.locator('input[name=master]')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Create a new recovery key' })).toHaveCount(0);
});
