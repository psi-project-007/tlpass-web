import type { Category, Entry } from '../lib/entries';

/** Lower case with accents removed, so "Café" matches "cafe" (TLP-025). */
export const fold = (text: string) => text.normalize('NFD').replace(/\p{Diacritic}/gu, '').toLowerCase();

/**
 * The text search looks at: name, link and username, never notes or the password. Computed once
 * per decrypted entry and kept in memory beside it, so typing over 1,000 entries stays fast.
 */
const searchText = new WeakMap<Entry, string>();
function textOf(entry: Entry): string {
  let text = searchText.get(entry);
  if (text === undefined) {
    text = fold([entry.name, entry.url, entry.username].join('\n'));
    searchText.set(entry, text);
  }
  return text;
}

/** Search and one category combine; 'All' means any category. The query never leaves the browser. */
export function filterEntries(entries: Entry[], query: string, category: Category | 'All'): Entry[] {
  const q = fold(query.trim());
  return entries.filter((e) => (category === 'All' || e.category === category) && (!q || textOf(e).includes(q)));
}

const isTyping = (target: EventTarget | null) =>
  target instanceof HTMLElement &&
  (target.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(target.tagName));

/** '/' (when not typing in another field) and Ctrl+K or Cmd+K move focus to the search box. */
export function isSearchShortcut(event: KeyboardEvent): boolean {
  if (event.key === '/' && !event.ctrlKey && !event.metaKey && !event.altKey) return !isTyping(event.target);
  return (event.ctrlKey || event.metaKey) && !event.altKey && !event.shiftKey && event.key.toLowerCase() === 'k';
}
