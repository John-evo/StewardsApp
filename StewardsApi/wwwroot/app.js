// ============================================================
// EvoWelfare: app for stewards, medics and yarding convenors.
// Built like the other Evo apps: shared sign-in (evo-auth.js) with session tokens, shared current event
// (/api/event/current, NZ date window, test event from tblApps), shared update code and service worker
// (evo-update.js, evo-sw.js), store-app helpers (evo-native.js), per-screen help (training/Stewards_Help.html).
// Screens: Stewards (All riders: search by back no / yard no / surname; Timetables: every timetable with day and ring
// filters, tap one for its riders and horses; Details: phones, after-hours contact, account holder if under 18, animals).
// Medics and yarding later.
// ============================================================

const APP_NAME = 'EvoWelfare';
// Bump on every deploy. MUST match wwwroot/version.json "build"/"version", the StewardsApp.html FALLBACK and BUILD,
// and the sw.js CACHE_NAME (tests/standard.test.js checks all of them).
const APP_VERSION = '2026-12-27-yardfix1';
// The page this app.js was loaded by (StewardsApp.html FALLBACK). evo-update.js reloads a stale page once.
const PAGE_VERSION = String(window.__EVO_PAGE_VERSION || window.STEWARDS_HTML_BUILD || '');

/**
 * EvoEvents convention: AutoIDs on every table are signed INT and may be negative
 * (e.g. RiderAutoID -1773162250). Only 0 means "not set". Never rewrite negatives.
 */
function entityId(n) {
  const v = Number(n);
  if (!Number.isFinite(v)) return 0;
  return Math.trunc(v);
}
function hasEntityId(n) { return entityId(n) !== 0; }
function hasRiderId(n) { return hasEntityId(n); }

const STORAGE_KEY = 'stewardsapp_session_v1';
const AUTH_STORAGE_KEY = 'stewards_auth_v1';
const OPERATOR_ID_KEY = 'stewards_operator_id_v1';
try {
  if (window.EvoAuth) {
    EvoAuth.init({
      authStorageKey: AUTH_STORAGE_KEY,
      operatorIdKey: OPERATOR_ID_KEY,
      // Own keys: every Evo app is on the same origin, and each app's token only passes its own audience check.
      tokenStorageKey: 'STEWARDS_APP_TOKEN',
      refreshTokenStorageKey: 'STEWARDS_APP_REFRESH'
    });
  }
} catch (e) { console.warn('[Stewards] EvoAuth init', e); }
const API_BASE_STORAGE = 'stewardsapp_api_base';

const API_BASE_URL = 'https://localhost:7154';
// The store app (Capacitor) loads its pages from the app bundle, so it always talks to the production API.
const NATIVE_API_BASE_URL = 'https://app.evoevents.co.nz/stewardsapp';

function isNativeApp() {
  try { return !!(window.EvoNative && EvoNative.isNative()); } catch (_) { return false; }
}

window.addEventListener('beforeinstallprompt', (e) => {
  e.preventDefault();
  window._pwaInstallPrompt = e;
  try {
    if (typeof deferredPrompt !== 'undefined' && deferredPrompt === null) deferredPrompt = e;
  } catch (_) {}
});

function getDefaultApiBase() {
  if (typeof window === 'undefined' || !window.location) return API_BASE_URL;
  if (isNativeApp()) return NATIVE_API_BASE_URL;
  const origin = window.location.origin;
  const pathname = window.location.pathname || '';
  const match = pathname.match(/^\/([^/]+)/);
  if (match && match[1] && !/\.html$/i.test(match[1])) return origin + '/' + match[1];
  return origin;
}

const state = {
  apiBase: (function () {
    try { if (!isNativeApp()) return localStorage.getItem(API_BASE_STORAGE) || getDefaultApiBase(); } catch (_) {}
    return getDefaultApiBase();
  })(),
  session: null,
  realEventNo: 0,
  isTestEvent: false,
  authorizedScreens: [],
  noEventMessage: '',
  notAssigned: false
};

let _currentLoginEventNo = 0;
let _currentLoginEventCode = '0000';
let _loginUserNames = {};
let _resetSelectedRiderAutoID = null;
let _magicPollerInterval = null;
let deferredPrompt = null;

// --------------- Signed-in person (durable, shared evo-auth.js) ---------------

function riderIdFromObject(obj) {
  if (!obj || typeof obj !== 'object') return 0;
  const keys = ['riderAutoID', 'RiderAutoID', 'riderAutoId', 'RiderAutoId'];
  for (let i = 0; i < keys.length; i++) {
    const n = entityId(obj[keys[i]]);
    if (hasRiderId(n)) return n;
  }
  return 0;
}
function riderIdFromAuthResponse(resp) { return riderIdFromObject(resp); }

function persistAuthenticatedRider(riderAutoID, extra) {
  const n = entityId(riderAutoID);
  if (!hasRiderId(n)) return;
  const payload = {
    riderAutoID: n,
    RiderAutoID: n,
    email: (extra && extra.email) || (state.session && state.session.email) || '',
    firstName: (extra && extra.firstName) || (state.session && state.session.firstName) || '',
    lastName: (extra && extra.lastName) || (state.session && state.session.lastName) || ''
  };
  if (window.EvoAuth) {
    EvoAuth.saveAuthenticatedRider(n, payload);
  } else {
    try { localStorage.setItem(OPERATOR_ID_KEY, String(n)); } catch (_) {}
    try { localStorage.setItem(AUTH_STORAGE_KEY, JSON.stringify(payload)); } catch (_) {}
  }
}

function getStoredAuthPayload() {
  try {
    const raw = localStorage.getItem(AUTH_STORAGE_KEY);
    const p = raw ? JSON.parse(raw) : null;
    return p && typeof p === 'object' ? p : null;
  } catch { return null; }
}

function getValidAuthenticatedRider() {
  if (window.EvoAuth) {
    const n = entityId(EvoAuth.getValidAuthenticatedRider());
    if (hasRiderId(n)) return n;
  }
  const fromAuth = riderIdFromObject(getStoredAuthPayload());
  if (hasRiderId(fromAuth)) return fromAuth;
  try {
    const n = entityId(localStorage.getItem(OPERATOR_ID_KEY));
    if (hasRiderId(n)) return n;
  } catch (_) {}
  return 0;
}

function clearAuthenticatedRider() {
  if (window.EvoAuth) { EvoAuth.clearAuthenticatedRider(); return; }
  try { localStorage.removeItem(AUTH_STORAGE_KEY); } catch (_) {}
  try { localStorage.removeItem(OPERATOR_ID_KEY); } catch (_) {}
}

function persistSessionBlob(session) {
  try {
    if (!session) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(session));
  } catch (e) { console.warn('[Stewards] session save failed', e); }
}

/** Signed-in person: session blob, then the durable sign-in keys. */
function getSessionRiderAutoID() {
  let n = riderIdFromObject(state.session);
  if (hasRiderId(n)) return n;
  n = getValidAuthenticatedRider();
  if (hasRiderId(n)) {
    const auth = getStoredAuthPayload() || {};
    state.session = Object.assign({ eventNo: 0, eventDesc: '' }, state.session || {}, {
      riderAutoID: n, RiderAutoID: n,
      email: (state.session && state.session.email) || auth.email || '',
      firstName: (state.session && state.session.firstName) || auth.firstName || '',
      lastName: (state.session && state.session.lastName) || auth.lastName || ''
    });
    persistSessionBlob(state.session);
    return n;
  }
  return 0;
}

function loadSession() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    state.session = raw ? JSON.parse(raw) : null;
  } catch { state.session = null; }
  getSessionRiderAutoID();
}

function saveSession(session) {
  if (session && typeof session === 'object') {
    const n = riderIdFromObject(session);
    if (hasRiderId(n)) { session.riderAutoID = n; session.RiderAutoID = n; }
  }
  state.session = session;
  if (session) {
    persistSessionBlob(session);
    persistAuthenticatedRider(riderIdFromObject(session), session);
  } else {
    persistSessionBlob(null);
    clearAuthenticatedRider();
    try { if (window.EvoAuth) { EvoAuth.clearApiToken(); EvoAuth.clearRefreshToken(); } } catch (_) {}
  }
  renderHome();
}

// --------------- API (Bearer session token; an expired token is refreshed once) ---------------

let _refreshInFlight = null;
function tryRefreshAccessToken() {
  if (_refreshInFlight) return _refreshInFlight;
  _refreshInFlight = (async () => {
    try {
      if (!window.EvoAuth) return false;
      const refreshToken = EvoAuth.getRefreshToken();
      if (!refreshToken) return false;
      const base = (state.apiBase || getDefaultApiBase()).replace(/\/$/, '');
      const res = await fetch(base + '/api/auth/refresh', {
        method: 'POST',
        cache: 'no-store',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refreshToken })
      });
      if (!res.ok) return false;
      const data = await res.json().catch(() => null);
      if (data && data.success && data.token) {
        EvoAuth.saveApiToken(data.token);
        if (data.refreshToken) EvoAuth.saveRefreshToken(data.refreshToken);
        return true;
      }
      return false;
    } catch (_) {
      return false;
    } finally {
      _refreshInFlight = null;
    }
  })();
  return _refreshInFlight;
}

async function apiFetch(path, options = {}) {
  const base = (state.apiBase || getDefaultApiBase()).replace(/\/$/, '');
  const url = path.startsWith('http') ? path : base + path;
  const buildHeaders = () => {
    const headers = Object.assign({ 'Content-Type': 'application/json' }, options.headers || {});
    try {
      const token = window.EvoAuth && EvoAuth.getApiToken();
      if (token) headers['Authorization'] = 'Bearer ' + token;
    } catch (_) {}
    return headers;
  };
  let res = await fetch(url, { cache: options.cache || 'no-store', ...options, headers: buildHeaders() });
  if (res.status === 401 && window.EvoAuth) {
    if (await tryRefreshAccessToken()) {
      res = await fetch(url, { cache: options.cache || 'no-store', ...options, headers: buildHeaders() });
    }
    if (res.status === 401) {
      // The refresh token has gone too (about 6 days unused): sign in again.
      try { EvoAuth.clearApiToken(); } catch (_) {}
      try { EvoAuth.clearRefreshToken(); } catch (_) {}
      try { if (typeof showLoginModal === 'function') showLoginModal(); } catch (_) {}
    }
  }
  const ct = res.headers.get('content-type') || '';
  if (ct.includes('application/json')) {
    const data = await res.json();
    if (!res.ok) {
      const err = new Error(data.message || data.error || res.statusText);
      err.status = res.status;
      err.data = data;
      throw err;
    }
    return data;
  }
  if (!res.ok) throw new Error(res.statusText || 'Request failed');
  return res;
}

function formatLocalLoggedOn(d) {
  const dt = d || new Date();
  const p = (n) => String(n).padStart(2, '0');
  return dt.getFullYear() + '-' + p(dt.getMonth() + 1) + '-' + p(dt.getDate())
    + ' ' + p(dt.getHours()) + ':' + p(dt.getMinutes()) + ':' + p(dt.getSeconds());
}

function getAppDeviceInfo() {
  let deviceName = ((navigator.platform || '') + ' ' + (navigator.userAgent || 'Unknown')).trim().substring(0, 80);
  return { appName: APP_NAME, deviceName, clientVersion: String(APP_VERSION).substring(0, 40), localLoggedOn: formatLocalLoggedOn() };
}

function escapeHtml(s) {
  return String(s == null ? '' : s)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function isNetworkOnline() {
  return typeof navigator === 'undefined' || navigator.onLine !== false;
}

// --------------- Current event (shared /api/event/current) ---------------

async function resolveEventAndLoad() {
  const rid = getSessionRiderAutoID();
  if (!hasRiderId(rid)) { showLoginModal(); return; }

  // Offline start: keep the event this phone last opened.
  const cachedEventNo = entityId(state.session && state.session.eventNo);
  const cachedEventDesc = (state.session && state.session.eventDesc) || '';
  if (!isNetworkOnline() && hasEntityId(cachedEventNo)) {
    state.noEventMessage = '';
    renderHome();
    return;
  }

  state.noEventMessage = 'Checking for a current event…';
  renderHome();

  try {
    // Who is asking comes from the session token, never from the URL.
    const eventRes = await apiFetch('/api/event/current');
    if (eventRes && eventRes.token && window.EvoAuth) {
      try { EvoAuth.saveApiToken(eventRes.token); } catch (_) {}
    }
    const chosen = entityId(eventRes.eventNo);
    state.realEventNo = entityId(eventRes.realEventNo ?? eventRes.eventNo);
    state.isTestEvent = !!eventRes.isTestEvent;
    state.authorizedScreens = Array.isArray(eventRes.authorizedScreens) ? eventRes.authorizedScreens : [];
    state.session.eventNo = chosen;
    if (chosen !== 0) {
      state.session.eventDesc = eventRes.desc || eventRes.eventDesc || ('Event ' + chosen);
      state.noEventMessage = '';
      state.notAssigned = false;
    } else {
      state.session.eventDesc = '';
      state.notAssigned = eventRes.testEventAllowed === false;
      state.noEventMessage = state.notAssigned
        ? 'You are not listed for an event yet. Once the secretary adds you as a steward, medic or yarding convenor, the event opens here.'
        : (eventRes.message || 'There is no current event for you.');
    }
    persistSessionBlob(state.session);
  } catch (e) {
    console.warn('[Stewards] event/current failed', e);
    if (hasEntityId(cachedEventNo) && !(e && e.status)) {
      // No answer from the server (no signal): carry on with the event this phone already had.
      state.session.eventNo = cachedEventNo;
      state.session.eventDesc = cachedEventDesc;
      state.noEventMessage = '';
    } else {
      state.noEventMessage = 'Could not check your event: ' + (e.message || e);
      state.session.eventNo = 0;
      state.session.eventDesc = '';
      persistSessionBlob(state.session);
    }
  }
  updateSettingsEventUI();
  renderHome();
}

// ----- Not listed yet: check again every 30 seconds (as the other Evo apps) -----
const NO_EVENT_POLL_MS = 30000;
let noEventTimer = null;
let noEventBusy = false;

function updateNoEventPoll() {
  const waiting = hasRiderId(getSessionRiderAutoID()) && !hasEntityId(state.session && state.session.eventNo);
  if (waiting && !noEventTimer) {
    noEventTimer = setInterval(() => { noEventTick(); }, NO_EVENT_POLL_MS);
  } else if (!waiting && noEventTimer) {
    clearInterval(noEventTimer);
    noEventTimer = null;
  }
}

async function noEventTick(force) {
  if (noEventBusy) return;
  if (!force) {
    try { if (document.visibilityState === 'hidden') return; } catch (_) {}
    if (!isNetworkOnline()) return;
  }
  if (!hasRiderId(getSessionRiderAutoID()) || hasEntityId(state.session && state.session.eventNo)) { updateNoEventPoll(); return; }
  noEventBusy = true;
  try { await resolveEventAndLoad(); }
  catch (e) { console.warn('[Stewards] no-event recheck failed', e); }
  finally { noEventBusy = false; updateNoEventPoll(); }
}
window.recheckNoEventNow = function () { return noEventTick(true); };

// --------------- Help (training/Stewards_Help.html: Part 1 normal operation, Part 2 exceptions, per screen) ---------------
// Opens as its own page (works in the store app and offline); its Back button returns to the screen it came from.
function openHelp(screen, section) {
  const key = screen || 'home';
  try {
    const back = new URL(location.href);
    back.searchParams.delete('_reset');
    back.searchParams.set('screen', key);
    sessionStorage.setItem('stewardsHelpReturn', back.href);
  } catch (_) {}
  let url = 'training/Stewards_Help.html?screen=' + encodeURIComponent(key) + '&fullpage=1';
  if (section) url += '&section=' + encodeURIComponent(section);
  location.href = url;
}
window.openHelp = openHelp;

/** Back from help: reopen the screen help was opened from (?screen=stewards). */
function restoreScreenAfterHelp() {
  try {
    const u = new URL(location.href);
    const sc = u.searchParams.get('screen');
    if (!sc) return;
    u.searchParams.delete('screen');
    history.replaceState(null, '', u.pathname + (u.search || '') + (u.hash || ''));
    if (sc === 'stewards' && hasEntityId(state.session && state.session.eventNo)) setTimeout(() => window.openStewards(), 200);
    if (sc === 'medic' && hasEntityId(state.session && state.session.eventNo) && mayUseMedic()) setTimeout(() => window.openMedic(), 200);
    if (sc === 'yarding' && hasEntityId(state.session && state.session.eventNo) && mayUseYarding()) setTimeout(() => window.openYarding(), 200);
    if ((sc === 'vet' || sc === 'vettt') && hasEntityId(state.session && state.session.eventNo) && mayUseVet()) setTimeout(() => window.openVet(), 200);
  } catch (_) {}
}

// --------------- Home + Stewards screen ---------------

function updateHeaderLivePill() {
  try {
    const pill = document.getElementById('sync-status');
    const lab = document.getElementById('sync-status-label');
    if (!pill) return;
    const on = isNetworkOnline();
    pill.classList.toggle('is-offline', !on);
    if (lab) lab.textContent = on ? 'LIVE' : 'OFFLINE';
  } catch (_) {}
}

function signedInName() {
  const s = state.session || {};
  return [s.firstName, s.lastName].filter(Boolean).join(' ') || s.email || ('#' + s.riderAutoID);
}

function renderHome() {
  const signedOut = document.getElementById('home-signed-out');
  const signedIn = document.getElementById('home-signed-in');
  const headerEvent = document.getElementById('header-event');
  try { updateHeaderLivePill(); } catch (_) {}

  if (!hasRiderId(getSessionRiderAutoID())) {
    if (signedOut) signedOut.classList.remove('hidden');
    if (signedIn) signedIn.classList.add('hidden');
    ['screen-stewards', 'screen-class', 'screen-rider', 'screen-medic', 'screen-medicrider', 'screen-yarding', 'screen-vet', 'screen-vettt'].forEach(id => { const el = document.getElementById(id); if (el) el.classList.add('hidden'); });
    if (headerEvent) headerEvent.textContent = 'Not signed in';
    try { updatePwaInstallUi(); } catch (_) {}
    updateNoEventPoll();
    return;
  }

  if (signedOut) signedOut.classList.add('hidden');
  if (signedIn && getStewardsScreen() === 'home') signedIn.classList.remove('hidden');

  const userEl = document.getElementById('home-user');
  if (userEl) userEl.textContent = signedInName();

  const ev = entityId(state.session.eventNo);
  const desc = state.session.eventDesc || '';
  const eventEl = document.getElementById('home-event');
  if (eventEl) eventEl.textContent = hasEntityId(ev) ? (desc || ('Event #' + ev)) : 'No current event';
  const meta = document.getElementById('home-event-meta');
  if (meta) meta.textContent = hasEntityId(ev) ? (state.isTestEvent ? 'Test event · practise here' : 'Event #' + ev) : '';
  if (headerEvent) {
    headerEvent.textContent = hasEntityId(ev)
      ? (desc ? (desc.length > 40 ? desc.slice(0, 38) + '…' : desc) : ('Event #' + ev))
      : 'Signed in · no current event';
  }

  const noEv = document.getElementById('home-no-event');
  if (noEv) {
    noEv.classList.toggle('hidden', hasEntityId(ev));
    noEv.textContent = hasEntityId(ev) ? '' : (state.noEventMessage || 'There is no current event for you.');
  }
  const recheck = document.getElementById('home-no-event-recheck');
  if (recheck) recheck.classList.toggle('hidden', hasEntityId(ev));
  updateNoEventPoll();

  // Role buttons: Stewards, Medic, Yarding (each its own tblAppScreens screen).
  const roles = document.getElementById('home-role-buttons');
  if (roles) roles.classList.toggle('hidden', !hasEntityId(ev));
  const stBtn = document.getElementById('home-stewards-btn');
  if (stBtn) stBtn.classList.toggle('hidden', !mayUseStewards());
  const medBtn = document.getElementById('home-medic-btn');
  if (medBtn) medBtn.classList.toggle('hidden', !mayUseMedic());
  const vetBtn = document.getElementById('home-vet-btn');
  if (vetBtn) vetBtn.classList.toggle('hidden', !mayUseVet());
  const yardBtn = document.getElementById('home-yarding-btn');
  if (yardBtn) yardBtn.classList.toggle('hidden', !mayUseYarding());
  renderOutboxNotes();
  try { updatePwaInstallUi(); } catch (_) {}
}

function showScreen(name) {
  const home = document.getElementById('home-signed-in');
  const st = document.getElementById('screen-stewards');
  const rd = document.getElementById('screen-rider');
  const cl = document.getElementById('screen-class');
  if (home) home.classList.toggle('hidden', name !== 'home');
  if (st) st.classList.toggle('hidden', name !== 'stewards');
  if (cl) cl.classList.toggle('hidden', name !== 'class');
  if (rd) rd.classList.toggle('hidden', name !== 'rider');
  const md = document.getElementById('screen-medic');
  const mr = document.getElementById('screen-medicrider');
  if (md) md.classList.toggle('hidden', name !== 'medic');
  if (mr) mr.classList.toggle('hidden', name !== 'medicrider');
  const yd = document.getElementById('screen-yarding');
  if (yd) yd.classList.toggle('hidden', name !== 'yarding');
  const vt = document.getElementById('screen-vet');
  if (vt) vt.classList.toggle('hidden', name !== 'vet');
  const vtt = document.getElementById('screen-vettt');
  if (vtt) vtt.classList.toggle('hidden', name !== 'vettt');
  try { window.scrollTo(0, 0); } catch (_) {}
}

// --------------- Stewards: riders at the event ---------------
// GET /api/stewards/riders?eventNo= : every rider with an unscratched entry, alphabetical (surname, first name), with back
// numbers, horses, classes and yard numbers. Kept on the phone per event, so the list still shows with no signal.

const RIDERS_CACHE_KEY = 'stewards_riders_v1_';
const stewards = { eventNo: 0, riders: [], loadedAt: '', loading: false, error: '', mode: 'surname', query: '', fromCache: false };

function ridersCacheKey(eventNo) { return RIDERS_CACHE_KEY + eventNo; }

function loadCachedRiders(eventNo) {
  try {
    const raw = localStorage.getItem(ridersCacheKey(eventNo));
    const p = raw ? JSON.parse(raw) : null;
    if (p && Array.isArray(p.riders)) return p;
  } catch (_) {}
  return null;
}

function saveCachedRiders(eventNo, riders, loadedAt) {
  try {
    // One event at a time: drop other events' lists.
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.indexOf(RIDERS_CACHE_KEY) === 0 && k !== ridersCacheKey(eventNo)) localStorage.removeItem(k);
    }
    localStorage.setItem(ridersCacheKey(eventNo), JSON.stringify({ riders, loadedAt }));
  } catch (e) { console.warn('[Stewards] rider list not cached', e); }
}

function riderSurname(r) { return String((r && (r.LastName ?? r.lastName)) || '').trim(); }
function riderFirstName(r) { return String((r && (r.FirstName ?? r.firstName)) || '').trim(); }
function riderBackNos(r) { return ((r && (r.BackNos || r.backNos)) || []).map(Number).filter(n => n !== 0); }
function riderYardNos(r) { return ((r && (r.YardNos || r.yardNos)) || []).map(String); }
function riderEntries(r) { return (r && (r.Entries || r.entries)) || []; }
function riderDisplayName(r) {
  const s = riderSurname(r), f = riderFirstName(r);
  return s && f ? s + ', ' + f : (s || f || ('Rider #' + (r.RiderAutoID ?? r.riderAutoID)));
}

function compareRiders(a, b) {
  const c = riderSurname(a).localeCompare(riderSurname(b), 'en', { sensitivity: 'base' });
  if (c) return c;
  return riderFirstName(a).localeCompare(riderFirstName(b), 'en', { sensitivity: 'base' });
}

const normYard = (s) => String(s || '').replace(/\s+/g, '').toLowerCase();

/**
 * The search. Back No: that exact number. Yard No: yard numbers starting with what is typed (spaces and capitals ignored).
 * Surname: surnames starting with what is typed (capitals, spaces, hyphens and apostrophes ignored). Empty: everyone.
 */
function filterRiders(riders, mode, query) {
  const q = String(query || '').trim();
  const list = (riders || []).slice().sort(compareRiders);
  if (!q) return list;
  if (mode === 'backno') {
    const n = parseInt(q.replace(/\D/g, ''), 10);
    if (!Number.isFinite(n)) return [];
    return list.filter(r => riderBackNos(r).includes(n));
  }
  if (mode === 'yard') {
    const y = normYard(q);
    return list.filter(r => riderYardNos(r).some(v => normYard(v).startsWith(y)));
  }
  const norm = (s) => String(s || '').toLowerCase().replace(/[\s'’\-]/g, '');
  const s = norm(q);
  return list.filter(r => norm(riderSurname(r)).startsWith(s));
}

const SEARCH_MODES = {
  surname: { label: 'Surname', placeholder: 'Type a surname', inputmode: 'text' },
  backno: { label: 'Back No', placeholder: 'Type a back number', inputmode: 'numeric' },
  yard: { label: 'Yard No', placeholder: 'Type a yard number', inputmode: 'text' }
};

window.setStewardsSearchMode = function (mode) {
  if (!SEARCH_MODES[mode]) mode = 'surname';
  stewards.mode = mode;
  stewards.query = '';
  const input = document.getElementById('stewards-search');
  if (input) {
    input.value = '';
    input.placeholder = SEARCH_MODES[mode].placeholder;
    input.setAttribute('inputmode', SEARCH_MODES[mode].inputmode);
  }
  document.querySelectorAll('[data-search-mode]').forEach(b => {
    const on = b.getAttribute('data-search-mode') === mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  renderRiderList();
  try { if (input && !window._stewardsNoFocus) input.focus(); } catch (_) {}
};

window.onStewardsSearchInput = function () {
  const input = document.getElementById('stewards-search');
  stewards.query = input ? input.value : '';
  renderRiderList();
};

window.clearStewardsSearch = function () {
  const input = document.getElementById('stewards-search');
  if (input) input.value = '';
  stewards.query = '';
  renderRiderList();
};

function formatLoadedAt(iso) {
  if (!iso) return '';
  try {
    const d = new Date(iso);
    if (isNaN(d.getTime())) return '';
    return d.toLocaleTimeString('en-NZ', { hour: 'numeric', minute: '2-digit' });
  } catch (_) { return ''; }
}

/**
 * Each horse on its own line with ITS back numbers and yards (John, 27 Dec 2026: a yard showed against every horse of the
 * rider when the yards sat in one row above the horse names). A horse with two yards shows both. Back numbers of entries
 * without a horse, and yards booked on the rider with no horse, stay in the top row (returned as riderBacks / riderYards).
 */
function riderHorseLines(r) {
  const horses = new Map();
  const horseYards = new Set();
  const riderBacks = [];
  riderEntries(r).forEach(e => {
    const hid = entityId(e.HorseAutoID ?? e.horseAutoID);
    const back = Number(e.BackNo ?? e.backNo) || 0;
    const ys = (e.YardNos || e.yardNos || []).map(String);
    if (!hid) { if (back && !riderBacks.includes(back)) riderBacks.push(back); return; }
    if (!horses.has(hid)) horses.set(hid, { name: String(e.HorseName ?? e.horseName ?? '').trim(), backs: [], yards: [] });
    const h = horses.get(hid);
    if (back && !h.backs.includes(back)) h.backs.push(back);
    ys.forEach(y => { horseYards.add(normYard(y)); if (!h.yards.some(v => normYard(v) === normYard(y))) h.yards.push(y); });
  });
  const riderYards = riderYardNos(r).filter(y => !horseYards.has(normYard(y)));
  const lines = Array.from(horses.values()).map(h =>
    '<div class="horse-line flex flex-wrap items-center gap-1 mt-1 text-[12px] text-[#4A4943]">'
    + '<span class="truncate max-w-[60%]">' + escapeHtml(h.name || 'Horse') + '</span>'
    + h.backs.sort((a, b) => a - b).map(b => '<span class="chip chip-back">#' + b + '</span>').join('')
    + h.yards.map(y => '<span class="chip chip-yard">Yard ' + escapeHtml(y) + '</span>').join('')
    + '</div>').join('');
  return { lines, riderBacks: riderBacks.sort((a, b) => a - b), riderYards };
}

function renderRiderList() {
  const listEl = document.getElementById('stewards-rider-list');
  const countEl = document.getElementById('stewards-count');
  const statusEl = document.getElementById('stewards-status');
  if (!listEl) return;

  if (statusEl) {
    let msg = '';
    if (stewards.loading && !stewards.riders.length) msg = 'Loading riders…';
    else if (stewards.error) msg = stewards.error;
    statusEl.textContent = msg;
    statusEl.classList.toggle('hidden', !msg);
  }

  const shown = filterRiders(stewards.riders, stewards.mode, stewards.query);
  if (countEl) {
    const total = stewards.riders.length;
    const when = formatLoadedAt(stewards.loadedAt);
    countEl.textContent = (stewards.query.trim() ? shown.length + ' of ' + total : total) + ' rider' + (total === 1 ? '' : 's')
      + (when ? ' · updated ' + when + (stewards.fromCache ? ' (saved on phone)' : '') : '');
  }

  if (!shown.length) {
    listEl.innerHTML = stewards.loading || !stewards.loadedAt && !stewards.riders.length ? '' :
      '<div class="card p-4 text-sm text-[#6B6A65]">' + (stewards.query.trim()
        ? 'No rider matches ' + escapeHtml(SEARCH_MODES[stewards.mode].label) + ' "' + escapeHtml(stewards.query.trim()) + '".'
        : 'No riders are entered for this event yet.') + '</div>';
    return;
  }

  listEl.innerHTML = shown.map(r => {
    const id = entityId(r.RiderAutoID ?? r.riderAutoID);
    const hl = riderHorseLines(r);
    return '<div class="card rider-row p-3 flex items-center gap-3" data-rider="' + id + '">'
      + '<div class="flex-1 min-w-0">'
      + '<div class="font-semibold text-[15px] text-[#1C1B18] truncate">' + escapeHtml(riderDisplayName(r)) + '</div>'
      + '<div class="flex flex-wrap gap-1 mt-1">'
      + medPill(id)
      + noteChip(id)
      + hl.riderBacks.map(b => '<span class="chip chip-back">#' + b + '</span>').join('')
      + hl.riderYards.map(y => '<span class="chip chip-yard">Yard ' + escapeHtml(y) + '</span>').join('')
      + '</div>'
      + hl.lines
      + '</div>'
      + '<button type="button" class="details-btn" onclick="openRiderDetails(' + id + ')">Details</button>'
      + '</div>';
  }).join('');
}

async function loadStewardsRiders(force) {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo)) return;
  if (stewards.eventNo !== eventNo) {
    stewards.eventNo = eventNo;
    stewards.riders = [];
    stewards.loadedAt = '';
    const cached = loadCachedRiders(eventNo);
    if (cached) { stewards.riders = cached.riders; stewards.loadedAt = cached.loadedAt || ''; stewards.fromCache = true; }
  }
  if (stewards.loading) return;
  stewards.loading = true;
  stewards.error = '';
  renderRiderList();
  try {
    const res = await apiFetch('/api/stewards/riders?eventNo=' + encodeURIComponent(eventNo));
    if (entityId(state.session && state.session.eventNo) !== eventNo) return;   // event changed meanwhile
    stewards.riders = Array.isArray(res && res.riders) ? res.riders : [];
    stewards.loadedAt = (res && res.loadedAt) || new Date().toISOString();
    stewards.fromCache = false;
    saveCachedRiders(eventNo, stewards.riders, stewards.loadedAt);
  } catch (e) {
    console.warn('[Stewards] riders load failed', e);
    if (e && e.status === 403) {
      stewards.error = (e.data && e.data.message) || 'You are not a steward on this event.';
      stewards.riders = [];
    } else {
      stewards.error = stewards.riders.length
        ? 'No signal: showing the list saved on this phone.'
        : 'Could not load the riders: ' + ((e && e.message) || e) + '. Tap Refresh to try again.';
    }
  } finally {
    stewards.loading = false;
    renderRiderList();
  }
}
window.refreshStewardsRiders = function () { return loadStewardsRiders(true); };

/** Home -> Stewards: the riders at the event. */
window.openStewards = function () {
  if (!hasEntityId(state.session && state.session.eventNo)) return;
  const label = document.getElementById('stewards-event-label');
  if (label) label.textContent = state.session.eventDesc || ('Event #' + state.session.eventNo);
  showScreen('stewards');
  window._stewardsNoFocus = true;
  try { window.setStewardsSearchMode(stewards.mode || 'surname'); } finally { window._stewardsNoFocus = false; }
  try {
    if (!window._fromPopState) history.pushState({ screen: 'stewards', ts: Date.now() }, '', screenHistoryUrl('stewards'));
  } catch (_) {}
  applyStewardsView();
  loadStewardsRiders();
  if (stewards.view === 'timetables') loadStewardsTimetables();
  renderOutboxNotes();
  flushOutbox();
  loadMedStatus();
  loadNoteCounts();
  startMedPoll();
};

window.closeStewards = function () {
  showScreen('home');
  renderHome();
};

/**
 * Rider details (John, 7 Dec 2026): phones, after-hours contact, the account holder when the rider is under 18, then each
 * animal with its back and yard numbers. GET /api/stewards/rider (stewards only). Contact details are personal, so they are
 * never saved on the phone: with no signal the screen says so and shows only what the lists already hold.
 */
const riderDetails = { riderAutoID: 0, loading: false, data: null, error: '', from: 'stewards' };

window.openRiderDetails = function (riderAutoID, from, fallback) {
  const id = entityId(riderAutoID);
  const isYard = from === 'yarding';
  const pool = isYard ? yarding.riders : stewards.riders;
  const r = pool.find(x => entityId(x.RiderAutoID ?? x.riderAutoID) === id) || fallback;
  if (!r) return;
  stewards.detailsFrom = isYard ? 'yarding' : from === 'class' ? 'class' : 'stewards';
  riderDetails.from = isYard ? 'yarding' : 'stewards';
  const backLabel = document.getElementById('rider-back-label');
  if (backLabel) backLabel.textContent = isYard ? 'Yarding' : stewards.detailsFrom === 'class' ? 'Class' : 'Riders';
  // Yarding: no falls, medic pills or steward notes (stewards only).
  ['rider-add-fall', 'rider-notes', 'rider-med'].forEach(eid => { const el = document.getElementById(eid); if (el) el.classList.toggle('hidden', isYard); });
  stewards.selectedRiderAutoID = id;
  const nameEl = document.getElementById('rider-name');
  if (nameEl) nameEl.textContent = [riderFirstName(r), riderSurname(r)].filter(Boolean).join(' ') || riderDisplayName(r);
  const sub = document.getElementById('rider-sub');
  if (sub) {
    const backs = riderBackNos(r).map(b => '#' + b);
    const yards = riderYardNos(r).map(y => 'Yard ' + y);
    sub.textContent = backs.concat(yards).join(' · ');
  }
  riderDetails.riderAutoID = id;
  riderDetails.data = null;
  riderDetails.error = '';
  renderRiderDetails();
  if (isYard) {
    riderNotes.riderAutoID = 0;
    const md = document.getElementById('rider-med');
    if (md) md.innerHTML = '';
  } else {
    renderRiderMed();
    openRiderNotesFor(id);
  }
  showScreen('rider');
  try {
    if (!window._fromPopState) history.pushState({ screen: 'rider', ts: Date.now() }, '', screenHistoryUrl('rider'));
  } catch (_) {}
  loadRiderDetails(id);
};

async function loadRiderDetails(id) {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo) || !id) return;
  riderDetails.loading = true;
  renderRiderDetails();
  try {
    const base = riderDetails.from === 'yarding' ? '/api/yarding/rider' : '/api/stewards/rider';
    const res = await apiFetch(base + '?eventNo=' + encodeURIComponent(eventNo) + '&riderAutoID=' + encodeURIComponent(id));
    if (riderDetails.riderAutoID !== id) return;   // another rider opened meanwhile
    riderDetails.data = (res && res.rider) || null;
  } catch (e) {
    if (riderDetails.riderAutoID !== id) return;
    console.warn('[Stewards] rider details failed', e);
    const status = Number(e && e.status) || 0;
    if (status === 403 || status === 404) {
      riderDetails.error = (e.data && e.data.message) || (status === 403
        ? (riderDetails.from === 'yarding' ? 'You are not the yarding coordinator on this event.' : 'You are not a steward on this event.')
        : 'This rider is not entered at this event.');
    } else if (status > 0) {
      // The server answered with an error: say so, rather than blaming the signal.
      riderDetails.error = 'Could not load the details' + (status ? ' (server error ' + status + ')' : '')
        + ((e && e.data && e.data.message) ? ': ' + e.data.message : '') + '. Tap ‹ back and Details again; if it keeps happening, tell the office.';
    } else {
      riderDetails.error = 'Could not reach the server (no signal?). Phone numbers and contacts need signal: tap Details again once you have signal.';
    }
  } finally {
    if (riderDetails.riderAutoID === id) {
      riderDetails.loading = false;
      renderRiderDetails();
    }
  }
}

