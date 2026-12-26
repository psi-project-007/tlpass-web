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

/** The API the portal under test talks to: cmd/local offline, the dev API with TLPASS_E2E_API. */
export const apiBase = (process.env.TLPASS_E2E_API ?? 'http://127.0.0.1:8787').replace(/\/$/, '');

/**
 * The last code sent to a reserved .test address (TLP-002). Real emails are never sent to
 * .test addresses; the API keeps their code in a test inbox that only dev and cmd/local serve.
 */
export async function inboxCode(page: Page, email: string, notBefore?: string): Promise<string> {
  let code = '';
  await expect(async () => {
    const res = await page.request.get(`${apiBase}/test-inbox?email=${encodeURIComponent(email)}`);
    expect(res.status()).toBe(200);
    code = ((await res.json()) as { code: string }).code;
    expect(code).toMatch(/^\d{6}$/);
    if (notBefore) expect(code).not.toBe(notBefore);
  }).toPass({ timeout: 20_000 });
  return code;
}

/**
 * The subjects of the notices (not codes) sent to a reserved .test address in the last day, such
 * as the wrong-unlock logout email (TLP-018). Like codes, they go to the test inbox, never email.
 */
export async function inboxNotices(page: Page, email: string): Promise<string[]> {
  const res = await page.request.get(`${apiBase}/test-inbox?email=${encodeURIComponent(email)}`);
  if (res.status() === 404) return [];
  expect(res.status()).toBe(200);
  return ((await res.json()) as { notifications?: string[] }).notifications ?? [];
}

/** On "Check your inbox": enters the emailed code and verifies the email. */
export async function verifyEmail(page: Page, email: string) {
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible({ timeout: 30_000 });
  await page.getByLabel('Verification code').fill(await inboxCode(page, email));
  await page.getByRole('button', { name: 'Verify email' }).click();
}

export async function fillSignup(page: Page, email: string, password: string, confirm = password) {
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(password);
  await page.locator('input[name=confirm]').fill(confirm);
}

/** Signs up a fresh account and verifies its email, ending on /setup-mfa. */
export async function signUpToMfaSetup(page: Page, email = freshEmail('mfa')): Promise<string> {
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await fillSignup(page, email, master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await verifyEmail(page, email);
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

/** On /setup-mfa: turns on two-step login, stopping on the recovery key screen. */
export async function turnOnTwoStep(page: Page): Promise<{ key: string; words: string[] }> {
  const key = await readTotpKey(page);
  await page.locator('input[name=code]').fill(totpCode(key));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();
  await expect(page.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
  const words = await page.locator('[data-testid=recovery-words] .word').allTextContents();
  return { key, words };
}

/** On the recovery key screen: confirms the words, ending in the empty vault. */
export async function confirmRecoveryWords(page: Page, words: string[]) {
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  for (const input of await page.locator('input[name^=word-]').all()) {
    const n = Number((await input.getAttribute('name'))!.split('-')[1]);
    await input.fill(words[n - 1]);
  }
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
}

/** Signs up and turns on two-step login, stopping on the recovery key screen. Returns the 12 words for later recovery tests. */
export async function signUpToRecoveryKey(page: Page, email = freshEmail('vault')): Promise<{ email: string; key: string; words: string[] }> {
  await signUpToMfaSetup(page, email);
  return { email, ...(await turnOnTwoStep(page)) };
}

/** Signs up a fresh account, turns on two-step login and saves the recovery key, ending in the empty vault. Returns the recovery words too. */
export async function signUpToVault(page: Page, email = freshEmail('vault')): Promise<{ email: string; key: string; words: string[] }> {
  const account = await signUpToRecoveryKey(page, email);
  await confirmRecoveryWords(page, account.words);
  return account;
}

/** From /setup-mfa: turns on two-step login and saves the recovery key, ending in the empty vault. Returns the TOTP key. */
export async function finishSetup(page: Page): Promise<string> {
  const { key, words } = await turnOnTwoStep(page);
  await confirmRecoveryWords(page, words);
  return key;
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
export async function logIn(page: Page, email: string, key: string, at = Date.now() + 30_000, password = master) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(password);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input[name=code]').fill(totpCode(key, at));
  await page.getByRole('button', { name: 'Log in' }).click();
}

export const STEP_MS = 30_000;
export const stepOf = (ms: number) => Math.floor(ms / STEP_MS);

/**
 * A time inside a 30-second code step that no sign-in of this test has used yet (a code is
 * accepted only once), taken as the current step or the next, with at least 8 seconds left in
 * the current one so the code is still valid when the form is sent. Waits for a new step when
 * both are taken. The chosen step is marked used.
 */
export async function unusedCodeTime(page: Page, used: Set<number>): Promise<number> {
  for (;;) {
    const now = Date.now();
    const left = STEP_MS - (now % STEP_MS);
    if (left >= 8_000) {
      const step = [stepOf(now), stepOf(now) + 1].find((s) => !used.has(s));
      if (step !== undefined) {
        used.add(step);
        return step * STEP_MS + 1_000;
      }
    }
    await page.waitForTimeout(left + 250);
  }
}

/** The code steps from `since` to now: every step a sign-in in between may have used. */
export function codeStepsSince(since: number): Set<number> {
  const used = new Set<number>();
  for (let s = stepOf(since); s <= stepOf(Date.now()); s++) used.add(s);
  return used;
}
