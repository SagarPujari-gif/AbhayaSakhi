/* eslint-disable no-restricted-globals */
/**
 * AbhayaSakhi Web Push Service Worker (/sw.js)
 * Receives standards-based VAPID Web Push emergency payloads when tabs are
 * backgrounded or closed, prevents duplicate alerts via event tag, and opens
 * the secure acknowledgement view on tap.
 */

self.addEventListener('install', (event) => {
  event.waitUntil(self.skipWaiting());
});

self.addEventListener('activate', (event) => {
  event.waitUntil(self.clients.claim());
});

self.addEventListener('push', (event) => {
  if (!event.data) return;

  let payload = {};
  try {
    payload = event.data.json();
  } catch {
    payload = {
      title: 'EMERGENCY SOS',
      body: event.data.text() || 'An Emergency SOS alert was activated. Tap to view and acknowledge.',
      ackUrl: '/emergency-ack',
      tag: 'abhayasakhi-sos-generic',
    };
  }

  const title = payload.title || 'EMERGENCY SOS';
  const body =
    payload.body ||
    `${payload.senderName || 'A trusted contact'} activated an Emergency SOS alert. Tap to acknowledge.`;
  const ackUrl = payload.ackUrl || '/emergency-ack';
  const tag = payload.tag || (payload.eventId ? `abhayasakhi-sos-${payload.eventId}` : 'abhayasakhi-sos');

  event.waitUntil(
    self.registration.showNotification(title, {
      body,
      tag,
      renotify: true,
      requireInteraction: true,
      vibrate: [300, 150, 300, 150, 300],
      actions: [{ action: 'open', title: 'I HAVE SEEN THIS ALERT' }],
      data: {
        ackUrl,
        eventId: payload.eventId || null,
        recipientId: payload.recipientId || null,
      },
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl =
    (event.notification && event.notification.data && event.notification.data.ackUrl) ||
    '/emergency-ack';

  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        if ('focus' in client) {
          return client.focus().then((focused) => {
            if (focused && 'navigate' in focused) {
              return focused.navigate(targetUrl).catch(() => focused);
            }
            return focused;
          });
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
      return undefined;
    })
  );
});