const detField = (o, name) => o ? (o[name] ?? o[name.charAt(0).toLowerCase() + name.slice(1)]) : undefined;

function telHref(phone) {
  const digits = String(phone || '').replace(/[^\d+]/g, '');
  return digits.length >= 3 ? 'tel:' + digits : '';
}

/**
 * A phone line (John, 18 Dec 2026): the number itself is never shown, only Call (the phone's dialler) and, on rider Details,
 * Message (EvoEvents app notification if they have it, else a text; POST /api/stewards/message). msg = { to, holder } or null.
 * showNumber: the Medic rider sheet still shows the number (John's change was for steward Details).
 * Test event: numbers are blanked by the server, so Call is greyed; Message still works (it goes to the signed-in steward).
 */
function phoneRow(label, phone, hidden, msg, showNumber) {
  const p = String(phone || '').trim();
  const href = telHref(p);
  const call = p && href
    ? '<a class="call-btn" href="' + escapeHtml(href) + '" aria-label="Call ' + escapeHtml(label) + '">Call</a>'
    : (hidden ? '<span class="call-btn call-off" aria-disabled="true" title="Numbers are hidden on the test event">Call</span>' : '');
  const canMsg = msg && (p || hidden || msg.to !== 'afterhours');
  const message = canMsg
    ? '<button type="button" class="msg-btn" data-msg-to="' + escapeHtml(msg.to) + '" data-msg-holder="' + (Number(msg.holder) || 0) + '"'
      + ' data-msg-name="' + escapeHtml(String(msg.name || '')) + '" onclick="openMessageForm(this)">Message</button>'
    : '';
  const none = p && showNumber ? escapeHtml(p) : !p && !hidden ? '<span class="det-none">No number recorded</span>' : (hidden && !p ? '<span class="det-none">Hidden on the test event</span>' : '');
  return '<div class="det-row"><div class="det-label">' + escapeHtml(label) + '</div>'
    + '<div class="det-val">' + none + '</div>'
    + '<div class="det-btns">' + message + call + '</div>'
    + '</div>';
}

function contactBlock(c, hidden, msg, showNumber) {
  const name = String(detField(c, 'Name') || '').trim();
  return '<div class="det-row"><div class="det-label">Name</div><div class="det-val">'
    + (name ? escapeHtml(name) : '<span class="det-none">Not recorded</span>') + '</div></div>'
    + phoneRow('Cell', detField(c, 'Phone'), hidden, msg ? Object.assign({ name }, msg) : null, showNumber);
}

// ----- Message button (John, 18 Dec 2026) -----
// The server picks the channel: a notification in the EvoEvents app if the person has it with notifications on, otherwise a
// text. Saved in tblTextSent. Needs signal (nothing is queued: a message sent hours later would mislead).
const msgForm = { to: '', holder: 0, name: '', text: '', sending: false, result: null, error: '' };
const MSG_MAX = 300;

window.openMessageForm = function (btn) {
  const ds = (btn && btn.dataset) || {};
  Object.assign(msgForm, { to: ds.msgTo || 'rider', holder: Number(ds.msgHolder) || 0, name: ds.msgName || '', text: '', sending: false, result: null, error: '' });
  const who = msgForm.name || (msgForm.to === 'afterhours' ? 'after-hours contact' : msgForm.to === 'holder' ? 'account holder' : 'rider');
  const t = document.getElementById('msg-title');
  if (t) t.textContent = 'Message ' + who;
  renderMessageForm();
  const m = document.getElementById('msg-modal');
  if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
  setTimeout(() => { const ta = document.getElementById('msg-text'); if (ta) try { ta.focus(); } catch (_) {} }, 50);
};

window.closeMessageForm = function () {
  const m = document.getElementById('msg-modal');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
};

function renderMessageForm() {
  const body = document.getElementById('msg-body');
  if (!body) return;
  if (msgForm.result) {
    const r = msgForm.result;
    body.innerHTML = '<div id="msg-result" class="rounded-xl p-4 my-3 ' + (r.success ? 'bg-[#EEF5EF] text-[#146C4E]' : 'bg-[#FDECEC] text-[#B42318]') + ' font-semibold text-[15px]">'
      + (r.success ? '✓ ' : '') + escapeHtml(r.message || (r.success ? 'Sent.' : 'Not sent.')) + '</div>'
      + '<button type="button" class="call-btn w-full" style="display:block;text-align:center" onclick="closeMessageForm()">OK</button>';
    return;
  }
  const left = MSG_MAX - msgForm.text.length;
  body.innerHTML = '<div class="text-[12px] text-[#6B6A65] mb-2">Goes as a notification if they have the EvoEvents app with notifications on, otherwise as a text. Saved with the event\'s texts.</div>'
    + '<textarea id="msg-text" rows="4" maxlength="' + MSG_MAX + '" class="w-full border rounded-xl p-3 text-[15px]" placeholder="Type the message"'
    + (msgForm.sending ? ' disabled' : '') + ' oninput="msgTextInput(this)">' + escapeHtml(msgForm.text) + '</textarea>'
    + '<div class="flex justify-between items-center mt-1 mb-3"><span id="msg-left" class="text-[11px] text-[#6B6A65]">' + left + ' left</span>'
    + (msgForm.error ? '<span id="msg-error" class="text-[12px] text-[#B42318] font-semibold">' + escapeHtml(msgForm.error) + '</span>' : '') + '</div>'
    + '<div class="flex gap-2"><button type="button" class="opt-btn flex-1" onclick="closeMessageForm()">Cancel</button>'
    + '<button type="button" id="msg-send" class="call-btn flex-1" ' + (msgForm.sending ? 'disabled' : '') + ' onclick="sendMessageForm()">'
    + (msgForm.sending ? 'Sending…' : 'Send') + '</button></div>';
}

window.msgTextInput = function (ta) {
  msgForm.text = String(ta.value || '').slice(0, MSG_MAX);
  const l = document.getElementById('msg-left');
  if (l) l.textContent = (MSG_MAX - msgForm.text.length) + ' left';
};

window.sendMessageForm = async function () {
  if (msgForm.sending) return;
  const text = msgForm.text.trim();
  if (!text) { msgForm.error = 'Type a message first.'; renderMessageForm(); return; }
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo) || !riderDetails.riderAutoID) return;
  if (!isNetworkOnline()) { msgForm.error = 'No signal: the message was not sent. Try again once you have signal, or call.'; renderMessageForm(); return; }
  msgForm.sending = true; msgForm.error = '';
  renderMessageForm();
  try {
    const res = await apiFetch('/api/stewards/message', { method: 'POST', body: JSON.stringify({
      EventNo: eventNo, RiderAutoID: riderDetails.riderAutoID, To: msgForm.to, HolderAutoID: msgForm.holder, Text: text,
      From: riderDetails.from === 'yarding' ? 'yarding' : 'stewards' }) });
    msgForm.result = { success: !!(res && res.success), message: res && res.message, via: res && res.via };
  } catch (e) {
    const status = Number(e && e.status) || 0;
    if (status > 0) msgForm.result = { success: false, message: (e.data && e.data.message) || ('Not sent (server error ' + status + ').') };
    else msgForm.error = 'Could not reach the server (no signal?). The message was not sent.';
  } finally {
    msgForm.sending = false;
    renderMessageForm();
  }
};

function renderRiderDetails() {
  const statusEl = document.getElementById('rider-details-status');
  const body = document.getElementById('rider-details-body');
  const ageEl = document.getElementById('rider-age');
  const d = riderDetails.data;
  if (statusEl) {
    const msg = riderDetails.loading && !d ? 'Loading details…' : riderDetails.error;
    statusEl.textContent = msg || '';
    statusEl.classList.toggle('hidden', !msg);
  }
  if (ageEl) {
    let t = '';
    if (d) {
      const age = detField(d, 'Age');
      t = detField(d, 'AgeKnown') && age != null ? 'Age ' + age + (detField(d, 'Under18') ? ' · under 18' : '') : 'Age not recorded';
    }
    ageEl.textContent = t;
    ageEl.classList.toggle('hidden', !t);
  }
  if (!body) return;
  if (!d) { body.innerHTML = ''; return; }
  const hidden = !!detField(d, 'PhonesHidden');
  const html = [];
  html.push('<div class="card p-4" id="rider-phones"><div class="det-h">Rider phone</div>'
    + phoneRow('Mobile', detField(d, 'PhoneMobile'), hidden, { to: 'rider', name: [detField(d, 'FirstName'), detField(d, 'LastName')].filter(Boolean).join(' ') })
    + (String(detField(d, 'PhoneHome') || '').trim() ? phoneRow('Home', detField(d, 'PhoneHome'), hidden) : '')
    + '</div>');
  const ah = detField(d, 'AfterHours');
  html.push('<div class="card p-4" id="rider-afterhours"><div class="det-h">After-hours contact</div>'
    + (ah ? contactBlock(ah, hidden, { to: 'afterhours' }) : '<div class="det-none">None given for this event</div>') + '</div>');
  if (detField(d, 'Under18')) {
    const holders = detField(d, 'AccountHolders') || [];
    html.push('<div class="card p-4" id="rider-accountholder"><div class="det-h">Account holder <span class="chip chip-u18 ml-1">Rider under 18</span></div>'
      + (holders.length ? holders.map(h => contactBlock(h, hidden, { to: 'holder', holder: entityId(detField(h, 'RiderAutoID')) })).join('<div class="h-2"></div>')
        : '<div class="det-none">No separate account holder (the rider entered themselves)</div>')
      + '</div>');
  }
  const animals = detField(d, 'Animals') || [];
  const riderYards = (detField(d, 'RiderYardNos') || []).map(String);
  const isYard = riderDetails.from === 'yarding';
  html.push('<div class="card p-4" id="rider-animals"><div class="det-h">' + (isYard ? 'Yarded horses' : 'Animals') + '</div>'
    + (animals.length ? animals.map(a => {
      const backs = (detField(a, 'BackNos') || []).map(Number).filter(Boolean);
      const yards = (detField(a, 'YardNos') || []).map(String);
      return '<div class="det-row" data-horse="' + entityId(detField(a, 'HorseAutoID')) + '"><div class="det-val">'
        + escapeHtml(String(detField(a, 'HorseName') || '') || ('Horse #' + detField(a, 'HorseAutoID')))
        + '<div class="flex flex-wrap gap-1 mt-1">'
        + backs.map(b => '<span class="chip chip-back">#' + b + '</span>').join('')
        + (yards.length ? yards.map(y => '<span class="chip chip-yard">Yard ' + escapeHtml(y) + '</span>').join('') : '<span class="det-none">No yard</span>')
        + '</div></div></div>';
    }).join('') : '<div class="det-none">' + (isYard ? 'No horse in the yarding.' : 'No animals: this rider is only in classes without horses.') + '</div>')
    + (riderYards.length ? '<div class="det-row"><div class="det-label">Rider yard</div><div class="det-val">'
      + riderYards.map(y => '<span class="chip chip-yard">Yard ' + escapeHtml(y) + '</span>').join(' ') + '</div></div>' : '')
    + '</div>');
  if (hidden) html.push('<div class="text-[11px] text-[#6B6A65] px-1">Phone numbers are hidden on the test event.</div>');
  body.innerHTML = html.join('');
}

window.closeRiderDetails = function () {
  stopVoiceIfRunning();
  if (stewards.detailsFrom === 'yarding') {
    showScreen('yarding');
    renderYarding();
    return;
  }
  if (stewards.detailsFrom === 'class' && ttState.selectedId) {
    stewards.detailsFrom = 'stewards';
    showScreen('class');
    renderClassScreen();
    return;
  }
  showScreen('stewards');
  renderRiderList();
};


// --------------- Yarding coordinator (John, 18 Dec 2026) ---------------
// GET /api/yarding?eventNo= : riders with a horse in the yarding (the Stewards list cut down to yarded horses) and every yard
// at the event (tblYards) in yard-number order. Search by surname / back no / yard no as on the Stewards screen; it filters
// both views. Details shows only the yarded horses, with Call + Message. Kept on the phone per event like the rider list.

const YARDING_CACHE_KEY = 'stewards_yarding_v1_';
const yarding = { eventNo: 0, riders: [], yards: [], loadedAt: '', loading: false, error: '', mode: 'surname', query: '', view: 'riders', fromCache: false };

function yardingCacheKey(eventNo) { return YARDING_CACHE_KEY + eventNo; }

function loadCachedYarding(eventNo) {
  try {
    const raw = localStorage.getItem(yardingCacheKey(eventNo));
    const p = raw ? JSON.parse(raw) : null;
    if (p && Array.isArray(p.riders)) return p;
  } catch (_) {}
  return null;
}

function saveCachedYarding(eventNo, riders, yards, loadedAt) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.indexOf(YARDING_CACHE_KEY) === 0 && k !== yardingCacheKey(eventNo)) localStorage.removeItem(k);
    }
    localStorage.setItem(yardingCacheKey(eventNo), JSON.stringify({ riders, yards, loadedAt }));
  } catch (e) { console.warn('[Yarding] list not cached', e); }
}

const yField = (o, name) => o ? (o[name] ?? o[name.charAt(0).toLowerCase() + name.slice(1)]) : undefined;
function yardNo(y) { return String(yField(y, 'YardNo') || '').trim(); }
function yardRiders(y) { return yField(y, 'Riders') || []; }
function yardBackNos(y) { return (yField(y, 'BackNos') || []).map(Number).filter(n => n !== 0); }

/** Yards after the search: Yard No = yard numbers starting with what is typed; Back No = that number; Surname = a rider's surname. */
function filterYards(yards, mode, query) {
  const q = String(query || '').trim();
  const list = (yards || []).slice();
  if (!q) return list;
  if (mode === 'backno') {
    const n = parseInt(q.replace(/\D/g, ''), 10);
    if (!Number.isFinite(n)) return [];
    return list.filter(y => yardBackNos(y).includes(n));
  }
  if (mode === 'yard') {
    const v = normYard(q);
    return list.filter(y => normYard(yardNo(y)).startsWith(v));
  }
  const norm = (x) => String(x || '').toLowerCase().replace(/[\s'’\-]/g, '');
  const sq = norm(q);
  return list.filter(y => yardRiders(y).some(r => norm(riderSurname(r)).startsWith(sq)));
}

window.setYardingSearchMode = function (mode) {
  if (!SEARCH_MODES[mode]) mode = 'surname';
  yarding.mode = mode;
  yarding.query = '';
  const input = document.getElementById('yarding-search');
  if (input) {
    input.value = '';
    input.placeholder = SEARCH_MODES[mode].placeholder;
    input.setAttribute('inputmode', SEARCH_MODES[mode].inputmode);
  }
  document.querySelectorAll('[data-yarding-mode]').forEach(b => {
    const on = b.getAttribute('data-yarding-mode') === mode;
    b.classList.toggle('on', on);
    b.setAttribute('aria-pressed', on ? 'true' : 'false');
  });
  renderYarding();
  try { if (input && !window._yardingNoFocus) input.focus(); } catch (_) {}
};

window.onYardingSearchInput = function () {
  const input = document.getElementById('yarding-search');
  yarding.query = input ? input.value : '';
  renderYarding();
};

window.clearYardingSearch = function () {
  const input = document.getElementById('yarding-search');
  if (input) input.value = '';
  yarding.query = '';
  renderYarding();
};

window.setYardingView = function (view) {
  yarding.view = view === 'yards' ? 'yards' : 'riders';
  document.querySelectorAll('[data-yarding-view]').forEach(b => {
    const on = b.getAttribute('data-yarding-view') === yarding.view;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  renderYarding();
};

function yardingRiderRow(r) {
  const id = entityId(r.RiderAutoID ?? r.riderAutoID);
  // Yarding: only yarded horses, each with its own yards.
  return '<div class="card rider-row p-3 flex items-center gap-3" data-rider="' + id + '">'
    + '<div class="flex-1 min-w-0">'
    + '<div class="font-semibold text-[15px] text-[#1C1B18] truncate">' + escapeHtml(riderDisplayName(r)) + '</div>'
    + riderHorseLines(r).lines
    + '</div>'
    + '<button type="button" class="details-btn" onclick="openRiderDetails(' + id + ', \'yarding\')">Details</button>'
    + '</div>';
}

function yardRow(y) {
  const riders = yardRiders(y);
  const horse = String(yField(y, 'HorseName') || '').trim();
  const loc = String(yField(y, 'Location') || '').trim();
  const entered = !!yField(y, 'Entered');
  const inList = riders.map(r => entityId(r.RiderAutoID ?? r.riderAutoID))
    .filter(id => yarding.riders.some(x => entityId(x.RiderAutoID ?? x.riderAutoID) === id));
  const names = riders.map(r => [riderFirstName(r), riderSurname(r)].filter(Boolean).join(' ')).filter(Boolean);
  return '<div class="card yard-row p-3 flex items-center gap-3" data-yard="' + escapeHtml(yardNo(y)) + '">'
    + '<div class="yard-no">' + escapeHtml(yardNo(y)) + '</div>'
    + '<div class="flex-1 min-w-0">'
    + '<div class="font-semibold text-[15px] text-[#1C1B18] truncate">' + (horse ? escapeHtml(horse) : '<span class="text-[#6B6A65]">No horse recorded</span>') + '</div>'
    + '<div class="text-[12px] text-[#4A4943] truncate">' + (names.length ? escapeHtml(names.join(' · ')) : '<span class="text-[#6B6A65]">No rider</span>') + '</div>'
    + '<div class="flex flex-wrap gap-1 mt-1">'
    + yardBackNos(y).map(b => '<span class="chip chip-back">#' + b + '</span>').join('')
    + (loc ? '<span class="chip">' + escapeHtml(loc) + '</span>' : '')
    + (!entered && yField(y, 'HorseAutoID') ? '<span class="chip" style="background:#FDECEC;color:#B42318">No entry (scratched?)</span>' : '')
    + '</div></div>'
    + (inList.length ? '<button type="button" class="details-btn" onclick="openRiderDetails(' + inList[0] + ', \'yarding\')">Details</button>' : '')
    + '</div>';
}

function renderYarding() {
  const listEl = document.getElementById('yarding-list');
  const countEl = document.getElementById('yarding-count');
  const statusEl = document.getElementById('yarding-status');
  if (!listEl) return;
  const yardView = yarding.view === 'yards';
  if (statusEl) {
    let msg = '';
    if (yarding.loading && !yarding.riders.length && !yarding.yards.length) msg = 'Loading the yarding…';
    else if (yarding.error) msg = yarding.error;
    statusEl.textContent = msg;
    statusEl.classList.toggle('hidden', !msg);
  }
  const all = yardView ? yarding.yards : yarding.riders;
  const shown = yardView ? filterYards(yarding.yards, yarding.mode, yarding.query) : filterRiders(yarding.riders, yarding.mode, yarding.query);
  if (countEl) {
    const when = formatLoadedAt(yarding.loadedAt);
    const noun = yardView ? ' yard' + (all.length === 1 ? '' : 's') : ' rider' + (all.length === 1 ? '' : 's') + ' with yarded horses';
    countEl.textContent = (yarding.query.trim() ? shown.length + ' of ' + all.length : all.length) + noun
      + (when ? ' · updated ' + when + (yarding.fromCache ? ' (saved on phone)' : '') : '');
  }
  if (!shown.length) {
    listEl.innerHTML = yarding.loading || !yarding.loadedAt ? '' :
      '<div class="card p-4 text-sm text-[#6B6A65]">' + (yarding.query.trim()
        ? 'Nothing matches ' + escapeHtml(SEARCH_MODES[yarding.mode].label) + ' "' + escapeHtml(yarding.query.trim()) + '".'
        : 'No horses are in the yarding for this event yet.') + '</div>';
    return;
  }
  listEl.innerHTML = shown.map(yardView ? yardRow : yardingRiderRow).join('');
}

async function loadYarding() {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo)) return;
  if (yarding.eventNo !== eventNo) {
    Object.assign(yarding, { eventNo, riders: [], yards: [], loadedAt: '', fromCache: false });
    const cached = loadCachedYarding(eventNo);
    if (cached) Object.assign(yarding, { riders: cached.riders, yards: cached.yards || [], loadedAt: cached.loadedAt || '', fromCache: true });
  }
  if (yarding.loading) return;
  yarding.loading = true;
  yarding.error = '';
  renderYarding();
  try {
    const res = await apiFetch('/api/yarding?eventNo=' + encodeURIComponent(eventNo));
    if (entityId(state.session && state.session.eventNo) !== eventNo) return;
    yarding.riders = Array.isArray(res && res.riders) ? res.riders : [];
    yarding.yards = Array.isArray(res && res.yards) ? res.yards : [];
    yarding.loadedAt = (res && res.loadedAt) || new Date().toISOString();
    yarding.fromCache = false;
    saveCachedYarding(eventNo, yarding.riders, yarding.yards, yarding.loadedAt);
  } catch (e) {
    console.warn('[Yarding] load failed', e);
    if (e && e.status === 403) {
      yarding.error = (e.data && e.data.message) || 'You are not the yarding coordinator on this event.';
      yarding.riders = []; yarding.yards = [];
    } else {
      yarding.error = yarding.riders.length || yarding.yards.length
        ? 'No signal: showing the yarding saved on this phone.'
        : 'Could not load the yarding: ' + ((e && e.message) || e) + '. Tap Refresh to try again.';
    }
  } finally {
    yarding.loading = false;
    renderYarding();
  }
}
window.refreshYarding = function () { return loadYarding(); };

/** Home -> Yarding. */
window.openYarding = function () {
  if (!hasEntityId(state.session && state.session.eventNo)) return;
  const label = document.getElementById('yarding-event-label');
  if (label) label.textContent = state.session.eventDesc || ('Event #' + state.session.eventNo);
  showScreen('yarding');
  window._yardingNoFocus = true;
  try { window.setYardingSearchMode(yarding.mode || 'surname'); } finally { window._yardingNoFocus = false; }
  window.setYardingView(yarding.view || 'riders');
  try {
    if (!window._fromPopState) history.pushState({ screen: 'yarding', ts: Date.now() }, '', screenHistoryUrl('yarding'));
  } catch (_) {}
  loadYarding();
};

window.closeYarding = function () {
  showScreen('home');
  renderHome();
};

// --------------- Stewards: Timetables ---------------
// GET /api/stewards/timetables?eventNo= : every timetable at the event (all phases), ring order then day and start time,
// each with its unscratched entries (back no, rider, horse, yard nos). Entries with no horse (exhibition / rider-only
// classes) come with HorseAutoID 0. Kept on the phone per event like the rider list.

const TTS_CACHE_KEY = 'stewards_tts_v1_';
const VIEW_KEY = 'stewards_view_v1';
const TT_RING_KEY = 'stewards_tt_ring_v1';
const ttState = { eventNo: 0, timetables: [], loadedAt: '', loading: false, error: '', fromCache: false,
  dayFilter: null, dayFilterSet: false, ringFilter: null, selectedId: 0 };
try { stewards.view = localStorage.getItem(VIEW_KEY) === 'timetables' ? 'timetables' : 'riders'; } catch (_) { stewards.view = 'riders'; }
try { ttState.ringFilter = localStorage.getItem(TT_RING_KEY) || null; } catch (_) {}

function ttsCacheKey(eventNo) { return TTS_CACHE_KEY + eventNo; }

function loadCachedTimetables(eventNo) {
  try {
    const raw = localStorage.getItem(ttsCacheKey(eventNo));
    const p = raw ? JSON.parse(raw) : null;
    if (p && Array.isArray(p.timetables)) return p;
  } catch (_) {}
  return null;
}

function saveCachedTimetables(eventNo, timetables, loadedAt) {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.indexOf(TTS_CACHE_KEY) === 0 && k !== ttsCacheKey(eventNo)) localStorage.removeItem(k);
    }
    localStorage.setItem(ttsCacheKey(eventNo), JSON.stringify({ timetables, loadedAt }));
  } catch (e) { console.warn('[Stewards] timetables not cached', e); }
}

const ttField = (t, name) => t ? (t[name] ?? t[name.charAt(0).toLowerCase() + name.slice(1)]) : undefined;
function ttId(t) { return entityId(ttField(t, 'TimeTableID')); }
function ttRing(t) { return String(ttField(t, 'RingName') || '').trim() || 'No ring'; }
function ttEntries(t) { return ttField(t, 'Entries') || []; }
/** Days this timetable runs (Day1, plus Day2 when different), as yyyy-mm-dd. */
function ttDayKeys(t) {
  const keys = [];
  const d1 = String(ttField(t, 'Day1Key') || '').slice(0, 10);
  const d2 = String(ttField(t, 'Day2Key') || '').slice(0, 10);
  if (d1) keys.push(d1);
  if (d2 && d2 !== d1) keys.push(d2);
  return keys;
}

function formatDayKey(key, withDate) {
  if (!key) return '';
  try {
    const d = new Date(key + 'T12:00:00');
    if (isNaN(d.getTime())) return key;
    const wd = d.toLocaleDateString('en-NZ', { weekday: 'short' });
    return withDate ? wd + ' ' + d.toLocaleDateString('en-NZ', { day: 'numeric', month: 'short' }) : wd;
  } catch (_) { return key; }
}

/** Today in New Zealand as yyyy-mm-dd (event days are NZ dates). */
function nzTodayKey() {
  try {
    const p = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
    if (/^\d{4}-\d{2}-\d{2}$/.test(p)) return p;
  } catch (_) {}
  const d = new Date();
  return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
}

function ttDistinctDays(tts) {
  const set = new Set();
  (tts || []).forEach(t => ttDayKeys(t).forEach(k => set.add(k)));
  return Array.from(set).sort();
}

function ttDistinctRings(tts, dayKey) {
  const map = new Map();
  (tts || []).filter(t => !dayKey || ttDayKeys(t).includes(dayKey)).forEach(t => {
    const name = ttRing(t);
    const order = Number(ttField(t, 'ArenaOrder') ?? 999);
    if (!map.has(name) || order < map.get(name)) map.set(name, order);
  });
  return Array.from(map.entries()).sort((a, b) => a[1] - b[1] || a[0].localeCompare(b[0])).map(e => e[0]);
}

/** Timetables after the day and ring filters, in ring order then day and start time (server order kept). */
function filterTimetables(tts, dayKey, ringName) {
  return (tts || []).filter(t => (!dayKey || ttDayKeys(t).includes(dayKey)) && (!ringName || ttRing(t) === ringName));
}

window.setStewardsView = function (view) {
  stewards.view = view === 'timetables' ? 'timetables' : 'riders';
  try { localStorage.setItem(VIEW_KEY, stewards.view); } catch (_) {}
  applyStewardsView();
  if (stewards.view === 'timetables') loadStewardsTimetables();
};

function applyStewardsView() {
  const tt = stewards.view === 'timetables';
  const rv = document.getElementById('stewards-riders-view');
  const tv = document.getElementById('stewards-tt-view');
  if (rv) rv.classList.toggle('hidden', tt);
  if (tv) tv.classList.toggle('hidden', !tt);
  document.querySelectorAll('[data-stewards-view]').forEach(b => {
    const on = b.getAttribute('data-stewards-view') === stewards.view;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  if (tt) renderTimetableList(); else renderRiderList();
}

window.setTtDayFilter = function (dayKey) {
  ttState.dayFilter = dayKey || null;
  ttState.dayFilterSet = true;
  renderTimetableList();
};

window.setTtRingFilter = function (ringName) {
  ttState.ringFilter = ringName || null;
  try {
    if (ttState.ringFilter) localStorage.setItem(TT_RING_KEY, ttState.ringFilter);
    else localStorage.removeItem(TT_RING_KEY);
  } catch (_) {}
  renderTimetableList();
};

function chipButton(label, on, onclick, title) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'ring-chip' + (on ? ' on' : '');
  b.textContent = label;
  if (title) b.title = title;
  b.onclick = onclick;
  return b;
}

function ttEntryCount(t) { return ttEntries(t).length; }

function ttWhenLine(t, withDay) {
  const days = ttDayKeys(t);
  const start = String(ttField(t, 'StartTime') || '').trim();
  const parts = [];
  if (withDay && days.length) parts.push(days.map(k => formatDayKey(k, true)).join(' & '));
  if (start) parts.push(start);
  return parts.join(' · ');
}

function renderTimetableList() {
  const listEl = document.getElementById('stewards-tt-list');
  if (!listEl) return;
  const tts = ttState.timetables || [];

  // Days: only when the event has 2+ days. First time in, pick today when the event runs today.
  const days = ttDistinctDays(tts);
  if (!ttState.dayFilterSet && days.length > 1) {
    const today = nzTodayKey();
    ttState.dayFilter = days.includes(today) ? today : null;
  }
  if (ttState.dayFilter && !days.includes(ttState.dayFilter)) ttState.dayFilter = null;
  const dayRow = document.getElementById('tt-day-row');
  const dayHost = document.getElementById('tt-day-chips');
  if (dayRow) dayRow.classList.toggle('hidden', days.length < 2);
  if (dayHost) {
    dayHost.innerHTML = '';
    const short = days.map(k => formatDayKey(k, false));
    const shortOk = short.every(Boolean) && new Set(short).size === short.length;
    days.forEach((k, i) => dayHost.appendChild(chipButton(shortOk ? short[i] : formatDayKey(k, true), ttState.dayFilter === k,
      () => window.setTtDayFilter(k), formatDayKey(k, true))));
  }
  const dayAll = document.getElementById('tt-day-all');
  if (dayAll) dayAll.classList.toggle('on', !ttState.dayFilter);

  // Rings on the chosen day. A remembered ring that is not on this day falls back to All Rings.
  const rings = ttDistinctRings(tts, ttState.dayFilter);
  const ring = ttState.ringFilter && rings.includes(ttState.ringFilter) ? ttState.ringFilter : null;
  const ringHost = document.getElementById('tt-ring-chips');
  if (ringHost) {
    ringHost.innerHTML = '';
    rings.forEach(r => ringHost.appendChild(chipButton(r, ring === r, () => window.setTtRingFilter(r))));
  }
  const ringAll = document.getElementById('tt-ring-all');
  if (ringAll) ringAll.classList.toggle('on', !ring);

  const statusEl = document.getElementById('tt-status');
  if (statusEl) {
    let msg = '';
    if (ttState.loading && !tts.length) msg = 'Loading timetables…';
    else if (ttState.error) msg = ttState.error;
    statusEl.textContent = msg;
    statusEl.classList.toggle('hidden', !msg);
  }

  const shown = filterTimetables(tts, ttState.dayFilter, ring);
  const countEl = document.getElementById('tt-count');
  if (countEl) {
    const when = formatLoadedAt(ttState.loadedAt);
    countEl.textContent = (shown.length === tts.length ? tts.length : shown.length + ' of ' + tts.length)
      + ' timetable' + (tts.length === 1 ? '' : 's')
      + (when ? ' · updated ' + when + (ttState.fromCache ? ' (saved on phone)' : '') : '');
  }

  if (!shown.length) {
    listEl.innerHTML = ttState.loading || !ttState.loadedAt && !tts.length ? '' :
      '<div class="card p-4 text-sm text-[#6B6A65]">' + (tts.length
        ? 'No timetables for this day and ring. Tap All Days or All Rings to see more.'
        : 'There are no timetables for this event yet.') + '</div>';
    return;
  }

  const multiDay = days.length > 1 && !ttState.dayFilter;
  let lastRing = null;
  const html = [];
  shown.forEach(t => {
    const r = ttRing(t);
    if (r !== lastRing) { lastRing = r; html.push('<div class="ring-hdr">' + escapeHtml(r) + '</div>'); }
    const phase = String(ttField(t, 'PhaseDesc') || '').trim();
    const riderOnly = !!ttField(t, 'RiderOnly');
    const n = ttEntryCount(t);
    html.push('<div class="card tt-row p-3 flex items-center gap-3" data-tt="' + ttId(t) + '" onclick="openTimetable(' + ttId(t) + ')">'
      + '<div class="flex-1 min-w-0">'
      + '<div class="font-semibold text-[14px] text-[#1C1B18] leading-snug">' + escapeHtml(String(ttField(t, 'ClassDesc') || '')) + '</div>'
      + '<div class="flex flex-wrap items-center gap-1 mt-1">'
      + (ttWhenLine(t, multiDay) ? '<span class="text-[12px] text-[#6B6A65] mr-1">' + escapeHtml(ttWhenLine(t, multiDay)) + '</span>' : '')
      + (phase ? '<span class="chip chip-phase">' + escapeHtml(phase) + '</span>' : '')
      + (riderOnly ? '<span class="chip chip-rideronly">No horses</span>' : '')
      + '</div></div>'
      + '<div class="text-right flex-shrink-0" title="Entries"><div class="font-bold text-[15px] text-[#1E3A5F] tabular-nums">' + n + '</div>'
      + '<div class="text-[10px] text-[#6B6A65]">' + (n === 1 ? 'entry' : 'entries') + '</div></div>'
      + '</div>');
  });
  listEl.innerHTML = html.join('');
}

async function loadStewardsTimetables(force) {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo)) return;
  if (ttState.eventNo !== eventNo) {
    ttState.eventNo = eventNo;
    ttState.timetables = [];
    ttState.loadedAt = '';
    ttState.dayFilterSet = false;
    const cached = loadCachedTimetables(eventNo);
    if (cached) { ttState.timetables = cached.timetables; ttState.loadedAt = cached.loadedAt || ''; ttState.fromCache = true; }
  }
  if (ttState.loading) return;
  ttState.loading = true;
  ttState.error = '';
  renderTimetableList();
  try {
    const res = await apiFetch('/api/stewards/timetables?eventNo=' + encodeURIComponent(eventNo));
    if (entityId(state.session && state.session.eventNo) !== eventNo) return;
    ttState.timetables = Array.isArray(res && res.timetables) ? res.timetables : [];
    ttState.loadedAt = (res && res.loadedAt) || new Date().toISOString();
    ttState.fromCache = false;
    saveCachedTimetables(eventNo, ttState.timetables, ttState.loadedAt);
  } catch (e) {
    console.warn('[Stewards] timetables load failed', e);
    if (e && e.status === 403) {
      ttState.error = (e.data && e.data.message) || 'You are not a steward on this event.';
      ttState.timetables = [];
    } else {
      ttState.error = ttState.timetables.length
        ? 'No signal: showing the timetables saved on this phone.'
        : 'Could not load the timetables: ' + ((e && e.message) || e) + '. Tap Refresh to try again.';
    }
  } finally {
    ttState.loading = false;
    renderTimetableList();
    if (getStewardsScreen() === 'class') renderClassScreen();
  }
}
window.refreshStewardsTimetables = function () { return loadStewardsTimetables(true); };

