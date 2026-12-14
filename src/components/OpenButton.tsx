import { safeUrl } from '../lib/entries';

/** Opens an entry's website in a new tab with no opener and no referrer. Renders nothing for non-http(s) links. */
export function OpenButton({ url, label = 'Open', ariaLabel, className = 'secondary btn-sm' }: {
  url: string;
  label?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const href = safeUrl(url);
  if (!href) return null;
  return (
    <button
      type="button"
      className={className}
      aria-label={ariaLabel}
      onClick={() => {
        window.open(href, '_blank', 'noopener,noreferrer');
      }}
    >
      {label}
    </button>
  );
}
