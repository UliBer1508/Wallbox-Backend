// public/sw.js — Service Worker für den Wallbox Manager (Admin-PWA)
//
// Grundsätze (bewusst schlank & sicher):
//   - /api/*  wird NIE angefasst  -> Status, Start/Stopp, Login immer live
//   - Gäste-Seite (/guest), Stripe-Rückleitung, Upload: NIE angefasst
//   - Admin-Seite (/, /index.html): ZUERST Netz, Cache nur als Notnagel
//     -> eine neue index.html (Upload-Modul) wirkt sofort
//   - Icons/Manifest/qrcode.js: aus dem Cache, im Hintergrund aktualisiert
//
// Bei Änderungen an DIESER Datei: CACHE_VERSION hochzählen.

const CACHE_VERSION = 'wallbox-v1';

// Admin-Hülle (für Offline-Notnagel)
const SHELL_PAGES = ['/', '/index.html'];
const SHELL_ASSETS = [
  '/manifest.json',
  '/icon-192.png',
  '/icon-512.png',
  '/icon-maskable-512.png',
  '/apple-touch-icon.png',
  '/lib/qrcode.js',
];

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(CACHE_VERSION);
    // Einzeln cachen: fehlt eine Datei, scheitert nicht die ganze Installation
    await Promise.all(['/', ...SHELL_ASSETS].map((url) =>
      cache.add(new Request(url, { cache: 'reload' })).catch(() => {})
    ));
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    const keys = await caches.keys();
    await Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k)));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;                 // POST etc. (Start/Stopp/Login) -> Browser normal

  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;  // Google Fonts, Stripe ... -> Browser normal
  if (url.pathname.startsWith('/api/')) return;     // API NIE cachen

  // Admin-Seite: Netz zuerst, Cache nur als Notnagel
  if (req.mode === 'navigate' && SHELL_PAGES.includes(url.pathname)) {
    event.respondWith(networkFirst(req));
    return;
  }

  // Icons/Manifest/qrcode.js: Cache, im Hintergrund auffrischen
  if (SHELL_ASSETS.includes(url.pathname)) {
    event.respondWith(staleWhileRevalidate(req));
    return;
  }

  // Alles andere (Gäste-Seite, sw.js, Uploads ...) -> Browser normal
});

async function networkFirst(req) {
  const cache = await caches.open(CACHE_VERSION);
  try {
    const res = await fetch(req, { cache: 'no-store' });
    if (res.ok) cache.put('/', res.clone());         // immer unter "/" ablegen
    return res;
  } catch (e) {
    const cached = await cache.match('/');
    return cached || offlinePage();
  }
}

async function staleWhileRevalidate(req) {
  const cache = await caches.open(CACHE_VERSION);
  const cached = await cache.match(req);
  const fresh = fetch(req).then((res) => {
    if (res.ok) cache.put(req, res.clone());
    return res;
  }).catch(() => null);
  return cached || (await fresh) || new Response('', { status: 504 });
}

function offlinePage() {
  const html = `<!DOCTYPE html><html lang="de"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><title>Wallbox Manager — offline</title>
<style>body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0e1116;color:#e4e9f0;font-family:system-ui,sans-serif;text-align:center;padding:24px}
.b{width:64px;height:64px;border-radius:14px;margin:0 auto 18px;background:linear-gradient(135deg,#34d058,#1a8a3a);display:grid;place-items:center;font-size:34px}
button{margin-top:18px;background:#34d058;color:#06200f;border:0;border-radius:8px;padding:10px 20px;font-weight:600;font-size:15px}</style></head>
<body><div><div class="b">⚡</div><h2>Keine Verbindung</h2>
<p style="color:#7b8696">Das Wallbox-Backend ist gerade nicht erreichbar.<br>Internet oder Mini-PC prüfen.</p>
<button onclick="location.reload()">Erneut versuchen</button></div></body></html>`;
  return new Response(html, { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
}
