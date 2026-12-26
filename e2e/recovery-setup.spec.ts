import { expect, test } from '@playwright/test';
import { logIn, recordRequests, signUpToRecoveryKey, stubBreachCheck } from './helpers';

// TPASS-220 (TLP-037): create and save the recovery key at the end of signup. Fake data only.

test('recovery key: 12 numbered words, copy, printable page, 3-word check, warning, never shown again', async ({ page }, info) => {
  test.setTimeout(150_000);
  await stubBreachCheck(page);
  const sent = recordRequests(page);
  const profileBodies: string[] = [];
  page.on('response', async (r) => {
    if (r.request().method() === 'GET' && new URL(r.url()).pathname === '/profile' && r.ok()) profileBodies.push(await r.text());
  });

  const { email, key, words } = await signUpToRecoveryKey(page);

  // 1. Shown once at the end of signup as 12 numbered English words.
  expect(words).toHaveLength(12);
  for (const w of words) expect(w).toMatch(/^[a-z]{3,8}$/);
  const items = page.getByTestId('recovery-words').locator('li');
  await expect(items).toHaveCount(12);
  for (let i = 0; i < 12; i++) await expect(items.nth(i).locator('.word-n')).toHaveText(String(i + 1));
  // 6. The warning about losing both.
  await expect(page.getByRole('note')).toHaveText(/lose both your master password and this recovery key.*cannot be recovered/);
  await page.screenshot({ path: info.outputPath('recovery-key.png') });

  // 2. Copy, and a printable page built in the browser with no request.
  await page.getByRole('button', { name: 'Copy words' }).click();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(words.map((w, i) => `${i + 1}. ${w}`).join('\n'));
  await page.evaluate(() => {
    (window as unknown as { printed: number }).printed = 0;
    window.print = () => void (window as unknown as { printed: number }).printed++;
  });
  const before = sent.urls.length;
  await page.getByRole('button', { name: 'Download printable page' }).click();
  expect(await page.evaluate(() => (window as unknown as { printed: number }).printed)).toBe(1);
  await page.emulateMedia({ media: 'print' });
  const printable = page.getByTestId('printable-key');
  await expect(printable).toBeVisible();
  await expect(printable.locator('ol li')).toHaveText(words);
  await expect(printable).toContainText('Where to keep it');
  await page.screenshot({ path: info.outputPath('printable-page.png') });
  await page.emulateMedia({ media: 'screen' });
  expect(sent.urls.slice(before), 'requests while printing').toEqual([]);

  await page.getByRole('checkbox').check();
  await page.getByRole('button', { name: 'Continue' }).click();
  await expect(page.getByRole('heading', { name: 'Check your recovery key' })).toBeVisible();

  const boxes = page.locator('input[name^=word-]');
  await expect(boxes).toHaveCount(3);
  const asked = await Promise.all((await boxes.all()).map(async (b) => Number((await b.getAttribute('name'))!.split('-')[1]) - 1));
  const cont = page.getByRole('button', { name: 'Continue' });

  // 4. An unknown word is flagged before submit.
  await boxes.nth(0).fill('qqqq');
  await expect(boxes.nth(0)).toHaveAttribute('aria-invalid', 'true');
  await expect(page.getByText('Not a recovery word')).toBeVisible();
  // 3. Wrong (but real) words keep Continue disabled.
  for (let i = 0; i < 3; i++) await boxes.nth(i).fill(words[asked[i]] === 'zoo' ? 'abandon' : 'zoo');
  await expect(page.getByText(/does not match/)).toBeVisible();
  await expect(cont).toBeDisabled();
  // 4. Mixed case, extra spaces and the first 4 letters complete each word; 3. right words enable Continue.
  for (let i = 0; i < 3; i++) {
    const w = words[asked[i]];
    const typed = w.length > 4 ? w.slice(0, 4) : w;
    await boxes.nth(i).fill(`  ${typed.split('').map((c, j) => (j % 2 ? c.toUpperCase() : c)).join(' ')}  `);
    await boxes.nth(i).blur();
    await expect(boxes.nth(i)).toHaveValue(w);
  }
  await expect(page.getByText('Not a recovery word')).toHaveCount(0);
  await expect(cont).toBeEnabled();
  await cont.click();
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });

  // 5. Never shown again, and the server gets neither the words nor anything to rebuild them.
  await page.reload();
  await expect(page.getByTestId('recovery-words')).toHaveCount(0);
  await logIn(page, email, key);
  await expect(page.getByRole('heading', { name: 'Your vault is empty' })).toBeVisible({ timeout: 30_000 });
  await expect(page.getByTestId('recovery-words')).toHaveCount(0);
  await expect(page.getByRole('heading', { name: 'Save your recovery key' })).toHaveCount(0);
  // No two key words in a row, in any spacing, and no key word as a value of its own. A single
  // word alone is no evidence: Cognito's own bodies hold fixed words ("MFA_SETUP" has "setup")
  // and base64 runs of letters, which a random key word can equal.
  for (const body of sent.bodies) {
    const tokens = body.toLowerCase().split(/[^a-z]+/);
    for (let i = 0; i + 1 < words.length; i++) {
      const pair = tokens.some((t, j) => t === words[i] && tokens[j + 1] === words[i + 1]);
      expect(pair, `words ${i + 1} and ${i + 2} in a request body`).toBe(false);
    }
    expect(body.toLowerCase().replace(/[^a-z]/g, '')).not.toContain(words.join(''));
    const values = [...body.matchAll(/:\s*"([^"]*)"/g)].map((m) => m[1].toLowerCase().trim());
    for (const w of words) expect(values, 'a key word as a value').not.toContain(w);
  }
  const create = sent.bodies.find((b) => b.includes('recoveryVerifier'));
  expect(create, 'POST /profile body').toBeTruthy();
  const posted = JSON.parse(create!);
  expect(Object.keys(posted).sort()).toEqual(['kdf', 'recoveryVerifier', 'slots']);
  expect(posted.slots.recovery).toMatch(/^v1\./);
  expect(posted.recoveryVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
  expect(profileBodies.length).toBeGreaterThan(0);
  for (const body of profileBodies) {
    const p = JSON.parse(body);
    expect(Object.keys(p.slots)).toEqual(['master']);
    expect(body).not.toContain('recoveryVerifier');
    expect(p.recoveryKeyRequired).toBe(false);
  }
});
