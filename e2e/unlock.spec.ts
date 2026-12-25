import { expect, test, type Page } from '@playwright/test';
import { master, signUpToVault, stubBreachCheck } from './helpers';

// TLP-013 unlock (TPASS-163). Runs against the offline build in CI and against dev with
// TLPASS_E2E_URL. The fifth story behaviour (a full login after 7 days) needs a shortened
// refresh token on a dev test client, so it is checked by hand, not here.

const UNLOCK_BUDGET_MS = 2_000;
const entryName = `Unlock-check-${Math.random().toString(36).slice(2, 10)}`;

test.describe.configure({ mode: 'serial' });

let page: Page;

test.beforeAll(async ({ browser }) => {
  page = await browser.newPage();
  await stubBreachCheck(page);
  await signUpToVault(page);
  await page.getByRole('button', { name: '+ Add entry' }).click();
  await page.locator('input[name=name]').fill(entryName);
  await page.locator('input[name=password]').fill('Sample-Pass-For-Unlock-1');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.locator('.row', { hasText: entryName })).toBeVisible();
});

test.afterAll(async () => {
  await page.close();
});

/** Locks with the Lock button and checks nothing decrypted is left on the page. */
async function lock() {
  await page.getByRole('button', { name: 'Lock', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Vault locked' })).toBeVisible();
  await expect(page).toHaveURL(/\/unlock$/);
  expect(await page.content()).not.toContain(entryName);
}

/** Every request the page sends while `action` runs: method, URL and body. */
async function requestsDuring(action: () => Promise<void>) {
  const sent: string[] = [];
  const record = (r: import('@playwright/test').Request) => sent.push(`${r.method()} ${r.url()}\n${r.postData() ?? ''}`);
  page.on('request', record);
  try {
    await action();
  } finally {
    page.off('request', record);
  }
  return sent;
}

/**
 * Submits the unlock form and returns the time, measured in the page with performance.now(),
 * from the submit to the entry row being on screen.
 */
async function timedUnlock(password: string): Promise<number> {
  const timing = page.evaluate(
    (name) =>
      new Promise<number>((resolve) => {
        let start = 0;
        document.addEventListener('submit', () => (start = performance.now()), { capture: true, once: true });
        const seen = () => [...document.querySelectorAll('.row')].some((row) => row.textContent?.includes(name));
        new MutationObserver((_, observer) => {
          if (start && seen()) {
            observer.disconnect();
            resolve(performance.now() - start);
          }
        }).observe(document.body, { childList: true, subtree: true, characterData: true });
      }),
    entryName,
  );
  await page.locator('input[name=master]').fill(password);
  await page.getByRole('button', { name: 'Unlock', exact: true }).click();
  return timing;
}

test('a wrong master password shows an error and reveals no entry', async () => {
  await lock();
  const sent = await requestsDuring(async () => {
    await page.locator('input[name=master]').fill('Wrong-Horse-Battery-42');
    await page.getByRole('button', { name: 'Unlock', exact: true }).click();
    await expect(page.getByText('Wrong master password.')).toBeVisible();
  });
  await expect(page).toHaveURL(/\/unlock$/);
  await expect(page.locator('input[name=master]')).toHaveValue('');
  await expect(page.locator('.row')).toHaveCount(0);
  expect(await page.content()).not.toContain(entryName);
  // The password is checked in the browser. Only the wrong attempt is counted (TLP-018,
  // POST /unlock/failed with only an attempt id); no password or key is sent.
  expect(sent.map((r) => r.split('\n')[0].replace(/^(\S+) https?:\/\/[^/]+/, '$1 '))).toEqual(['POST /unlock/failed']);
  expect(sent.join('\n')).not.toContain('Wrong-Horse-Battery-42');
});

test('the master password alone unlocks within 2 seconds, with no code and no Cognito call', async () => {
  let ms = 0;
  const sent = await requestsDuring(async () => {
    ms = await timedUnlock(master);
  });
  test.info().annotations.push({ type: 'unlock time', description: `${Math.round(ms)} ms` });
  console.log(`unlock took ${Math.round(ms)} ms`);
  await expect(page).toHaveURL(/\/vault$/);
  await expect(page.locator('input[name=code]')).toHaveCount(0);
  expect(ms).toBeLessThan(UNLOCK_BUDGET_MS);
  // Only the entries and the settings (TPASS-167) are fetched afterwards, and the wrong-unlock
  // count is reset (TLP-018).
  // No Cognito request, no password or key in any request.
  expect(sent.every((r) => !r.includes('cognito-idp'))).toBe(true);
  expect(sent.map((r) => r.split('\n')[0].replace(/^(\S+) https?:\/\/[^/]+/, '$1 ')).sort()).toEqual(['GET /items', 'GET /profile', 'POST /unlock/succeeded']);
  expect(sent.join('\n')).not.toContain(master);
});

test('locking and unlocking again keeps working', async () => {
  await lock();
  const ms = await timedUnlock(master);
  expect(ms).toBeLessThan(UNLOCK_BUDGET_MS);
  await expect(page.locator('.row', { hasText: entryName })).toBeVisible();
});
