import { expect, test, type Page } from '@playwright/test';
import { signUpToVault, stubBreachCheck } from './helpers';

// TPASS-193 (TLP-026): view an entry and reveal its password. Fake data only.

const DOTS = '•'.repeat(12);

async function add(page: Page, name: string, password: string, extra: { url?: string; username?: string; notes?: string } = {}) {
  await page.getByRole('button', { name: '+ Add entry' }).click();
  const form = page.getByRole('dialog', { name: 'Add entry' });
  await form.locator('input[name=name]').fill(name);
  if (extra.url) await form.locator('input[name=url]').fill(extra.url);
  if (extra.username) await form.locator('input[name=username]').fill(extra.username);
  if (extra.notes) await form.locator('textarea[name=notes]').fill(extra.notes);
  await form.locator('input[name=password]').fill(password);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
}

test('an entry shows every field, reveals on demand and hides after 30 seconds or on leaving', async ({ page }) => {
  await page.clock.install();
  await stubBreachCheck(page);
  await signUpToVault(page);
  await add(page, 'Fake Mail', 'Fake-Mail-Secret-1', { url: 'mail.example.test', username: 'demo@example.test', notes: 'fake note' });
  await add(page, 'Other Fake', 'Fake-Other-Secret-2');

  const detail = page.getByTestId('entry-detail');
  const password = page.getByTestId('entry-password');
  const revealed = async () => (await page.content()).includes('Fake-Mail-Secret-1');

  // AC1: every field, the password as dots and not in the page.
  await page.locator('.row', { hasText: 'Fake Mail' }).click();
  for (const text of ['Fake Mail', 'Other', 'mail.example.test', 'demo@example.test', 'fake note']) await expect(detail).toContainText(text);
  await expect(password).toHaveText(DOTS);
  expect(await revealed(), 'password in the page while hidden').toBe(false);

  // AC2: one click reveals, another hides.
  await page.getByRole('button', { name: 'Reveal' }).click();
  await expect(password).toHaveText('Fake-Mail-Secret-1');
  await page.getByRole('button', { name: 'Hide' }).click();
  await expect(password).toHaveText(DOTS);

  // AC3: hidden again after 30 seconds.
  await page.getByRole('button', { name: 'Reveal' }).click();
  // runFor fires every timer on the way, as an awake device would; a fastForward jump past the
  // last 5-second beat looks like a 30-second sleep and locks the vault (TLP-017).
  await page.clock.runFor(29_000);
  await expect(password).toHaveText('Fake-Mail-Secret-1');
  await page.clock.runFor(1_000);
  await expect(password).toHaveText(DOTS);
  expect(await revealed(), 'password in the page after 30 seconds').toBe(false);

  // AC3: hidden when leaving the entry.
  await page.getByRole('button', { name: 'Reveal' }).click();
  await expect(password).toHaveText('Fake-Mail-Secret-1');
  await page.locator('.row', { hasText: 'Other Fake' }).click();
  expect(await revealed(), 'password in the page after leaving').toBe(false);
  await page.locator('.row', { hasText: 'Fake Mail' }).click();
  await expect(password).toHaveText(DOTS);

  // AC4: 'Password last changed' with today's date.
  const today = await page.evaluate(() => new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }));
  await expect(detail).toContainText(`Password last changed ${today}`);
});
