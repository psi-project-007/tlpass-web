import { deriveMasterKey, encryptEntry, splitKeys, unwrapVaultKey, type KdfSettings } from '@psi-project-007/tlpass-crypto';
import { createHash } from 'node:crypto';
import type { Page, Request } from '@playwright/test';
import { expect } from '@playwright/test';
import { master, signUpToVault } from './helpers';

/** What the test needs to call the API as the signed-in user: the base URL and the auth headers the portal sends. */
export interface ApiSession {
  base: string;
  headers: Record<string, string>;
  userId: string;
}

const isApiCall = (r: Request) => /\/(items|profile)(\/|\?|$)/.test(new URL(r.url()).pathname) && r.method() !== 'OPTIONS';

/** Copies the auth of the next API request the portal makes (call before the action that makes it). */
export function captureApiSession(page: Page, email: string): Promise<ApiSession> {
  return page.waitForRequest(isApiCall).then(async (r) => {
    const all = await r.allHeaders();
    const headers: Record<string, string> = {};
    for (const name of ['authorization', 'x-local-user', 'x-local-session']) if (all[name]) headers[name] = all[name];
    const base = r.url().replace(/\/(items|profile).*$/, '');
    return { base, headers, userId: userIdFrom(headers, email) };
  });
}

/** The Cognito sub on dev, or the offline id that cmd/local derives from the email. */
function userIdFrom(headers: Record<string, string>, email: string): string {
  const bearer = headers.authorization?.replace(/^Bearer /, '');
  if (bearer && bearer.split('.').length === 3) {
    return JSON.parse(Buffer.from(bearer.split('.')[1], 'base64url').toString()).sub;
  }
  return createHash('sha256').update(email.trim().toLowerCase()).digest('hex').slice(0, 32);
}

