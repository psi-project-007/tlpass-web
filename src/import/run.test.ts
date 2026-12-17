import { describe, expect, it } from 'vitest';
import { emptyEntry } from '../lib/entries';
import { BATCH_SIZE, ImportStoppedError, runImport } from './run';

const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ ...emptyEntry(), name: `Fake ${i}` }));

describe('runImport', () => {
  it('sends batches paced to about 10 entries a second and reports progress', async () => {
    let clock = 0;
    const waits: number[] = [];
    const batches: number[] = [];
    const progress: number[] = [];
    const saved = await runImport(
      entries(25),
      async (b) => void batches.push(b.length),
      (n) => progress.push(n),
      async (ms) => {
        waits.push(ms);
        clock += ms;
      },
      () => clock,
    );
    expect(saved).toBe(25);
    expect(batches).toEqual([BATCH_SIZE, BATCH_SIZE, 5]);
    expect(progress).toEqual([10, 20, 25]);
    expect(waits).toEqual([1000, 1000]);
  });

  it('stops at a failed batch and says how many were saved before it', async () => {
    let calls = 0;
    const err = await runImport(
      entries(30),
      async () => {
        if (++calls === 3) throw new Error('offline');
      },
      () => undefined,
      async () => undefined,
    ).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ImportStoppedError);
    expect((err as ImportStoppedError).saved).toBe(20);
  });
});
