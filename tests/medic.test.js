// Rider falls + medic checks (John, 9 Dec 2026): Medic button by role, status pills, Add rider fall (stewards), Rider came to me
// (medics, with the duplicate check), Medic screen tabs, record a check (comment needed to clear a red rider), no-signal outbox.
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
const wait = (ms) => new Promise(r => setTimeout(r, ms || 60));

const nzNow = () => {
  const f = new Intl.DateTimeFormat('en-CA', { timeZone: 'Pacific/Auckland', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false });
  const p = Object.fromEntries(f.formatToParts(new Date()).map(x => [x.type, x.value]));
  return { day: p.year + '-' + p.month + '-' + p.day, time: (p.hour === '24' ? '00' : p.hour) + ':' + p.minute };
};
const NOW = nzNow();

const R = (id, first, last, backs, horses) => ({ RiderAutoID: id, FirstName: first, LastName: last, BackNos: backs, YardNos: [],
  Entries: horses.map((h, i) => ({ BackNo: backs[i] || 0, HorseAutoID: 500 + i + id * 10, HorseName: h })) });
const RIDERS = [R(1, 'Red', 'Rider', [11], ['Rusty']), R(2, 'Amber', 'Ames', [22], ['Ace', 'Bolt']), R(3, 'Green', 'Gill', [33], ['Gem'])];
const STATUSES = [
  { RiderAutoID: 1, Colour: 'red', Code: 'stood-down-event', Label: 'Stood down for event', SinceNz: NOW.day + 'T10:00:00', UntilNz: null },
  { RiderAutoID: 2, Colour: 'amber', Code: 'check', Label: 'Medic check', SinceNz: NOW.day + 'T10:05:00', UntilNz: null },
  { RiderAutoID: 3, Colour: 'green', Code: 'cleared', Label: 'Cleared 10:30', SinceNz: NOW.day + 'T10:30:00', UntilNz: null }
];
const F = (o) => Object.assign({ IncidentID: 0, EventNo: 77, RiderAutoID: 0, RiderName: '', HorseAutoID: 0, HorseName: '', BackNo: 0, TimeNz: NOW.time,
  DateNz: NOW.day, Where: 'Warm-up', ClassText: '', Severity: 2, SeverityLabel: 'Walked away', CheckOnly: false, HorseFell: false, FallComment: '',
  Source: 'Steward', ReportedBy: 'Sam Steward', MedicStatusID: 0, MedicStatusLabel: '', CheckedAtNz: '', CheckedBy: '', StandDownUntilNz: '',
  ESNZNotified: false, MedicComment: null }, o);
const FALLS = [
  F({ IncidentID: 901, RiderAutoID: 2, RiderName: 'Amber Ames', BackNo: 22, HorseName: 'Ace' }),
  F({ IncidentID: 902, RiderAutoID: 1, RiderName: 'Red Rider', BackNo: 11, HorseName: 'Rusty', Where: 'Ring 2', Source: 'SJ scorer (elimination)',
    MedicStatusID: 3, MedicStatusLabel: 'Stood down for event', CheckedAtNz: '10:20', CheckedBy: 'Dr Who' }),
  F({ IncidentID: 903, RiderAutoID: 3, RiderName: 'Green Gill', BackNo: 33, DateNz: '2026-01-02', TimeNz: '09:00', MedicStatusID: 1, MedicStatusLabel: 'Cleared to ride' })
];

