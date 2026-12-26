import { expect, test, type Page } from '@playwright/test';
import { breached, freshEmail, inboxNotices, logIn, master, signUpToVault, stubBreachCheck, totpCode } from './helpers';
import { captureApiSession, fakeEntries, seedEntries, vaultKeyFor } from './seed';

// TPASS-147 (TLP-007): change the master password from Settings. A second browser on the
// account must be logged out (401), every entry must open with the new password, and a change
// that fails after the Cognito step (the dev-only fault switch, .test addresses only) must leave
// the old password working. Fake data only; runs offline and on dev (TLPASS_E2E_URL).

const NEW_MASTER = 'Plum-Kettle-Orbit-Lantern-73';
const LOGIN_FAILED = 'Email, password or code is incorrect.';

/** Another code than the right one for now. */
const wrongCode = (key: string) => String((Number(totpCode(key)) + 1) % 1_000_000).padStart(6, '0');

/**
 * A time for a TOTP code in a 30-second step no earlier code used (Cognito refuses a code used
 * twice): the current step while at least 8 seconds of it are left, or the next one. Never the
 * previous step: by the time the code is sent (key derivation, SRP) it can be two steps old,
 * outside Cognito's window. That was the DEV failure at "another browser logs in with the old
 * password". Waits for a new step when both are used.
 */
function codeTimes() {
  const used = new Set<number>([Math.floor(Date.now() / 30_000)]); // sign-up
  return async (): Promise<number> => {
    for (;;) {
      const t = Date.now();
      const now = Math.floor(t / 30_000);
      const steps = 30_000 - (t % 30_000) >= 8_000 ? [now, now + 1] : [now + 1];
      const free = steps.find((s) => !used.has(s));
      if (free !== undefined) {
        used.add(free);
        return free * 30_000 + 15_000;
      }
      await new Promise((r) => setTimeout(r, (now + 1) * 30_000 - t + 500));
    }
  };
}

async function openChangeScreen(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Change master password' }).click();
  await expect(page).toHaveURL(/\/settings\/master-password$/);
}

async function fillChange(page: Page, current: string, next: string, confirm = next, code = '') {
  await page.getByRole('textbox', { name: /^Current master password/ }).fill(current);
  await page.getByRole('textbox', { name: /^New master password/ }).fill(next);
  await page.getByRole('textbox', { name: /^Confirm new master password/ }).fill(confirm);
  await page.getByLabel('Code from your authenticator app').fill(code);
}

const submit = (page: Page) => page.getByRole('button', { name: 'Change master password' });

