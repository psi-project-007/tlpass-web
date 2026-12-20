import { expect, test } from '@playwright/test';
import { signUpToVault, stubBreachCheck } from './helpers';
import { readStoredItem, subOf, tableName } from './table';

// TPASS-182 (TLP-022): add a password entry. Fake data only; runs offline and on dev (TLPASS_E2E_URL).

const ENTRY = {
  name: 'Fake Mail Account',
  url: 'mail.example.test',
  username: 'demo.user@example.test',
  notes: 'Fake note for the add entry test',
  category: 'Email',
};
const PLAIN_FIELDS = ['id', 'data', 'priority', 'lastChangedAt'];
const STORED_FIELDS = [...PLAIN_FIELDS, 'version', 'updatedAt'].sort();

test('adds an entry and stores only ciphertext and the allowed plain fields', async ({ page }) => {
  await stubBreachCheck(page);
  await signUpToVault(page);

  await page.getByRole('button', { name: '+ Add entry' }).click();
  const form = page.getByRole('dialog', { name: 'Add entry' });
  const save = form.getByRole('button', { name: 'Save' });

  // AC2: the six categories.
  await expect(form.locator('select[name=category] option')).toHaveText(['Email', 'Banking', 'Social', 'Work', 'Shopping', 'Other']);

  // AC1: Save stays blocked without a name or a password.
  await expect(save).toBeDisabled();
  await form.locator('input[name=name]').fill(ENTRY.name);
  await expect(save).toBeDisabled();
  await form.locator('input[name=name]').fill('');
  await form.locator('input[name=password]').fill('typed-then-replaced');
  await expect(save).toBeDisabled();

  // AC1 and AC3: every field, with the password from the generator.
  await form.locator('input[name=name]').fill(ENTRY.name);
  await form.locator('select[name=category]').selectOption(ENTRY.category);
  await form.locator('input[name=url]').fill(ENTRY.url);
  await form.locator('input[name=username]').fill(ENTRY.username);
  await form.locator('textarea[name=notes]').fill(ENTRY.notes);
  const generated = (await form.getByTestId('generated-password').textContent())!;
  expect(generated).toHaveLength(20);
  await form.getByRole('button', { name: 'Use this password' }).click();
  await expect(form.locator('input[name=password]')).toHaveValue(generated);

  // AC6: what leaves the browser and what the server stores.
  const listCalls: string[] = [];
  page.on('request', (r) => {
    if (r.method() === 'GET' && new URL(r.url()).pathname.endsWith('/items')) listCalls.push(r.url());
  });
  const [request, response] = await Promise.all([
    page.waitForRequest((r) => r.method() === 'POST' && new URL(r.url()).pathname.endsWith('/items')),
    page.waitForResponse((r) => r.request().method() === 'POST' && new URL(r.url()).pathname.endsWith('/items')),
    save.click(),
  ]);
  // The note shows for a few seconds only: check it before the slower DynamoDB read on dev.
  await expect(page.getByText('Entry saved.')).toBeVisible();
  const sentText = request.postData() ?? '';
  const sent = JSON.parse(sentText) as Record<string, unknown>;
  const storedText = await response.text();
  const stored = JSON.parse(storedText) as Record<string, unknown>;
  const secrets = [ENTRY.name, ENTRY.url, ENTRY.username, ENTRY.notes, generated];

  expect(response.status(), 'POST /items status').toBe(201);
  expect(Object.keys(sent).sort(), 'request fields').toEqual([...PLAIN_FIELDS].sort());
  expect(Object.keys(stored).sort(), 'stored fields').toEqual(STORED_FIELDS);
  expect(String(stored.data).startsWith('v1.'), 'data is a v1 envelope').toBe(true);
  expect(stored.priority, 'priority from Email').toBe('high');
  expect(stored.version, 'first version').toBe(1);
  expect(secrets.map((s) => sentText.includes(s)), 'any field value in the request').toEqual(secrets.map(() => false));
  expect(secrets.map((s) => storedText.includes(s)), 'any field value in the stored record').toEqual(secrets.map(() => false));
  expect(sentText.includes(ENTRY.category), 'category in the request').toBe(false);

  // AC6 at the persistence boundary (dev with TLPASS_E2E_TABLE): the record as DynamoDB holds it.
  if (tableName) {
    const auth = (await request.allHeaders()).authorization;
    const record = readStoredItem(subOf(auth), String(sent.id));
    const raw = JSON.stringify(record);
    const names = Object.keys(record).sort();
    console.log(`TPASS-182 stored attribute names: ${names.join(', ')}`);
    expect(names, 'stored attribute names').toEqual(['PK', 'SK', 'data', 'lastChangedAt', 'priority', 'updatedAt', 'version']);
    expect(record.data.S.startsWith('v1.'), 'stored data is a v1 envelope').toBe(true);
    expect([...secrets, ENTRY.category].map((s) => raw.includes(s)), 'any field value in the stored record').toEqual(
      [...secrets, ENTRY.category].map(() => false),
    );
  } else {
    test.info().annotations.push({ type: 'skipped-check', description: 'DynamoDB record check needs TLPASS_E2E_TABLE and AWS credentials' });
  }

  // AC4: in the list at once, with no reload of the vault.
  await expect(page.locator('.row', { hasText: ENTRY.name })).toBeVisible();
  expect(listCalls, 'GET /items after save').toEqual([]);

  // AC5: 'Password last changed' shows today.
  await page.locator('.row', { hasText: ENTRY.name }).click();
  const today = await page.evaluate(() =>
    new Date().toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }),
  );
  await expect(page.getByTestId('entry-detail')).toContainText(`Password last changed ${today}`);
});