function entryRiderName(e) {
  const f = String(ttField(e, 'FirstName') || '').trim();
  const l = String(ttField(e, 'LastName') || '').trim();
  return [f, l].filter(Boolean).join(' ');
}

/** A class's entries by back number (none last), then surname and first name. */
function sortedClassEntries(t) {
  return ttEntries(t).slice().sort((a, b) => {
    const ba = Number(ttField(a, 'BackNo') || 0), bb = Number(ttField(b, 'BackNo') || 0);
    if ((ba === 0) !== (bb === 0)) return ba === 0 ? 1 : -1;
    if (ba !== bb) return ba - bb;
    const c = String(ttField(a, 'LastName') || '').localeCompare(String(ttField(b, 'LastName') || ''), 'en', { sensitivity: 'base' });
    return c || String(ttField(a, 'FirstName') || '').localeCompare(String(ttField(b, 'FirstName') || ''), 'en', { sensitivity: 'base' });
  });
}

function renderClassScreen() {
  const t = (ttState.timetables || []).find(x => ttId(x) === ttState.selectedId);
  const nameEl = document.getElementById('class-name');
  const subEl = document.getElementById('class-sub');
  const countEl = document.getElementById('class-count');
  const listEl = document.getElementById('class-entry-list');
  if (!t) {
    if (nameEl) nameEl.textContent = 'Timetable not found';
    if (listEl) listEl.innerHTML = '';
    return;
  }
  const riderOnly = !!ttField(t, 'RiderOnly');
  const entries = sortedClassEntries(t);
  if (nameEl) nameEl.textContent = String(ttField(t, 'ClassDesc') || '');
  if (subEl) {
    const phase = String(ttField(t, 'PhaseDesc') || '').trim();
    subEl.textContent = [ttRing(t), ttWhenLine(t, true), phase].filter(Boolean).join(' · ');
  }
  if (countEl) {
    countEl.textContent = entries.length + (riderOnly ? (entries.length === 1 ? ' rider' : ' riders') + ' · no horses in this class'
      : (entries.length === 1 ? ' entry' : ' entries'));
  }
  if (!listEl) return;
  if (!entries.length) {
    listEl.innerHTML = '<div class="card p-4 text-sm text-[#6B6A65]">No one is entered in this class.</div>';
    return;
  }
  listEl.innerHTML = entries.map((e, i) => {
    const bn = Number(ttField(e, 'BackNo') || 0);
    const horseId = entityId(ttField(e, 'HorseAutoID'));
    const horse = String(ttField(e, 'HorseName') || '').trim();
    const riderId = entityId(ttField(e, 'RiderAutoID'));
    const yards = (ttField(e, 'YardNos') || []).map(String);
    const name = entryRiderName(e) || (riderId ? 'Rider #' + riderId : 'No rider');
    const horseLine = horseId ? (horse || 'Horse #' + horseId) : (riderOnly ? '' : 'No horse');
    return '<div class="card p-3 flex items-center gap-3" data-entry="' + entityId(ttField(e, 'EntryID')) + '">'
      + '<div class="bn-badge">' + (bn ? bn : '–') + '</div>'
      + '<div class="flex-1 min-w-0">'
      + '<div class="font-semibold text-[15px] text-[#1C1B18] truncate">' + escapeHtml(name) + (riderId && medStatusOf(riderId) ? ' ' + medPill(riderId) : '') + (riderId && noteCount(riderId) ? ' ' + noteChip(riderId) : '') + '</div>'
      + (horseLine ? '<div class="text-[13px] ' + (horseId ? 'text-[#4A4943]' : 'text-[#6B6A65] italic') + ' truncate">' + escapeHtml(horseLine) + '</div>' : '')
      + (yards.length ? '<div class="flex flex-wrap gap-1 mt-1">' + yards.map(y => '<span class="chip chip-yard">Yard ' + escapeHtml(y) + '</span>').join('') + '</div>' : '')
      + '</div>'
      + (riderId ? '<button type="button" class="details-btn" onclick="openClassEntryDetails(' + i + ')">Details</button>' : '')
      + '</div>';
  }).join('');
}

window.openTimetable = function (timeTableID) {
  ttState.selectedId = entityId(timeTableID);
  showScreen('class');
  renderClassScreen();
  try {
    if (!window._fromPopState) history.pushState({ screen: 'class', ts: Date.now() }, '', screenHistoryUrl('class'));
  } catch (_) {}
};

window.closeTimetable = function () {
  ttState.selectedId = 0;
  showScreen('stewards');
  applyStewardsView();
};

/** Details from a class list: the same rider details screen, back goes to the class. */
window.openClassEntryDetails = function (index) {
  const t = (ttState.timetables || []).find(x => ttId(x) === ttState.selectedId);
  const e = t && sortedClassEntries(t)[index];
  if (!e) return;
  const riderId = entityId(ttField(e, 'RiderAutoID'));
  const bn = Number(ttField(e, 'BackNo') || 0);
  window.openRiderDetails(riderId, 'class', {
    RiderAutoID: riderId, FirstName: ttField(e, 'FirstName') || '', LastName: ttField(e, 'LastName') || '',
    BackNos: bn ? [bn] : [], YardNos: ttField(e, 'YardNos') || [], Entries: []
  });
};

// --------------- Rider falls + medic (John, 9 Dec 2026) ---------------
// Every fall needs a medic check. The medic has the final say and the apps only WARN (never block). Stewards add falls outside
// the competition rings; medics see every fall, record the result (comment is medic-only), and record falls nobody captured.
// Status pills come from GET /api/medical/status (labels only). The ESNZ blue card is never set by this app.

const MED_STATUS_KEY = 'stewards_medstatus_v1_';
const OUTBOX_KEY = 'stewards_outbox_v1';
const MED_POLL_MS = 60000;
const medState = { eventNo: 0, byRider: {}, loadedAt: '', loading: false, timer: null };
const medic = { eventNo: 0, falls: [], loadedAt: '', loading: false, error: '', view: 'needs', query: '' };
const MED_OUTCOMES = [
  { id: 1, label: 'Cleared to ride', cls: 'green' },
  { id: 2, label: 'Recheck', cls: 'red' },
  { id: 3, label: 'Stood down for event', cls: 'red' },
  { id: 4, label: 'Concussion (blue card, 21 days)', cls: 'red' },
  { id: 5, label: 'Referred to hospital / GP', cls: 'red' }
];
// "Recheck" (John, 18 Dec 2026; was "Stood down today"): not cleared until the recheck time, editable, default 2 hours,
// always before tomorrow. Once the time passes the rider shows amber "Recheck due" until the medic sees them again.
const MED_RECHECK = 2;
const RECHECK_HOURS = [2, 3, 4];

function hhmmToMin(t) {
  const m = /^(\d{1,2}):(\d{2})/.exec(String(t || ''));
  return m ? Number(m[1]) * 60 + Number(m[2]) : -1;
}
function minToHhmm(min) {
  return String(Math.floor(min / 60)).padStart(2, '0') + ':' + String(min % 60).padStart(2, '0');
}
/** Now + hours (NZ), cut to 23:59 so it is always before tomorrow. */
function recheckDefault(hours) {
  const now = hhmmToMin(nowHHMM());
  return minToHhmm(Math.min(now + Math.round((hours || 2) * 60), 23 * 60 + 59));
}
/** The time box and quick picks shown under Recheck. */
function recheckBlock(value, setFn) {
  const now = hhmmToMin(nowHHMM());
  const chips = RECHECK_HOURS.filter(h => now + h * 60 <= 23 * 60 + 59).map(h => {
    const t = recheckDefault(h);
    return '<button type="button" class="opt-btn' + (value === t ? ' on' : '') + '" onclick="' + setFn + '(\'' + t + '\')">' + h + ' h (' + t + ')</button>';
  });
  chips.push('<button type="button" class="opt-btn' + (value === '23:59' ? ' on' : '') + '" onclick="' + setFn + '(\'23:59\')">Before midnight</button>');
  return '<div class="recheck-box mt-2 mb-1" id="recheck-box"><div class="f-label" style="margin-top:0">Recheck at (today)</div>'
    + '<input id="recheck-time" type="time" class="f-input" value="' + escapeHtml(value || '') + '" oninput="' + setFn + '(this.value, true)" />'
    + '<div class="flex flex-wrap gap-2 mt-2">' + chips.join('') + '</div></div>';
}
/** Problem with the recheck time, or ''. */
function recheckProblem(value) {
  const t = hhmmToMin(value);
  if (t < 0) return 'Pick the recheck time.';
  if (t <= hhmmToMin(nowHHMM())) return 'Pick a recheck time later than now (today, before midnight).';
  return '';
}

const FALL_SEVERITIES = [
  { id: 1, label: 'Landed on feet' },
  { id: 2, label: 'Walked away' },
  { id: 3, label: 'Medic called' },
  { id: 4, label: 'Unknown' }
];
const FALL_PLACES = ['Warm-up', 'Yards', 'Truck park', 'Arena'];

function hasScreen(code) {
  const list = Array.isArray(state.authorizedScreens) ? state.authorizedScreens.map(s => String(s).toLowerCase()) : [];
  return list.includes(code);
}
/**
 * Stewards button: with the stewards screen, or when the server sends no screen list. On the test event the list holds only
 * the screens that have roles mapped (Medic did, Stewards did not, so the button vanished 9 Dec): the test event always
 * shows Stewards, as the server allows it there.
 */
function mayUseStewards() {
  const list = Array.isArray(state.authorizedScreens) ? state.authorizedScreens : [];
  return !list.length || hasScreen('stewards') || !!state.isTestEvent;
}
/** Medic button: with the medic screen. The test event shows every role's button, as the other Evo apps do (John, 9 Dec). */
function mayUseMedic() { return hasScreen('medic') || !!state.isTestEvent; }
/** Yarding button (John, 18 Dec 2026): with the yarding screen; the test event shows every role's button. */
function mayUseYarding() { return hasScreen('yarding') || !!state.isTestEvent; }

function newClientId(prefix) {
  try { if (window.crypto && crypto.randomUUID) return prefix + '-' + crypto.randomUUID(); } catch (_) {}
  return prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10);
}

function nowHHMM() {
  try {
    return new Intl.DateTimeFormat('en-GB', { timeZone: 'Pacific/Auckland', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date());
  } catch (_) {
    const d = new Date();
    return String(d.getHours()).padStart(2, '0') + ':' + String(d.getMinutes()).padStart(2, '0');
  }
}

// ----- Status pills -----

function medStatusOf(riderAutoID) {
  const id = entityId(riderAutoID);
  return id ? medState.byRider[id] || null : null;
}

function medPill(riderAutoID) {
  const s = medStatusOf(riderAutoID);
  if (!s) return '';
  const colour = String(detField(s, 'Colour') || '');
  const label = String(detField(s, 'Label') || '');
  const cls = colour === 'red' ? 'med-red' : colour === 'amber' ? 'med-amber' : colour === 'green' ? 'med-green' : '';
  if (!cls || !label) return '';
  let until = String(detField(s, 'UntilNz') || '');
  let text = label;
  if (colour === 'red' && until) {
    const d = until.slice(0, 10);
    if (d && d !== nzTodayKey()) text += ' to ' + formatDayKey(d, true);
  }
  return '<span class="med-pill ' + cls + '" data-med="' + escapeHtml(colour) + '">' + escapeHtml(text) + '</span>';
}

function applyMedStatuses(list) {
  const by = {};
  (list || []).forEach(s => { const id = entityId(detField(s, 'RiderAutoID')); if (id) by[id] = s; });
  medState.byRider = by;
}

function loadCachedMedStatus(eventNo) {
  try {
    const raw = localStorage.getItem(MED_STATUS_KEY + eventNo);
    return raw ? JSON.parse(raw) : null;
  } catch (_) { return null; }
}

async function loadMedStatus() {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo)) return;
  if (medState.eventNo !== eventNo) {
    medState.eventNo = eventNo;
    medState.byRider = {};
    const c = loadCachedMedStatus(eventNo);
    if (c) { applyMedStatuses(c.statuses); medState.loadedAt = c.loadedAt || ''; }
  }
  if (medState.loading || !isNetworkOnline()) return;
  medState.loading = true;
  try {
    const res = await apiFetch('/api/medical/status?eventNo=' + encodeURIComponent(eventNo));
    if (entityId(state.session && state.session.eventNo) !== eventNo) return;
    const list = Array.isArray(res && (res.statuses || res.Statuses)) ? (res.statuses || res.Statuses) : [];
    applyMedStatuses(list);
    medState.loadedAt = (res && res.loadedAt) || new Date().toISOString();
    try { localStorage.setItem(MED_STATUS_KEY + eventNo, JSON.stringify({ statuses: list, loadedAt: medState.loadedAt })); } catch (_) {}
  } catch (e) {
    console.warn('[Medic] status load failed', e);
  } finally {
    medState.loading = false;
    rerenderMedPills();
  }
}
window.loadMedStatus = loadMedStatus;

function rerenderMedPills() {
  const sc = getStewardsScreen();
  try {
    if (sc === 'stewards') { if (stewards.view === 'timetables') renderTimetableList(); else renderRiderList(); }
    else if (sc === 'class') renderClassScreen();
    else if (sc === 'rider') renderRiderMed();
    else if (sc === 'medic') renderMedic();
    else if (sc === 'medicrider') renderMedicRiderHeader();
  } catch (_) {}
}

function renderRiderMed() {
  const el = document.getElementById('rider-med');
  if (el) el.innerHTML = medPill(stewards.selectedRiderAutoID);
}

function startMedPoll() {
  if (medState.timer) return;
  medState.timer = setInterval(() => {
    if (document.visibilityState === 'hidden' || isHomeScreenActive()) return;
    loadMedStatus();
    if (getStewardsScreen() !== 'medic' && getStewardsScreen() !== 'medicrider') loadNoteCounts();
    if (getStewardsScreen() === 'medic') loadMedicFalls();
  }, MED_POLL_MS);
}

// ----- Outbox: falls and checks saved with no signal send themselves later -----

function readOutbox() {
  try { const a = JSON.parse(localStorage.getItem(OUTBOX_KEY) || '[]'); return Array.isArray(a) ? a : []; } catch (_) { return []; }
}
function writeOutbox(a) {
  try { localStorage.setItem(OUTBOX_KEY, JSON.stringify(a || [])); } catch (_) {}
  renderOutboxNotes();
}
function queueOutbox(item) {
  const a = readOutbox();
  a.push(Object.assign({ at: new Date().toISOString() }, item));
  writeOutbox(a);
}

function renderOutboxNotes() {
  const a = readOutbox();
  const eventNo = entityId(state.session && state.session.eventNo);
  const mine = a.filter(x => entityId(x.eventNo) === eventNo);
  const falls = mine.filter(x => x.kind === 'fall').length;
  const checks = mine.filter(x => x.kind === 'check' || x.kind === 'esnz').length;
  const notes = mine.filter(x => x.kind === 'note').length;
  const vets = mine.filter(x => x.kind === 'vet').length;
  const parts = [];
  if (vets) parts.push(vets + (vets === 1 ? ' vet record' : ' vet records'));
  if (notes) parts.push(notes + (notes === 1 ? ' note' : ' notes'));
  if (falls) parts.push(falls + (falls === 1 ? ' fall' : ' falls'));
  if (checks) parts.push(checks + (checks === 1 ? ' check' : ' checks'));
  const text = parts.length ? parts.join(' and ') + ' waiting to send (no signal). It sends by itself when signal is back.' : '';
  ['stewards-outbox', 'medic-outbox', 'vet-outbox'].forEach(id => {
    const el = document.getElementById(id);
    if (!el) return;
    el.textContent = text;
    el.classList.toggle('hidden', !text);
  });
}

let _outboxFlushing = false;
async function flushOutbox() {
  if (_outboxFlushing || !isNetworkOnline()) return 0;
  const a = readOutbox();
  if (!a.length) return 0;
  _outboxFlushing = true;
  let sent = 0;
  const keep = [];
  const failed = [];
  try {
    for (const item of a) {
      try {
        await apiFetch(item.path, { method: 'POST', body: JSON.stringify(item.body) });
        sent++;
      } catch (e) {
        const st = Number(e && e.status) || 0;
        if (st >= 400 && st < 500 && st !== 401 && st !== 408 && st !== 429) {
          failed.push((item.label || 'A saved item') + ': ' + ((e.data && e.data.message) || e.message || 'refused'));
        } else {
          keep.push(item);
        }
      }
    }
  } finally {
    // Items added while sending stay too.
    const now = readOutbox();
    const extra = now.slice(a.length);
    writeOutbox(keep.concat(extra));
    _outboxFlushing = false;
  }
  if (failed.length) { try { alert('Could not send:\n' + failed.join('\n')); } catch (_) {} }
  if (sent) {
    loadNoteCounts();
    if (getStewardsScreen() === 'rider' && riderNotes.riderAutoID) loadRiderNotes(riderNotes.riderAutoID);
    loadMedStatus();
    if (getStewardsScreen() === 'medic') loadMedicFalls();
    if (getStewardsScreen() === 'vet' || getStewardsScreen() === 'vettt') loadVet(false);
  }
  return sent;
}
window.flushOutbox = flushOutbox;

/** POST, or keep it in the outbox when there is no signal. Returns { ok, queued, res, error }. */
async function postOrQueue(kind, path, body, label) {
  const eventNo = entityId(body && body.EventNo);
  if (!isNetworkOnline()) {
    queueOutbox({ kind, path, body, label, eventNo });
    return { ok: true, queued: true };
  }
  try {
    const res = await apiFetch(path, { method: 'POST', body: JSON.stringify(body) });
    return { ok: true, res };
  } catch (e) {
    const st = Number(e && e.status) || 0;
    if (!st || st >= 500 || st === 408) {
      queueOutbox({ kind, path, body, label, eventNo });
      return { ok: true, queued: true };
    }
    return { ok: false, error: (e && e.data && e.data.message) || (e && e.message) || 'The server refused it.' };
  }
}

// ----- Medic screen -----

window.openMedic = function () {
  if (!hasEntityId(state.session && state.session.eventNo)) return;
  const label = document.getElementById('medic-event-label');
  if (label) label.textContent = state.session.eventDesc || ('Event #' + state.session.eventNo);
  showScreen('medic');
  try {
    if (!window._fromPopState) history.pushState({ screen: 'medic', ts: Date.now() }, '', screenHistoryUrl('medic'));
  } catch (_) {}
  window.setMedicView(medic.view || 'needs');
  updateMedicAlertsCard();
  renderOutboxNotes();
  flushOutbox();
  loadMedicFalls();
  loadMedStatus();
  if (!stewards.riders.length) loadStewardsRiders();
  startMedPoll();
};

window.closeMedic = function () {
  showScreen('home');
  renderHome();
};

window.setMedicView = function (view) {
  medic.view = ['needs', 'today', 'red', 'riders'].includes(view) ? view : 'needs';
  document.querySelectorAll('[data-medic-view]').forEach(b => {
    const on = b.getAttribute('data-medic-view') === medic.view;
    b.classList.toggle('on', on);
    b.setAttribute('aria-selected', on ? 'true' : 'false');
  });
  const search = document.getElementById('medic-search');
  if (search) search.classList.toggle('hidden', medic.view !== 'riders');
  renderMedic();
};

window.onMedicSearchInput = function () {
  const el = document.getElementById('medic-search');
  medic.query = el ? el.value : '';
  renderMedic();
};

window.refreshMedic = function () {
  flushOutbox();
  loadMedStatus();
  loadStewardsRiders(true);
  return loadMedicFalls();
};

async function loadMedicFalls() {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo)) return;
  if (medic.eventNo !== eventNo) { medic.eventNo = eventNo; medic.falls = []; medic.loadedAt = ''; }
  if (medic.loading) return;
  medic.loading = true;
  medic.error = '';
  renderMedic();
  try {
    const res = await apiFetch('/api/medic/falls?eventNo=' + encodeURIComponent(eventNo));
    if (entityId(state.session && state.session.eventNo) !== eventNo) return;
    medic.falls = Array.isArray(res && res.falls) ? res.falls : [];
    medic.loadedAt = (res && res.loadedAt) || new Date().toISOString();
    if (res && Array.isArray(res.statuses)) applyMedStatuses(res.statuses);
  } catch (e) {
    console.warn('[Medic] falls load failed', e);
    const st = Number(e && e.status) || 0;
    medic.error = st === 403 ? ((e.data && e.data.message) || 'You are not a medic on this event.')
      : st ? ((e.data && e.data.message) || 'The server could not read the falls.')
      : 'No signal: tap Refresh once you have signal.';
  } finally {
    medic.loading = false;
    renderMedic();
  }
}

function fallRiderName(f) {
  const n = String(detField(f, 'RiderName') || '').trim();
  if (n) return n;
  const c = String(detField(f, 'FallComment') || '');
  const m = c.match(/^Person:\s*([^.]+)/);
  return m ? m[1].trim() + ' (not entered)' : 'Unknown rider';
}

function fallCard(f) {
  const rid = entityId(detField(f, 'RiderAutoID'));
  const iid = entityId(detField(f, 'IncidentID'));
  const bn = Number(detField(f, 'BackNo') || 0);
  const checkOnly = !!detField(f, 'CheckOnly');
  const horse = String(detField(f, 'HorseName') || '').trim();
  const where = String(detField(f, 'Where') || '').trim();
  const sev = String(detField(f, 'SeverityLabel') || '').trim();
  const src = String(detField(f, 'Source') || '').trim();
  const by = String(detField(f, 'ReportedBy') || '').trim();
  const statusLabel = String(detField(f, 'MedicStatusLabel') || '').trim();
  const checkedAt = String(detField(f, 'CheckedAtNz') || '').trim();
  const day = String(detField(f, 'DateNz') || '');
  const time = String(detField(f, 'TimeNz') || '');
  const when = (day && day !== nzTodayKey() ? formatDayKey(day, true) + ' ' : '') + time;
  const head = checkOnly ? 'Medic check (no fall)' : (detField(f, 'HorseFell') ? 'Rider and horse fall' : 'Rider fall');
  const onclick = rid ? ' onclick="openMedicRider(' + rid + ',' + iid + ')"' : '';
  return '<div class="card p-3 ' + (rid ? 'fall-card' : '') + '" data-incident="' + iid + '"' + onclick + '>'
    + '<div class="flex items-start gap-3">'
    + '<div class="bn-badge">' + (bn ? bn : '–') + '</div>'
    + '<div class="flex-1 min-w-0">'
    + '<div class="font-semibold text-[15px] text-[#1C1B18] truncate">' + escapeHtml(fallRiderName(f)) + '</div>'
    + (horse ? '<div class="text-[13px] text-[#4A4943] truncate">' + escapeHtml(horse) + '</div>' : '')
    + '<div class="text-[12px] text-[#6B6A65] mt-0.5">' + escapeHtml([when, head, where, sev].filter(Boolean).join(' · ')) + '</div>'
    + (src || by ? '<div class="text-[11px] text-[#6B6A65]">' + escapeHtml('Recorded by ' + [src, by].filter(Boolean).join(', ')) + '</div>' : '')
    + '<div class="mt-1 flex flex-wrap gap-1 items-center">'
    + (statusLabel ? '<span class="text-[11px] font-semibold text-[#1E3A5F]">Checked ' + escapeHtml(checkedAt) + ': ' + escapeHtml(statusLabel) + '</span>' : (checkOnly ? '' : '<span class="med-pill med-amber">Not checked</span>'))
    + (rid ? ' ' + medPill(rid) : '')
    + '</div>'
    + '</div></div></div>';
}

function medicNeedsList() {
  return medic.falls.filter(f => {
    if (detField(f, 'CheckOnly')) return false;
    if (entityId(detField(f, 'MedicStatusID'))) return false;
    const rid = entityId(detField(f, 'RiderAutoID'));
    if (!rid) return false;
    const s = medStatusOf(rid);
    return !!s && String(detField(s, 'Colour')) === 'amber';
  });
}

function medicRecheckDueList() {
  return Object.values(medState.byRider).filter(s => String(detField(s, 'Code')) === 'recheck-due');
}

function medicRedList() {
  return Object.values(medState.byRider).filter(s => String(detField(s, 'Colour')) === 'red');
}

function riderNameById(id) {
  const r = stewards.riders.find(x => entityId(x.RiderAutoID ?? x.riderAutoID) === id);
  if (r) return { name: riderDisplayName(r), backs: riderBackNos(r) };
  const f = medic.falls.find(x => entityId(detField(x, 'RiderAutoID')) === id);
  if (f) return { name: fallRiderName(f), backs: Number(detField(f, 'BackNo') || 0) ? [Number(detField(f, 'BackNo'))] : [] };
  return { name: 'Rider #' + id, backs: [] };
}

function medicRiderRow(id, extra) {
  const info = riderNameById(id);
  return '<div class="card p-3 fall-card flex items-center gap-3" data-rider="' + id + '" onclick="openMedicRider(' + id + ',0)">'
    + '<div class="flex-1 min-w-0">'
    + '<div class="font-semibold text-[15px] text-[#1C1B18] truncate">' + escapeHtml(info.name) + '</div>'
    + '<div class="flex flex-wrap gap-1 mt-1 items-center">' + info.backs.map(b => '<span class="chip chip-back">#' + b + '</span>').join('')
    + ' ' + medPill(id) + '</div>'
    + (extra ? '<div class="text-[12px] text-[#6B6A65] mt-0.5">' + escapeHtml(extra) + '</div>' : '')
    + '</div></div>';
}

function renderMedic() {
  const listEl = document.getElementById('medic-list');
  const countEl = document.getElementById('medic-count');
  const statusEl = document.getElementById('medic-status');
  if (!listEl) return;
  if (statusEl) {
    const msg = medic.loading && !medic.falls.length ? 'Loading falls…' : medic.error;
    statusEl.textContent = msg || '';
    statusEl.classList.toggle('hidden', !msg);
  }
  const when = formatLoadedAt(medic.loadedAt);
  let html = '';
  let count = '';
  if (medic.view === 'needs') {
    const list = medicNeedsList();
    const due = medicRecheckDueList();
    count = list.length + (list.length === 1 ? ' fall needs' : ' falls need') + ' a check'
      + (due.length ? ' · ' + due.length + (due.length === 1 ? ' recheck' : ' rechecks') + ' due' : '');
    html = due.map(s => medicRiderRow(entityId(detField(s, 'RiderAutoID')), 'Recheck time has passed: see the rider again.')).join('')
      + (list.length ? list.map(fallCard).join('')
      : (medic.loadedAt && !due.length ? '<div class="card p-4 text-sm text-[#6B6A65]">No falls waiting for a check.</div>' : ''));
  } else if (medic.view === 'today') {
    const today = nzTodayKey();
    const list = medic.falls.filter(f => String(detField(f, 'DateNz') || '') === today);
    count = list.length + (list.length === 1 ? ' record today' : ' records today');
    html = list.length ? list.map(fallCard).join('')
      : (medic.loadedAt ? '<div class="card p-4 text-sm text-[#6B6A65]">No falls recorded today.</div>' : '');
  } else if (medic.view === 'red') {
    const list = medicRedList();
    count = list.length + (list.length === 1 ? ' rider not cleared' : ' riders not cleared');
    html = list.length ? list.map(s => medicRiderRow(entityId(detField(s, 'RiderAutoID')), '')).join('')
      : '<div class="card p-4 text-sm text-[#6B6A65]">Every rider who was checked is cleared.</div>';
  } else {
    const q = String(medic.query || '').trim();
    const mode = /^\d+$/.test(q) ? 'backno' : 'surname';
    const shown = filterRiders(stewards.riders, mode, q);
    count = (q ? shown.length + ' of ' : '') + stewards.riders.length + ' riders';
    html = shown.length ? shown.slice(0, 100).map(r => medicRiderRow(entityId(r.RiderAutoID ?? r.riderAutoID), '')).join('')
      : '<div class="card p-4 text-sm text-[#6B6A65]">' + (q ? 'No rider matches "' + escapeHtml(q) + '".' : (stewards.loading ? 'Loading riders…' : 'No riders loaded yet.')) + '</div>';
  }
  if (countEl) countEl.textContent = count + (when ? ' · updated ' + when : '');
  listEl.innerHTML = html;
}

// ----- Push: fall alerts for medics -----

function updateMedicAlertsCard() {
  const el = document.getElementById('medic-alerts');
  if (!el) return;
  let show = false;
  try {
    const supported = 'serviceWorker' in navigator && 'PushManager' in window && typeof Notification !== 'undefined';
    show = supported && !(getRiderPushPreferred() && Notification.permission === 'granted');
  } catch (_) { show = false; }
  el.classList.toggle('hidden', !show);
}

window.turnOnMedicAlerts = async function () {
  const ok = await subscribeToRiderPush({ quiet: false });
  updateMedicAlertsCard();
  if (ok) { try { alert('Fall alerts are on for this phone.'); } catch (_) {} }
};

// ----- Medic rider sheet -----

const medicRider = { riderAutoID: 0, incidentId: 0, loading: false, data: null, history: [], status: null, error: '',
  pickIncident: 0, outcome: 0, recheck: '', saving: false, msg: '', from: 'medic' };

window.openMedicRider = function (riderAutoID, incidentId) {
  const id = entityId(riderAutoID);
  if (!id) return;
  medicRider.riderAutoID = id;
  medicRider.incidentId = entityId(incidentId);
  medicRider.pickIncident = medicRider.incidentId;
  medicRider.outcome = 0;
  medicRider.recheck = '';
  medicRider.data = null;
  medicRider.history = [];
  medicRider.status = medStatusOf(id);
  medicRider.error = '';
  medicRider.msg = '';
  const info = riderNameById(id);
  const nameEl = document.getElementById('mr-name');
  if (nameEl) nameEl.textContent = info.name;
  const sub = document.getElementById('mr-sub');
  if (sub) sub.textContent = info.backs.map(b => '#' + b).join(' · ');
  showScreen('medicrider');
  try {
    if (!window._fromPopState) history.pushState({ screen: 'medicrider', ts: Date.now() }, '', screenHistoryUrl('medicrider'));
  } catch (_) {}
  renderMedicRider();
  loadMedicRider(id);
};

window.closeMedicRider = function () {
  showScreen('medic');
  renderMedic();
};

