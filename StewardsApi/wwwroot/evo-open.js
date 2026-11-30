/**
 * open.html: show only the steps for this OS/browser.
 * Android (not Chrome): Intent to open Chrome with the continue URL.
 * iOS (not Safari): copy link — Apple has no open-in-Safari URL.
 */
(function (w) {
  function continueUrl(file) {
    var path = location.pathname || '/';
    var dir = /\.html$/i.test(path) ? path.replace(/[^\/]+$/, '') : (path.endsWith('/') ? path : path + '/');
    var abs = location.origin + dir + file + (location.search || '') + (location.hash || '');
    return abs;
  }

  function chromeIntent(url) {
    try {
      var u = new URL(url);
      var path = u.pathname + u.search + u.hash;
      return 'intent://' + u.host + path
        + '#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url='
        + encodeURIComponent(url) + ';end';
    } catch (_) {
      return url;
    }
  }

  function copyText(text, btn) {
    function ok() {
      if (btn) {
        var prev = btn.textContent;
        btn.textContent = 'Copied';
        setTimeout(function () { btn.textContent = prev; }, 1600);
      }
    }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(ok).catch(function () { fallback(); });
    } else fallback();
    function fallback() {
      try {
        var t = document.createElement('textarea');
        t.value = text;
        t.setAttribute('readonly', '');
        t.style.position = 'fixed';
        t.style.left = '-9999px';
        document.body.appendChild(t);
        t.select();
        document.execCommand('copy');
        document.body.removeChild(t);
        ok();
      } catch (_) {
        w.prompt('Copy this address into Safari or Chrome:', text);
      }
    }
  }

  function show(id) {
    var el = document.getElementById(id);
    if (el) el.hidden = false;
  }

  function init(opts) {
    opts = opts || {};
    var file = opts.continueFile || 'index.html';
    var host = opts.hostHint || location.host || 'app.evoevents.co.nz';
    var url = continueUrl(file);
    var env = (w.EvoEnv && w.EvoEnv.detect()) || {};

    var go = document.getElementById('go');
    if (go) {
      go.href = url;
      go.addEventListener('click', function (e) {
        e.preventDefault();
        location.replace(url);
      });
    }

    document.querySelectorAll('[data-host]').forEach(function (el) {
      el.textContent = host;
    });

    var chromeBtn = document.getElementById('open-chrome');
    if (chromeBtn) chromeBtn.href = chromeIntent(url);

    var copyBtn = document.getElementById('copy-link');
    if (copyBtn) {
      copyBtn.addEventListener('click', function (e) {
        e.preventDefault();
        copyText(url, copyBtn);
      });
    }

    var urlEl = document.getElementById('plain-url');
    if (urlEl) urlEl.textContent = url;

    if (env.standalone) {
      show('panel-standalone');
      if (go) location.replace(url);
      return;
    }
    if (env.ios) {
      if (env.iosSafari) show('panel-ios-safari');
      else show('panel-ios-other');
      return;
    }
    if (env.android) {
      if (env.androidChrome) show('panel-android-chrome');
      else if (env.samsung) show('panel-android-samsung');
      else show('panel-android-other');
      return;
    }
    show('panel-desktop');
  }

  w.EvoOpen = { init: init, continueUrl: continueUrl };
})(window);
