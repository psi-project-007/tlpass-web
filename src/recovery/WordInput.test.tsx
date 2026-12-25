// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { WordInput, type WordInputState } from './WordInput';
import { numberedWords } from './words';

// Published BIP-39 test vector (entropy 7f7f…7f), fake data only.
const VECTOR = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');
const ALL = Array.from({ length: 12 }, (_, i) => i);

afterEach(cleanup);

const box = (n: number) => screen.getByRole('textbox', { name: `Word ${n}` }) as HTMLInputElement;
const last = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls.at(-1)![0] as WordInputState;

describe('WordInput', () => {
  it('completes a word from 4 letters, ignoring case and spaces', async () => {
    const onChange = vi.fn();
    render(<WordInput positions={[1, 6, 10]} onChange={onChange} />);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    fireEvent.change(box(2), { target: { value: ' WIN ' } });
    expect(last(onChange).words[0]).toBeNull();
    fireEvent.change(box(2), { target: { value: ' WiNn ' } });
    await waitFor(() => expect(last(onChange).words[0]).toBe('winner'));
    expect(screen.getByText('winner')).toBeTruthy();
    fireEvent.blur(box(2));
    expect(box(2).value).toBe('winner');
    fireEvent.change(box(7), { target: { value: 'W O R T' } });
    fireEvent.change(box(11), { target: { value: 'THANK' } });
    await waitFor(() => expect(last(onChange)).toEqual({ words: ['winner', 'worth', 'thank'], complete: true }));
  });

  it('flags an unknown word before submit', async () => {
    const onChange = vi.fn();
    render(<WordInput positions={[0, 1, 2]} onChange={onChange} />);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    fireEvent.change(box(1), { target: { value: 'legalx' } });
    await waitFor(() => expect(box(1).getAttribute('aria-invalid')).toBe('true'));
    expect(screen.getByRole('alert').textContent).toBe('Not a recovery word');
    expect(last(onChange).complete).toBe(false);
  });

  it('shows "One of the words is wrong" for a bad checksum', async () => {
    const onChange = vi.fn();
    render(<WordInput positions={ALL} onChange={onChange} />);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    const wrong = [...VECTOR];
    wrong[0] = 'winner';
    wrong.forEach((w, i) => fireEvent.change(box(i + 1), { target: { value: w } }));
    expect(await screen.findByText('One of the words is wrong')).toBeTruthy();
    expect(last(onChange).complete).toBe(false);
    fireEvent.change(box(1), { target: { value: 'legal' } });
    await waitFor(() => expect(screen.queryByText('One of the words is wrong')).toBeNull());
    await waitFor(() => expect(last(onChange)).toEqual({ words: VECTOR, complete: true }));
  });

  it('fills all 12 boxes from a paste', async () => {
    const onChange = vi.fn();
    render(<WordInput positions={ALL} onChange={onChange} />);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    fireEvent.paste(box(1), { clipboardData: { getData: () => `  ${VECTOR.map((w, i) => (i % 2 ? w.toUpperCase() : w)).join('\n  ')} ` } });
    expect(ALL.map((i) => box(i + 1).value.toLowerCase())).toEqual(VECTOR);
    await waitFor(() => expect(last(onChange)).toEqual({ words: VECTOR, complete: true }));
  });

  it('fills all 12 boxes, or only the asked ones, from the numbered list Copy words makes', async () => {
    const numbered = numberedWords(VECTOR);
    render(<WordInput positions={ALL} onChange={vi.fn()} />);
    fireEvent.paste(box(1), { clipboardData: { getData: () => numbered } });
    for (let i = 0; i < 12; i++) expect(box(i + 1)).toHaveValue(VECTOR[i]);
    cleanup();

    render(<WordInput positions={[2, 6, 11]} onChange={vi.fn()} />);
    fireEvent.paste(box(3), { clipboardData: { getData: () => numbered } });
    expect([box(3), box(7), box(12)].map((b) => (b as HTMLInputElement).value)).toEqual([VECTOR[2], VECTOR[6], VECTOR[11]]);
  });

  it('fills only the asked boxes from a 12-word paste in 3-word mode', async () => {
    const onChange = vi.fn();
    render(<WordInput positions={[2, 5, 11]} onChange={onChange} />);
    await waitFor(() => expect(onChange).toHaveBeenCalled());
    fireEvent.paste(box(3), { clipboardData: { getData: () => VECTOR.join(' ') } });
    await waitFor(() => expect(last(onChange)).toEqual({ words: ['thank', 'sausage', 'yellow'], complete: true }));
  });
});
