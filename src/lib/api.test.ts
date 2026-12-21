import { afterEach, describe, expect, it, vi } from 'vitest';

// TPASS-187: the vault load follows nextToken through every GET /items page.

vi.mock('./auth', () => ({ auth: { idToken: vi.fn().mockResolvedValue('offline:demo@example.test') } }));
vi.mock('../config', () => ({ config: { apiUrl: 'https://api.example.test', offline: true } }));

afterEach(() => vi.unstubAllGlobals());

const item = (id: string) => ({ id, data: 'v1.x', priority: 'low', lastChangedAt: '', version: 1, updatedAt: '' });

describe('api.listItems', () => {
  it('reads every page in order and stops on the page without nextToken', async () => {
    const pages: Record<string, unknown> = {
      '': { items: [item('a'), item('b')], nextToken: 'Yg' },
      Yg: { items: [item('c')], nextToken: 'Yw' },
      Yw: { items: [], cursor: '2026-12-20T11:59:55.000000Z' },
    };
    const fetchMock = vi.fn(async (url: string) => {
      const token = new URL(url).searchParams.get('nextToken') ?? '';
      return new Response(JSON.stringify(pages[token]), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('./api');
    const items = await api.listItems();
    expect(items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    // The last page's cursor (web #40 review): the since for the first sync poll.
    expect(items.cursor).toBe('2026-12-20T11:59:55.000000Z');
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.example.test/items',
      'https://api.example.test/items?nextToken=Yg',
      'https://api.example.test/items?nextToken=Yw',
    ]);
  });
});

// Codex (web #40): a sync poll part way through its pages asks for no more once the vault
// locks or the tab is hidden (its signal is aborted), and the caller keeps its cursor.
describe('api.listChangedItems', () => {
  it('asks for no further page after the signal is aborted', async () => {
    const seen: string[] = [];
    let release!: () => void;
    const fetchMock = vi.fn(async (url: string) => {
      seen.push(url);
      await new Promise<void>((r) => (release = r));
      return new Response(JSON.stringify({ items: [item('a')], nextToken: 'Yg' }), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('./api');
    const stop = new AbortController();
    const changes = api.listChangedItems('2026-12-20T10:00:00.000000Z', stop.signal);
    await vi.waitFor(() => expect(seen).toHaveLength(1));
    stop.abort();
    release();
    await expect(changes).rejects.toMatchObject({ name: 'AbortError' });
    expect(seen).toHaveLength(1);
  });

  it('follows every page and returns the last cursor without a signal', async () => {
    const pages: Record<string, unknown> = {
      '': { items: [item('a')], nextToken: 'Yg' },
      Yg: { items: [item('b')], cursor: '2026-12-20T10:05:00.000000Z' },
    };
    vi.stubGlobal('fetch', vi.fn(async (url: string) => new Response(JSON.stringify(pages[new URL(url).searchParams.get('nextToken') ?? '']), { status: 200 })));
    const { api } = await import('./api');
    const changes = await api.listChangedItems('2026-12-20T10:00:00.000000Z', new AbortController().signal);
    expect(changes.items.map((i) => i.id)).toEqual(['a', 'b']);
    expect(changes.cursor).toBe('2026-12-20T10:05:00.000000Z');
  });
});
