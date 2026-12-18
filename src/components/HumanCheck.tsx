import { useEffect, useRef, useState } from 'react';
import { config } from '../config';
import { ErrorText } from './ui';

/** Cloudflare Turnstile's browser API (explicit rendering). */
interface Turnstile {
  render(el: HTMLElement, options: Record<string, unknown>): string;
  remove(id: string): void;
}

declare global {
  interface Window {
    turnstile?: Turnstile;
  }
}

export const TURNSTILE_SCRIPT = 'https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit';

let loading: Promise<Turnstile> | null = null;

/** Adds Cloudflare's script once per page; a failed load can be tried again. */
function loadTurnstile(): Promise<Turnstile> {
  if (window.turnstile) return Promise.resolve(window.turnstile);
  loading ??= new Promise<Turnstile>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = TURNSTILE_SCRIPT;
    script.async = true;
    script.onload = () => (window.turnstile ? resolve(window.turnstile) : reject(new Error('turnstile')));
    script.onerror = () => reject(new Error('turnstile'));
    document.head.appendChild(script);
  }).catch((err) => {
    loading = null;
    throw err;
  });
  return loading;
}

/**
 * The human check shown on the login screen during and after a login lock (TLP-005). It
 * hands each token to onToken, and '' when the token expires or the check fails. A token
 * passes once, so the login screen mounts a new check (a new key) after every attempt.
 * onToken must keep its identity between renders, like a state setter.
 */
export function HumanCheck({ onToken }: { onToken: (token: string) => void }) {
  const box = useRef<HTMLDivElement>(null);
  const [failed, setFailed] = useState(false);
  const [passed, setPassed] = useState(false);

  useEffect(() => {
    let live = true;
    let id: string | undefined;
    loadTurnstile().then(
      (turnstile) => {
        if (!live || !box.current) return;
        id = turnstile.render(box.current, {
          sitekey: config.turnstileSiteKey,
          action: 'login',
          callback: (token: string) => {
            setPassed(true);
            onToken(token);
          },
          'expired-callback': () => {
            setPassed(false);
            onToken('');
          },
          'error-callback': () => {
            setPassed(false);
            onToken('');
          },
        });
      },
      () => live && setFailed(true),
    );
    return () => {
      live = false;
      if (id) window.turnstile?.remove(id);
    };
  }, [onToken]);

  return (
    <div className="human-check">
      <div ref={box} data-testid="human-check" data-passed={passed} />
      {failed && <ErrorText>The human check could not load. Check your connection, then reload the page.</ErrorText>}
    </div>
  );
}
