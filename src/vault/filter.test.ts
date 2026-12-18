// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { emptyEntry, type Category, type Entry } from '../lib/entries';
import { filterEntries, fold, isSearchShortcut } from './filter';

// TPASS-190 (TLP-025): search and category filter. Fake data only.

const entry = (name: string, category: Category, url = '', username = '', notes = ''): Entry => ({
  ...emptyEntry(), name, category, url, username, notes, password: 'Fake-Secret-1', id: name, version: 1, lastChangedAt: '', updatedAt: '',
});
const ENTRIES = [
  entry('Café Fake', 'Shopping', 'https://cafe.example.test', 'barista'),
  entry('Fake Mail', 'Email', 'https://mail.example.test', 'Zoë@example.test'),
  entry('Bank of Fakes', 'Banking', 'https://bank.example.test', 'saver', 'mail me'),
];
const names = (q: string, c: Category | 'All' = 'All') => filterEntries(ENTRIES, q, c).map((e) => e.name);

describe('filterEntries', () => {
  it('matches name, link and username, ignoring case and accents', () => {
    expect(names('CAFE')).toEqual(['Café Fake']);
    expect(names('café')).toEqual(['Café Fake']);
    expect(names('MAIL.EXAMPLE')).toEqual(['Fake Mail']);
    expect(names('zoe@')).toEqual(['Fake Mail']);
    expect(names('  fake ')).toEqual(['Café Fake', 'Fake Mail', 'Bank of Fakes']);
  });

  it('never searches notes or passwords', () => {
    expect(names('mail me')).toEqual([]);
    expect(names('fake-secret')).toEqual([]);
  });

  it('combines search with one category', () => {
    expect(names('', 'Email')).toEqual(['Fake Mail']);
    expect(names('fake', 'Banking')).toEqual(['Bank of Fakes']);
    expect(names('mail', 'Banking')).toEqual([]);
  });

  it('folds accents', () => expect(fold('Ÿümé ÇAFÉ')).toBe('yume cafe'));

  it('filters 1,000 entries well within 100 ms', () => {
    const many = Array.from({ length: 1000 }, (_, i) => entry(`Fake site ${i}`, 'Other', `https://site${i}.example.test`, `user${i}`));
    filterEntries(many, 'x', 'All');
    const start = performance.now();
    for (const q of ['s', 'si', 'sit', 'site', 'site9', 'site99']) filterEntries(many, q, 'All');
    expect((performance.now() - start) / 6).toBeLessThan(100);
  });
});

describe('isSearchShortcut', () => {
  const key = (init: KeyboardEventInit, target: EventTarget = document.body) => {
    const event = new KeyboardEvent('keydown', init);
    Object.defineProperty(event, 'target', { value: target });
    return event;
  };

  it("takes '/' and Ctrl+K or Cmd+K", () => {
    expect(isSearchShortcut(key({ key: '/' }))).toBe(true);
    expect(isSearchShortcut(key({ key: 'k', ctrlKey: true }))).toBe(true);
    expect(isSearchShortcut(key({ key: 'K', metaKey: true }))).toBe(true);
    expect(isSearchShortcut(key({ key: 'k' }))).toBe(false);
  });

  it("leaves '/' alone while typing in another field", () => {
    for (const tag of ['input', 'textarea', 'select']) {
      expect(isSearchShortcut(key({ key: '/' }, document.createElement(tag)))).toBe(false);
    }
  });
});
