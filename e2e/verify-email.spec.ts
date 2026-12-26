import { expect, test } from '@playwright/test';
import { backdateCode, tableName } from './table';
import { apiBase, fillSignup, finishSetup, freshEmail, inboxCode, master, stubBreachCheck } from './helpers';

// TPASS-24 / TPASS-129 (TLP-002): verify the email with the 6-digit code. Fake .test
// addresses only: their codes go to the API's test inbox, never to a real mailbox.
// Runs offline (cmd/local) and on dev (TLPASS_E2E_URL with TLPASS_E2E_API).

const WRONG = 'That code is wrong. Check it and try again, or send a new code.';
const offline = !process.env.TLPASS_E2E_API;

async function signUp(page: import('@playwright/test').Page, email: string) {
  await stubBreachCheck(page);
  await page.goto('/signup');
  await fillSignup(page, email, master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible({ timeout: 30_000 });
}

test('a wrong code is refused, a new code replaces the old one, and the new one verifies', { tag: '@waits' }, async ({ page }) => {
  const email = freshEmail('verify');
  await signUp(page, email);
  const first = await inboxCode(page, email); // AC1: the code is sent at signup
  const codeBox = page.getByLabel('Verification code');
  const verify = page.getByRole('button', { name: 'Verify email' });

  // Only 6 digits can be submitted.
  await codeBox.fill('12a45');
  await expect(verify).toBeDisabled();

  // A wrong code shows the error and offers a new code.
  await codeBox.fill(first === '000000' ? '000001' : '000000');
  await verify.click();
  await expect(page.getByText(WRONG)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send a new code' })).toBeVisible();

  // AC3: after a resend (one a minute), the old code stops working.
  await page.waitForTimeout(61_000);
  await page.getByRole('button', { name: 'Send a new code' }).click();
  await expect(page.getByRole('status')).toHaveText(/a new code is on its way/);
  const second = await inboxCode(page, email, first);
  await codeBox.fill(first);
  await verify.click();
  await expect(page.getByText(WRONG)).toBeVisible();

  // AC2: the current code verifies and signup goes on to two-step login.
  await codeBox.fill(second);
  await verify.click();
  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible({ timeout: 30_000 });
});

test('an account that skips verification cannot save until it verifies from the vault', async ({ page }) => {
  const email = freshEmail('unverified');
  await signUp(page, email);

  // Leave the code screen and log in instead.
  await page.getByRole('button', { name: 'Log in' }).click();
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible({ timeout: 30_000 });
  await finishSetup(page);

  // AC4: the API refuses the save, the portal says why, and nothing is stored.
  await page.getByRole('button', { name: '+ Add entry' }).click();
  const form = page.getByRole('dialog', { name: 'Add entry' });
  await form.locator('input[name=name]').fill('Fake Unverified Entry');
  await form.locator('input[name=password]').fill('fake-password-unverified-1');
  const refused = page.waitForResponse((r) => r.url().endsWith('/items') && r.request().method() === 'POST');
  await form.getByRole('button', { name: 'Save' }).click();
  expect((await refused).status()).toBe(403);
  await expect(form.getByText(/Verify your email before saving entries/)).toBeVisible();
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible();

  // The vault offers verification: the banner takes the emailed code, then saving works.
  const banner = page.getByRole('region', { name: 'Verify your email' });
  await expect(banner).toBeVisible();
  await banner.getByLabel('Verification code').fill(await inboxCode(page, email));
  await banner.getByRole('button', { name: 'Verify email' }).click();
  await expect(banner).toHaveCount(0);
  await page.getByRole('button', { name: '+ Add entry' }).click();
  const again = page.getByRole('dialog', { name: 'Add entry' });
  await again.locator('input[name=name]').fill('Fake Verified Entry');
  await again.locator('input[name=password]').fill('fake-password-verified-1');
  await again.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Fake Verified Entry')).toBeVisible({ timeout: 20_000 });

  // Saving a setting afterwards does not bring the banner back.
  await page.getByRole('button', { name: 'Settings' }).click();
  const saved = page.waitForResponse((r) => r.url().endsWith('/profile/settings') && r.request().method() === 'PUT');
  await page.getByRole('combobox', { name: /Lock after inactivity/ }).selectOption('15');
  expect((await saved).status()).toBe(200);
  await page.getByRole('button', { name: 'Back to vault' }).click();
  await expect(page.getByText('Fake Verified Entry')).toBeVisible();
  await expect(banner).toHaveCount(0);
});

// AC2: expired and locked codes get their own messages, each with "Send a new code".
test('a code with 5 wrong tries is locked until a new one is sent', async ({ page }) => {
  const email = freshEmail('locked');
  await signUp(page, email);
  const code = await inboxCode(page, email);
  const codeBox = page.getByLabel('Verification code');
  const verify = page.getByRole('button', { name: 'Verify email' });
  for (let i = 0; i < 5; i++) {
    await codeBox.fill(code === '000000' ? '000001' : '000000');
    await verify.click();
    await expect(page.getByText(WRONG)).toBeVisible();
    await codeBox.fill('');
  }
  await codeBox.fill(code);
  await verify.click();
  await expect(page.getByText('Too many wrong tries for that code. Send a new code.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Send a new code' })).toBeVisible();
});

test('an expired code says so, and a new code then verifies', async ({ page }) => {
  // Offline: cmd/local's backdating hook. On dev: e2e/table.ts with TLPASS_E2E_TABLE=tlpass-dev
  // and AWS credentials in the runner (TPASS-129 step 3); without them the case is skipped.
  test.skip(!offline && !tableName, 'expiry on dev needs TLPASS_E2E_TABLE=tlpass-dev and AWS credentials');
  const email = freshEmail('expired');
  await signUp(page, email);
  const first = await inboxCode(page, email);
  if (offline) {
    const res = await page.request.post(`${apiBase}/local/expire-code`, { data: { email } });
    expect(res.status()).toBe(204);
  } else {
    backdateCode(email);
  }
  const codeBox = page.getByLabel('Verification code');
  const verify = page.getByRole('button', { name: 'Verify email' });
  await codeBox.fill(first);
  await verify.click();
  await expect(page.getByText('That code has expired. Send a new code.')).toBeVisible();

  // The resend prompt works: a new code arrives and verifies.
  await page.getByRole('button', { name: 'Send a new code' }).click();
  await expect(page.getByRole('status')).toHaveText(/a new code is on its way/);
  const second = await inboxCode(page, email, first);
  await codeBox.fill(second);
  await verify.click();
  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible({ timeout: 30_000 });
});
