/**
 * Durable volunteer login (XC + SJ + Showing + Dressage + Endurance + EndRider).
 * OPERATOR_ID_KEY backup if AUTH JSON is overwritten.
 * whenReady / restoreOnReady: app.js loads after version.json, so DOMContentLoaded
 * has usually already fired - do not boot on that event alone.
 */
(function (w) {
  var cfg = {
    authStorageKey: 'EVO_APP_AUTH',
    operatorIdKey: 'evo_operator_id_v1',
    tokenStorageKey: 'EVO_APP_TOKEN',
    refreshTokenStorageKey: 'EVO_APP_REFRESH',
    demoRiderId: null
  };

  function init(opts) {
    if (!opts) return;
    if (opts.authStorageKey) cfg.authStorageKey = opts.authStorageKey;
    if (opts.operatorIdKey) cfg.operatorIdKey = opts.operatorIdKey;
    if (opts.tokenStorageKey) cfg.tokenStorageKey = opts.tokenStorageKey;
    if (opts.refreshTokenStorageKey) cfg.refreshTokenStorageKey = opts.refreshTokenStorageKey;
    if (opts.demoRiderId != null) cfg.demoRiderId = Number(opts.demoRiderId);
  }

  /** Short-lived (14h) access token, sent as the Bearer header on every API call. */
  function saveApiToken(token) {
    try {
      if (token) localStorage.setItem(cfg.tokenStorageKey, String(token));
      else localStorage.removeItem(cfg.tokenStorageKey);
    } catch (_) {}
  }

  function getApiToken() {
    try { return localStorage.getItem(cfg.tokenStorageKey) || null; } catch (_) { return null; }
  }

  function clearApiToken() {
    try { localStorage.removeItem(cfg.tokenStorageKey); } catch (_) {}
  }

  /** Longer-lived (6 day) refresh token - only ever sent to /api/auth/refresh, never as a Bearer header. */
  function saveRefreshToken(token) {
    try {
      if (token) localStorage.setItem(cfg.refreshTokenStorageKey, String(token));
      else localStorage.removeItem(cfg.refreshTokenStorageKey);
    } catch (_) {}
  }

  function getRefreshToken() {
    try { return localStorage.getItem(cfg.refreshTokenStorageKey) || null; } catch (_) { return null; }
  }

  function clearRefreshToken() {
    try { localStorage.removeItem(cfg.refreshTokenStorageKey); } catch (_) {}
  }

  function coerceRiderAutoId(v) {
    if (v == null || v === '') return 0;
    var n = typeof v === 'number' ? v : parseInt(String(v).trim(), 10);
    return Number.isFinite(n) ? n : 0;
  }

  function isValidRiderAutoId(v) {
    var n = coerceRiderAutoId(v);
    return n !== 0 && Number.isFinite(n);
  }

  function persistOperatorId(id) {
    var n = coerceRiderAutoId(id);
    if (!isValidRiderAutoId(n)) return;
    try { localStorage.setItem(cfg.operatorIdKey, String(n)); } catch (_) {}
  }

  function saveAuthenticatedRider(riderAutoID, extra) {
    var n = coerceRiderAutoId(riderAutoID);
    if (!isValidRiderAutoId(n)) return;
    var payload = { riderAutoID: n };
    if (extra && typeof extra === 'object') {
      try {
        for (var k in extra) {
          if (!Object.prototype.hasOwnProperty.call(extra, k)) continue;
          if (k === 'riderAutoID' || k === 'RiderAutoID') continue;
          if (extra[k] == null) continue;
          payload[k] = extra[k];
        }
      } catch (_) {}
    }
    try {
      localStorage.setItem(cfg.authStorageKey, JSON.stringify(payload));
    } catch (e) {
      console.warn('[EvoAuth] Failed to save auth session', e);
    }
    persistOperatorId(n);
  }

  function getValidAuthenticatedRider() {
    try {
      var raw = localStorage.getItem(cfg.authStorageKey);
      if (raw) {
        var p = JSON.parse(raw);
        var n = coerceRiderAutoId(p && (p.riderAutoID ?? p.RiderAutoID));
        if (isValidRiderAutoId(n)) return n;
      }
    } catch (_) {}
    try {
      var n2 = coerceRiderAutoId(localStorage.getItem(cfg.operatorIdKey));
      if (isValidRiderAutoId(n2)) return n2;
    } catch (_) {}
    return null;
  }

  function clearAuthenticatedRider() {
    try { localStorage.removeItem(cfg.authStorageKey); } catch (_) {}
    try { localStorage.removeItem(cfg.operatorIdKey); } catch (_) {}
    clearApiToken();
    clearRefreshToken();
  }

  function isDemoRiderId(id) {
    var d = Number(cfg.demoRiderId);
    if (!d) return false;
    return Number(id) === d;
  }

  function whenReady(fn) {
    if (w.EvoEnv && typeof w.EvoEnv.whenReady === 'function') {
      w.EvoEnv.whenReady(fn);
      return;
    }
    if (typeof fn !== 'function') return;
    var run = function () {
      try { fn(); } catch (e) { console.error('[EvoAuth] whenReady', e); }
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

  /** whenReady, then fn(savedRiderAutoID or null). App still applies id to its own state. */
  function restoreOnReady(fn) {
    if (typeof fn !== 'function') return;
    whenReady(function () {
      var id = getValidAuthenticatedRider();
      try { fn(id); } catch (e) { console.error('[EvoAuth] restoreOnReady', e); }
    });
  }

  w.EvoAuth = {
    init: init,
    coerceRiderAutoId: coerceRiderAutoId,
    isValidRiderAutoId: isValidRiderAutoId,
    saveAuthenticatedRider: saveAuthenticatedRider,
    getValidAuthenticatedRider: getValidAuthenticatedRider,
    clearAuthenticatedRider: clearAuthenticatedRider,
    persistOperatorId: persistOperatorId,
    isDemoRiderId: isDemoRiderId,
    whenReady: whenReady,
    restoreOnReady: restoreOnReady,
    saveApiToken: saveApiToken,
    getApiToken: getApiToken,
    clearApiToken: clearApiToken,
    saveRefreshToken: saveRefreshToken,
    getRefreshToken: getRefreshToken,
    clearRefreshToken: clearRefreshToken
  };
})(window);
