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
    if (/stewards\/rider\?/.test(u)) {
      const id = Number((u.match(/riderAutoID=(-?\d+)/) || [])[1]);
      const d = (net.details || {})[id];
      if (net.detailsStatus) return resp(net.detailsStatus, { success: false, message: net.detailsStatus === 404 ? 'This rider is not entered at this event.' : 'You are not a steward on this event.' });
      return d ? resp(200, { success: true, rider: d }) : resp(404, { success: false, message: 'This rider is not entered at this event.' });
    }
    if (/stewards\/timetables/.test(u)) return net.ttStatus ? resp(net.ttStatus, { success: false, message: 'You are not a steward on this event.' })
      : resp(200, { success: true, loadedAt: '2026-12-07T01:00:00Z', timetables: net.timetables || [] });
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
  // 2c. Timetables: All riders / Timetables options, all phases, day + ring filters, class list incl. classes with no horses.
  {
    const E = (id, bn, rid, first, last, hid, horse, yards) => ({ EntryID: id, BackNo: bn, RiderAutoID: rid, FirstName: first, LastName: last,
      HorseAutoID: hid, HorseName: horse, ClassNo: '1', YardNos: yards || [] });
    const T = (id, ring, order, d1, start, phase, desc, entries, riderOnly) => ({ TimeTableID: id, Day1Key: d1, Day2Key: '', StartTime: start,
      RingName: ring, ArenaOrder: order, PhaseType: 5, PhaseDesc: phase, ClassDesc: desc, RiderOnly: !!riderOnly, Entries: entries });
    const timetables = [
      T(11, 'Ring 1', 1, '2026-12-05', '09:00', 'Show Jumping', '1 - 90cm Open', [E(1, 12, 5, 'Zoe', 'Smith', 50, 'Dandy', ['B4']), E(2, 3, 8, 'Bob', 'Adams', 51, 'Echo')]),
      T(12, 'Ring 1', 1, '2026-12-06', '10:30', 'Dressage', '7 - Prelim', [E(3, 45, 9, 'Amy', 'Brown', 52, 'Fizz')]),
      T(13, 'Main Arena', 2, '2026-12-06', '13:00', 'Showing', '20 - Lead Rein Exhibition', [E(4, 0, 6, 'Kim', 'Lee', 0, '', ['C1']), E(5, 88, 7, 'Ann', 'Ng', 0, '')], true),
      T(14, 'Main Arena', 2, '2026-12-05', '15:00', 'Cross Country', '30 - Pony Club XC', [])
    ];
    const { w, calls, st } = await boot({ event: { eventNo: 2135888624, desc: 'Show' }, riders: [], timetables }, (w) => {
      w.localStorage.setItem('STEWARDS_APP_TOKEN', 'tok-1');
    });
    st.session = { riderAutoID: 9, eventNo: 0 };
    let q = quiet(); await w.resolveEventAndLoad(); w.openStewards(); await new Promise(r => setTimeout(r, 50)); q();
    check('timetables: All riders is the first option', !hidden(w, 'stewards-riders-view') && hidden(w, 'stewards-tt-view')
      && w.document.querySelector('[data-stewards-view="riders"]').classList.contains('on'));
    check('timetables: not loaded until chosen', !calls.some(c => /stewards\/timetables/.test(c.u)));
    q = quiet(); w.setStewardsView('timetables'); await new Promise(r => setTimeout(r, 50)); q();
    const tc = calls.find(c => /stewards\/timetables/.test(c.u));
    check('timetables: loaded for the event with the token', tc && /eventNo=2135888624/.test(tc.u) && tc.auth === 'Bearer tok-1', tc && tc.u);
    check('timetables: option shown, riders hidden', hidden(w, 'stewards-riders-view') && !hidden(w, 'stewards-tt-view'));
    const ttIds = () => [...w.document.querySelectorAll('#stewards-tt-list .tt-row')].map(e => Number(e.getAttribute('data-tt')));
    const chips = (id) => [...w.document.querySelectorAll('#' + id + ' .ring-chip')].map(b => b.textContent);
    // Event days are not today, so All Days to start
    check('timetables: all phases listed, ring order', JSON.stringify(ttIds()) === JSON.stringify([11, 12, 13, 14]), ttIds().join(','));
    check('timetables: ring headers', JSON.stringify([...w.document.querySelectorAll('#stewards-tt-list .ring-hdr')].map(e => e.textContent)) === JSON.stringify(['Ring 1', 'Main Arena']));
    check('timetables: day chips for a 2-day event', !hidden(w, 'tt-day-row') && JSON.stringify(chips('tt-day-chips')) === JSON.stringify(['Sat', 'Sun']), chips('tt-day-chips').join(','));
    check('timetables: ring chips', JSON.stringify(chips('tt-ring-chips')) === JSON.stringify(['Ring 1', 'Main Arena']));
    check('timetables: phase, entry count and No horses label', /Dressage/.test(w.document.getElementById('stewards-tt-list').textContent)
      && /No horses/.test(w.document.querySelector('[data-tt="13"]').textContent) && /0\s*entries/.test(w.document.querySelector('[data-tt="14"]').textContent));
    w.setTtDayFilter('2026-12-06');
    check('day filter: only that day', JSON.stringify(ttIds()) === JSON.stringify([12, 13]), ttIds().join(','));
    w.setTtRingFilter('Main Arena');
    check('ring filter: day and ring together', JSON.stringify(ttIds()) === JSON.stringify([13]), ttIds().join(','));
    check('ring filter: remembered', w.localStorage.getItem('stewards_tt_ring_v1') === 'Main Arena');
    w.setTtDayFilter(null); w.setTtRingFilter(null);
    check('All Days + All Rings: everything back', ttIds().length === 4);
    w.openTimetable(11);
    const rows = () => [...w.document.querySelectorAll('#class-entry-list [data-entry]')].map(e => e.textContent.replace(/\s+/g, ' ').trim());
    check('class: opens with its riders and horses', !hidden(w, 'screen-class') && hidden(w, 'screen-stewards') && /90cm Open/.test(w.document.getElementById('class-name').textContent));
    check('class: back number order, horse shown', /^3\s*Bob Adams\s*Echo/.test(rows()[0]) && /^12\s*Zoe Smith\s*Dandy\s*Yard B4/.test(rows()[1]), rows().join(' | '));
    check('class: ring, day, time and phase line', /Ring 1 · Sat 5 Dec · 09:00 · Show Jumping/.test(w.document.getElementById('class-sub').textContent), w.document.getElementById('class-sub').textContent);
    check('class: Details per rider', w.document.querySelectorAll('#class-entry-list .details-btn').length === 2);
    w.openClassEntryDetails(1);
    check('class details: rider screen for that rider', !hidden(w, 'screen-rider') && /Zoe Smith/.test(w.document.getElementById('rider-name').textContent)
      && /Class/.test(w.document.getElementById('rider-back-label').textContent));
    w.closeRiderDetails();
    check('class details: back returns to the class', !hidden(w, 'screen-class'));
    w.closeTimetable();
    check('class: back returns to Timetables', !hidden(w, 'screen-stewards') && !hidden(w, 'stewards-tt-view'));
    w.openTimetable(13);
    check('no horses: riders listed without a horse line', rows().length === 2 && !/No horse/.test(rows().join(' ')) && /Kim Lee/.test(rows().join(' ')),
      rows().join(' | '));
    check('no horses: says so in the header', /no horses in this class/.test(w.document.getElementById('class-count').textContent));
    check('no horses: entry with no back number shows a dash', /^88\s*Ann Ng/.test(rows()[0]) && /^–\s*Kim Lee/.test(rows()[1]), rows().join(' | '));
    w.closeTimetable();
    w.openTimetable(14);
    check('empty class: says no one is entered', /No one is entered/.test(w.document.getElementById('class-entry-list').textContent));
    w.closeTimetable();
    check('timetables: saved on the phone', JSON.parse(w.localStorage.getItem('stewards_tts_v1_2135888624')).timetables.length === 4);
    check('timetables: option remembered', w.localStorage.getItem('stewards_view_v1') === 'timetables');
  }
  {
    const { w, st } = await boot({ offline: true }, (w) => {
      w.localStorage.setItem('stewards_view_v1', 'timetables');
      w.localStorage.setItem('stewards_tts_v1_77', JSON.stringify({ timetables: [{ TimeTableID: 1, Day1Key: '2026-12-05', RingName: 'Ring 1', ArenaOrder: 1,
        ClassDesc: '5 - Saved Class', PhaseDesc: 'Show Jumping', Entries: [] }], loadedAt: '2026-12-07T01:00:00Z' }));
    });
    st.session = { riderAutoID: 9, eventNo: 77, eventDesc: 'Saturday Show' };
    const q = quiet(); w.openStewards(); await new Promise(r => setTimeout(r, 50)); q();
    check('timetables no signal: saved list shown', /Saved Class/.test(w.document.getElementById('stewards-tt-list').textContent));
    check('timetables no signal: says it is saved', /saved on this phone/.test(w.document.getElementById('tt-status').textContent));
  }
  {
    const { w, st } = await boot({ ttStatus: 403 }, (w) => w.localStorage.setItem('stewards_view_v1', 'timetables'));
    st.session = { riderAutoID: 9, eventNo: 5, eventDesc: 'Show' };
    const q = quiet(); w.openStewards(); await new Promise(r => setTimeout(r, 50)); q();
    check('timetables not a steward: message, no list', /not a steward/.test(w.document.getElementById('tt-status').textContent)
      && !w.document.querySelector('#stewards-tt-list .tt-row'));
  }
  // 2d. Rider details: phones, after-hours contact, account holder only when under 18, animals with yards; not saved on the phone.
  {
    const riders = [{ RiderAutoID: 7, FirstName: 'Mia', LastName: 'Jones', BackNos: [21, 22], YardNos: ['A3'] },
      { RiderAutoID: 8, FirstName: 'Pat', LastName: 'Hall', BackNos: [5], YardNos: [] },
      { RiderAutoID: 9, FirstName: 'Lou', LastName: 'King', BackNos: [], YardNos: [] }];
    const details = {
      7: { RiderAutoID: 7, FirstName: 'Mia', LastName: 'Jones', Age: 14, AgeKnown: true, Under18: true, PhoneMobile: '021 555 0101', PhoneHome: '',
        AfterHours: { Name: 'Jo Jones', Phone: '027 555 0199' }, AccountHolders: [{ Name: 'Sue Jones', Phone: '022 555 0123' }],
        Animals: [{ HorseAutoID: 50, HorseName: 'Dandy', BackNos: [21], YardNos: ['A3'] }, { HorseAutoID: 51, HorseName: 'Echo', BackNos: [22], YardNos: [] }],
        PhonesHidden: false, RiderYardNos: [] },
      8: { RiderAutoID: 8, FirstName: 'Pat', LastName: 'Hall', Age: 35, AgeKnown: true, Under18: false, PhoneMobile: '', PhoneHome: '06 555 0000',
        AfterHours: null, AccountHolders: [], Animals: [{ HorseAutoID: 52, HorseName: 'Fizz', BackNos: [5], YardNos: ['B1'] }], PhonesHidden: false, RiderYardNos: [] },
      9: { RiderAutoID: 9, FirstName: 'Lou', LastName: 'King', Age: null, AgeKnown: false, Under18: false, PhoneMobile: '', PhoneHome: '',
        AfterHours: { Name: 'Ann King', Phone: '' }, AccountHolders: [], Animals: [], PhonesHidden: true, RiderYardNos: ['C2'] }
    };
    const { w, calls, st } = await boot({ event: { eventNo: 2135888624, desc: 'Show' }, riders, details }, (w) => {
      w.localStorage.setItem('STEWARDS_APP_TOKEN', 'tok-1');
    });
    st.session = { riderAutoID: 1, eventNo: 0 };
    let q = quiet(); await w.resolveEventAndLoad(); w.openStewards(); await new Promise(r => setTimeout(r, 50)); q();
    const txt = (id) => (w.document.getElementById(id) || { textContent: '' }).textContent.replace(/\s+/g, ' ');
    q = quiet(); w.openRiderDetails(7); await new Promise(r => setTimeout(r, 50)); q();
    const dc = calls.find(c => /stewards\/rider\?/.test(c.u));
    check('details: loaded for the event and rider with the token', dc && /eventNo=2135888624/.test(dc.u) && /riderAutoID=7/.test(dc.u) && dc.auth === 'Bearer tok-1', dc && dc.u);
    check('details: age and under 18 shown', /Age 14 · under 18/.test(txt('rider-age')));
    check('details: rider mobile not shown, Call link has it (18 Dec)', !/021 555 0101/.test(txt('rider-phones'))
      && w.document.querySelector('#rider-phones a.call-btn').getAttribute('href') === 'tel:0215550101');
    check('details: after-hours contact name and cell', /Jo Jones/.test(txt('rider-afterhours')) && !/027 555 0199/.test(txt('rider-afterhours'))
      && w.document.querySelector('#rider-afterhours a.call-btn').getAttribute('href') === 'tel:0275550199');
    check('details: account holder shown for under 18', /Sue Jones/.test(txt('rider-accountholder')) && !/022 555 0123/.test(txt('rider-accountholder'))
      && w.document.querySelector('#rider-accountholder a.call-btn').getAttribute('href') === 'tel:0225550123');
    check('details: each animal with back no and yard', /Dandy\s*#21\s*Yard A3/.test(txt('rider-animals')) && /Echo\s*#22\s*No yard/.test(txt('rider-animals')), txt('rider-animals'));
    check('details: contacts not saved on the phone', !Object.keys(w.localStorage).some(k => /0101|Sue Jones/.test(w.localStorage.getItem(k) || '')));
    w.closeRiderDetails();
    q = quiet(); w.openRiderDetails(8); await new Promise(r => setTimeout(r, 50)); q();
    check('details 18+: no account holder section', !w.document.getElementById('rider-accountholder') && /Age 35$/.test(txt('rider-age').trim()));
    check('details: missing mobile says No number recorded, home has Call', /Mobile\s*No number recorded/.test(txt('rider-phones')) && !/06 555 0000/.test(txt('rider-phones'))
      && !!w.document.querySelector('#rider-phones a.call-btn[href="tel:065550000"]'));
    check('details: no after-hours contact says so', /None given/.test(txt('rider-afterhours')));
    w.closeRiderDetails();
    q = quiet(); w.openRiderDetails(9); await new Promise(r => setTimeout(r, 50)); q();
    check('details: age not recorded', /Age not recorded/.test(txt('rider-age')));
    check('details test event: phones hidden', /Hidden on the test event/.test(txt('rider-phones')) && /hidden on the test event/.test(txt('rider-details-body')));
    check('details: no animals (rider-only classes), rider yard shown', /No animals/.test(txt('rider-animals')) && /Yard C2/.test(txt('rider-animals')));
  }
  {
    const { w, st } = await boot({ offline: true }, (w) => {
      w.localStorage.setItem('stewards_riders_v1_77', JSON.stringify({ riders: [{ RiderAutoID: 1, FirstName: 'A', LastName: 'Saved', BackNos: [1], YardNos: [] }], loadedAt: '2026-12-07T01:00:00Z' }));
    });
    st.session = { riderAutoID: 9, eventNo: 77, eventDesc: 'Saturday Show' };
    let q = quiet(); w.openStewards(); await new Promise(r => setTimeout(r, 50)); w.openRiderDetails(1); await new Promise(r => setTimeout(r, 50)); q();
    check('details no signal: says it needs signal, name still shown', /no signal/i.test(w.document.getElementById('rider-details-status').textContent)
      && /A Saved/.test(w.document.getElementById('rider-name').textContent));
  }
  {
    const { w, st } = await boot({ riders: [{ RiderAutoID: 3, FirstName: 'B', LastName: 'C', BackNos: [], YardNos: [] }], detailsStatus: 500 });
    st.session = { riderAutoID: 9, eventNo: 5, eventDesc: 'Show' };
    let q = quiet(); w.openStewards(); await new Promise(r => setTimeout(r, 50)); w.openRiderDetails(3); await new Promise(r => setTimeout(r, 50)); q();
    const m = w.document.getElementById('rider-details-status').textContent;
    check('details server error: says server error 500, not no signal', /server error 500/.test(m) && !/signal/i.test(m), m);
  }
  {
    const { w, st } = await boot({ riders: [{ RiderAutoID: 3, FirstName: 'B', LastName: 'C', BackNos: [], YardNos: [] }], detailsStatus: 403 });
    st.session = { riderAutoID: 9, eventNo: 5, eventDesc: 'Show' };
    let q = quiet(); w.openStewards(); await new Promise(r => setTimeout(r, 50)); w.openRiderDetails(3); await new Promise(r => setTimeout(r, 50)); q();
    check('details not a steward: message, no contacts', /not a steward/.test(w.document.getElementById('rider-details-status').textContent)
      && !w.document.getElementById('rider-phones'));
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
