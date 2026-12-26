import { expect, test, type Page } from '@playwright/test';
import { freshEmail, inboxNotices, logIn, signUpToVault, stubBreachCheck } from './helpers';
import { captureApiSession } from './seed';

// TPASS-157 (TLP-010): a login from a browser the account has not used before sends one email
// with device, browser, approximate location, time and a link to the Sessions page. The browser
// used at sign-up is the first device and sends nothing; a known browser sends nothing again.
// Fake data only; runs offline and on dev (TLPASS_E2E_URL).

const offline = !process.env.TLPASS_E2E_URL;
const SUBJECT = 'New login to your TLPass account';
const alerts = async (page: Page, email: string) => (await inboxNotices(page, email)).filter((n) => n.startsWith(SUBJECT));

/** TOTP times in this step or the next, never one used before (Cognito refuses a reused code). */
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

const vault = (page: Page) => expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });

test('a new browser sends one alert with its details and the Sessions link; known browsers send none', async ({ page, browser }) => {
  test.setTimeout(240_000);
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page, freshEmail('new-device'));
  const at = codeTimes();

  // TPASS-157 AC2: the sign-up browser is the first device: no alert.
  expect(await alerts(page, email)).toEqual([]);

  // Story AC4: logging in again from the same browser sends nothing.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await logIn(page, email, key, await at());
  await vault(page);
  expect(await alerts(page, email)).toEqual([]);

  // Story AC1: a browser never used before sends exactly one email.
  const accounts = await page.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));
  const context = await browser.newContext({
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  });
  if (accounts) await context.addInitScript((v) => localStorage.setItem('tlpass-offline-accounts', v), accounts);
  // Offline, the new browser's sign-in carries the location headers Cloudflare adds in front
  // of the API. On dev there is no Cloudflare yet (TPASS-14), so the alert must say Unknown:
  // that is the fallback, not the location AC2 asks for, which stays open until TPASS-14.
  if (offline) {
    await context.route('**/sessions', (route) =>
      route.request().method() === 'POST'
        ? route.continue({ headers: { ...route.request().headers(), 'cf-ipcity': 'Cairo', 'cf-ipcountry': 'EG' } })
        : route.continue(),
    );
  }
  const other = await context.newPage();
  await stubBreachCheck(other);
  const otherApi = captureApiSession(other, email);
  await logIn(other, email, key, await at());
  await vault(other);
  await expect.poll(() => alerts(page, email), { timeout: 30_000 }).toHaveLength(1);

  // Story AC2: device, browser, approximate location and time are filled in.
  const [alert] = await alerts(page, email);
  expect(alert).toContain('Device: Windows');
  expect(alert).toContain('Browser: Firefox');
  expect(alert).toContain(`Location (approximate): ${offline ? 'Cairo, EG' : 'Unknown'}\n`);
  expect(alert).toMatch(/Time: \d{1,2} [A-Z][a-z]+ \d{4}, \d{2}:\d{2} UTC/);
  expect(alert).not.toContain('v1.');

  // Story AC3: the link opens the Sessions page, where that session can be ended.
  const link = alert.match(/https?:\/\/\S+\/settings\/sessions\b/)?.[0];
  expect(link, 'Sessions link').toBeTruthy();
  expect(new URL(link!).pathname).toBe('/settings/sessions');
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'See active sessions' }).click();
  await expect(page).toHaveURL(new URL(link!).pathname);
  const row = page.getByTestId('session-row').filter({ hasText: 'Windows · Firefox' });
  await row.getByRole('button', { name: 'End session' }).click();
  await expect(page.getByRole('status')).toContainText('Ended the session on Windows · Firefox');
  const api = await otherApi;
  expect((await fetch(`${api.base}/items`, { headers: api.headers })).status, 'ended session').toBe(401);

  // Story AC4: the same new browser logging in again sends no second email.
  await logIn(other, email, key, await at());
  await vault(other);
  await other.waitForTimeout(2_000);
  expect(await alerts(page, email)).toHaveLength(1);
  await context.close();
});
