import { expect, test } from '@playwright/test';
import { readTotpKey, recordRequests, signUpToMfaSetup, stubBreachCheck, totpCode } from './helpers';

// TLP-003 MFA setup. Runs against the offline build in CI (which checks real TOTP codes for its
// fixed key) and against dev with TLPASS_E2E_URL.

/** Our API, Cognito and the breach check are the only hosts the portal may call. */
function allowedHost(url: string, baseURL: string): boolean {
  const { host, protocol } = new URL(url);
  if (protocol === 'data:' || protocol === 'blob:') return true;
  return (
    host === new URL(baseURL).host ||
    host === '127.0.0.1:8787' || // tlpass-api cmd/local
    /^[a-z0-9]+\.execute-api\.[a-z0-9-]+\.amazonaws\.com$/.test(host) ||
    /^cognito-idp\.[a-z0-9-]+\.amazonaws\.com$/.test(host) ||
    host === 'api.pwnedpasswords.com'
  );
}

test.beforeEach(async ({ page }) => {
  await stubBreachCheck(page);
});

test('the manual key and a generated code finish setup', async ({ page, baseURL }) => {
  const sent = recordRequests(page);
  await signUpToMfaSetup(page);
  await expect(page.getByRole('img', { name: 'QR code for your authenticator app' })).toBeVisible();

  const key = await readTotpKey(page);
  await page.locator('input[name=code]').fill(totpCode(key));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();

  await expect(page.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/setup-recovery$/);
  const others = sent.urls.filter((url) => !allowedHost(url, baseURL!));
  expect(others).toEqual([]);
});

test('a wrong code shows an error and keeps the same key for a retry', async ({ page }) => {
  await signUpToMfaSetup(page);
  const key = await readTotpKey(page);

  // A code from ten minutes ago is outside every allowed window.
  await page.locator('input[name=code]').fill(totpCode(key, Date.now() - 10 * 60_000));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByText('That code did not work. Wait for the next one and try again.')).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/setup-mfa$/);
  expect(await readTotpKey(page)).toBe(key);

  await page.locator('input[name=code]').fill(totpCode(key));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
});

test('the vault redirects back to setup until it is finished', async ({ page }) => {
  await signUpToMfaSetup(page);
  const key = await readTotpKey(page);

  // Going to /vault inside the app, as a link or the address bar history would.
  await page.evaluate(() => {
    history.pushState({}, '', '/vault');
    dispatchEvent(new PopStateEvent('popstate'));
  });
  await expect(page).toHaveURL(/\/setup-mfa$/);
  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible();
  expect(await readTotpKey(page)).toBe(key);

  // Loading /vault from scratch has no signed-in user, so it lands on the welcome screen.
  await page.goto('/vault');
  await expect(page).toHaveURL(/\/$/);
  await expect(page.getByRole('button', { name: 'Create an account' })).toBeVisible();
});
