'use strict';
// Hält die Programmdateien bereit, damit die App auch ohne Netz startet. Immer zuerst der Server,
// der Vorrat nur, wenn er nicht antwortet: So läuft nach einem Update nie eine alte Fassung weiter.
// Daten (/api/) gehen nie durch den Vorrat.
const CACHE = 'dartsboard';
const FILES = ['/', '/theme.js', '/style.css', '/engine.js', '/board.js', '/stats.js', '/tournament.js', '/qr.js', '/app.js', '/icon.svg', '/app-icon.png', '/manifest.webmanifest'];

self.addEventListener('install', ev => {
  self.skipWaiting();
  ev.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES)));
});
self.addEventListener('activate', ev => ev.waitUntil(self.clients.claim()));
self.addEventListener('fetch', ev => {
  const url = new URL(ev.request.url);
  if (ev.request.method !== 'GET' || url.origin !== location.origin || !FILES.includes(url.pathname)) return;
  ev.respondWith((async () => {
    const cache = await caches.open(CACHE);
    try {
      const res = await fetch(ev.request);
      if (res.ok) ev.waitUntil(cache.put(url.pathname, res.clone()));
      // 5xx kommt vom Proxy, wenn das Dartsboard selbst gerade nicht läuft
      return res.status < 500 ? res : (await cache.match(url.pathname)) || res;
    } catch (error) {
      const stored = await cache.match(url.pathname);
      if (stored) return stored;
      throw error;
    }
  })());
});
