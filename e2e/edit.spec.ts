import { expect, test, type Page } from '@playwright/test';
import { logIn, master, signUpToVault, stubBreachCheck } from './helpers';

// TPASS-201 (TLP-028): edits, and conflicts between two sessions merged field by field. Fake data only.

const isPut = (r: { request(): { method(): string }; url(): string }) => r.request().method() === 'PUT' && /\/items\/[0-9a-f-]+$/.test(r.url());

async function add(page: Page, name: string, password: string) {
  await page.getByRole('button', { name: '+ Add entry' }).click();
  const form = page.getByRole('dialog', { name: 'Add entry' });
  await form.locator('input[name=name]').fill(name);
  await form.locator('input[name=password]').fill(password);
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);
}

async function edit(page: Page, name: string, field: string, value: string) {
  await page.locator('.row', { hasText: name }).click();
  await page.getByRole('button', { name: 'Edit' }).click();
  const form = page.getByRole('dialog', { name: 'Edit entry' });
  await form.locator(`[name=${field}]`).fill(value);
  return form;
}

test('edit and cancel; the password date moves only with the password', async ({ page }) => {
  await stubBreachCheck(page);
  await signUpToVault(page);
  await add(page, 'Fake Mail', 'Fake-Pass-1');
  const detail = page.getByTestId('entry-detail');

  // AC1: save a change; cancel another and nothing changes.
  let form = await edit(page, 'Fake Mail', 'username', 'first@example.test');
  const notesOnly = page.waitForResponse(isPut);
  await form.getByRole('button', { name: 'Save' }).click();
  const firstPut = JSON.parse((await notesOnly).request().postData()!);
  await expect(detail).toContainText('first@example.test');
  form = await edit(page, 'Fake Mail', 'username', 'cancelled@example.test');
  await form.getByRole('button', { name: 'Cancel' }).click();
  await expect(detail).toContainText('first@example.test');
  await expect(detail).not.toContainText('cancelled@example.test');

  // AC2: a change without the password keeps lastChangedAt; a new password moves it.
  await page.waitForTimeout(1_100);
  form = await edit(page, 'Fake Mail', 'notes', 'only notes');
  const keep = page.waitForResponse(isPut);
  await form.getByRole('button', { name: 'Save' }).click();
  const kept = JSON.parse((await keep).request().postData()!);
  expect(kept.lastChangedAt, 'lastChangedAt after a notes edit').toBe(firstPut.lastChangedAt);

  form = await edit(page, 'Fake Mail', 'password', 'Fake-Pass-2');
  const move = page.waitForResponse(isPut);
  await form.getByRole('button', { name: 'Save' }).click();
  const moved = JSON.parse((await move).request().postData()!);
  expect(moved.lastChangedAt > kept.lastChangedAt, 'lastChangedAt moved with the password').toBe(true);
});

async function twoSessions(page: Page, browser: import('@playwright/test').Browser) {
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page);
  await add(page, 'Fake Mail', 'Fake-Pass-1');
  const other = await browser.newContext({ storageState: await page.context().storageState() });
  const second = await other.newPage();
  await stubBreachCheck(second);
  await logIn(second, email, key);
  return { other, second };
}

/** Session B loads the vault again (lock and unlock) and shows the entry. */
async function reopen(second: Page) {
  await second.getByRole('button', { name: 'Lock' }).click();
  await second.locator('input[name=master]').fill(master);
  await second.getByRole('button', { name: 'Unlock' }).click();
  await second.locator('.row', { hasText: 'Fake Mail' }).click();
  return second.getByTestId('entry-detail');
}

async function revealHistory(page: Page) {
  const history = page.getByTestId('password-history');
  const reveal = history.getByRole('button', { name: /^Reveal/ });
  while ((await reveal.count()) > 0) await reveal.first().click();
  return history;
}

