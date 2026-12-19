import { expect, type Page } from '@playwright/test';
import { apiBase, inboxCode } from './helpers';

// Steps of 'forgot master password' (TLP-038, TLP-039) shared by the recovery specs.

export async function openForgot(page: Page) {
  await page.goto('/login');
  await page.getByRole('button', { name: 'Forgot master password' }).click();
  await expect(page).toHaveURL(/\/recover$/);
}

/** When each email last asked for a code: the API sends at most one a minute. */
const lastStart = new Map<string, number>();

/** Asks for the email code (at most one a minute); returns it without entering it. */
export async function emailCode(page: Page, email: string, before: string) {
  const wait = (lastStart.get(email) ?? 0) + 61_000 - Date.now();
  if (wait > 0) await page.waitForTimeout(wait);
  lastStart.set(email, Date.now());
  await page.getByLabel('Email').fill(email);
  await page.getByRole('button', { name: 'Send code' }).click();
  await expect(page.getByText(/we sent it a 6-digit code/)).toBeVisible();
  return inboxCode(page, email, before);
}

/** Asks for the email code (at most one a minute) and enters it with these words. */
export async function emailAndKey(page: Page, email: string, words: string[], before: string) {
  const code = await emailCode(page, email, before);
  await page.locator('input[name=email-code]').fill(code);
  await enterWords(page, words);
  return code;
}

export async function enterWords(page: Page, words: string[]) {
  for (let i = 0; i < 12; i++) await page.getByRole('textbox', { name: `Word ${i + 1}`, exact: true }).fill(words[i]);
  await page.getByRole('textbox', { name: 'Word 12', exact: true }).blur();
  await page.getByRole('button', { name: 'Check recovery key' }).click();
}

/**
 * TOTP times in 30-second steps no earlier code used (Cognito refuses a code used twice): this
 * step or the next, never the last one, which can fall out of the accepted window mid-login.
 */
export function codeTimes() {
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

/** The code the test inbox holds now (the sign-up code), so a new one can be told apart. */
export async function currentCode(page: Page, email: string) {
  const res = await page.request.get(`${apiBase}/test-inbox?email=${encodeURIComponent(email)}`);
  return res.ok() ? ((await res.json()) as { code?: string }).code ?? '' : '';
}
