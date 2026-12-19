import { expect, test, type Page } from '@playwright/test';
import { master, signUpToVault, stubBreachCheck } from './helpers';

// TLP-016 (TPASS-171): nothing readable is left in browser storage, and a reopened page is locked.
// Runs against the offline build in CI and against dev with TLPASS_E2E_URL. The reopen check
// needs the Cognito refresh token, so on the offline build it expects the login page instead.
//
// Storage is inspected inside the browser. Only flags and counts come back to the test, so no
// token, key or stored value can reach an assertion message, a log or a report.

const tag = Math.random().toString(36).slice(2, 10);
const seeded = {
  name: `Storage-name-${tag}`,
  username: `storage-user-${tag}`,
  password: `Storage-pass-${tag}-9!`,
  notes: `Storage-notes-${tag}`,
};
const offline = !process.env.TLPASS_E2E_URL;
/** What src/storage/allowed.ts allows, plus the offline build's fake accounts. */
const allowedLocal = ['tlpass-device-id', 'tlpass-ui-preferences', ...(offline ? ['tlpass-offline-accounts'] : [])];
const allowedStores = ['auth'];

type Found = Record<string, boolean>;

export interface StorageReport {
  /** For each seeded label: is its value anywhere in any storage? */
  seededFound: Found;
  /** Is any "v1." ciphertext (entry, wrapped key) anywhere in any storage? */
  ciphertextFound: boolean;
  localStorageKeys: number;
  localStorageKeysOutsideAllowList: number;
  sessionStorageKeys: number;
  databasesOutsideAllowList: number;
  /** The tlpass database has exactly the allowed stores, no more and no fewer. */
  tlpassStoresExact: boolean;
  tlpassStoresOutsideAllowList: number;
  authKeys: number;
  /** Every key in the auth store is named like Amplify's refresh token key. */
  authKeysAreRefreshTokens: boolean;
  cacheEntries: number;
  serviceWorkers: number;
}

