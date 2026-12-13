'use strict';

const CACHE = 'wayfinder-shell-v32';
const SHELL = [
  '/', '/offline.html', '/css/app.css', '/js/app.js', '/js/pwa.js',
  '/js/info-pages.js', '/manifest.webmanifest', '/favicon/favicon.ico',
  '/icons/favicon.png', '/icons/apple-touch-icon.png', '/icons/icon-192.png',
  '/icons/icon-256.png', '/icons/icon-384.png', '/icons/icon-512.png',
  '/icons/icon-192-maskable.png', '/icons/icon-512-maskable.png',
  '/assets/branding/wayfinder-community-white.png',
  '/assets/branding/wayfinder-community-navy.png',
  '/assets/branding/wayfinder-mark-white.png',
  '/assets/branding/wayfinder-mark-navy.png',
  '/assets/branding/wayfinder-device-prototype.jpg'
];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(key => key.startsWith('wayfinder-shell-') && key !== CACHE).map(key => caches.delete(key))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/') || url.pathname.startsWith('/uploads/') || event.request.method !== 'GET') return;

  if (event.request.mode === 'navigate') {
    event.respondWith(fetch(event.request).catch(() => caches.match('/')));
    return;
  }

  if (!SHELL.includes(url.pathname)) return;

  // Clone before exposing the response to the page; its body can be consumed
  // immediately after respondWith resolves.
  const network = fetch(event.request).then(response => ({
    response,
    cacheCopy: response.ok ? response.clone() : null
  }));
  event.respondWith(network.then(result => result.response).catch(() => caches.match(event.request)));
  event.waitUntil(
    network.then(({ cacheCopy }) => cacheCopy && caches.open(CACHE).then(cache => cache.put(event.request, cacheCopy))).catch(() => {})
  );
});

self.addEventListener('sync', event => {
  if (event.tag === 'wayfinder-offline-sync') {
    event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
      clients.forEach(client => client.postMessage({ type: 'SYNC_OFFLINE_DRAFTS' }));
    }));
  }
});

self.addEventListener('push', event => {
  let data = { title: 'WAYFINDER COMMUNITY', body: 'У вас є нове сповіщення.', url: '/account' };
  try { data = { ...data, ...event.data.json() }; } catch {}
  event.waitUntil(self.registration.showNotification(data.title, {
    body: data.body,
    icon: '/icons/icon-192.png',
    badge: '/icons/icon-192.png',
    data: { url: data.url }
  }));
});

self.addEventListener('notificationclick', event => {
  event.notification.close();
  const url = new URL(event.notification.data?.url || '/account', location.origin);
  if (url.origin !== location.origin) return;
  event.waitUntil(self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then(clients => {
    const client = clients.find(item => new URL(item.url).origin === location.origin);
    return client ? (client.navigate(url.pathname + url.search + url.hash), client.focus()) : self.clients.openWindow(url.href);
  }));
});
