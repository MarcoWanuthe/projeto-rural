/* Painel Projeto Rural — service worker só para notificações.
   Não guarda páginas em cache: o app sempre abre a versão mais nova do site. */
self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", e => e.waitUntil(self.clients.claim()));

self.addEventListener("push", e => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch (err) { d = { body: e.data ? e.data.text() : "" }; }
  const titulo = d.title || "Painel Rural";
  e.waitUntil(self.registration.showNotification(titulo, {
    body: d.body || "",
    icon: "icon-192.png",
    badge: "icon-192.png",
    tag: d.tag || undefined,
    renotify: !!d.tag,
    data: { ir: d.ir || "financas" }
  }));
});

self.addEventListener("notificationclick", e => {
  e.notification.close();
  const ir = (e.notification.data && e.notification.data.ir) || "financas";
  const alvo = new URL("./#" + ir, self.registration.scope).href;
  e.waitUntil((async () => {
    const abertas = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const c of abertas) {
      if (c.url.startsWith(self.registration.scope)) { c.postMessage({ ir }); return c.focus(); }
    }
    return self.clients.openWindow(alvo);
  })());
});
