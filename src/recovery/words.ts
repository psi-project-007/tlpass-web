import { deriveRecoveryKeys, generateRecoveryWords, InvalidRecoveryPhraseError } from '@psi-project-007/tlpass-crypto';

/*
 * The recovery word list and word check (TPASS-219).
 *
 * tlpass-crypto 0.2.0 exports RECOVERY_WORDS and checkRecoveryWords. Until that version is
 * published this module reads the same list through the 0.1.0 API: generateRecoveryWords maps
 * each 11-bit group of the entropy to a word, so feeding it chosen entropy names every word in
 * list order. The check goes through deriveRecoveryKeys, which refuses an unknown word or a bad
 * checksum. Swap both for the package exports once 0.2.0 is out.
 */

let list: Promise<readonly string[]> | null = null;

/** The 2048 BIP-39 English words, in list order. */
export function recoveryWords(): Promise<readonly string[]> {
  list ??= (async () => {
    const out: string[] = [];
    for (let start = 0; start < 2048; start += 11) {
      // 11 words of 11 bits fill the first 121 bits; the rest is padding.
      const bits = Array.from({ length: 11 }, (_, k) => Math.min(start + k, 2047).toString(2).padStart(11, '0')).join('').padEnd(128, '0');
      const entropy = new Uint8Array(16).map((_, i) => parseInt(bits.slice(i * 8, i * 8 + 8), 2));
      const words = await generateRecoveryWords(() => entropy);
      out.push(...words.slice(0, Math.min(11, 2048 - start)));
    }
    return Object.freeze(out);
  })();
  return list;
}

export interface RecoveryWordsCheck {
  unknown: number[];
  checksumOk: boolean;
}

/** Same contract as tlpass-crypto 0.2.0 checkRecoveryWords. */
export async function checkRecoveryWords(words: readonly string[]): Promise<RecoveryWordsCheck> {
  const known = new Set(await recoveryWords());
  const normalized = words.map((w) => w.trim().toLowerCase());
  const unknown = normalized.flatMap((w, i) => (known.has(w) ? [] : [i]));
  if (unknown.length || normalized.length !== 12) return { unknown, checksumOk: false };
  try {
    await deriveRecoveryKeys(normalized.join(' '));
    return { unknown, checksumOk: true };
  } catch (err) {
    if (err instanceof InvalidRecoveryPhraseError) return { unknown, checksumOk: false };
    throw err;
  }
}

/**
 * Resolves what was typed in one box: case and spaces are ignored, and 4 letters are enough
 * because no two BIP-39 words share their first 4 letters.
 */
export function resolveWord(list: readonly string[], typed: string): { word: string | null; unknown: boolean } {
  const t = typed.replace(/\s+/g, '').toLowerCase();
  if (!t) return { word: null, unknown: false };
  const candidates = list.filter((w) => w.startsWith(t));
  if (candidates.includes(t)) return { word: t, unknown: false };
  if (t.length >= 4 && candidates.length === 1) return { word: candidates[0], unknown: false };
  return { word: null, unknown: candidates.length === 0 };
}

/** The recovery key as "Copy words" puts it on the clipboard: one numbered word per line. */
export function numberedWords(words: string[]): string {
  return words.map((w, i) => `${i + 1}. ${w}`).join('\n');
}
