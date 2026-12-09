import { decryptEntry, encryptEntry } from '@psi-project-007/tlpass-crypto';
import type { Priority, StoredItem } from './api';

export const CATEGORIES = ['Email', 'Banking', 'Social', 'Work', 'Shopping', 'Other'] as const;
export type Category = (typeof CATEGORIES)[number];

/**
 * Until custom risk levels (TLP-034), priority comes from a fixed mapping (design doc,
 * Rotation checker): Email and Banking high, Social and Work medium, the rest low.
 */
export const PRIORITY: Record<Category, Priority> = {
  Email: 'high',
  Banking: 'high',
  Social: 'medium',
  Work: 'medium',
  Shopping: 'low',
  Other: 'low',
};

/** Everything inside the encrypted blob. */
export interface EntryData {
  name: string;
  url: string;
  username: string;
  password: string;
  notes: string;
  category: Category;
  lastUsedAt?: string;
}

/** A decrypted entry plus the plain fields the server keeps. */
export interface Entry extends EntryData {
  id: string;
  version: number;
  lastChangedAt: string;
  updatedAt: string;
  deletedAt?: string;
  purgeAt?: string;
}

export const emptyEntry = (): EntryData => ({
  name: '',
  url: '',
  username: '',
  password: '',
  notes: '',
  category: 'Other',
});

export async function encryptData(vaultKey: CryptoKey, userId: string, id: string, data: EntryData) {
  return encryptEntry(vaultKey, userId, id, data);
}

export async function decryptItem(vaultKey: CryptoKey, userId: string, item: StoredItem): Promise<Entry> {
  const data = await decryptEntry<EntryData>(vaultKey, userId, item.id, item.data);
  return {
    ...emptyEntry(),
    ...data,
    id: item.id,
    version: item.version,
    lastChangedAt: item.lastChangedAt,
    updatedAt: item.updatedAt,
    deletedAt: item.deletedAt,
    purgeAt: item.purgeAt,
  };
}

/** A link the browser can open safely: only http and https, with https assumed. */
export function safeUrl(url: string): string | null {
  const trimmed = url.trim();
  if (!trimmed) return null;
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(trimmed) ? trimmed : `https://${trimmed}`);
    return u.protocol === 'https:' || u.protocol === 'http:' ? u.href : null;
  } catch {
    return null;
  }
}

export function hostOf(url: string): string {
  const safe = safeUrl(url);
  return safe ? new URL(safe).hostname.replace(/^www\./, '') : '';
}

export function matches(entry: Entry, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [entry.name, entry.url, entry.username, entry.notes].some((f) => f.toLowerCase().includes(q));
}
