import { useEffect, useRef, type ReactNode } from 'react';
import { Logo } from '../components/ui';

/** Ctrl+Shift+L, or Cmd+Shift+L on a Mac, locks the vault from any vault screen (TLP-014). */
export function isLockShortcut(event: KeyboardEvent): boolean {
  return event.shiftKey && (event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 'l';
}

/**
 * The frame every vault screen shares: the header with the Lock button, so locking is always
 * one click (or the shortcut) away. When the vault view goes away, every input inside it is
 * overwritten first, so no typed or revealed value stays in the DOM.
 */
export function VaultLayout({
  email,
  onLock,
  onLogout,
  search,
  tools,
  children,
}: {
  email: string;
  onLock: () => void;
  onLogout: () => void;
  search?: ReactNode;
  tools?: ReactNode;
  children: ReactNode;
}) {
  const root = useRef<HTMLDivElement>(null);
  const lockRef = useRef(onLock);
  lockRef.current = onLock;

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!isLockShortcut(event)) return;
      event.preventDefault();
      lockRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  useEffect(() => {
    const node = root.current;
    return () => {
      node?.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>('input, textarea').forEach((field) => {
        field.value = '';
      });
    };
  }, []);

  return (
    <div className="app" ref={root}>
      <header className="topbar">
        <Logo small />
        {search}
        <div className="topbar-actions">
          {tools}
          <button className="secondary" onClick={onLock} title="Lock the vault (Ctrl+Shift+L)" aria-keyshortcuts="Control+Shift+L Meta+Shift+L">
            Lock
          </button>
          <button className="ghost" onClick={onLogout} title={email}>Log out</button>
        </div>
      </header>
      {children}
    </div>
  );
}