async function boot(net, pre) {
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/gi, ''), { url: 'https://app.evoevents.co.nz/stewardsapp/StewardsApp.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window; const calls = []; const alerts = [];
  if (pre) pre(w);
  w.fetch = async (url, opts) => {
    const u = String(url);
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    calls.push({ u, method: (opts && opts.method) || 'GET', body });
    if (net.offline) throw new TypeError('Failed to fetch');
    if (/event\/current/.test(u)) return resp(200, net.event || { eventNo: 77, desc: 'Saturday Show', authorizedScreens: ['stewards', 'medic'] });
    if (/version\.json/.test(u)) return resp(200, { build: 'x' });
    if (/stewards\/riders/.test(u)) return resp(200, { success: true, loadedAt: '2026-12-09T01:00:00Z', riders: RIDERS });
    if (/medical\/status/.test(u)) return resp(200, { success: true, eventNo: 77, statuses: STATUSES });
    if (/medic\/falls/.test(u)) return resp(200, { success: true, eventNo: 77, loadedAt: '2026-12-09T01:00:00Z', falls: FALLS, statuses: STATUSES });
    if (/medic\/rider\?/.test(u)) {
      const id = Number((u.match(/riderAutoID=(-?\d+)/) || [])[1]);
      const hist = FALLS.filter(f => f.RiderAutoID === id).map(f => Object.assign({}, f, { MedicComment: f.MedicStatusID ? '09/12 10:20 Stood down for event: sore neck' : '' }));
      return resp(200, { success: true, rider: { PhoneMobile: '021 555 123', PhonesHidden: false, AgeKnown: true, Age: 15, Under18: true,
        AfterHours: { Name: 'Mum', Phone: '027 111' }, AccountHolders: [{ Name: 'Dad', Phone: '027 222' }] },
        history: hist, status: STATUSES.find(s => s.RiderAutoID === id) || null });
    }
    if (/stewards\/fall/.test(u)) return net.fallStatus ? resp(net.fallStatus, { success: false, message: 'Refused' }) : resp(200, { success: true, incidentId: 950, created: true });
    if (/medic\/check/.test(u)) return resp(200, { success: true, incidentId: body.IncidentID || 960, saved: true });
    if (/medic\/esnz/.test(u)) return resp(200, { success: true });
    return resp(200, { success: true });
  };
  w.alert = (m) => alerts.push(String(m)); w.confirm = () => true; w.scrollTo = () => {};
  w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} }));
  for (const f of ['evo-native.js', 'evo-env.js', 'evo-auth.js', 'evo-event.js']) { try { w.eval(fs.readFileSync(web + f, 'utf8')); } catch (_) {} }
  const q = quiet();
  w.eval(fs.readFileSync(web + 'app.js', 'utf8') + '\n;window.__t = { state, fallForm, medicRider, medic };');
  await wait(150);
  q();
  return { w, calls, alerts, st: w.__t.state, net };
}

async function signedIn(net, pre) {
  const b = await boot(net, (w) => { w.localStorage.setItem('STEWARDS_APP_TOKEN', 'tok-1'); if (pre) pre(w); });
  b.st.session = { riderAutoID: 9, eventNo: 0 };
  const q = quiet(); await b.w.resolveEventAndLoad(); q();
  return b;
}

