import { safeUrl } from '../lib/entries';

/** Opens an entry's website in a new tab with no opener and no referrer. Renders nothing for non-http(s) links. */
export function OpenButton({ url, href: given, label = 'Open', ariaLabel, className = 'secondary btn-sm' }: {
  url: string;
  /** The already checked link (from linkOf), so a list row does not parse the URL again. */
  href?: string | null;
  label?: string;
  ariaLabel?: string;
  className?: string;
}) {
  const href = given === undefined ? safeUrl(url) : given;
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
