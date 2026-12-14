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

/** Only the entry fields go into the blob, so stray UI or server fields never get encrypted. */
export const pickData = (d: EntryData): EntryData => ({
  name: d.name,
  url: d.url,
  username: d.username,
  password: d.password,
  notes: d.notes,
  category: d.category,
  ...(d.lastUsedAt ? { lastUsedAt: d.lastUsedAt } : {}),
});

/** What the server stores for an entry: the encrypted blob plus the plain fields it needs. */
export type EntryRecord = Pick<StoredItem, 'id' | 'data' | 'priority' | 'lastChangedAt'>;

/** Seconds precision, as the server stores it. */
export const nowStamp = () => new Date().toISOString().replace(/\.\d{3}Z$/, 'Z');

/**
 * Builds the record for an entry. data is AES-256-GCM under the Vault Key with additional
 * data "<user id>/<item id>", so the id must be fixed before this is called.
 * lastChangedAt defaults to now (a new or changed password).
 */
export async function toRecord(
  vaultKey: CryptoKey,
  userId: string,
  id: string,
  data: EntryData,
  lastChangedAt: string = nowStamp(),
): Promise<EntryRecord> {
  return {
    id,
    data: await encryptData(vaultKey, userId, id, pickData(data)),
    lastChangedAt,
    priority: PRIORITY[data.category],
  };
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

const safeUrlCache = new Map<string, string | null>();

/** A link the browser can open safely: only http and https, with https assumed. Results are cached per string, since every list row asks. */
export function safeUrl(url: string): string | null {
  const hit = safeUrlCache.get(url);
  if (hit !== undefined) return hit;
  const result = parseSafeUrl(url);
  if (safeUrlCache.size >= 5_000) safeUrlCache.clear();
  safeUrlCache.set(url, result);
  return result;
}

function parseSafeUrl(url: string): string | null {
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
