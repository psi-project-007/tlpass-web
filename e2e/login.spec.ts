import { expect, test, type Page } from '@playwright/test';
import { freshEmail, master, recordRequests, signUpToVault, stubBreachCheck, totpCode } from './helpers';

// TLP-004 login (TPASS-138). Runs against the offline build in CI and against dev with TLPASS_E2E_URL.
// One account is signed up first, then the tests log in to it in the same page, moving only inside
// the app: the offline build keeps its accounts in memory, so a reload would forget them.

const LOGIN_FAILED = 'Email, password or code is incorrect.';
let account: { email: string; key: string };
let page: Page;

test.describe.configure({ mode: 'serial' });

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await stubBreachCheck(page);
  account = await signUpToVault(page, freshEmail('login'));
  await page.getByRole('button', { name: 'Log out' }).click();
});

test.afterAll(async () => {
  await page.close();
});

/** Opens the login form from the welcome, login or code screen. */
async function toLoginForm() {
  const form = page.getByRole('heading', { name: 'Log in', level: 1 });
  if (await form.isVisible()) return;
  const different = page.getByRole('button', { name: 'Use a different account' });
  if (await different.isVisible()) await different.click();
  await expect(page.getByRole('heading', { name: 'Your passwords, only yours' })).toBeVisible();
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(form).toBeVisible();
}

async function submitPassword(page: Page, email: string, password: string) {
  await toLoginForm();
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
}

async function submitCode(page: Page, code: string) {
  await page.locator('input[name=code]').fill(code);
  await page.getByRole('button', { name: 'Log in' }).click();
}

/** The one message is shown and the password field is empty again. */
async function failedMessage(page: Page): Promise<string> {
  const alert = page.getByRole('alert');
  await expect(alert).toHaveText(LOGIN_FAILED, { timeout: 30_000 });
  return (await alert.textContent())!;
}

const messages: string[] = [];

test('an unknown email shows the general message', async () => {
  await submitPassword(page, freshEmail('nobody'), master);
  messages.push(await failedMessage(page));
  await expect(page.locator('input[name=master]')).toHaveValue('');
});

test('a wrong password shows the general message', async () => {
  await submitPassword(page, account.email, master + 'x');
  messages.push(await failedMessage(page));
  await expect(page.locator('input[name=master]')).toHaveValue('');
});

test('a wrong code shows the general message', async () => {
  await submitPassword(page, account.email, master);
  await expect(page.getByRole('heading', { name: 'Two-step login' })).toBeVisible({ timeout: 30_000 });
  await submitCode(page, totpCode(account.key, Date.now() - 10 * 60_000));
  messages.push(await failedMessage(page));
  await expect(page.locator('input[name=code]')).toHaveValue('');
});

test('the message is identical for every wrong value', () => {
  expect(messages).toEqual([LOGIN_FAILED, LOGIN_FAILED, LOGIN_FAILED]);
});

test('the right values open the vault, record the session and never send the password', async () => {
  const sent = recordRequests(page);
  const session = page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/sessions'), {
    timeout: 60_000,
  });

  await submitPassword(page, account.email, master);
  await expect(page.getByRole('heading', { name: 'Two-step login' })).toBeVisible({ timeout: 30_000 });
  // The signup used this window's code, and Cognito refuses a code twice, so use the next one.
  await submitCode(page, totpCode(account.key, Date.now() + 30_000));

  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/vault$/);
  await expect(page.locator('input[name=master]')).toHaveCount(0);

  // The sessions list (TLP-009) is not built yet, so check the session record POST /sessions returns.
  const res = await session;
  expect(res.status()).toBeLessThan(300);
  const record = await res.json();
  expect(record.id).toBeTruthy();
  expect(record.device).toBeTruthy();
  expect(record.browser).toBeTruthy();
  expect(record.location).toBeTruthy();
  const days = (Date.parse(record.expiresAt) - Date.parse(record.createdAt)) / 86_400_000;
  expect(days).toBeCloseTo(7, 1);

  for (const body of sent.bodies) expect(body).not.toContain(master);
  for (const url of sent.urls) expect(url).not.toContain(encodeURIComponent(master));
});
