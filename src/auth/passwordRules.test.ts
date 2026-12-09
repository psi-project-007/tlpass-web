import { describe, expect, it } from 'vitest';
import { checkRules } from './passwordRules';

describe('checkRules', () => {
  it('reports each rule', () => {
    expect(checkRules('')).toEqual({ length: false, upper: false, lower: false, number: false, allMet: false });
    expect(checkRules('abcdefghijkl')).toMatchObject({ length: true, lower: true, upper: false, number: false, allMet: false });
    expect(checkRules('ABCDEFGHIJKL')).toMatchObject({ upper: true, lower: false });
    expect(checkRules('Short1a')).toMatchObject({ length: false, upper: true, lower: true, number: true, allMet: false });
  });

  it('passes a password that meets every rule', () => {
    expect(checkRules('Correct horse 9').allMet).toBe(true);
  });

  it('counts characters, not UTF-16 units', () => {
    expect(checkRules('Aa1😀😀😀😀😀😀😀😀😀').length).toBe(true);
    expect(checkRules('Aa1😀😀😀😀😀😀😀😀').length).toBe(false);
  });
});
