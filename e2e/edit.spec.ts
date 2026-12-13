import { expect, test, type Page } from '@playwright/test';
import { logIn, master, signUpToVault, stubBreachCheck } from './helpers';

// TPASS-201 (TLP-028 within DEC-024: no merge screen; a conflict reloads and asks to edit again). Fake data only.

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

test('two sessions: a stale save is refused with a message and nothing is lost', async ({ page, browser }) => {
  test.setTimeout(180_000);
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page);
  await add(page, 'Fake Mail', 'Fake-Pass-1');

  const other = await browser.newContext({ storageState: await page.context().storageState() });
  const second = await other.newPage();
  await stubBreachCheck(second);
  await logIn(second, email, key);

  // Session B saves a note while session A still shows the older copy.
  let form = await edit(second, 'Fake Mail', 'notes', 'note from B');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(second.getByTestId('entry-detail')).toContainText('note from B');

  // Session A edits the username from its old copy: refused, told, and the latest copy is shown.
  form = await edit(page, 'Fake Mail', 'username', 'from-a@example.test');
  const refused = page.waitForResponse((r) => isPut(r) && r.status() === 409);
  await form.getByRole('button', { name: 'Save' }).click();
  await refused;
  await expect(page.getByRole('status')).toContainText('changed on another device');
  await expect(form).toHaveCount(0);
  await expect(page.getByTestId('entry-detail')).toContainText('note from B');

  // Making the change again keeps both.
  form = await edit(page, 'Fake Mail', 'username', 'from-a@example.test');
  await form.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('entry-detail')).toContainText('from-a@example.test');
  await expect(page.getByTestId('entry-detail')).toContainText('note from B');

  // Session B sees both after it loads the vault again.
  await second.getByRole('button', { name: 'Lock' }).click();
  await second.locator('input[name=master]').fill(master);
  await second.getByRole('button', { name: 'Unlock' }).click();
  await second.locator('.row', { hasText: 'Fake Mail' }).click();
  await expect(second.getByTestId('entry-detail')).toContainText('from-a@example.test');
  await expect(second.getByTestId('entry-detail')).toContainText('note from B');
  await other.close();
});
