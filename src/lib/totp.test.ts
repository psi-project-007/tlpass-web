import { describe, expect, it } from 'vitest';
import { totpMatches } from './auth';

// RFC 6238 appendix B, SHA-1 secret "12345678901234567890", truncated to 6 digits.
const rfcSecret = 'GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ';

describe('totpMatches', () => {
  it('accepts the RFC 6238 test vectors', async () => {
    expect(await totpMatches(rfcSecret, '287082', 59_000)).toBe(true);
    expect(await totpMatches(rfcSecret, '081804', 1_111_111_109_000)).toBe(true);
    expect(await totpMatches(rfcSecret, '005924', 1_234_567_890_000)).toBe(true);
  });

  it('allows one step of clock drift and no more', async () => {
    expect(await totpMatches(rfcSecret, '287082', 59_000 + 30_000)).toBe(true);
    expect(await totpMatches(rfcSecret, '287082', 59_000 + 90_000)).toBe(false);
  });

  it('refuses wrong and malformed codes', async () => {
    expect(await totpMatches(rfcSecret, '287083', 59_000)).toBe(false);
    expect(await totpMatches(rfcSecret, '28708', 59_000)).toBe(false);
    expect(await totpMatches(rfcSecret, 'abcdef', 59_000)).toBe(false);
  });
});
