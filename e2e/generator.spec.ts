import { expect, test } from '@playwright/test';
import { signUpToVault, stubBreachCheck } from './helpers';

// TPASS-185 (TLP-023 AC6): generating makes no network request. Fake data only.

test('regenerating 20 times and changing options sends no request', async ({ page }) => {
  await stubBreachCheck(page);
  await signUpToVault(page);
  await page.getByRole('button', { name: 'Generator' }).click();
  const panel = page.locator('.panel', { has: page.getByRole('heading', { name: 'Password generator' }) });
  await expect(panel.getByTestId('generated-password')).toHaveText(/^.{20}$/);

  const requests: string[] = [];
  page.on('request', (r) => requests.push(r.url()));

  const seen = new Set<string>();
  for (let i = 0; i < 20; i++) {
    await panel.getByTitle('Generate another').click();
    seen.add((await panel.getByTestId('generated-password').textContent())!);
  }
  await panel.getByRole('slider').fill('64');
  await panel.getByLabel('No look-alikes').check();
  await panel.getByLabel('!@#').uncheck();
  await expect(panel.getByTestId('generated-password')).toHaveText(/^[A-Za-z0-9]{64}$/);

  expect(seen.size, 'distinct passwords from 20 regenerations').toBe(20);
  expect(requests.length, 'requests while generating').toBe(0);
});
