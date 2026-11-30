/**
 * App updates, one copy for every app: stale page / stale app.js detection, cache clearing,
 * service worker registration, the "New version ready" banner and Check for latest version.
 *
 * The page's loader sets window.__EVO_PAGE_VERSION to the page's own FALLBACK version. app.js calls
 * EvoUpdate.configure({ page, appVersion, pageVersion, key }) and then uses the functions below.
 * Local scores, drafts and sign-in are never touched here: only the service worker and the Cache API.
 */
(function (w) {
  var cfg = {
    page: '',          // e.g. 'SJApp.html'
    appVersion: '',    // APP_VERSION in app.js
    pageVersion: '',   // the page's version, read by app.js before anything could change it
    key: 'evo',        // sessionStorage guard prefix (keeps each app's existing keys)
    fetchTimeoutMs: 6000
  };
  var swStarted = false;

  function configure(opts) {
    opts = opts || {};
    Object.keys(opts).forEach(function (k) { if (opts[k] !== undefined) cfg[k] = opts[k]; });
    cfg.appVersion = String(cfg.appVersion || '');
    cfg.pageVersion = String(cfg.pageVersion || '');
    return api;
  }

  function isNative() {
    try { return !!(w.EvoNative && w.EvoNative.isNative && w.EvoNative.isNative()); } catch (_) { return false; }
  }

  /** Folder the page lives in (e.g. /sjapp/), for version.json, sw.js and app.js. */
  function assetBase() {
    try {
      var path = location.pathname || '/';
      if (/\.html$/i.test(path)) return path.replace(/[^/]+$/, '');
      if (path.endsWith('/')) return path;
      return path.replace(/\/?$/, '/');
    } catch (_) {
      return './';
    }
  }

  /** The app page with cache busters, e.g. /sjapp/SJApp.html?_reset=...&v=... */
  function pageUrl(version) {
    var path = location.pathname || '/';
    if (!/\.html$/i.test(path)) path = assetBase() + cfg.page;
    return path + '?_reset=' + Date.now() + '&v=' + encodeURIComponent(version || cfg.appVersion || 'update');
  }

  /** True the first time for this value in this tab session; false after that (stops reload loops). */
  function firstTimeFor(guardKey, value) {
    try {
      if (sessionStorage.getItem(guardKey) === value) return false;
      sessionStorage.setItem(guardKey, value);
    } catch (_) {}
    return true;
  }

  async function clearCaches() {
    try {
      if ('serviceWorker' in navigator) {
        var regs = await navigator.serviceWorker.getRegistrations();
        for (var i = 0; i < regs.length; i++) {
          await regs[i].unregister();
          console.log('[Update] Unregistered service worker');
        }
      }
      if (w.caches) {
        var keys = await caches.keys();
        await Promise.all(keys.map(function (k) { return caches.delete(k); }));
        console.log('[Update] Deleted all caches', keys.length);
      }
    } catch (e) {
      console.warn('[Update] Error during cache clear', e);
    }
  }

  /** version.json on the server (no-store). Returns the version string, or null when offline / unreachable. */
  async function fetchServerVersion() {
    var url = assetBase() + 'version.json?_=' + Date.now();
    try {
      // Short timeout: a dead connection must not hold up the app starting.
      var ac = (typeof AbortController !== 'undefined') ? new AbortController() : null;
      var timer = ac ? setTimeout(function () { try { ac.abort(); } catch (_) {} }, cfg.fetchTimeoutMs) : null;
      var r;
      try {
        r = await fetch(url, { cache: 'no-store', credentials: 'same-origin', signal: ac ? ac.signal : undefined });
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (!r.ok) return null;
      var j = await r.json();
      if (j && j.offline) return null; // SW offline stub: do not force-reload
      var v = j && (j.version || j.Version || j.build || j.Build);
      return v != null ? String(v) : null;
    } catch (e) {
      console.warn('[Update] version.json fetch failed', e);
      return null;
    }
  }

  /**
   * The page (which holds the screens' layout) and app.js must be the same release. When the device kept an old
   * copy of the page but got the new app.js, the version in Settings looked right while new screen parts were
   * missing. Clear the caches and reload the page once (loop-guarded).
   */
  async function reloadIfPageIsStale() {
    var appVer = cfg.appVersion;
    var pageVer = cfg.pageVersion;
    if (!appVer || !pageVer || pageVer === appVer) return false;
    if (!firstTimeFor(cfg.key + 'ShellReloadedFor', appVer)) {
      console.warn('[Update] Page still', pageVer, 'after a reload for app.js', appVer, '- not looping');
      return false;
    }
    console.warn('[Update] Stale page', pageVer, 'with app.js', appVer, '- clearing caches and reloading the page');
    await clearCaches();
    location.replace(pageUrl(appVer));
    return true;
  }

  /**
   * Self-heal after a deploy: a stale page, or an app.js older than version.json on the server, clears the
   * service worker and caches and reloads once (loop-guarded). Returns true when the page is navigating away.
   */
  async function ensureLatest() {
    try {
      if (!navigator.onLine) return false;
      if (await reloadIfPageIsStale()) return true;
      var serverVer = await fetchServerVersion();
      if (!serverVer || serverVer === 'offline') return false;
      var localVer = cfg.appVersion;
      if (!localVer || localVer === serverVer) {
        console.log('[Update] App is current', localVer || '(unknown)');
        return false;
      }
      if (!firstTimeFor(cfg.key + 'AutoUpgradedTo', serverVer)) {
        console.warn('[Update] Version mismatch after upgrade attempt - not looping', localVer, '!=', serverVer);
        return false;
      }
      console.warn('[Update] Stale client', localVer, '-> server', serverVer, '- forcing upgrade');
      await clearCaches();
      location.replace(pageUrl(serverVer));
      return true;
    } catch (e) {
      console.warn('[Update] ensureLatest failed', e);
      return false;
    }
  }

  function skipWaiting(worker) {
    if (!worker) return;
    try { worker.postMessage('SKIP_WAITING'); } catch (_) {}
    try { worker.postMessage({ type: 'SKIP_WAITING' }); } catch (_) {}
  }

  /** Check for latest version (Settings): activate any new worker, clear caches, reload the page fresh. */
  async function forceUpdate() {
    try {
      var serverVer = await fetchServerVersion();
      var reg = w.swRegistration;
      if (reg && reg.waiting) skipWaiting(reg.waiting);
      else if (reg) { try { await reg.update(); } catch (_) {} }
      await clearCaches();
      location.replace(pageUrl(serverVer || cfg.appVersion));
    } catch (e) {
      console.warn('[Update] forceUpdate', e);
      location.reload();
    }
  }

  /**
   * ?hard-reload / ?force-update / ?clear-cache on the URL (Samsung and other sticky PWA caches): clear the
   * service worker and caches, then reload without those params. Returns true when the page is navigating away.
   */
  async function hardReloadFromUrl() {
    var s = location.search || '';
    if (!/hard-reload|force-update|clear-cache/.test(s)) return false;
    console.log('[Update] Hard reload param - clearing SW + caches');
    await clearCaches();
    try {
      var u = new URL(location.href);
      ['hard-reload', 'force-update', 'clear-cache', '_reset', 'force'].forEach(function (p) { u.searchParams.delete(p); });
      // One-shot cache buster so the next load cannot reuse the HTTP cache of the page
      u.searchParams.set('_fresh', String(Date.now()));
      location.replace(u.pathname + '?' + u.searchParams.toString() + u.hash);
    } catch (_) {
      location.replace(location.pathname + '?_fresh=' + Date.now());
    }
    return true;
  }

  /** Non-intrusive banner when a new service worker is waiting. */
  function showBanner() {
    if (document.getElementById('evo-update-banner')) return;
    var banner = document.createElement('div');
    banner.id = 'evo-update-banner';
    banner.style.cssText = 'position:fixed;top:0;left:0;right:0;background:#166534;color:#fff;padding:8px 12px;font-size:13px;z-index:999999;display:flex;align-items:center;justify-content:center;gap:10px;box-shadow:0 2px 4px rgba(0,0,0,.2)';
    banner.innerHTML = 'New version ready <button type="button" id="evo-update-now-btn" style="background:#fff;color:#166534;border:0;padding:4px 12px;border-radius:999px;font-size:12px;font-weight:700;cursor:pointer;">Update &amp; Reload</button>';
    document.body.appendChild(banner);
    var btn = banner.querySelector('#evo-update-now-btn');
    if (!btn) return;
    btn.onclick = function () {
      try { banner.remove(); } catch (_) {}
      if (w.swRegistration && w.swRegistration.waiting) skipWaiting(w.swRegistration.waiting);
      try {
        navigator.serviceWorker.addEventListener('controllerchange', function () { location.reload(); }, { once: true });
      } catch (_) {}
      // No waiting worker: do the full clear and reload instead
      setTimeout(function () {
        if (!w._swReloaded) {
          if (typeof w.forceAppUpdateAndReload === 'function') w.forceAppUpdateAndReload();
          else forceUpdate();
        }
      }, 800);
    };
  }

  /**
   * Register sw.js from the page's folder (scope = that folder, so Android / iOS treat it as installable),
   * check for a newer worker on every launch, and reload once when a new worker takes control.
   * Not used in the native app: its files are bundled and updated over the air.
   */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator) || isNative() || swStarted) return;
    swStarted = true;
    try {
      var base = assetBase();
      navigator.serviceWorker.register(base + 'sw.js', { scope: base }).then(function (reg) {
        console.log('[SW] Registered', reg.scope);
        w.swRegistration = reg;
        // A worker left parked by a previous session: activate it now
        if (reg.waiting) skipWaiting(reg.waiting);
        reg.update().catch(function () {});
        reg.addEventListener('updatefound', function () {
          var nw = reg.installing;
          if (!nw) return;
          nw.addEventListener('statechange', function () {
            if (nw.state === 'installed' && navigator.serviceWorker.controller) {
              console.log('[SW] New version ready (waiting to activate)');
              try { showBanner(); } catch (_) {}
              // Also skip waiting so cold starts upgrade without a tap
              skipWaiting(nw);
            }
          });
        });
      }).catch(function (err) {
        swStarted = false;
        console.warn('[SW] registration failed', err);
      });

      // New worker took control: one clean reload so the page and app.js match the new release
      navigator.serviceWorker.addEventListener('controllerchange', function () {
        if (w._swReloaded) return;
        w._swReloaded = true;
        console.log('[SW] Controller changed - reloading for fresh version');
        location.replace(location.pathname + location.search + location.hash);
      });
    } catch (e) {
      swStarted = false;
      console.warn('[SW] register error', e);
    }
  }

  var api = {
    configure: configure,
    assetBase: assetBase,
    pageUrl: pageUrl,
    clearCaches: clearCaches,
    fetchServerVersion: fetchServerVersion,
    reloadIfPageIsStale: reloadIfPageIsStale,
    ensureLatest: ensureLatest,
    forceUpdate: forceUpdate,
    hardReloadFromUrl: hardReloadFromUrl,
    showBanner: showBanner,
    registerServiceWorker: registerServiceWorker
  };
  w.EvoUpdate = api;
})(window);
