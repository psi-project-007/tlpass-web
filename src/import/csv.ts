import { hostOf, type EntryData } from '../lib/entries';

/** Parses CSV text (RFC 4180: quoted fields, doubled quotes, line breaks inside quotes). */
export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const src = text.replace(/^\uFEFF/, '');
  for (let i = 0; i < src.length; i++) {
    const c = src[i];
    if (quoted) {
      if (c === '"') {
        if (src[i + 1] === '"') {
          field += '"';
          i++;
        } else quoted = false;
      } else field += c;
    } else if (c === '"' && field === '') quoted = true;
    else if (c === ',') {
      row.push(field);
      field = '';
    } else if (c === '\n' || c === '\r') {
      if (c === '\r' && src[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += c;
  }
  if (field !== '' || row.length) {
    row.push(field);
    rows.push(row);
  }
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

interface Mapping {
  name: string;
  url: string;
  username: string;
  password: string;
  notes?: string;
  /** Only rows where this column has this value are entries (Bitwarden: type = login). */
  only?: [string, string];
}

/** Column mapping per source (design doc, CSV import). Checked in this order. */
export const SOURCES: { name: string; test: (h: Set<string>) => boolean; map: Mapping }[] = [
  {
    name: 'Bitwarden',
    test: (h) => ['name', 'login_uri', 'login_username', 'login_password'].every((c) => h.has(c)),
    map: { name: 'name', url: 'login_uri', username: 'login_username', password: 'login_password', notes: 'notes', only: ['type', 'login'] },
  },
  {
    name: 'LastPass',
    test: (h) => ['name', 'url', 'username', 'password', 'extra'].every((c) => h.has(c)),
    map: { name: 'name', url: 'url', username: 'username', password: 'password', notes: 'extra' },
  },
  {
    name: 'Chrome',
    test: (h) => ['name', 'url', 'username', 'password'].every((c) => h.has(c)),
    map: { name: 'name', url: 'url', username: 'username', password: 'password', notes: 'note' },
  },
  {
    name: '1Password',
    test: (h) => ['Title', 'Url', 'Username', 'Password'].every((c) => h.has(c)),
    map: { name: 'Title', url: 'Url', username: 'Username', password: 'Password', notes: 'Notes' },
  },
  {
    name: 'KeePass',
    test: (h) => ['Title', 'URL', 'Username', 'Password'].every((c) => h.has(c)),
    map: { name: 'Title', url: 'URL', username: 'Username', password: 'Password', notes: 'Notes' },
  },
];

export const SUPPORTED = 'Chrome, Bitwarden, 1Password, LastPass and KeePass or KeePassXC';

export class UnknownSourceError extends Error {
  constructor() {
    super(`This file is not a CSV export we recognise. Supported sources: ${SUPPORTED}.`);
  }
}

/**
 * The encrypted entry must stay under the API's 16 KB cap. Encryption and base64 add about a
 * third, so an entry whose fields take more than 11 KB is skipped rather than refused later.
 */
const MAX_ENTRY_BYTES = 11 * 1024;

export interface ParsedImport {
  source: string;
  entries: EntryData[];
  /** Rows that are not logins, have nothing to save, or are too large. */
  skipped: number;
}

/**
 * Reads an export: the header row picks the source, and each row becomes an entry in "Other".
 * TOTP, folders, tags and custom fields are not read.
 */
export function readExport(text: string): ParsedImport {
  const [header, ...rows] = parseCsv(text);
  const cols = (header ?? []).map((h) => h.trim());
  const source = SOURCES.find((s) => s.test(new Set(cols)));
  if (!source) throw new UnknownSourceError();
  const at = (row: string[], col?: string) => {
    const i = col ? cols.indexOf(col) : -1;
    return i >= 0 ? (row[i] ?? '').trim() : '';
  };
  const { map } = source;
  const entries: EntryData[] = [];
  let skipped = 0;
  for (const row of rows) {
    if (map.only && at(row, map.only[0]) !== map.only[1]) {
      skipped++;
      continue;
    }
    const url = at(row, map.url);
    const username = at(row, map.username);
    const password = row[cols.indexOf(map.password)] ?? '';
    const name = at(row, map.name) || hostOf(url) || url;
    const entry: EntryData = { name, url, username, password, notes: at(row, map.notes), category: 'Other' };
    if (!name || (!password && !username) || new TextEncoder().encode(JSON.stringify(entry)).length > MAX_ENTRY_BYTES) {
      skipped++;
      continue;
    }
    entries.push(entry);
  }
  return { source: source.name, entries, skipped };
}

/** Same link domain and username, case-insensitive (TLP-031). */
export const duplicateKey = (e: Pick<EntryData, 'url' | 'username'>) =>
  `${hostOf(e.url) || e.url.trim().toLowerCase()}\n${e.username.trim().toLowerCase()}`;

/**
 * Marks each imported entry that matches an entry already in the vault, or an earlier row of the
 * same file. Trash is left out: a trashed entry does not stop the same login coming back.
 */
export function findDuplicates(incoming: EntryData[], existing: Pick<EntryData, 'url' | 'username'>[]): boolean[] {
  const seen = new Set(existing.map(duplicateKey));
  return incoming.map((e) => {
    const key = duplicateKey(e);
    if (seen.has(key)) return true;
    seen.add(key);
    return false;
  });
}
