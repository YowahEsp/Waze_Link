const CACHE = "maps-waze-v6";   // al cambiarlo, cambia también VERSION en index.html
const ESPERA_RED = 2500;         // ms antes de recurrir a la copia guardada
const NUCLEO = ["./", "./index.html", "./manifest.webmanifest", "./icon-192.png", "./icon-512.png"];

self.addEventListener("install", e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(NUCLEO.map(u => new Request(u, {cache: "reload"})))).then(() => self.skipWaiting()));
});

self.addEventListener("activate", e => {
  e.waitUntil(
    caches.keys().then(async ks => {
      // Hasta la v5 la app se abría siempre desde la copia guardada: si queda
      // alguna abierta, se recarga para que no siga funcionando con código viejo.
      const antigua = ks.some(k => /^maps-waze-v[1-5]$/.test(k));
      await Promise.all(ks.filter(k => k !== CACHE).map(k => caches.delete(k)));
      await self.clients.claim();
      if (antigua) {
        const abiertas = await self.clients.matchAll({ type: "window" });
        // Sin await: la recarga espera a que termine esta activación.
        abiertas.forEach(c => c.navigate(c.url).catch(() => {}));
      }
    })
  );
});

self.addEventListener("fetch", e => {
  const req = e.request;
  if (req.method !== "GET") return;

  const url = new URL(req.url);
  // El resolutor de enlaces cortos siempre va a la red: nunca se cachea.
  if (url.origin !== location.origin) return;

  if (req.mode === "navigate") {
    e.respondWith(abrir(e));
    return;
  }
  e.respondWith(
    caches.match(req).then(r => r || fetch(req).then(res => {
      const copia = res.clone();
      caches.open(CACHE).then(c => c.put(req, copia));
      return res;
    }))
  );
});

/** Abre la última versión publicada; si la red falla o tarda, la copia guardada. */
async function abrir(e) {
  const red = fetch("./index.html", { cache: "no-cache" }).then(async res => {
    if (!res.ok) throw new Error("HTTP " + res.status);
    const copia = res.clone();
    const c = await caches.open(CACHE);
    await c.put("./index.html", copia);
    return res;
  });
  e.waitUntil(red.catch(() => {}));

  const guardada = await caches.match("./index.html");
  if (!guardada) return red;
  const plazo = new Promise(ok => setTimeout(() => ok(guardada), ESPERA_RED));
  return Promise.race([red.catch(() => guardada), plazo]);
}