async function loadMedicRider(id) {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo)) return;
  medicRider.loading = true;
  renderMedicRider();
  try {
    const res = await apiFetch('/api/medic/rider?eventNo=' + encodeURIComponent(eventNo) + '&riderAutoID=' + encodeURIComponent(id));
    if (medicRider.riderAutoID !== id) return;
    medicRider.data = (res && res.rider) || null;
    medicRider.history = Array.isArray(res && res.history) ? res.history : [];
    if (res && res.status) { medicRider.status = res.status; medState.byRider[id] = res.status; }
    else if (res) { medicRider.status = null; delete medState.byRider[id]; }
    if (!medicRider.pickIncident) {
      const open = openFallsThisEvent()[0];
      medicRider.pickIncident = open ? entityId(detField(open, 'IncidentID')) : 0;
    }
  } catch (e) {
    if (medicRider.riderAutoID !== id) return;
    const st = Number(e && e.status) || 0;
    medicRider.error = st ? ((e.data && e.data.message) || 'The server could not read this rider.')
      : 'No signal: contacts and history need signal. You can still record the check; it sends when signal is back.';
  } finally {
    if (medicRider.riderAutoID === id) { medicRider.loading = false; renderMedicRider(); }
  }
}

function openFallsThisEvent() {
  const ev = entityId(state.session && state.session.eventNo);
  const src = medicRider.history.length ? medicRider.history
    : medic.falls.filter(f => entityId(detField(f, 'RiderAutoID')) === medicRider.riderAutoID);
  return src.filter(f => entityId(detField(f, 'EventNo')) === ev && !detField(f, 'CheckOnly') && !entityId(detField(f, 'MedicStatusID')));
}

function fallsThisEvent() {
  const ev = entityId(state.session && state.session.eventNo);
  const src = medicRider.history.length ? medicRider.history
    : medic.falls.filter(f => entityId(detField(f, 'RiderAutoID')) === medicRider.riderAutoID);
  return src.filter(f => entityId(detField(f, 'EventNo')) === ev && !detField(f, 'CheckOnly'));
}

function renderMedicRiderHeader() {
  const el = document.getElementById('mr-med');
  if (el) el.innerHTML = medPill(medicRider.riderAutoID);
}

function fallShortLine(f) {
  const day = String(detField(f, 'DateNz') || '');
  const when = (day && day !== nzTodayKey() ? formatDayKey(day, true) + ' ' : '') + String(detField(f, 'TimeNz') || '');
  return [when, String(detField(f, 'Where') || ''), String(detField(f, 'SeverityLabel') || '')].filter(Boolean).join(' · ');
}

function outcomeButtons(selected, handler, recheck, recheckFn) {
  return MED_OUTCOMES.map(o => '<button type="button" class="out-btn ' + o.cls + (selected === o.id ? ' on' : '') + '" data-outcome="' + o.id + '" onclick="'
    + handler + '(' + o.id + ')">' + escapeHtml(o.label) + '</button>'
    + (o.id === MED_RECHECK && selected === MED_RECHECK && recheckFn ? recheckBlock(recheck, recheckFn) : '')).join('<div class="h-2"></div>');
}

function renderMedicRider() {
  renderMedicRiderHeader();
  const statusEl = document.getElementById('mr-status');
  const body = document.getElementById('mr-body');
  if (statusEl) {
    const msg = medicRider.loading && !medicRider.data ? 'Loading…' : medicRider.error;
    statusEl.textContent = msg || '';
    statusEl.classList.toggle('hidden', !msg);
  }
  if (!body) return;
  const html = [];
  const s = medicRider.status;
  const isRed = s && String(detField(s, 'Colour')) === 'red' && String(detField(s, 'Code')) !== 'recheck';
  const blueCard = s && String(detField(s, 'Code')) === 'esnz-blue-card';

  // 1. Record the check
  const open = openFallsThisEvent();
  const all = fallsThisEvent();
  let pick = '<div class="f-label">Which fall</div><select id="mr-incident" class="f-input" onchange="medicRider.pickIncident = Number(this.value) || 0">';
  all.forEach(f => {
    const iid = entityId(detField(f, 'IncidentID'));
    const done = entityId(detField(f, 'MedicStatusID')) ? ' (checked: ' + detField(f, 'MedicStatusLabel') + ')' : '';
    pick += '<option value="' + iid + '"' + (iid === medicRider.pickIncident ? ' selected' : '') + '>' + escapeHtml(fallShortLine(f) + done) + '</option>';
  });
  pick += '<option value="0"' + (medicRider.pickIncident === 0 ? ' selected' : '') + '>No fall recorded: check only</option></select>';
  html.push('<div class="card p-4" id="mr-check"><div class="det-h">Record the check</div>'
    + (open.length ? '<div class="text-[12px] text-amber-900 mb-1">' + open.length + (open.length === 1 ? ' fall' : ' falls') + ' at this event not checked yet.</div>' : '')
    + (blueCard ? '<div class="text-[12px] text-[#B42318] font-semibold mb-1">ESNZ has this rider on a blue card. Only ESNZ can lift it.</div>' : '')
    + pick
    + '<div class="f-label">Outcome</div>' + outcomeButtons(medicRider.outcome, 'pickMedicOutcome', medicRider.recheck, 'setMedicRecheck')
    + '<div class="f-label">Comment (only medics see this)</div>'
    + '<textarea id="mr-comment" class="f-input" rows="3" placeholder="' + (isRed ? 'Needed to clear: e.g. GP clearance letter seen' : 'Optional') + '"></textarea>'
    + (medicRider.msg ? '<div id="mr-msg" class="text-[13px] font-semibold mt-2 ' + (/^Saved|^Waiting/.test(medicRider.msg) ? 'text-[#146C4E]' : 'text-[#B42318]') + '">' + escapeHtml(medicRider.msg) + '</div>' : '')
    + '<button type="button" id="mr-save" class="fall-btn mt-3" style="background:#1E3A5F" onclick="saveMedicCheck()"' + (medicRider.saving ? ' disabled' : '') + '>'
    + (medicRider.saving ? 'Saving…' : 'Save check') + '</button>'
    + '</div>');

  // 2. ESNZ steps for this event's falls
  if (all.length) {
    html.push('<div class="card p-4" id="mr-esnz"><div class="det-h">ESNZ</div>'
      + '<div class="text-[12px] text-[#4A4943] mb-2">Concussion or hospital: tell the Sport Manager and complete the ESNZ online incident report. ESNZ sets the blue card itself, not this app.</div>'
      + all.map(f => {
        const iid = entityId(detField(f, 'IncidentID'));
        const on = !!detField(f, 'ESNZNotified');
        return '<div class="det-row"><div class="det-val text-[13px]">' + escapeHtml(fallShortLine(f)) + '</div>'
          + '<button type="button" class="opt-btn' + (on ? ' on' : '') + '" data-esnz="' + iid + '" onclick="toggleEsnzNotified(' + iid + ',' + (on ? 'false' : 'true') + ')">'
          + (on ? 'ESNZ told ✓' : 'Mark ESNZ told') + '</button></div>';
      }).join('')
      + '</div>');
  }

  // 3. Contacts
  const d = medicRider.data;
  if (d) {
    const hidden = !!detField(d, 'PhonesHidden');
    const ah = detField(d, 'AfterHours');
    const age = detField(d, 'Age');
    html.push('<div class="card p-4" id="mr-contacts"><div class="det-h">Contacts'
      + (detField(d, 'AgeKnown') && age != null ? ' <span class="text-[12px] font-semibold text-[#1E3A5F]">· age ' + escapeHtml(String(age)) + '</span>' : '') + '</div>'
      + phoneRow('Rider mobile', detField(d, 'PhoneMobile'), hidden, null, true)
      + (ah ? '<div class="f-label">After-hours contact</div>' + contactBlock(ah, hidden, null, true) : '')
      + (detField(d, 'Under18') ? (detField(d, 'AccountHolders') || []).map(h => '<div class="f-label">Account holder (rider under 18)</div>' + contactBlock(h, hidden, null, true)).join('') : '')
      + '</div>');
  }

  // 4. History with comments
  if (medicRider.history.length) {
    const ev = entityId(state.session && state.session.eventNo);
    html.push('<div class="card p-4" id="mr-history"><div class="det-h">Falls and checks (this event + last 12 months)</div>'
      + medicRider.history.map(f => {
        const other = entityId(detField(f, 'EventNo')) !== ev;
        const label = String(detField(f, 'MedicStatusLabel') || '');
        const cmt = String(detField(f, 'MedicComment') || '').trim();
        const fallCmt = String(detField(f, 'FallComment') || '').trim();
        return '<div class="det-row" style="display:block">'
          + '<div class="text-[13px] font-semibold">' + escapeHtml((detField(f, 'CheckOnly') ? 'Check only' : 'Fall') + ' · ' + fallShortLine(f)) + (other ? ' <span class="chip chip-yard">Other event</span>' : '') + '</div>'
          + (fallCmt ? '<div class="text-[12px] text-[#6B6A65]">' + escapeHtml(fallCmt) + '</div>' : '')
          + '<div class="text-[12px] ' + (label ? 'text-[#1E3A5F]' : 'text-amber-900') + '">' + escapeHtml(label ? 'Checked ' + (detField(f, 'CheckedAtNz') || '') + ' by ' + (detField(f, 'CheckedBy') || 'medic') + ': ' + label : 'Not checked') + '</div>'
          + (cmt ? '<div class="med-comment">' + escapeHtml(cmt) + '</div>' : '')
          + '</div>';
      }).join('')
      + '</div>');
  }
  // Keep a comment being typed across re-renders.
  const prev = document.getElementById('mr-comment');
  const typed = prev ? prev.value : '';
  body.innerHTML = html.join('');
  const now = document.getElementById('mr-comment');
  if (now && typed) now.value = typed;
}

window.pickMedicOutcome = function (id) {
  medicRider.outcome = Number(id) || 0;
  if (medicRider.outcome === MED_RECHECK && !medicRider.recheck) medicRider.recheck = recheckDefault(2);
  renderMedicRider();
};
window.setMedicRecheck = function (t, typing) {
  medicRider.recheck = String(t || '').slice(0, 5);
  if (!typing) renderMedicRider();
};

window.saveMedicCheck = async function () {
  if (medicRider.saving) return;
  const id = medicRider.riderAutoID;
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!medicRider.outcome) { medicRider.msg = 'Pick an outcome.'; renderMedicRider(); return; }
  const commentEl = document.getElementById('mr-comment');
  const comment = commentEl ? commentEl.value.trim() : '';
  const s = medicRider.status;
  if (medicRider.outcome === 1 && s && String(detField(s, 'Colour')) === 'red' && !['esnz-blue-card', 'recheck'].includes(String(detField(s, 'Code'))) && !comment) {
    medicRider.msg = 'This rider is ' + String(detField(s, 'Label') || 'not cleared').toLowerCase() + '. Add a comment to clear them (for example: GP clearance seen).';
    renderMedicRider();
    return;
  }
  if (medicRider.outcome === MED_RECHECK) {
    const bad = recheckProblem(medicRider.recheck);
    if (bad) { medicRider.msg = bad; renderMedicRider(); return; }
  }
  const incidentEl = document.getElementById('mr-incident');
  const incidentId = incidentEl ? Number(incidentEl.value) || 0 : medicRider.pickIncident;
  const body = { EventNo: eventNo, RiderAutoID: id, IncidentID: incidentId, StatusID: medicRider.outcome, Comment: comment, ClientCheckId: newClientId('chk'),
    RecheckAtNz: medicRider.outcome === MED_RECHECK ? medicRider.recheck : '' };
  medicRider.saving = true;
  medicRider.msg = '';
  renderMedicRider();
  const out = await postOrQueue('check', '/api/medic/check', body, 'Check for ' + riderNameById(id).name);
  medicRider.saving = false;
  if (!out.ok) {
    medicRider.msg = out.error;
  } else {
    medicRider.msg = out.queued ? 'Waiting to send (no signal). It sends by itself when signal is back.' : 'Saved.';
    medicRider.outcome = 0;
    medicRider.recheck = '';
    if (commentEl) commentEl.value = '';
    const cEl = document.getElementById('mr-comment');
    if (cEl) cEl.value = '';
    if (!out.queued) { loadMedStatus(); loadMedicFalls(); loadMedicRider(id); }
  }
  renderMedicRider();
  renderOutboxNotes();
};

window.toggleEsnzNotified = async function (incidentId, on) {
  const eventNo = entityId(state.session && state.session.eventNo);
  const out = await postOrQueue('esnz', '/api/medic/esnz', { EventNo: eventNo, IncidentID: entityId(incidentId), Notified: !!on }, 'ESNZ tick');
  if (!out.ok) { try { alert(out.error); } catch (_) {} return; }
  medicRider.history.forEach(f => { if (entityId(detField(f, 'IncidentID')) === entityId(incidentId)) f.ESNZNotified = !!on; });
  renderMedicRider();
};

// ----- Add rider fall (stewards) / Rider came to me (medics) -----

const fallForm = { mode: 'steward', riderAutoID: 0, personMode: false, personName: '', horseAutoID: 0, severity: 0, horseFell: false,
  where: '', time: '', comment: '', urgent: false, outcome: -1, recheck: '', medicComment: '', query: '', recent: [], saving: false, msg: '', clientId: '', checkId: '' };

window.openFallForm = function (mode, riderAutoID) {
  if (!hasEntityId(state.session && state.session.eventNo)) return;
  Object.assign(fallForm, { mode: mode === 'medic' ? 'medic' : 'steward', riderAutoID: entityId(riderAutoID), personMode: false, personName: '',
    horseAutoID: 0, severity: 0, horseFell: false, where: '', time: nowHHMM(), comment: '', urgent: false, outcome: -1, recheck: '', medicComment: '',
    query: '', recent: [], saving: false, msg: '', clientId: newClientId('fall'), checkId: newClientId('chk') });
  const r = fallRider();
  if (r) defaultHorse(r);
  const modal = document.getElementById('fall-modal');
  const title = document.getElementById('fall-title');
  if (title) title.textContent = fallForm.mode === 'medic' ? 'Rider came to me' : 'Add rider fall';
  renderFallForm();
  if (modal) { modal.classList.remove('hidden'); modal.classList.add('flex'); }
  if (!stewards.riders.length) loadStewardsRiders().then(() => renderFallForm());
  if (fallForm.mode === 'medic' && fallForm.riderAutoID) loadRecentFalls(fallForm.riderAutoID);
};

window.closeFallForm = function () {
  const modal = document.getElementById('fall-modal');
  if (modal) { modal.classList.add('hidden'); modal.classList.remove('flex'); }
};

function fallRider() {
  return fallForm.riderAutoID ? stewards.riders.find(x => entityId(x.RiderAutoID ?? x.riderAutoID) === fallForm.riderAutoID) || null : null;
}

function riderHorses(r) {
  const out = [];
  riderEntries(r).forEach(e => {
    const id = entityId(e.HorseAutoID ?? e.horseAutoID);
    if (!id || out.some(h => h.id === id)) return;
    out.push({ id, name: String(e.HorseName ?? e.horseName ?? '').trim() || ('Horse #' + id) });
  });
  return out;
}

function defaultHorse(r) {
  const hs = riderHorses(r);
  fallForm.horseAutoID = hs.length === 1 ? hs[0].id : 0;
}

/** Medic: falls already recorded for this rider at this event in the last 2 hours (to avoid a second record). */
async function loadRecentFalls(id) {
  const eventNo = entityId(state.session && state.session.eventNo);
  fallForm.recent = [];
  const fromList = medic.falls.filter(f => entityId(detField(f, 'RiderAutoID')) === id);
  const pickRecent = (list) => list.filter(f => {
    if (detField(f, 'CheckOnly') || entityId(detField(f, 'EventNo')) !== eventNo) return false;
    if (String(detField(f, 'DateNz') || '') !== nzTodayKey()) return false;
    const [h, m] = String(detField(f, 'TimeNz') || '').split(':').map(Number);
    const [nh, nm] = nowHHMM().split(':').map(Number);
    if (isNaN(h) || isNaN(nh)) return false;
    return (nh * 60 + nm) - (h * 60 + m) <= 120;
  });
  fallForm.recent = pickRecent(fromList);
  renderFallForm();
  if (!isNetworkOnline()) return;
  try {
    const res = await apiFetch('/api/medic/rider?eventNo=' + encodeURIComponent(eventNo) + '&riderAutoID=' + encodeURIComponent(id));
    if (fallForm.riderAutoID !== id) return;
    fallForm.recent = pickRecent(Array.isArray(res && res.history) ? res.history : []);
    renderFallForm();
  } catch (_) {}
}

function captureFallInputs() {
  const v = (id) => { const el = document.getElementById(id); return el ? el.value : undefined; };
  const c = (id) => { const el = document.getElementById(id); return el ? !!el.checked : undefined; };
  if (v('fall-person') !== undefined) fallForm.personName = v('fall-person');
  if (v('fall-search') !== undefined) fallForm.query = v('fall-search');
  if (v('fall-where') !== undefined) fallForm.where = v('fall-where');
  if (v('fall-time') !== undefined) fallForm.time = v('fall-time');
  if (v('fall-comment') !== undefined) fallForm.comment = v('fall-comment');
  if (v('fall-medcomment') !== undefined) fallForm.medicComment = v('fall-medcomment');
  if (c('fall-horsefell') !== undefined) fallForm.horseFell = c('fall-horsefell');
  if (c('fall-urgent') !== undefined) fallForm.urgent = c('fall-urgent');
}

function renderFallForm() {
  const body = document.getElementById('fall-body');
  if (!body) return;
  const focusId = document.activeElement && document.activeElement.id;
  const html = [];
  const r = fallRider();

  // Rider
  html.push('<div class="f-label">Rider</div>');
  if (r) {
    html.push('<div class="card p-3 flex items-center gap-2"><div class="flex-1 min-w-0"><div class="font-semibold">' + escapeHtml(riderDisplayName(r)) + '</div>'
      + '<div class="flex flex-wrap gap-1 mt-1">' + riderBackNos(r).map(b => '<span class="chip chip-back">#' + b + '</span>').join('') + ' ' + medPill(fallForm.riderAutoID) + '</div></div>'
      + '<button type="button" class="opt-btn" onclick="fallPickRider(0)">Change</button></div>');
  } else if (fallForm.personMode) {
    html.push('<input id="fall-person" class="f-input" placeholder="Name of the person" value="' + escapeHtml(fallForm.personName) + '" />'
      + '<button type="button" class="opt-btn mt-2" onclick="fallPersonMode(false)">Pick from the entry list</button>');
  } else {
    const q = String(fallForm.query || '').trim();
    const mode = /^\d+$/.test(q) ? 'backno' : 'surname';
    const matches = q ? filterRiders(stewards.riders, mode, q).slice(0, 8) : [];
    html.push('<input id="fall-search" type="search" class="f-input" placeholder="Surname or back no" autocomplete="off" value="' + escapeHtml(fallForm.query) + '" oninput="fallSearchInput()" />'
      + '<div id="fall-matches" class="space-y-1 mt-1">' + matches.map(m => {
        const id = entityId(m.RiderAutoID ?? m.riderAutoID);
        return '<button type="button" class="out-btn" style="font-size:14px;padding:8px 12px" data-pick="' + id + '" onclick="fallPickRider(' + id + ')">'
          + escapeHtml(riderDisplayName(m)) + ' ' + riderBackNos(m).map(b => '#' + b).join(' ') + '</button>';
      }).join('') + (q && !matches.length ? '<div class="text-[12px] text-[#6B6A65]">No rider matches.</div>' : '') + '</div>'
      + '<button type="button" class="opt-btn mt-2" onclick="fallPersonMode(true)">Not on the entry list</button>');
  }

  // Medic: fall already recorded?
  if (fallForm.mode === 'medic' && fallForm.recent.length) {
    html.push('<div id="fall-dup" class="mt-2 text-[13px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">'
      + '<b>Already recorded:</b> ' + fallForm.recent.map(f => escapeHtml(fallShortLine(f))).join('; ')
      + '. If this is the same fall, record the check on it instead.'
      + '<button type="button" class="details-btn mt-2" onclick="fallUseExisting(' + entityId(detField(fallForm.recent[0], 'IncidentID')) + ')">Record check on that fall</button></div>');
  }

  // Horse
  if (r) {
    const hs = riderHorses(r);
    if (hs.length) {
      html.push('<div class="f-label">Horse</div><div class="flex flex-wrap gap-2">'
        + hs.map(h => '<button type="button" class="opt-btn' + (fallForm.horseAutoID === h.id ? ' on' : '') + '" onclick="fallPickHorse(' + h.id + ')">' + escapeHtml(h.name) + '</button>').join('')
        + '<button type="button" class="opt-btn' + (fallForm.horseAutoID === 0 ? ' on' : '') + '" onclick="fallPickHorse(0)">No horse / not sure</button></div>');
    }
  }

  // When / where / how
  html.push('<div class="f-label">Time</div><input id="fall-time" type="time" class="f-input" value="' + escapeHtml(fallForm.time) + '" />');
  html.push('<div class="f-label">Where</div><div class="flex flex-wrap gap-2 mb-2">'
    + FALL_PLACES.map(p => '<button type="button" class="opt-btn' + (fallForm.where === p ? ' on' : '') + '" onclick="fallPickWhere(\'' + p + '\')">' + escapeHtml(p) + '</button>').join('')
    + '</div><input id="fall-where" class="f-input" placeholder="Or type where (e.g. near the lorries)" value="' + escapeHtml(fallForm.where) + '" />');
  html.push('<div class="f-label">How did the rider land</div><div class="flex flex-wrap gap-2">'
    + FALL_SEVERITIES.map(s => '<button type="button" class="opt-btn' + (fallForm.severity === s.id ? ' on' : '') + '" data-sev="' + s.id + '" onclick="fallPickSeverity(' + s.id + ')">' + escapeHtml(s.label) + '</button>').join('')
    + '</div>');
  html.push('<label class="flex items-center gap-2 mt-3 text-[14px]"><input id="fall-horsefell" type="checkbox"' + (fallForm.horseFell ? ' checked' : '') + ' /> The horse fell too</label>');
  html.push('<div class="f-label">What happened (optional)</div><textarea id="fall-comment" class="f-input" rows="2">' + escapeHtml(fallForm.comment) + '</textarea>');

  if (fallForm.mode === 'steward') {
    html.push('<label class="flex items-center gap-2 mt-3 text-[14px] font-bold text-[#B42318]"><input id="fall-urgent" type="checkbox"' + (fallForm.urgent ? ' checked' : '') + ' /> Medic needed now</label>'
      + '<div class="text-[12px] text-[#6B6A65] mt-1">The medics get an alert on their phones. In an emergency also use the radio or call 111.</div>');
  } else {
    html.push('<div class="f-label">Your check</div>'
      + '<button type="button" class="out-btn grey' + (fallForm.outcome === 0 ? ' on' : '') + '" data-outcome="0" onclick="fallPickOutcome(0)">Check later</button><div class="h-2"></div>'
      + outcomeButtons(fallForm.outcome, 'fallPickOutcome', fallForm.recheck, 'fallSetRecheck')
      + '<div class="f-label">Medic comment (only medics see this)</div><textarea id="fall-medcomment" class="f-input" rows="2">' + escapeHtml(fallForm.medicComment) + '</textarea>');
  }
  if (fallForm.msg) html.push('<div id="fall-msg" class="text-[13px] font-semibold text-[#B42318] mt-2">' + escapeHtml(fallForm.msg) + '</div>');
  html.push('<button type="button" id="fall-save" class="fall-btn mt-4" onclick="saveFall()"' + (fallForm.saving ? ' disabled' : '') + '>' + (fallForm.saving ? 'Saving…' : 'Save fall') + '</button>');
  body.innerHTML = html.join('');
  if (focusId) {
    const el = document.getElementById(focusId);
    if (el && el.focus) { try { el.focus(); if (el.setSelectionRange && el.type !== 'time') el.setSelectionRange(el.value.length, el.value.length); } catch (_) {} }
  }
}

window.fallSearchInput = function () { captureFallInputs(); renderFallForm(); };
window.fallPersonMode = function (on) { captureFallInputs(); fallForm.personMode = !!on; fallForm.riderAutoID = 0; fallForm.recent = []; renderFallForm(); };
window.fallPickRider = function (id) {
  captureFallInputs();
  fallForm.riderAutoID = entityId(id);
  fallForm.recent = [];
  fallForm.query = '';
  const r = fallRider();
  if (r) defaultHorse(r); else fallForm.horseAutoID = 0;
  renderFallForm();
  if (fallForm.mode === 'medic' && fallForm.riderAutoID) loadRecentFalls(fallForm.riderAutoID);
};
window.fallPickHorse = function (id) { captureFallInputs(); fallForm.horseAutoID = entityId(id); renderFallForm(); };
window.fallPickWhere = function (p) { captureFallInputs(); fallForm.where = fallForm.where === p ? '' : p; renderFallForm(); };
window.fallPickSeverity = function (id) { captureFallInputs(); fallForm.severity = Number(id) || 0; renderFallForm(); };
window.fallPickOutcome = function (id) {
  captureFallInputs();
  fallForm.outcome = Number(id);
  if (fallForm.outcome === MED_RECHECK && !fallForm.recheck) fallForm.recheck = recheckDefault(2);
  renderFallForm();
};
window.fallSetRecheck = function (t, typing) {
  if (!typing) captureFallInputs();
  fallForm.recheck = String(t || '').slice(0, 5);
  if (!typing) renderFallForm();
};
window.fallUseExisting = function (incidentId) {
  const id = fallForm.riderAutoID;
  window.closeFallForm();
  if (getStewardsScreen() !== 'medic') window.openMedic();
  window.openMedicRider(id, incidentId);
};

window.saveFall = async function () {
  if (fallForm.saving) return;
  captureFallInputs();
  const eventNo = entityId(state.session && state.session.eventNo);
  const person = String(fallForm.personName || '').trim();
  fallForm.msg = '';
  if (!fallForm.riderAutoID && !(fallForm.personMode && person)) fallForm.msg = 'Pick the rider, or tap "Not on the entry list" and type their name.';
  else if (!fallForm.severity) fallForm.msg = 'Pick how the rider landed (Unknown is fine).';
  else if (fallForm.mode === 'medic' && fallForm.outcome < 0) fallForm.msg = 'Pick your check result, or Check later.';
  else if (fallForm.mode === 'medic' && fallForm.outcome > 0 && !fallForm.riderAutoID) fallForm.msg = 'A check result needs a rider from the entry list. Pick Check later for someone not entered.';
  else if (fallForm.mode === 'medic' && fallForm.outcome === MED_RECHECK) fallForm.msg = recheckProblem(fallForm.recheck);
  if (fallForm.msg) { renderFallForm(); return; }
  const r = fallRider();
  const body = {
    EventNo: eventNo, RiderAutoID: fallForm.riderAutoID, PersonName: fallForm.riderAutoID ? null : person,
    HorseAutoID: fallForm.horseAutoID, TimeTableID: 0, Severity: fallForm.severity, HorseFell: !!fallForm.horseFell,
    LocationText: String(fallForm.where || '').trim(), Comment: String(fallForm.comment || '').trim(), TimeNz: fallForm.time || '',
    MedicNeededNow: fallForm.mode === 'steward' && !!fallForm.urgent, ClientIncidentId: fallForm.clientId,
    FromMedicScreen: fallForm.mode === 'medic', StatusID: fallForm.mode === 'medic' ? Math.max(0, fallForm.outcome) : 0,
    MedicComment: fallForm.mode === 'medic' ? String(fallForm.medicComment || '').trim() : '', ClientCheckId: fallForm.checkId,
    RecheckAtNz: fallForm.mode === 'medic' && fallForm.outcome === MED_RECHECK ? fallForm.recheck : ''
  };
  fallForm.saving = true;
  renderFallForm();
  const out = await postOrQueue('fall', '/api/stewards/fall', body, 'Fall for ' + (r ? riderDisplayName(r) : person));
  fallForm.saving = false;
  if (!out.ok) { fallForm.msg = out.error; renderFallForm(); return; }
  window.closeFallForm();
  try {
    alert(out.queued ? 'No signal: the fall is saved on this phone and sends by itself when signal is back.'
      + (body.MedicNeededNow ? ' The medics are NOT alerted yet: use the radio or phone.' : '')
      : (fallForm.mode === 'medic' ? 'Fall saved.' : 'Fall saved. The medics have been alerted.'));
  } catch (_) {}
  renderOutboxNotes();
  if (!out.queued) { loadMedStatus(); if (getStewardsScreen() === 'medic') loadMedicFalls(); }
};

window.addEventListener('online', () => { try { flushOutbox(); } catch (_) {} });

// A tapped fall alert opens the Medic screen (sw.js posts this when the app is already open).
try {
  if (navigator.serviceWorker && navigator.serviceWorker.addEventListener) {
    navigator.serviceWorker.addEventListener('message', (ev) => {
      const d = ev && ev.data;
      if (!d || d.type !== 'STEWARDS_PUSH_OPEN') return;
      if (/screen=medic/.test(String(d.url || '')) && mayUseMedic() && getStewardsScreen() !== 'medic') window.openMedic();
    });
  }
} catch (_) {}

// --------------- Steward notes on riders (John, 9 Dec 2026) ---------------
// A steward's interaction with a rider, saved against the rider at the event and seen by every steward. Who wrote it (and who
// last changed it) is shown. Rider lists show a marker when a rider has notes. The note box takes typing or voice (as XC).

const NOTE_COUNTS_KEY = 'stewards_notecounts_v1_';
const noteState = { eventNo: 0, byRider: {}, loading: false };
const riderNotes = { riderAutoID: 0, list: [], loading: false, error: '', editing: null, msg: '', saving: false };

function noteCount(riderAutoID) {
  const id = entityId(riderAutoID);
  return id ? Number(noteState.byRider[id] || 0) : 0;
}

function noteChip(riderAutoID) {
  const n = noteCount(riderAutoID);
  return n ? '<span class="chip chip-note" data-notes="' + n + '">✎ ' + n + (n === 1 ? ' note' : ' notes') + '</span>' : '';
}

function applyNoteCounts(list) {
  const by = {};
  (list || []).forEach(c => { const id = entityId(detField(c, 'RiderAutoID')); if (id) by[id] = Number(detField(c, 'Count') || 0); });
  noteState.byRider = by;
}

async function loadNoteCounts() {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo)) return;
  if (noteState.eventNo !== eventNo) {
    noteState.eventNo = eventNo;
    noteState.byRider = {};
    try { const c = JSON.parse(localStorage.getItem(NOTE_COUNTS_KEY + eventNo) || 'null'); if (c) applyNoteCounts(c); } catch (_) {}
  }
  if (noteState.loading || !isNetworkOnline() || !mayUseStewards()) return;
  noteState.loading = true;
  try {
    const res = await apiFetch('/api/stewards/notes/counts?eventNo=' + encodeURIComponent(eventNo));
    if (entityId(state.session && state.session.eventNo) !== eventNo) return;
    const list = Array.isArray(res && res.counts) ? res.counts : [];
    applyNoteCounts(list);
    try { localStorage.setItem(NOTE_COUNTS_KEY + eventNo, JSON.stringify(list)); } catch (_) {}
  } catch (e) {
    console.warn('[Notes] counts failed', e);
  } finally {
    noteState.loading = false;
    rerenderMedPills();
  }
}
window.loadNoteCounts = loadNoteCounts;

async function loadRiderNotes(id) {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo) || !id) return;
  riderNotes.loading = true;
  renderRiderNotes();
  try {
    const res = await apiFetch('/api/stewards/notes?eventNo=' + encodeURIComponent(eventNo) + '&riderAutoID=' + encodeURIComponent(id));
    if (riderNotes.riderAutoID !== id) return;
    riderNotes.list = Array.isArray(res && res.notes) ? res.notes : [];
    riderNotes.error = '';
    const here = riderNotes.list.filter(n => detField(n, 'ThisEvent')).length;
    if (here) noteState.byRider[id] = here; else delete noteState.byRider[id];
  } catch (e) {
    if (riderNotes.riderAutoID !== id) return;
    const st = Number(e && e.status) || 0;
    riderNotes.error = st ? ((e.data && e.data.message) || 'Could not load the notes.') : 'No signal: notes need signal. You can still add a note; it sends when signal is back.';
  } finally {
    if (riderNotes.riderAutoID === id) { riderNotes.loading = false; renderRiderNotes(); }
  }
}

function openRiderNotesFor(id) {
  riderNotes.riderAutoID = entityId(id);
  riderNotes.list = [];
  riderNotes.error = '';
  riderNotes.editing = null;
  riderNotes.msg = '';
  renderRiderNotes();
  loadRiderNotes(riderNotes.riderAutoID);
}

function noteWhen(nz) {
  const s = String(nz || '');
  if (!s) return '';
  const day = s.slice(0, 10);
  const time = s.slice(11, 16);
  return (day === nzTodayKey() ? 'Today' : formatDayKey(day, true)) + ' ' + time;
}

function pendingNotesFor(id) {
  const eventNo = entityId(state.session && state.session.eventNo);
  return readOutbox().filter(x => x.kind === 'note' && entityId(x.eventNo) === eventNo && entityId(x.body && x.body.RiderAutoID) === id);
}

