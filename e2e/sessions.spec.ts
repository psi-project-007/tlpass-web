import { expect, request, test, type Browser, type Page } from '@playwright/test';
import { freshEmail, logIn, signUpToVault, stubBreachCheck } from './helpers';
import { captureApiSession } from './seed';

// TPASS-155 (TLP-009): see and end sessions with three browsers on one account. An ended
// browser logs out at its next sync poll (every 60 seconds), so the test waits up to 70 seconds.
// Fake data only; runs offline and on dev (TLPASS_E2E_URL).

const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const WINDOWS_FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';

const vaultHeading = (page: Page) => page.getByRole('heading', { name: 'Your vault is empty' });
const row = (page: Page, text: string) => page.getByTestId('session-row').filter({ hasText: text });

/** Another browser on the account: its own context, user agent and sign-in. */
async function otherBrowser(browser: Browser, userAgent: string, offlineAccounts: string | null, account: { email: string; key: string }, at: number) {
  const context = await browser.newContext({ userAgent });
  if (offlineAccounts) await context.addInitScript((v) => localStorage.setItem('tlpass-offline-accounts', v), offlineAccounts);
  const page = await context.newPage();
  await stubBreachCheck(page);
  const session = captureApiSession(page, account.email);
  await logIn(page, account.email, account.key, at);
  await expect(vaultHeading(page)).toBeVisible({ timeout: 30_000 });
  return { context, page, session: await session };
}

test('lists each browser, ends one and then all others, and an ended browser is logged out and refused', async ({ browser }) => {
  test.setTimeout(300_000);
  const mine = await browser.newContext({ userAgent: MAC_CHROME });
  const page = await mine.newPage();
  await stubBreachCheck(page);
  const account = await signUpToVault(page, freshEmail('sessions'));
  const offlineAccounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));

  // Codes one step either side of now, so no code is used twice.
  const phone = await otherBrowser(browser, IPHONE, offlineAccounts, account, Date.now() + 30_000);
  const pc = await otherBrowser(browser, WINDOWS_FIREFOX, offlineAccounts, account, Date.now() - 30_000);

  // AC1, AC2: Settings → Sessions lists all three with device, browser, location and last activity.
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'See active sessions' }).click();
  await expect(page).toHaveURL(/\/settings\/sessions$/);
  await expect(page.getByTestId('session-row')).toHaveCount(3);
  const me = page.getByTestId('session-row').first();
  await expect(me).toContainText('Mac · Chrome');
  await expect(me).toContainText('This device');
  await expect(me).toContainText(/Active (just now|1 minute ago)/);
  await expect(me.getByRole('button')).toHaveCount(0);
  await expect(row(page, 'iPhone · Safari')).toContainText(/Unknown|, /);
  await expect(row(page, 'Windows · Firefox')).toBeVisible();

  // AC3: end the phone's session.
  await row(page, 'iPhone · Safari').getByRole('button', { name: 'End session' }).click();
  await expect(page.getByRole('status')).toContainText('Ended the session on iPhone · Safari');
  await expect(page.getByTestId('session-row')).toHaveCount(2);
  const phoneEndedAt = Date.now();

  // AC4: end all others, after confirming; this browser stays.
  await page.getByRole('button', { name: 'End all other sessions' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'End sessions' }).click();
  await expect(page.getByRole('status')).toContainText('Ended all other sessions.');
  await expect(page.getByTestId('session-row')).toHaveCount(1);

  // The ended browsers show the login page at their next poll, within 70 seconds.
  await expect(phone.page).toHaveURL(/\/login$/, { timeout: 70_000 - (Date.now() - phoneEndedAt) });
  await expect(pc.page).toHaveURL(/\/login$/, { timeout: 70_000 });

  // AC5: an ended sign-in's token is refused. On dev, a refresh keeps the sign-in's origin_jti,
  // so refreshed tokens of that sign-in are refused the same way.
  const api = await request.newContext();
  for (const ended of [phone.session, pc.session]) {
    const res = await api.get(`${ended.base}/items`, { headers: ended.headers });
    expect(res.status()).toBe(401);
    expect((await res.json()).error).toBe('session_ended');
  }
  await api.dispose();

  // This browser is still signed in: back in the vault, Refresh still works.
  await page.getByRole('button', { name: 'Back to settings' }).click();
  await page.getByRole('button', { name: 'Back to vault' }).click();
  await page.getByRole('button', { name: 'Refresh' }).click();
  await expect(vaultHeading(page)).toBeVisible();
  await expect(page).toHaveURL(/\/vault$/);

  await phone.context.close();
  await pc.context.close();
  await mine.close();
});
