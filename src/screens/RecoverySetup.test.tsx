// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { LOSS_WARNING, RecoveryKeyConfirm, RecoveryKeyShow } from './RecoveryScreens';

// Published BIP-39 test vector, fake data only.
const WORDS = 'legal winner thank year wave sausage worth useful legal winner thank yellow'.split(' ');

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('RecoveryKeyShow', () => {
  it('shows the 12 words numbered, the loss warning and a printable page built locally', () => {
    const print = vi.fn();
    vi.stubGlobal('print', print);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    render(<RecoveryKeyShow words={WORDS} onNext={() => {}} />);
    const items = screen.getByTestId('recovery-words').querySelectorAll('li');
    expect(Array.from(items, (li) => li.textContent)).toEqual(WORDS.map((w, i) => `${i + 1}${w}`));
    expect(screen.getByRole('note').textContent).toBe(LOSS_WARNING);
    expect(LOSS_WARNING).toMatch(/lose both your master password and this recovery key.*cannot be recovered/);
    fireEvent.click(screen.getByRole('button', { name: 'Download printable page' }));
    expect(print).toHaveBeenCalledOnce();
    expect(fetchSpy).not.toHaveBeenCalled();
    const page = screen.getByTestId('printable-key');
    expect(Array.from(page.querySelectorAll('ol li'), (li) => li.textContent)).toEqual(WORDS);
    expect(page.textContent).toContain('Where to keep it');
    vi.unstubAllGlobals();
  });
});

describe('RecoveryKeyConfirm', () => {
  it('enables Continue only when the 3 asked words are right', async () => {
    const onDone = vi.fn().mockResolvedValue(undefined);
    render(<RecoveryKeyConfirm words={WORDS} onDone={onDone} onBack={() => {}} />);
    const inputs = screen.getAllByRole('textbox') as HTMLInputElement[];
    expect(inputs).toHaveLength(3);
    const asked = inputs.map((i) => Number(i.name.split('-')[1]) - 1);
    expect(new Set(asked).size).toBe(3);
    const cont = screen.getByRole('button', { name: 'Continue' }) as HTMLButtonElement;
    expect(cont.disabled).toBe(true);

    // Known but wrong words keep it disabled and say which.
    const wrong = asked.map((p) => (WORDS[p] === 'zoo' ? 'abandon' : 'zoo'));
    inputs.forEach((input, i) => fireEvent.change(input, { target: { value: wrong[i] } }));
    expect(await screen.findByText(/does not match/)).toBeTruthy();
    expect(cont.disabled).toBe(true);

    // Right words, typed as 4 letters in capitals with spaces, enable it.
    inputs.forEach((input, i) => fireEvent.change(input, { target: { value: ` ${WORDS[asked[i]].slice(0, 4).toUpperCase()} ` } }));
    await waitFor(() => expect(cont.disabled).toBe(false));
    fireEvent.click(cont);
    await waitFor(() => expect(onDone).toHaveBeenCalledOnce());
  });

  it('picks the 3 words at random', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      render(<RecoveryKeyConfirm words={WORDS} onDone={vi.fn()} onBack={() => {}} />);
      seen.add((screen.getAllByRole('textbox') as HTMLInputElement[]).map((x) => x.name).join());
      cleanup();
    }
    expect(seen.size).toBeGreaterThan(1);
  });
});
