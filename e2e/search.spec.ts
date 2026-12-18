import { expect, test } from '@playwright/test';
import { stubBreachCheck } from './helpers';
import { fakeEntries, vaultWithEntries } from './seed';

// TPASS-191 (TLP-025): search and category filter over 1,000 fake entries.

test('search filters by name, link and username, combines with a category, stays local and is fast', async ({ page }) => {
  test.setTimeout(180_000);
  await stubBreachCheck(page);
  await vaultWithEntries(page, fakeEntries(1_000));
  const search = page.getByLabel('Search');
  const rows = page.locator('.row');

  // AC4: '/' focuses the search box.
  await page.locator('body').click();
  await page.keyboard.press('/');
  await expect(search).toBeFocused();

  // Every request from here on, to check none carries the search words.
  const sent: string[] = [];
  page.on('request', (r) => sent.push(`${r.url()}\n${r.postData() ?? ''}`));

  // AC1: partial name, link and username.
  await search.fill('site 0042');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Fake site 0042');
  await search.fill('site0137.example');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Fake site 0137');
  await search.fill('USER0999@');
  await expect(rows).toHaveCount(1);
  await expect(rows.first()).toContainText('Fake site 0999');

  // AC2: one category combined with search. Entry n has category n % 6; Banking is index 1.
  await search.fill('');
  await page.getByRole('button', { name: /^Banking/ }).click();
  await expect(rows).toHaveCount(167);
  await search.fill('site 00');
  await expect(rows).toHaveCount(17);
  await expect(page.locator('.row', { hasText: 'Fake site 0002' })).toBeVisible();
  await expect(page.locator('.row', { hasText: 'Fake site 0001' })).toHaveCount(0);

  // AC5: results update within 100 ms of a keystroke with 1,000 entries.
  await page.getByRole('button', { name: /^All entries/ }).click();
  await search.fill('');
  await expect(rows).toHaveCount(1_000);
  const ms = await page.evaluate(async () => {
    const input = document.querySelector<HTMLInputElement>('input[aria-label=Search]')!;
    const list = document.querySelector('section[aria-label=Entries] ul')!;
    const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
    const times: number[] = [];
    for (const q of ['site01', 'site012', 'site0123', 'site05', 'site055', 'site0555']) {
      const changed = new Promise<void>((resolve) => {
        const observer = new MutationObserver(() => (observer.disconnect(), resolve()));
        observer.observe(list, { childList: true, subtree: true });
        setTimeout(() => (observer.disconnect(), resolve()), 1_000);
      });
      const start = performance.now();
      setValue.call(input, q);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      await changed;
      times.push(performance.now() - start);
    }
    return Math.max(...times);
  });
  console.log(`TPASS-191 slowest update (ms): ${ms.toFixed(1)}`);
  expect(ms, 'slowest keystroke to list update (ms)').toBeLessThan(100);

  // AC3: no request carries a search word.
  const words = ['site 0042', 'site0137', 'user0999', 'site 00', 'site0555'];
  expect(words.filter((w) => sent.some((s) => s.toLowerCase().includes(w))), 'search words in requests').toEqual([]);
});
