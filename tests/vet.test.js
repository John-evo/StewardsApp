// Vet screen (John, 21 Dec 2026): Vet home button, Inspections from the timetable (running order, held on top, record result
// with re-inspection), XC recovery (readings due after the XC finish, high alert), vet calls (pick horse or unknown horse,
// no-signal outbox), and the tabs by event type. Loads the real StewardsApp.html + app.js in jsdom.
const fs = require('fs');
const path = require('path');
const { JSDOM } = require('jsdom');
const web = path.resolve(__dirname, '..', 'StewardsApi', 'wwwroot') + '/';
const html = fs.readFileSync(web + 'StewardsApp.html', 'utf8');
const resp = (status, obj) => { const t = JSON.stringify(obj); return { ok: status >= 200 && status < 300, status, statusText: String(status), headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json' : null) }, text: async () => t, json: async () => JSON.parse(t) }; };
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' -> ' + x : '')); } };
const quiet = () => { const l = console.log, wn = console.warn, e = console.error; console.log = () => {}; console.warn = () => {}; console.error = () => {}; return () => { console.log = l; console.warn = wn; console.error = e; }; };
const wait = (ms) => new Promise(r => setTimeout(r, ms || 60));
const hidden = (w, id) => w.document.getElementById(id).classList.contains('hidden');

const ent = (id, bn, horse, first, last, extra) => Object.assign({ EntryID: id, BackNo: bn, RiderAutoID: 100 + id, FirstName: first, LastName: last,
  HorseAutoID: 200 + id, HorseName: horse, ClassNo: '5', YardNos: ['B' + bn], ScoresInspection: '', XcStart: null, XcFinish: null, XcNoFinish: false }, extra || {});

function eventingData(nowSec) {
  return {
    success: true, loadedAt: '2026-12-20T22:00:00Z', HasInspections: true, HasXc: true,
    Timetables: [
      { TimeTableID: 11, Kind: 'insp', PhaseType: 1, Title: '1st Horse Inspection', Day1Key: '2026-12-21', Day2Key: '', StartTime: '14:00', RingName: 'Trot lane',
        ClassDesc: '5 - CCI2*-L', Arrival: false, WritesResults: true,
        Entries: [ent(1, 14, 'Cassanova', 'Jess', 'Hartley'), ent(2, 27, 'Ruby', 'Tom', 'Ward'), ent(3, 39, 'Kiwi Flyer', 'Amy', 'Chen', { ScoresInspection: 'V' })] },
      { TimeTableID: 12, Kind: 'insp', PhaseType: 0, Title: 'Arrival Inspection', Day1Key: '2026-12-21', Day2Key: '', StartTime: '09:00', RingName: 'Stables',
        ClassDesc: '5 - CCI2*-L', Arrival: true, WritesResults: false, Entries: [ent(1, 14, 'Cassanova', 'Jess', 'Hartley')] },
      { TimeTableID: 13, Kind: 'xc', PhaseType: 3, Title: 'Cross Country', Day1Key: '2026-12-21', Day2Key: '', StartTime: '10:00', RingName: 'XC',
        ClassDesc: '5 - CCI2*-L', Arrival: false, WritesResults: false,
        Entries: [
          ent(1, 14, 'Cassanova', 'Jess', 'Hartley', { XcStart: nowSec - 900, XcFinish: nowSec - 660 }),   // 11 min ago, 0-2 done high
          ent(2, 27, 'Ruby', 'Tom', 'Ward', { XcStart: nowSec - 400, XcFinish: nowSec - 30 }),            // just finished, nothing taken
          ent(3, 39, 'Kiwi Flyer', 'Amy', 'Chen', { XcStart: nowSec - 120 })                                 // on course
        ] }
    ],
    Records: [
      { VetRecordID: 5, Kind: 1, TimeTableID: 11, EntryID: 2, Result1: 'H', Result1AtNz: '2026-12-21 14:21', Result2: '', FinalResult: 'H', Comment: '', CreatedBy: 'Dr Vet' },
      { VetRecordID: 6, Kind: 2, TimeTableID: 13, EntryID: 1, Temp1: 40.2, Hr1: 92, Reading1AtNz: '2026-12-21 11:43', XcOutcome: '', Comment: '' },
      { VetRecordID: 7, Kind: 3, EntryID: 0, BackNo: 0, HorseText: 'Grey pony', Location: 'Float park', Reason: 'Welfare concern', Outcome: 'Fit to continue', Closed: true, CallAtNz: '2026-12-21 08:05', Comment: '08:05 Dr Vet: Tied in sun' }
    ],
    Riders: [
      { RiderAutoID: 101, FirstName: 'Jess', LastName: 'Hartley', BackNos: [14], YardNos: ['B14'], Entries: [{ EntryID: 1, BackNo: 14, HorseAutoID: 201, HorseName: 'Cassanova', YardNos: ['B14'] }] },
      { RiderAutoID: 102, FirstName: 'Tom', LastName: 'Ward', BackNos: [27], YardNos: ['B27'], Entries: [{ EntryID: 2, BackNo: 27, HorseAutoID: 202, HorseName: 'Ruby', YardNos: ['B27'] }] }
    ]
  };
}

