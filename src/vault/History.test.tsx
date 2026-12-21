// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { History } from './History';
import { REVEAL_MS } from './reveal';

// TPASS-206: password history in the entry view. Fake data only.

// The fixed dates below stay inside the 30-day rule only near them, so every test runs on a fixed clock.
const TODAY = Date.parse('2026-12-21T10:00:00Z');
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(TODAY);
});

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const ITEMS = [
  { password: 'Fake-Old-222', replacedAt: '2026-12-17T10:00:00Z' },
  { password: 'Fake-Old-111', replacedAt: '2026-12-10T10:00:00Z' },
];

describe('History', () => {
  it('hides every row again when the history changes (a new password moves the rows down)', () => {
    vi.useFakeTimers();
    const { rerender } = render(<History items={ITEMS} onCopy={vi.fn()} />);
    fireEvent.click(screen.getAllByRole('button', { name: /^Reveal/ })[0]);
    expect(screen.getAllByTestId('history-password')[0]).toHaveTextContent('Fake-Old-222');
    const next = [{ password: 'Fake-Old-333', replacedAt: '2026-12-18T10:00:00Z' }, ...ITEMS];
    rerender(<History items={next} onCopy={vi.fn()} />);
    expect(screen.getByTestId('password-history')).not.toHaveTextContent('Fake-Old');
    expect(screen.getAllByRole('button', { name: /^Reveal/ })).toHaveLength(3);
    // The old 30-second timer is gone too: a new reveal stays for its full 30 seconds.
    act(() => void vi.advanceTimersByTime(REVEAL_MS - 1000));
    fireEvent.click(screen.getAllByRole('button', { name: /^Reveal/ })[1]);
    act(() => void vi.advanceTimersByTime(2000));
    expect(screen.getAllByTestId('history-password')[1]).toHaveTextContent('Fake-Old-222');
  });

  it('shows each old password hidden, with the date it was replaced (AC1)', () => {
    render(<History items={ITEMS} onCopy={vi.fn()} />);
    const rows = screen.getAllByTestId('history-password');
    expect(rows).toHaveLength(2);
    expect(screen.getByTestId('password-history')).not.toHaveTextContent('Fake-Old');
    expect(screen.getByTestId('password-history')).toHaveTextContent(new Date(ITEMS[0].replacedAt).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' }));
  });

  it('reveals one item, hides it again after 30 seconds, and copies through the vault copy', () => {
    vi.useFakeTimers();
    const onCopy = vi.fn();
    render(<History items={ITEMS} onCopy={onCopy} />);
    fireEvent.click(screen.getAllByRole('button', { name: /^Reveal/ })[1]);
    expect(screen.getAllByTestId('history-password')[1]).toHaveTextContent('Fake-Old-111');
    expect(screen.getAllByTestId('history-password')[0]).not.toHaveTextContent('Fake-Old-222');
    act(() => void vi.advanceTimersByTime(REVEAL_MS));
    expect(screen.getByTestId('password-history')).not.toHaveTextContent('Fake-Old');
    fireEvent.click(screen.getAllByRole('button', { name: /^Copy/ })[0]);
    expect(onCopy).toHaveBeenCalledWith('Fake-Old-222');
  });

  it('shows nothing without history', () => {
    render(<History items={[]} onCopy={vi.fn()} />);
    expect(screen.queryByTestId('password-history')).toBeNull();
  });

  it('drops a row at its 30-day cutoff while the entry stays open, and an expired row copies or reveals nothing (TPASS-49 AC2)', () => {
    vi.useFakeTimers();
    const cutoff = Date.parse('2026-12-10T10:00:00Z') + 30 * 86_400_000; // the older item expires
    vi.setSystemTime(cutoff - 1000);
    const onCopy = vi.fn();
    render(<History items={ITEMS} onCopy={onCopy} />);
    expect(screen.getAllByTestId('history-password')).toHaveLength(2);

    // The clock passes the cutoff before anything re-renders: a click on the old row does nothing.
    vi.setSystemTime(cutoff + 1000);
    fireEvent.click(screen.getAllByRole('button', { name: /^Copy/ })[1]);
    expect(onCopy).not.toHaveBeenCalled();
    expect(screen.getAllByTestId('history-password')).toHaveLength(1);
    fireEvent.click(screen.getAllByRole('button', { name: /^Copy/ })[0]);
    expect(onCopy).toHaveBeenCalledWith('Fake-Old-222');
  });

  it('removes the row by itself when its 30 days end, also while it is revealed', () => {
    vi.useFakeTimers();
    const cutoff = Date.parse('2026-12-10T10:00:00Z') + 30 * 86_400_000;
    vi.setSystemTime(cutoff - 1000);
    render(<History items={ITEMS} onCopy={vi.fn()} />);
    fireEvent.click(screen.getAllByRole('button', { name: /^Reveal/ })[1]);
    expect(screen.getByTestId('password-history')).toHaveTextContent('Fake-Old-111');
    act(() => void vi.advanceTimersByTime(2000));
    expect(screen.getAllByTestId('history-password')).toHaveLength(1);
    expect(screen.getByTestId('password-history')).not.toHaveTextContent('Fake-Old-111');
  });
});
