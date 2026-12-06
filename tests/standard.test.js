// EvoStewards standard app checks (as the other Evo apps): session token on every call, shared /api/event/current, not-listed
// recheck, offline start, home Stewards button -> empty Stewards screen, bundled assets, help page, versions in step.
// Loads the real StewardsApp.html + app.js in jsdom.   cd tests && npm install && npm test
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const web = path.resolve(__dirname, '..', 'StewardsApi', 'wwwroot') + '/';
const html = fs.readFileSync(web + 'StewardsApp.html', 'utf8');
const resp = (status, obj) => { const t = JSON.stringify(obj); return { ok: status >= 200 && status < 300, status, statusText: String(status), headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json' : null) }, text: async () => t, json: async () => JSON.parse(t) }; };

let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' -> ' + x : '')); } };
const quiet = () => { const l = console.log, wn = console.warn, e = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; return () => { console.log = l; console.warn = wn; console.error = e; }; };
const hidden = (w, id) => w.document.getElementById(id).classList.contains('hidden');

async function boot(net, pre) {
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/gi, ''), { url: 'https://app.evoevents.co.nz/stewardsapp/StewardsApp.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window; const calls = [];
  if (pre) pre(w);
  w.fetch = async (url, opts) => {
    const u = String(url);
    const auth = opts && opts.headers && opts.headers.Authorization;
    calls.push({ u, auth, body: opts && opts.body });
    if (net.offline) throw new TypeError('Failed to fetch');
    if (/\/api\/auth\/refresh/.test(u)) return net.refreshOk ? resp(200, { success: true, token: 'new-token', refreshToken: 'new-refresh' }) : resp(401, {});
    if (net.expired && auth === 'Bearer old-token') return resp(401, {});
    if (/event\/current/.test(u)) return resp(200, net.event || { eventNo: 0, testEventAllowed: false, message: 'none' });
    if (/version\.json/.test(u)) return resp(200, { build: 'x' });
    if (/stewards\/riders/.test(u)) return net.ridersStatus ? resp(net.ridersStatus, { success: false, message: 'You are not a steward on this event.' })
      : resp(200, { success: true, loadedAt: '2026-12-07T01:00:00Z', riders: net.riders || [] });
    return resp(200, { success: true });
  };
  w.alert = () => {}; w.confirm = () => true; w.scrollTo = () => {};
  w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} }));
  for (const f of ['evo-native.js', 'evo-env.js', 'evo-auth.js', 'evo-event.js']) { try { w.eval(fs.readFileSync(web + f, 'utf8')); } catch (_) {} }
  const q = quiet();
  w.eval(fs.readFileSync(web + 'app.js', 'utf8') + '\n;window.__t = { state, get timer() { return noEventTimer; }, getDefaultApiBase };');
  await new Promise(r => setTimeout(r, 150));
  q();
  return { w, calls, st: w.__t.state };
}

