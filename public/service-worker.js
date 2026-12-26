// service-worker.js

self.addEventListener('install', (event) => {
    console.log('Service Worker installing.');
});

self.addEventListener('activate', (event) => {
    console.log('Service Worker activated.');
});

self.addEventListener('fetch', (event) => {
    // Intercept requests to your manifest file
    const requestURL = new URL(event.request.url);
    if (event.request.method === 'GET' && requestURL.origin === self.location.origin && requestURL.pathname === '/manifest.json') {
        event.respondWith(
            (async () => {
                const url = new URL(event.request.url);
                const path = url.searchParams.get('path');
                const startUrl = path ? path : '/';

                // Define your manifest with a dynamic start_url
                const manifest = {
                    short_name: "7dollar.delivery",
                    name: "7dollar.delivery",
                    start_url: startUrl,
                    display: "standalone",
                    icons: [
                        {
                            src: "favicon.ico",
                            sizes: "64x64 32x32 24x24 16x16",
                            type: "image/x-icon"
                        },
                        {
                            src: "android-chrome-192x192.png",
                            type: "image/png",
                            sizes: "192x192"
                        },
                        {
                            src: "android-chrome-512x512.png",
                            type: "image/png",
                            sizes: "512x512"
                        }
                    ],
                    theme_color: "#000000",
                    background_color: "#ffffff"
                };

                return new Response(JSON.stringify(manifest), {
                    headers: {
                        'Content-Type': 'application/json'
                    }
                });
            })()
        );
    }
});

// Production only. A failed/incomplete install must leave the previous build usable.
if (self.POS_BUILD) {
    const { version, integrity } = self.POS_BUILD;
    const prefix = 'eatify-pos-shell-';
    const cacheName = prefix + version;
    self.addEventListener('install', event => {
        event.waitUntil((async () => {
            const cache = await caches.open(cacheName);
            const requests = Object.entries(integrity).map(([url, digest]) =>
                new Request(url, { cache: 'reload', integrity: digest, credentials: 'omit' }));
            await cache.addAll(requests);
        })());
    });

    // Let Chrome wait for open tills to close before changing their code.
    self.addEventListener('activate', event => {
        event.waitUntil((async () => {
            const keys = await caches.keys();
            await Promise.all(keys.filter(k => k.startsWith(prefix) && k !== cacheName)
                .map(k => caches.delete(k)));
            await self.clients.claim();
        })());
    });

    self.addEventListener('fetch', event => {
        const request = event.request;
        if (request.method !== 'GET') return;
        const url = new URL(request.url);
        if (url.origin !== self.location.origin) return;
        const account = request.mode === 'navigate' && /^\/account\/?$/i.test(url.pathname);
        // Some builds emit relative URLs, including on /account/ with a trailing slash.
        const key = account ? '/index.html' : url.pathname.replace(/^\/account\//i, '/');
        if (!Object.prototype.hasOwnProperty.call(integrity, key)) return;
        event.respondWith((async () => {
            const cached = await caches.match(key, { cacheName });
            if (!cached) return fetch(request);
            // Chrome requests notification sounds with a single byte range.
            const range = request.headers.get('Range');
            if (!range) return cached;
            const match = /^bytes=(\d+)-(\d*)$/.exec(range);
            if (!match || !key.endsWith('.mp3')) return fetch(request);
            const blob = await cached.blob();
            const start = Number(match[1]);
            const end = Math.min(Number(match[2] || blob.size - 1), blob.size - 1);
            if (start > end) return new Response(null, {
                status: 416, headers: { 'Content-Range': 'bytes */' + blob.size }
            });
            return new Response(blob.slice(start, end + 1), {
                status: 206,
                headers: {
                    'Content-Type': 'audio/mpeg',
                    'Accept-Ranges': 'bytes',
                    'Content-Length': String(end - start + 1),
                    'Content-Range': 'bytes ' + start + '-' + end + '/' + blob.size
                }
            });
        })());
    });
}
