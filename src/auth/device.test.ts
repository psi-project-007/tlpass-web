// @vitest-environment jsdom
import { beforeEach, describe, expect, it } from 'vitest';
import { DEVICE_ID_KEY, deviceId } from './device';

// TPASS-156: one random id per browser, kept across logins.
describe('deviceId', () => {
  beforeEach(() => localStorage.clear());

  it('makes a random UUID once and keeps it', () => {
    const id = deviceId();
    expect(id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(localStorage.getItem(DEVICE_ID_KEY)).toBe(id);
    expect(deviceId()).toBe(id);
  });

  it('replaces a value that is not a UUID', () => {
    localStorage.setItem(DEVICE_ID_KEY, 'tampered');
    expect(deviceId()).not.toBe('tampered');
  });

  it('a cleared browser is a new device', () => {
    const first = deviceId();
    localStorage.clear();
    expect(deviceId()).not.toBe(first);
  });
});
