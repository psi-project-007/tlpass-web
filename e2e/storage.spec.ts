import { expect, test, type Page } from '@playwright/test';
import { master, signUpToVault, stubBreachCheck } from './helpers';

// TLP-016 (TPASS-171): nothing readable is left in browser storage, and a reopened page is locked.
// Runs against the offline build in CI and against dev with TLPASS_E2E_URL. The reopen check
// needs the Cognito refresh token, so on the offline build it expects the login page instead.

const tag = Math.random().toString(36).slice(2, 10);
const seeded = {
  name: `Storage-name-${tag}`,
  username: `storage-user-${tag}`,
  password: `Storage-pass-${tag}-9!`,
  notes: `Storage-notes-${tag}`,
};
const offline = !process.env.TLPASS_E2E_URL;

/** Everything the page can see in localStorage, sessionStorage, IndexedDB and Cache Storage, as text. */
async function dumpStorage(page: Page) {
  return page.evaluate(async () => {
    const out: Record<string, unknown> = {
      localStorage: { ...localStorage },
      sessionStorage: { ...sessionStorage },
      indexedDB: {},
      cacheStorage: {},
      serviceWorkers: (await navigator.serviceWorker.getRegistrations()).length,
    };
    const dbs: Record<string, unknown> = {};
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(name);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const stores: Record<string, unknown> = {};
      for (const storeName of [...db.objectStoreNames]) {
        const store = db.transaction(storeName).objectStore(storeName);
        const [keys, values] = await Promise.all(
          [store.getAllKeys(), store.getAll()].map(
            (req) => new Promise<unknown[]>((resolve) => (req.onsuccess = () => resolve(req.result as unknown[]))),
          ),
        );
        stores[storeName] = { keys, values };
      }
      db.close();
      dbs[name] = stores;
    }
    out.indexedDB = dbs;
    const cacheDump: Record<string, string[]> = {};
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      cacheDump[name] = await Promise.all((await cache.keys()).map(async (req) => `${req.url}\n${await (await cache.match(req))!.text()}`));
    }
    out.cacheStorage = cacheDump;
    return out;
  });
}

test('browser storage holds no vault data after adding and viewing entries, and reopening shows a locked page', async ({ context }) => {
  const page = await context.newPage();
  await stubBreachCheck(page);
  await signUpToVault(page);

  // Add an entry with every field, then view it with the password revealed.
  await page.getByRole('button', { name: '+ Add entry' }).click();
  await page.locator('input[name=name]').fill(seeded.name);
  await page.locator('input[name=username]').fill(seeded.username);
  await page.locator('input[name=password]').fill(seeded.password);
  await page.locator('textarea[name=notes]').fill(seeded.notes);
  await page.getByRole('button', { name: 'Save' }).click();
  await page.locator('.row', { hasText: seeded.name }).click();
  await page.getByRole('button', { name: 'Reveal' }).click();
  await expect(page.getByText(seeded.password)).toBeVisible();
  // A search keeps its text in memory only.
  await page.getByRole('searchbox', { name: 'Search' }).fill(seeded.name);

  const dump = await dumpStorage(page);
  const text = JSON.stringify(dump);
  for (const value of Object.values(seeded)) expect(text, `storage contains ${value}`).not.toContain(value);
  // No ciphertext blob, wrapped key or encrypted entry either (they all start with "v1.").
  expect(text).not.toContain('v1.');
  expect(dump.sessionStorage).toEqual({});
  expect(dump.cacheStorage).toEqual({});
  expect(dump.serviceWorkers).toBe(0);
  const idb = dump.indexedDB as Record<string, Record<string, { keys: string[] }>>;
  if (offline) {
    // The offline build's fake login keeps its test accounts, and no token.
    expect(Object.keys(dump.localStorage as object)).toEqual(['tlpass-offline-accounts']);
  } else {
    expect(dump.localStorage).toEqual({});
    expect(Object.keys(idb)).toEqual(['tlpass']);
    expect(idb.tlpass.auth.keys).toHaveLength(1);
    expect(idb.tlpass.auth.keys[0]).toMatch(/^CognitoIdentityServiceProvider\.[^.]+\..+\.refreshToken$/);
  }

  // Close the page and open the portal again in the same browser.
  await page.close();
  const reopened = await context.newPage();
  await reopened.goto('/vault');
  if (offline) {
    await expect(reopened).toHaveURL(/\/login$/, { timeout: 30_000 });
  } else {
    await expect(reopened.getByRole('heading', { name: 'Vault locked' })).toBeVisible({ timeout: 30_000 });
    await expect(reopened).toHaveURL(/\/unlock$/);
  }
  const html = await reopened.content();
  for (const value of Object.values(seeded)) expect(html).not.toContain(value);

  if (!offline) {
    // The master password alone opens the vault again.
    await reopened.locator('input[name=master]').fill(master);
    await reopened.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(reopened.locator('.row', { hasText: seeded.name })).toBeVisible({ timeout: 30_000 });
  }
});

test('without a refresh token, reopening shows the login page', async ({ page }) => {
  await page.goto('/vault');
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Log in', level: 1 })).toBeVisible();
});
