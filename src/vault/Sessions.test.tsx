// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Session } from '../lib/api';
import { SessionsScreen, activeAgo } from './Sessions';

// TPASS-154 (TLP-009): the sessions list in Settings.

afterEach(cleanup);

const NOW = Date.parse('2026-12-18T12:00:00Z');
const session = (id: string, over: Partial<Session> = {}): Session => ({
  id,
  device: 'Mac',
  browser: 'Chrome',
  location: 'Cairo, EG',
  createdAt: '2026-12-18T09:00:00Z',
  lastActiveAt: '2026-12-18T11:55:00Z',
  expiresAt: '2026-12-25T09:00:00Z',
  current: false,
  ...over,
});

function renderSessions(list: Session[], over: Partial<Parameters<typeof SessionsScreen>[0]> = {}) {
  const props = {
    email: 'a@example.test',
    load: vi.fn().mockResolvedValue(list),
    endOne: vi.fn().mockResolvedValue(undefined),
    endOthers: vi.fn().mockResolvedValue(undefined),
    onBack: vi.fn(),
    onLock: vi.fn(),
    onLogout: vi.fn(),
    now: () => NOW,
    ...over,
  };
  render(<SessionsScreen {...props} />);
  return props;
}

describe('activeAgo', () => {
  it('says how long ago in whole units', () => {
    expect(activeAgo('2026-12-18T11:59:30Z', NOW)).toBe('Active just now');
    expect(activeAgo('2026-12-18T11:59:00Z', NOW)).toBe('Active 1 minute ago');
    expect(activeAgo('2026-12-18T11:15:00Z', NOW)).toBe('Active 45 minutes ago');
    expect(activeAgo('2026-12-18T09:00:00Z', NOW)).toBe('Active 3 hours ago');
    expect(activeAgo('2026-12-16T12:00:00Z', NOW)).toBe('Active 2 days ago');
    expect(activeAgo('not a date', NOW)).toBe('Active just now');
  });
});

describe('SessionsScreen', () => {
  it('shows device, browser, location and last activity, and marks this device without an end button', async () => {
    renderSessions([
      session('me', { current: true, lastActiveAt: '2026-12-18T12:00:00Z' }),
      session('phone', { device: 'iPhone', browser: 'Safari', location: 'DE' }),
    ]);
    const rows = await screen.findAllByTestId('session-row');
    expect(rows).toHaveLength(2);
    expect(rows[0].textContent).toContain('Mac · Chrome');
    expect(within(rows[0]).getByText('This device')).toBeTruthy();
    expect(within(rows[0]).queryByRole('button')).toBeNull();
    expect(rows[1].textContent).toContain('iPhone · Safari');
    expect(rows[1].textContent).toContain('DE · Active 5 minutes ago');
    expect(within(rows[1]).queryByText('This device')).toBeNull();
    expect(within(rows[1]).getByRole('button', { name: 'End session' })).toBeTruthy();
  });

  it('ends one session and reloads the list', async () => {
    const props = renderSessions([session('me', { current: true }), session('phone', { device: 'iPhone' })]);
    fireEvent.click(await screen.findByRole('button', { name: 'End session' }));
    expect(props.endOne).toHaveBeenCalledWith('phone');
    expect((await screen.findByRole('status')).textContent).toContain('Ended the session on iPhone');
    expect(props.load).toHaveBeenCalledTimes(2);
  });

  it('asks before ending all other sessions, and Cancel ends nothing', async () => {
    const props = renderSessions([session('me', { current: true }), session('a'), session('b')]);
    fireEvent.click(await screen.findByRole('button', { name: 'End all other sessions' }));
    const dialog = screen.getByRole('alertdialog', { name: 'End all other sessions' });
    expect(dialog.textContent).toContain('The 2 other sessions');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(props.endOthers).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'End all other sessions' }));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'End sessions' }));
    expect(props.endOthers).toHaveBeenCalledTimes(1);
    expect((await screen.findByRole('status')).textContent).toContain('Ended all other sessions.');
  });

  it('offers no end-all button when this is the only session', async () => {
    renderSessions([session('me', { current: true })]);
    await screen.findByTestId('session-row');
    expect(screen.queryByRole('button', { name: 'End all other sessions' })).toBeNull();
  });

  it('says so when the list cannot load or a session cannot be ended', async () => {
    renderSessions([], { load: vi.fn().mockRejectedValue(new Error('offline')) });
    expect((await screen.findByRole('status')).textContent).toContain('Could not load your sessions');
    cleanup();
    renderSessions([session('me', { current: true }), session('x')], { endOne: vi.fn().mockRejectedValue(new Error('offline')) });
    fireEvent.click(await screen.findByRole('button', { name: 'End session' }));
    expect((await screen.findByRole('status')).textContent).toContain('Could not end the session');
  });
});
