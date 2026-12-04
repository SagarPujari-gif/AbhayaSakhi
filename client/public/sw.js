/* eslint-disable no-restricted-globals */
/**
 * AbhayaSakhi Web Push Service Worker (/sw.js)
 * Receives standards-based VAPID Web Push emergency payloads when tabs are
 * backgrounded or closed, prevents duplicate alerts via event tag, updates in-place
 * on emergency resolution, and notifies open clients on pushsubscriptionchange.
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
      type: 'EMERGENCY_SOS',
      title: 'EMERGENCY SOS',
      body: event.data.text() || 'An Emergency SOS alert was activated. Tap to view and acknowledge.',
      ackUrl: '/emergency-ack',
      tag: 'abhayasakhi-sos-generic',
    };
  }

  const type = payload.type || 'EMERGENCY_SOS';
  const title = payload.title || (type === 'EMERGENCY_RESOLVED' ? 'Emergency Resolved Safely' : 'EMERGENCY SOS');
  const body =
    payload.body ||
    `${payload.senderName || 'A trusted contact'} activated an Emergency SOS alert. Tap to acknowledge.`;
  const ackUrl = payload.ackUrl || (type === 'NEARBY_HELP_REQUEST' ? '/nearby-help' : '/emergency-ack');
  const tag = payload.tag || (payload.eventId ? `abhayasakhi-sos-${payload.eventId}` : 'abhayasakhi-sos');

  const isResolved = type === 'EMERGENCY_RESOLVED';
  const options = {
    body,
    tag,
    renotify: !isResolved,
    requireInteraction: !isResolved,
    silent: isResolved,
    vibrate: isResolved ? [] : [300, 150, 300, 150, 300],
    actions: isResolved
      ? [{ action: 'open', title: 'View Status' }]
      : type === 'NEARBY_HELP_REQUEST'
        ? [{ action: 'open', title: 'Review Nearby Request' }]
        : [
            { action: 'acknowledge', title: 'I Have Seen This Alert' },
            { action: 'open', title: 'Open Live Details' },
          ],
    data: {
      type,
      ackUrl,
      eventId: payload.eventId || null,
      recipientId: payload.recipientId || null,
    },
  };

  event.waitUntil(self.registration.showNotification(title, options));
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const data = (event.notification && event.notification.data) || {};
  const targetUrl = data.ackUrl || (data.type === 'NEARBY_HELP_REQUEST' ? '/nearby-help' : '/emergency-ack');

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

self.addEventListener('pushsubscriptionchange', (event) => {
  event.waitUntil(
    self.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((windowClients) => {
      for (const client of windowClients) {
        client.postMessage({ type: 'PUSH_SUBSCRIPTION_CHANGED' });
      }
    })
  );
});
