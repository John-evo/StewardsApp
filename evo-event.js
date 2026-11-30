/**
 * Live vs Test event preference (XC working pattern + SJ same-day expiry).
 * forceEventNo is the caller's job: only for an explicit Switch to Test.
 * On app open, a live EventPeople assignment overrides same-day Test preference.
 * Never force from a sticky live EventNo (that broke Switch to Live).
 */
(function (w) {
  var cfg = {
    preferTestKey: 'preferTestEvent',
    preferTestDayKey: 'evo_prefer_test_day',
    lastLiveEventKey: 'evoLastLiveEventNo',
    recheckLiveKey: 'evo_recheck_live'
  };

  function init(opts) {
    if (!opts) return;
    if (opts.preferTestKey) cfg.preferTestKey = opts.preferTestKey;
    if (opts.preferTestDayKey) cfg.preferTestDayKey = opts.preferTestDayKey;
    if (opts.lastLiveEventKey) cfg.lastLiveEventKey = opts.lastLiveEventKey;
    if (opts.recheckLiveKey) cfg.recheckLiveKey = opts.recheckLiveKey;
  }

  function preferTestTodayKey() {
    try {
      var d = new Date();
      var y = d.getFullYear();
      var m = String(d.getMonth() + 1).padStart(2, '0');
      var day = String(d.getDate()).padStart(2, '0');
      return y + '-' + m + '-' + day;
    } catch (_) {
      return '';
    }
  }

  function prefersTestEvent() {
    try {
      if (localStorage.getItem(cfg.preferTestKey) !== 'true') return false;
      var day = localStorage.getItem(cfg.preferTestDayKey) || '';
      var today = preferTestTodayKey();
      if (!day || !today || day !== today) {
        try {
          localStorage.setItem(cfg.preferTestKey, 'false');
          localStorage.removeItem(cfg.preferTestDayKey);
        } catch (_) {}
        return false;
      }
      return true;
    } catch (_) {
      return false;
    }
  }

  function setPreferTestEvent(on) {
    try {
      if (on) {
        localStorage.setItem(cfg.preferTestKey, 'true');
        localStorage.setItem(cfg.preferTestDayKey, preferTestTodayKey());
      } else {
        localStorage.setItem(cfg.preferTestKey, 'false');
        localStorage.removeItem(cfg.preferTestDayKey);
      }
    } catch (_) {}
  }

  function consumeRecheckLiveFlag() {
    try {
      if (localStorage.getItem(cfg.recheckLiveKey) === '1') {
        localStorage.removeItem(cfg.recheckLiveKey);
        return true;
      }
    } catch (_) {}
    return false;
  }

  function setRecheckLiveFlag() {
    try { localStorage.setItem(cfg.recheckLiveKey, '1'); } catch (_) {}
  }

  function rememberLiveEventNo(eventNo, testEventNo) {
    var n = Number(eventNo || 0);
    var test = Number(testEventNo || 0);
    if (n <= 0 || n === test) return;
    try { localStorage.setItem(cfg.lastLiveEventKey, String(n)); } catch (_) {}
  }

  function clearRememberedLiveEventNo() {
    try { localStorage.removeItem(cfg.lastLiveEventKey); } catch (_) {}
  }

  function getRememberedLiveEventNo() {
    try {
      return Number(localStorage.getItem(cfg.lastLiveEventKey) || 0) || 0;
    } catch (_) {
      return 0;
    }
  }

  w.EvoEvent = {
    init: init,
    preferTestTodayKey: preferTestTodayKey,
    prefersTestEvent: prefersTestEvent,
    setPreferTestEvent: setPreferTestEvent,
    consumeRecheckLiveFlag: consumeRecheckLiveFlag,
    setRecheckLiveFlag: setRecheckLiveFlag,
    rememberLiveEventNo: rememberLiveEventNo,
    clearRememberedLiveEventNo: clearRememberedLiveEventNo,
    getRememberedLiveEventNo: getRememberedLiveEventNo
  };
})(window);