(async () => {
  // 1. Signed in, not listed anywhere: no event, message, 30 s recheck, no Stewards button; token sent, no id in the URL.
  {
    const { w, calls, st } = await boot({ event: { eventNo: 0, testEventAllowed: false, message: 'x' } }, (w) => {
      w.localStorage.setItem('STEWARDS_APP_TOKEN', 'tok-1');
    });
    st.session = { riderAutoID: -1773162250, eventNo: 0 };
    const q = quiet(); await w.resolveEventAndLoad(); q();
    const ev = calls.find(c => /event\/current/.test(c.u));
    check('event/current called', !!ev);
    check('event/current is under /stewardsapp', ev && ev.u.startsWith('https://app.evoevents.co.nz/stewardsapp/api/event/current'), ev && ev.u);
    check('event/current has no riderAutoID in the URL (identity from token)', ev && !/riderAutoID/.test(ev.u), ev && ev.u);
    check('session token sent as Bearer', ev && ev.auth === 'Bearer tok-1', ev && ev.auth);
    check('own token key (not the shared EVO_APP_TOKEN)', w.localStorage.getItem('EVO_APP_TOKEN') == null);
    check('not listed: no event opened', Number(st.session.eventNo) === 0);
    check('not listed: message says not listed', /not listed/i.test(st.noEventMessage), st.noEventMessage);
    check('not listed: recheck line shown', !hidden(w, 'home-no-event-recheck'));
    check('not listed: rechecking every 30 s', !!w.__t.timer);
    check('not listed: no Stewards button', hidden(w, 'home-role-buttons'));
  }
  // 2. Listed: event opens, fresh token saved, recheck stops, Stewards button opens the empty Stewards screen and Home comes back.
  {
    const { w, st } = await boot({ event: { eventNo: 2135888624, realEventNo: 2135888624, desc: 'Multi-Discipline Test Event', isTestEvent: true, token: 'tok-2' } }, (w) => {
      w.localStorage.setItem('STEWARDS_APP_TOKEN', 'tok-1');
    });
    st.session = { riderAutoID: 9, eventNo: 0 };
    const q = quiet(); await w.resolveEventAndLoad(); q();
    check('listed: event opened', Number(st.session.eventNo) === 2135888624);
    check('listed: token from event/current saved', w.localStorage.getItem('STEWARDS_APP_TOKEN') === 'tok-2');
    check('listed: no recheck timer', !w.__t.timer);
    check('listed: Stewards button shown', !hidden(w, 'home-role-buttons') && /Stewards/.test(w.document.getElementById('home-stewards-btn').textContent));
    check('listed: test event is labelled', /test event/i.test(w.document.getElementById('home-event-meta').textContent));
    w.openStewards();
    await new Promise(r => setTimeout(r, 50));
    check('Stewards: screen opens, home hidden', !hidden(w, 'screen-stewards') && hidden(w, 'home-signed-in'));
    check('Stewards: shows the event', /Multi-Discipline/.test(w.document.getElementById('stewards-event-label').textContent));
    w.closeStewards();
    check('Stewards: Home brings home back', hidden(w, 'screen-stewards') && !hidden(w, 'home-signed-in'));
  }
  // 2b. Rider list: alphabetical, three searches, Details button, saved for no signal, refused when not a steward.
  {
    const R = (id, first, last, backs, yards, horses) => ({ RiderAutoID: id, FirstName: first, LastName: last, BackNos: backs, YardNos: yards,
      Entries: horses.map((h, i) => ({ BackNo: backs[i] || 0, HorseName: h })) });
    const riders = [
      R(-5, 'Zoe', 'Smith', [12], ['B4'], ['Dandy']),
      R(7, 'Anna', "O'Brien", [101, 102], ['A10', 'A2'], ['Bolt', 'Comet']),
      R(8, 'Bob', 'Adams', [3], [], ['Echo']),
      R(9, 'Amy', 'smith', [45], ['A12'], ['Fizz'])
    ];
    const { w, calls, st } = await boot({ event: { eventNo: 2135888624, desc: 'Show' }, riders }, (w) => {
      w.localStorage.setItem('STEWARDS_APP_TOKEN', 'tok-1');
    });
    st.session = { riderAutoID: 9, eventNo: 0 };
    let q = quiet(); await w.resolveEventAndLoad(); w.openStewards(); await new Promise(r => setTimeout(r, 80)); q();
    const rc = calls.find(c => /stewards\/riders/.test(c.u));
    check('riders: loaded for the event with the token', rc && /eventNo=2135888624/.test(rc.u) && rc.auth === 'Bearer tok-1', rc && rc.u);
    const names = () => [...w.document.querySelectorAll('#stewards-rider-list .rider-row .font-semibold')].map(e => e.textContent);
    check('riders: alphabetical by surname, then first name', JSON.stringify(names()) === JSON.stringify(['Adams, Bob', "O'Brien, Anna", 'smith, Amy', 'Smith, Zoe']), names().join(' | '));
    check('riders: count shown', /^4 riders/.test(w.document.getElementById('stewards-count').textContent));
    check('riders: back no and yard chips shown', /#101/.test(w.document.getElementById('stewards-rider-list').textContent) && /Yard A2/.test(w.document.getElementById('stewards-rider-list').textContent));
    check('riders: a Details button per rider', w.document.querySelectorAll('#stewards-rider-list .details-btn').length === 4);
    const search = (mode, text) => { w.setStewardsSearchMode(mode); const i = w.document.getElementById('stewards-search'); i.value = text; w.onStewardsSearchInput(); return names(); };
    check('search surname: starts with, any case', JSON.stringify(search('surname', 'SMI')) === JSON.stringify(['smith, Amy', 'Smith, Zoe']));
    check('search surname: apostrophe ignored', JSON.stringify(search('surname', 'obr')) === JSON.stringify(["O'Brien, Anna"]));
    check('search back no: exact number', JSON.stringify(search('backno', '12')) === JSON.stringify(['Smith, Zoe']));
    check('search back no: second horse found', JSON.stringify(search('backno', '102')) === JSON.stringify(["O'Brien, Anna"]));
    check('search back no: keyboard is numeric', w.document.getElementById('stewards-search').getAttribute('inputmode') === 'numeric');
    check('search yard no: starts with, any case', JSON.stringify(search('yard', 'a1')) === JSON.stringify(["O'Brien, Anna", 'smith, Amy']));
    check('search: no match says so', search('surname', 'zzz').length === 0 && /No rider matches/.test(w.document.getElementById('stewards-rider-list').textContent));
    check('search: changing mode clears the box', (w.setStewardsSearchMode('surname'), w.document.getElementById('stewards-search').value === '' && names().length === 4));
    check('search: count shows matches of total', (search('surname', 'smith'), /^2 of 4 riders/.test(w.document.getElementById('stewards-count').textContent)));
    w.openRiderDetails(-5);
    check('details: opens for the rider (negative id)', !hidden(w, 'screen-rider') && hidden(w, 'screen-stewards') && /Zoe Smith/.test(w.document.getElementById('rider-name').textContent));
    check('details: still to be developed', /still to be developed/i.test(w.document.getElementById('rider-details-empty').textContent));
    w.closeRiderDetails();
    check('details: back returns to the list, search kept', !hidden(w, 'screen-stewards') && names().length === 2);
    check('riders: list saved on the phone', JSON.parse(w.localStorage.getItem('stewards_riders_v1_2135888624')).riders.length === 4);
  }
  {
    const { w, st } = await boot({ offline: true }, (w) => {
      w.localStorage.setItem('stewards_riders_v1_77', JSON.stringify({ riders: [{ RiderAutoID: 1, FirstName: 'A', LastName: 'Saved', BackNos: [1], YardNos: [] }], loadedAt: '2026-12-07T01:00:00Z' }));
    });
    st.session = { riderAutoID: 9, eventNo: 77, eventDesc: 'Saturday Show' };
    const q = quiet(); w.openStewards(); await new Promise(r => setTimeout(r, 50)); q();
    check('no signal: saved list shown', /Saved, A/.test(w.document.getElementById('stewards-rider-list').textContent));
    check('no signal: says it is the saved list', /saved on this phone/.test(w.document.getElementById('stewards-status').textContent));
  }
  {
    const { w, st } = await boot({ ridersStatus: 403 });
    st.session = { riderAutoID: 9, eventNo: 5, eventDesc: 'Show' };
    const q = quiet(); w.openStewards(); await new Promise(r => setTimeout(r, 50)); q();
    check('not a steward: message shown, no list', /not a steward/.test(w.document.getElementById('stewards-status').textContent)
      && !w.document.querySelector('#stewards-rider-list .rider-row'));
  }
  // 3. Expired access token: refreshed once and the call retried.
  {
    const { w, calls, st } = await boot({ expired: true, refreshOk: true, event: { eventNo: 5, desc: 'Show' } }, (w) => {
      w.localStorage.setItem('STEWARDS_APP_TOKEN', 'old-token');
      w.localStorage.setItem('STEWARDS_APP_REFRESH', 'r-1');
    });
    st.session = { riderAutoID: 9, eventNo: 0 };
    const q = quiet(); await w.resolveEventAndLoad(); q();
    check('expired token: refresh called', calls.some(c => /auth\/refresh/.test(c.u)));
    check('expired token: retried with the new token', calls.some(c => /event\/current/.test(c.u) && c.auth === 'Bearer new-token'));
    check('expired token: event opened after refresh', Number(st.session.eventNo) === 5);
  }
  // 4. Offline start keeps the event this phone had.
  {
    const { w, st } = await boot({ offline: true });
    st.session = { riderAutoID: 9, eventNo: 77, eventDesc: 'Saturday Show' };
    Object.defineProperty(w.navigator, 'onLine', { configurable: true, get: () => false });
    const q = quiet(); await w.resolveEventAndLoad(); q();
    check('offline: keeps cached event', Number(st.session.eventNo) === 77 && st.session.eventDesc === 'Saturday Show');
  }
  // 5. No answer from the server (online but fetch fails) also keeps the cached event.
  {
    const { w, st } = await boot({ offline: true });
    st.session = { riderAutoID: 9, eventNo: 78, eventDesc: 'Sunday Show' };
    const q = quiet(); await w.resolveEventAndLoad(); q();
    check('server unreachable: keeps cached event', Number(st.session.eventNo) === 78);
  }
  // 6. Sign out clears the tokens and shows sign-in.
  {
    const { w, st } = await boot({}, (w) => {
      w.localStorage.setItem('STEWARDS_APP_TOKEN', 't');
      w.localStorage.setItem('STEWARDS_APP_REFRESH', 'r');
    });
    st.session = { riderAutoID: 9, eventNo: 5 };
    const q = quiet(); w.signOutAndShowLogin(); q();
    check('sign out: tokens cleared', !w.localStorage.getItem('STEWARDS_APP_TOKEN') && !w.localStorage.getItem('STEWARDS_APP_REFRESH'));
    check('sign out: sign-in shown', !hidden(w, 'login-modal') && !hidden(w, 'home-signed-out'));
  }
  // 7. Store app: the API base is the production server.
  {
    const { w } = await boot({}, (w) => { w.Capacitor = { isNativePlatform: () => true }; });
    check('store app: API base is app.evoevents.co.nz/stewardsapp', w.__t.getDefaultApiBase() === 'https://app.evoevents.co.nz/stewardsapp');
    check('store app: html.native-app set', w.document.documentElement.classList.contains('native-app'));
  }

  // 8. Static: no CDN at run time, shared scripts loaded, safe area, versions match, store groundwork.
  const appJs = fs.readFileSync(web + 'app.js', 'utf8');
  const sw = fs.readFileSync(web + 'sw.js', 'utf8');
  const ver = JSON.parse(fs.readFileSync(web + 'version.json', 'utf8'));
  const appVer = /const APP_VERSION = '([^']+)'/.exec(appJs)[1];
  check('no CDN scripts or styles', !/cdn\.tailwindcss|unpkg\.com|fonts\.googleapis|cdnjs/.test(html));
  check('loads evo-native.js and evo-update.js', /'evo-native\.js'/.test(html) && /'evo-update\.js'/.test(html));
  check('viewport-fit=cover + safe-area CSS', /viewport-fit=cover/.test(html) && /safe-area-inset-top/.test(html));
  check('service worker is the shared evo-sw.js', /importScripts\('evo-sw\.js/.test(sw) && /EvoSW\.start/.test(sw) && /page: 'StewardsApp\.html'/.test(sw));
  check('sw keeps the push handlers', /addEventListener\('push'/.test(sw));
  check('version.json build = app.js = page FALLBACK/BUILD = sw cache', ver.build === appVer && ver.version === appVer
    && html.includes("var FALLBACK = '" + appVer + "'") && html.includes("var BUILD = '" + appVer + "'") && sw.includes(appVer));
  for (const f of ['evo-native.js', 'evo-env.js', 'evo-auth.js', 'evo-event.js', 'evo-install.js', 'evo-open.js', 'evo-update.js', 'evo-sw.js',
    'tailwind.css', 'index.html', 'open.html', 'manifest.json', 'icon-192.png', 'icon-512.png', 'apple-touch-icon.png', 'fonts/dm-sans-latin-400-normal.woff2']) {
    check('bundled: ' + f, fs.existsSync(web + f));
  }
  const rootDir = path.resolve(__dirname, '..') + '/';
  for (const f of ['evo-native.js', 'evo-env.js', 'evo-auth.js', 'evo-event.js', 'evo-install.js', 'evo-open.js', 'evo-update.js', 'evo-sw.js']) {
    check('shared ' + f + ': root copy = wwwroot copy', fs.readFileSync(rootDir + f, 'utf8') === fs.readFileSync(web + f, 'utf8'));
  }
  check('index.html (store entry) tells the OTA updater and opens StewardsApp.html', /notifyAppReady/.test(fs.readFileSync(web + 'index.html', 'utf8'))
    && /StewardsApp\.html/.test(fs.readFileSync(web + 'index.html', 'utf8')));
  const cap = fs.readFileSync(rootDir + 'capacitor.config.ts', 'utf8');
  check('capacitor: EvoStewards, nz.evoevents.stewards, OTA /stewardsapp', /appName: 'EvoStewards'/.test(cap) && /nz\.evoevents\.stewards/.test(cap) && /\/stewardsapp\/api\/ota\/latest/.test(cap));
  const pub = fs.readFileSync(rootDir + 'StewardsApi/Publish-Prod.ps1', 'utf8');
  check('publish: OTA bundle stewards-<version>.zip with forward-slash paths', /stewards-\$ver\.zip/.test(pub) && /New-ForwardSlashZip/.test(pub) && /Replace\('\\', '\/'\)/.test(pub));
  check('no forgot / set password flow (removed on the server)', !/set-password|find-riders-by-email/.test(appJs));
  check('no leftovers from the EndRider template', !/EndRider|endrider|GPS/i.test(appJs.replace(/StewardsApp/g, '')) && !/EndRider|endrider/i.test(html));

  // 9. Help: each screen has Part 1 and Part 2, and the app's help keys exist.
  const help = fs.readFileSync(web + 'training/Stewards_Help.html', 'utf8');
  for (const k of ['home', 'stewards']) {
    check('help ' + k + ': normal + exceptions', help.includes('id="' + k + '-normal"') && help.includes('id="' + k + '-exceptions"') && help.includes('id="' + k + '-xa"'));
    check('help ' + k + ': button in the app', html.includes("openHelp('" + k + "')"));
  }
  check('help page has no CDN', !/https?:\/\//.test(help.replace(/<!--[\s\S]*?-->/g, '')));
  check('help page returns to StewardsApp.html', /stewardsHelpReturn/.test(help) && /StewardsApp\.html/.test(help));

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})();
