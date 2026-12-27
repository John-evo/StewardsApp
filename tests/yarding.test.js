// Yarding coordinator (John, 18 Dec 2026): Yarding home button, riders with yarded horses only (search surname / back no /
// yard no), Details with only the yarded horses + Call / Message (From yarding), Yard list by yard number.
// Loads the real StewardsApp.html + app.js in jsdom.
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

const RIDERS = [
  { RiderAutoID: 2, FirstName: 'Bea', LastName: 'Brown', BackNos: [12], YardNos: ['A10'], Entries: [{ BackNo: 12, HorseAutoID: 22, HorseName: 'Bolt', YardNos: ['A10'] }] },
  { RiderAutoID: 1, FirstName: 'Ann', LastName: 'Able', BackNos: [11], YardNos: ['A2'], Entries: [{ BackNo: 11, HorseAutoID: 21, HorseName: 'Ace', YardNos: ['A2'] }] }
];
const YARDS = [
  { YardID: 1, YardNo: 'A2', Location: 'Barn A', HorseAutoID: 21, HorseName: 'Ace', BackNos: [11], Riders: [{ RiderAutoID: 1, FirstName: 'Ann', LastName: 'Able', BackNos: [11] }], Entered: true },
  { YardID: 2, YardNo: 'A10', Location: '', HorseAutoID: 22, HorseName: 'Bolt', BackNos: [12], Riders: [{ RiderAutoID: 2, FirstName: 'Bea', LastName: 'Brown', BackNos: [12] }], Entered: true },
  { YardID: 3, YardNo: 'B1', Location: '', HorseAutoID: 23, HorseName: 'Gone', BackNos: [], Riders: [{ RiderAutoID: 3, FirstName: 'Cat', LastName: 'Cole', BackNos: [] }], Entered: false }
];
const DETAILS = { RiderAutoID: 1, FirstName: 'Ann', LastName: 'Able', Age: 30, AgeKnown: true, Under18: false, PhoneMobile: '021 555 1234', PhoneHome: '',
  AfterHours: null, AccountHolders: [], Animals: [{ HorseAutoID: 21, HorseName: 'Ace', BackNos: [11], YardNos: ['A2'] }], PhonesHidden: false, RiderYardNos: [] };

async function boot(screens) {
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/gi, ''), { url: 'https://app.evoevents.co.nz/stewardsapp/StewardsApp.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window; const calls = [];
  w.localStorage.setItem('STEWARDS_APP_TOKEN', 'tok-1');
  w.fetch = async (url, opts) => {
    const u = String(url);
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    calls.push({ u, method: (opts && opts.method) || 'GET', body });
    if (/event\/current/.test(u)) return resp(200, { eventNo: 77, desc: 'Saturday Show', authorizedScreens: screens });
    if (/api\/yarding\/rider/.test(u)) return resp(200, { success: true, rider: DETAILS });
    if (/api\/yarding\?/.test(u)) return resp(200, { success: true, loadedAt: '2026-12-18T01:00:00Z', riders: RIDERS, yards: YARDS });
    if (/stewards\/message/.test(u)) return resp(200, { success: true, via: 'text', message: 'Text sent to Ann Able.' });
    return resp(200, { success: true });
  };
  w.alert = () => {}; w.scrollTo = () => {};
  w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} }));
  for (const f of ['evo-native.js', 'evo-env.js', 'evo-auth.js', 'evo-event.js']) { try { w.eval(fs.readFileSync(web + f, 'utf8')); } catch (_) {} }
  const q = quiet();
  w.eval(fs.readFileSync(web + 'app.js', 'utf8') + '\n;window.__t = { state };');
  await wait(150);
  w.__t.state.session = { riderAutoID: 9, eventNo: 0 };
  await w.resolveEventAndLoad();
  w.renderHome();
  q();
  return { w, calls };
}