test('changes the master password: checks first, survives a failed change, logs out other browsers, keeps entries', async ({ browser }) => {
  test.setTimeout(240_000);
  const context = await browser.newContext();
  const page = await context.newPage();
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page, freshEmail('master'));
  const at = codeTimes();
  const offlineAccounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));

  // Three entries, stored before the change.
  const session = captureApiSession(page, email);
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();
  const api = await session;
  const entries = fakeEntries(3);
  await seedEntries(api, await vaultKeyFor(api, email), entries);


  // AC2: weak, breached and mismatched passwords are refused before anything is sent.
  await openChangeScreen(page);
  const sent: string[] = [];
  page.on('request', (r) => {
    if (/\/profile\/master-password/.test(r.url()) && r.method() !== 'OPTIONS') sent.push(r.url());
  });
  await fillChange(page, master, 'short', 'short', totpCode(key));
  await expect(submit(page)).toBeDisabled();
  await fillChange(page, master, NEW_MASTER, NEW_MASTER + 'x', totpCode(key));
  await expect(page.getByText('The two new passwords do not match.')).toBeVisible();
  await expect(submit(page)).toBeDisabled();
  await fillChange(page, master, master, master, totpCode(key));
  await expect(page.getByText('The new master password must be different from the current one.')).toBeVisible();
  await fillChange(page, master, breached, breached, totpCode(key));
  await submit(page).click();
  await expect(page.getByText('This password appears in a known data breach.', { exact: false })).toBeVisible();

  // AC1: a wrong current password, then a wrong code, change nothing.
  await fillChange(page, 'Not-The-Master-Password-1', NEW_MASTER, NEW_MASTER, totpCode(key));
  await submit(page).click();
  await expect(page.getByText('Your current master password is not right.')).toBeVisible();
  await fillChange(page, master, NEW_MASTER, NEW_MASTER, wrongCode(key));
  await submit(page).click();
  await expect(page.getByText('That code did not work.', { exact: false })).toBeVisible({ timeout: 30_000 });
  expect(sent, 'no change request yet').toEqual([]);

  // AC6: the change fails after the Cognito step (dev-only fault switch); the old password still works.
  await page.route(/\/profile\/master-password$/, (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    const body = { ...route.request().postDataJSON(), fault: 'after-cognito' };
    return route.continue({ postData: JSON.stringify(body) });
  });
  await fillChange(page, master, NEW_MASTER, NEW_MASTER, totpCode(key, await at()));
  await submit(page).click();
  await expect(page.getByText('The change did not go through. Your current master password still works; try again.')).toBeVisible({ timeout: 60_000 });
  await page.unroute(/\/profile\/master-password$/);

  // AC1, AC6: another browser logs in with the old password.
  const other = await browser.newContext();
  if (offlineAccounts) await other.addInitScript((v) => localStorage.setItem('tlpass-offline-accounts', v), offlineAccounts);
  const otherPage = await other.newPage();
  await stubBreachCheck(otherPage);
  const otherSession = captureApiSession(otherPage, email);
  await logIn(otherPage, email, key, await at());
  await expect(otherPage.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('3', { timeout: 30_000 });
  const otherApi = await otherSession;

  // The change goes through.
  await fillChange(page, master, NEW_MASTER, NEW_MASTER, totpCode(key, await at()));
  await submit(page).click();
  await expect(page.getByRole('heading', { name: 'Master password changed' })).toBeVisible({ timeout: 60_000 });
  await page.getByRole('button', { name: 'Back to settings' }).click();
  await expect(page).toHaveURL(/\/settings$/);

  // AC4: the other browser's sign-in is refused.
  const res = await fetch(`${otherApi.base}/items`, { headers: otherApi.headers });
  expect(res.status, 'GET /items from the other browser').toBe(401);

  // AC5: the "master password changed" email.
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining('master password was changed'));

  // AC3: the old password no longer logs in; the new one opens every entry.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page.locator('input[name=master]')).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('alert')).toHaveText(LOGIN_FAILED, { timeout: 30_000 });
  await logIn(page, email, key, await at(), NEW_MASTER);
  await expect(page.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('3', { timeout: 30_000 });
  for (const e of entries) await expect(page.getByText(e.name)).toBeVisible();
  await page.getByText(entries[0].name).click();
  await expect(page.getByTestId('entry-detail')).toContainText(entries[0].username);
  await other.close();
  await context.close();
});

test('another tab on the account steps aside during the change, and a lost answer is reconciled', async ({ context }) => {
  test.setTimeout(180_000);
  const page = await context.newPage();
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page, freshEmail('master-tabs'));
  const at = codeTimes();

  // A second tab on the same account, unlocked.
  const second = await context.newPage();
  await stubBreachCheck(second);
  await logIn(second, email, key, await at());
  await expect(second.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });

  // The change request is held while the second tab polls on its old sign-in (401), then the
  // server's answer is lost: the change happened, but the browser sees a connection reset.
  let polled = false;
  await page.route(/\/profile\/master-password$/, async (route) => {
    if (route.request().method() !== 'PUT') return route.continue();
    await second.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await second.waitForTimeout(2_000);
    // The step-up is done, but the second tab keeps waiting until the change's outcome is
    // known, so it cannot load the master slot the change replaces.
    await expect(second.getByText('Your sign-in is being renewed in another tab…')).toBeVisible();
    polled = true;
    await route.fetch();
    await route.abort('connectionreset');
  });
  await openChangeScreen(page);
  await fillChange(page, master, NEW_MASTER, NEW_MASTER, totpCode(key, await at()));
  await submit(page).click();
  await expect(page.getByRole('heading', { name: 'Master password changed' })).toBeVisible({ timeout: 60_000 });
  expect(polled).toBe(true);
  // Only the stored slot shows the change: the page does not claim the rest happened.
  await expect(page.getByText(/cannot confirm that other devices were logged out/)).toBeVisible();
  await expect(page.getByText(/Every other device was logged out/)).toHaveCount(0);
  await page.unroute(/\/profile\/master-password$/);

  // This tab is still signed in and unlocked; the second one loaded afresh and asks again.
  await page.getByRole('button', { name: 'Back to settings' }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await page.getByRole('button', { name: 'See active sessions' }).click();
  await expect(page).toHaveURL(/\/settings\/sessions$/);
  await expect(second.locator('input[name=master]')).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('input[name=master]')).toHaveCount(0);
  // It stays locked: the unlocked tab's key does not open it (on the deployed portal the
  // resume is slow enough for this tab to answer a key request; offline it is not), not after
  // more reloads, and not when the unlocked tab answers a third tab's key request.
  for (let i = 0; i < 2; i++) {
    await second.reload();
    await expect(second.locator('input[name=master]')).toBeVisible({ timeout: 30_000 });
  }
  const third = await context.newPage();
  await third.goto('/vault');
  await expect(third.locator('input[name=master]').or(third.getByRole('heading', { name: 'Your vault is empty' }))).toBeVisible({ timeout: 30_000 });
  await second.waitForTimeout(1_000);
  await expect(second.locator('input[name=master]')).toBeVisible();
  await expect(second.getByRole('heading', { name: 'Your vault is empty' })).toHaveCount(0);
  // On the deployed portal the reload resumes the shared sign-in to the unlock screen, and the
  // new master password typed there opens it. Offline the fake sign-in does not survive a
  // reload, so the tab shows the login form instead.
  if (process.env.TLPASS_E2E_URL) {
    await second.locator('input[name=master]').fill(NEW_MASTER);
    await second.getByRole('button', { name: 'Unlock' }).click();
    await expect(second.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
  } else {
    await expect(second.getByRole('button', { name: 'Continue' })).toBeVisible();
  }
});

