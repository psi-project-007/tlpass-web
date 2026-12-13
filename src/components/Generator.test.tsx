// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Generator } from './Generator';

// TPASS-184 (TLP-023 AC2, AC5): the generator panel.

afterEach(cleanup);

const shown = () => screen.getByTestId('generated-password').textContent!;
const box = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

describe('Generator', () => {
  it('shows a 20-character password with every type on open', () => {
    render(<Generator onCopy={vi.fn()} />);
    expect(shown()).toHaveLength(20);
    for (const re of [/[A-Z]/, /[a-z]/, /[0-9]/, /[^A-Za-z0-9]/]) expect(shown()).toMatch(re);
  });

  it('has a length slider from 8 to 64, and a new length regenerates at once', () => {
    render(<Generator onCopy={vi.fn()} />);
    const slider = screen.getByRole('slider') as HTMLInputElement;
    expect([slider.min, slider.max, slider.value]).toEqual(['8', '64', '20']);
    for (const length of [8, 64, 33]) {
      fireEvent.change(slider, { target: { value: String(length) } });
      expect(shown()).toHaveLength(length);
    }
  });

  it('has the four type switches and the look-alike option, and a switch regenerates at once', () => {
    render(<Generator onCopy={vi.fn()} />);
    for (const label of ['A–Z', 'a–z', '0–9', '!@#']) expect(box(label).checked).toBe(true);
    expect(box('No look-alikes').checked).toBe(false);

    fireEvent.click(box('!@#'));
    expect(shown()).not.toMatch(/[^A-Za-z0-9]/);
    fireEvent.click(box('A–Z'));
    fireEvent.click(box('a–z'));
    expect(shown()).toMatch(/^[0-9]{20}$/);
    fireEvent.click(box('No look-alikes'));
    expect(shown()).not.toMatch(/[01]/);
  });

  it('keeps at least one type selected', () => {
    render(<Generator onCopy={vi.fn()} />);
    for (const label of ['A–Z', 'a–z', '!@#']) fireEvent.click(box(label));
    fireEvent.click(box('0–9'));
    expect(box('0–9').checked).toBe(true);
    expect(shown()).toMatch(/^[0-9]{20}$/);
  });

  it('regenerates on demand and shows a strength label', () => {
    render(<Generator onCopy={vi.fn()} />);
    const seen = new Set([shown()]);
    for (let i = 0; i < 5; i++) {
      fireEvent.click(screen.getByTitle('Generate another'));
      seen.add(shown());
    }
    expect(seen.size).toBe(6);
    expect(screen.getByLabelText(/^Strength: /).getAttribute('aria-label')).toBe('Strength: Very strong');
  });

  it("'Use this password' hands the shown password to the form", () => {
    const onUse = vi.fn();
    render(<Generator onCopy={vi.fn()} onUse={onUse} />);
    fireEvent.click(screen.getByRole('button', { name: 'Use this password' }));
    expect(onUse).toHaveBeenCalledWith(shown());
  });
});
