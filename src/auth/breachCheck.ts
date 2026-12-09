/**
 * Have I Been Pwned range check with k-anonymity (TLP-001): only the first 5 hex
 * characters of the SHA-1 leave the browser. `Add-Padding` hides the real result size.
 * Nothing here logs the password or its hash.
 */
export const RANGE_URL = 'https://api.pwnedpasswords.com/range/';

async function sha1Hex(pw: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(pw));
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

/** True only when HIBP lists the password with a count above 0. Padded rows have count 0. */
export async function isBreached(pw: string, fetchFn: typeof fetch = fetch): Promise<boolean> {
  const hash = await sha1Hex(pw);
  const prefix = hash.slice(0, 5);
  const suffix = hash.slice(5);
  const res = await fetchFn(RANGE_URL + prefix, { headers: { 'Add-Padding': 'true' } });
  if (!res.ok) throw new Error(`Breach check failed (${res.status})`);
  for (const line of (await res.text()).split(/\r?\n/)) {
    const [rest, count] = line.trim().split(':');
    if (rest === suffix && Number(count) > 0) return true;
  }
  return false;
}