test('two sessions, different fields: both changes are kept without asking (AC4, AC7)', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { other, second } = await twoSessions(page, browser);

  // Session B saves a note while session A still shows the older copy.
  let form = await edit(second, 'Fake Mail', 'notes', 'note from B');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(second.getByTestId('entry-detail')).toContainText('note from B');

  // Session A edits the username from its old copy: the 409 is merged without a prompt.
  form = await edit(page, 'Fake Mail', 'username', 'from-a@example.test');
  const refused = page.waitForResponse((r) => isPut(r) && r.status() === 409);
  const merged = page.waitForResponse((r) => isPut(r) && r.status() === 200);
  await form.getByRole('button', { name: 'Save' }).click();
  await refused;
  await merged;
  await expect(page.getByRole('dialog', { name: 'Merge changes' })).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('Changes saved');
  const detail = page.getByTestId('entry-detail');
  await expect(detail).toContainText('from-a@example.test');
  await expect(detail).toContainText('note from B');

  // Both sessions end with the same entry.
  const b = await reopen(second);
  await expect(b).toContainText('from-a@example.test');
  await expect(b).toContainText('note from B');
  await other.close();
});

test('two sessions, same field: the merge screen shows only that field, and the password not picked goes to history (AC5, AC6, AC7)', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { other, second } = await twoSessions(page, browser);

  // Session B changes the password and the notes.
  let form = await edit(second, 'Fake Mail', 'password', 'Fake-Pass-B');
  await form.locator('[name=notes]').fill('note from B');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(second.getByTestId('entry-detail')).toContainText('note from B');

  // Session A changes the password from its old copy: only the password is asked about.
  form = await edit(page, 'Fake Mail', 'password', 'Fake-Pass-A');
  await form.getByRole('button', { name: 'Save' }).click();
  const merge = page.getByRole('dialog', { name: 'Merge changes' });
  await expect(merge).toBeVisible();
  await expect(merge.locator('fieldset')).toHaveCount(1);
  await expect(merge.getByTestId('conflict-password')).toBeVisible();
  await expect(merge).not.toContainText('Fake-Pass-A');
  await merge.getByRole('button', { name: 'Reveal' }).click();
  await expect(merge.getByTestId('conflict-password')).toContainText('Fake-Pass-A');
  await expect(merge.getByTestId('conflict-password')).toContainText('Fake-Pass-B');

  // Keep the other device's password: this device's goes into history.
  await merge.getByRole('radio').nth(1).check();
  await merge.getByRole('button', { name: 'Save' }).click();
  await expect(merge).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('Changes saved');
  const detail = page.getByTestId('entry-detail');
  await expect(detail).toContainText('note from B');
  await detail.getByRole('button', { name: 'Reveal', exact: true }).click();
  await expect(detail.getByTestId('entry-password')).toHaveText('Fake-Pass-B');
  await expect(await revealHistory(page)).toContainText('Fake-Pass-A');
  await expect(page.getByTestId('password-history')).toContainText('Fake-Pass-1');

  // Session B sees the same result: nothing from either session is lost.
  const b = await reopen(second);
  await expect(b).toContainText('note from B');
  await b.getByRole('button', { name: 'Reveal', exact: true }).click();
  await expect(b.getByTestId('entry-password')).toHaveText('Fake-Pass-B');
  const history = await revealHistory(second);
  await expect(history).toContainText('Fake-Pass-A');
  await expect(history).toContainText('Fake-Pass-1');
  await other.close();
});

test('two sessions, the same new password: no prompt', async ({ page, browser }) => {
  test.setTimeout(180_000);
  const { other, second } = await twoSessions(page, browser);
  let form = await edit(second, 'Fake Mail', 'password', 'Fake-Pass-Same');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(form).toHaveCount(0);

  form = await edit(page, 'Fake Mail', 'password', 'Fake-Pass-Same');
  const merged = page.waitForResponse((r) => isPut(r) && r.status() === 200);
  await form.getByRole('button', { name: 'Save' }).click();
  await merged;
  await expect(page.getByRole('dialog', { name: 'Merge changes' })).toHaveCount(0);
  await expect(page.getByRole('status')).toContainText('Changes saved');
  await other.close();
});
