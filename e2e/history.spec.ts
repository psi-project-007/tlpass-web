import { expect, test, type Page } from '@playwright/test';
import { signUpToVault, stubBreachCheck } from './helpers';

// TPASS-207 (TLP-030): password history. The 30-day expiry runs on a fixed clock in Vitest
// (src/vault/entry.test.ts, save.test.ts). Fake data only.

const isPut = (r: { request(): { method(): string }; url(): string }) => r.request().method() === 'PUT' && /\/items\/[0-9a-f-]+$/.test(r.url());

async function changePassword(page: Page, password: string) {
  await page.getByRole('button', { name: 'Edit' }).click();
  const form = page.getByRole('dialog', { name: 'Edit entry' });
  await form.locator('[name=password]').fill(password);
  const put = page.waitForResponse((r) => isPut(r) && r.ok());
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
  return JSON.parse((await put).request().postData()!) as { data: string };
}

test('history keeps the last 3 passwords hidden, with reveal and copy, inside the encrypted data', async ({ page, context }) => {
  await stubBreachCheck(page);
  await context.grantPermissions(['clipboard-read', 'clipboard-write']);
  await signUpToVault(page);
  await page.getByRole('button', { name: '+ Add entry' }).click();
  const add = page.getByRole('dialog', { name: 'Add entry' });
  await add.locator('input[name=name]').fill('Fake Mail');
  await add.locator('input[name=password]').fill('Fake-Pass-1');
  await add.getByRole('button', { name: 'Save' }).click();
  await page.locator('.row', { hasText: 'Fake Mail' }).click();

  // AC1: after 4 changes the history holds the last 3 previous passwords.
  let body = { data: '' };
  for (let i = 2; i <= 5; i++) body = await changePassword(page, `Fake-Pass-${i}`);
  const history = page.getByTestId('password-history');
  await expect(history.getByTestId('history-password')).toHaveCount(3);

  // AC3: hidden by default; reveal and copy work.
  await expect(history).not.toContainText('Fake-Pass');
  await history.getByRole('button', { name: /^Reveal/ }).first().click();
  await expect(history.getByTestId('history-password').first()).toHaveText('Fake-Pass-4');
  await history.getByRole('button', { name: /^Copy/ }).nth(2).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe('Fake-Pass-2');
  await expect(history).not.toContainText('Fake-Pass-1');

  // AC4: what is sent for storage has no readable history.
  expect(body.data).not.toMatch(/Fake-Pass|history/);
  expect(Object.keys(body).sort()).toEqual(['data', 'id', 'lastChangedAt', 'priority', 'version']);
});
