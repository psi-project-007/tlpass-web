import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';

/**
 * Reads one stored item straight from the dev DynamoDB table, in the test runner (never the
 * browser), with the AWS CLI and the runner's own credentials. Set TLPASS_E2E_TABLE (for
 * example tlpass-dev) and AWS_PROFILE (for example tlpass-dev) to turn it on; without them the
 * check is skipped. Returns the raw attribute map only to the caller, which reports field
 * names and pass/fail flags, never values.
 */
export const tableName = process.env.TLPASS_E2E_TABLE;

export function readStoredItem(userId: string, itemId: string): Record<string, Record<string, string>> {
  const key = JSON.stringify({ PK: { S: `USER#${userId}` }, SK: { S: `ITEM#${itemId}` } });
  const out = execFileSync(
    'aws',
    ['dynamodb', 'get-item', '--table-name', tableName!, '--key', key, '--consistent-read', '--output', 'json'],
    { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] },
  );
  const item = (JSON.parse(out) as { Item?: Record<string, Record<string, string>> }).Item;
  if (!item) throw new Error('stored item not found');
  return item;
}

/** The Cognito sub from an ID token, read in the runner. */
export function subOf(bearer: string): string {
  return JSON.parse(Buffer.from(bearer.replace(/^Bearer /, '').split('.')[1], 'base64url').toString()).sub;
}

/**
 * TPASS-129 step 3: backdates the pending code of a fake .test sign-up on the dev table, so
 * it has expired and a resend is allowed at once. Runs in the test runner with the runner's
 * own AWS credentials (no API endpoint exists for this). Refuses any table but tlpass-dev and
 * any address that is not a reserved .test one. It writes only verifyExpiresAt and verifySentAt.
 */
export function backdateCode(email: string): void {
  if (tableName !== 'tlpass-dev') throw new Error(`refusing to backdate on table ${tableName ?? '(unset)'}: dev only`);
  const normalized = email.trim().toLowerCase();
  if (!normalized.endsWith('.test')) throw new Error('refusing to backdate a non-.test address');
  const hash = createHash('sha256').update(normalized).digest('hex');
  const aws = (args: string[]) =>
    execFileSync('aws', ['dynamodb', ...args, '--table-name', tableName, '--output', 'json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const prelogin = JSON.parse(
    aws(['get-item', '--consistent-read', '--key', JSON.stringify({ PK: { S: `EMAIL#${hash}` }, SK: { S: 'PRELOGIN' } })]),
  ) as { Item?: { userId?: { S: string } } };
  const userId = prelogin.Item?.userId?.S;
  if (!userId) throw new Error('no sign-up for that address');
  const iso = (msAgo: number) => new Date(Date.now() - msAgo).toISOString().replace(/\.\d{3}Z$/, 'Z');
  aws([
    'update-item',
    '--key', JSON.stringify({ PK: { S: `USER#${userId}` }, SK: { S: 'PROFILE' } }),
    '--update-expression', 'SET verifyExpiresAt = :e, verifySentAt = :s',
    // The dev role may name only PK, SK and these two timestamps, so the condition uses PK alone.
    '--condition-expression', 'attribute_exists(PK)',
    '--expression-attribute-values', JSON.stringify({ ':e': { S: iso(60_000) }, ':s': { S: iso(120_000) } }),
  ]);
}

/**
 * TPASS-141: moves a fake .test account's sign-in lock (lockout.lockedUntil) into the past on
 * the dev table, the stand-in for waiting 15 minutes (TLP-005 AC4). Same limits as
 * backdateCode: tlpass-dev and .test addresses only, and it names only PK and lockout.
 */
export function backdateLoginLock(email: string): void {
  if (tableName !== 'tlpass-dev') throw new Error(`refusing to backdate on table ${tableName ?? '(unset)'}: dev only`);
  const normalized = email.trim().toLowerCase();
  if (!normalized.endsWith('.test')) throw new Error('refusing to backdate a non-.test address');
  const hash = createHash('sha256').update(normalized).digest('hex');
  const aws = (args: string[]) =>
    execFileSync('aws', ['dynamodb', ...args, '--table-name', tableName, '--output', 'json'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    });
  const prelogin = JSON.parse(
    aws(['get-item', '--consistent-read', '--key', JSON.stringify({ PK: { S: `EMAIL#${hash}` }, SK: { S: 'PRELOGIN' } })]),
  ) as { Item?: { userId?: { S: string } } };
  const userId = prelogin.Item?.userId?.S;
  if (!userId) throw new Error('no sign-up for that address');
  aws([
    'update-item',
    '--key', JSON.stringify({ PK: { S: `USER#${userId}` }, SK: { S: 'PROFILE' } }),
    '--update-expression', 'SET lockout.lockedUntil = :past',
    '--condition-expression', 'attribute_exists(PK)',
    '--expression-attribute-values', JSON.stringify({ ':past': { S: new Date(Date.now() - 1000).toISOString().replace(/\.\d{3}Z$/, 'Z') } }),
  ]);
}
