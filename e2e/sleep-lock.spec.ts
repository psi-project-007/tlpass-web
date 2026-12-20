import { expect, test, type Page } from '@playwright/test';
import { signUpToVault, stubBreachCheck } from './helpers';

// TPASS-173 (TLP-017): lock when the device sleeps or the tab stays hidden for 15 minutes.
// Sleep is a clock jump with no timer running (fastForward); hidden is emulated on the page.
// Fake data only.

const MIN = 60_000;
const lockedHeading = (page: Page) => page.getByRole('heading', { name: 'Vault locked' });
const vaultHeading = (page: Page) => page.getByRole('heading', { name: 'Your vault is empty' });

/** Makes the page report hidden or visible, as switching tabs does, and fires visibilitychange. */
async function setHidden(page: Page, hidden: boolean) {
  await page.evaluate((h) => {
    Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (h ? 'hidden' : 'visible') });
    Object.defineProperty(document, 'hidden', { configurable: true, get: () => h });
    document.dispatchEvent(new Event('visibilitychange'));
  }, hidden);
}

/** Sets the auto-lock to 60 minutes, so only the sleep lock can lock during the test. */
async function longAutoLock(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click();
  const saved = page.waitForResponse((r) => r.url().endsWith('/profile/settings') && r.request().method() === 'PUT');
  await page.getByRole('combobox', { name: /Lock after inactivity/ }).selectOption('60');
  await saved;
  await page.getByRole('button', { name: 'Back to vault' }).click();
  await expect(vaultHeading(page)).toBeVisible();
}

test.beforeEach(async ({ page }) => {
  await page.clock.install();
  await stubBreachCheck(page);
  await signUpToVault(page);
  await longAutoLock(page);
});

test('a 31-second sleep locks the vault (AC1)', async ({ page }) => {
  await page.clock.runFor(MIN);
  await expect(vaultHeading(page)).toBeVisible();
  await page.clock.fastForward(31_000);
  await page.clock.runFor(5_000);
  await expect(lockedHeading(page)).toBeVisible();
  await expect(page).toHaveURL(/\/unlock$/);
});

test('3 minutes in another tab keeps it unlocked, and 15 minutes hidden locks it (AC2, AC3)', async ({ page }) => {
  await setHidden(page, true);
  await page.clock.runFor(3 * MIN);
  await setHidden(page, false);
  await expect(vaultHeading(page)).toBeVisible();

  await setHidden(page, true);
  await page.clock.runFor(15 * MIN);
  await setHidden(page, false);
  await expect(lockedHeading(page)).toBeVisible();
});

test('on by default, and turned off a sleep does not lock (AC4)', async ({ page }) => {
  await page.getByRole('button', { name: 'Settings' }).click();
  const box = page.getByRole('checkbox', { name: 'Lock when my device sleeps' });
  await expect(box).toBeChecked();
  const saved = page.waitForResponse((r) => r.url().endsWith('/profile/settings') && r.request().method() === 'PUT');
  // The switch shows the stored value, so it turns off once the save comes back.
  await box.click();
  expect(JSON.parse((await saved).request().postData()!)).toEqual({ autoLockMinutes: 60, lockOnSleep: false });
  await expect(box).not.toBeChecked();
  await page.getByRole('button', { name: 'Back to vault' }).click();

  await page.clock.fastForward(5 * MIN);
  await page.clock.runFor(5_000);
  await expect(vaultHeading(page)).toBeVisible();
  await setHidden(page, true);
  await page.clock.runFor(16 * MIN);
  await setHidden(page, false);
  await expect(vaultHeading(page)).toBeVisible();
});
