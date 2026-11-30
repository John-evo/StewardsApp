/**
 * Service worker core, one copy for every app. Each app's sw.js sets its CACHE_NAME and files, then:
 *
 *   importScripts('evo-sw.js?v=' + encodeURIComponent(CACHE_NAME));
 *   EvoSW.start({ cacheName: CACHE_NAME, page: 'SJApp.html', precache: [...] });
 *
 * Shell (HTML, all .js, navigations) is network-first with no-store, so a deploy shows as soon as the device
 * is online. Icons, fonts and the manifest are cache-first. /api/ and other origins are never touched.
 */
(function (self) {
  function start(opts) {
    var o = {
      cacheName: opts.cacheName,
      page: opts.page || '',
      precache: opts.precache || [],
      // Keep the page and app.js in the Cache API as the offline fallback (false: never store HTML / JS).
      cacheShell: opts.cacheShell !== false,
      // 'stub': offline answer {version:'offline'} so the page uses its fallback; 'network': never intercept.
      versionJson: opts.versionJson || 'stub',
      // Paths the worker must leave alone (e.g. open.html, the email landing page).
      skip: opts.skip || [/\/open\.html$/i],
      // Paths that must never get the app page as their offline fallback (e.g. training pages in an iframe).
      noPageFallback: opts.noPageFallback || []
    };
    var CACHE = o.cacheName;
    var matchAny = function (list, path) { return list.some(function (re) { return re.test(path); }); };

    self.addEventListener('install', function (event) {
      // Activate immediately: do not wait for old tabs to close (field upgrades)
      event.waitUntil(
        caches.open(CACHE).then(function (cache) {
          return cache.addAll(o.precache).catch(function (err) { console.warn('[SW] cache partial', err); });
        }).then(function () { return self.skipWaiting(); })
      );
    });

    self.addEventListener('activate', function (event) {
      event.waitUntil(
        caches.keys().then(function (keys) {
          return Promise.all(keys.filter(function (k) { return k !== CACHE; }).map(function (k) { return caches.delete(k); }));
        }).then(function () { return self.clients.claim(); })
      );
    });

    function put(req, resp) {
      var copy = resp.clone();
      caches.open(CACHE).then(function (cache) { return cache.put(req, copy); }).catch(function () {});
    }

    self.addEventListener('fetch', function (event) {
      var req = event.request;
      if (req.method !== 'GET') return;
      var url;
      try { url = new URL(req.url); } catch (_) { return; }
      if (url.origin !== self.location.origin) return;
      if (url.pathname.indexOf('/api/') !== -1) return;

      var path = url.pathname || '';
      if (matchAny(o.skip, path)) return;
      var isVersionJson = /version\.json$/i.test(path);
      if (isVersionJson && o.versionJson === 'network') return;
      var isSw = /sw\.js$/i.test(path);
      var isHtml = path.endsWith('.html') || path.endsWith('/') || req.mode === 'navigate' ||
        (req.headers.get('accept') || '').indexOf('text/html') !== -1;
      var isShell = isVersionJson || isHtml || path.endsWith('.js');

      if (isShell) {
        event.respondWith(
          fetch(req, { cache: 'no-store' })
            .then(function (resp) {
              // version.json and sw.js always come live from the network
              if (resp && resp.ok && o.cacheShell && !isVersionJson && !isSw) put(req, resp);
              return resp;
            })
            .catch(function () {
              if (isVersionJson) {
                return new Response(JSON.stringify({ version: 'offline', offline: true }), {
                  headers: { 'Content-Type': 'application/json' }
                });
              }
              return caches.match(req).then(function (c) {
                if (c) return c;
                if (matchAny(o.noPageFallback, path)) {
                  return new Response('Offline or unavailable.', {
                    status: 503, statusText: 'Unavailable', headers: { 'Content-Type': 'text/plain; charset=utf-8' }
                  });
                }
                return caches.match('./' + o.page).then(function (p) { return p || caches.match('./'); });
              });
            })
        );
        return;
      }

      // Icons, fonts, manifest, css: cache-first
      event.respondWith(
        caches.match(req).then(function (cached) {
          return cached || fetch(req).then(function (resp) {
            if (resp && resp.ok) put(req, resp);
            return resp;
          }).catch(function () { return cached; });
        })
      );
    });

    // The page can tell a waiting worker to take over now
    self.addEventListener('message', function (e) {
      if (e.data === 'SKIP_WAITING' || (e.data && e.data.type === 'SKIP_WAITING')) self.skipWaiting();
    });
  }

  self.EvoSW = { start: start };
})(self);
