import { expect, test, type Page } from '@playwright/test';
import { signUpToVault, stubBreachCheck } from './helpers';

// TPASS-204 (TLP-029): delete an entry and restore it. Fake data only.

async function add(page: Page, name: string, fields: Record<string, string>) {
  await page.getByRole('button', { name: '+ Add entry' }).click();
  const form = page.getByRole('dialog', { name: 'Add entry' });
  await form.locator('input[name=name]').fill(name);
  for (const [field, value] of Object.entries(fields)) await form.locator(`[name=${field}]`).fill(value);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
}

const confirmDialog = (page: Page, title: string) => page.getByRole('alertdialog', { name: title });

test('delete asks first, restore keeps every field, delete forever and empty Trash ask first, expired Trash is hidden', async ({ page }) => {
  await stubBreachCheck(page);
  await signUpToVault(page);
  const fields = { url: 'mail.example.test', username: 'demo@example.test', password: 'Fake-Pass-1', notes: 'fake note' };
  await add(page, 'Fake Mail', fields);
  await add(page, 'Old Fake', { password: 'Fake-Pass-2' });
  await add(page, 'Spare Fake', { password: 'Fake-Pass-3' });
  const detail = page.getByTestId('entry-detail');
  await page.locator('.row', { hasText: 'Fake Mail' }).click();
  const before = await detail.innerText();

  // AC1: delete asks, Cancel keeps the entry, confirming moves it to Trash.
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await confirmDialog(page, 'Move to Trash?').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.row', { hasText: 'Fake Mail' })).toBeVisible();
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await confirmDialog(page, 'Move to Trash?').getByRole('button', { name: 'Move to Trash' }).click();
  await expect(page.locator('.row', { hasText: 'Fake Mail' })).toHaveCount(0);
  await page.getByRole('button', { name: /^Trash/ }).click();
  await expect(page.locator('.row', { hasText: 'Fake Mail' })).toContainText('30 days left');

  // AC2: restore, every field unchanged.
  await page.locator('.row', { hasText: 'Fake Mail' }).click();
  await page.getByRole('button', { name: 'Restore' }).click();
  await page.getByRole('button', { name: /^All entries/ }).click();
  await page.locator('.row', { hasText: 'Fake Mail' }).click();
  await page.getByRole('button', { name: 'Reveal' }).click();
  await expect(page.getByTestId('entry-password')).toHaveText('Fake-Pass-1');
  await page.getByRole('button', { name: 'Hide' }).click();
  expect(await detail.innerText(), 'entry after restore').toBe(before);

  // AC3: delete forever, with a confirm.
  for (const name of ['Old Fake', 'Spare Fake']) {
    await page.getByRole('button', { name: /^All entries/ }).click();
    await page.locator('.row', { hasText: name }).click();
    await page.getByRole('button', { name: 'Move to Trash' }).click();
    await confirmDialog(page, 'Move to Trash?').getByRole('button', { name: 'Move to Trash' }).click();
    await expect(page.locator('.row', { hasText: name })).toHaveCount(0);
  }
  await page.getByRole('button', { name: /^Trash/ }).click();
  await page.locator('.row', { hasText: 'Old Fake' }).click();
  await page.getByRole('button', { name: 'Delete for good' }).click();
  await confirmDialog(page, 'Delete for good?').getByRole('button', { name: 'Delete for good' }).click();
  await expect(page.getByRole('status')).toContainText('Entry deleted for good.');
  await expect(page.locator('.row', { hasText: 'Old Fake' })).toHaveCount(0);

  // AC3: empty Trash, with a confirm.
  await page.getByRole('button', { name: 'Empty Trash' }).click();
  await confirmDialog(page, 'Empty Trash?').getByRole('button', { name: 'Cancel' }).click();
  await expect(page.locator('.row', { hasText: 'Spare Fake' })).toBeVisible();
  await page.getByRole('button', { name: 'Empty Trash' }).click();
  await confirmDialog(page, 'Empty Trash?').getByRole('button', { name: 'Empty Trash' }).click();
  await expect(page.getByText('Trash is empty.')).toBeVisible();

  // AC4: a Trash record past purgeAt (TTL not run yet) is hidden at once. The API's copy of
  // Fake Mail is served as if it had gone to Trash 31 days ago.
  await page.route(/\/items$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const json = (await response.json()) as { items: Record<string, unknown>[] };
    const items = json.items.map((it) => ({ ...it, deletedAt: '2026-01-01T00:00:00Z', purgeAt: '2026-01-31T00:00:00Z' }));
    await route.fulfill({ response, json: { ...json, items } });
  });
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill('Correct-Horse-Battery-42');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText('0', { timeout: 20_000 });
  await expect(page.locator('.nav', { hasText: /^Trash/ }).locator('.count')).toHaveText('0');
});
