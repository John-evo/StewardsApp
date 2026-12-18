// Service Worker - EvoStewards. The worker itself is the shared evo-sw.js (evo-pwa-shell). Bump CACHE_NAME on shell deploys.
const CACHE_NAME = 'stewardsapp-v2-2026-12-18-recheck1';
importScripts('evo-sw.js?v=' + encodeURIComponent(CACHE_NAME));
EvoSW.start({
  cacheName: CACHE_NAME,
  page: 'StewardsApp.html',
  // Icons/manifest/fonts only: HTML/JS come from the network when there is signal, else the cache
  precache: [
    './manifest.json',
    './EvoEventsLogo.png',
    './icon-192.png',
    './icon-512.png',
    './apple-touch-icon.png',
    './fonts/dm-sans-latin-400-normal.woff2',
    './fonts/dm-sans-latin-500-normal.woff2',
    './fonts/dm-sans-latin-600-normal.woff2',
    './fonts/dm-sans-latin-700-normal.woff2',
    './fonts/playfair-display-latin-600-normal.woff2'
  ],
  // Same as SJ / XC: the shell is cached too, so the app opens with no signal.
  cacheShell: true
});

// =====================================================================
// Web Push -> system notification (phone lock screen / notification tray)
// Payload JSON from server: { title, body, eventNo, riderAutoID, ... }
// Same pattern as XCApp's sw.js. Without this handler, Android/Chrome may
// drop the push silently.
// =====================================================================
self.addEventListener('push', (event) => {
  let data = {};
  try {
    if (event.data) {
      try {
        data = event.data.json();
      } catch (_) {
        const t = event.data.text();
        data = { title: 'EvoStewards', body: t || 'New update from event officials.' };
      }
    }
  } catch (e) {
    console.warn('[SW push] parse failed', e);
    data = {};
  }

  const title = (data && (data.title || data.Title)) || 'EvoStewards';
  const body = (data && (data.body || data.Body)) || 'New update from event officials.';
  const eventNo = (data && (data.eventNo ?? data.EventNo)) || 0;

  let openUrl = './StewardsApp.html';
  try {
    // Fall alerts carry url "StewardsApp.html?screen=medic": open the Medic screen.
    const given = data && (data.url || data.Url);
    const u = new URL(given && /^StewardsApp\.html/.test(String(given)) ? String(given) : './StewardsApp.html', self.location.href);
    if (eventNo) u.searchParams.set('eventNo', String(eventNo));
    openUrl = u.pathname + u.search + u.hash;
  } catch (_) {}

  const options = {
    body,
    icon: './icon-192.png',
    badge: './icon-192.png',
    vibrate: [200, 100, 200, 100, 200],
    requireInteraction: true,
    tag: 'stewards-' + (eventNo || '0') + '-' + Date.now(),
    renotify: true,
    data: { url: openUrl, eventNo, raw: data }
  };

  event.waitUntil(
    self.registration.showNotification(title, options).catch((err) => {
      console.warn('[SW push] showNotification failed', err);
    })
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  const targetUrl = (event.notification && event.notification.data && event.notification.data.url)
    || './StewardsApp.html';

  event.waitUntil(
    clients.matchAll({ type: 'window', includeUncontrolled: true }).then((clientList) => {
      for (const client of clientList) {
        try {
          if (client.url && client.url.indexOf(self.location.origin) === 0) {
            if ('focus' in client) {
              client.postMessage({ type: 'STEWARDS_PUSH_OPEN', url: targetUrl, data: event.notification.data });
              return client.focus();
            }
          }
        } catch (_) {}
      }
      if (clients.openWindow) {
        return clients.openWindow(targetUrl);
      }
    })
  );
});
