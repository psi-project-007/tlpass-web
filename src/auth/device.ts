/**
 * TLP-010: a random id for this browser, made on first use and kept in localStorage (allowed by
 * TLP-016: it is not secret and holds no vault data). Login sends it to POST /sessions, and a
 * browser the account has not used before triggers the new-device email. Clearing the browser's
 * data makes a new id, which rightly counts as a new device. It stays after logout.
 */
export const DEVICE_ID_KEY = 'tlpass-device-id';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function deviceId(storage: Storage = localStorage): string {
  try {
    const known = storage.getItem(DEVICE_ID_KEY);
    if (known && UUID.test(known)) return known;
    const id = crypto.randomUUID();
    storage.setItem(DEVICE_ID_KEY, id);
    return id;
  } catch {
    // Storage blocked: an id for this page only; the next login may count as a new device.
    return crypto.randomUUID();
  }
}
