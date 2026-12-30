// Browsers only let a page use several processor cores if it is served with two special headers. GitHub Pages cannot send
// them, so this adds them on the way in.
self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));
self.addEventListener('fetch', event => {
  const { request } = event;
  if (request.cache === 'only-if-cached' && request.mode !== 'same-origin') return;
  event.respondWith(fetch(request).then(reply => {
    if (!reply.status || new URL(request.url).origin !== location.origin) return reply;
    const headers = new Headers(reply.headers);
    headers.set('Cross-Origin-Opener-Policy', 'same-origin');
    headers.set('Cross-Origin-Embedder-Policy', 'require-corp');
    return new Response(reply.body, { status: reply.status, statusText: reply.statusText, headers });
  }));
});
