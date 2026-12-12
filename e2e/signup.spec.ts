import { createHash } from 'node:crypto';
import { expect, test, type Page } from '@playwright/test';
import { breached, fillSignup, freshEmail, master, recordRequests, stubBreachCheck } from './helpers';

// TLP-001 signup. Runs against the offline build in CI, and against dev with TLPASS_E2E_URL.
// The breach check is answered by a stub unless TLPASS_E2E_LIVE_HIBP=1, so CI never calls the real service.
function expectNotSent(sent: { urls: string[]; bodies: string[] }, secret: string) {
  expect(sent.urls.length).toBeGreaterThan(0);
  for (const entry of [...sent.urls, ...sent.bodies]) expect(entry).not.toContain(secret);
}

async function openSignup(page: Page) {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await expect(page).toHaveURL(/\/signup$/);
}

test.beforeEach(async ({ page }) => {
  await stubBreachCheck(page);
});

test('happy path reaches check your inbox', async ({ page }) => {
  const sent = recordRequests(page);
  const email = freshEmail('signup-new');
  await openSignup(page);
  await expect(page.getByRole('note')).toHaveText('Your master password cannot be recovered without a recovery method.');
  await fillSignup(page, email, master);
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/verify-email(\?|$)/);
  await expect(page.getByText(email)).toBeVisible();
  expectNotSent(sent, master);
});

test('mismatched passwords keep Continue disabled', async ({ page }) => {
  const sent = recordRequests(page);
  await openSignup(page);
  await fillSignup(page, freshEmail('signup-mismatch'), master, `${master}x`);

  await expect(page.getByText('The two passwords do not match.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();
  await expect(page).toHaveURL(/\/signup$/);
  expectNotSent(sent, master);
});

test('a breached password is refused', async ({ page }) => {
  const sent = recordRequests(page);
  await openSignup(page);
  await fillSignup(page, freshEmail('signup-breached'), breached);
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByText('This password appears in a known data breach. Choose a different master password.')).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/signup$/);
  // Only the 5-character prefix of the SHA-1 went to the breach check.
  const sha1 = createHash('sha1').update(breached).digest('hex').toUpperCase();
  expectNotSent(sent, breached);
  expectNotSent(sent, sha1.slice(5));
});

test('an existing email gets the same check your inbox screen', async ({ page }) => {
  const sent = recordRequests(page);
  const email = freshEmail('signup-dup');
  await openSignup(page);
  await fillSignup(page, email, master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible({ timeout: 30_000 });
  const first = (await page.locator('.card').textContent()) ?? '';

  // Back to /signup in the same session, then the same email again.
  await page.goBack();
  await expect(page).toHaveURL(/\/signup$/);
  await fillSignup(page, email, master);
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible({ timeout: 30_000 });
  await expect(page.locator('.card')).toHaveText(first);
  await expect(page.getByText(/already exists/i)).toHaveCount(0);
  expectNotSent(sent, master);
});