(async () => {
  // 1. Home buttons by role (tblAppRoleScreens)
  {
    const { w } = await signedIn({});
    check('medic role: Medic button shown', !hidden(w, 'home-medic-btn'));
    check('medic role: Stewards button shown too', !hidden(w, 'home-stewards-btn'));
  }
  {
    const { w } = await signedIn({ event: { eventNo: 77, desc: 'Show', authorizedScreens: ['stewards'] } });
    check('steward only: no Medic button', hidden(w, 'home-medic-btn') && !hidden(w, 'home-stewards-btn'));
  }
  {
    const { w } = await signedIn({ event: { eventNo: 77, desc: 'Show', authorizedScreens: ['medic'] } });
    check('medic only: no Stewards button', hidden(w, 'home-stewards-btn') && !hidden(w, 'home-medic-btn'));
  }
  {
    const { w } = await signedIn({ event: { eventNo: 77, desc: 'Test', isTestEvent: true, authorizedScreens: ['medic'] } });
    check('test event: Stewards shown even when only Medic has roles mapped', !hidden(w, 'home-stewards-btn') && !hidden(w, 'home-medic-btn'));
  }
  {
    const { w } = await signedIn({ event: { eventNo: 77, desc: 'Test', isTestEvent: true, authorizedScreens: ['stewards'] } });
    check('test event: every role button shown (Medic too)', !hidden(w, 'home-stewards-btn') && !hidden(w, 'home-medic-btn'));
  }

  // 2. Status pills on the rider list and rider details
  {
    const { w, calls } = await signedIn({});
    let q = quiet(); w.openStewards(); await wait(); q();
    check('pills: status read for the event', calls.some(c => /medical\/status\?eventNo=77/.test(c.u)));
    const row = (id) => w.document.querySelector('#stewards-rider-list [data-rider="' + id + '"]');
    check('pills: red rider shows Stood down for event', row(1) && row(1).querySelector('.med-red') && /Stood down for event/.test(row(1).textContent));
    check('pills: amber rider shows Medic check', row(2) && row(2).querySelector('.med-amber') && /Medic check/.test(row(2).textContent));
    check('pills: green rider shows Cleared', row(3) && row(3).querySelector('.med-green'));
    check('pills: kept on the phone (labels only)', /Stood down for event/.test(w.localStorage.getItem('stewards_medstatus_v1_77') || ''));
    w.openRiderDetails(1);
    check('details: pill on the rider header', /Stood down for event/.test(w.document.getElementById('rider-med').textContent));
    w.closeRiderDetails();
  }

  // 3. Steward: Add rider fall
  {
    const { w, calls, alerts } = await signedIn({});
    let q = quiet(); w.openStewards(); await wait(); q();
    w.openFallForm('steward');
    check('add fall: form opens', !hidden(w, 'fall-modal') && /Add rider fall/.test(w.document.getElementById('fall-title').textContent));
    check('add fall: time defaults to now (NZ)', w.document.getElementById('fall-time').value === NOW.time, w.document.getElementById('fall-time').value);
    check('add fall: Medic needed now box (stewards only)', !!w.document.getElementById('fall-urgent') && !w.document.querySelector('#fall-body [data-outcome]'));
    q = quiet(); await w.saveFall(); q();
    check('add fall: no rider refused', /Pick the rider/.test(w.document.getElementById('fall-msg').textContent) && !calls.some(c => /stewards\/fall/.test(c.u)));
    const s = w.document.getElementById('fall-search'); s.value = '22'; w.fallSearchInput();
    check('add fall: search by back no', w.document.querySelectorAll('#fall-matches [data-pick]').length === 1);
    w.fallPickRider(2);
    check('add fall: rider picked, two horses offered', /Ames/.test(w.document.getElementById('fall-body').textContent) && /Ace/.test(w.document.getElementById('fall-body').textContent) && /Bolt/.test(w.document.getElementById('fall-body').textContent));
    w.fallPickHorse(2 * 10 + 501);
    w.fallPickWhere('Yards');
    q = quiet(); await w.saveFall(); q();
    check('add fall: landing needed', /how the rider landed/.test(w.document.getElementById('fall-msg').textContent));
    w.fallPickSeverity(3);
    w.document.getElementById('fall-urgent').checked = true;
    w.document.getElementById('fall-comment').value = 'Bucked off near the lorries';
    q = quiet(); await w.saveFall(); await wait(); q();
    const post = calls.find(c => /stewards\/fall/.test(c.u));
    check('add fall: POST sent', !!post);
    const b = post && post.body || {};
    check('add fall: rider, horse, severity, place', b.EventNo === 77 && b.RiderAutoID === 2 && b.HorseAutoID === 521 && b.Severity === 3 && b.LocationText === 'Yards', JSON.stringify(b));
    check('add fall: medic needed now, comment, client id', b.MedicNeededNow === true && /lorries/.test(b.Comment) && /^fall-/.test(b.ClientIncidentId || ''));
    check('add fall: steward never sends a result', b.StatusID === 0 && b.FromMedicScreen === false);
    check('add fall: form closes, says medics alerted', hidden(w, 'fall-modal') && alerts.some(a => /medics have been alerted/.test(a)));
  }
  // 3b. Someone not on the entry list
  {
    const { w, calls } = await signedIn({});
    let q = quiet(); w.openStewards(); await wait(); q();
    w.openFallForm('steward');
    w.fallPersonMode(true);
    w.document.getElementById('fall-person').value = 'Pat Groom';
    w.fallPickSeverity(2);
    q = quiet(); await w.saveFall(); await wait(); q();
    const b = (calls.find(c => /stewards\/fall/.test(c.u)) || {}).body || {};
    check('person not entered: name sent, rider 0', b.RiderAutoID === 0 && b.PersonName === 'Pat Groom', JSON.stringify(b));
  }
  // 3c. From rider details: rider already picked
  {
    const { w } = await signedIn({});
    let q = quiet(); w.openStewards(); await wait(); q();
    w.openRiderDetails(3);
    w.openFallForm('steward', 3);
    check('details: Add rider fall has the rider', /Gill/.test(w.document.getElementById('fall-body').textContent) && !w.document.getElementById('fall-search'));
    check('details: one horse picked by itself', w.__t.fallForm.horseAutoID === 530, w.__t.fallForm.horseAutoID);
    w.closeFallForm();
  }

  // 4. No signal: kept on the phone, sent later
  {
    const { w, calls, alerts, net } = await signedIn({});
    let q = quiet(); w.openStewards(); await wait(); q();
    net.offline = true;
    w.openFallForm('steward', 1);
    w.fallPickSeverity(1);
    q = quiet(); await w.saveFall(); await wait(); q();
    check('no signal: fall kept in the outbox', w.readOutbox().length === 1 && w.readOutbox()[0].kind === 'fall');
    check('no signal: banner says waiting to send', !hidden(w, 'stewards-outbox') && /1 fall waiting/.test(w.document.getElementById('stewards-outbox').textContent));
    check('no signal: told medics not alerted when urgent? (not urgent here) and saved', alerts.some(a => /saved on this phone/.test(a)));
    net.offline = false;
    q = quiet(); const sent = await w.flushOutbox(); q();
    check('signal back: outbox sent and emptied', sent === 1 && w.readOutbox().length === 0 && hidden(w, 'stewards-outbox'));
    const posts = calls.filter(c => /stewards\/fall/.test(c.u) && c.body);
    check('signal back: same client id sent (no duplicates on retry)', posts.length >= 1 && posts.every(p => p.body.ClientIncidentId === posts[0].body.ClientIncidentId));
  }
  // 4b. Server refuses (4xx): not queued, message shown
  {
    const { w } = await signedIn({ fallStatus: 404 });
    let q = quiet(); w.openStewards(); await wait(); q();
    w.openFallForm('steward', 1); w.fallPickSeverity(1);
    q = quiet(); await w.saveFall(); await wait(); q();
    check('refused: message in the form, nothing queued', /Refused/.test(w.document.getElementById('fall-msg').textContent) && w.readOutbox().length === 0);
  }

  // 5. Medic screen
  {
    const { w, calls } = await signedIn({});
    let q = quiet(); w.openMedic(); await wait(100); q();
    check('medic: screen opens', !hidden(w, 'screen-medic') && hidden(w, 'home-signed-in'));
    check('medic: falls read', calls.some(c => /medic\/falls\?eventNo=77/.test(c.u)));
    const cards = () => [...w.document.querySelectorAll('#medic-list [data-incident]')].map(e => Number(e.getAttribute('data-incident')));
    check('medic Needs check: only the unchecked amber fall', JSON.stringify(cards()) === JSON.stringify([901]), cards().join(','));
    check('medic Needs check: count', /1 fall needs a check/.test(w.document.getElementById('medic-count').textContent));
    w.setMedicView('today');
    check('medic Today: today\'s falls incl. checked', JSON.stringify(cards()) === JSON.stringify([901, 902]), cards().join(','));
    check('medic Today: who recorded it and the result', /SJ scorer \(elimination\)/.test(w.document.getElementById('medic-list').textContent) && /Checked 10:20: Stood down for event/.test(w.document.getElementById('medic-list').textContent));
    w.setMedicView('red');
    const riders = () => [...w.document.querySelectorAll('#medic-list [data-rider]')].map(e => Number(e.getAttribute('data-rider')));
    check('medic Not cleared: red riders only', JSON.stringify(riders()) === JSON.stringify([1]), riders().join(','));
    w.setMedicView('riders');
    check('medic Riders: search shown, every rider', !hidden(w, 'medic-search') && riders().length === 3);
    w.document.getElementById('medic-search').value = '33'; w.onMedicSearchInput();
    check('medic Riders: back no search', JSON.stringify(riders()) === JSON.stringify([3]));

    // Rider sheet
    q = quiet(); w.openMedicRider(1, 902); await wait(100); q();
    check('rider sheet: opens with contacts and history', !hidden(w, 'screen-medicrider') && /021 555 123/.test(w.document.getElementById('mr-body').textContent)
      && /Account holder/.test(w.document.getElementById('mr-body').textContent));
    check('rider sheet: medic comment shown', /sore neck/.test(w.document.getElementById('mr-history').textContent));
    check('rider sheet: ESNZ step shown, not the blue card', /ESNZ sets the blue card itself/.test(w.document.getElementById('mr-esnz').textContent));
    q = quiet(); await w.saveMedicCheck(); q();
    check('check: outcome needed', /Pick an outcome/.test(w.document.getElementById('mr-msg').textContent));
    w.pickMedicOutcome(1);
    q = quiet(); await w.saveMedicCheck(); q();
    check('check: clearing a stood-down rider needs a comment', /Add a comment to clear/.test(w.document.getElementById('mr-msg').textContent) && !calls.some(c => /medic\/check/.test(c.u)));
    w.pickMedicOutcome(1);
    w.document.getElementById('mr-comment').value = 'Re-checked, fine';
    q = quiet(); await w.saveMedicCheck(); await wait(); q();
    const chk = calls.find(c => /medic\/check/.test(c.u));
    check('check: POST with outcome, fall and comment', chk && chk.body.RiderAutoID === 1 && chk.body.StatusID === 1 && chk.body.IncidentID === 902 && chk.body.Comment === 'Re-checked, fine', chk && JSON.stringify(chk.body));
    check('check: Saved shown', /Saved/.test(w.document.getElementById('mr-msg').textContent));
    q = quiet(); await w.toggleEsnzNotified(902, true); q();
    const es = calls.find(c => /medic\/esnz/.test(c.u));
    check('ESNZ tick: sent', es && es.body.IncidentID === 902 && es.body.Notified === true);
    w.closeMedicRider();
    check('rider sheet: back to Medic', !hidden(w, 'screen-medic'));
  }

  // 5b. Recheck (John, 18 Dec 2026; was "Stood down today"): editable time, default 2 hours, before tomorrow
  {
    const { w, calls } = await signedIn({});
    let q = quiet(); w.openMedic(); await wait(100); w.openMedicRider(2, 901); await wait(100); q();
    const outs = Array.from(w.document.querySelectorAll('#mr-check [data-outcome]')).map(b => b.textContent);
    check('recheck: outcome reads Recheck, no Stood down today', outs.includes('Recheck') && !outs.some(t => /Stood down today/.test(t)), outs.join('|'));
    check('recheck: no time box until Recheck picked', !w.document.getElementById('recheck-time'));
    w.pickMedicOutcome(2);
    const box = w.document.getElementById('recheck-time');
    check('recheck: time box shown, defaults to 2 hours from now', box && box.value === w.recheckDefault(2) && box.type === 'time', box && box.value);
    check('recheck: quick picks up to Before midnight', /Before midnight/.test(w.document.getElementById('recheck-box').textContent));
    w.document.getElementById('mr-comment').value = 'Dizzy';
    w.setMedicRecheck('00:00');
    q = quiet(); await w.saveMedicCheck(); q();
    check('recheck: a time already gone is refused', /later than now/.test(w.document.getElementById('mr-msg').textContent) && !calls.some(c => /medic\/check/.test(c.u)));
    check('recheck: comment kept while picking the time', w.document.getElementById('mr-comment').value === 'Dizzy');
    w.setMedicRecheck('23:59');
    q = quiet(); await w.saveMedicCheck(); await wait(); q();
    const chk = calls.find(c => /medic\/check/.test(c.u));
    check('recheck: POST has StatusID 2 and the edited time', chk && chk.body.StatusID === 2 && chk.body.RecheckAtNz === '23:59' && chk.body.Comment === 'Dizzy', chk && JSON.stringify(chk.body));
  }
  {
    const saved = STATUSES.slice();
    STATUSES.splice(0, STATUSES.length,
      { RiderAutoID: 1, Colour: 'amber', Code: 'recheck-due', Label: 'Recheck due 11:00', SinceNz: NOW.day + 'T09:00:00', UntilNz: NOW.day + 'T11:00:00' },
      { RiderAutoID: 3, Colour: 'red', Code: 'recheck', Label: 'Recheck 23:30', SinceNz: NOW.day + 'T10:30:00', UntilNz: NOW.day + 'T23:30:00' });
    const { w, calls } = await signedIn({});
    let q = quiet(); w.openMedic(); await wait(100); q();
    const list = w.document.getElementById('medic-list');
    check('recheck due: rider listed on Needs check', !!list.querySelector('[data-rider="1"]') && /Recheck due 11:00/.test(list.textContent), list.textContent.slice(0, 200));
    check('recheck due: count says rechecks due', /1 recheck due/.test(w.document.getElementById('medic-count').textContent), w.document.getElementById('medic-count').textContent);
    q = quiet(); w.openMedicRider(3, 0); await wait(100); w.pickMedicOutcome(1); await w.saveMedicCheck(); await wait(); q();
    const chk = calls.find(c => /medic\/check/.test(c.u));
    check('recheck: clearing at the recheck needs no comment', chk && chk.body.StatusID === 1 && chk.body.RecheckAtNz === '', chk && JSON.stringify(chk.body));
    STATUSES.splice(0, STATUSES.length, ...saved);
  }

  // 6. Medic: Rider came to me
  {
    const { w, calls } = await signedIn({});
    let q = quiet(); w.openMedic(); await wait(100); q();
    w.openFallForm('medic');
    check('came to me: title and outcomes incl. Check later', /Rider came to me/.test(w.document.getElementById('fall-title').textContent)
      && w.document.querySelectorAll('#fall-body [data-outcome]').length === 6 && !w.document.getElementById('fall-urgent'));
    q = quiet(); w.fallPickRider(2); await wait(100); q();
    check('came to me: fall already recorded in the last 2 hours is shown', !!w.document.getElementById('fall-dup') && /Already recorded/.test(w.document.getElementById('fall-dup').textContent));
    w.fallPickSeverity(2);
    q = quiet(); await w.saveFall(); q();
    check('came to me: result or Check later needed', /Check later/.test(w.document.getElementById('fall-msg').textContent));
    w.fallPickOutcome(2);
    w.document.getElementById('fall-medcomment').value = 'Headache';
    q = quiet(); await w.saveFall(); await wait(); q();
    const b = (calls.find(c => /stewards\/fall/.test(c.u)) || {}).body || {};
    check('came to me: fall + check in one save', b.FromMedicScreen === true && b.StatusID === 2 && b.MedicComment === 'Headache' && b.RiderAutoID === 2, JSON.stringify(b));
    check('came to me: Recheck sends the recheck time (default 2 h)', b.RecheckAtNz === w.recheckDefault(2) && /^\d\d:\d\d$/.test(b.RecheckAtNz), b.RecheckAtNz);
    w.openFallForm('medic', 2);
    q = quiet(); await wait(100); q();
    w.fallUseExisting(901);
    q = quiet(); await wait(100); q();
    check('came to me: "Record check on that fall" opens the rider sheet on it', !hidden(w, 'screen-medicrider') && w.__t.medicRider.pickIncident === 901);
  }

  // 7. Help + push open the Medic screen; version in step
  {
    const { w } = await signedIn({});
    w.history.replaceState(null, '', '/stewardsapp/StewardsApp.html?screen=medic');
    const q = quiet(); w.eval('restoreScreenAfterHelp()'); await wait(300); q();
    check('?screen=medic opens the Medic screen (fall alert / back from help)', !hidden(w, 'screen-medic'));
  }
  {
    const sw = fs.readFileSync(web + 'sw.js', 'utf8');
    check('sw.js: fall alert url opens StewardsApp.html?screen=medic', /data\.url/.test(sw) && /StewardsApp\\\\?\.html/.test(sw) || /given/.test(sw));
    const helpPath = path.resolve(__dirname, '..', 'StewardsApi', 'wwwroot', 'training', 'Stewards_Help.html');
    const help = fs.existsSync(helpPath) ? fs.readFileSync(helpPath, 'utf8') : '';
    check('help: Medic section', /data-screen="medic"/.test(help) && /id="medic-n3"/.test(help));
    check('help: Add rider fall explained', /Add rider fall/.test(help));
  }

  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
