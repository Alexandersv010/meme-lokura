/*
 * Meme lokura — service worker.
 * Cachea el "app shell" para jugar sin conexión tras la primera visita.
 * Sube CACHE_VERSION cuando cambien los archivos del juego.
 */
'use strict';

const CACHE_VERSION = 'meme-lokura-v3';
const APP_SHELL = [
  '.',
  'index.html',
  'css/styles.css',
  'js/config.js',
  'js/data.js',
  'js/game-logic.js',
  'js/save-adapter.js',
  'js/supabase-sync.js',
  'js/app.js',
  'js/vendor/three.module.js',
  'js/vendor/three.core.min.js',
  'manifest.webmanifest',
  'icons/icon.svg'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_VERSION)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== CACHE_VERSION).map((key) => caches.delete(key))
      ))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      const network = fetch(event.request)
        .then((response) => {
          if (response && response.ok && new URL(event.request.url).origin === self.location.origin) {
            const copy = response.clone();
            caches.open(CACHE_VERSION).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => cached);
      // Respuesta inmediata desde caché y actualización en segundo plano.
      return cached || network;
    })
  );
});