function renderRiderNotes() {
  const el = document.getElementById('rider-notes');
  if (!el) return;
  const id = riderNotes.riderAutoID;
  const here = riderNotes.list.filter(n => detField(n, 'ThisEvent'));
  const other = riderNotes.list.filter(n => !detField(n, 'ThisEvent'));
  const pending = pendingNotesFor(id);
  const prev = document.getElementById('note-box');
  const typed = prev ? prev.value : null;
  const html = [];
  html.push('<div class="flex items-center gap-2"><div class="det-h flex-1" style="margin:0">Steward notes' + (here.length ? ' (' + here.length + ')' : '') + '</div>'
    + (riderNotes.editing ? '' : '<button type="button" id="note-add-btn" class="note-btn" style="background:#1E3A5F" onclick="startRiderNote(0)">+ Add note</button>') + '</div>');
  if (riderNotes.editing) {
    const ed = riderNotes.editing;
    html.push('<div id="note-editor" class="mt-2">'
      + '<div class="f-label" style="margin-top:4px">' + (ed.noteId ? 'Change note' : 'New note') + '</div>'
      + '<textarea id="note-box" class="f-input" rows="4" placeholder="Tap to type or use Voice">' + escapeHtml(ed.text || '') + '</textarea>'
      + (riderNotes.msg ? '<div id="note-msg" class="text-[13px] font-semibold text-[#B42318] mt-1">' + escapeHtml(riderNotes.msg) + '</div>' : '')
      + '<div class="flex gap-2 mt-2">'
      + '<button type="button" id="note-save-btn" class="note-btn flex-1" style="background:#1E3A5F" onclick="saveRiderNote()"' + (riderNotes.saving ? ' disabled' : '') + '>' + (riderNotes.saving ? 'Saving…' : 'Save note') + '</button>'
      + '<button type="button" id="note-voice-btn" class="note-btn flex-1" style="background:#146C4E" onclick="startVoiceToText(\'note-box\', \'note-voice-btn\')">Voice</button>'
      + '<button type="button" class="note-btn" style="background:#6B6A65" onclick="cancelRiderNote()">Cancel</button>'
      + '</div></div>');
  }
  if (riderNotes.loading && !riderNotes.list.length) html.push('<div class="det-none mt-2">Loading notes…</div>');
  if (riderNotes.error) html.push('<div class="text-[12px] text-amber-900 mt-2">' + escapeHtml(riderNotes.error) + '</div>');
  pending.forEach(p => {
    html.push('<div class="note-item" data-note-pending="1"><div class="note-text">' + escapeHtml(String(p.body.Text || '')) + '</div>'
      + '<div class="note-meta">Waiting to send (no signal)</div></div>');
  });
  const item = (n) => {
    const nid = entityId(detField(n, 'NoteID'));
    const upd = String(detField(n, 'UpdatedBy') || '');
    const thisEvent = !!detField(n, 'ThisEvent');
    return '<div class="note-item" data-note="' + nid + '">'
      + '<div class="note-text">' + escapeHtml(String(detField(n, 'Text') || '')) + '</div>'
      + '<div class="note-meta flex items-center gap-2"><div class="flex-1">'
      + '<b>' + escapeHtml(String(detField(n, 'CreatedBy') || '')) + '</b> · ' + escapeHtml(noteWhen(detField(n, 'CreatedAtNz')))
      + (upd ? '<br>Changed by ' + escapeHtml(upd) + ' · ' + escapeHtml(noteWhen(detField(n, 'UpdatedAtNz'))) : '')
      + (!thisEvent ? '<br><span class="chip chip-yard">' + escapeHtml(String(detField(n, 'EventDesc') || 'Another event')) + '</span>' : '')
      + '</div>'
      + (thisEvent && !riderNotes.editing ? '<button type="button" class="opt-btn" data-edit-note="' + nid + '" onclick="startRiderNote(' + nid + ')">Edit</button>' : '')
      + '</div></div>';
  };
  if (here.length) html.push('<div class="mt-1">' + here.map(item).join('') + '</div>');
  else if (!riderNotes.loading && !pending.length && !riderNotes.error) html.push('<div class="det-none mt-2">No notes for this rider at this event.</div>');
  if (other.length) html.push('<div class="f-label">Other events (last 12 months)</div><div>' + other.map(item).join('') + '</div>');
  el.innerHTML = html.join('');
  const box = document.getElementById('note-box');
  if (box && typed != null) box.value = typed;
}

window.startRiderNote = function (noteId) {
  const nid = entityId(noteId);
  const n = nid ? riderNotes.list.find(x => entityId(detField(x, 'NoteID')) === nid) : null;
  riderNotes.editing = { noteId: nid, text: n ? String(detField(n, 'Text') || '') : '', clientId: newClientId('note') };
  riderNotes.msg = '';
  renderRiderNotes();
  const box = document.getElementById('note-box');
  if (box) { try { box.focus(); } catch (_) {} }
};

window.cancelRiderNote = function () {
  stopVoiceIfRunning();
  riderNotes.editing = null;
  riderNotes.msg = '';
  renderRiderNotes();
};

window.saveRiderNote = async function () {
  if (riderNotes.saving || !riderNotes.editing) return;
  const box = document.getElementById('note-box');
  const text = box ? box.value.trim() : '';
  if (!text) { riderNotes.msg = 'Type the note first (or use Voice).'; renderRiderNotes(); return; }
  stopVoiceIfRunning();
  const id = riderNotes.riderAutoID;
  const eventNo = entityId(state.session && state.session.eventNo);
  const ed = riderNotes.editing;
  const body = { EventNo: eventNo, RiderAutoID: id, NoteID: ed.noteId || 0, Text: text, ClientNoteId: ed.noteId ? null : ed.clientId };
  riderNotes.saving = true;
  renderRiderNotes();
  const out = await postOrQueue('note', '/api/stewards/notes', body, 'Note');
  riderNotes.saving = false;
  if (!out.ok) { riderNotes.msg = out.error; renderRiderNotes(); return; }
  riderNotes.editing = null;
  riderNotes.msg = '';
  if (box) box.value = '';
  if (out.queued) {
    if (!ed.noteId) noteState.byRider[id] = noteCount(id) + 1;
    renderRiderNotes();
  } else {
    await loadRiderNotes(id);
  }
  renderOutboxNotes();
};

// --------------- Vet (John, 21 Dec 2026) ---------------
// GET /api/vet?eventNo= : the event's inspection timetables (arrival, 1st / 2nd horse inspection) and XC timetables with their
// entries, and every vet record (inspection results, XC recovery readings, vet calls). withRiders=1 also sends the riders and
// horses for picking the horse on a vet call. Kept on the phone per event; saves go through the outbox with no signal.
// Tabs: eventing = Inspections + XC recovery + Calls; other events with inspections = Inspections + Calls; any other show = Calls.

const VET_CACHE_KEY = 'stewards_vet_v1_';
const VET_POLL_MS = 20000;
const VET_RESULTS = [
  { code: 'A', label: 'Accepted', cls: 'ok' },
  { code: 'H', label: 'Held', cls: 'held' },
  { code: 'NP', label: 'Not accepted', cls: 'np' },
  { code: 'WD', label: 'Withdrawn', cls: 'wd' }
];
const VET_XC_TAGS = ['Cooling', 'Walking', 'Treated', 'Lame', 'Cut / wound'];
const VET_CALL_PLACES_XC = ['XC fence', 'XC finish'];
const VET_CALL_PLACES = ['Warm-up', 'Arena', 'Stables / yards', 'Float park', 'Other'];
const VET_CALL_REASONS = ['Lameness', 'Wound / injury', 'Horse fall', 'Colic', 'Heat / exhaustion', 'Welfare concern', 'Other'];
const VET_CALLED_BY = ['Steward', 'Fence judge', 'TD', 'Rider', 'Official vet', 'Treating vet', 'Other'];
const VET_CALL_OUTCOMES = ['Open', 'Fit to continue', 'Treated, stays', 'Withdrawn', 'Referred to clinic'];
/** XC recovery alert line (suggested; John / the vets can change it): temp 40.0 °C or more, or HR 80 or more from 10 minutes. */
const VET_HIGH_TEMP = 40.0;
const VET_HIGH_HR = 80;

const vet = { eventNo: 0, tts: [], records: [], riders: [], hasInsp: false, hasXc: false, loadedAt: '', loading: false, error: '',
  fromCache: false, view: '', day: { insp: '', xc: '' }, xcFilter: 'finish', callFilter: 'open', ttId: 0, ttFilter: 'all', ttQuery: '',
  timer: null, tick: null };
let vetForm = null;   // the open record sheet

const vf = (o, name) => o ? (o[name] ?? o[name.charAt(0).toLowerCase() + name.slice(1)]) : undefined;
function mayUseVet() { return hasScreen('vet') || !!state.isTestEvent; }

function vetCacheKey(eventNo) { return VET_CACHE_KEY + eventNo; }
function loadCachedVet(eventNo) {
  try { const p = JSON.parse(localStorage.getItem(vetCacheKey(eventNo)) || 'null'); if (p && Array.isArray(p.tts)) return p; } catch (_) {}
  return null;
}
function saveCachedVet() {
  try {
    for (let i = localStorage.length - 1; i >= 0; i--) {
      const k = localStorage.key(i);
      if (k && k.indexOf(VET_CACHE_KEY) === 0 && k !== vetCacheKey(vet.eventNo)) localStorage.removeItem(k);
    }
    localStorage.setItem(vetCacheKey(vet.eventNo), JSON.stringify({ tts: vet.tts, records: vet.records, riders: vet.riders,
      hasInsp: vet.hasInsp, hasXc: vet.hasXc, loadedAt: vet.loadedAt }));
  } catch (e) { console.warn('[Vet] not cached', e); }
}

function vetTtsOf(kind) { return vet.tts.filter(t => vf(t, 'Kind') === kind); }
function vetTt(id) { return vet.tts.find(t => entityId(vf(t, 'TimeTableID')) === entityId(id)) || null; }
function vetEntries(t) { return vf(t, 'Entries') || []; }
function vetEntry(t, entryId) { return vetEntries(t).find(e => entityId(vf(e, 'EntryID')) === entityId(entryId)) || null; }
function vetRec(kind, ttId, entryId) {
  return vet.records.find(r => vf(r, 'Kind') === kind && entityId(vf(r, 'TimeTableID')) === entityId(ttId)
    && entityId(vf(r, 'EntryID')) === entityId(entryId)) || null;
}
function vetCalls() { return vet.records.filter(r => vf(r, 'Kind') === 3); }
function vetEntryName(e) { return [vf(e, 'FirstName'), vf(e, 'LastName')].map(s => String(s || '').trim()).filter(Boolean).join(' '); }
function vetHorse(e) { return String(vf(e, 'HorseName') || '').trim(); }

/** A horse's inspection result: the vet record, else what Access has in tblScores (V = not accepted, W = withdrawn). */
function vetInspResult(t, e) {
  const r = vetRec(1, vf(t, 'TimeTableID'), vf(e, 'EntryID'));
  const fin = r ? String(vf(r, 'FinalResult') || '') : '';
  if (fin) return fin;
  const sc = String(vf(e, 'ScoresInspection') || '').toUpperCase();
  if (sc === 'V' || sc === 'E') return 'NP';
  if (sc === 'W' || sc === 'R') return 'WD';
  return '';
}
function vetResultPill(code, at) {
  const m = { A: ['Accepted', 'vp-ok'], H: ['Held' + (at ? ' ' + at : ''), 'vp-held'], NP: ['Not accepted', 'vp-np'], WD: ['Withdrawn', 'vp-wd'] }[code];
  return m ? '<span class="vet-pill ' + m[1] + '">' + escapeHtml(m[0]) + '</span>' : '<span class="vet-pill vp-todo">To do</span>';
}
function hhmmOf(nz) { const m = /(\d{2}:\d{2})$/.exec(String(nz || '')); return m ? m[1] : ''; }
function dayOfNz(nz) { return String(nz || '').slice(0, 10); }

function vetDays(kind) {
  const set = new Set();
  vetTtsOf(kind).forEach(t => { const d = String(vf(t, 'Day1Key') || ''); if (d) set.add(d); });
  return Array.from(set).sort();
}
function vetDefaultDay(kind) {
  const days = vetDays(kind);
  if (!days.length) return '';
  const today = nzTodayKey();
  if (days.includes(today)) return today;
  return days.find(d => d > today) || days[days.length - 1];
}
function vetPickedDay(kind) {
  const days = vetDays(kind);
  if (!days.includes(vet.day[kind])) vet.day[kind] = vetDefaultDay(kind);
  return vet.day[kind];
}

// ----- NZ clock for XC recovery (tblScores.XCFinishTime = seconds after NZ midnight) -----

function nzNowSeconds() {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: 'Pacific/Auckland', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: false })
      .formatToParts(new Date());
    const g = (t) => Number((parts.find(p => p.type === t) || {}).value || 0);
    return (g('hour') % 24) * 3600 + g('minute') * 60 + g('second');
  } catch (_) { const d = new Date(); return d.getHours() * 3600 + d.getMinutes() * 60 + d.getSeconds(); }
}
function secToHhmm(sec) {
  const s = ((Number(sec) % 86400) + 86400) % 86400;
  return String(Math.floor(s / 3600)).padStart(2, '0') + ':' + String(Math.floor((s % 3600) / 60)).padStart(2, '0');
}

/** Where a horse is in XC recovery: coming (on course), finish (readings due), done (OK / referred), or none. */
function vetXcState(t, e, nowSec) {
  const rec = vetRec(2, vf(t, 'TimeTableID'), vf(e, 'EntryID'));
  const start = vf(e, 'XcStart'), fin = vf(e, 'XcFinish');
  const out = rec ? String(vf(rec, 'XcOutcome') || '') : '';
  const r = [1, 2, 3].map(i => rec && (vf(rec, 'Temp' + i) != null || vf(rec, 'Hr' + i) != null)
    ? { t: vf(rec, 'Temp' + i), hr: vf(rec, 'Hr' + i), at: hhmmOf(vf(rec, 'Reading' + i + 'AtNz')) } : null);
  const latest = r[2] || r[1] || r[0];
  const high = !!latest && ((latest.t != null && Number(latest.t) >= VET_HIGH_TEMP)
    || (latest.hr != null && Number(latest.hr) >= VET_HIGH_HR && (latest === r[1] || latest === r[2])));
  const base = { rec, readings: r, high, outcome: out };
  if (out === 'OK' || out === 'REFER') return Object.assign(base, { stage: 'done' });
  if (fin == null || fin === '' || vf(e, 'XcNoFinish')) {
    if (start != null && start !== '' && !vf(e, 'XcNoFinish') && fin == null) return Object.assign(base, { stage: 'coming' });
    return Object.assign(base, { stage: rec ? 'finish' : 'none', mins: 0, due: '', dueAt: 1e9 });
  }
  let since = (nowSec - Number(fin) + 86400) % 86400;
  if (since > 6 * 3600) since = 0;   // clock mismatch: treat as just finished
  const mins = since / 60;
  let due = '', dueAt = 1e9, overdue = false;
  if (!r[0]) { due = '0-2 min due'; dueAt = 0; overdue = mins >= 2; }
  else if (!r[1]) { dueAt = 10; overdue = mins >= 10; due = overdue ? '10 min due now' : '10 min in ' + Math.max(1, Math.ceil(10 - mins)) + ' min'; }
  else if (!r[2]) { dueAt = 20; overdue = mins >= 20; due = overdue ? '20 min due now' : '20 min at ' + secToHhmm(Number(fin) + 1200); }
  else { due = 'Readings done: tap OK'; dueAt = 30; }
  return Object.assign(base, { stage: 'finish', mins, due, dueAt: dueAt - mins, overdue, finish: Number(fin) });
}

function vetXcRows(nowSec) {
  const day = vetPickedDay('xc');
  const rows = [];
  vetTtsOf('xc').filter(t => !day || String(vf(t, 'Day1Key') || '') === day).forEach(t => {
    vetEntries(t).forEach(e => {
      const s = vetXcState(t, e, nowSec);
      if (s.stage !== 'none') rows.push({ t, e, s });
    });
  });
  return rows;
}

function vetCounts() {
  const nowSec = nzNowSeconds();
  let held = 0;
  vetTtsOf('insp').forEach(t => vetEntries(t).forEach(e => { if (vetInspResult(t, e) === 'H') held++; }));
  const xcDue = vet.hasXc ? vetXcRows(nowSec).filter(x => x.s.stage === 'finish' && (x.s.overdue || x.s.high)).length : 0;
  const open = vetCalls().filter(c => !vf(c, 'Closed')).length;
  return { held, xcDue, open };
}

// ----- screen -----

window.openVet = function () {
  if (!hasEntityId(state.session && state.session.eventNo)) return;
  const label = document.getElementById('vet-event-label');
  if (label) label.textContent = state.session.eventDesc || ('Event #' + state.session.eventNo);
  showScreen('vet');
  try {
    if (!window._fromPopState) history.pushState({ screen: 'vet', ts: Date.now() }, '', screenHistoryUrl('vet'));
  } catch (_) {}
  renderOutboxNotes();
  flushOutbox();
  loadVet(true);
  startVetPoll();
  renderVet();
};

window.closeVet = function () {
  stopVetPoll();
  showScreen('home');
  renderHome();
};

function startVetPoll() {
  stopVetPoll();
  vet.timer = setInterval(() => {
    const sc = getStewardsScreen();
    if ((sc === 'vet' || sc === 'vettt') && document.visibilityState !== 'hidden') loadVet(false);
    else if (sc !== 'vet' && sc !== 'vettt') stopVetPoll();
  }, VET_POLL_MS);
  // XC "due in" times move with the clock.
  vet.tick = setInterval(() => { if (getStewardsScreen() === 'vet' && vet.view === 'xc' && !isOverlayVisible(document.getElementById('vet-modal'))) renderVet(); }, 15000);
}
function stopVetPoll() {
  if (vet.timer) { clearInterval(vet.timer); vet.timer = null; }
  if (vet.tick) { clearInterval(vet.tick); vet.tick = null; }
}

window.refreshVet = function () { flushOutbox(); return loadVet(true); };

async function loadVet(withRiders) {
  const eventNo = entityId(state.session && state.session.eventNo);
  if (!hasEntityId(eventNo)) return;
  if (vet.eventNo !== eventNo) {
    Object.assign(vet, { eventNo, tts: [], records: [], riders: [], hasInsp: false, hasXc: false, loadedAt: '', fromCache: false, view: '', viewPicked: false, ttId: 0 });
    const c = loadCachedVet(eventNo);
    if (c) Object.assign(vet, { tts: c.tts, records: c.records || [], riders: c.riders || [], hasInsp: !!c.hasInsp, hasXc: !!c.hasXc, loadedAt: c.loadedAt || '', fromCache: true });
  }
  if (vet.loading) return;
  vet.loading = true;
  if (withRiders) vet.error = '';
  renderVetAll();
  try {
    const res = await apiFetch('/api/vet?eventNo=' + encodeURIComponent(eventNo) + (withRiders || !vet.riders.length ? '&withRiders=1' : ''));
    if (entityId(state.session && state.session.eventNo) !== eventNo) return;
    vet.tts = Array.isArray(vf(res, 'Timetables')) ? vf(res, 'Timetables') : [];
    vet.records = Array.isArray(vf(res, 'Records')) ? vf(res, 'Records') : [];
    vet.hasInsp = !!vf(res, 'HasInspections');
    vet.hasXc = !!vf(res, 'HasXc');
    if (Array.isArray(vf(res, 'Riders'))) vet.riders = vf(res, 'Riders');
    vet.loadedAt = (res && res.loadedAt) || new Date().toISOString();
    vet.fromCache = false;
    vet.error = '';
    applyQueuedVetSaves();
    saveCachedVet();
  } catch (e) {
    console.warn('[Vet] load failed', e);
    if (e && e.status === 403) {
      vet.error = (e.data && e.data.message) || 'You are not a vet on this event.';
      vet.tts = []; vet.records = [];
    } else if (e && e.status === 500 && e.data && e.data.message) {
      vet.error = e.data.message;
    } else {
      vet.error = vet.tts.length || vet.records.length
        ? 'No signal: showing the vet lists saved on this phone.'
        : 'Could not load the vet lists: ' + ((e && e.message) || e) + '. Tap Refresh to try again.';
    }
  } finally {
    vet.loading = false;
    renderVetAll();
  }
}

function renderVetAll() {
  const sc = getStewardsScreen();
  if (sc === 'vet') renderVet();
  if (sc === 'vettt') renderVetTimetable();
}

function vetViews() {
  const v = [];
  if (vet.hasInsp) v.push('insp');
  if (vet.hasXc) v.push('xc');
  v.push('calls');
  return v;
}

window.setVetView = function (view) {
  const views = vetViews();
  vet.view = views.includes(view) ? view : views[0];
  vet.viewPicked = true;
  renderVet();
};

function renderVetTabs() {
  const views = vetViews();
  // Until the vet picks a tab, open on the first one this event has (it is only known once the lists have loaded).
  if (!vet.viewPicked || !views.includes(vet.view)) vet.view = views[0];
  const c = vetCounts();
  const n = { insp: c.held, xc: c.xcDue, calls: c.open };
  const labels = { insp: 'Inspections', xc: 'XC recovery', calls: 'Calls' };
  const tabs = document.getElementById('vet-tabs');
  if (tabs) {
    tabs.classList.toggle('hidden', views.length < 2);
    tabs.innerHTML = views.map(v => '<button type="button" class="view-tab' + (vet.view === v ? ' on' : '') + '" data-vet-view="' + v
      + '" aria-selected="' + (vet.view === v) + '" onclick="setVetView(\'' + v + '\')">' + labels[v]
      + (n[v] ? '<span class="vet-tab-n">' + n[v] + '</span>' : '') + '</button>').join('');
  }
  const nc = document.getElementById('vet-new-call');
  if (nc) nc.classList.toggle('hidden', vet.view !== 'calls');
}

function vetChip(label, on, onclick) {
  return '<button type="button" class="vet-chip' + (on ? ' on' : '') + '" onclick="' + onclick + '">' + escapeHtml(label) + '</button>';
}

window.setVetDay = function (kind, day) { vet.day[kind] = day; renderVet(); };
window.setVetXcFilter = function (f) { vet.xcFilter = f; renderVet(); };
window.setVetCallFilter = function (f) { vet.callFilter = f; renderVet(); };

function renderVet() {
  renderVetTabs();
  const listEl = document.getElementById('vet-list');
  const chipsEl = document.getElementById('vet-chips');
  const countEl = document.getElementById('vet-count');
  const statusEl = document.getElementById('vet-status');
  if (!listEl) return;
  if (statusEl) {
    const msg = vet.loading && !vet.tts.length && !vet.records.length && !vet.loadedAt ? 'Loading the vet lists…' : vet.error;
    statusEl.textContent = msg || '';
    statusEl.classList.toggle('hidden', !msg);
  }
  const when = formatLoadedAt(vet.loadedAt);
  const upd = when ? ' · updated ' + when + (vet.fromCache ? ' (saved on phone)' : '') : '';
  if (vet.view === 'insp') {
    const days = vetDays('insp');
    const day = vetPickedDay('insp');
    if (chipsEl) chipsEl.innerHTML = days.length > 1 ? days.map(d => vetChip(formatDayKey(d), d === day, "setVetDay('insp','" + d + "')")).join('') : '';
    const tts = vetTtsOf('insp').filter(t => !day || String(vf(t, 'Day1Key') || '') === day)
      .sort((a, b) => String(vf(a, 'StartTime') || '99:99').localeCompare(String(vf(b, 'StartTime') || '99:99')));
    if (countEl) countEl.textContent = tts.length + ' inspection' + (tts.length === 1 ? '' : 's') + upd;
    listEl.innerHTML = tts.length ? tts.map(vetInspCard).join('')
      : '<div class="card p-4 text-sm text-[#6B6A65]">No inspections in the timetable for this day.</div>';
  } else if (vet.view === 'xc') {
    const days = vetDays('xc');
    const day = vetPickedDay('xc');
    const nowSec = nzNowSeconds();
    const rows = vetXcRows(nowSec);
    const fin = rows.filter(x => x.s.stage === 'finish').sort((a, b) => (b.s.overdue || b.s.high) - (a.s.overdue || a.s.high) || a.s.dueAt - b.s.dueAt);
    const done = rows.filter(x => x.s.stage === 'done');
    const coming = rows.filter(x => x.s.stage === 'coming');
    if (chipsEl) chipsEl.innerHTML = (days.length > 1 ? days.map(d => vetChip(formatDayKey(d), d === day, "setVetDay('xc','" + d + "')")).join('') : '')
      + vetChip('At finish (' + fin.length + ')', vet.xcFilter === 'finish', "setVetXcFilter('finish')")
      + vetChip('On course (' + coming.length + ')', vet.xcFilter === 'coming', "setVetXcFilter('coming')")
      + vetChip('Done (' + done.length + ')', vet.xcFilter === 'done', "setVetXcFilter('done')");
    if (countEl) countEl.textContent = 'Horses appear here as they finish cross country' + upd;
    let show = vet.xcFilter === 'done' ? done.slice().reverse() : vet.xcFilter === 'coming' ? coming : fin;
    let html = show.map(x => vetXcRow(x)).join('');
    if (vet.xcFilter === 'finish' && done.length) html += '<div class="vet-grp">Recently done</div>' + done.slice(-3).reverse().map(x => vetXcRow(x)).join('');
    listEl.innerHTML = html || '<div class="card p-4 text-sm text-[#6B6A65]">'
      + (vet.xcFilter === 'coming' ? 'No horses on course.' : vet.xcFilter === 'done' ? 'No horses done yet.' : 'No horses waiting at the finish.') + '</div>';
  } else {
    if (chipsEl) chipsEl.innerHTML = ['open', 'today', 'all'].map(f => {
      const n = vetFilteredCalls(f).length;
      return vetChip({ open: 'Open', today: 'Today', all: 'All' }[f] + ' (' + n + ')', vet.callFilter === f, "setVetCallFilter('" + f + "')");
    }).join('');
    const calls = vetFilteredCalls(vet.callFilter);
    if (countEl) countEl.textContent = vetCalls().length + ' vet call' + (vetCalls().length === 1 ? '' : 's') + ' at this event' + upd;
    listEl.innerHTML = calls.length ? calls.map(vetCallCard).join('')
      : '<div class="card p-4 text-sm text-[#6B6A65]">' + (vet.callFilter === 'open' ? 'No open vet calls.' : 'No vet calls yet.') + '</div>';
  }
}

function vetInspCard(t) {
  const es = vetEntries(t);
  let done = 0, held = 0, np = 0;
  es.forEach(e => { const r = vetInspResult(t, e); if (r === 'H') held++; else if (r) done++; if (r === 'NP') np++; });
  const pct = es.length ? Math.round(done * 100 / es.length) : 0;
  const pill = held ? '<span class="vet-pill vp-held">' + held + ' held</span>'
    : (es.length && done === es.length ? '<span class="vet-pill vp-ok">All done</span>' : done ? '' : '<span class="vet-pill vp-todo">Not started</span>');
  const id = entityId(vf(t, 'TimeTableID'));
  return '<div class="card vet-row p-3' + (held ? ' held' : '') + '" data-vettt="' + id + '" onclick="openVetTimetable(' + id + ')">'
    + '<div class="flex items-center justify-between gap-2"><div class="font-bold text-[15px]">' + escapeHtml(vf(t, 'Title') || 'Inspection') + '</div>' + pill + '</div>'
    + '<div class="text-[12px] text-[#6B6A65] mt-0.5">' + escapeHtml(vetTtWhen(t)) + '</div>'
    + '<div class="text-[12px] text-[#4A4943] truncate">' + escapeHtml(vf(t, 'ClassDesc') || '') + '</div>'
    + '<div class="flex items-center justify-between mt-1 text-[13px]"><div><b>' + done + '</b> of ' + es.length + ' done</div>'
    + (np ? '<div style="color:#B42318;font-weight:700;">' + np + ' not accepted</div>' : '') + '</div>'
    + '<div class="vet-prog"><div style="width:' + pct + '%"></div></div></div>';
}

function vetTtWhen(t) {
  const parts = [];
  const d = String(vf(t, 'Day1Key') || '');
  if (d) parts.push(formatDayKey(d));
  if (vf(t, 'StartTime')) parts.push(vf(t, 'StartTime'));
  const ring = String(vf(t, 'RingName') || '').trim();
  if (ring && ring !== 'No ring') parts.push(ring);
  return parts.join(' · ');
}

function vetXcRow(x) {
  const { t, e, s } = x;
  const bn = vf(e, 'BackNo');
  const reads = s.readings.map((r, i) => r ? ['0-2', '10', '20'][i] + ': ' + (r.t != null ? Number(r.t).toFixed(1) + '°' : '–') + ' ' + (r.hr != null ? r.hr : '–') : '').filter(Boolean).join(' · ');
  let pill, cls = '';
  if (s.stage === 'done') pill = s.outcome === 'REFER' ? '<span class="vet-pill vp-np">Referred</span>' : '<span class="vet-pill vp-ok">OK</span>';
  else if (s.stage === 'coming') pill = '<span class="vet-pill vp-wd">On course</span>';
  else if (s.high) { pill = '<span class="vet-pill vp-np">High</span>'; cls = ' alert'; }
  else if (s.overdue) { pill = '<span class="vet-pill vp-held">Due</span>'; cls = ' held'; }
  else pill = '<span class="vet-pill vp-todo">' + (s.readings[0] ? 'Watching' : 'Due') + '</span>';
  const line = s.stage === 'coming' ? 'On course' + (vf(e, 'XcStart') != null ? ' · started ' + secToHhmm(vf(e, 'XcStart')) : '')
    : s.stage === 'done' ? (s.outcome === 'REFER' ? 'Referred to treating vet' : 'OK') + (s.finish != null || vf(e, 'XcFinish') != null ? ' · finished ' + secToHhmm(vf(e, 'XcFinish')) : '')
    : (s.finish != null ? 'Finished ' + secToHhmm(s.finish) + ' · ' : '') + (s.overdue ? '<b style="color:#B42318">' + escapeHtml(s.due) + '</b>' : escapeHtml(s.due));
  return '<div class="card vet-row p-2.5 flex items-center gap-3' + cls + '" data-vetxc="' + entityId(vf(e, 'EntryID')) + '"'
    + (s.stage === 'coming' ? '' : ' onclick="openVetXc(' + entityId(vf(t, 'TimeTableID')) + ',' + entityId(vf(e, 'EntryID')) + ')"') + '>'
    + '<div class="bn-badge">' + (bn ? bn : '–') + '</div>'
    + '<div class="flex-1 min-w-0"><div class="font-bold text-[14px] truncate">' + escapeHtml(vetHorse(e) || 'No horse') + '</div>'
    + '<div class="text-[12px] text-[#6B6A65] truncate">' + escapeHtml(vetEntryName(e)) + '</div>'
    + '<div class="text-[12px] text-[#4A4943]">' + line + '</div>'
    + (reads ? '<div class="text-[12px] text-[#6B6A65]">' + escapeHtml(reads) + '</div>' : '') + '</div>' + pill + '</div>';
}

function vetFilteredCalls(f) {
  const today = nzTodayKey();
  return vetCalls().filter(c => f === 'all' || (f === 'open' ? !vf(c, 'Closed') : dayOfNz(vf(c, 'CallAtNz')) === today))
    .slice().sort((a, b) => (!!vf(a, 'Closed') - !!vf(b, 'Closed')) || String(vf(b, 'CallAtNz') || '').localeCompare(String(vf(a, 'CallAtNz') || '')));
}

function vetCallHorse(c) {
  const name = String(vf(c, 'HorseName') || '').trim();
  return name || String(vf(c, 'HorseText') || '').trim() || 'Unknown horse';
}

function vetCallCard(c) {
  const id = entityId(vf(c, 'VetRecordID'));
  const bn = vf(c, 'BackNo');
  const out = String(vf(c, 'Outcome') || 'Open');
  const pill = out === 'Open' ? '<span class="vet-pill vp-np">Open</span>'
    : out === 'Withdrawn' ? '<span class="vet-pill vp-wd">Withdrawn</span>'
    : out === 'Referred to clinic' ? '<span class="vet-pill vp-held">Referred</span>' : '<span class="vet-pill vp-ok">' + escapeHtml(out) + '</span>';
  const what = [vf(c, 'Location'), vf(c, 'Reason')].map(s => String(s || '').trim()).filter(Boolean).join(' · ');
  const lines = String(vf(c, 'Comment') || '').split('\n').filter(Boolean);
  const last = lines.length ? lines[lines.length - 1] : '';
  const by = [hhmmOf(vf(c, 'CallAtNz')), vf(c, 'CalledBy') ? 'Called by ' + vf(c, 'CalledBy') : '', vf(c, 'TreatingVet') ? 'Treating vet ' + vf(c, 'TreatingVet') : '']
    .filter(Boolean).join(' · ');
  const pending = id <= 0;
  return '<div class="card vet-row p-3' + (out === 'Open' ? ' alert' : '') + '" data-vetcall="' + id + '"'
    + (pending ? '' : ' onclick="openVetCall(' + id + ')"') + '>'
    + '<div class="flex items-center gap-3"><div class="bn-badge"' + (bn ? '' : ' style="background:#EEF0F3;color:#667085"') + '>' + (bn ? bn : '?') + '</div>'
    + '<div class="flex-1 min-w-0"><div class="font-bold text-[15px] truncate">' + escapeHtml(vetCallHorse(c)) + '</div>'
    + '<div class="text-[12px] text-[#6B6A65] truncate">' + escapeHtml(String(vf(c, 'RiderName') || '').trim() || (bn ? '' : 'Not entered at this event')) + '</div></div>'
    + pill + '</div>'
    + (what ? '<div class="text-[13px] mt-1.5"><b>' + escapeHtml(what) + '</b></div>' : '')
    + (last ? '<div class="text-[12.5px] text-[#4A4943] mt-0.5">' + escapeHtml(last) + '</div>' : '')
    + '<div class="text-[11.5px] text-[#6B6A65] mt-0.5">' + escapeHtml(by) + (pending ? ' · waiting to send' : '') + '</div></div>';
}

// ----- one inspection timetable -----

window.openVetTimetable = function (ttId) {
  vet.ttId = entityId(ttId);
  vet.ttQuery = '';
  vet.ttFilter = 'all';
  const s = document.getElementById('vettt-search');
  if (s) s.value = '';
  showScreen('vettt');
  try {
    if (!window._fromPopState) history.pushState({ screen: 'vettt', ts: Date.now() }, '', screenHistoryUrl('vettt'));
  } catch (_) {}
  renderVetTimetable();
};

window.closeVetTimetable = function () {
  showScreen('vet');
  renderVet();
};

