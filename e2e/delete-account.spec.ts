import { expect, test, type Page } from '@playwright/test';
import { freshEmail, inboxNotices, master, signUpToVault, stubBreachCheck, totpCode } from './helpers';
import { captureApiSession, fakeEntries, seedEntries, vaultKeyFor } from './seed';
import { accountLeftovers, tableName } from './table';

// TPASS-160 (TLP-011): delete my account. A fresh sign-in with the master password and a code
// is needed; the warning says entries can still be viewed and copied first; afterwards nothing
// of the account is left (on dev, checked on the table with TLPASS_E2E_TABLE), the email says
// backups go within 30 days, and the same email can sign up again. Fake data only.

const offline = !process.env.TLPASS_E2E_URL;
const SUBJECT = 'Your TLPass account was deleted';
const wrongCode = (key: string) => String((Number(totpCode(key)) + 1) % 1_000_000).padStart(6, '0');

async function openDelete(page: Page) {
  await page.getByRole('button', { name: 'Settings' }).click();
  await page.getByRole('button', { name: 'Delete account' }).click();
  await expect(page).toHaveURL(/\/settings\/delete-account$/);
}

async function fillDelete(page: Page, password: string, code: string) {
  await page.locator('input[name=master]').fill(password);
  await page.getByLabel('Code from your authenticator app').fill(code);
  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
}

test('deleting the account needs a fresh sign-in, leaves nothing, emails, and frees the email', async ({ page }) => {
  test.setTimeout(240_000);
  await stubBreachCheck(page);
  const { email, key } = await signUpToVault(page, freshEmail('delete'));

  // Three entries, stored before the deletion.
  const session = captureApiSession(page, email);
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();
  const api = await session;
  await seedEntries(api, await vaultKeyFor(api, email), fakeEntries(3));

  // Story AC1: an old sign-in is refused by the API (offline, the local API takes an older
  // auth_time from a header; on dev a new account's sign-in is always fresh).
  if (offline) {
    const old = String(Math.floor(Date.now() / 1000) - 600);
    const res = await fetch(`${api.base}/account`, { method: 'DELETE', headers: { ...api.headers, 'x-local-auth-time': old } });
    expect(res.status, 'DELETE /account with a 10-minute-old sign-in').toBe(403);
    expect((await res.json()).error).toBe('reauth_required');
  }

  // Story AC2: the warning, with the way back to the entries.
  await openDelete(page);
  const warning = page.getByRole('region', { name: 'Before you delete' });
  await expect(warning).toContainText('Deletion is permanent.');
  await expect(warning).toContainText('view or copy your entries one by one');
  await expect(page.getByRole('button', { name: 'Continue' })).toBeDisabled();

  // Story AC1: a wrong password, then a wrong code, delete nothing.
  await fillDelete(page, 'Not-The-Master-Password-1', totpCode(key));
  await expect(page.getByText('Your master password is not right.')).toBeVisible();
  await fillDelete(page, master, wrongCode(key));
  await expect(page.getByText('That code did not work.', { exact: false })).toBeVisible({ timeout: 30_000 });

  // The right password and code, then the last confirmation.
  await fillDelete(page, master, totpCode(key, Date.now() + 30_000));
  const dialog = page.getByRole('alertdialog', { name: 'Delete account forever?' });
  await expect(dialog).toBeVisible({ timeout: 30_000 });
  await dialog.getByRole('button', { name: 'Delete my account' }).click();

  // TPASS-159 AC3: the portal clears everything and says goodbye.
  await expect(page).toHaveURL(/\/goodbye$/, { timeout: 30_000 });
  await expect(page.getByRole('heading', { name: 'Your account was deleted' })).toBeVisible();
  const left = await page.evaluate(async () => ({
    local: Object.keys(localStorage).filter((k) => k !== 'tlpass-device-id' && k !== 'tlpass-ui-preferences'),
    session: sessionStorage.length,
  }));
  if (offline) {
    const accounts = await page.evaluate(() => JSON.parse(localStorage.getItem('tlpass-offline-accounts') ?? '{}'));
    expect(Object.keys(accounts), 'offline account copy').not.toContain(email);
  } else {
    expect(left.local, 'localStorage').toEqual([]);
  }
  expect(left.session).toBe(0);

  // Story AC3: the old sign-in is refused, and on dev the table holds nothing of the account.
  expect((await fetch(`${api.base}/items`, { headers: api.headers })).status, 'old sign-in').toBe(401);
  if (tableName) {
    const rest = accountLeftovers(api.userId, email);
    expect(rest.userItems, 'items under USER#<sub>').toBe(0);
    expect(rest.emailRecord, 'EMAIL#<hash> record').toBe(false);
    if (rest.cognitoUser !== undefined) expect(rest.cognitoUser, 'Cognito user').toBe(false);
  }

  // Story AC4: the confirmation email mentions the 30 days.
  await expect.poll(() => inboxNotices(page, email), { timeout: 30_000 }).toContainEqual(expect.stringContaining(SUBJECT));
  const note = (await inboxNotices(page, email)).find((n) => n.startsWith(SUBJECT))!;
  expect(note).toContain('within 30 days');

  // Story AC5: the same email signs up again as a new account.
  await page.getByRole('button', { name: 'Create a new account' }).click();
  await expect(page).toHaveURL(/\/signup$/);
  const again = await signUpToVault(page, email);
  expect(again.email).toBe(email);
});

test('the delete screen can be locked: the shortcut locks, and after a started step-up Lock logs out to a fresh login', async ({ page }) => {
  test.setTimeout(120_000);
  await stubBreachCheck(page);
  const { key } = await signUpToVault(page, freshEmail('delete-lock'));
  await openDelete(page);
  await page.locator('input[name=master]').fill(master);
  await page.keyboard.press('Control+Shift+L');
  await expect(page.getByRole('heading', { name: 'Vault locked' })).toBeVisible();
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();

  // A wrong code: the step-up has ended the old sign-in and waits for a right code.
  await openDelete(page);
  await fillDelete(page, master, wrongCode(key));
  await expect(page.getByText('That code did not work.', { exact: false })).toBeVisible({ timeout: 30_000 });
  await page.getByRole('button', { name: 'Lock' }).click();
  await expect(page).toHaveURL(/\/login\?reason=reauth$/);
});
