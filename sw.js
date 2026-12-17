'use strict';

const CACHE_NAME = 'form-shell-v1';
const SHELL_PATHS = [
  './', './index.html', './styles.css', './features.css', './app.js',
  './progression.js', './exercise-library.js', './workout-tunnel.js',
  './active-workout.js', './manifest.json', './icons/form-192.png', './icons/form-512.png'
];
const SHELL_URLS = SHELL_PATHS.map((path) => new URL(path, self.registration.scope).href);

self.addEventListener('install', (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_URLS)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((names) => Promise.all(names.filter((name) => name.startsWith('form-shell-') && name !== CACHE_NAME).map((name) => caches.delete(name))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const request = event.request;
  if (request.method !== 'GET') return;
  const url = new URL(request.url);

  // Auth sessions and private workout rows must always go directly to the network.
  if (url.hostname === 'supabase.co' || url.hostname.endsWith('.supabase.co')) return;
  if (url.origin !== self.location.origin) return;

  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request)
        .then((response) => {
          if (response.ok) caches.open(CACHE_NAME).then((cache) => cache.put(new URL('./index.html', self.registration.scope).href, response.clone()));
          return response;
        })
        .catch(() => caches.match(new URL('./index.html', self.registration.scope).href))
    );
    return;
  }

  event.respondWith(
    caches.match(request).then((cached) => cached || fetch(request).then((response) => {
      if (response.ok && response.type === 'basic') {
        const copy = response.clone();
        caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
      }
      return response;
    }))
  );
});
