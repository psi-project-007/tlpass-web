import { expect, test, type Page } from '@playwright/test';
import { freshEmail, logIn, master, signUpToVault, stubBreachCheck } from './helpers';

// TLP-015 auto-lock (TPASS-168). Time is moved with Playwright's clock, never waited for. runFor runs
// every timer on the way (an idle, awake device); a fastForward jump would look like sleep (TLP-017).
// Runs against the offline build in CI and against dev with TLPASS_E2E_URL.

const MIN = 60_000;
const lockedHeading = (page: Page) => page.getByRole('heading', { name: 'Vault locked' });
const warning = (page: Page) => page.getByRole('alertdialog', { name: 'Auto-lock warning' });
const vaultHeading = (page: Page) => page.getByRole('heading', { name: 'Your vault is empty' });

/**
 * Starts listening on this page for the next activity message from another tab, and returns a
 * function that waits for it. The listener exists before this resolves, so an activity sent
 * afterwards is never missed.
 */
async function listenForActivity(page: Page): Promise<() => Promise<void>> {
  await page.evaluate(() => {
    (window as unknown as { activitySeen: Promise<void> }).activitySeen = new Promise<void>((resolve) => {
      const channel = new BroadcastChannel('tlpass');
      channel.onmessage = (event) => {
        if (event.data?.type === 'activity') {
          channel.close();
          resolve();
        }
      };
    });
  });
  return () => page.evaluate(() => (window as unknown as { activitySeen: Promise<void> }).activitySeen);
}

test('with the default 5 minutes, a warning shows first, a key press resets the timer, and then it locks', async ({ page }) => {
  await page.clock.install();
  await stubBreachCheck(page);
  await signUpToVault(page);

  // 4 min 25 s idle: no warning yet.
  await page.clock.runFor(4 * MIN + 25_000);
  await expect(vaultHeading(page)).toBeVisible();
  await expect(warning(page)).toHaveCount(0);

  // 4 min 31 s idle: the warning counts down the last 30 seconds.
  await page.clock.runFor(6_000);
  await expect(warning(page)).toBeVisible();
  await expect(warning(page)).toContainText(/locks in \d+ seconds/);

  // A key press resets the timer and hides the warning.
  await page.keyboard.press('Shift');
  await expect(warning(page)).toHaveCount(0);
  await page.clock.runFor(4 * MIN);
  await expect(vaultHeading(page)).toBeVisible();
  await expect(warning(page)).toHaveCount(0);

  // 5 minutes after the key press, the vault is locked.
  await page.clock.runFor(MIN + 1_000);
  await expect(lockedHeading(page)).toBeVisible();
  await expect(page).toHaveURL(/\/unlock$/);
});

test('activity in one tab keeps the other tab unlocked', async ({ context }) => {
  await context.clock.install();
  const first = await context.newPage();
  await stubBreachCheck(first);
  const account = await signUpToVault(first, freshEmail('idle-tabs'));
  const second = await context.newPage();
  await logIn(second, account.email, account.key);
  await expect(vaultHeading(second)).toBeVisible({ timeout: 30_000 });

  await context.clock.runFor(3 * MIN);
  // Activity in the first tab only, seen by the second tab.
  const seen = await listenForActivity(second);
  await first.keyboard.press('Shift');
  await seen();

  // 3 more minutes: 6 minutes since the second tab was used, but only 3 since the first.
  await context.clock.runFor(3 * MIN);
  for (const page of [first, second]) {
    await expect(vaultHeading(page)).toBeVisible();
    await expect(warning(page)).toHaveCount(0);
  }

  // 5 minutes after the last activity in any tab, both tabs lock.
  await context.clock.runFor(2 * MIN + 1_000);
  for (const page of [first, second]) await expect(lockedHeading(page)).toBeVisible();
});

test('a new period saved on one device applies on another after its next unlock', async ({ browser }) => {
  const one = await browser.newContext();
  const two = await browser.newContext();
  try {
    // Device one signs up; device two logs in with the default 5 minutes.
    const a = await one.newPage();
    await stubBreachCheck(a);
    const account = await signUpToVault(a, freshEmail('idle-settings'));
    // The offline build keeps its fake accounts in localStorage; carry them to the second device.
    const offlineAccounts = await a.evaluate(() => localStorage.getItem('tlpass-offline-accounts'));
    if (offlineAccounts) {
      await two.addInitScript((value) => localStorage.setItem('tlpass-offline-accounts', value), offlineAccounts);
    }
    await two.clock.install();
    const b = await two.newPage();
    await logIn(b, account.email, account.key);
    await expect(vaultHeading(b)).toBeVisible({ timeout: 30_000 });

    // Device one chooses 15 minutes.
    await a.getByRole('button', { name: 'Settings' }).click();
    await expect(a).toHaveURL(/\/settings$/);
    const select = a.getByRole('combobox', { name: /Lock after inactivity/ });
    await expect(select).toHaveValue('5');
    const saved = a.waitForResponse((r) => r.url().endsWith('/profile/settings') && r.request().method() === 'PUT');
    await select.selectOption('15');
    expect((await saved).status()).toBe(200);
    await expect(a.getByRole('status')).toContainText('Saved.');

    // Device two locks and unlocks, which loads the new period.
    await b.getByRole('button', { name: 'Lock', exact: true }).click();
    await expect(lockedHeading(b)).toBeVisible();
    const profile = b.waitForResponse((r) => r.url().endsWith('/profile') && r.request().method() === 'GET');
    await b.locator('input[name=master]').fill(master);
    await b.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(vaultHeading(b)).toBeVisible();
    await profile;
    await b.getByRole('button', { name: 'Settings' }).click();
    await expect(b.getByRole('combobox', { name: /Lock after inactivity/ })).toHaveValue('15');

    // 6 idle minutes: still unlocked, which 5 minutes would not allow.
    await b.clock.runFor(6 * MIN);
    await expect(b).toHaveURL(/\/settings$/);
    await expect(warning(b)).toHaveCount(0);

    // At 15 minutes it locks.
    await b.clock.runFor(9 * MIN + 1_000);
    await expect(lockedHeading(b)).toBeVisible();
  } finally {
    await one.close();
    await two.close();
  }
});
