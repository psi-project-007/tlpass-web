import { describe, expect, it, vi } from 'vitest';
import { RANGE_URL, isBreached } from './breachCheck';

async function parts(pw: string) {
  const d = await crypto.subtle.digest('SHA-1', new TextEncoder().encode(pw));
  const hex = Array.from(new Uint8Array(d), (b) => b.toString(16).padStart(2, '0')).join('').toUpperCase();
  return { prefix: hex.slice(0, 5), suffix: hex.slice(5) };
}

const reply = (body: string) => vi.fn(async () => new Response(body, { status: 200 }));

describe('isBreached', () => {
  it('sends only the 5-character prefix with Add-Padding', async () => {
    const { prefix, suffix } = await parts('Password1234');
    const fetchFn = reply(`${suffix}:12345\r\n`);
    expect(await isBreached('Password1234', fetchFn as unknown as typeof fetch)).toBe(true);
    expect(fetchFn).toHaveBeenCalledOnce();
    const [url, init] = fetchFn.mock.calls[0] as unknown as [string, RequestInit];
    expect(url).toBe(RANGE_URL + prefix);
    expect(prefix).toHaveLength(5);
    expect(url).not.toContain(suffix);
    expect((init.headers as Record<string, string>)['Add-Padding']).toBe('true');
  });

  it('ignores padded rows with count 0', async () => {
    const { suffix } = await parts('Some-unique pass 42');
    const fetchFn = reply(`0000000000000000000000000000000000A:3\r\n${suffix}:0\r\n`);
    expect(await isBreached('Some-unique pass 42', fetchFn as unknown as typeof fetch)).toBe(false);
  });

  it('returns false when the suffix is not listed', async () => {
    const fetchFn = reply('0000000000000000000000000000000000A:3\r\n');
    expect(await isBreached('Another pass 77', fetchFn as unknown as typeof fetch)).toBe(false);
  });

  it('throws when HIBP fails, so the caller decides', async () => {
    const fetchFn = vi.fn(async () => new Response('', { status: 503 }));
    await expect(isBreached('x', fetchFn as unknown as typeof fetch)).rejects.toThrow();
  });
});
