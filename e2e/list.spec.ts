import { expect, test } from '@playwright/test';
import { master, signUpToVault, stubBreachCheck } from './helpers';
import { captureApiSession, encryptedRecords, fakeEntries, seedEntries, serveExtraItems, vaultKeyFor } from './seed';

// TPASS-189 (TLP-024): the entry list with 1,000 fake entries.

const COUNT = 1_000;
/** Saved through the API for real; the rest are added to the GET /items response. */
const POSTED = 10;

test('an empty vault shows the add guide', async ({ page }) => {
  await stubBreachCheck(page);
  await signUpToVault(page);
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Add your first entry' })).toBeVisible();
});

test('1,000 entries: rows, sorting, no passwords, list within 2 seconds, only our API and Cognito', async ({ page }) => {
  test.setTimeout(180_000);
  await stubBreachCheck(page);
  const { email } = await signUpToVault(page);

  // A key derived in the test, like the portal does. The first entries go through POST /items;
  // the rest are encrypted the same way and served in the GET /items response.
  const session = captureApiSession(page, email);
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();
  const api = await session;
  const entries = fakeEntries(COUNT);
  const vaultKey = await vaultKeyFor(api, email);
  await seedEntries(api, vaultKey, entries.slice(0, POSTED));
  await serveExtraItems(page, await encryptedRecords(api, vaultKey, entries.slice(POSTED)));

  // Every request host from here on.
  const hosts = new Set<string>();
  page.on('request', (r) => hosts.add(new URL(r.url()).host));

  // AC3: unlock to visible list.
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill(master);
  const listed = page.waitForResponse((r) => r.request().method() === 'GET' && new URL(r.url()).pathname.endsWith('/items'));
  const clicked = Date.now();
  await page.getByRole('button', { name: 'Unlock' }).click();
  const listedAt = await listed.then(() => Date.now());
  await expect(page.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText(String(COUNT), { timeout: 20_000 });
  await expect(page.locator('.row').first()).toBeVisible();
  const shownAt = Date.now();
  const timing = { unlockToList: shownAt - clicked, itemsResponseToList: shownAt - listedAt };
  console.log(`TPASS-189 timing (ms): ${JSON.stringify(timing)}`);
  expect(timing.unlockToList, 'Unlock click to visible list (ms)').toBeLessThan(2_000);

  // AC1: name, username, domain and category; no password anywhere in the page text.
  await expect(page.locator('.row').first()).toContainText('Fake site 0001');
  await expect(page.locator('.row').first()).toContainText('user0001@example.test · site0001.example.test · Email');
  const text = await page.locator('body').innerText();
  const html = await page.content();
  expect(entries.some((e) => text.includes(e.password)), 'a password in the page text').toBe(false);
  expect(entries.some((e) => html.includes(e.password)), 'a password in the page HTML').toBe(false);

  // Scrolls to the end.
  await page.locator('.row', { hasText: 'Fake site 1000' }).scrollIntoViewIfNeeded();
  await expect(page.locator('.row', { hasText: 'Fake site 1000' })).toBeInViewport();

  // AC2: the three sort orders. 1000 changed last; only 0500 was used.
  const first = () => page.locator('.row .row-title').first();
  await expect(first()).toHaveText('Fake site 0001');
  await page.getByLabel('Sort by').selectOption('changed');
  await expect(first()).toHaveText('Fake site 1000');
  await page.getByLabel('Sort by').selectOption('used');
  await expect(first()).toHaveText('Fake site 0500');
  await page.getByLabel('Sort by').selectOption('name');
  await expect(first()).toHaveText('Fake site 0001');

  // AC5: only our API, Cognito and the portal itself.
  const apiHost = new URL(api.base).host;
  const portalHost = new URL(page.url()).host;
  const unexpected = [...hosts].filter((h) => h !== apiHost && h !== portalHost && !/^cognito-idp\.[a-z0-9-]+\.amazonaws\.com$/.test(h));
  expect(unexpected, 'other hosts contacted').toEqual([]);
});
