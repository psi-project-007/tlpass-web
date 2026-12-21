// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { OpenButton } from './OpenButton';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('OpenButton', () => {
  it.each(['https://example.test/login', 'http://example.test', 'example.test'])('shows for %s', (url) => {
    render(<OpenButton url={url} />);
    expect(screen.getByRole('button', { name: 'Open' })).toBeTruthy();
  });

  it.each(['javascript:alert(1)', 'data:text/html,hi', 'ftp://example.test', 'file:///etc/passwd', 'mailto:a@example.test', '', '   '])(
    'hides for %s',
    (url) => {
      render(<OpenButton url={url} />);
      expect(screen.queryByRole('button')).toBeNull();
    },
  );

  it('opens a new tab with noopener and noreferrer', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<OpenButton url="https://example.test/login" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(open).toHaveBeenCalledWith('https://example.test/login', '_blank', 'noopener,noreferrer');
  });
});

describe('OpenButton with a checked link', () => {
  it('uses the given link and hides for null', () => {
    const open = vi.spyOn(window, 'open').mockReturnValue(null);
    render(<OpenButton url="ignored" href="https://example.test/checked" />);
    fireEvent.click(screen.getByRole('button', { name: 'Open' }));
    expect(open).toHaveBeenCalledWith('https://example.test/checked', '_blank', 'noopener,noreferrer');
    cleanup();
    render(<OpenButton url="https://example.test" href={null} />);
    expect(screen.queryByRole('button')).toBeNull();
  });
});
