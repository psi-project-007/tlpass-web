import { expect, test, type Page } from '@playwright/test';
import { signUpToVault, stubBreachCheck } from './helpers';

// TPASS-215 (TLP-030): open a website in a new tab with no referrer and no opener. Fake data only.

async function add(page: Page, name: string, url: string) {
  await page.getByRole('button', { name: '+ Add entry' }).click();
  const form = page.getByRole('dialog', { name: 'Add entry' });
  await form.locator('input[name=name]').fill(name);
  await form.locator('input[name=url]').fill(url);
  await form.locator('input[name=password]').fill('Fake-Site-Secret-1');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
}

test('Open shows only for http(s) and opens with no referrer and no opener', async ({ page, context }) => {
  test.setTimeout(120_000);
  await stubBreachCheck(page);
  // A fake site that reports what the new tab can see of TLPass.
  await context.route('https://site.example.test/**', (route) =>
    route.fulfill({
      contentType: 'text/html',
      body: '<!doctype html><title>Fake site</title><script>document.title = JSON.stringify({ referrer: document.referrer, opener: window.opener === null })</script>',
    }),
  );
  await signUpToVault(page);
  await add(page, 'Fake Site', 'https://site.example.test/login');
  await add(page, 'Script Link', 'javascript:alert(1)');

  // AC1: only the http(s) entry gets the button, in the list and in the view.
  await expect(page.locator('.row-item', { hasText: 'Script Link' }).getByRole('button', { name: /Open website/ })).toHaveCount(0);
  await page.locator('.row-item', { hasText: 'Script Link' }).locator('.row').click();
  await expect(page.getByTestId('entry-detail').getByRole('button', { name: 'Open website' })).toHaveCount(0);

  const row = page.locator('.row-item', { hasText: 'Fake Site' });
  await row.locator('.row').click();
  const detailOpen = page.getByTestId('entry-detail').getByRole('button', { name: 'Open website' });
  await expect(detailOpen).toBeVisible();

  // AC2: the new tab gets no referrer and no handle on the TLPass tab.
  for (const button of [detailOpen, row.getByRole('button', { name: 'Open website of Fake Site' })]) {
    const popup = context.waitForEvent('page');
    await button.click();
    const site = await popup;
    await site.waitForLoadState();
    expect(site.url()).toBe('https://site.example.test/login');
    await expect.poll(() => site.title()).toContain('referrer');
    expect(JSON.parse(await site.title())).toEqual({ referrer: '', opener: true });
    await site.close();
  }
  await expect(page.getByTestId('entry-detail')).toBeVisible();
});
