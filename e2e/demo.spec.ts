import { expect, test, type Page } from '@playwright/test';
import { readTotpKey, totpCode } from './helpers';

// The whole demo path in one browser session: signup, MFA, recovery key, entries, lock, login.
const email = `demo-${Date.now()}@example.test`;
const master = 'Correct-Horse-Battery-42';

async function signUp(page: Page): Promise<{ words: string[]; key: string }> {
  // The breach check gets an empty range, so the demo password counts as not breached.
  await page.route('https://api.pwnedpasswords.com/range/*', (route) => route.fulfill({ status: 200, body: '' }));
  await page.goto('/');
  await page.getByRole('button', { name: 'Create an account' }).click();
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(master);
  await page.locator('input[name=confirm]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Check your inbox' })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Continue' }).click();

  await expect(page.getByRole('heading', { name: 'Set up two-step login' })).toBeVisible({ timeout: 30_000 });
  const key = await readTotpKey(page);
  await page.locator('input[name=code]').fill(totpCode(key));
  await page.getByRole('button', { name: 'Turn on two-step login' }).click();

  await expect(page.getByRole('heading', { name: 'Save your recovery key' })).toBeVisible({ timeout: 30_000 });
  const words = await page.locator('[data-testid=recovery-words] .word').allTextContents();
  expect(words).toHaveLength(12);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();

  for (const input of await page.locator('input[name^=word-]').all()) {
    const n = Number((await input.getAttribute('name'))!.split('-')[1]);
    await input.fill(words[n - 1]);
  }
  await page.getByRole('button', { name: 'Open my vault' }).click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible();
  return { words, key };
}

test('demo path', async ({ page }) => {
  const { key } = await signUp(page);

  // Add an entry with a generated password.
  await page.getByRole('button', { name: '+ Add entry' }).click();
  await page.locator('input[name=name]').fill('Gmail');
  await page.locator('select[name=category]').selectOption('Email');
  await page.locator('input[name=url]').fill('mail.google.com');
  await page.locator('input[name=username]').fill('demo.user@gmail.test');
  const generated = await page.getByTestId('generated-password').textContent();
  await page.getByRole('button', { name: 'Use this password' }).click();
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByText('Entry saved.')).toBeVisible();

  // A second entry, then search.
  await page.getByRole('button', { name: '+ Add entry' }).click();
  await page.locator('input[name=name]').fill('Bank of Demo');
  await page.locator('select[name=category]').selectOption('Banking');
  await page.locator('input[name=password]').fill('Sample-Bank-Pass-1');
  await page.getByRole('button', { name: 'Save' }).click();
  await page.getByLabel('Search').fill('gmail');
  await expect(page.locator('.row')).toHaveCount(1);
  await page.getByLabel('Search').fill('');

  // View, reveal and copy.
  await page.locator('.row', { hasText: 'Gmail' }).click();
  await page.getByRole('button', { name: 'Reveal' }).click();
  await expect(page.getByTestId('entry-password')).toHaveText(generated!);
  await page.getByTestId('entry-detail').getByRole('button', { name: 'Copy' }).nth(1).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(generated);
  await expect(page.getByRole('link', { name: 'Open' })).toHaveAttribute('href', 'https://mail.google.com/');

  // Edit.
  await page.getByRole('button', { name: 'Edit' }).click();
  await page.locator('input[name=username]').fill('renamed@gmail.test');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByTestId('entry-detail')).toContainText('renamed@gmail.test');

  // Trash and restore.
  await page.getByRole('button', { name: 'Move to Trash' }).click();
  await page.getByRole('alertdialog', { name: 'Move to Trash?' }).getByRole('button', { name: 'Move to Trash' }).click();
  await page.getByRole('button', { name: /^Trash/ }).click();
  await page.locator('.row', { hasText: 'Gmail' }).click();
  await page.getByRole('button', { name: 'Restore' }).click();
  await page.getByRole('button', { name: /^All entries/ }).click();
  await expect(page.locator('.row')).toHaveCount(2);

  // Lock: entries leave the page; a wrong password is refused; the right one unlocks.
  await page.getByRole('button', { name: 'Lock' }).click();
  await expect(page.getByRole('heading', { name: 'Vault locked' })).toBeVisible();
  await expect(page.getByText('Gmail')).toHaveCount(0);
  await page.locator('input[name=master]').fill('Wrong-Password-123');
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.getByText('Wrong master password.')).toBeVisible({ timeout: 20_000 });
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('.row')).toHaveCount(2, { timeout: 20_000 });

  // Log out and log back in with MFA.
  // Logout loads the login page in place of the vault.
  await page.getByRole('button', { name: 'Log out' }).click();
  await expect(page).toHaveURL(/\/login$/, { timeout: 30_000 });
  await page.getByLabel('Email').fill(email);
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Continue' }).click();
  // The next time step, so Cognito does not refuse a code it has already seen.
  await page.locator('input[name=code]').fill(totpCode(key, Date.now() + 30_000));
  await page.getByRole('button', { name: 'Log in' }).click();
  await expect(page.locator('.row')).toHaveCount(2, { timeout: 20_000 });
});
