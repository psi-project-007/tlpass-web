import { hostOf, safeUrl, type Entry } from '../lib/entries';

export interface EntryLink {
  /** The http(s) link the Open button may use, or null. */
  href: string | null;
  /** The host shown in the list, without www. */
  host: string;
}

/*
 * Parsed links per decrypted entry, so list rows do not parse every URL on each search
 * keystroke (TPASS-191). Keyed weakly on the entry object: when the vault locks and its
 * entries are dropped, these values go with them. No module-level cache keyed by the URL
 * string, which would keep decrypted links after lock or logout.
 */
const links = new WeakMap<Entry, EntryLink>();

export function linkOf(entry: Entry): EntryLink {
  let link = links.get(entry);
  if (!link) {
    link = { href: safeUrl(entry.url), host: hostOf(entry.url) };
    links.set(entry, link);
  }
  return link;
}
