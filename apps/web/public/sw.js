// Shows phone alerts and opens the chat they are about. It caches nothing, so Fox always loads
// from its server. Payload and paths: packages/contracts/src/phoneAlerts.ts.

self.addEventListener("install", () => self.skipWaiting());
self.addEventListener("activate", (event) => event.waitUntil(self.clients.claim()));

const post = (path, body) =>
  fetch(path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

self.addEventListener("push", (event) => {
  const { title, body, url, tag, receipt, quiet } = event.data.json();
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(title, {
        body,
        tag,
        renotify: quiet !== true,
        silent: quiet === true,
        icon: "/icon-192x192.png",
        data: { url },
      }),
      receipt === undefined
        ? undefined
        : post("/api/phone-alerts/received", { receipt }).catch(() => undefined),
    ]),
  );
});

self.addEventListener("notificationclick", (event) => {
  event.notification.close();
  const { href } = new URL(event.notification.data.url, self.location.origin);
  event.waitUntil(
    (async () => {
      const windows = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
      const open = windows.find((client) => client.url === href) ?? windows[0];
      if (open === undefined) return self.clients.openWindow(href);
      await open.focus();
      // The app moves by its router, which keeps drafts and the connection.
      if (open.url === href) return;
      // oxlint-disable-next-line unicorn/require-post-message-target-origin -- Worker clients do not accept a target origin.
      open.postMessage({ type: "fox-open", url: event.notification.data.url });
    })(),
  );
});

// The browser replaced the subscription, so the server must send to the new one.
self.addEventListener("pushsubscriptionchange", (event) => {
  const old = event.oldSubscription;
  if (!old) return;
  event.waitUntil(
    (async () => {
      const subscription =
        event.newSubscription ??
        (await self.registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: old.options.applicationServerKey,
        }));
      await post("/api/phone-alerts/renew", {
        oldEndpoint: old.endpoint,
        subscription: subscription.toJSON(),
      });
    })(),
  );
});