test('the change screen can be locked: the shortcut locks, and after a started step-up Lock logs out to a fresh login', async ({ page }) => {
  test.setTimeout(120_000);
  await stubBreachCheck(page);
  const { key } = await signUpToVault(page, freshEmail('master-lock'));

  await openChangeScreen(page);
  await page.getByRole('textbox', { name: /^Current master password/ }).fill(master);
  await page.keyboard.press('Control+Shift+L');
  await expect(page.locator('input[name=master]')).toBeVisible();
  await expect(page.getByRole('textbox', { name: /^Current master password/ })).toHaveCount(0);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();

  // A wrong code: the step-up has ended the old sign-in and waits for a right code.
  await openChangeScreen(page);
  await fillChange(page, master, NEW_MASTER, NEW_MASTER, wrongCode(key));
  await submit(page).click();
  await expect(page.getByText('That code did not work. Wait for the next one and try again.')).toBeVisible();
  await page.getByRole('button', { name: 'Lock' }).click();
  await expect(page).toHaveURL(/\/login\?reason=reauth$/);
});

test('auto-lock after a started step-up logs out to a fresh login', async ({ page }) => {
  test.setTimeout(120_000);
  // A fake clock that runs at normal speed until the test moves it on.
  await page.clock.install();
  await stubBreachCheck(page);
  const { key } = await signUpToVault(page, freshEmail('master-idle'));
  await openChangeScreen(page);
  await fillChange(page, master, NEW_MASTER, NEW_MASTER, wrongCode(key));
  await submit(page).click();
  await expect(page.getByText('That code did not work. Wait for the next one and try again.')).toBeVisible();
  // The vault's idle time runs out (15 minutes by default) with the step-up half done.
  await page.clock.fastForward('16:00');
  await expect(page).toHaveURL(/\/login\?reason=reauth$/, { timeout: 15_000 });
});

// Codex (web #48): a lock while the step-up is still ending the old sign-in (before the new
// sign-in has answered) logs out to a fresh login too, and the step-up does not go on.
test('Lock while the step-up is still on its way logs out to a fresh login', async ({ page }) => {
  test.setTimeout(120_000);
  await stubBreachCheck(page);
  const { key } = await signUpToVault(page, freshEmail('master-lock-early'));
  await openChangeScreen(page);
  let release: () => void = () => undefined;
  const held = new Promise<void>((r) => (release = r));
  await page.route('**/sessions/current', async (route) => {
    await held;
    await route.continue();
  });
  const sent: string[] = [];
  page.on('request', (r) => {
    if (/\/profile\/master-password/.test(r.url()) && r.method() !== 'OPTIONS') sent.push(r.url());
  });
  await fillChange(page, master, NEW_MASTER, NEW_MASTER, totpCode(key));
  await submit(page).click();
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Lock' }).click();
  // The logout ends the sign-in too, so it waits for the held request like the step-up.
  await expect(page.getByRole('heading', { name: 'Logging out…' })).toBeVisible();
  release();
  await expect(page).toHaveURL(/\/login\?reason=reauth$/);
  await page.waitForTimeout(2_000);
  await expect(page).toHaveURL(/\/login\?reason=reauth$/);
  expect(sent, 'the change went on after the lock').toEqual([]);
});
