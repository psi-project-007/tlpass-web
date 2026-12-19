import { describe, expect, it } from 'vitest';
import { generateRecoveryWords } from '@psi-project-007/tlpass-crypto';
import { checkRecoveryWords, recoveryWords, resolveWord } from './words';

// Published BIP-39 test vector (entropy 7f7f…7f), fake data only.
const VECTOR = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');

describe('recoveryWords', () => {
  it('is the BIP-39 English list in order', async () => {
    const list = await recoveryWords();
    expect(list).toHaveLength(2048);
    expect([list[0], list[1], list[1019], list[2047]]).toEqual(['abandon', 'ability', 'legal', 'zoo']);
    const hash = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(list.join('\n') + '\n'));
    expect(Buffer.from(hash).toString('hex')).toBe('2f5eed53a4727b4bf8880d8f3f199efc90e58503646d9ff8eff3a2ed3b24dbda');
  });

  it('tells every word apart by its first 4 letters', async () => {
    expect(new Set((await recoveryWords()).map((w) => w.slice(0, 4))).size).toBe(2048);
  });

  it('holds every generated word', async () => {
    const list = new Set(await recoveryWords());
    for (const w of await generateRecoveryWords()) expect(list.has(w)).toBe(true);
  });
});

describe('checkRecoveryWords', () => {
  it('accepts right words in any case with spaces', async () => {
    expect(await checkRecoveryWords(VECTOR.map((w) => ` ${w.toUpperCase()}  `))).toEqual({ unknown: [], checksumOk: true });
  });

  it('lists unknown words', async () => {
    const typed = [...VECTOR];
    typed[4] = 'wavy';
    expect(await checkRecoveryWords(typed)).toEqual({ unknown: [4], checksumOk: false });
  });

  it('catches a wrong but known word with the checksum', async () => {
    const typed = [...VECTOR];
    typed[0] = 'winner';
    expect(await checkRecoveryWords(typed)).toEqual({ unknown: [], checksumOk: false });
  });
});

describe('resolveWord', () => {
  const list = ['abandon', 'ability', 'able', 'zoo'];
  it.each([
    ['ABAN', 'abandon'],
    [' a b a n ', 'abandon'],
    ['able', 'able'],
    ['zoo', 'zoo'],
  ])('%s resolves to %s', (typed, word) => expect(resolveWord(list, typed)).toEqual({ word, unknown: false }));

  it('waits while a prefix is too short', () => expect(resolveWord(list, 'ab')).toEqual({ word: null, unknown: false }));
  it('flags text no word starts with', () => expect(resolveWord(list, 'abx')).toEqual({ word: null, unknown: true }));
  it('flags a word with extra letters', () => expect(resolveWord(list, 'abandons')).toEqual({ word: null, unknown: true }));
  it('treats empty as not typed', () => expect(resolveWord(list, '  ')).toEqual({ word: null, unknown: false }));
});