/** Inspects every browser storage in the page and returns only flags and counts. */
export function storageReport(page: Page, values: Record<string, string>): Promise<StorageReport> {
  return page.evaluate(
    async ({ values, allowedLocal, allowedStores }) => {
      const texts: string[] = [];
      const localKeys = Object.keys(localStorage);
      for (const k of localKeys) texts.push(k, localStorage.getItem(k) ?? '');
      for (const k of Object.keys(sessionStorage)) texts.push(k, sessionStorage.getItem(k) ?? '');

      let databasesOutsideAllowList = 0;
      let tlpassStores: string[] = [];
      let authKeys: string[] = [];
      for (const { name } of await indexedDB.databases()) {
        if (!name) continue;
        if (name !== 'tlpass') databasesOutsideAllowList++;
        const db = await new Promise<IDBDatabase>((resolve, reject) => {
          const req = indexedDB.open(name);
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
        const storeNames = [...db.objectStoreNames];
        if (name === 'tlpass') tlpassStores = storeNames;
        for (const storeName of storeNames) {
          const store = db.transaction(storeName).objectStore(storeName);
          const read = <T,>(req: IDBRequest<T>) => new Promise<T>((resolve) => (req.onsuccess = () => resolve(req.result)));
          const [keys, rows] = await Promise.all([read(store.getAllKeys()), read(store.getAll())]);
          if (name === 'tlpass' && storeName === 'auth') authKeys = keys.map(String);
          texts.push(JSON.stringify(keys), JSON.stringify(rows));
        }
        db.close();
      }

      let cacheEntries = 0;
      for (const cacheName of await caches.keys()) {
        const cache = await caches.open(cacheName);
        for (const req of await cache.keys()) {
          cacheEntries++;
          texts.push(req.url, (await (await cache.match(req))?.text()) ?? '');
        }
      }

      const all = texts.join('\n');
      const seededFound: Record<string, boolean> = {};
      for (const [label, value] of Object.entries(values)) seededFound[label] = all.includes(value);
      return {
        seededFound,
        ciphertextFound: all.includes('v1.'),
        localStorageKeys: localKeys.length,
        localStorageKeysOutsideAllowList: localKeys.filter((k) => !allowedLocal.includes(k)).length,
        sessionStorageKeys: Object.keys(sessionStorage).length,
        databasesOutsideAllowList,
        tlpassStoresExact: tlpassStores.length === allowedStores.length && allowedStores.every((s) => tlpassStores.includes(s)),
        tlpassStoresOutsideAllowList: tlpassStores.filter((s) => !allowedStores.includes(s)).length,
        authKeys: authKeys.length,
        authKeysAreRefreshTokens: authKeys.every((k) => /^CognitoIdentityServiceProvider\.[^.]+\..+\.refreshToken$/.test(k)),
        cacheEntries,
        serviceWorkers: (await navigator.serviceWorker.getRegistrations()).length,
      };
    },
    { values, allowedLocal, allowedStores },
  );
}

/** For each label: is its value in the page's HTML? Only the flags leave the browser. */
function pageContains(page: Page, values: Record<string, string>): Promise<Found> {
  return page.evaluate((values) => {
    const html = document.documentElement.outerHTML;
    return Object.fromEntries(Object.entries(values).map(([label, value]) => [label, html.includes(value)]));
  }, values);
}

/** The allow-list, asserted field by field with labels only. */
function expectAllowedStorage(report: StorageReport, opts: { signedIn: boolean }) {
  for (const [label, found] of Object.entries(report.seededFound)) expect(found, `seeded ${label} found in storage`).toBe(false);
  expect(report.ciphertextFound, 'v1. ciphertext found in storage').toBe(false);
  expect(report.localStorageKeysOutsideAllowList, 'localStorage keys outside the allow-list').toBe(0);
  expect(report.sessionStorageKeys, 'sessionStorage keys').toBe(0);
  expect(report.databasesOutsideAllowList, 'IndexedDB databases outside the allow-list').toBe(0);
  expect(report.tlpassStoresOutsideAllowList, 'tlpass IndexedDB stores outside the allow-list').toBe(0);
  expect(report.cacheEntries, 'Cache Storage entries').toBe(0);
  expect(report.serviceWorkers, 'service workers').toBe(0);
  if (opts.signedIn) {
    expect(report.tlpassStoresExact, 'tlpass IndexedDB has exactly the auth store').toBe(true);
    expect(report.authKeys, 'refresh tokens in tlpass/auth').toBe(1);
    expect(report.authKeysAreRefreshTokens, 'tlpass/auth holds only refresh token keys').toBe(true);
  }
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
  expect((await pageContains(page, { password: seeded.password })).password, 'revealed password shown').toBe(true);
  // A search keeps its text in memory only.
  await page.getByRole('searchbox', { name: 'Search' }).fill(seeded.name);

  const report = await storageReport(page, seeded);
  // The offline build keeps no Cognito token; its fake accounts are allowed in localStorage.
  expectAllowedStorage(report, { signedIn: !offline });
  // On dev only this browser's device id (TLP-010) may be in localStorage.
  if (!offline) expect(report.localStorageKeys, 'localStorage keys').toBeLessThanOrEqual(1);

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
  for (const [label, found] of Object.entries(await pageContains(reopened, seeded))) {
    expect(found, `seeded ${label} on the reopened page`).toBe(false);
  }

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

/** Plants a sentinel token and value in every kind of storage, outside the allow-list. */
async function plantSentinels(page: Page, sentinel: string) {
  await page.evaluate(async (sentinel) => {
    localStorage.setItem('planted-key', sentinel);
    sessionStorage.setItem('planted-key', sentinel);
    await new Promise<void>((resolve, reject) => {
      // A newer version of the portal's own database, with the auth store and one extra store.
      const req = indexedDB.open('tlpass', 99);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('auth')) db.createObjectStore('auth');
        db.createObjectStore('planted');
      };
      req.onsuccess = () => {
        const db = req.result;
        const tx = db.transaction(['auth', 'planted'], 'readwrite');
        tx.objectStore('auth').put(sentinel, `CognitoIdentityServiceProvider.client.user.refreshToken`);
        tx.objectStore('auth').put(sentinel, 'not-a-token-key');
        tx.objectStore('planted').put(sentinel, 'k');
        tx.oncomplete = () => (db.close(), resolve());
        tx.onerror = () => reject(tx.error);
      };
      req.onerror = () => reject(req.error);
    });
    const cache = await caches.open('planted');
    await cache.put(`/planted?${sentinel}`, new Response(sentinel));
  }, sentinel);
}

test('the storage report never carries stored content, even when the allow-list is broken', async ({ page }) => {
  const sentinel = `SENTINEL-${tag}-eyJraWQiOiJmYWtlLXRva2VuIn0`;
  await page.goto('/login');
  await plantSentinels(page, sentinel);

  const report = await storageReport(page, { sentinel });
  // Every planted item is detected...
  expect(report.seededFound.sentinel, 'sentinel detected').toBe(true);
  expect(report.localStorageKeysOutsideAllowList, 'planted localStorage key detected').toBe(1);
  expect(report.sessionStorageKeys, 'planted sessionStorage key detected').toBe(1);
  expect(report.tlpassStoresExact, 'extra tlpass store detected').toBe(false);
  expect(report.tlpassStoresOutsideAllowList, 'extra tlpass store counted').toBe(1);
  expect(report.authKeys, 'auth keys counted').toBe(2);
  expect(report.authKeysAreRefreshTokens, 'non-token key in auth detected').toBe(false);
  expect(report.cacheEntries, 'planted cache entry detected').toBe(1);
  // ...but what comes back from the browser holds no stored content at all.
  expect(JSON.stringify(report).includes(sentinel), 'sentinel in the report').toBe(false);
  expect(JSON.stringify(report).includes('SENTINEL'), 'sentinel prefix in the report').toBe(false);
});

test('a failing allow-list check reports labels only, never the stored content', async ({ page }) => {
  const sentinel = `SENTINEL-${tag}-eyJraWQiOiJmYWtlLXRva2VuIn0`;
  await page.goto('/login');
  await plantSentinels(page, sentinel);
  // The report is complete before the check runs; only the check itself is expected to throw.
  const report = await storageReport(page, { sentinel });
  let message = '';
  try {
    expectAllowedStorage(report, { signedIn: true });
  } catch (err) {
    message = `${(err as Error).message}\n${(err as Error).stack ?? ''}`;
  }
  expect(message.length > 0, 'the allow-list check failed').toBe(true);
  expect(message.includes('seeded sentinel found in storage'), 'the failure names its label').toBe(true);
  expect(message.includes(sentinel), 'the sentinel is in the failure message').toBe(false);
});
