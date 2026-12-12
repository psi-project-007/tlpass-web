// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { VaultLayout, isLockShortcut } from './Layout';

// TPASS-164: the shared vault layout, its Lock button and the Ctrl/Cmd+Shift+L shortcut.

afterEach(cleanup);

function renderLayout(onLock = vi.fn()) {
  const view = render(
    <VaultLayout email="user@example.test" onLock={onLock} onLogout={vi.fn()}>
      <input aria-label="Password" defaultValue="" />
      <textarea aria-label="Notes" defaultValue="" />
    </VaultLayout>,
  );
  return { onLock, ...view };
}

describe('vault layout (TPASS-164)', () => {
  it('shows the Lock button, which locks', () => {
    const { onLock } = renderLayout();
    fireEvent.click(screen.getByRole('button', { name: 'Lock' }));
    expect(onLock).toHaveBeenCalledOnce();
  });

  it('locks on Ctrl+Shift+L and Cmd+Shift+L', () => {
    const { onLock } = renderLayout();
    fireEvent.keyDown(window, { key: 'L', ctrlKey: true, shiftKey: true });
    fireEvent.keyDown(window, { key: 'l', metaKey: true, shiftKey: true });
    expect(onLock).toHaveBeenCalledTimes(2);
  });

  it('ignores other keys', () => {
    const { onLock } = renderLayout();
    fireEvent.keyDown(window, { key: 'l' });
    fireEvent.keyDown(window, { key: 'L', shiftKey: true });
    fireEvent.keyDown(window, { key: 'l', ctrlKey: true });
    fireEvent.keyDown(window, { key: 'L', ctrlKey: true, shiftKey: true, altKey: true });
    expect(onLock).not.toHaveBeenCalled();
    expect(isLockShortcut(new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, shiftKey: true }))).toBe(false);
  });

  it('overwrites every input before the vault view goes away', () => {
    const { unmount } = renderLayout();
    const password = screen.getByLabelText<HTMLInputElement>('Password');
    const notes = screen.getByLabelText<HTMLTextAreaElement>('Notes');
    fireEvent.change(password, { target: { value: 'Sample-Secret-1' } });
    fireEvent.change(notes, { target: { value: 'a private note' } });
    unmount();
    expect(password.value).toBe('');
    expect(notes.value).toBe('');
  });

  it('stops listening for the shortcut once unmounted', () => {
    const { onLock, unmount } = renderLayout();
    unmount();
    fireEvent.keyDown(window, { key: 'L', ctrlKey: true, shiftKey: true });
    expect(onLock).not.toHaveBeenCalled();
  });
});
