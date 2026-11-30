/** Shared OS/browser detection for open.html and in-app install. Do not edit copies inside an app. */
(function (w) {
  function detect() {
    var ua = (navigator.userAgent || '');
    var ios = /iPhone|iPad|iPod/i.test(ua) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1);
    var android = /Android/i.test(ua);
    var samsung = /SamsungBrowser/i.test(ua);
    var crios = /CriOS/i.test(ua);
    var fxios = /FxiOS/i.test(ua);
    var edgios = /EdgiOS/i.test(ua);
    var chrome = /Chrome/i.test(ua) && !/Edg|OPR|SamsungBrowser|CriOS/i.test(ua);
    var edge = /Edg/i.test(ua);
    var safari = /Safari/i.test(ua) && !/Chrome|CriOS|Edg|OPR|SamsungBrowser|FxiOS/i.test(ua);
    var inApp = /FBAN|FBAV|Instagram|Line\/|Twitter|GSA\//i.test(ua)
      || (ios && !safari && !crios && !fxios);
    var standalone = false;
    try {
      standalone = !!(navigator.standalone)
        || w.matchMedia('(display-mode: standalone)').matches
        || w.matchMedia('(display-mode: fullscreen)').matches;
    } catch (_) {}
    return {
      ua: ua,
      ios: !!ios,
      android: !!android,
      desktop: !ios && !android,
      samsung: !!samsung,
      chrome: !!chrome,
      crios: !!crios,
      edge: !!edge,
      safari: !!safari,
      firefox: /Firefox/i.test(ua),
      inApp: !!inApp,
      standalone: !!standalone,
      iosSafari: !!ios && !!safari && !inApp,
      androidChrome: !!android && !!chrome && !samsung
    };
  }

  /**
   * Run fn when the document is usable. Required because app.js is loaded after
   * an async version.json fetch, so DOMContentLoaded has usually already fired
   * and a listener-only boot never restores the saved login.
   */
  function whenReady(fn) {
    if (typeof fn !== 'function') return;
    var run = function () {
      try { fn(); } catch (e) { console.error('[EvoEnv] whenReady', e); }
    };
    if (typeof document === 'undefined') {
      run();
      return;
    }
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', run, { once: true });
    } else {
      run();
    }
  }

  /**
   * Keep the phone screen on while the volunteer app is in the foreground.
   * Uses the Screen Wake Lock API (Chrome/Edge/Android, iOS 16.4+ Safari/PWA).
   * Released when the app is hidden; re-acquired when it becomes visible again.
   * Not login — this is device/PWA environment, same as whenReady.
   */
  var _wakeLock = null;
  var _wakeWanted = true;
  var _wakeBound = false;

  function wakeLockSupported() {
    try {
      return !!(navigator.wakeLock && typeof navigator.wakeLock.request === 'function');
    } catch (_) {
      return false;
    }
  }

  function requestWakeLock() {
    if (!_wakeWanted) return Promise.resolve(false);
    if (_wakeLock) return Promise.resolve(true);
    if (typeof document !== 'undefined' && document.visibilityState && document.visibilityState !== 'visible') {
      return Promise.resolve(false);
    }
    if (!wakeLockSupported()) return Promise.resolve(false);
    return navigator.wakeLock.request('screen').then(function (lock) {
      _wakeLock = lock;
      try {
        lock.addEventListener('release', function () { _wakeLock = null; });
      } catch (_) {}
      return true;
    }).catch(function (e) {
      console.warn('[EvoEnv] wakeLock', e && e.message ? e.message : e);
      return false;
    });
  }

  function bindWakeLock() {
    if (_wakeBound) return;
    _wakeBound = true;
    var retry = function () {
      if (_wakeWanted && !_wakeLock) requestWakeLock();
    };
    try {
      document.addEventListener('visibilitychange', function () {
        if (document.visibilityState === 'visible') retry();
      });
    } catch (_) {}
    try {
      window.addEventListener('pageshow', retry);
      window.addEventListener('focus', retry);
    } catch (_) {}
    try {
      document.addEventListener('pointerdown', retry, { passive: true });
    } catch (_) {}
  }

  function keepScreenAwake(on) {
    _wakeWanted = on !== false;
    bindWakeLock();
    if (_wakeWanted) return requestWakeLock();
    if (_wakeLock && typeof _wakeLock.release === 'function') {
      try { _wakeLock.release(); } catch (_) {}
      _wakeLock = null;
    }
    return Promise.resolve(false);
  }

  whenReady(function () {
    keepScreenAwake(true);
  });

  w.EvoEnv = {
    detect: detect,
    whenReady: whenReady,
    wakeLockSupported: wakeLockSupported,
    keepScreenAwake: keepScreenAwake
  };
})(window);