window.setVetTtFilter = function (f) { vet.ttFilter = f; renderVetTimetable(); };
window.onVetTtSearch = function () {
  const s = document.getElementById('vettt-search');
  vet.ttQuery = s ? s.value : '';
  renderVetTimetable();
};

function vetInspRow(t, e) {
  const r = vetInspResult(t, e);
  const rec = vetRec(1, vf(t, 'TimeTableID'), vf(e, 'EntryID'));
  const heldAt = r === 'H' && rec ? hhmmOf(vf(rec, 'Result1AtNz')) : '';
  const yards = (vf(e, 'YardNos') || []).map(String).filter(Boolean);
  const sub = [vetEntryName(e), vf(e, 'ClassNo') ? 'Class ' + vf(e, 'ClassNo') : '', yards.length ? 'Yard ' + yards.join(', ') : ''].filter(Boolean).join(' · ');
  const bn = vf(e, 'BackNo');
  return '<div class="card vet-row p-2.5 flex items-center gap-3' + (r === 'H' ? ' held' : '') + '" data-vetentry="' + entityId(vf(e, 'EntryID'))
    + '" onclick="openVetInspection(' + entityId(vf(t, 'TimeTableID')) + ',' + entityId(vf(e, 'EntryID')) + ')">'
    + '<div class="bn-badge">' + (bn ? bn : '–') + '</div>'
    + '<div class="flex-1 min-w-0"><div class="font-bold text-[14px] truncate">' + escapeHtml(vetHorse(e) || 'No horse') + '</div>'
    + '<div class="text-[12px] text-[#6B6A65] truncate">' + escapeHtml(sub) + '</div></div>'
    + vetResultPill(r, heldAt) + '</div>';
}

function renderVetTimetable() {
  const t = vetTt(vet.ttId);
  const listEl = document.getElementById('vettt-list');
  if (!listEl) return;
  const title = document.getElementById('vettt-title');
  const sub = document.getElementById('vettt-sub');
  if (!t) { listEl.innerHTML = '<div class="card p-4 text-sm text-[#6B6A65]">This inspection is no longer in the timetable.</div>'; return; }
  const es = vetEntries(t).slice();
  const res = es.map(e => ({ e, r: vetInspResult(t, e) }));
  const done = res.filter(x => x.r && x.r !== 'H').length;
  if (title) title.textContent = vf(t, 'Title') || 'Inspection';
  if (sub) sub.textContent = [vetTtWhen(t), done + ' / ' + es.length].filter(Boolean).join(' · ');
  const held = res.filter(x => x.r === 'H');
  const todo = res.filter(x => !x.r);
  const fin = res.filter(x => x.r && x.r !== 'H');
  const chips = document.getElementById('vettt-chips');
  if (chips) chips.innerHTML = vetChip('To do (' + todo.length + ')', vet.ttFilter === 'todo', "setVetTtFilter('todo')")
    + vetChip('Held (' + held.length + ')', vet.ttFilter === 'held', "setVetTtFilter('held')")
    + vetChip('All (' + es.length + ')', vet.ttFilter === 'all', "setVetTtFilter('all')");
  const q = String(vet.ttQuery || '').trim().toLowerCase();
  const match = (x) => {
    if (!q) return true;
    if (/^\d+$/.test(q)) return String(vf(x.e, 'BackNo') || '').startsWith(q);
    return vetHorse(x.e).toLowerCase().includes(q) || vetEntryName(x.e).toLowerCase().includes(q);
  };
  const sec = (label, list) => list.filter(match).length ? '<div class="vet-grp">' + label + '</div>' + list.filter(match).map(x => vetInspRow(t, x.e)).join('') : '';
  let html = '';
  if (vet.ttFilter !== 'todo') html += sec('Held: to re-present', held);
  if (vet.ttFilter !== 'held') html += sec(vet.ttFilter === 'all' ? 'To do' : 'Next up', todo);
  if (vet.ttFilter === 'all') html += sec('Done', fin);
  listEl.innerHTML = html || '<div class="card p-4 text-sm text-[#6B6A65]">' + (q ? 'Nothing matches "' + escapeHtml(vet.ttQuery.trim()) + '".' : 'No horses here.') + '</div>';
}

// ----- record sheet (modal) -----

function openVetModal(title) {
  const m = document.getElementById('vet-modal');
  const tl = document.getElementById('vet-modal-title');
  if (tl) tl.textContent = title;
  if (m) { m.classList.remove('hidden'); m.classList.add('flex'); }
}
window.closeVetModal = function () {
  try { stopVoiceIfRunning(); } catch (_) {}
  const m = document.getElementById('vet-modal');
  if (m) { m.classList.add('hidden'); m.classList.remove('flex'); }
  vetForm = null;
};

function vetCommentsHtml(text) {
  const lines = String(text || '').split('\n').filter(Boolean);
  if (!lines.length) return '';
  return '<div class="f-label">Earlier comments</div>' + lines.map(l => '<div class="med-comment">' + escapeHtml(l) + '</div>').join('');
}
function vetCommentBox(label) {
  return '<div class="flex items-center justify-between"><div class="f-label">' + escapeHtml(label) + '</div>'
    + '<button type="button" id="vet-voice-btn" class="tt-title-btn" onclick="startVoiceToText(\'vet-comment\', \'vet-voice-btn\')">Voice</button></div>'
    + '<textarea id="vet-comment" rows="3" class="f-input" maxlength="2000" oninput="vetForm && (vetForm.comment = this.value)">'
    + escapeHtml((vetForm && vetForm.comment) || '') + '</textarea>';
}
function vetHorseHead(e, extra) {
  const bn = vf(e, 'BackNo');
  return '<div class="flex items-center gap-3 mt-1 mb-1"><div class="bn-badge" style="font-size:18px;">' + (bn ? bn : '–') + '</div>'
    + '<div class="min-w-0"><div class="font-bold text-[16px]">' + escapeHtml(vetHorse(e) || 'No horse') + '</div>'
    + '<div class="text-[12px] text-[#6B6A65]">' + escapeHtml([vetEntryName(e), extra].filter(Boolean).join(' · ')) + '</div></div></div>';
}

window.openVetInspection = function (ttId, entryId) {
  const t = vetTt(ttId), e = t && vetEntry(t, entryId);
  if (!t || !e) return;
  const rec = vetRec(1, ttId, entryId);
  vetForm = { kind: 'insp', ttId: entityId(ttId), entryId: entityId(entryId),
    idc: rec ? !!vf(rec, 'IdChecked') : false, vacc: rec ? !!vf(rec, 'VaccChecked') : false,
    r1: rec ? String(vf(rec, 'Result1') || '') : (vetInspResult(t, e) || ''), r2: rec ? String(vf(rec, 'Result2') || '') : '',
    comment: '', saving: false, error: '' };
  openVetModal(vf(t, 'Title') || 'Inspection');
  renderVetInspForm();
};

window.vetSet = function (field, value) {
  if (!vetForm) return;
  const box = document.getElementById('vet-comment');
  if (box) vetForm.comment = box.value;
  vetCaptureInputs();
  if (typeof vetForm[field] === 'boolean') vetForm[field] = !vetForm[field];
  else vetForm[field] = vetForm[field] === value && field !== 'outcome' ? '' : value;
  if (field === 'r1' && vetForm.r1 !== 'H') vetForm.r2 = '';
  if (vetForm.kind === 'insp') renderVetInspForm();
  else if (vetForm.kind === 'xc') renderVetXcForm();
  else renderVetCallForm();
};

function renderVetInspForm() {
  const f = vetForm, body = document.getElementById('vet-modal-body');
  if (!f || !body) return;
  const t = vetTt(f.ttId), e = t && vetEntry(t, f.entryId);
  if (!e) return;
  const rec = vetRec(1, f.ttId, f.entryId);
  const yards = (vf(e, 'YardNos') || []).join(', ');
  const btn = (r, field) => '<button type="button" class="vet-res ' + r.cls + (f[field] === r.code ? ' on' : '') + '" onclick="vetSet(\'' + field + '\',\'' + r.code + '\')">' + r.label + '</button>';
  const at1 = rec && vf(rec, 'Result1AtNz') ? ' · ' + hhmmOf(vf(rec, 'Result1AtNz')) : '';
  let html = vetHorseHead(e, [vf(e, 'ClassNo') ? 'Class ' + vf(e, 'ClassNo') : '', yards ? 'Yard ' + yards : ''].filter(Boolean).join(' · '))
    + '<label class="vet-tick"><input type="checkbox"' + (f.idc ? ' checked' : '') + ' onchange="vetSet(\'idc\')"> Horse ID / passport checked</label>'
    + (vf(t, 'Arrival') ? '<label class="vet-tick"><input type="checkbox"' + (f.vacc ? ' checked' : '') + ' onchange="vetSet(\'vacc\')"> Vaccinations current</label>' : '')
    + '<div class="f-label">' + (vf(t, 'Arrival') ? 'Result' : '1st presentation') + at1 + '</div>'
    + '<div class="grid grid-cols-2 gap-2">' + VET_RESULTS.map(r => btn(r, 'r1')).join('') + '</div>';
  if (f.r1 === 'H') {
    html += '<div class="f-label">Re-inspection (holding box)</div><div class="grid grid-cols-2 gap-2">'
      + VET_RESULTS.filter(r => r.code === 'A' || r.code === 'NP').map(r => btn(r, 'r2')).join('') + '</div>';
  }
  html += vetCommentsHtml(rec && vf(rec, 'Comment')) + vetCommentBox(rec && vf(rec, 'Comment') ? 'Add a comment' : 'Comments')
    + (vf(t, 'WritesResults') ? '<div class="text-[11.5px] text-[#6B6A65] mt-2">The final result goes into the results: Not accepted = V, Withdrawn = W.</div>' : '')
    + (rec && vf(rec, 'UpdatedBy') ? '<div class="text-[11.5px] text-[#6B6A65] mt-1">Last saved by ' + escapeHtml(vf(rec, 'UpdatedBy')) + ' ' + escapeHtml(hhmmOf(vf(rec, 'UpdatedAtNz'))) + '</div>'
      : rec && vf(rec, 'CreatedBy') ? '<div class="text-[11.5px] text-[#6B6A65] mt-1">Recorded by ' + escapeHtml(vf(rec, 'CreatedBy')) + '</div>' : '')
    + (f.error ? '<div class="text-[13px] text-[#B42318] font-semibold mt-2">' + escapeHtml(f.error) + '</div>' : '')
    + '<button type="button" class="vet-save mt-3" onclick="saveVetInspection()"' + (f.saving ? ' disabled' : '') + '>' + (f.saving ? 'Saving…' : 'Save') + '</button>';
  body.innerHTML = html;
}

/** Puts a just-saved record into the lists straight away (also with no signal); the next load replaces it. */
function vetApplyLocal(kind, body, id) {
  const ev = entityId(body.EventNo);
  if (ev !== vet.eventNo) return;
  const name = signedInName();
  const now = (nzTodayKey() + ' ' + nowHHMM());
  const line = String(body.Comment || '').trim() ? nowHHMM() + ' ' + name + ': ' + String(body.Comment).trim() : '';
  let rec;
  if (kind === 3) {
    const bid = entityId(body.VetRecordID);
    rec = vet.records.find(r => vf(r, 'Kind') === 3
      && ((bid !== 0 && entityId(vf(r, 'VetRecordID')) === bid) || (!!body.ClientId && vf(r, 'ClientId') === body.ClientId)));
  } else {
    rec = vetRec(kind, body.TimeTableID, body.EntryID);
  }
  if (!rec) {
    rec = { Kind: kind, VetRecordID: id || 0, TimeTableID: body.TimeTableID || 0, EntryID: body.EntryID || 0, Comment: '', CreatedBy: name,
      CreatedAtNz: now, CallAtNz: now, ClientId: body.ClientId || '' };
    vet.records.push(rec);
  }
  const set = (k, v) => { rec[k] = v; const lc = k.charAt(0).toLowerCase() + k.slice(1); if (lc in rec) rec[lc] = v; };
  if (kind === 1) {
    const fin = body.Result1 === 'H' ? (body.Result2 || 'H') : (body.Result1 || '');
    if (body.Result1 && body.Result1 !== vf(rec, 'Result1')) set('Result1AtNz', now);
    set('IdChecked', !!body.IdChecked); set('VaccChecked', !!body.VaccChecked); set('Result1', body.Result1 || '');
    set('Result2', body.Result2 || ''); set('FinalResult', fin);
  } else if (kind === 2) {
    [1, 2, 3].forEach(i => {
      const had = vf(rec, 'Temp' + i) != null || vf(rec, 'Hr' + i) != null;
      set('Temp' + i, body['Temp' + i]); set('Hr' + i, body['Hr' + i]);
      if (!had && (body['Temp' + i] != null || body['Hr' + i] != null)) set('Reading' + i + 'AtNz', now);
    });
    set('XcOutcome', body.Outcome || ''); set('Tags', body.Tags || '');
  } else {
    ['Location', 'Reason', 'CalledBy', 'TreatingVet', 'Outcome', 'HorseText', 'BackNo', 'EntryID'].forEach(k => set(k, body[k]));
    set('HorseName', body._horseName || ''); set('RiderName', body._riderName || '');
    set('Closed', (body.Outcome || 'Open') !== 'Open');
    if (id) set('VetRecordID', id);
  }
  if (line) set('Comment', (String(vf(rec, 'Comment') || '') ? vf(rec, 'Comment') + '\n' : '') + line);
  set('UpdatedBy', name); set('UpdatedAtNz', now);
  saveCachedVet();
}

/** After a load, saves still waiting in the outbox are put back on top of the server's lists. */
function applyQueuedVetSaves() {
  readOutbox().filter(x => x.kind === 'vet' && entityId(x.eventNo) === vet.eventNo).forEach(x => {
    const kind = /inspection/.test(x.path) ? 1 : /\/xc/.test(x.path) ? 2 : 3;
    try { vetApplyLocal(kind, x.body, 0); } catch (_) {}
  });
}

async function vetPost(kind, path, body, label) {
  const f = vetForm;
  if (f) { f.saving = true; f.error = ''; }
  const send = Object.assign({}, body);
  delete send._horseName; delete send._riderName;
  const r = await postOrQueue('vet', path, send, label);
  if (f) f.saving = false;
  if (!r.ok) {
    if (f) f.error = r.error;
    return false;
  }
  vetApplyLocal(kind, body, r.res ? entityId(r.res.vetRecordId) : 0);
  if (!r.queued) loadVet(false);
  renderOutboxNotes();
  return true;
}

window.saveVetInspection = async function () {
  const f = vetForm;
  if (!f || f.saving) return;
  const box = document.getElementById('vet-comment');
  if (box) f.comment = box.value;
  if (!f.r1 && !String(f.comment || '').trim() && !f.idc && !f.vacc) { f.error = 'Pick a result first.'; renderVetInspForm(); return; }
  const t = vetTt(f.ttId), e = t && vetEntry(t, f.entryId);
  renderVetInspForm();
  const ok = await vetPost(1, '/api/vet/inspection', {
    EventNo: vet.eventNo, TimeTableID: f.ttId, EntryID: f.entryId, IdChecked: !!f.idc, VaccChecked: !!f.vacc,
    Result1: f.r1 || null, Result2: f.r1 === 'H' ? (f.r2 || null) : null, Comment: f.comment || '',
    ClientAtUtc: new Date().toISOString(), ClientId: newClientId('vi')
  }, 'Inspection #' + ((e && vf(e, 'BackNo')) || ''));
  if (!ok) { renderVetInspForm(); return; }
  window.closeVetModal();
  renderVetAll();
};

// ----- XC recovery sheet -----

window.openVetXc = function (ttId, entryId) {
  const t = vetTt(ttId), e = t && vetEntry(t, entryId);
  if (!t || !e) return;
  const rec = vetRec(2, ttId, entryId);
  const g = (k) => rec && vf(rec, k) != null ? String(vf(rec, k)) : '';
  vetForm = { kind: 'xc', ttId: entityId(ttId), entryId: entityId(entryId),
    t1: g('Temp1'), h1: g('Hr1'), t2: g('Temp2'), h2: g('Hr2'), t3: g('Temp3'), h3: g('Hr3'),
    tags: rec ? String(vf(rec, 'Tags') || '').split(',').map(s => s.trim()).filter(Boolean) : [],
    comment: '', saving: false, error: '' };
  openVetModal('#' + (vf(e, 'BackNo') || '') + ' ' + (vetHorse(e) || 'XC recovery'));
  renderVetXcForm();
};

function vetCaptureInputs() {
  const f = vetForm;
  if (!f) return;
  if (f.kind === 'xc') ['t1', 'h1', 't2', 'h2', 't3', 'h3'].forEach(k => { const el = document.getElementById('vet-' + k); if (el) f[k] = el.value; });
  if (f.kind === 'call') {
    const tv = document.getElementById('vet-treating'); if (tv) f.treating = tv.value;
    const fence = document.getElementById('vet-fence'); if (fence) f.fence = fence.value;
    const ht = document.getElementById('vet-horsetext'); if (ht) f.horseText = ht.value;
    const hs = document.getElementById('vet-horse-search'); if (hs) f.horseQuery = hs.value;
  }
}

window.vetToggleTag = function (tag) {
  const f = vetForm;
  if (!f) return;
  const box = document.getElementById('vet-comment'); if (box) f.comment = box.value;
  vetCaptureInputs();
  f.tags = f.tags.includes(tag) ? f.tags.filter(x => x !== tag) : f.tags.concat([tag]);
  renderVetXcForm();
};

