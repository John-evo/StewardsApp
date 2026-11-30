/**
 * PWA install: Chrome/Edge native prompt(); iOS instructions; Samsung Play Protect path.
 * Same idea as https://dev.evoevents.co.nz — Safari has no beforeinstallprompt.
 */
(function (w) {
  w.addEventListener('beforeinstallprompt', function (e) {
    try { e.preventDefault(); } catch (_) {}
    w._pwaInstallPrompt = e;
    try {
      if (typeof deferredPrompt !== 'undefined') deferredPrompt = e;
    } catch (_) {}
  });

  async function ensurePrompt(timeoutMs) {
    var waitMs = typeof timeoutMs === 'number' ? timeoutMs : 2500;
    if (w._pwaInstallPrompt) return true;
    try {
      if ('serviceWorker' in navigator) {
        var reg = await navigator.serviceWorker.getRegistration();
        if (reg) await reg.update().catch(function () {});
        await Promise.race([
          navigator.serviceWorker.ready,
          new Promise(function (r) { setTimeout(r, 1500); })
        ]);
      }
    } catch (_) {}
    if (w._pwaInstallPrompt) return true;
    return await new Promise(function (resolve) {
      var done = false;
      var finish = function (ok) {
        if (done) return;
        done = true;
        try { w.removeEventListener('beforeinstallprompt', onBip); } catch (_) {}
        clearTimeout(timer);
        resolve(!!ok);
      };
      var onBip = function (e) {
        try { e.preventDefault(); } catch (_) {}
        w._pwaInstallPrompt = e;
        finish(true);
      };
      var timer = setTimeout(function () { finish(false); }, waitMs);
      w.addEventListener('beforeinstallprompt', onBip);
      if (w._pwaInstallPrompt) finish(true);
    });
  }

  async function tryNativePrompt() {
    await ensurePrompt(2800);
    var ev = w._pwaInstallPrompt;
    if (!ev || typeof ev.prompt !== 'function') return false;
    try {
      ev.prompt();
      await ev.userChoice;
    } catch (err) {
      console.warn('[EvoInstall] prompt() failed', err);
    }
    w._pwaInstallPrompt = null;
    try { if (typeof deferredPrompt !== 'undefined') deferredPrompt = null; } catch (_) {}
    return true;
  }

  /**
   * @returns {'already'|'ios'|'samsung'|'native'|'android-help'|false}
   */
  async function handleClick(opts) {
    opts = opts || {};
    var env = (w.EvoEnv && w.EvoEnv.detect()) || {};
    if (opts.isInstalled) return 'already';
    if (env.samsung) return 'samsung';
    if (env.ios) return 'ios';
    if (await tryNativePrompt()) return 'native';
    if (env.android) return 'android-help';
    return false;
  }

  w.EvoInstall = {
    ensurePrompt: ensurePrompt,
    tryNativePrompt: tryNativePrompt,
    handleClick: handleClick
  };
})(window);
