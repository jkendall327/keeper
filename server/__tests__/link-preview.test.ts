import { afterEach, describe, it, expect, vi } from 'vitest';
import { extractLinkMetadata, fetchLinkMetadata } from '../link-preview.ts';

const lookupMock = vi.hoisted(() => vi.fn());

vi.mock('node:dns/promises', () => ({
  default: {
    lookup: lookupMock,
  },
  lookup: lookupMock,
}));

afterEach(() => {
  vi.unstubAllGlobals();
  lookupMock.mockReset();
});

describe('extractLinkMetadata', () => {
  it('extracts and resolves og:image content', () => {
    const html = `
      <html>
        <head>
          <meta property="og:title" content="Example">
          <meta property="og:image" content="/images/preview.jpg?x=1&amp;y=2">
        </head>
      </html>
    `;

    expect(extractLinkMetadata(html, 'https://example.com/posts/1').image_url).toBe(
      'https://example.com/images/preview.jpg?x=1&y=2',
    );
  });

  it('handles attributes in either order', () => {
    const html = '<meta content="https://cdn.example.com/a.webp" property="og:image">';
    expect(extractLinkMetadata(html, 'https://example.com').image_url).toBe(
      'https://cdn.example.com/a.webp',
    );
  });

  it('ignores pages without og:image', () => {
    expect(extractLinkMetadata('<meta property="og:title" content="Example">', 'https://example.com').image_url).toBe(null);
  });

  it.each([
    'javascript:alert(1)',
    'data:image/png;base64,abc',
    'file:///tmp/private.png',
    'http://localhost/private.png',
    'http://printer.local/private.png',
    'http://127.0.0.1/private.png',
    'http://127.0.0.1./private.png',
    'http://[::1]/private.png',
  ])('ignores unsafe image URL %s', (imageUrl) => {
    const html = `<meta property="og:image" content="${imageUrl}">`;

    expect(extractLinkMetadata(html, 'https://example.com/post/1')).toMatchObject({
      status: 'missing',
      image_url: null,
    });
    expect(extractLinkMetadata(html, 'https://example.com/post/1').image_url).toBe(null);
  });

  it('falls back from unsafe Open Graph image URLs to safe Twitter images', () => {
    const html = `
      <meta property="og:image" content="javascript:alert(1)">
      <meta name="twitter:image" content="/twitter.jpg">
    `;

    expect(extractLinkMetadata(html, 'https://example.com/post/1')).toMatchObject({
      status: 'found',
      image_url: 'https://example.com/twitter.jpg',
    });
  });

  it('extracts rich Open Graph metadata', () => {
    const html = `
      <html>
        <head>
          <meta property="og:title" content="Example title">
          <meta property="og:site_name" content="Example Site">
          <meta property="og:url" content="/canonical">
          <meta property="og:type" content="article">
          <meta property="og:image" content="/images/preview.jpg">
          <meta property="og:image:alt" content="Preview alt">
          <meta property="og:image:width" content="1200">
          <meta property="og:image:height" content="630">
        </head>
      </html>
    `;

    expect(extractLinkMetadata(html, 'https://example.com/post/1')).toMatchObject({
      url: 'https://example.com/post/1',
      status: 'found',
      image_url: 'https://example.com/images/preview.jpg',
      image_alt: 'Preview alt',
      image_width: 1200,
      image_height: 630,
      title: 'Example title',
      site_name: 'Example Site',
      canonical_url: 'https://example.com/canonical',
      type: 'article',
    });
  });

  it('prefers Open Graph images over Twitter images', () => {
    const html = `
      <meta name="twitter:image" content="/twitter.jpg">
      <meta property="og:image" content="/og.jpg">
    `;
    expect(extractLinkMetadata(html, 'https://example.com/post/1').image_url).toBe(
      'https://example.com/og.jpg',
    );
  });

  it('falls back to Twitter image and page title', () => {
    const html = `
      <html>
        <head>
          <title>Fallback title</title>
          <meta name="twitter:image:src" content="/twitter.jpg">
        </head>
      </html>
    `;
    expect(extractLinkMetadata(html, 'https://example.com/post/1')).toMatchObject({
      status: 'found',
      image_url: 'https://example.com/twitter.jpg',
      title: 'Fallback title',
    });
  });
});

