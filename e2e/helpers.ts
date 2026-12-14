import { createHash } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { generateSync } from 'otplib';

export const master = 'Correct-Horse-Battery-42';
export const breached = 'Password1234';
const liveHibp = process.env.TLPASS_E2E_LIVE_HIBP === '1';

/** A fresh address on the reserved test domain for every run. */
export function freshEmail(tag: string): string {
  return `${tag}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}@example.test`;
}

/** Answers breach-check range queries like the real API: only `breached` is listed. Off with TLPASS_E2E_LIVE_HIBP=1. */
export async function stubBreachCheck(page: Page) {
  if (liveHibp) return;
  const sha1 = createHash('sha1').update(breached).digest('hex').toUpperCase();
  await page.route('https://api.pwnedpasswords.com/range/*', (route) => {
    const prefix = route.request().url().split('/').pop()!.toUpperCase();
    const body = prefix === sha1.slice(0, 5) ? `${sha1.slice(5)}:3141\r\n` : '';
    return route.fulfill({ status: 200, body });
  });
}

/** Records every request URL and body, for the "never sent" and "allowed hosts" checks. */
export function recordRequests(page: Page): { urls: string[]; bodies: string[] } {
  const sent = { urls: [] as string[], bodies: [] as string[] };
  page.on('request', (request) => {
    sent.urls.push(request.url());
    const body = request.postData();
    if (body) sent.bodies.push(body);
  });
  return sent;
}

export async function fillSignup(page: Page, email: string, password: string, confirm = password) {
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(password);
  await page.locator('input[name=confirm]').fill(confirm);
}

/** Signs up a fresh account and passes "Check your inbox", ending on /setup-mfa. */
export async function signUpToMfaSetup(page: Page, email = freshEmail('mfa')): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await fillSignup(page, email, master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible({ timeout: 30_000 });
  await expect(page).toHaveURL(/\/setup-mfa$/);
  return email;
}

/** The manual key shown on /setup-mfa, without the display spaces. */
export async function readTotpKey(page: Page): Promise<string> {
  const key = await page.getByTestId('totp-secret').getAttribute('data-secret');
  expect(key).toMatch(/^[A-Z2-7]{16,}$/);
  return key!;
}

/** The current authenticator code for a key, or one for another time (to make a wrong code). */
export function totpCode(key: string, epochMs = Date.now()): string {
  return generateSync({ secret: key, epoch: Math.floor(epochMs / 1000) });
}

/** Signs up and turns on two-step login, stopping on the recovery key screen. Returns the 12 words for later recovery tests. */
export async function signUpToRecoveryKey(page: Page, email = freshEmail('vault')): Promise<{ email: string; key: string; words: string[] }> {
  await signUpToMfaSetup(page, email);
  const key = await readTotpKey(page);
  await page.locator('input[name=code]').fill(totpCode(key));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
  const words = await page.locator('[data-testid=recovery-words] .word').allTextContents();
  return { email, key, words };
}

/** Signs up a fresh account, turns on two-step login and saves the recovery key, ending in the empty vault. Returns the recovery words too. */
export async function signUpToVault(page: Page, email = freshEmail('vault')): Promise<{ email: string; key: string; words: string[] }> {
  const { key, words } = await signUpToRecoveryKey(page, email);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  for (const input of await page.locator('input[name^=word-]').all()) {
    const n = Number((await input.getAttribute('name'))!.split('-')[1]);
    await input.fill(words[n - 1]);
  }
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
  return { email, key, words };
}

/** A JS heap snapshot of the page, as text, after a full garbage collection, to look for decrypted values. */
export async function heapSnapshot(page: Page): Promise<string> {
  const cdp = await page.context().newCDPSession(page);
  const chunks: string[] = [];
  cdp.on('HeapProfiler.addHeapSnapshotChunk', ({ chunk }) => chunks.push(chunk));
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  await cdp.detach();
  return chunks.join('');
}

/** Logs in on the login page with the master password and a code for a later 30-second step (a code is used only once). */
export async function logIn(page: Page, email: string, key: string, at = Date.now() + 30_000) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input[name=code]').fill(totpCode(key, at));
  await page.getByRole('button', { name: 'Log in' }).click();
}
