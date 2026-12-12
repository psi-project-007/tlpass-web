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
