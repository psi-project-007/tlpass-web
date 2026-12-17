import { execFileSync } from 'node:child_process';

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