async function call<T>(s: ApiSession, method: string, path: string, body?: unknown): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(s.base + path, {
      method,
      headers: { ...s.headers, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    // Throttled (Lambda concurrency shows as 500 or 503 through API Gateway): wait and retry.
    if ([429, 500, 503].includes(res.status) && attempt < 8) {
      await new Promise((r) => setTimeout(r, 500 * (attempt + 1)));
      continue;
    }
    // A retried create that had already been stored.
    if (res.status === 409 && attempt > 0 && method === 'POST') return undefined as T;
    if (!res.ok) throw new Error(`${method} ${path}: ${res.status} ${(await res.text()).slice(0, 120)} after ${attempt} retries`);
    return res.status === 204 ? (undefined as T) : ((await res.json()) as T);
  }
}

/** The Vault Key, derived in the test from the fake master password, like the portal does. */
export async function vaultKeyFor(s: ApiSession, email: string): Promise<CryptoKey> {
  const { kdf } = await call<{ kdf: KdfSettings }>(s, 'GET', `/prelogin?email=${encodeURIComponent(email)}`);
  const profile = await call<{ slots: { master: string } }>(s, 'GET', '/profile');
  const { wrappingKey } = await splitKeys((await deriveMasterKey(master, email, kdf)) as Uint8Array<ArrayBuffer>);
  return unwrapVaultKey(profile.slots.master, wrappingKey);
}

export interface FakeEntry {
  name: string;
  url: string;
  username: string;
  password: string;
  notes: string;
  category: 'Email' | 'Banking' | 'Social' | 'Work' | 'Shopping' | 'Other';
  lastUsedAt?: string;
  /** Plain on the server; not inside the encrypted data. */
  lastChangedAt?: string;
}

const CATEGORIES: FakeEntry['category'][] = ['Email', 'Banking', 'Social', 'Work', 'Shopping', 'Other'];
const PRIORITY = { Email: 'high', Banking: 'high', Social: 'medium', Work: 'medium', Shopping: 'low', Other: 'low' } as const;

/**
 * n fake entries: "Fake site 0001" at site0001.example.test, and so on. Each was changed a minute
 * after the one before, and only "Fake site 0500" has been used, so every sort order differs.
 */
export function fakeEntries(n: number): FakeEntry[] {
  return Array.from({ length: n }, (_, i) => {
    const id = String(i + 1).padStart(4, '0');
    return {
      name: `Fake site ${id}`,
      url: `https://site${id}.example.test/login`,
      username: `user${id}@example.test`,
      password: `Fake-Pass-${id}-xQ`,
      notes: '',
      category: CATEGORIES[i % CATEGORIES.length],
      lastChangedAt: new Date(Date.UTC(2026, 0, 1) + i * 60_000).toISOString().replace(/\.\d{3}Z$/, 'Z'),
      ...(i === 499 ? { lastUsedAt: '2026-12-01T00:00:00Z' } : {}),
    };
  });
}

/** Encrypts entries as stored records, the way the portal would have saved them. */
export async function encryptedRecords(s: ApiSession, vaultKey: CryptoKey, entries: FakeEntry[]) {
  return Promise.all(
    entries.map(async ({ lastChangedAt, ...entry }) => {
      const id = crypto.randomUUID();
      const at = lastChangedAt ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');
      return { id, data: await encryptEntry(vaultKey, s.userId, id, entry), priority: PRIORITY[entry.category], lastChangedAt: at, version: 1, updatedAt: at };
    }),
  );
}

/**
 * Adds records to the last GET /items page of every load the page receives. The real response (status and
 * CORS headers) is kept; only its list grows. Used for large vaults, where posting each entry
 * to dev would take minutes.
 */
export async function serveExtraItems(page: Page, records: unknown[]) {
  await page.route(/\/items$/, async (route) => {
    if (route.request().method() !== 'GET') return route.fallback();
    const response = await route.fetch();
    const json = (await response.json()) as { items: unknown[]; nextToken?: string };
    // Added once, to the last page.
    await route.fulfill({ response, json: json.nextToken ? json : { ...json, items: [...json.items, ...records] } });
  });
}

/**
 * Encrypts and posts entries through the API, a few at a time to stay under the dev throttle.
 * `perSecond` paces the writes: the dev table is provisioned at 2 write units (free tier), so a
 * long burst drains its burst capacity and DynamoDB starts refusing writes.
 */
export async function seedEntries(s: ApiSession, vaultKey: CryptoKey, entries: FakeEntry[], parallel = 4, perSecond = 0) {
  let next = 0;
  const started = Date.now();
  const worker = async () => {
    while (next < entries.length) {
      const n = next++;
      if (perSecond > 0) {
        const due = started + (n * 1000) / perSecond;
        if (due > Date.now()) await new Promise((r) => setTimeout(r, due - Date.now()));
      }
      const { lastChangedAt, ...entry } = entries[n];
      const id = crypto.randomUUID();
      await call(s, 'POST', '/items', {
        id,
        data: await encryptEntry(vaultKey, s.userId, id, entry),
        priority: PRIORITY[entry.category],
        lastChangedAt: lastChangedAt ?? new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
      });
    }
  };
  await Promise.all(Array.from({ length: parallel }, worker));
}

/**
 * Signs up a fresh account and opens its vault with these entries: the first `posted` through
 * POST /items, the rest encrypted the same way and served in the GET /items response.
 */
export async function vaultWithEntries(page: Page, entries: FakeEntry[], posted = 10): Promise<ApiSession> {
  const { email } = await signUpToVault(page);
  const session = captureApiSession(page, email);
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();
  const api = await session;
  const vaultKey = await vaultKeyFor(api, email);
  await seedEntries(api, vaultKey, entries.slice(0, posted));
  await serveExtraItems(page, await encryptedRecords(api, vaultKey, entries.slice(posted)));
  await page.getByRole('button', { name: 'Lock' }).click();
  await page.locator('input[name=master]').fill(master);
  await page.getByRole('button', { name: 'Unlock' }).click();
  await expect(page.locator('.nav', { hasText: 'All entries' }).locator('.count')).toHaveText(String(entries.length), { timeout: 20_000 });
  return api;
}
