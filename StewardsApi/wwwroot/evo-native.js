/**
 * Shared native-app (Capacitor store build) helpers. Do not edit copies inside an app: edit evo-pwa-shell and run Sync-To-Apps.ps1.
 * - EvoNative.isNative(): true only inside the Capacitor app (never in a browser or a home-screen PWA).
 * - Sets html.native-app as soon as this file runs, for the app's CSS (status-bar padding, hidden Install prompts).
 * - EvoNative.onBackButton(step): Android Back. step() closes / goes back one thing and returns true, or returns false when
 *   there is nothing left (first screen), and then the app is sent to the background instead of quitting.
 * - EvoNative.backButtonStatusText(): ' - Back button: on' etc. for the Settings footer; '' outside the native app.
 * The App plugin (@capacitor/app) is asked for by name: the apps are plain JavaScript and never import it.
 */
(function (w) {
  var backStatus = '';

  function isNative() {
    try { return !!(w.Capacitor && w.Capacitor.isNativePlatform && w.Capacitor.isNativePlatform()); } catch (_) { return false; }
  }

  try { if (isNative()) document.documentElement.classList.add('native-app'); } catch (_) {}

  function appPlugin() {
    backStatus = 'no plugin';
    try {
      var Cap = w.Capacitor;
      if (!Cap) return null;
      var p = Cap.Plugins && Cap.Plugins.App;
      if (!p && typeof Cap.registerPlugin === 'function') p = Cap.registerPlugin('App');
      return p || null;
    } catch (e) {
      backStatus = 'error: ' + (e && e.message || e);
      return null;
    }
  }

  function onBackButton(step) {
    if (!isNative() || typeof step !== 'function') return;
    var CapApp = appPlugin();
    if (!CapApp || typeof CapApp.addListener !== 'function') return;
    var registered = CapApp.addListener('backButton', function () {
      try { if (step()) return; } catch (e) { console.warn('[EvoNative] back', e); }
      try { if (typeof CapApp.minimizeApp === 'function') CapApp.minimizeApp(); } catch (_) {}
    });
    // Say in Settings whether the native side accepted it (it rejects if the app was built without the plugin).
    Promise.resolve(registered)
      .then(function () { backStatus = 'on'; })
      .catch(function (e) { backStatus = 'not in this build (' + (e && e.message || e) + ')'; });
  }

  function backButtonStatusText() {
    return isNative() ? (' - Back button: ' + (backStatus || 'not started')) : '';
  }

  w.EvoNative = {
    isNative: isNative,
    onBackButton: onBackButton,
    backButtonStatusText: backButtonStatusText,
    get backButtonStatus() { return backStatus; }
  };
})(window);
