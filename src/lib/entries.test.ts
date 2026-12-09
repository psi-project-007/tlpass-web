import { describe, expect, it } from 'vitest';
import { PRIORITY, hostOf, matches, safeUrl, type Entry } from './entries';

describe('safeUrl', () => {
  it('adds https to a bare host', () => expect(safeUrl('mail.google.com')).toBe('https://mail.google.com/'));
  it('keeps http and https', () => expect(safeUrl('http://example.test/a')).toBe('http://example.test/a'));
  it('refuses other schemes', () => {
    expect(safeUrl('javascript:alert(1)')).toBeNull();
    expect(safeUrl('data:text/html,hi')).toBeNull();
  });
  it('returns null for empty input', () => expect(safeUrl('  ')).toBeNull());
});

describe('hostOf', () => {
  it('drops www', () => expect(hostOf('https://www.linkedin.com/feed')).toBe('linkedin.com'));
});

describe('matches', () => {
  const e = { name: 'Gmail', url: 'mail.google.com', username: 'maya', notes: 'work account' } as Entry;
  it('searches name, url, username and notes, ignoring case', () => {
    expect(matches(e, 'GMAIL')).toBe(true);
    expect(matches(e, 'google')).toBe(true);
    expect(matches(e, 'work')).toBe(true);
    expect(matches(e, 'bank')).toBe(false);
  });
});

describe('PRIORITY', () => {
  it('follows the fixed category mapping', () => {
    expect(PRIORITY.Email).toBe('high');
    expect(PRIORITY.Banking).toBe('high');
    expect(PRIORITY.Social).toBe('medium');
    expect(PRIORITY.Other).toBe('low');
  });
});
