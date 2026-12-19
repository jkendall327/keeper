// @vitest-environment node
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { expect, it, vi } from 'vitest';

const worker = readFileSync('public/sw.js', 'utf8');

function startWorker(fetch: typeof globalThis.fetch) {
  const listeners = new Map<string, (event: object) => void>();
  const origin = 'https://keeper.example';
  runInNewContext(worker, {
    self: { location: { origin }, addEventListener: listeners.set.bind(listeners) },
    URL, Response, AbortSignal, fetch,
  });
  return (path: string, mode = 'navigate', method = 'GET') => {
    const respondWith = vi.fn<(promise: Promise<Response>) => void>();
    listeners.get('fetch')?.({ request: { url: new URL(path, origin).href, mode, method }, respondWith });
    return respondWith.mock.calls[0]?.[0];
  };
}

it('offers a retry page on network and gateway failures without caching the share URL', async () => {
  const fetch = vi.fn<typeof globalThis.fetch>()
    .mockRejectedValueOnce(new TypeError('Offline'))
    .mockResolvedValueOnce(new Response('Bad Gateway', { status: 502 }))
    .mockResolvedValueOnce(new Response('Latest app'));
  const request = startWorker(fetch);
  for (const path of ['/share?text=private', '/inbox']) {
    const response = await request(path);
    expect(response?.status).toBe(503);
    expect(response?.headers.get('Cache-Control')).toBe('no-store');
    const html = await response?.text();
    expect(html).toContain('Try again');
    expect(html).not.toContain('private');
  }
  expect(await (await request('/inbox'))?.text()).toBe('Latest app');
});

it('leaves media, events, saves and external links alone', () => {
  const fetch = vi.fn<typeof globalThis.fetch>();
  const request = startWorker(fetch);
  expect(request('/api/media/photo')).toBeUndefined();
  expect(request('/api/events', 'cors')).toBeUndefined();
  expect(request('/api/notes', 'same-origin', 'POST')).toBeUndefined();
  expect(request('https://external.example/')).toBeUndefined();
  expect(fetch).not.toHaveBeenCalled();
});
