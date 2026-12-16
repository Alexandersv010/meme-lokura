/*
 * Meme lokura — service worker.
 * Cachea el "app shell" para jugar sin conexión tras la primera visita.
 * Sube CACHE_VERSION cuando cambien los archivos del juego.
 */
'use strict';

const CACHE_VERSION = 'meme-lokura-v10';
const APP_SHELL = [
  '.',
  'index.html',
  'css/styles.css',
  'js/config.js',
  'js/humor.js',
  'js/songs.js',
  'js/data.js',
  'js/game-logic.js',
  'js/terrain.js',
  'js/save-adapter.js',
  'js/supabase-sync.js',
  'js/app.js',
  'js/vendor/three.module.js',
  'js/vendor/three.core.min.js',
  'manifest.webmanifest',
  'icons/icon.svg',
  // Imágenes de tarjetas de memes (ligeras): precacheadas.
  // Los vídeos (assets/memes/*.webm) se cachean bajo demanda al verse.
  'assets/audio/me-han-pellizcado-un-huevo.mp3',
  'assets/audio/la-croqueta-que-volvio.mp3',
  'assets/audio/mi-wifi-se-fue-con-otro.mp3',
  'assets/audio/el-calcetin-que-nunca-volvio.mp3',
  'assets/audio/mi-abuela-tiene-un-grupo-de-memes.mp3',
  'assets/audio/vals-del-carrito-cojo.mp3',
  'assets/memes/kabosu-doge.jpg',
  'assets/memes/lolcat-wiki.jpg',
  'assets/memes/directed-by.jpg',
  'assets/memes/bodega-cat.jpg',
  'assets/memes/keyboard-cat-creator.jpg',
  'assets/memes/fail-montparnasse.jpg',
  'assets/memes/mona-lisa.jpg',
  'assets/memes/moona-lisa.jpg',
  'assets/memes/astronauta-luna.jpg',
  'assets/memes/gata-portatil.jpg',
  'assets/memes/gato-ordenador.jpg',
  'assets/memes/gato-wikipedia-ia.jpg',
  'assets/memes/retrato-gato.jpg',
  'assets/memes/citation-needed.jpg',
  'assets/memes/perro-pogo.jpg',
  'assets/memes/wikipe-tan.png'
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
