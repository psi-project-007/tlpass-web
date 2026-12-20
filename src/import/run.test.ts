import { describe, expect, it } from 'vitest';
import { emptyEntry } from '../lib/entries';
import { BATCH_SIZE, ImportStoppedError, runImport } from './run';

const entries = (n: number) => Array.from({ length: n }, (_, i) => ({ ...emptyEntry(), name: `Fake ${i}` }));

describe('runImport', () => {
  it('sends batches paced to about 5 entries a second and reports progress', async () => {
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
    expect(waits).toEqual([2000, 2000]);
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

  // Codex (web #39): a lock during an import stops it and drops the rows not yet saved.
  it('stops at the next batch when the vault locks, and drops the rows not yet saved', async () => {
    const rows = entries(11);
    const locked = new AbortController();
    const batches: number[] = [];
    const err = await runImport(
      rows,
      async (b) => void batches.push(b.length),
      (n) => {
        if (n === 10) locked.abort(new Error('locked')); // the lock arrives at the 10-row progress
      },
      async () => undefined,
      () => 0,
      locked.signal,
    ).catch((e: unknown) => e);
    expect(batches).toEqual([10]);
    expect(err).toBeInstanceOf(ImportStoppedError);
    expect((err as ImportStoppedError).saved).toBe(10);
    expect(rows).toHaveLength(0);
  });

  it('a lock during the pacing wait ends the wait and sends nothing more', async () => {
    const rows = entries(20);
    const locked = new AbortController();
    const batches: number[] = [];
    const err = await runImport(
      rows,
      async (b) => void batches.push(b.length),
      () => undefined,
      async () => void locked.abort(new Error('locked')),
      () => 0,
      locked.signal,
    ).catch((e: unknown) => e);
    expect(batches).toEqual([10]);
    expect((err as ImportStoppedError).saved).toBe(10);
    expect(rows).toHaveLength(0);
  });

  it('a lock while a batch is on its way keeps that batch counted and starts no other', async () => {
    const rows = entries(30);
    const locked = new AbortController();
    const batches: number[] = [];
    const err = await runImport(
      rows,
      async (b) => {
        batches.push(b.length);
        if (batches.length === 2) locked.abort(new Error('locked'));
      },
      () => undefined,
      async () => undefined,
      () => 0,
      locked.signal,
    ).catch((e: unknown) => e);
    expect(batches).toEqual([10, 10]);
    expect((err as ImportStoppedError).saved).toBe(20);
    expect(rows).toHaveLength(0);
  });

  // Codex (web #39): the rows go at the lock itself, while the batch's request is still pending.
  it('drops every row, the batch on its way included, as soon as the vault locks', async () => {
    const rows = entries(11);
    const locked = new AbortController();
    let sentBatch: unknown[] = [];
    let answer!: () => void;
    const run = runImport(
      rows,
      (b) => {
        sentBatch = b;
        return new Promise<void>((r) => (answer = r)); // the request is on its way
      },
      () => undefined,
      async () => undefined,
      () => 0,
      locked.signal,
    ).catch((e: unknown) => e);
    await Promise.resolve();
    expect(sentBatch).toHaveLength(10);
    locked.abort(new Error('locked'));
    expect(rows).toHaveLength(0);
    expect(sentBatch).toHaveLength(0);
    answer();
    const err = await run;
    expect((err as ImportStoppedError).saved).toBe(10);
  });
});