function renderVetXcForm() {
  const f = vetForm, body = document.getElementById('vet-modal-body');
  if (!f || !body) return;
  const t = vetTt(f.ttId), e = t && vetEntry(t, f.entryId);
  if (!e) return;
  const rec = vetRec(2, f.ttId, f.entryId);
  const fin = vf(e, 'XcFinish');
  const row = (i, label) => {
    const tv = f['t' + i], hv = f['h' + i];
    const hiT = tv !== '' && Number(tv) >= VET_HIGH_TEMP, hiH = hv !== '' && i > 1 && Number(hv) >= VET_HIGH_HR;
    const at = rec ? hhmmOf(vf(rec, 'Reading' + i + 'AtNz')) : '';
    return '<tr><td class="py-1.5 pr-2"><b>' + label + '</b><div class="text-[11px] text-[#6B6A65]">' + (at || (fin != null ? 'at ' + secToHhmm(Number(fin) + [60, 600, 1200][i - 1]) : '')) + '</div></td>'
      + '<td class="py-1.5 pr-2"><input id="vet-t' + i + '" class="vet-read' + (hiT ? ' high' : '') + '" inputmode="decimal" placeholder="°C" value="' + escapeHtml(tv) + '"></td>'
      + '<td class="py-1.5"><input id="vet-h' + i + '" class="vet-read' + (hiH ? ' high' : '') + '" inputmode="numeric" placeholder="bpm" value="' + escapeHtml(hv) + '"></td></tr>';
  };
  body.innerHTML = '<div class="text-[12px] text-[#6B6A65] mb-1">' + escapeHtml([vetEntryName(e), fin != null ? 'finished ' + secToHhmm(fin) : ''].filter(Boolean).join(' · ')) + '</div>'
    + '<table class="w-full"><tr class="text-[11px] text-[#6B6A65]"><th class="text-left font-semibold"></th><th class="text-left font-semibold">Temp °C</th><th class="text-left font-semibold">HR bpm</th></tr>'
    + row(1, '0-2 min') + row(2, '10 min') + row(3, '20 min') + '</table>'
    + '<div class="flex flex-wrap gap-2 mt-2">' + VET_XC_TAGS.map(tag => '<button type="button" class="vet-chip' + (f.tags.includes(tag) ? ' on' : '') + '" onclick="vetToggleTag(\'' + tag.replace(/'/g, "\\'") + '\')">' + escapeHtml(tag) + '</button>').join('') + '</div>'
    + vetCommentsHtml(rec && vf(rec, 'Comment')) + vetCommentBox(rec && vf(rec, 'Comment') ? 'Add a comment' : 'Comments')
    + (f.error ? '<div class="text-[13px] text-[#B42318] font-semibold mt-2">' + escapeHtml(f.error) + '</div>' : '')
    + '<button type="button" class="vet-save mt-3" onclick="saveVetXc(\'\')"' + (f.saving ? ' disabled' : '') + '>' + (f.saving ? 'Saving…' : 'Save reading') + '</button>'
    + '<div class="grid grid-cols-2 gap-2 mt-2">'
    + '<button type="button" class="vet-res ok" onclick="saveVetXc(\'OK\')">OK to leave</button>'
    + '<button type="button" class="vet-res np" onclick="saveVetXc(\'REFER\')">Refer to treating vet</button></div>'
    + '<div class="text-[11.5px] text-[#6B6A65] mt-2">Refer to treating vet also opens a vet call for this horse.</div>';
}

function vetNum(v, int) {
  const s = String(v == null ? '' : v).trim().replace(',', '.');
  if (!s) return null;
  const n = int ? parseInt(s, 10) : Math.round(parseFloat(s) * 10) / 10;
  return Number.isFinite(n) ? n : NaN;
}

window.saveVetXc = async function (outcome) {
  const f = vetForm;
  if (!f || f.saving) return;
  const box = document.getElementById('vet-comment'); if (box) f.comment = box.value;
  vetCaptureInputs();
  const body = { EventNo: vet.eventNo, TimeTableID: f.ttId, EntryID: f.entryId, Tags: f.tags.join(', '), Outcome: outcome || '',
    Comment: f.comment || '', ClientAtUtc: new Date().toISOString(), ClientId: newClientId('vx') };
  for (const i of [1, 2, 3]) {
    const tv = vetNum(f['t' + i], false), hv = vetNum(f['h' + i], true);
    if (Number.isNaN(tv) || Number.isNaN(hv)) { f.error = 'Check the numbers for the ' + ['0-2', '10', '20'][i - 1] + ' min reading.'; renderVetXcForm(); return; }
    if (tv != null && (tv < 34 || tv > 44)) { f.error = 'Temperature ' + tv + ' looks wrong (34 to 44 °C).'; renderVetXcForm(); return; }
    if (hv != null && (hv < 20 || hv > 250)) { f.error = 'Heart rate ' + hv + ' looks wrong (20 to 250).'; renderVetXcForm(); return; }
    body['Temp' + i] = tv; body['Hr' + i] = hv;
  }
  if (!outcome && body.Temp1 == null && body.Hr1 == null && body.Temp2 == null && body.Hr2 == null && body.Temp3 == null && body.Hr3 == null && !body.Comment.trim()) {
    f.error = 'Type a reading first.'; renderVetXcForm(); return;
  }
  const t = vetTt(f.ttId), e = t && vetEntry(t, f.entryId);
  renderVetXcForm();
  const ok = await vetPost(2, '/api/vet/xc', body, 'XC recovery #' + ((e && vf(e, 'BackNo')) || ''));
  if (!ok) { renderVetXcForm(); return; }
  window.closeVetModal();
  renderVetAll();
  if (outcome === 'REFER' && e) {
    const r = vetRec(2, f.ttId, f.entryId);
    const reads = r ? [1, 2, 3].map(i => vf(r, 'Temp' + i) != null || vf(r, 'Hr' + i) != null
      ? ['0-2', '10', '20'][i - 1] + ' min ' + (vf(r, 'Temp' + i) ?? '–') + '° ' + (vf(r, 'Hr' + i) ?? '–') : '').filter(Boolean).join(', ') : '';
    window.openVetCall(0, { entryId: vf(e, 'EntryID'), backNo: vf(e, 'BackNo'), horse: vetHorse(e), rider: vetEntryName(e),
      place: 'XC finish', comment: 'Referred from XC recovery' + (reads ? ': ' + reads : '') + '.' });
  }
};

// ----- vet call sheet -----

function vetAllHorses() {
  const list = [];
  (vet.riders || []).forEach(r => {
    const name = [riderFirstName(r), riderSurname(r)].filter(Boolean).join(' ');
    riderEntries(r).forEach(e => {
      const horseId = entityId(vf(e, 'HorseAutoID'));
      if (!horseId) return;
      const entryId = entityId(vf(e, 'EntryID'));
      if (list.some(x => x.entryId === entryId)) return;
      list.push({ entryId, backNo: vf(e, 'BackNo') || 0, horse: String(vf(e, 'HorseName') || '').trim(), rider: name,
        yards: (vf(e, 'YardNos') || []).map(String) });
    });
  });
  return list.sort((a, b) => (a.backNo || 1e9) - (b.backNo || 1e9));
}

window.openVetCall = function (id, preset) {
  const c = id ? vetCalls().find(x => entityId(vf(x, 'VetRecordID')) === entityId(id)) : null;
  const p = preset || {};
  const loc = c ? String(vf(c, 'Location') || '') : (p.place || '');
  const fenceM = /^XC fence\s*(.*)$/.exec(loc);
  vetForm = { kind: 'call', id: c ? entityId(vf(c, 'VetRecordID')) : 0, clientId: newClientId('vc'),
    entryId: c ? entityId(vf(c, 'EntryID')) : entityId(p.entryId), backNo: c ? vf(c, 'BackNo') || 0 : p.backNo || 0,
    horse: c ? String(vf(c, 'HorseName') || '') : p.horse || '', rider: c ? String(vf(c, 'RiderName') || '') : p.rider || '',
    unknown: c ? !entityId(vf(c, 'EntryID')) : false, horseText: c ? String(vf(c, 'HorseText') || '') : '', picking: !c && !p.entryId,
    horseQuery: '', place: fenceM ? 'XC fence' : loc, fence: fenceM ? fenceM[1] : '',
    reason: c ? String(vf(c, 'Reason') || '') : '', calledBy: c ? String(vf(c, 'CalledBy') || '') : '',
    treating: c ? String(vf(c, 'TreatingVet') || '') : '', outcome: c ? String(vf(c, 'Outcome') || 'Open') : 'Open',
    comment: p.comment || '', saving: false, error: '' };
  openVetModal(c ? 'Vet call' : 'New vet call');
  renderVetCallForm();
  if (vetForm.picking) setTimeout(() => { try { document.getElementById('vet-horse-search').focus(); } catch (_) {} }, 60);
};

window.vetPickHorse = function (entryId) {
  const f = vetForm;
  if (!f) return;
  const box = document.getElementById('vet-comment'); if (box) f.comment = box.value;
  vetCaptureInputs();
  if (entryId === -1) { Object.assign(f, { unknown: true, entryId: 0, backNo: 0, horse: '', rider: '', picking: false }); }
  else if (entryId === 0) { f.picking = true; f.horseQuery = ''; }
  else {
    const h = vetAllHorses().find(x => x.entryId === entityId(entryId));
    if (h) Object.assign(f, { unknown: false, entryId: h.entryId, backNo: h.backNo, horse: h.horse, rider: h.rider, picking: false, horseText: '' });
  }
  renderVetCallForm();
  if (f.picking) setTimeout(() => { try { document.getElementById('vet-horse-search').focus(); } catch (_) {} }, 30);
};

window.onVetHorseSearch = function () {
  const f = vetForm;
  const el = document.getElementById('vet-horse-search');
  if (!f || !el) return;
  f.horseQuery = el.value;
  const out = document.getElementById('vet-horse-results');
  if (out) out.innerHTML = vetHorseResults(f.horseQuery);
};

function vetHorseResults(q) {
  q = String(q || '').trim().toLowerCase();
  if (!q) return '<div class="text-[12px] text-[#6B6A65] py-1">Type a back number, horse name or yard number.</div>';
  const nq = q.replace(/\s+/g, '');
  const list = vetAllHorses().filter(h => (/^\d+$/.test(q) && String(h.backNo).startsWith(q))
    || h.horse.toLowerCase().includes(q) || h.yards.some(y => normYard(y).startsWith(nq))).slice(0, 8);
  if (!list.length) return '<div class="text-[12px] text-[#6B6A65] py-1">No horse matches.' + (vet.riders.length ? '' : ' (The horse list loads with signal.)') + '</div>';
  return list.map(h => '<button type="button" class="card w-full text-left p-2 mt-1 flex items-center gap-2" onclick="vetPickHorse(' + h.entryId + ')">'
    + '<span class="bn-badge">' + (h.backNo || '–') + '</span><span class="min-w-0"><span class="font-bold block truncate">' + escapeHtml(h.horse) + '</span>'
    + '<span class="text-[12px] text-[#6B6A65] block truncate">' + escapeHtml([h.rider, h.yards.length ? 'Yard ' + h.yards.join(', ') : ''].filter(Boolean).join(' · ')) + '</span></span></button>').join('');
}

function renderVetCallForm() {
  const f = vetForm, body = document.getElementById('vet-modal-body');
  if (!f || !body) return;
  const c = f.id ? vetCalls().find(x => entityId(vf(x, 'VetRecordID')) === f.id) : null;
  const chips = (list, field) => '<div class="flex flex-wrap gap-2">' + list.map(v => '<button type="button" class="vet-chip' + (f[field] === v ? ' on' : '')
    + '" onclick="vetSet(\'' + field + '\',\'' + v.replace(/'/g, "\\'") + '\')">' + escapeHtml(v === 'XC fence' ? 'XC fence…' : v) + '</button>').join('') + '</div>';
  let horse;
  if (f.picking) {
    horse = '<input type="search" id="vet-horse-search" class="f-input" placeholder="Back no, horse or yard" autocomplete="off" autocapitalize="none" oninput="onVetHorseSearch()" value="' + escapeHtml(f.horseQuery) + '">'
      + '<div id="vet-horse-results">' + vetHorseResults(f.horseQuery) + '</div>'
      + '<button type="button" class="text-[13px] font-semibold underline mt-2" style="color:#1E3A5F" onclick="vetPickHorse(-1)">Horse not at this event</button>';
  } else if (f.unknown) {
    horse = '<input id="vet-horsetext" class="f-input" maxlength="100" placeholder="Describe the horse (e.g. bay pony in the float park)" value="' + escapeHtml(f.horseText) + '">'
      + '<button type="button" class="text-[13px] font-semibold underline mt-1" style="color:#1E3A5F" onclick="vetPickHorse(0)">Pick an entered horse</button>';
  } else {
    horse = '<div class="card p-2 flex items-center gap-2"><span class="bn-badge">' + (f.backNo || '–') + '</span><span class="flex-1 min-w-0"><span class="font-bold block truncate">'
      + escapeHtml(f.horse || 'Horse') + '</span><span class="text-[12px] text-[#6B6A65] block truncate">' + escapeHtml(f.rider) + '</span></span>'
      + '<button type="button" class="text-[13px] font-semibold underline" style="color:#1E3A5F" onclick="vetPickHorse(0)">Change</button></div>';
  }
  const places = (vet.hasXc ? VET_CALL_PLACES_XC : []).concat(VET_CALL_PLACES);
  const calledBy = VET_CALLED_BY.filter(v => vet.hasXc || v !== 'Fence judge');
  body.innerHTML = (c ? '<div class="text-[12px] text-[#6B6A65]">' + escapeHtml(['Called ' + hhmmOf(vf(c, 'CallAtNz')), vf(c, 'CreatedBy') ? 'recorded by ' + vf(c, 'CreatedBy') : ''].filter(Boolean).join(' · ')) + '</div>' : '')
    + '<div class="f-label">Horse</div>' + horse
    + '<div class="f-label">Where</div>' + chips(places, 'place')
    + (f.place === 'XC fence' ? '<input id="vet-fence" class="f-input mt-2" inputmode="numeric" maxlength="10" placeholder="Fence number" value="' + escapeHtml(f.fence) + '">' : '')
    + '<div class="f-label">Why</div>' + chips(VET_CALL_REASONS, 'reason')
    + '<div class="f-label">Called by</div>' + chips(calledBy, 'calledBy')
    + '<div class="f-label">Treating vet</div><input id="vet-treating" class="f-input" maxlength="100" placeholder="Name (if a treating vet came)" value="' + escapeHtml(f.treating) + '">'
    + '<div class="f-label">Outcome</div>' + chips(VET_CALL_OUTCOMES, 'outcome')
    + (f.outcome === 'Withdrawn' ? '<div class="text-[12px] text-amber-900 bg-amber-50 border border-amber-200 rounded-xl px-3 py-2 mt-2">The app does not withdraw the entry in the results. Tell the office so they withdraw it in Access.</div>' : '')
    + vetCommentsHtml(c && vf(c, 'Comment')) + vetCommentBox(c ? 'Add an update' : 'Notes')
    + (f.error ? '<div class="text-[13px] text-[#B42318] font-semibold mt-2">' + escapeHtml(f.error) + '</div>' : '')
    + '<button type="button" class="vet-save mt-3" onclick="saveVetCall()"' + (f.saving ? ' disabled' : '') + '>' + (f.saving ? 'Saving…' : 'Save call') + '</button>';
}

window.saveVetCall = async function () {
  const f = vetForm;
  if (!f || f.saving) return;
  const box = document.getElementById('vet-comment'); if (box) f.comment = box.value;
  vetCaptureInputs();
  if (f.picking && !f.unknown) { f.error = 'Pick the horse, or tap Horse not at this event.'; renderVetCallForm(); return; }
  if (!f.reason && !String(f.comment || '').trim()) { f.error = 'Say why the vet was called (or add a note).'; renderVetCallForm(); return; }
  const place = f.place === 'XC fence' ? ('XC fence ' + String(f.fence || '').trim()).trim() : f.place;
  const body = { EventNo: vet.eventNo, VetRecordID: f.id, EntryID: f.unknown ? 0 : f.entryId, BackNo: f.unknown ? 0 : f.backNo,
    HorseText: f.unknown ? (String(f.horseText || '').trim() || 'Unknown horse') : '', Location: place, Reason: f.reason, CalledBy: f.calledBy,
    TreatingVet: f.treating, Outcome: f.outcome || 'Open', Comment: f.comment || '', ClientAtUtc: new Date().toISOString(),
    ClientId: f.id ? '' : f.clientId, _horseName: f.unknown ? '' : f.horse, _riderName: f.unknown ? '' : f.rider };
  renderVetCallForm();
  const ok = await vetPost(3, '/api/vet/call', body, 'Vet call' + (f.backNo ? ' #' + f.backNo : ''));
  if (!ok) { renderVetCallForm(); return; }
  window.closeVetModal();
  vet.view = 'calls';
  vet.viewPicked = true;
  renderVetAll();
};

// ----- Voice to text (as the XC comment box): store app = the phone's own speech recognition, website = browser -----

function isAndroidNativeApp() {
  try {
    if (!isNativeApp()) return false;
    const cap = window.Capacitor;
    return !!(cap && typeof cap.getPlatform === 'function' && cap.getPlatform() === 'android');
  } catch (_) { return false; }
}

function appendVoiceText(box, words) {
  const w = String(words || '').trim();
  if (!w || !box) return;
  box.value = (box.value ? box.value.replace(/\s+$/, '') + ' ' : '') + w;
  try { box.dispatchEvent(new Event('input')); } catch (_) {}
}

let _iosVoice = null;
let _webVoice = null;

function stopVoiceIfRunning() {
  try { if (_webVoice) _webVoice.stop(); } catch (_) {}
  if (_iosVoice) {
    const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SpeechRecognition;
    try { if (plugin) plugin.stop(); } catch (_) {}
    finishIosVoice();
  }
}

async function startNativeVoiceToText(box, btn) {
  const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SpeechRecognition;
  if (!plugin || typeof plugin.start !== 'function') {
    alert('Voice input is not available in this version of the app. Please type the note.');
    return;
  }
  try {
    if (typeof plugin.available === 'function') {
      const av = await plugin.available();
      if (av && av.available === false) { alert('Voice input is not available on this device. Please type the note.'); return; }
    }
    if (typeof plugin.requestPermissions === 'function') {
      const perm = await plugin.requestPermissions();
      const st = perm && (perm.speechRecognition || perm.microphone);
      if (st && st !== 'granted') {
        alert('Voice-to-text needs microphone permission.\n\nYou can simply type the note instead.\n\nTo use voice input: Settings -> Apps -> EvoWelfare -> Permissions -> Microphone -> Allow.');
        return;
      }
    }
    if (!isAndroidNativeApp()) { await startIosNativeVoiceToText(plugin, box, btn); return; }
    const res = await plugin.start({ language: 'en-NZ', maxResults: 1, partialResults: false, popup: true });
    const t = res && Array.isArray(res.matches) && res.matches[0] ? String(res.matches[0]).trim() : '';
    appendVoiceText(box, t);
  } catch (e) {
    console.warn('[Voice] native speech recognition ended:', e);   // cancelled or no speech: close quietly
  }
}

/** iPhone app: listens with partial results; the Voice button reads Stop while listening, and Stop adds the words. */
async function startIosNativeVoiceToText(plugin, box, btn) {
  if (_iosVoice) { try { await plugin.stop(); } catch (_) {} finishIosVoice(); return; }
  const session = { box, btn, words: '', handles: [], done: false };
  _iosVoice = session;
  const add = async (name, fn) => { try { if (typeof plugin.addListener === 'function') session.handles.push(await plugin.addListener(name, fn)); } catch (_) {} };
  await add('partialResults', (data) => {
    const m = data && Array.isArray(data.matches) && data.matches[0] ? String(data.matches[0]).trim() : '';
    const acc = data && data.accumulatedText ? String(data.accumulatedText).trim() : '';
    if (m || acc) session.words = m || acc;
  });
  await add('listeningState', (data) => { const st = data && (data.status || data.state); if (st === 'stopped') finishIosVoice(); });
  if (btn) btn.textContent = 'Stop';
  try {
    await plugin.start({ language: 'en-NZ', maxResults: 1, partialResults: true, popup: false });
  } catch (e) {
    console.warn('[Voice] iOS speech recognition could not start:', e);
    finishIosVoice();
    alert('Could not start voice input. You can type the note instead.');
  }
}

function finishIosVoice() {
  const session = _iosVoice;
  if (!session || session.done) return;
  session.done = true;
  _iosVoice = null;
  (session.handles || []).forEach((h) => { try { if (h && typeof h.remove === 'function') h.remove(); } catch (_) {} });
  if (session.btn) session.btn.textContent = 'Voice';
  appendVoiceText(session.box, session.words);
}

/** Voice button next to a comment box: adds what is said to the box (never replaces what was typed). */
window.startVoiceToText = function (boxId, btnId) {
  const box = document.getElementById(boxId);
  const btn = btnId ? document.getElementById(btnId) : null;
  if (!box) return;
  if (_iosVoice) {
    const plugin = window.Capacitor && window.Capacitor.Plugins && window.Capacitor.Plugins.SpeechRecognition;
    startIosNativeVoiceToText(plugin, box, btn);
    return;
  }
  if (isNativeApp()) { startNativeVoiceToText(box, btn); return; }
  if (_webVoice) { try { _webVoice.stop(); } catch (_) {} return; }   // second tap = Stop
  const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SpeechRec) {
    alert('Voice-to-text is not supported in this browser. Please use Chrome or Edge on your device. You can still type the note.');
    return;
  }
  const recognition = new SpeechRec();
  recognition.lang = 'en-NZ';
  recognition.interimResults = false;
  recognition.maxAlternatives = 1;
  _webVoice = recognition;
  if (btn) btn.textContent = 'Listening… tap to stop';
  recognition.onresult = (ev) => {
    try { appendVoiceText(box, ev.results[0][0].transcript); } catch (_) {}
  };
  recognition.onerror = (ev) => {
    let msg = 'Voice input error: ' + ev.error;
    if (ev.error === 'not-allowed' || ev.error === 'permission-denied') {
      msg = 'Voice-to-text needs microphone permission.\n\nYou can simply type the note instead.\n\n'
        + 'To use voice input, allow Microphone for this app:\n* Android: long-press the icon -> App info -> Permissions -> Microphone -> Allow\n* Or in Chrome site settings for this site.';
    } else if (ev.error === 'no-speech') {
      msg = 'No speech heard. Please speak clearly or just type the note.';
    } else if (ev.error === 'audio-capture') {
      msg = 'No microphone available. Please type the note.';
    } else if (ev.error === 'aborted') {
      return;
    }
    alert(msg);
  };
  recognition.onend = () => { _webVoice = null; if (btn) btn.textContent = 'Voice'; };
  try {
    recognition.start();
  } catch (e) {
    _webVoice = null;
    if (btn) btn.textContent = 'Voice';
    alert('Could not start voice input. You can type the note instead.');
  }
};

// --------------- Settings / sign-in ---------------

function updateSettingsEventUI() {
  const evEl = document.getElementById('settings-event');
  if (!evEl) return;
  const n = entityId(state.session && state.session.eventNo);
  const d = (state.session && state.session.eventDesc) || '';
  evEl.textContent = n !== 0 ? (d ? d + ' (#' + n + ')' : 'Event #' + n) + (state.isTestEvent ? ' · test event' : '')
    : (state.noEventMessage || 'No current event');
}

window.showSettings = function () {
  const modal = document.getElementById('settings-modal');
  if (!modal) return;
  const el = document.getElementById('settings-api-base');
  if (el) el.textContent = state.apiBase || getDefaultApiBase();
  const ver = document.getElementById('settings-app-version');
  if (ver) {
    let back = '';
    try { back = window.EvoNative ? EvoNative.backButtonStatusText() : ''; } catch (_) {}
    ver.textContent = APP_NAME + ' · ' + APP_VERSION + ' · page ' + (PAGE_VERSION || '—') + back;
  }
  const nameEl = document.getElementById('settings-username');
  if (nameEl) nameEl.textContent = hasRiderId(getSessionRiderAutoID()) ? signedInName() : 'Not signed in';
  updateSettingsEventUI();
  try { updatePwaInstallUi(); } catch (_) {}
  try { updateRiderPushStatus(); } catch (_) {}
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  try {
    if (!window._fromPopState) history.pushState({ modal: 'settings', screen: getStewardsScreen() }, '', location.pathname + (location.hash || ''));
  } catch (_) {}
};

window.hideSettings = function () {
  const modal = document.getElementById('settings-modal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.classList.remove('flex');
};

function resetLoginModalUi() {
  const err = document.getElementById('login-error');
  if (err) {
    err.classList.add('hidden');
    err.textContent = '';
    err.classList.remove('text-emerald-700', 'bg-emerald-50');
    err.classList.add('text-red-600');
  }
  const listEl = document.getElementById('login-user-list');
  if (listEl) { listEl.classList.add('hidden'); listEl.innerHTML = ''; }
  const actions = document.getElementById('login-main-actions');
  if (actions) actions.style.display = '';
  const pwGroup = document.getElementById('login-password-group');
  if (pwGroup) pwGroup.style.display = 'none';
  _resetSelectedRiderAutoID = null;
  _loginUserNames = {};
}

window.showLoginModal = function () {
  const modal = document.getElementById('login-modal');
  if (!modal) return;
  resetLoginModalUi();
  modal.classList.remove('hidden');
  modal.classList.add('flex');
  try {
    if (!window._fromPopState) history.pushState({ modal: 'login', screen: getStewardsScreen() }, '', location.pathname + (location.hash || ''));
  } catch (_) {}
  setTimeout(() => { try { document.getElementById('login-email')?.focus(); } catch (_) {} }, 50);
};

window.hideLoginModal = function () {
  const modal = document.getElementById('login-modal');
  if (!modal) return;
  modal.classList.add('hidden');
  modal.classList.remove('flex');
};

window.signOutAndShowLogin = function () {
  state.realEventNo = 0;
  state.noEventMessage = '';
  state.authorizedScreens = [];
  try { if (_magicPollerInterval) { clearInterval(_magicPollerInterval); _magicPollerInterval = null; } } catch (_) {}
  showScreen('home');
  saveSession(null);
  showLoginModal();
};

window.signOutFromSettings = function () {
  hideSettings();
  setTimeout(() => signOutAndShowLogin(), 60);
};

async function completeRiderLogin(opts) {
  const riderAutoID = entityId(opts.riderAutoID ?? opts.RiderAutoID);
  if (!hasRiderId(riderAutoID)) return;
  // Save the tokens this sign-in just issued first: every API call needs them.
  try {
    if (window.EvoAuth) {
      if (opts.token) EvoAuth.saveApiToken(opts.token);
      if (opts.refreshToken) EvoAuth.saveRefreshToken(opts.refreshToken);
    }
  } catch (_) {}
  const email = normaliseLoginEmail(opts.email || document.getElementById('login-email')?.value || '');
  const names = _loginUserNames[riderAutoID] || _loginUserNames[opts.riderAutoID] || {};
  saveSession({
    email,
    riderAutoID,
    RiderAutoID: riderAutoID,
    firstName: opts.firstName || names.firstName || '',
    lastName: opts.lastName || names.lastName || '',
    eventNo: 0,
    eventDesc: ''
  });
  hideLoginModal();
  await resolveEventAndLoad();
}

// --------------- Multi-method sign-in (email first, then password / email link / text code / event code) ---------------

function normaliseLoginEmail(raw) {
  let e = String(raw == null ? '' : raw);
  try { e = e.normalize('NFKC'); } catch (_) {}            // full-width @ and letters -> plain
  e = e.replace(/[​-‍⁠﻿­]/g, ''); // zero-width characters and soft hyphens
  e = e.replace(/[‘’‚‛]/g, "'");          // smart quotes (O'Brien) -> straight
  e = e.replace(/^mailto:/i, '');
  e = e.replace(/\s+/g, '');                                 // every kind of space, anywhere
  e = e.replace(/^[<("']+|[>)"'.,;:]+$/g, '');               // brackets / trailing full stop from autofill or paste
  return e.toLowerCase();
}

/** Reads and cleans the sign-in email box, and writes the cleaned value back so the person sees what is looked up. */
function readLoginEmail() {
  const el = document.getElementById('login-email');
  if (!el) return '';
  const email = normaliseLoginEmail(el.value);
  if (el.value !== email) { try { el.value = email; } catch (_) {} }
  return email;
}

/** Common email domain typos -> the likely address, or '' when nothing looks wrong. Only a suggestion; the person decides. */
const LOGIN_EMAIL_DOMAIN_FIXES = {
  'gmial.com': 'gmail.com', 'gmai.com': 'gmail.com', 'gmal.com': 'gmail.com', 'gamil.com': 'gmail.com', 'gnail.com': 'gmail.com',
  'gmail.co': 'gmail.com', 'gmail.con': 'gmail.com', 'gmail.cm': 'gmail.com', 'gmail.om': 'gmail.com', 'gmail.co.nz': 'gmail.com',
  'gmail.comm': 'gmail.com', 'gmail.nz': 'gmail.com', 'gmaill.com': 'gmail.com', 'googlemail.co': 'googlemail.com',
  'hotmial.com': 'hotmail.com', 'hotmai.com': 'hotmail.com', 'hotmail.co': 'hotmail.com', 'hotmail.con': 'hotmail.com', 'hotmal.com': 'hotmail.com',
  'outlok.com': 'outlook.com', 'outlook.co': 'outlook.com', 'outlook.con': 'outlook.com', 'outloo.com': 'outlook.com',
  'yahoo.co': 'yahoo.com', 'yahoo.con': 'yahoo.com', 'yaho.com': 'yahoo.com', 'yahoo.co.n': 'yahoo.co.nz',
  'icloud.co': 'icloud.com', 'icloud.con': 'icloud.com', 'iclod.com': 'icloud.com', 'icoud.com': 'icloud.com',
  'xtra.co': 'xtra.co.nz', 'xtra.co.n': 'xtra.co.nz', 'xtra.nz': 'xtra.co.nz', 'xtra.com': 'xtra.co.nz', 'xtra.conz': 'xtra.co.nz', 'xtr.co.nz': 'xtra.co.nz',
  'slingshot.co': 'slingshot.co.nz', 'orcon.net': 'orcon.net.nz', 'vodafone.co': 'vodafone.co.nz', 'clear.net': 'clear.net.nz'
};
function suggestLoginEmail(email) {
  const e = String(email || '');
  const at = e.lastIndexOf('@');
  if (at < 1) return '';
  let domain = e.slice(at + 1);
  if (/,/.test(domain)) domain = domain.replace(/,/g, '.');
  const fixed = LOGIN_EMAIL_DOMAIN_FIXES[domain] || (domain !== e.slice(at + 1) ? domain : '');
  if (!fixed) return '';
  const out = e.slice(0, at + 1) + fixed;
  return out === e ? '' : out;
}

function escapeLoginText(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

/** True when a failed lookup was the connection (no signal, timeout), not an answer from the server. */
function isLoginLookupConnectionError(e) {
  try { if (typeof navigator !== 'undefined' && navigator.onLine === false) return true; } catch (_) {}
  if (!e) return true;
  if (e.timeout || e.name === 'AbortError' || e.name === 'TypeError') return true;
  if (e.status) return false;                               // the server answered with an error
  const m = String(e.message || e || '');
  return !/^API \d+/.test(m);                               // anything else (load failed, timeout, certificate) is the connection
}

/** Shows the sign-in lookup problem, with what was looked up and the app version, so a screenshot tells us what happened. */
function showLoginLookupError(errorEl, message, email, code, suggestion) {
  if (!errorEl) return;
  const ver = (typeof APP_VERSION !== 'undefined') ? String(APP_VERSION) : '';
  const parts = [];
  if (email) parts.push('Looked up: ' + escapeLoginText(email));
  if (ver) parts.push('Version ' + escapeLoginText(ver));
  if (code) parts.push(escapeLoginText(code));
  errorEl.innerHTML = '<div>' + escapeLoginText(message) + '</div>' +
    (suggestion ? '<button type="button" id="login-email-suggestion" class="mt-2 w-full py-2 rounded-xl border border-emerald-600 text-emerald-700 bg-white text-sm font-medium active:bg-emerald-50">Did you mean ' + escapeLoginText(suggestion) + '?</button>' : '') +
    (parts.length ? '<div class="text-[11px] text-red-400 mt-1">' + parts.join(' &middot; ') + '</div>' : '');
  errorEl.classList.remove('hidden');
  const btn = suggestion ? document.getElementById('login-email-suggestion') : null;
  if (btn) btn.onclick = () => {
    const box = document.getElementById('login-email');
    if (box) box.value = suggestion;
    submitEmailLookupForLogin();
  };
}

window.submitEmailLookupForLogin = async function () {
  const emailEl = document.getElementById('login-email');
  const errorEl = document.getElementById('login-error');
  const listEl = document.getElementById('login-user-list');
  const actionsEl = document.getElementById('login-main-actions');

  const email = emailEl ? readLoginEmail() : '';
  if (!email) {
    if (errorEl) { errorEl.textContent = 'Please enter your email address'; errorEl.classList.remove('hidden'); }
    return;
  }
  if (!/^[^@]+@[^@]+\.[^@]+$/.test(email)) {
    showLoginLookupError(errorEl, 'That does not look like a full email address. Please check it, for example name@gmail.com.', email, '', suggestLoginEmail(email));
    return;
  }
  if (errorEl) errorEl.classList.add('hidden');

  let resp;
  try {
    resp = await apiFetch('/api/auth/lookup-eligible', {
      method: 'POST',
      body: JSON.stringify((() => { const d = getAppDeviceInfo(); return { email, clientVersion: d.clientVersion, deviceName: d.deviceName }; })()),
      timeoutMs: 20000
    });
  } catch (e) {
    console.error('lookup-eligible failed', e);
    const raw = String((e && e.message) || e || '');
    if (isLoginLookupConnectionError(e)) {
      showLoginLookupError(errorEl,
        'The app could not reach the Evo server, so it could not check your email. This is a connection problem, not a problem with your email. ' +
        'Check you have Wi-Fi or mobile data (try opening a website), then tap Continue again.',
        email, raw.substring(0, 80));
    } else {
      showLoginLookupError(errorEl,
        'The Evo server had a problem checking your email. Please try again in a minute.',
        email, raw.substring(0, 80));
    }
    return;
  }

  const users = (resp && resp.users) || [];
  if (!resp || !resp.success || users.length === 0) {
    const m = String((resp && resp.message) || '');
    let text;
    let suggestion = '';
    if (/no account found/i.test(m)) {
      suggestion = suggestLoginEmail(email);
      text = 'No one in Evo has this email address. Check the spelling (it is shown below). ' +
        'If it is right, you may be in Evo under a different email: ask the event secretary which one.';
    } else if (/assigned to the current event/i.test(m)) {
      text = 'We found this email, but that person is not listed as an official or volunteer for the current event. ' +
        'Ask the event secretary to add you to the event, then try again.';
    } else if (/no current event/i.test(m)) {
      text = 'There is no event running at the moment that this email is listed for.';
    } else {
      text = m || 'Unable to look up users for this email.';
    }
    showLoginLookupError(errorEl, text, email, '', suggestion);
    const forgot = document.getElementById('login-forgot-section');
    if (forgot) forgot.classList.remove('hidden');
    return;
  }

  _currentLoginEventNo = resp.eventNo || 0;
  _currentLoginEventCode = resp.eventCode || '0000';

  if (errorEl) errorEl.classList.add('hidden');
  if (actionsEl) actionsEl.style.display = 'none';
  if (listEl) {
    listEl.innerHTML = '';
    listEl.classList.remove('hidden');
    renderLoginUserOptions(users, _currentLoginEventCode, _currentLoginEventNo, email);
  }
};

function renderLoginUserOptions(users, eventCode, eventNo, email) {
  const listEl = document.getElementById('login-user-list');
  if (!listEl) return;

  _loginUserNames = {};
  listEl.innerHTML = '<div class="text-xs text-slate-500 mb-0.5">Select how you would like to sign in'
    + (eventNo ? (' for event ' + eventNo) : '') + ':</div>';

  users.forEach(user => {
    const rid = entityId(user.riderAutoID);
    _loginUserNames[rid] = {
      firstName: user.firstName || '',
      lastName: user.lastName || '',
      email: user.email || email
    };
    const card = document.createElement('div');
    card.className = 'border border-slate-200 rounded-2xl p-2.5 bg-white';

    const fullName = ((user.firstName || '') + ' ' + (user.lastName || '')).trim() || ('Person #' + rid);
    const hasPhone = !!(user.phoneMobile && String(user.phoneMobile).length > 4);

    card.innerHTML = `
      <div class="font-semibold mb-0.5">${escapeHtml(fullName)}</div>
      <div class="text-xs text-slate-500 mb-2">${escapeHtml(user.email || email)}</div>
      <div class="space-y-2">
        <div class="flex gap-2">
          <input type="password" placeholder="Password" class="flex-1 border rounded-xl px-3 py-1.5 text-sm" id="pw-${rid}" autocomplete="current-password">
          <button type="button" class="px-3 py-1.5 rounded-xl bg-teal-700 text-white text-xs font-medium"
                  onclick="loginWithPassword(${rid}, this)">Sign in</button>
        </div>
        <div id="pw-error-${rid}" class="hidden text-red-600 text-xs mt-1"></div>
        <div class="flex flex-wrap gap-2">
          <button type="button" onclick="requestMagicLink(${rid}, ${eventNo || 0}, this)"
                  class="text-xs px-3 py-1 rounded-xl border border-blue-300 bg-blue-50 text-blue-700">
            Email me a login link
          </button>
          <button type="button" onclick="requestSmsCode(${rid}, ${eventNo || 0}, this)"
                  class="text-xs px-3 py-1 rounded-xl border border-purple-300 bg-purple-50 text-purple-700 ${!hasPhone ? 'opacity-50 cursor-not-allowed' : ''}"
                  ${!hasPhone ? 'disabled' : ''}>
            ${hasPhone ? 'Text me a code' : 'No phone on file'}
          </button>
          <div class="flex-1 min-w-[140px]">
            <div class="flex gap-1">
              <input type="text" maxlength="4" inputmode="numeric" placeholder="Event code"
                     class="w-20 border rounded-xl px-2 py-1 text-sm font-mono" id="evcode-${rid}" value="">
              <button type="button" onclick="loginWithEventCode(${rid}, ${eventNo || 0}, this)"
                      class="px-2 py-1 rounded-xl bg-amber-600 text-white text-xs font-medium">
                Use code
              </button>
            </div>
          </div>
        </div>
      </div>`;
    listEl.appendChild(card);
  });

  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'mt-1 w-full text-xs py-2 text-slate-500';
  back.textContent = '← Try a different email';
  back.onclick = () => {
    listEl.classList.add('hidden');
    listEl.innerHTML = '';
    const actions = document.getElementById('login-main-actions');
    if (actions) actions.style.display = '';
    const reset = document.getElementById('login-password-reset');
    if (reset) reset.classList.add('hidden');
  };
  listEl.appendChild(back);
}

window.loginWithPassword = async function (riderAutoID, btnEl) {
  riderAutoID = entityId(riderAutoID);
  const pwInput = document.getElementById('pw-' + riderAutoID);
  const password = pwInput ? pwInput.value : '';
  const perUserError = document.getElementById('pw-error-' + riderAutoID);
  const globalError = document.getElementById('login-error');
  if (globalError) globalError.classList.add('hidden');

  if (!password) {
    if (perUserError) {
      perUserError.textContent = 'Please enter the password';
      perUserError.classList.remove('hidden');
    }
    return;
  }
  if (perUserError) perUserError.classList.add('hidden');

  const email = readLoginEmail();
  try {
    if (btnEl) btnEl.disabled = true;
    const { appName, deviceName, clientVersion } = getAppDeviceInfo();
    const resp = await apiFetch('/api/auth/login', {
      method: 'POST',
      body: JSON.stringify({
        email,
        password,
        appName,
        deviceName,
        clientVersion,
        eventNo: _currentLoginEventNo || undefined
      })
    });

    const loggedInId = riderIdFromAuthResponse(resp);
    if (resp.success && hasRiderId(loggedInId)) {
      await completeRiderLogin({ riderAutoID: loggedInId, email, token: resp.token, refreshToken: resp.refreshToken });
    } else {
      if (perUserError) {
        perUserError.textContent = 'Password incorrect. Please try again.';
        perUserError.classList.remove('hidden');
      }
      if (pwInput) pwInput.value = '';
    }
  } catch (e) {
    if (perUserError) {
      perUserError.textContent = e.message || 'Login failed';
      perUserError.classList.remove('hidden');
    }
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
};

window.requestMagicLink = async function (riderAutoID, eventNo, btnEl) {
  riderAutoID = entityId(riderAutoID);
  if (btnEl) btnEl.disabled = true;
  try {
    const resp = await apiFetch('/api/auth/request-magic-link', {
      method: 'POST',
      body: JSON.stringify({ riderAutoID, eventNo: eventNo || _currentLoginEventNo || 0 })
    });
    const msg = resp.message || 'Login link requested.';
    const errEl = document.getElementById('login-error');
    if (errEl) {
      errEl.textContent = msg + ' Check your email. This tab will auto-login after you click the link.';
      errEl.classList.remove('hidden', 'text-red-600');
      errEl.classList.add('text-emerald-700', 'bg-emerald-50');
    }
    alert(msg + '\n\nClick the link in the email. This tab will automatically log you in shortly after clicking.');
    if (resp && resp.token) startMagicLinkPoller(resp.token, riderAutoID);
  } catch (e) {
    alert('Failed to request login link.');
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
};

function startMagicLinkPoller(token, riderAutoIDHint) {
  if (_magicPollerInterval) clearInterval(_magicPollerInterval);
  let attempts = 0;
  const maxAttempts = 80;
  _magicPollerInterval = setInterval(async () => {
    attempts++;
    if (attempts > maxAttempts) {
      clearInterval(_magicPollerInterval);
      _magicPollerInterval = null;
      return;
    }
    try {
      const { appName, deviceName, clientVersion } = getAppDeviceInfo();
      const v = await apiFetch(
        '/api/auth/verify-magic?token=' + encodeURIComponent(token)
        + '&appName=' + encodeURIComponent(appName)
        + '&deviceName=' + encodeURIComponent(deviceName)
        + '&clientVersion=' + encodeURIComponent(clientVersion)
      );
      if (v && v.success && hasRiderId(riderIdFromAuthResponse(v))) {
        clearInterval(_magicPollerInterval);
        _magicPollerInterval = null;
        await completeRiderLogin({ riderAutoID: riderIdFromAuthResponse(v), token: v.token, refreshToken: v.refreshToken });
      }
    } catch (_) {}
  }, 4000);
}

window.requestSmsCode = async function (riderAutoID, eventNo, btnEl) {
  riderAutoID = entityId(riderAutoID);
  if (btnEl) btnEl.disabled = true;
  try {
    const resp = await apiFetch('/api/auth/request-sms-code', {
      method: 'POST',
      body: JSON.stringify({ riderAutoID, eventNo: eventNo || _currentLoginEventNo || 0 })
    });
    if (resp.success) {
      const code = prompt('Enter the 4-digit code that was just texted to you:');
      if (code && code.trim()) await verifySmsCode(riderAutoID, code.trim());
    } else {
      alert(resp.message || 'Could not send code.');
    }
  } catch (e) {
    alert('Text code request failed.');
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
};

async function verifySmsCode(riderAutoID, code) {
  try {
    const { appName, deviceName, clientVersion } = getAppDeviceInfo();
    const resp = await apiFetch('/api/auth/verify-sms-code', {
      method: 'POST',
      body: JSON.stringify({
        riderAutoID,
        code,
        appName,
        deviceName,
        clientVersion,
        eventNo: _currentLoginEventNo || undefined
      })
    });
    const smsId = riderIdFromAuthResponse(resp);
    if (resp.success && hasRiderId(smsId)) {
      await completeRiderLogin({ riderAutoID: smsId, token: resp.token, refreshToken: resp.refreshToken });
    } else {
      alert(resp.message || 'Invalid code.');
    }
  } catch (e) {
    alert('Code verification failed.');
  }
}

window.loginWithEventCode = async function (riderAutoID, eventNo, btnEl) {
  riderAutoID = entityId(riderAutoID);
  const input = document.getElementById('evcode-' + riderAutoID);
  const code = input ? input.value.trim() : '';
  const errorEl = document.getElementById('login-error');
  if (!code || code.length !== 4) {
    alert('Please enter the 4-digit event code');
    return;
  }
  if (btnEl) btnEl.disabled = true;
  try {
    const { appName, deviceName, clientVersion } = getAppDeviceInfo();
    const resp = await apiFetch('/api/auth/login-event-code', {
      method: 'POST',
      body: JSON.stringify({
        riderAutoID,
        eventCode: code,
        eventNo: eventNo || _currentLoginEventNo || 0,
        appName,
        deviceName,
        clientVersion
      })
    });
    const codeId = riderIdFromAuthResponse(resp);
    if (resp.success && hasRiderId(codeId)) {
      await completeRiderLogin({ riderAutoID: codeId, token: resp.token, refreshToken: resp.refreshToken });
    } else if (errorEl) {
      errorEl.textContent = resp.message || 'Incorrect event code';
      errorEl.classList.remove('hidden');
    } else {
      alert(resp.message || 'Incorrect event code');
    }
  } catch (e) {
    alert('Event code login failed.');
  } finally {
    if (btnEl) btnEl.disabled = false;
  }
};

async function tryHandleMagicLinkFromUrl() {
  try {
    const params = new URLSearchParams(window.location.search);
    const token = params.get('magic') || params.get('loginToken') || params.get('token');
    if (!token) return false;
    if (history.replaceState) {
      const cleanUrl = window.location.origin + window.location.pathname + window.location.hash;
      history.replaceState({}, document.title, cleanUrl);
    }
    const { appName, deviceName, clientVersion } = getAppDeviceInfo();
    const resp = await apiFetch(
      '/api/auth/verify-magic?token=' + encodeURIComponent(token)
      + '&appName=' + encodeURIComponent(appName)
      + '&deviceName=' + encodeURIComponent(deviceName) + '&clientVersion=' + encodeURIComponent(clientVersion)
    );
    if (resp && resp.success && hasRiderId(riderIdFromAuthResponse(resp))) {
      await completeRiderLogin({ riderAutoID: riderIdFromAuthResponse(resp), token: resp.token, refreshToken: resp.refreshToken });
      return true;
    }
  } catch (e) {
    console.warn('Magic link handling failed', e);
  }
  return false;
}

// --------------- Forgot / set password ---------------

// --------------- PWA install (same pattern as XC / SJ) ---------------

// Once we've ever confirmed this device is running the installed app (either
// via display-mode detection below, or the browser's own 'appinstalled'
// event), remember it here. This makes "already installed" sticky — immune
// to any one-off timing/detection glitch right after boot or an upgrade
// reload — so the Install button/banners don't reappear on a device that's
// already installed.

const PWA_INSTALLED_FLAG = 'stewards_pwa_installed_v1';

function markPwaInstalled() {
  try { localStorage.setItem(PWA_INSTALLED_FLAG, '1'); } catch (_) {}
}

function displayModeLooksInstalled() {
  try {
    if (window.matchMedia) {
      // standalone = typical Android/desktop PWA; minimal-ui is a common Android fallback
      // (manifest display_override includes it). fullscreen / overlay cover other shells.
      if (window.matchMedia('(display-mode: standalone)').matches) return true;
      if (window.matchMedia('(display-mode: fullscreen)').matches) return true;
      if (window.matchMedia('(display-mode: minimal-ui)').matches) return true;
      if (window.matchMedia('(display-mode: window-controls-overlay)').matches) return true;
    }
    if (window.navigator && window.navigator.standalone === true) return true; // iOS Safari
  } catch (_) {}
  return false;
}

function isPWAInstalled() {
  if (displayModeLooksInstalled()) {
    markPwaInstalled();
    return true;
  }
  try {
    if (localStorage.getItem(PWA_INSTALLED_FLAG) === '1') return true;
  } catch (_) {}
  return false;
}

function setInstallCtaVisible(el, visible) {
  if (!el) return;
  el.classList.toggle('hidden', !visible);
  el.style.display = visible ? '' : 'none';
}

function updatePwaInstallUi() {
  const installed = isPWAInstalled();
  const LABEL_INSTALL = 'Install';
  const LABEL_INSTALL_APP = 'Install App (Home Screen / Desktop)';
  const LABEL_INSTALLED = 'Already running as installed app';

  try {
    document.documentElement.classList.toggle('pwa-installed', installed);
  } catch (_) {}

  const hint = document.getElementById('pwa-install-hint');
  if (hint) {
    setInstallCtaVisible(hint, !installed);
    if (!installed) {
      hint.textContent = LABEL_INSTALL;
      hint.onclick = function (ev) {
        try { if (ev) ev.stopImmediatePropagation(); } catch (_) {}
        installPWA();
      };
    }
  }

  setInstallCtaVisible(document.getElementById('home-install-card'), !installed);
  const homeBtn = document.getElementById('home-install-btn');
  if (homeBtn && !installed) homeBtn.textContent = 'Install App';

  setInstallCtaVisible(document.getElementById('home-install-banner'), !installed);

  const settingsBtn = document.getElementById('settings-pwa-install-btn');
  if (settingsBtn) {
    settingsBtn.style.display = '';
    settingsBtn.textContent = installed ? LABEL_INSTALLED : LABEL_INSTALL_APP;
    settingsBtn.onclick = installPWA;
  }

  const settingsNote = document.getElementById('settings-pwa-install-note');
  if (settingsNote) {
    settingsNote.textContent = installed
      ? 'You are already running the installed app (standalone). To reinstall: open this URL in Chrome first (not from the home-screen icon), uninstall the old app, then use Install again.'
      : 'Best: use this button when Chrome offers a one-tap install. If you only see instructions, use Chrome\'s menu → Install app (not Create shortcut).';
  }
}

function updatePwaInstallHintVisibility() {
  updatePwaInstallUi();
}

function initPWA() {
  if (window._stewardsPwaInited) {
    updatePwaInstallUi();
    return;
  }
  window._stewardsPwaInited = true;
  updatePwaInstallUi();
  if (!deferredPrompt && window._pwaInstallPrompt) {
    deferredPrompt = window._pwaInstallPrompt;
  }
  window.addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault();
    deferredPrompt = e;
    window._pwaInstallPrompt = e;
    updatePwaInstallUi();
  });
  window.addEventListener('appinstalled', () => {
    markPwaInstalled();
    deferredPrompt = null;
    window._pwaInstallPrompt = null;
    updatePwaInstallUi();
  });
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') updatePwaInstallUi();
    });
    window.addEventListener('pageshow', () => updatePwaInstallUi());
    ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'].forEach((mode) => {
      const mq = window.matchMedia('(display-mode: ' + mode + ')');
      const onChange = () => updatePwaInstallUi();
      if (mq.addEventListener) mq.addEventListener('change', onChange);
      else if (mq.addListener) mq.addListener(onChange);
    });
  } catch (_) {}
  // Some Android shells report browser on the first tick, then standalone.
  try { requestAnimationFrame(() => updatePwaInstallUi()); } catch (_) {}
  setTimeout(() => updatePwaInstallUi(), 50);
  setTimeout(() => updatePwaInstallUi(), 400);
}

async function ensurePwaInstallPromptReady(timeoutMs) {
  const waitMs = typeof timeoutMs === 'number' ? timeoutMs : 2500;
  if (!deferredPrompt && window._pwaInstallPrompt) {
    deferredPrompt = window._pwaInstallPrompt;
  }
  if (deferredPrompt) return true;
  try { registerServiceWorkerEarly(); } catch (_) {}
  try {
    if ('serviceWorker' in navigator) {
      const reg = await navigator.serviceWorker.getRegistration();
      if (reg) await reg.update().catch(() => {});
      await Promise.race([
        navigator.serviceWorker.ready,
        new Promise((r) => setTimeout(r, 1500))
      ]);
    }
  } catch (_) {}
  if (!deferredPrompt && window._pwaInstallPrompt) {
    deferredPrompt = window._pwaInstallPrompt;
  }
  if (deferredPrompt) return true;
  return await new Promise((resolve) => {
    let done = false;
    const finish = (ok) => {
      if (done) return;
      done = true;
      try { window.removeEventListener('beforeinstallprompt', onBip); } catch (_) {}
      clearTimeout(timer);
      resolve(!!ok);
    };
    const onBip = (e) => {
      try { e.preventDefault(); } catch (_) {}
      deferredPrompt = e;
      window._pwaInstallPrompt = e;
      finish(true);
    };
    const timer = setTimeout(() => finish(false), waitMs);
    window.addEventListener('beforeinstallprompt', onBip);
    if (window._pwaInstallPrompt) {
      deferredPrompt = window._pwaInstallPrompt;
      finish(true);
    }
  });
}

function isSamsungInternet() {
  return /SamsungBrowser/i.test(navigator.userAgent || '');
}

function isAndroidBrowser() {
  return /Android/i.test(navigator.userAgent || '');
}

function showSamsungHomeScreenHelp() {
  alert(
    'Samsung Internet cannot install EvoWelfare as a Play Store app.\n\n' +
    'Google Play Protect blocks it with "Unsafe app blocked" / "older version of Android". That is not your phone and not a virus. Samsung tries to package the website as an Android app, and Play Protect rejects that package.\n\n' +
    'You do not need that install. The app already works in this browser.\n\n' +
    'To put an icon on the Home screen:\n' +
    '1. Tap the menu (three lines, bottom right)\n' +
    '2. Add page to -> Home screen\n' +
    '3. Add\n\n' +
    'Do not use Install app / Install EvoWelfare in the browser menu.\n\n' +
    'Or open this page in Chrome: tap the three dots (top right) -> Add to Home screen -> Add.'
  );
}

function showAndroidChromeHomeScreenHelp() {
  alert(
    'On Chrome, add EvoWelfare to the Home screen like this:\n\n' +
    '1. Tap the three dots (top right of Chrome)\n' +
    '2. Tap Add to Home screen\n' +
    '3. Tap Add\n\n' +
    'There is often no "Install app" item and no install icon in the address bar. The three dots are the menu.\n\n' +
    'You can keep using the app in Chrome without adding it. This only creates a Home screen icon.\n\n' +
    'If Google Play Protect says Unsafe app blocked, dismiss it and use Add to Home screen (not Install app).'
  );
}

async function installPWA() {
  if (isPWAInstalled()) {
    alert('You are already running this as an installed app.\n\nTo reinstall: open this same URL in Chrome (browser tab, not the home-screen icon), uninstall the old app if it is still listed, then tap Install again.');
    updatePwaInstallUi();
    return;
  }

  // Samsung Internet packages a WebAPK that Play Protect often blocks.
  if (isSamsungInternet()) {
    showSamsungHomeScreenHelp();
    return;
  }

  try {
    await ensurePwaInstallPromptReady(2800);
  } catch (e) {
    console.warn('[PWA] ensure prompt', e);
  }
  if (!deferredPrompt && window._pwaInstallPrompt) {
    deferredPrompt = window._pwaInstallPrompt;
  }
  if (deferredPrompt) {
    try {
      deferredPrompt.prompt();
      const { outcome } = await deferredPrompt.userChoice;
      console.log('[PWA] Install outcome:', outcome);
    } catch (err) {
      console.warn('[PWA] prompt() failed', err);
    }
    deferredPrompt = null;
    window._pwaInstallPrompt = null;
    updatePwaInstallUi();
    return;
  }
  if (isPWAInstalled()) {
    alert('You are already running this as an installed app.\n\nTo reinstall: open this same URL in Chrome (browser tab, not the home-screen icon), uninstall the old app if it is still listed, then tap Install again.');
    updatePwaInstallUi();
    return;
  }

  const ua = navigator.userAgent || '';
  const isAndroid = /Android/i.test(ua);
  const isIOS = /iPad|iPhone|iPod/.test(ua) && !window.MSStream;
  const isChrome = /Chrome|CriOS/.test(ua) && !/Edg|Edge|OPR|SamsungBrowser/.test(ua);
  const isEdge = /Edg|Edge/.test(ua);
  const isSafari = /Safari/.test(ua) && !/Chrome|CriOS|Edg|Edge|OPR|SamsungBrowser/.test(ua);
  const isFirefox = /Firefox|FxiOS/.test(ua);
  const isSamsung = /SamsungBrowser/.test(ua);

  let msg = 'Chrome did not offer a one-tap install dialog for this page right now.\n\n';
  msg += 'That is normal - it depends on the browser, version, and whether the site is already installed.\n\n';
  msg += 'Tip: Settings → Check for latest version, then try Install again.\n\n';

  if (isAndroid) {
    if (isChrome || isEdge || isSamsung) {
      msg += 'Correct install (Android):\n';
      msg += '* Menu ⋮ → Install app  (preferred)\n';
      msg += '* Or address-bar install icon if shown\n\n';
      msg += 'Avoid "Create shortcut" if you want a full app install.';
    } else if (isFirefox) {
      msg += 'Firefox install support is limited. Use Chrome, Edge, or Samsung Internet → menu → Install app.';
    } else {
      msg += 'Open this page in Chrome, Edge, or Samsung Internet → menu → Install app.';
    }
  } else if (isIOS) {
    msg += 'On iPhone/iPad (Safari):\n';
    msg += '* Tap Share\n';
    msg += '* Add to Home Screen\n\n';
    msg += 'Chrome on iOS cannot install like Android - use Safari for the home-screen app.';
  } else if (isChrome || isEdge) {
    msg += 'Correct install (desktop Chrome/Edge):\n';
    msg += '1. Prefer the install icon in the address bar.\n';
    msg += '2. Or menu → Install app / Install EvoWelfare.\n\n';
    msg += 'Do not use "Create shortcut".';
  } else if (isFirefox || isSafari) {
    msg += 'Use Chrome or Microsoft Edge for the best desktop install, then Install app (not Create shortcut).';
  } else {
    msg += 'Use Chrome or Microsoft Edge → address bar install icon or menu → Install app.';
  }
  alert(msg);
}
window.installPWA = installPWA;
window.isPWAInstalled = isPWAInstalled;

const RIDER_PUSH_PREF_KEY = 'stewardsapp_push_pref_v1';

function urlB64ToUint8Array(base64String) {
  const padding = '='.repeat((4 - base64String.length % 4) % 4);
  const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
  const rawData = window.atob(base64);
  const outputArray = new Uint8Array(rawData.length);
  for (let i = 0; i < rawData.length; ++i) {
    outputArray[i] = rawData.charCodeAt(i);
  }
  return outputArray;
}

function getRiderPushPreferred() {
  try { return localStorage.getItem(RIDER_PUSH_PREF_KEY) === '1'; } catch (_) { return false; }
}

function setRiderPushPreferred(on) {
  try {
    if (on) localStorage.setItem(RIDER_PUSH_PREF_KEY, '1');
    else localStorage.removeItem(RIDER_PUSH_PREF_KEY);
  } catch (_) {}
}

async function getVapidPublicKey() {
  try {
    const config = await apiFetch('/api/config');
    const key = config && config.vapidPublicKey;
    if (key && typeof key === 'string' && key.length > 20) return key;
  } catch (e) {
    console.warn('[Push] Could not fetch VAPID key from /api/config');
  }
  return '';
}

/**
 * Subscribe this device for push notifications.
 * opts.quiet = true: no alerts (used for automatic restore after reopen / SW update).
 */
async function subscribeToRiderPush(opts) {
  const quiet = !!(opts && opts.quiet);

  if (!('serviceWorker' in navigator) || !('PushManager' in window)) {
    if (!quiet) alert('Push notifications are not supported in this browser.');
    return false;
  }
  if (!hasRiderId(getSessionRiderAutoID())) {
    if (!quiet) alert('Sign in first, then enable notifications.');
    return false;
  }

  try {
    const permission = await Notification.requestPermission();
    if (permission !== 'granted') {
      if (!quiet) alert('Notification permission was not granted. You can enable it in your browser settings.');
      return false;
    }

    const registration = await navigator.serviceWorker.ready;

    const vapidKey = await getVapidPublicKey();
    if (!vapidKey) {
      if (!quiet) alert('Notifications cannot be enabled yet — the server has no VAPID keys configured. Ask the site admin to set them up.');
      return false;
    }

    let subscription = await registration.pushManager.getSubscription();
    if (!subscription) {
      subscription = await registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: urlB64ToUint8Array(vapidKey)
      });
    }

    const subJson = subscription.toJSON ? subscription.toJSON() : {
      endpoint: subscription.endpoint,
      keys: {
        p256dh: subscription.getKey ? btoa(String.fromCharCode.apply(null, new Uint8Array(subscription.getKey('p256dh')))) : undefined,
        auth: subscription.getKey ? btoa(String.fromCharCode.apply(null, new Uint8Array(subscription.getKey('auth')))) : undefined
      }
    };
    await apiFetch('/api/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({
        subscription: subJson,
        eventNo: Number(state.session.eventNo || 0),
        riderAutoID: Number(state.session.riderAutoID)
      })
    });

    setRiderPushPreferred(true);
    return true;
  } catch (err) {
    console.error('[Push] Subscription failed', err);
    if (!quiet) alert('Failed to enable notifications. Check browser console for details.');
    return false;
  }
}

