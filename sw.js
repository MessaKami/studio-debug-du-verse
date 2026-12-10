// Permet d'installer le studio comme une appli et de l'ouvrir sans connexion.
// Réseau d'abord (toujours la dernière version), copie locale si le réseau manque.
const CACHE = "studio-ddv-v1";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(self.clients.claim()));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then((rep) => {
    const copie = rep.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copie));
    return rep;
  }).catch(() => caches.match(e.request)));
});