(async () => {
  {
    const { w } = await boot(['stewards']);
    check('steward only: no Yarding button', hidden(w, 'home-yarding-btn'));
  }
  const { w, calls } = await boot(['yarding']);
  const d = w.document;
  check('yarding role: Yarding button shown', !hidden(w, 'home-yarding-btn'));
  check('yarding role only: no Stewards button', hidden(w, 'home-stewards-btn'));
  let q = quiet(); w.openYarding(); await wait(100); q();
  check('yarding screen open', !hidden(w, 'screen-yarding') && hidden(w, 'screen-stewards'));
  check('loads /api/yarding', calls.some(c => /\/api\/yarding\?eventNo=77/.test(c.u)));
  const rows = () => [...d.querySelectorAll('#yarding-list .rider-row')].map(r => r.getAttribute('data-rider'));
  check('riders alphabetical', rows().join(',') === '1,2', rows().join(','));
  {
    const lines = [...d.querySelectorAll('[data-rider="1"] .horse-line')].map(l => l.textContent.replace(/\s+/g, ' ').trim());
    check('yard shown only on its own horse line', lines.length === 1 && /Ace/.test(lines[0]) && /#11/.test(lines[0]) && /Yard A2/.test(lines[0]), lines.join(' | '));
  }
  {
    // Stewards list shape: two horses, only one yarded, the yarded one with two yards; a horseless entry's back no.
    const hl = w.riderHorseLines({ YardNos: ['C1', 'C2', 'R9'], Entries: [
      { BackNo: 5, HorseAutoID: 51, HorseName: 'Duke', YardNos: ['C1', 'C2'] },
      { BackNo: 5, HorseAutoID: 51, HorseName: 'Duke', YardNos: ['C1', 'C2'] },
      { BackNo: 6, HorseAutoID: 52, HorseName: 'Earl', YardNos: [] },
      { BackNo: 7, HorseAutoID: 0, HorseName: '', YardNos: [] }] });
    const dv = d.createElement('div'); dv.innerHTML = hl.lines;
    const ls = [...dv.querySelectorAll('.horse-line')].map(l => l.textContent.replace(/\s+/g, ' ').trim());
    check('two horses, two lines', ls.length === 2, ls.join(' | '));
    check('horse with two yards shows both, once each', /Duke/.test(ls[0]) && (ls[0].match(/Yard C1/g) || []).length === 1 && /Yard C2/.test(ls[0]) && /#5/.test(ls[0]), ls[0]);
    check('other horse shows no yard', /Earl/.test(ls[1]) && !/Yard/.test(ls[1]) && /#6/.test(ls[1]), ls[1]);
    check('horseless back no + rider-only yard stay in the top row', hl.riderBacks.join(',') === '7' && hl.riderYards.join(',') === 'R9', hl.riderBacks + ' / ' + hl.riderYards);
  }
  const search = (mode, text) => { w.setYardingSearchMode(mode); d.getElementById('yarding-search').value = text; w.onYardingSearchInput(); };
  search('surname', 'bro'); check('search surname', rows().join(',') === '2', rows().join(','));
  search('backno', '11'); check('search back no', rows().join(',') === '1', rows().join(','));
  search('yard', 'a1'); check('search yard no', rows().join(',') === '2', rows().join(','));
  w.clearYardingSearch();
  w.setYardingView('yards');
  const yards = () => [...d.querySelectorAll('#yarding-list .yard-row')].map(r => r.getAttribute('data-yard'));
  check('yard list in server (yard no) order', yards().join(',') === 'A2,A10,B1', yards().join(','));
  check('yard list shows horse, rider and location', /Ace/.test(d.getElementById('yarding-list').textContent) && /Ann Able/.test(d.getElementById('yarding-list').textContent) && /Barn A/.test(d.getElementById('yarding-list').textContent));
  check('yard with no entry flagged', /No entry/.test(d.querySelector('[data-yard="B1"]').textContent));
  check('yard with no rider in yarding list has no Details', !d.querySelector('[data-yard="B1"] .details-btn'));
  search('yard', 'b'); check('yard list search by yard no', yards().join(',') === 'B1', yards().join(','));
  search('surname', 'able'); check('yard list search by surname', yards().join(',') === 'A2', yards().join(','));
  check('A2 Details button opens rider 1', /openRiderDetails\(1, 'yarding'\)/.test(d.querySelector('[data-yard="A2"] .details-btn').getAttribute('onclick')));
  q = quiet(); w.openRiderDetails(1, 'yarding'); await wait(120); q();
  check('details open from yard list', !hidden(w, 'screen-rider'));
  check('details from /api/yarding/rider', calls.some(c => /\/api\/yarding\/rider\?eventNo=77&riderAutoID=1/.test(c.u)));
  check('no steward details call', !calls.some(c => /\/api\/stewards\/rider\?/.test(c.u)));
  check('no notes call, notes and fall hidden', !calls.some(c => /notes/.test(c.u)) && hidden(w, 'rider-notes') && hidden(w, 'rider-add-fall'));
  check('back label Yarding', d.getElementById('rider-back-label').textContent === 'Yarding');
  check('Yarded horses heading', /Yarded horses/.test(d.getElementById('rider-animals').textContent));
  check('Call shown, number hidden', !!d.querySelector('#rider-phones a.call-btn') && !/0215551234/.test(d.getElementById('rider-details-body').textContent.replace(/\s/g, '')));
  w.openMessageForm(d.querySelector('#rider-phones .msg-btn'));
  d.getElementById('msg-text').value = 'Your horse is loose'; w.msgTextInput(d.getElementById('msg-text'));
  q = quiet(); await w.sendMessageForm(); q();
  const m = calls.find(c => /stewards\/message/.test(c.u));
  check('message sent From yarding', m && m.body.From === 'yarding' && m.body.RiderAutoID === 1 && m.body.To === 'rider', m && JSON.stringify(m.body));
  w.closeMessageForm();
  w.closeRiderDetails();
  check('back returns to Yarding', !hidden(w, 'screen-yarding') && hidden(w, 'screen-rider'));
  w.closeYarding();
  check('Home from Yarding', !hidden(w, 'home-signed-in'));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