async function unsubscribeFromRiderPush() {
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      await subscription.unsubscribe();
      try {
        await apiFetch('/api/push/unsubscribe', {
          method: 'POST',
          body: JSON.stringify({ subscription: subscription.toJSON() })
        });
      } catch (_) {}
    }
    setRiderPushPreferred(false);
    return true;
  } catch (err) {
    console.error('[Push] Unsubscribe failed', err);
    return false;
  }
}

let _riderPushEnsureInFlight = null;
async function ensureRiderPushFromPreference() {
  if (!getRiderPushPreferred()) return false;
  if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') return false;
  if (Notification.permission !== 'granted') return false;
  if (!hasRiderId(getSessionRiderAutoID())) return false;

  if (_riderPushEnsureInFlight) return _riderPushEnsureInFlight;
  _riderPushEnsureInFlight = (async () => {
    try {
      return await subscribeToRiderPush({ quiet: true });
    } catch (e) {
      console.warn('[Push] ensureRiderPushFromPreference failed', e);
      return false;
    } finally {
      _riderPushEnsureInFlight = null;
    }
  })();
  return _riderPushEnsureInFlight;
}

async function isRiderPushSubscribed() {
  if (!('serviceWorker' in navigator)) return false;
  try {
    const registration = await navigator.serviceWorker.ready;
    const subscription = await registration.pushManager.getSubscription();
    if (subscription) {
      setRiderPushPreferred(true);
      return true;
    }
  } catch (_) {}
  return false;
}

window.toggleRiderPushAlerts = async function () {
  const btn = document.getElementById('rider-push-toggle-btn');
  const statusEl = document.getElementById('rider-push-status');
  if (!btn || !statusEl) return;
  try {
    const subscribed = await isRiderPushSubscribed();
    if (subscribed || getRiderPushPreferred()) {
      if (subscribed) await unsubscribeFromRiderPush();
      else setRiderPushPreferred(false);
      btn.textContent = 'Enable Notifications';
      statusEl.textContent = 'Notifications: Disabled';
      statusEl.className = 'text-[10px] text-slate-500 mt-1';
      btn.classList.remove('bg-red-50', 'text-red-700', 'border-red-200');
      btn.classList.add('bg-white');
    } else {
      const ok = await subscribeToRiderPush({ quiet: false });
      if (ok) {
        btn.textContent = 'Disable Notifications';
        statusEl.textContent = 'Notifications: Enabled (saved on this device)';
        statusEl.className = 'text-[10px] text-emerald-700 mt-1';
        btn.classList.add('bg-red-50', 'text-red-700', 'border-red-200');
        btn.classList.remove('bg-white');
      } else {
        statusEl.textContent = 'Failed to enable. See browser console for details.';
        statusEl.className = 'text-[10px] text-red-600 mt-1';
      }
    }
  } catch (e) {
    console.error('[Push] Toggle failed', e);
    statusEl.textContent = 'Error toggling notifications. See console for details.';
    statusEl.className = 'text-[10px] text-red-600 mt-1';
  }
};

window.updateRiderPushStatus = async function () {
  const btn = document.getElementById('rider-push-toggle-btn');
  const statusEl = document.getElementById('rider-push-status');
  if (!btn || !statusEl) return;
  try {
    if (getRiderPushPreferred() && typeof Notification !== 'undefined' && Notification.permission === 'granted') {
      try { await ensureRiderPushFromPreference(); } catch (_) {}
    }
    const subscribed = await isRiderPushSubscribed();
    const preferred = getRiderPushPreferred();
    if (subscribed || preferred) {
      btn.textContent = 'Disable Notifications';
      statusEl.textContent = subscribed ? 'Notifications: Enabled (saved on this device)' : 'Restoring notifications on this device…';
      statusEl.className = 'text-[10px] text-emerald-700 mt-1';
      btn.classList.add('bg-red-50', 'text-red-700', 'border-red-200');
      btn.classList.remove('bg-white');
    } else {
      btn.textContent = 'Enable Notifications';
      statusEl.textContent = 'Notifications: Disabled';
      statusEl.className = 'text-[10px] text-slate-500 mt-1';
      btn.classList.remove('bg-red-50', 'text-red-700', 'border-red-200');
      btn.classList.add('bg-white');
    }
  } catch (e) {
    statusEl.textContent = 'Notification status unavailable';
    statusEl.className = 'text-[10px] text-slate-500 mt-1';
  }
};



function getStewardsScreen() {
  const vtt = document.getElementById('screen-vettt');
  if (vtt && !vtt.classList.contains('hidden')) return 'vettt';
  const vt = document.getElementById('screen-vet');
  if (vt && !vt.classList.contains('hidden')) return 'vet';
  const mr = document.getElementById('screen-medicrider');
  if (mr && !mr.classList.contains('hidden')) return 'medicrider';
  const md = document.getElementById('screen-medic');
  if (md && !md.classList.contains('hidden')) return 'medic';
  const rd = document.getElementById('screen-rider');
  if (rd && !rd.classList.contains('hidden')) return 'rider';
  const cl = document.getElementById('screen-class');
  if (cl && !cl.classList.contains('hidden')) return 'class';
  const st = document.getElementById('screen-stewards');
  if (st && !st.classList.contains('hidden')) return 'stewards';
  const yd = document.getElementById('screen-yarding');
  if (yd && !yd.classList.contains('hidden')) return 'yarding';
  return 'home';
}

function isHomeScreenActive() {
  return getStewardsScreen() === 'home';
}

function isOverlayVisible(el) {
  if (!el) return false;
  if (el.classList.contains('hidden')) return false;
  if (el.classList.contains('flex')) return true;
  try { return el.offsetParent != null || el.style.display === 'flex'; } catch (_) { return false; }
}

function screenHistoryUrl(screen) {
  if (screen === 'stewards') return location.pathname + '#stewards';
  if (screen === 'rider') return location.pathname + '#rider';
  if (screen === 'class') return location.pathname + '#class';
  if (screen === 'medic') return location.pathname + '#medic';
  if (screen === 'medicrider') return location.pathname + '#medicrider';
  if (screen === 'yarding') return location.pathname + '#yarding';
  if (screen === 'vet') return location.pathname + '#vet';
  if (screen === 'vettt') return location.pathname + '#vettt';
  return location.pathname;
}

function homeGuardUrl(n) {
  return location.pathname + '#_g' + String(n || 1);
}

function seedHomeHistoryGuard() {
  try {
    const st = history.state || {};
    // Unique hashes: Android Chrome drops pushState when the URL does not change,
    // so same-URL guards never fire popstate and the PWA just closes.
    if (st.screen === 'home' && Number(st.guard) >= 2 && /^#_g\d+$/.test(location.hash || '')) {
      return;
    }
    const ts = Date.now();
    history.pushState({ screen: 'home', guard: 1, ts: ts }, '', homeGuardUrl(1));
    history.pushState({ screen: 'home', guard: 2, ts: ts + 1 }, '', homeGuardUrl(2));
    history.pushState({ screen: 'home', guard: 3, ts: ts + 2 }, '', homeGuardUrl(3));
  } catch (_) {}
}

function rePushCurrentScreenHistory() {
  try {
    const s = getStewardsScreen();
    if (s === 'home') seedHomeHistoryGuard();
    else history.pushState({ screen: s, ts: Date.now() }, '', screenHistoryUrl(s));
  } catch (_) {}
}

function showCloseAppConfirm() {
  return new Promise((resolve) => {
    const existing = document.getElementById('close-app-confirm-modal');
    if (existing) existing.remove();

    const modal = document.createElement('div');
    modal.id = 'close-app-confirm-modal';
    modal.className = 'fixed inset-0 bg-black/60 flex items-end sm:items-center justify-center z-[9999]';
    modal.setAttribute('role', 'dialog');
    modal.setAttribute('aria-modal', 'true');
    modal.innerHTML =
      '<div class="bg-white w-full sm:w-auto sm:min-w-[320px] sm:rounded-2xl sm:m-4 rounded-t-2xl p-4 shadow-2xl">'
      + '<div class="text-center mb-3">'
      + '<div class="font-semibold text-lg text-[#1C1B18]">Close EvoWelfare?</div>'
      + '<div class="text-sm text-[#6B6A65] mt-1">You will leave the app and return to the phone home screen or previous app.</div>'
      + '</div>'
      + '<div class="flex flex-col gap-2">'
      + '<button type="button" id="close-confirm-cancel" '
      + 'class="w-full py-3 rounded-2xl border border-[rgba(28,27,24,.12)] text-sm font-semibold text-[#1C1B18]">Stay in app</button>'
      + '<button type="button" id="close-confirm-exit" '
      + 'class="w-full py-3 rounded-2xl bg-[#C4540D] text-white text-sm font-semibold">Exit app</button>'
      + '</div></div>';
    document.body.appendChild(modal);

    let settled = false;
    const cleanup = (result) => {
      if (settled) return;
      settled = true;
      try { modal.remove(); } catch (_) {}
      resolve(result);
    };
    // Android blocks a web page from closing its own window/activity via script (deliberate
    // platform security policy — stops pages forcing themselves shut). So tapping "Exit app"
    // can't reliably close on its own; one more physical back press is what actually does it.
    // Rather than silently doing nothing after the tap (which read as the button not working),
    // swap the same modal to say so plainly, and give a real way back out if they change
    // their mind instead of getting stuck.
    const showPressBackAgain = () => {
      modal.innerHTML =
        '<div class="bg-white w-full sm:w-auto sm:min-w-[320px] sm:rounded-2xl sm:m-4 rounded-t-2xl p-4 shadow-2xl">'
        + '<div class="text-center mb-3">'
        + '<div class="font-semibold text-lg text-[#1C1B18]">Press Back once more</div>'
        + '<div class="text-sm text-[#6B6A65] mt-1">Android needs one more back press to actually close the app.</div>'
        + '</div>'
        + '<div class="flex flex-col gap-2">'
        + '<button type="button" id="close-confirm-stay-after-all" '
        + 'class="w-full py-3 rounded-2xl border border-[rgba(28,27,24,.12)] text-sm font-semibold text-[#1C1B18]">Stay in app instead</button>'
        + '</div></div>';
      const stayBtn = modal.querySelector('#close-confirm-stay-after-all');
      if (stayBtn) {
        stayBtn.addEventListener('click', (e) => {
          e.preventDefault();
          e.stopPropagation();
          // Promise already resolved true at this point — just undo the exit state and
          // remove the modal directly rather than routing back through cleanup().
          window.__pwaAllowExit = false;
          window.__pwaExiting = false;
          try { modal.remove(); } catch (_) {}
        }, { once: true });
      }
    };
    const cancelBtn = modal.querySelector('#close-confirm-cancel');
    const exitBtn = modal.querySelector('#close-confirm-exit');
    if (cancelBtn) {
      cancelBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        cleanup(false);
      }, { once: true });
    }
    if (exitBtn) {
      exitBtn.addEventListener('click', (e) => {
        e.preventDefault();
        e.stopPropagation();
        // Resolve now (caller runs exitStewardsApp()) but keep the modal on screen — swap its
        // content to the "press back once more" message instead of just vanishing.
        if (settled) return;
        settled = true;
        resolve(true);
        showPressBackAgain();
      }, { once: true });
    }
    modal.addEventListener('click', (e) => {
      if (e.target === modal) cleanup(false);
    });
    try { setTimeout(() => cancelBtn && cancelBtn.focus(), 50); } catch (_) {}
  });
}

function closeTopOverlayIfOpen() {
  const vetModal = document.getElementById('vet-modal');
  if (isOverlayVisible(vetModal)) {
    try { window.closeVetModal(); } catch (_) {}
    return true;
  }
  const fallModal = document.getElementById('fall-modal');
  if (isOverlayVisible(fallModal)) {
    try { window.closeFallForm(); } catch (_) {}
    return true;
  }
  const closeMod = document.getElementById('close-app-confirm-modal');
  if (closeMod) {
    try { closeMod.remove(); } catch (_) {}
    return true;
  }
  const settings = document.getElementById('settings-modal');
  if (isOverlayVisible(settings)) {
    try { hideSettings(); } catch (_) {}
    return true;
  }
  const login = document.getElementById('login-modal');
  if (isOverlayVisible(login)) {
    try { hideLoginModal(); } catch (_) {}
    return true;
  }
  return false;
}

function navigateAppBack() {
  window._fromPopState = true;
  try {
    const sc = getStewardsScreen();
    if (sc === 'medicrider') window.closeMedicRider();
    else if (sc === 'medic') window.closeMedic();
    else if (sc === 'rider') window.closeRiderDetails();
    else if (sc === 'class') window.closeTimetable();
    else if (sc === 'stewards') window.closeStewards();
    else if (sc === 'yarding') window.closeYarding();
    else if (sc === 'vettt') window.closeVetTimetable();
    else if (sc === 'vet') window.closeVet();
  } catch (e) {
    console.warn('[Stewards] navigateAppBack', e);
  }
  window._fromPopState = false;
  try { rePushCurrentScreenHistory(); } catch (_) {}
}

function exitStewardsApp() {
  // Stop intercepting back / re-seeding history so the system can actually leave.
  window.__pwaAllowExit = true;
  window.__pwaExiting = true;

  const kick = () => {
    try { window.close(); } catch (_) {}
    try { history.back(); } catch (_) {}
  };

  // window.close() on a top-level (not script-opened) window only actually closes once
  // session history is down to a single entry — that's why the old "fire kick() on fixed
  // timers regardless of whether history.go() has landed yet" approach needed a second,
  // genuine physical back press: the very first kick() always ran before the async
  // history.go(-n) had actually settled, so close() was still a no-op at that point.
  // Waiting for the popstate that confirms we've landed on the oldest entry (with a
  // timeout fallback in case popstate doesn't fire) gives close() its real chance to work
  // on the first tap. The fixed-timer kicks stay as a fallback safety net either way.
  let settled = false;
  const onSettled = () => {
    if (settled) return;
    settled = true;
    try { window.removeEventListener('popstate', onSettled); } catch (_) {}
    kick();
    setTimeout(kick, 80);
    setTimeout(kick, 250);
  };

  try {
    window.addEventListener('popstate', onSettled);
    // First jump to the oldest entry in this PWA — once landed (or already there),
    // history.length is 1 and close() is allowed to actually close the window.
    const n = (history.length || 1) - 1;
    if (n > 0) {
      history.go(-n);
      setTimeout(onSettled, 200); // safety net if popstate doesn't fire
    } else {
      onSettled();
    }
  } catch (_) {
    onSettled();
  }

  setTimeout(kick, 400);
  setTimeout(kick, 700);
  try {
    // Last-resort for some Chrome standalone shells
    window.open('', '_self');
    window.close();
  } catch (_) {}
}

function setupBackButtonSupport() {
  if (window.__stewardsBackButtonInstalled) return;
  window.__stewardsBackButtonInstalled = true;

  let _handlingBack = false;
  window.__pwaAllowExit = false;
  window.__pwaExiting = false;

  const trapBack = () => {
    if (window.__pwaAllowExit || window.__pwaExiting) return;

    // Re-trap immediately so Android never sees an empty stack while we handle the back.
    try {
      if (isHomeScreenActive()) {
        history.pushState({ screen: 'home', guard: 9, ts: Date.now() }, '', homeGuardUrl(9));
      }
    } catch (_) {}

    if (_handlingBack) {
      try { seedHomeHistoryGuard(); } catch (_) {}
      return;
    }

    if (closeTopOverlayIfOpen()) {
      try { rePushCurrentScreenHistory(); } catch (_) {}
      return;
    }

    if (isHomeScreenActive()) {
      _handlingBack = true;
      try { seedHomeHistoryGuard(); } catch (_) {}

      showCloseAppConfirm().then((reallyExit) => {
        _handlingBack = false;
        if (!reallyExit) {
          window.__pwaAllowExit = false;
          window.__pwaExiting = false;
          try { seedHomeHistoryGuard(); } catch (_) {}
          return;
        }
        exitStewardsApp();
      }).catch(() => {
        _handlingBack = false;
        window.__pwaAllowExit = false;
        window.__pwaExiting = false;
        try { seedHomeHistoryGuard(); } catch (_) {}
      });
      return;
    }

    navigateAppBack();
  };

  window.addEventListener('popstate', trapBack);

  window.addEventListener('pageshow', () => {
    if (window.__pwaExiting || window.__pwaAllowExit) return;
    _handlingBack = false;
    try {
      if (isHomeScreenActive()) seedHomeHistoryGuard();
      else rePushCurrentScreenHistory();
    } catch (_) {}
  });

  document.addEventListener('visibilitychange', () => {
    if (window.__pwaExiting || window.__pwaAllowExit) return;
    if (document.visibilityState === 'visible') {
      try {
        if (isHomeScreenActive()) seedHomeHistoryGuard();
        else rePushCurrentScreenHistory();
      } catch (_) {}
    }
  });
}


// --------------- Boot ---------------

async function boot() {
  loadSession();
  try { initPWA(); } catch (_) { try { updatePwaInstallUi(); } catch (_) {} }
  renderHome();
  try { setupBackButtonSupport(); } catch (e) { console.warn('[Stewards] back button', e); }
  try { seedHomeHistoryGuard(); } catch (_) {}
  // Store app (Android): Back closes the top pop-up, else goes back one screen, else sends the app to the background.
  try {
    if (window.EvoNative) {
      EvoNative.onBackButton(() => {
        if (closeTopOverlayIfOpen()) return true;
        if (!isHomeScreenActive()) { navigateAppBack(); return true; }
        return false;
      });
    }
  } catch (_) {}
  try {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState !== 'visible') return;
      try { updateHeaderLivePill(); } catch (_) {}
      if (hasRiderId(riderIdFromObject(state.session))) return;
      try { loadSession(); renderHome(); } catch (_) {}
    });
  } catch (_) {}

  // Stale page, or app.js older than version.json: clear caches and reload once (shared evo-update.js). Sign-in is kept.
  try { if (await ensureAppIsLatestFromServer()) return; } catch (_) {}

  // Silently restore a previously enabled push subscription.
  try { ensureRiderPushFromPreference(); } catch (_) {}

  const magic = await tryHandleMagicLinkFromUrl();
  if (magic) return;

  const bootRider = getSessionRiderAutoID();
  if (hasRiderId(bootRider)) {
    try {
      const { appName, deviceName, clientVersion } = getAppDeviceInfo();
      // The person comes from the sign-in token (shared Evo.Common); the id in the body is ignored by the server.
      await apiFetch('/api/auth/record-logon', {
        method: 'POST',
        body: JSON.stringify({ riderAutoID: bootRider, eventNo: (state.session && state.session.eventNo) || 0, appName, deviceName, clientVersion })
      }).catch(() => {});
    } catch (_) {}
    await resolveEventAndLoad();
    restoreScreenAfterHelp();
  }
}

var evoUpdateLoading; // var, not let: registerServiceWorkerEarly() can run before this line
/**
 * EvoUpdate (evo-update.js), set up for this app. A page cached from before evo-update.js existed did not
 * load it, so load it here; resolves null when it cannot be loaded (offline), and the next call tries again.
 */
function evoUpdate() {
  if (!evoUpdateLoading) {
    evoUpdateLoading = new Promise((resolve) => {
      if (window.EvoUpdate) return resolve();
      const p = location.pathname || '/';
      const base = /\.html$/i.test(p) ? p.replace(/[^/]+$/, '') : p.replace(/\/?$/, '/');
      const sc = document.createElement('script');
      sc.src = base + 'evo-update.js?v=' + encodeURIComponent(APP_VERSION);
      sc.onload = sc.onerror = () => resolve();
      setTimeout(resolve, 5000);
      (document.head || document.documentElement).appendChild(sc);
    }).then(() => {
      if (!window.EvoUpdate) { evoUpdateLoading = null; return null; }
      return window.EvoUpdate.configure({ page: 'StewardsApp.html', key: 'stewards', appVersion: APP_VERSION, pageVersion: PAGE_VERSION });
    });
  }
  return evoUpdateLoading;
}

async function forceClearServiceWorkerAndCaches() {
  const u = await evoUpdate();
  if (u) await u.clearCaches();
}

/** version.json on the server, or null when offline. */
async function fetchServerAppVersion() {
  const u = await evoUpdate();
  return u ? u.fetchServerVersion() : null;
}

/** Stale page, or app.js older than version.json: clear caches and reload once. Local data is never touched. */
async function ensureAppIsLatestFromServer() {
  const u = await evoUpdate();
  return u ? u.ensureLatest() : false;
}

function showNewVersionBanner() {
  evoUpdate().then((u) => { if (u) u.showBanner(); });
}

function registerServiceWorkerEarly() {
  evoUpdate().then((u) => {
    if (!u) return;
    u.registerServiceWorker();
    try { if (navigator.serviceWorker) navigator.serviceWorker.ready.then((reg) => { window.swRegistration = reg; }).catch(() => {}); } catch (_) {}
  });
}

/** Settings "Check for latest version". Keeps sign-in. */
async function forceAppUpdateAndReload() {
  try {
    const btn = document.getElementById('settings-force-update-btn');
    if (btn) { btn.disabled = true; btn.textContent = 'Clearing cache…'; }
  } catch (_) {}
  const u = await evoUpdate();
  if (u) return u.forceUpdate();
  location.replace(location.pathname + '?_reset=' + Date.now());
}

window.forceAppUpdateAndReload = forceAppUpdateAndReload;
window.forceClearServiceWorkerAndCaches = forceClearServiceWorkerAndCaches;
window.showNewVersionBanner = showNewVersionBanner;
window.ensureAppIsLatestFromServer = ensureAppIsLatestFromServer;
window.fetchServerAppVersion = fetchServerAppVersion;
registerServiceWorkerEarly();

// app.js is loaded by the version.json bootstrap AFTER an async fetch.
// By then DOMContentLoaded has usually already fired, so a listener-only boot
// never runs — the signed-out home screen stays up and the saved login is ignored.
function bootApp() {
  try {
    if (window.__stewardsBooted) return;
    window.__stewardsBooted = true;
    if (typeof window.stewardsCleanupUrlAfterReset === 'function') {
      try { window.stewardsCleanupUrlAfterReset(); } catch (_) {}
    }
    Promise.resolve()
      .then(() => boot())
      .catch((e) => console.error('[Stewards] boot', e));
  } catch (e) {
    console.error('[Stewards] bootApp failed', e);
  }
}
(window.EvoAuth && EvoAuth.whenReady
  || window.EvoEnv && EvoEnv.whenReady
  || function (fn) {
      if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', fn, { once: true });
      else fn();
    }
)(bootApp);


window.addEventListener('online', () => {
  try { updateHeaderLivePill(); } catch (_) {}
  if (hasRiderId(getSessionRiderAutoID()) && !hasEntityId(state.session && state.session.eventNo)) noEventTick(true);
});
window.addEventListener('offline', () => {
  try { updateHeaderLivePill(); } catch (_) {}
});

// For tests (jsdom) and the console.
window.resolveEventAndLoad = resolveEventAndLoad;
window.filterRiders = filterRiders;
window.filterTimetables = filterTimetables;
window.medPill = medPill;
window.medState = medState;
window.readOutbox = readOutbox;
window.noteState = noteState;
