// Keep the server authoritative. Only handle page navigations, never store
// notes, media, share URLs or API responses in the service worker.
self.addEventListener('install', event => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('fetch', event => {
  const request = event.request;
  if (request.mode !== 'navigate' || request.method !== 'GET') return;
  const url = new URL(request.url);
  if (url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  event.respondWith(navigate(request));
});

async function navigate(request) {
  try {
    const response = await fetch(request, { signal: AbortSignal.timeout(15000) });
    if (![502, 503, 504].includes(response.status)) return response;
  } catch {
    // The phone may have a network connection while the host is unreachable.
  }
  return new Response(`<!doctype html>
    <html lang="en"><head>
      <meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1">
      <meta name="color-scheme" content="light dark">
      <title>Keeper</title>
      <style>
        body { margin:0; min-height:100dvh; display:grid; place-items:center; font:1rem/1.5 system-ui; }
        main { padding:24px; text-align:center; max-width:22rem; }
        button { font:inherit; background:#5258d7; color:white; border:0; border-radius:10px; padding:12px 24px; }
      </style>
    </head><body><main>
      <h1>Keeper</h1>
      <p>Couldn’t reach Keeper. Check your connection to the server.</p>
      <button onclick="location.reload()">Try again</button>
    </main>
    <script>addEventListener('online', () => location.reload(), {once:true})</script>
    </body></html>`, {
    status: 503,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
  });
}
