import { describe, expect, it } from 'vitest';
import { emptyEntry, type Entry } from '../lib/entries';
import { linkOf } from './links';
import * as entries from '../lib/entries';

// Fake data only.
const entry = (url: string): Entry => ({ ...emptyEntry(), id: crypto.randomUUID(), name: 'Fake', url } as Entry);

describe('linkOf', () => {
  it('gives the safe link and host of an entry', () => {
    expect(linkOf(entry('https://www.example.test/login'))).toEqual({ href: 'https://www.example.test/login', host: 'example.test' });
    expect(linkOf(entry('javascript:alert(1)'))).toEqual({ href: null, host: '' });
  });

  it('returns the same object for the same entry and a fresh one for a new entry', () => {
    const a = entry('https://example.test');
    expect(linkOf(a)).toBe(linkOf(a));
    expect(linkOf(entry('https://example.test'))).not.toBe(linkOf(a));
  });

  it('keeps no cache keyed by the URL string', () => {
    expect(Object.keys(entries)).not.toContain('safeUrlCache');
    expect(entries.safeUrl('https://example.test/a')).toBe('https://example.test/a');
  });
});