// A tiny stand-in for the server: saves change what the next GET /api/vet returns.
let nextId = 100;
function serverSave(ctl, u, b) {
  const recs = ctl.data ? (ctl.data.Records = ctl.data.Records || []) : [];
  if (/inspection/.test(u)) {
    let r = recs.find(x => x.Kind === 1 && x.TimeTableID === b.TimeTableID && x.EntryID === b.EntryID);
    if (!r) { r = { VetRecordID: nextId++, Kind: 1, TimeTableID: b.TimeTableID, EntryID: b.EntryID, Comment: '' }; recs.push(r); }
    Object.assign(r, { Result1: b.Result1 || '', Result2: b.Result2 || '', IdChecked: b.IdChecked, VaccChecked: b.VaccChecked,
      FinalResult: b.Result1 === 'H' ? (b.Result2 || 'H') : (b.Result1 || '') });
    return r.VetRecordID;
  }
  if (/\/xc/.test(u)) {
    let r = recs.find(x => x.Kind === 2 && x.TimeTableID === b.TimeTableID && x.EntryID === b.EntryID);
    if (!r) { r = { VetRecordID: nextId++, Kind: 2, TimeTableID: b.TimeTableID, EntryID: b.EntryID, Comment: '' }; recs.push(r); }
    [1, 2, 3].forEach(i => { r['Temp' + i] = b['Temp' + i]; r['Hr' + i] = b['Hr' + i]; });
    r.XcOutcome = b.Outcome || '';
    return r.VetRecordID;
  }
  if (b.VetRecordID) { const r = recs.find(x => x.VetRecordID === b.VetRecordID); if (r) Object.assign(r, { Outcome: b.Outcome, Closed: b.Outcome !== 'Open' }); return b.VetRecordID; }
  const seen = recs.find(x => x.ClientId && x.ClientId === b.ClientId);
  if (seen) return seen.VetRecordID;
  const ent = ctl.data && ctl.data.Timetables.flatMap(t => t.Entries).find(e => e.EntryID === b.EntryID);
  const r = { VetRecordID: nextId++, Kind: 3, EntryID: b.EntryID, BackNo: b.BackNo, HorseText: b.HorseText, HorseName: ent ? ent.HorseName : '',
    RiderName: ent ? ent.FirstName + ' ' + ent.LastName : '', Location: b.Location, Reason: b.Reason, CalledBy: b.CalledBy, Outcome: b.Outcome,
    Closed: b.Outcome !== 'Open', CallAtNz: '2026-12-21 12:00', Comment: b.Comment ? '12:00 Sarah Vet: ' + b.Comment : '', ClientId: b.ClientId };
  recs.push(r);
  return r.VetRecordID;
}

