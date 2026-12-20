import { expect, test, type Page } from '@playwright/test';
import { logIn, signUpToVault, stubBreachCheck } from './helpers';

// TPASS-196 (TLP-027): copy username or password. Fake data only.

async function add(page: Page, name: string, username: string, password: string) {
  await page.getByRole('button', { name: '+ Add entry' }).click();
  const form = page.getByRole('dialog', { name: 'Add entry' });
  await form.locator('input[name=name]').fill(name);
  await form.locator('input[name=username]').fill(username);
  await form.locator('input[name=password]').fill(password);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
}

const isPut = (r: { request(): { method(): string }; url(): string }) => r.request().method() === 'PUT' && /\/items\/[0-9a-f-]+$/.test(r.url());
const clipboard = (page: Page) => page.evaluate(() => navigator.clipboard.readText());

test('copy buttons, the 30-second clear, last used and a silent retry on a version clash', async ({ page, browser }) => {
  test.setTimeout(180_000);
  await page.clock.install();
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page);
  await add(page, 'Fake Mail', 'demo@example.test', 'Fake-Mail-Secret-1');
  await add(page, 'Another Fake', 'other@example.test', 'Fake-Other-Secret-2');
  const row = page.locator('.row-item', { hasText: 'Fake Mail' });

  // AC1: buttons in the list and in the entry view.
  await expect(row.getByRole('button', { name: 'Copy username of Fake Mail' })).toBeVisible();
  await expect(row.getByRole('button', { name: 'Copy password of Fake Mail' })).toBeVisible();
  await row.locator('.row').click();
  await expect(page.getByTestId('entry-detail').getByRole('button', { name: 'Copy username' })).toBeVisible();
  await expect(page.getByTestId('entry-detail').getByRole('button', { name: 'Copy password' })).toBeVisible();

  // AC2 and AC4: copying a password shows a note and saves 'last used' with one PUT.
  const put = page.waitForResponse(isPut);
  await row.getByRole('button', { name: 'Copy password of Fake Mail' }).click();
  await expect(page.getByRole('status')).toContainText('Copied');
  expect((await put).status(), 'last used PUT').toBe(200);
  expect(await clipboard(page)).toBe('Fake-Mail-Secret-1');
  await page.getByLabel('Sort by').selectOption('used');
  await expect(page.locator('.row .row-title').first()).toHaveText('Fake Mail');

  // AC3: with focus, the clipboard is empty 30 seconds later.
  // runFor fires every timer on the way, as on an awake device; a fastForward jump past the
  // sleep lock's 5-second beat would look like a 30-second sleep and lock the vault (TLP-017).
  await page.clock.runFor(29_000);
  expect(await clipboard(page)).toBe('Fake-Mail-Secret-1');
  await page.clock.runFor(1_000);
  await expect.poll(() => clipboard(page)).toBe('');

  // AC3: text copied elsewhere after the password is never cleared.
  await row.getByRole('button', { name: 'Copy password of Fake Mail' }).click();
  await page.evaluate(() => navigator.clipboard.writeText('unrelated fake text'));
  await page.clock.runFor(30_000);
  await page.waitForTimeout(200);
  expect(await clipboard(page)).toBe('unrelated fake text');

  // AC5: another session edits the entry; a copy here still saves, with no conflict message.
  // This page's sync (TLP-033) would fetch that edit before the copy; holding its polls back keeps
  // the copy saving from the stale version.
  await page.route(/\/items\?since=/, (r) => r.abort());
  const other = await browser.newContext({ storageState: await page.context().storageState() });
  const second = await other.newPage();
  await stubBreachCheck(second);
  await logIn(second, email, key);
  await second.locator('.row', { hasText: 'Fake Mail' }).click();
  await second.getByRole('button', { name: 'Edit' }).click();
  await second.locator('textarea[name=notes]').fill('note from the other session');
  await second.getByRole('button', { name: 'Save' }).click();
  await expect(second.getByTestId('entry-detail')).toContainText('note from the other session');
  await other.close();

  // Past the one-minute debounce, so this copy saves again from the now stale version.
  await page.clock.runFor(61_000);
  const conflict = page.waitForResponse((r) => isPut(r) && r.status() === 409);
  const retried = page.waitForResponse((r) => isPut(r) && r.status() === 200);
  await row.getByRole('button', { name: 'Copy password of Fake Mail' }).click();
  await conflict;
  await retried;
  await expect(page.getByTestId('entry-detail')).toContainText('note from the other session');
  await expect(page.getByText(/changed on another device/)).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('Copied');
});
