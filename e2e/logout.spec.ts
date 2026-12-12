import { expect, test, type Page } from '@playwright/test';
import { freshEmail, master, signUpToVault, stubBreachCheck, totpCode } from './helpers';

// TLP-006 logout (TPASS-144). Runs against the offline build in CI and against dev with
// TLPASS_E2E_URL. The refresh token check needs real Cognito, so it runs on dev only.

const onDev = Boolean(process.env.TLPASS_E2E_URL);
const region = process.env.TLPASS_E2E_REGION ?? 'eu-central-1';

/** Adds an entry with a name that appears nowhere else, so it can be looked for afterwards. */
async function addEntry(page: Page): Promise<string> {
  const name = `Logout-check-${Math.random().toString(36).slice(2, 10)}`;
  await page.getByRole('button', { name: '+ Add entry' }).click();
  await page.locator('input[name=name]').fill(name);
  await page.locator('input[name=password]').fill('Sample-Pass-For-Logout-1');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.row', { hasText: name })).toBeVisible();
  return name;
}

/** Everything the page can keep: localStorage, sessionStorage, every IndexedDB store, Cache Storage. */
async function browserStorage(page: Page) {
  return page.evaluate(async () => {
    const indexedDb: Record<string, unknown[]> = {};
    for (const { name } of await indexedDB.databases()) {
      if (!name) continue;
      const db = await new Promise<IDBDatabase>((resolve, reject) => {
        const req = indexedDB.open(name);
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      for (const store of Array.from(db.objectStoreNames)) {
        indexedDb[`${name}/${store}`] = await new Promise((resolve, reject) => {
          const req = db.transaction(store).objectStore(store).getAll();
          req.onsuccess = () => resolve(req.result);
          req.onerror = () => reject(req.error);
        });
      }
      db.close();
    }
    return {
      localStorage: { ...localStorage } as Record<string, string>,
      sessionStorage: { ...sessionStorage } as Record<string, string>,
      indexedDb,
      caches: 'caches' in window ? await caches.keys() : [],
    };
  });
}

/** The refresh token Amplify keeps in IndexedDB, and the app client id from its key. */
async function storedRefreshToken(page: Page): Promise<{ token: string; clientId: string }> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const req = indexedDB.open('tlpass');
        req.onsuccess = () => {
          const store = req.result.transaction('auth').objectStore('auth');
          const keys = store.getAllKeys();
          keys.onsuccess = () => {
            const key = (keys.result as string[]).find((k) => k.endsWith('.refreshToken'));
            if (!key) return reject(new Error('no refresh token stored'));
            const get = store.get(key);
            get.onsuccess = () => resolve({ token: get.result as string, clientId: key.split('.')[1] });
          };
        };
        req.onerror = () => reject(req.error);
      }),
  );
}

/** A JS heap snapshot of the page, as text, to look for decrypted values. */
async function heapSnapshot(page: Page): Promise<string> {
  const cdp = await page.context().newCDPSession(page);
  const chunks: string[] = [];
  cdp.on('HeapProfiler.addHeapSnapshotChunk', ({ chunk }) => chunks.push(chunk));
  await cdp.send('HeapProfiler.enable');
  await cdp.send('HeapProfiler.collectGarbage');
  await cdp.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false });
  await cdp.detach();
  return chunks.join('');
}

async function logIn(page: Page, email: string, key: string, at = Date.now() + 30_000) {
  await page.goto('/login');
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await page.locator('input[name=code]').fill(totpCode(key, at));
  await page.getByRole('button', { name: 'Log in' }).click();
}

test('logout leaves no keys, vault data or tokens, and Back shows the login page', async ({ page, request }) => {
  await stubBreachCheck(page);
  const account = await signUpToVault(page, freshEmail('logout'));
  const entryName = await addEntry(page);

  // The check below means something only if the decrypted name is in memory while the vault is open.
  expect(await heapSnapshot(page)).toContain(entryName);
  const refresh = onDev ? await storedRefreshToken(page) : null;

  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Log in', level: 1 })).toBeVisible();

  // 1. Nothing left in memory or storage.
  expect(await heapSnapshot(page)).not.toContain(entryName);
  const storage = await browserStorage(page);
  // The offline build keeps its test accounts (never in a deployed build, DEC-030).
  delete storage.localStorage['tlpass-offline-accounts'];
  expect(storage.localStorage).toEqual({});
  expect(storage.sessionStorage).toEqual({});
  for (const [store, rows] of Object.entries(storage.indexedDb)) expect(rows, store).toEqual([]);
  expect(storage.caches).toEqual([]);
  expect(JSON.stringify(storage)).not.toContain(entryName);

  // 2. Back shows the login page, not the vault.
  await page.goBack();
  await expect(page.getByRole('heading', { name: 'Log in', level: 1 })).toBeVisible();
  await expect(page.getByText(entryName)).toHaveCount(0);

  // 3. Logging in again asks for the master password and then the code.
  await page.goto('/login');
  await page.getByLabel('Email').fill(account.email);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Two-step login' })).toBeVisible({ timeout: 30_000 });

  // 4. The old refresh token no longer works in Cognito.
  if (refresh) {
    const res = await request.post(`https://cognito-idp.${region}.amazonaws.com/`, {
      headers: {
        'content-type': 'application/x-amz-json-1.1',
        'x-amz-target': 'AWSCognitoIdentityProviderService.InitiateAuth',
      },
      data: JSON.stringify({
        AuthFlow: 'REFRESH_TOKEN_AUTH',
        ClientId: refresh.clientId,
        AuthParameters: { REFRESH_TOKEN: refresh.token },
      }),
    });
    expect(res.status()).toBe(400);
    expect((await res.json()).__type).toBe('NotAuthorizedException');
  }
});

test('logging out in one tab logs out the other tabs', async ({ context }) => {
  const first = await context.newPage();
  await stubBreachCheck(first);
  const account = await signUpToVault(first, freshEmail('tabs'));

  const second = await context.newPage();
  await logIn(second, account.email, account.key);
  await expect(second.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });

  await first.getByRole('button', { name: 'Log out' }).click();
  for (const page of [first, second]) {
    await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'Log in', level: 1 })).toBeVisible();
  }
});