async function boot(screens, dataFn, opts) {
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/gi, ''), { url: 'https://app.evoevents.co.nz/stewardsapp/StewardsApp.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window; const calls = [];
  w.localStorage.setItem('STEWARDS_APP_TOKEN', 'tok-1');
  const ctl = { down: false };
  w.fetch = async (url, o) => {
    const u = String(url);
    const body = o && o.body ? JSON.parse(o.body) : null;
    calls.push({ u, method: (o && o.method) || 'GET', body });
    if (/event\/current/.test(u)) return resp(200, { eventNo: 77, desc: 'Puhinui Horse Trials', authorizedScreens: screens, isTestEvent: !!(opts && opts.test) });
    if (ctl.down && /\/api\/vet\//.test(u)) throw new TypeError('Failed to fetch');
    if (/\/api\/vet\?/.test(u)) { if (!ctl.data) ctl.data = dataFn(w); return resp(200, JSON.parse(JSON.stringify(ctl.data))); }
    if (/\/api\/vet\/(inspection|xc|call)/.test(u)) return resp(200, { success: true, vetRecordId: serverSave(ctl, u, body) });
    return resp(200, { success: true });
  };
  w.alert = () => {}; w.scrollTo = () => {};
  w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} }));
  for (const f of ['evo-native.js', 'evo-env.js', 'evo-auth.js', 'evo-event.js']) { try { w.eval(fs.readFileSync(web + f, 'utf8')); } catch (_) {} }
  const q = quiet();
  w.eval(fs.readFileSync(web + 'app.js', 'utf8') + '\n;window.__t = { state, vet };');
  await wait(150);
  w.__t.state.session = { riderAutoID: 9, eventNo: 0, firstName: 'Sarah', lastName: 'Vet' };
  await w.resolveEventAndLoad();
  w.renderHome();
  q();
  return { w, calls, ctl };
}

