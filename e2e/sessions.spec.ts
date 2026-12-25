import { expect, request, test, type Browser, type Page } from '@playwright/test';
import { codeStepsSince, freshEmail, logIn, signUpToVault, stubBreachCheck, unusedCodeTime } from './helpers';
import { captureApiSession } from './seed';

// TPASS-155 (TLP-009): see and end sessions with three browsers on one account. On dev, the
// ended phone's refresh token is exchanged with Cognito and the refreshed token is refused (AC5). An ended
// browser logs out at its next sync poll (every 60 seconds), so the test waits up to 70 seconds.
// Fake data only; runs offline and on dev (TLPASS_E2E_URL).

const MAC_CHROME = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
const IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const WINDOWS_FIREFOX = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0';

/** The payload of a JWT, unverified (the test only reads its own token). */
const claims = (jwt: string) => JSON.parse(Buffer.from(jwt.split('.')[1], 'base64url').toString());

/** The refresh token the portal keeps in IndexedDB (tlpass/auth) on dev; null offline. */
async function storedRefreshToken(page: Page): Promise<string | null> {
  return page.evaluate(
    () =>
      new Promise<string | null>((resolve) => {
        const open = indexedDB.open('tlpass', 1);
        open.onerror = () => resolve(null);
        open.onsuccess = () => {
          const db = open.result;
          if (!db.objectStoreNames.contains('auth')) return resolve(null);
          const store = db.transaction('auth', 'readonly').objectStore('auth');
          const keys = store.getAllKeys();
          keys.onsuccess = () => {
            const key = keys.result.map(String).find((k) => k.endsWith('.refreshToken'));
            if (!key) return resolve(null);
            const get = store.get(key);
            get.onsuccess = () => resolve(typeof get.result === 'string' ? get.result : null);
          };
        };
      }),
  );
}

/**
 * AC5 on dev: exchanges an ended sign-in's refresh token with Cognito (REFRESH_TOKEN_AUTH, as the
 * portal does on a new page) and returns the new ID token. The pool and client come from the old
 * ID token (iss, aud).
 */
async function refreshOnCognito(apiBase: string, idToken: string, refreshToken: string): Promise<string> {
  const { iss, aud } = claims(idToken);
  const init = {
    method: 'POST',
    headers: { 'content-type': 'application/x-amz-json-1.1', 'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth' },
    body: JSON.stringify({ AuthFlow: 'REFRESH_TOKEN_AUTH', ClientId: aud, AuthParameters: { REFRESH_TOKEN: refreshToken } }),
  };
  // The sign-in client has a secret only the API's sign-in proxy holds (DEC-037), so its
  // refresh goes through the proxy like the portal's own. An API without the proxy (404) or a
  // portal still on the public client (400 invalid_client) refreshes straight with Cognito.
  let res = await fetch(`${apiBase}/cognito`, init);
  const direct = res.status === 404 || (res.status === 400 && (await res.clone().json().catch(() => ({}))).error === 'invalid_client');
  if (direct) res = await fetch(`${iss.replace(/\/[^/]+$/, '')}/`, init);
  expect(res.status, 'Cognito refresh').toBe(200);
  return (await res.json()).AuthenticationResult.IdToken;
}

const vaultHeading = (page: Page) => page.getByRole('heading', { name: 'Your vault is empty' });
const row = (page: Page, text: string) => page.getByTestId('session-row').filter({ hasText: text });

/** Another browser on the account: its own context, user agent and sign-in. */
async function otherBrowser(browser: Browser, userAgent: string, offlineAccounts: string | null, account: { email: string; key: string }, at: () => Promise<number>) {
  const context = await browser.newContext({ userAgent });
  if (offlineAccounts) await context.addInitScript((v) => localStorage.setItem('tlpass-offline-accounts', v), offlineAccounts);
  const page = await context.newPage();
  await stubBreachCheck(page);
  const session = captureApiSession(page, account.email);
  await logIn(page, account.email, account.key, await at());
  await expect(vaultHeading(page)).toBeVisible({ timeout: 30_000 });
  return { context, page, session: await session, refreshToken: await storedRefreshToken(page) };
}

test('lists each browser, ends one and then all others, and an ended browser is logged out and refused', { tag: '@waits' }, async ({ browser }) => {
  test.setTimeout(300_000);
  const mine = await browser.newContext({ userAgent: MAC_CHROME });
  const page = await mine.newPage();
  await stubBreachCheck(page);
  const signUpFrom = Date.now();
  const account = await signUpToVault(page, freshEmail('sessions'));
  const used = codeStepsSince(signUpFrom);
  const offlineAccounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));

  // Each sign-in takes a code step of its own, so no code is used twice.
  const phone = await otherBrowser(browser, IPHONE, offlineAccounts, account, () => unusedCodeTime(page, used));
  const pc = await otherBrowser(browser, WINDOWS_FIREFOX, offlineAccounts, account, () => unusedCodeTime(page, used));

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

  // AC5 with a refreshed token (dev): right after the end, before the phone's next poll logs it
  // out, refresh the phone's sign-in with Cognito. The new ID token has a new jti but the same
  // origin_jti, and the API refuses it.
  const phoneBearer = phone.session.headers.authorization?.replace(/^Bearer /, '');
  if (phoneBearer) {
    expect(phone.refreshToken, 'refresh token in IndexedDB').toBeTruthy();
    const refreshed = await refreshOnCognito(phone.session.base, phoneBearer, phone.refreshToken!);
    expect(claims(refreshed).jti).not.toBe(claims(phoneBearer).jti);
    expect(claims(refreshed).origin_jti).toBe(claims(phoneBearer).origin_jti);
    const res = await fetch(`${phone.session.base}/items`, { headers: { authorization: `Bearer ${refreshed}` } });
    expect(res.status, 'GET /items with the refreshed token').toBe(401);
    expect((await res.json()).error).toBe('session_ended');
  }

  // AC4: end all others, after confirming; this browser stays.
  await page.getByRole('button', { name: 'End all other sessions' }).click();
  await page.getByRole('alertdialog').getByRole('button', { name: 'End sessions' }).click();
  await expect(page.getByRole('status')).toContainText('Ended all other sessions.');
  await expect(page.getByTestId('session-row')).toHaveCount(1);

  // The ended browsers show the login page at their next poll, within 70 seconds.
  await expect(phone.page).toHaveURL(/\/login$/, { timeout: 70_000 - (Date.now() - phoneEndedAt) });
  await expect(pc.page).toHaveURL(/\/login$/, { timeout: 70_000 });

  // AC5: an ended sign-in's original token is refused too (offline this is the only token).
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
