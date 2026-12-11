// Permet d'installer le studio comme une appli et de l'ouvrir sans connexion.
// Réseau d'abord (toujours la dernière version), copie locale si le réseau manque.
// « no-cache » : chaque fichier est revalidé auprès du serveur (réponse 304 légère s'il n'a pas changé),
// sinon Chrome resservirait jusqu'à 10 minutes l'ancienne version gardée par GitHub Pages.
const CACHE = "studio-ddv-v2";
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (e) => e.waitUntil(
  caches.keys().then((cles) => Promise.all(cles.filter((c) => c !== CACHE).map((c) => caches.delete(c))))
    .then(() => self.clients.claim())));
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin) return;
  e.respondWith(fetch(new Request(e.request.url, { cache: "no-cache", credentials: "same-origin" })).then((rep) => {
    const copie = rep.clone();
    caches.open(CACHE).then((c) => c.put(e.request, copie));
    return rep;
  }).catch(() => caches.match(e.request)));
});
