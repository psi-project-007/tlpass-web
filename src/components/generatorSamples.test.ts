import { generatePassword, type GeneratorOptions } from '@psi-project-007/tlpass-crypto';
import { describe, expect, it } from 'vitest';
import { GENERATOR_DEFAULTS } from './Generator';

// TPASS-185 (TLP-023 AC1, AC3, AC4): statistical checks over 10,000 passwords each.

const SAMPLES = 10_000;
const TYPES = { upper: /[A-Z]/, lower: /[a-z]/, digits: /[0-9]/, symbols: /[^A-Za-z0-9]/ } as const;
type Type = keyof typeof TYPES;

const sample = (options: GeneratorOptions) => Array.from({ length: SAMPLES }, () => generatePassword(options));

describe('generator defaults', () => {
  it('are 20 characters with all four types', () => {
    expect(GENERATOR_DEFAULTS).toEqual({ length: 20, upper: true, lower: true, digits: true, symbols: true, excludeLookAlikes: false });
  });
});

describe(`${SAMPLES} generated passwords`, () => {
  it('with the defaults are 20 characters and contain every type', () => {
    const bad = sample(GENERATOR_DEFAULTS).filter((pw) => pw.length !== 20 || !Object.values(TYPES).every((re) => re.test(pw)));
    expect(bad.length).toBe(0);
  });

  it("with 'avoid look-alike characters' contain none of 0 O o l 1 I", () => {
    const bad = sample({ ...GENERATOR_DEFAULTS, length: 8, excludeLookAlikes: true }).filter((pw) => /[0Oo1lI]/.test(pw));
    expect(bad.length).toBe(0);
  });

  it.each<[string, Type[], number]>([
    ['upper and digits', ['upper', 'digits'], 8],
    ['lower and symbols', ['lower', 'symbols'], 12],
    ['digits only', ['digits'], 8],
    ['all but symbols', ['upper', 'lower', 'digits'], 64],
  ])('with %s contain every selected type and nothing else', (_, chosen, length) => {
    const options: GeneratorOptions = {
      length,
      excludeLookAlikes: true,
      upper: chosen.includes('upper'),
      lower: chosen.includes('lower'),
      digits: chosen.includes('digits'),
      symbols: chosen.includes('symbols'),
    };
    const off = (Object.keys(TYPES) as Type[]).filter((t) => !chosen.includes(t));
    const bad = sample(options).filter(
      (pw) => pw.length !== length || !chosen.every((t) => TYPES[t].test(pw)) || off.some((t) => TYPES[t].test(pw)),
    );
    expect(bad.length).toBe(0);
  });
});