(async () => {
  {
    const { w } = await boot(['stewards'], () => ({}));
    check('steward only: no Vet button', hidden(w, 'home-vet-btn'));
  }
  const { w, calls, ctl } = await boot(['vet'], (win) => eventingData(win.nzNowSeconds()));
  const d = w.document;
  // Pin "today" so the day chip picks the fixture day.
  w.nzTodayKey = () => '2026-12-21';
  check('vet role: Vet button shown', !hidden(w, 'home-vet-btn'));
  check('vet role only: no Stewards / Medic button', hidden(w, 'home-stewards-btn') && hidden(w, 'home-medic-btn'));
  let q = quiet(); w.openVet(); await wait(120); q();
  check('vet screen open', !hidden(w, 'screen-vet'));
  check('loads /api/vet with riders', calls.some(c => /\/api\/vet\?eventNo=77&withRiders=1/.test(c.u)));
  const tabs = [...d.querySelectorAll('#vet-tabs [data-vet-view]')].map(b => b.getAttribute('data-vet-view'));
  check('eventing: three tabs', tabs.join(',') === 'insp,xc,calls', tabs.join(','));
  check('Inspections tab shows held count', /Inspections1/.test(d.getElementById('vet-tabs').textContent.replace(/\s/g, '')));
  const cards = [...d.querySelectorAll('#vet-list [data-vettt]')].map(c => c.getAttribute('data-vettt'));
  check('inspection timetables in time order', cards.join(',') === '12,11', cards.join(','));
  const c11 = d.querySelector('[data-vettt="11"]').textContent;
  check('card: 1 of 3 done (Access V counts), 1 held, 1 not accepted', /1 of 3 done/.test(c11) && /1 held/.test(c11) && /1 not accepted/.test(c11), c11);

  w.openVetTimetable(11);
  check('running order open', !hidden(w, 'screen-vettt') && hidden(w, 'screen-vet'));
  const rows = () => [...d.querySelectorAll('#vettt-list [data-vetentry]')].map(r => r.getAttribute('data-vetentry'));
  check('held first, then to do, then done', rows().join(',') === '2,1,3', rows().join(','));
  check('held row shows held time', /Held 14:21/.test(d.querySelector('[data-vetentry="2"]').textContent));
  w.setVetTtFilter('todo'); check('To do filter', rows().join(',') === '1', rows().join(','));
  w.setVetTtFilter('all');
  d.getElementById('vettt-search').value = '39'; w.onVetTtSearch(); check('search by back no', rows().join(',') === '3', rows().join(','));
  d.getElementById('vettt-search').value = 'ruby'; w.onVetTtSearch(); check('search by horse', rows().join(',') === '2', rows().join(','));
  d.getElementById('vettt-search').value = ''; w.onVetTtSearch();

  // Record #14: ID checked, Not accepted, comment.
  w.openVetInspection(11, 1);
  check('inspection sheet open', !hidden(w, 'vet-modal'));
  check('no vaccinations tick on a horse inspection', !/Vaccinations/.test(d.getElementById('vet-modal-body').textContent));
  w.vetSet('idc'); w.vetSet('r1', 'NP');
  check('no re-inspection unless held', !/Re-inspection/.test(d.getElementById('vet-modal-body').textContent));
  d.getElementById('vet-comment').value = 'Lame RF';
  q = quiet(); await w.saveVetInspection(); await wait(60); q();
  let post = calls.filter(c => /\/api\/vet\/inspection/.test(c.u)).pop();
  check('inspection posted', post && post.body.TimeTableID === 11 && post.body.EntryID === 1 && post.body.Result1 === 'NP' && post.body.IdChecked === true && post.body.Comment === 'Lame RF', post && JSON.stringify(post.body));
  check('sheet closed after save', hidden(w, 'vet-modal'));
  check('row shows Not accepted straight away', /Not accepted/.test(d.querySelector('[data-vetentry="1"]').textContent));

  // Held horse re-presented: Accepted.
  w.openVetInspection(11, 2);
  check('held horse: re-inspection row shown', /Re-inspection/.test(d.getElementById('vet-modal-body').textContent));
  w.vetSet('r2', 'A');
  q = quiet(); await w.saveVetInspection(); await wait(60); q();
  post = calls.filter(c => /\/api\/vet\/inspection/.test(c.u)).pop();
  check('re-inspection posted with Result1 H + Result2 A', post && post.body.Result1 === 'H' && post.body.Result2 === 'A', post && JSON.stringify(post.body));
  check('held horse now Accepted', /Accepted/.test(d.querySelector('[data-vetentry="2"]').textContent));

  // Arrival inspection has the vaccinations tick.
  w.openVetInspection(12, 1);
  check('arrival inspection: vaccinations tick', /Vaccinations current/.test(d.getElementById('vet-modal-body').textContent));
  w.closeVetModal();
  w.closeVetTimetable();
  check('back to Vet', !hidden(w, 'screen-vet') && hidden(w, 'screen-vettt'));

  // XC recovery
  w.setVetView('xc');
  const xc = () => [...d.querySelectorAll('#vet-list [data-vetxc]')].map(r => r.getAttribute('data-vetxc'));
  check('at finish: high horse first, then just finished', xc().slice(0, 2).join(',') === '1,2', xc().join(','));
  check('#14 high + 10 min due now', /High/.test(d.querySelector('[data-vetxc="1"]').textContent) && /10 min due now/.test(d.querySelector('[data-vetxc="1"]').textContent));
  check('#27 0-2 min due', /0-2 min due/.test(d.querySelector('[data-vetxc="2"]').textContent));
  check('on course horse not in At finish', !xc().includes('3'));
  w.setVetXcFilter('coming'); check('On course list', xc().join(',') === '3', xc().join(','));
  w.setVetXcFilter('finish');
  w.openVetXc(13, 2);
  d.getElementById('vet-t1').value = '39,4'; d.getElementById('vet-h1').value = '78';
  w.vetToggleTag('Cooling');
  check('typed reading kept when a tag is tapped', d.getElementById('vet-t1').value === '39,4');
  q = quiet(); await w.saveVetXc(''); await wait(60); q();
  post = calls.filter(c => /\/api\/vet\/xc/.test(c.u)).pop();
  check('XC reading posted (comma decimal ok)', post && post.body.Temp1 === 39.4 && post.body.Hr1 === 78 && post.body.Tags === 'Cooling' && post.body.Outcome === '', post && JSON.stringify(post.body));
  check('#27 now waiting for 10 min', /10 min in/.test(d.querySelector('[data-vetxc="2"]').textContent), d.querySelector('[data-vetxc="2"]').textContent);
  w.openVetXc(13, 2);
  d.getElementById('vet-t1').value = '50';
  q = quiet(); await w.saveVetXc(''); q();
  check('impossible temperature refused', /looks wrong/.test(d.getElementById('vet-modal-body').textContent));
  d.getElementById('vet-t1').value = '39.4';
  // Refer -> opens a vet call for the horse
  q = quiet(); await w.saveVetXc('REFER'); await wait(60); q();
  post = calls.filter(c => /\/api\/vet\/xc/.test(c.u)).pop();
  check('refer posted', post && post.body.Outcome === 'REFER');
  check('refer opens New vet call for the horse', !hidden(w, 'vet-modal') && /New vet call/.test(d.getElementById('vet-modal-title').textContent) && /Ruby/.test(d.getElementById('vet-modal-body').textContent));
  check('refer prefills XC finish + readings note', /XC finish/.test(d.querySelector('#vet-modal-body .vet-chip.on').textContent) && /Referred from XC recovery/.test(d.getElementById('vet-comment').value));
  w.vetSet('reason', 'Heat / exhaustion');
  q = quiet(); await w.saveVetCall(); await wait(60); q();
  post = calls.filter(c => /\/api\/vet\/call/.test(c.u)).pop();
  check('referred call posted for entry 2', post && post.body.EntryID === 2 && post.body.Location === 'XC finish' && post.body.Reason === 'Heat / exhaustion' && post.body.Outcome === 'Open' && !!post.body.ClientId && !('_horseName' in post.body), post && JSON.stringify(post.body));
  check('Calls tab shown after a call', d.querySelector('#vet-tabs .view-tab.on').getAttribute('data-vet-view') === 'calls');
  const callIds = () => [...d.querySelectorAll('#vet-list [data-vetcall]')].map(r => r.getAttribute('data-vetcall'));
  check('open call listed', callIds().length === 1 && /Ruby/.test(d.getElementById('vet-list').textContent), callIds().join(','));
  w.setVetCallFilter('all');
  check('All: open first then closed', callIds().length === 2 && callIds()[1] === '7', callIds().join(','));

  // New call: must pick a horse; unknown horse; fence number.
  w.openVetCall(0);
  q = quiet(); await w.saveVetCall(); q();
  check('new call needs a horse', /Pick the horse/.test(d.getElementById('vet-modal-body').textContent));
  d.getElementById('vet-horse-search').value = '14'; w.onVetHorseSearch();
  check('horse search by back no', /Cassanova/.test(d.getElementById('vet-horse-results').textContent));
  d.getElementById('vet-horse-search').value = 'b27'; w.onVetHorseSearch();
  check('horse search by yard', /Ruby/.test(d.getElementById('vet-horse-results').textContent) && !/Cassanova/.test(d.getElementById('vet-horse-results').textContent));
  w.vetPickHorse(1);
  w.vetSet('place', 'XC fence');
  d.getElementById('vet-fence').value = '14';
  w.vetSet('reason', 'Horse fall');
  check('fence number kept after a chip tap', d.getElementById('vet-fence').value === '14');
  w.vetSet('calledBy', 'Fence judge'); w.vetSet('outcome', 'Fit to continue');
  // No signal: goes to the outbox and shows on the list.
  ctl.down = true;
  q = quiet(); await w.saveVetCall(); await wait(60); q();
  const box = JSON.parse(w.localStorage.getItem('stewards_outbox_v1') || '[]');
  check('no signal: call kept in outbox', box.length === 1 && box[0].kind === 'vet' && box[0].body.Location === 'XC fence 14' && box[0].body.EntryID === 1, JSON.stringify(box));
  check('outbox note on Vet screen', !hidden(w, 'vet-outbox') && /1 vet record/.test(d.getElementById('vet-outbox').textContent));
  check('queued call shows waiting to send', /waiting to send/.test(d.getElementById('vet-list').textContent));
  ctl.down = false;
  q = quiet(); await w.flushOutbox(); await wait(80); q();
  check('outbox sent when signal is back', JSON.parse(w.localStorage.getItem('stewards_outbox_v1') || '[]').length === 0 && calls.filter(c => /\/api\/vet\/call/.test(c.u) && c.body && c.body.Location === 'XC fence 14').length >= 1);

  // Unknown horse
  w.openVetCall(0);
  w.vetPickHorse(-1);
  d.getElementById('vet-horsetext').value = 'Bay pony, float park';
  w.vetSet('reason', 'Colic');
  q = quiet(); await w.saveVetCall(); await wait(60); q();
  post = calls.filter(c => /\/api\/vet\/call/.test(c.u)).pop();
  check('unknown horse call posted', post && post.body.EntryID === 0 && post.body.HorseText === 'Bay pony, float park' && post.body.Reason === 'Colic', post && JSON.stringify(post.body));

  // Edit an existing call: adds an update.
  w.openVetCall(7);
  check('existing call shows earlier notes', /Tied in sun/.test(d.getElementById('vet-modal-body').textContent) && /Add an update/.test(d.getElementById('vet-modal-body').textContent));
  w.closeVetModal();

  // Back button closes the sheet first, then the screen.
  w.openVetCall(7);
  check('Back closes the vet sheet', w.closeTopOverlayIfOpen() === true && hidden(w, 'vet-modal'));
  w.closeVet();
  check('Home from Vet', !hidden(w, 'home-signed-in'));

  // Show with no inspections and no XC: Calls only, no tabs.
  {
    const r = await boot(['vet'], () => ({ success: true, loadedAt: '2026-12-20T22:00:00Z', HasInspections: false, HasXc: false, Timetables: [], Records: [], Riders: [] }));
    q = quiet(); r.w.openVet(); await wait(120); q();
    check('any other show: tabs hidden, + New vet call shown', hidden(r.w, 'vet-tabs') && !hidden(r.w, 'vet-new-call'));
    r.w.openVetCall(0);
    const t = r.w.document.getElementById('vet-modal-body').textContent;
    check('no XC choices at a show', !/XC fence/.test(t) && !/Fence judge/.test(t));
  }
  // Non-eventing with an inspection: Inspections + Calls.
  {
    const data = eventingData(0); data.HasXc = false; data.Timetables = data.Timetables.filter(t => t.Kind === 'insp');
    const r = await boot(['vet'], () => data);
    q = quiet(); r.w.openVet(); await wait(120); q();
    const tb = [...r.w.document.querySelectorAll('#vet-tabs [data-vet-view]')].map(b => b.getAttribute('data-vet-view'));
    check('inspection show: Inspections + Calls tabs', tb.join(',') === 'insp,calls', tb.join(','));
  }
  // Test event: everyone sees Vet.
  {
    const r = await boot(['stewards'], () => ({}), { test: true });
    r.w.__t.state.isTestEvent = true; r.w.renderHome();
    check('test event: Vet button for everyone', !hidden(r.w, 'home-vet-btn'));
  }

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
