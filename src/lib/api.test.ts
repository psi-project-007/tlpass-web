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
      Yw: { items: [] },
    };
    const fetchMock = vi.fn(async (url: string) => {
      const token = new URL(url).searchParams.get('nextToken') ?? '';
      return new Response(JSON.stringify(pages[token]), { status: 200 });
    });
    vi.stubGlobal('fetch', fetchMock);
    const { api } = await import('./api');
    const items = await api.listItems();
    expect(items.map((i) => i.id)).toEqual(['a', 'b', 'c']);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      'https://api.example.test/items',
      'https://api.example.test/items?nextToken=Yg',
      'https://api.example.test/items?nextToken=Yw',
    ]);
  });
});