describe('fetchLinkMetadata', () => {
  it.each([
    'http://0.0.0.0/',
    'http://10.1.2.3/',
    'http://100.64.0.1/',
    'http://127.0.0.1/',
    'http://169.254.1.1/',
    'http://172.16.0.1/',
    'http://192.0.2.1/',
    'http://192.168.1.10/',
    'http://198.18.0.1/',
    'http://203.0.113.1/',
    'http://224.0.0.1/',
    'http://[::]/',
    'http://[::1]/',
    'http://[::ffff:127.0.0.1]/',
    'http://[fc00::1]/',
    'http://[fe80::1]/',
    'http://[2001:db8::1]/',
    'http://[ff02::1]/',
  ])('rejects non-public IP literal %s before fetching', async (url) => {
    const fetchMock = vi.fn<typeof fetch>();
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchLinkMetadata(url);

    expect(result).toMatchObject({
      url,
      status: 'error',
      image_url: null,
      failure_reason: 'Private IPs cannot be previewed',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects redirects to private network URLs before following them', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response('', {
        status: 302,
        headers: { location: 'http://127.0.0.1/private' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchLinkMetadata('http://93.184.216.34/start');

    expect(result).toMatchObject({
      url: 'http://93.184.216.34/start',
      status: 'error',
      image_url: null,
      failure_reason: 'Private IPs cannot be previewed',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0]?.[0]).toHaveProperty('href', 'http://93.184.216.34/start');
  });

  it('follows public redirects and resolves metadata against the final URL', async () => {
    const html = '<meta property="og:image" content="/final-image.jpg">';
    const fetchMock = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(
        new Response('', {
          status: 302,
          headers: { location: '/redirected/post' },
        }),
      )
      .mockResolvedValueOnce(
        new Response(html, {
          status: 200,
          headers: { 'content-type': 'text/html' },
        }),
      );
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchLinkMetadata('http://93.184.216.34/start');

    expect(result).toMatchObject({
      url: 'http://93.184.216.34/start',
      status: 'found',
      image_url: 'http://93.184.216.34/final-image.jpg',
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1]?.[0]).toHaveProperty('href', 'http://93.184.216.34/redirected/post');
  });

  it('keeps image metadata hostnames that resolve to public addresses', async () => {
    lookupMock.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
    const html = '<meta property="og:image" content="https://assets.example.test/preview.jpg">';
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchLinkMetadata('http://93.184.216.34/start');

    expect(result).toMatchObject({
      url: 'http://93.184.216.34/start',
      status: 'found',
      image_url: 'https://assets.example.test/preview.jpg',
    });
    expect(lookupMock).toHaveBeenCalledWith('assets.example.test', { all: true, verbatim: true });
  });

  it('drops image metadata hostnames that resolve to private network addresses', async () => {
    lookupMock.mockResolvedValue([{ address: '127.0.0.1', family: 4 }]);
    const html = '<meta property="og:image" content="https://assets.example.test/private.jpg">';
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchLinkMetadata('http://93.184.216.34/start');

    expect(result).toMatchObject({
      url: 'http://93.184.216.34/start',
      status: 'missing',
      image_url: null,
    });
    expect(lookupMock).toHaveBeenCalledWith('assets.example.test', { all: true, verbatim: true });
  });

  it('falls back to the next image candidate when a hostname resolves private', async () => {
    lookupMock.mockResolvedValue([{ address: '10.0.0.2', family: 4 }]);
    const html = `
      <meta property="og:image" content="https://assets.example.test/private.jpg">
      <meta name="twitter:image" content="http://93.184.216.34/public.jpg">
    `;
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(
      new Response(html, {
        status: 200,
        headers: { 'content-type': 'text/html' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    const result = await fetchLinkMetadata('http://93.184.216.34/start');

    expect(result).toMatchObject({
      url: 'http://93.184.216.34/start',
      status: 'found',
      image_url: 'http://93.184.216.34/public.jpg',
    });
    expect(lookupMock).toHaveBeenCalledWith('assets.example.test', { all: true, verbatim: true });
  });

  it('reads only the start of an endless page', async () => {
    const cancel = vi.fn();
    let chunks = 0;
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (++chunks > 200) throw new Error('Kept reading');
        controller.enqueue(encoder.encode(chunks === 1
          ? '<meta property="og:image" content="/a.jpg">'
          : ' '.repeat(64 * 1024)));
      },
      cancel,
    });
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(new Response(body, { headers: { 'content-type': 'text/html' } }))));
    expect(await fetchLinkMetadata('http://93.184.216.34/')).toMatchObject({
      status: 'found', image_url: 'http://93.184.216.34/a.jpg',
    });
    expect(chunks).toBeLessThan(30);
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([[500, 'text/html'], [200, 'video/mp4']])('closes a %s %s response without reading it', async (status, type) => {
    const cancel = vi.fn();
    vi.stubGlobal('fetch', vi.fn(() => Promise.resolve(
      new Response(new ReadableStream({ cancel }), { status, headers: { 'content-type': type } }))));
    await fetchLinkMetadata('http://93.184.216.34/');
    expect(cancel).toHaveBeenCalledOnce();
  });

  it('finds image tags that a page puts in its body', () => {
    const html = '<head><title>T</title></head><body><meta property="og:image" content="/a.jpg"></body>';
    expect(extractLinkMetadata(html, 'https://a.example/')).toMatchObject({ title: 'T', image_url: 'https://a.example/a.jpg' });
  });
});
