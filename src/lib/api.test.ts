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

describe('signed-in calls (TPASS-154)', () => {
  it('sends the offline session as x-local-session and logs out on any 401', async () => {
    const { auth } = await import('./auth');
    vi.mocked(auth.idToken).mockResolvedValue('offline:demo@example.test#s-1');
    const seen: Record<string, string>[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (_url: string, init: RequestInit) => {
        seen.push(init.headers as Record<string, string>);
        return new Response(JSON.stringify({ error: 'session_ended' }), { status: 401 });
      }),
    );
    const { api, setUnauthorizedHandler, ApiError } = await import('./api');
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await expect(api.listSessions()).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
    expect(seen[0]['x-local-user']).toBe('demo@example.test');
    expect(seen[0]['x-local-session']).toBe('s-1');
    // Logout sends its own token and expects 401 for an ended session: no second logout.
    await expect(api.endSession('offline:demo@example.test#s-1')).rejects.toBeInstanceOf(ApiError);
    expect(handler).toHaveBeenCalledTimes(1);
    setUnauthorizedHandler(() => undefined);
  });

  it.each([
    ['plain text', 'Unauthorized', 'text/plain'],
    ['empty', '', 'text/plain'],
    ['JSON', '{"message":"Unauthorized"}', 'application/json'],
  ])('logs out once on a 401 with a %s body', async (_name, body, type) => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 401, headers: { 'content-type': type } })));
    const { api, setUnauthorizedHandler } = await import('./api');
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await expect(api.listSessions()).rejects.toMatchObject({ status: 401, code: 'error' });
    expect(handler).toHaveBeenCalledTimes(1);
    setUnauthorizedHandler(() => undefined);
  });

  it('does not log out on other errors', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'session_not_found' }), { status: 404 })));
    const { api, setUnauthorizedHandler } = await import('./api');
    const handler = vi.fn();
    setUnauthorizedHandler(handler);
    await expect(api.endOneSession('gone')).rejects.toMatchObject({ status: 404, code: 'session_not_found' });
    expect(handler).not.toHaveBeenCalled();
    setUnauthorizedHandler(() => undefined);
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
