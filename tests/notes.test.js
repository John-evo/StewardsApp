// Steward notes on riders (John, 9 Dec 2026): marker on rider lists, notes on rider details with who/when, add + edit,
// keyboard and voice (browser speech recognition), no-signal outbox. Loads the real StewardsApp.html + app.js in jsdom.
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

const R = (id, first, last, backs) => ({ RiderAutoID: id, FirstName: first, LastName: last, BackNos: backs, YardNos: [], Entries: [] });
const RIDERS = [R(1, 'Ann', 'Able', [11]), R(2, 'Bob', 'Brown', [22])];
const N = (o) => Object.assign({ NoteID: 0, EventNo: 77, ThisEvent: true, EventDesc: 'Saturday Show', RiderAutoID: 1, Text: '', CreatedBy: 'Sam Steward',
  CreatedByRiderAutoID: 9, CreatedAtNz: '2026-12-09 10:42', UpdatedBy: '', UpdatedAtNz: '', Mine: true }, o);

async function boot(net) {
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/gi, ''), { url: 'https://app.evoevents.co.nz/stewardsapp/StewardsApp.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window; const calls = [];
  w.localStorage.setItem('STEWARDS_APP_TOKEN', 'tok-1');
  w.fetch = async (url, opts) => {
    const u = String(url);
    const body = opts && opts.body ? JSON.parse(opts.body) : null;
    calls.push({ u, method: (opts && opts.method) || 'GET', body });
    if (net.offline) throw new TypeError('Failed to fetch');
    if (/event\/current/.test(u)) return resp(200, { eventNo: 77, desc: 'Saturday Show', authorizedScreens: ['stewards'] });
    if (/stewards\/riders/.test(u)) return resp(200, { success: true, loadedAt: '2026-12-09T01:00:00Z', riders: RIDERS });
    if (/notes\/counts/.test(u)) return resp(200, { success: true, counts: [{ RiderAutoID: 1, Count: 2, LastAtUtc: '2026-12-09T00:00:00' }] });
    if (/stewards\/notes\?/.test(u)) return resp(200, { success: true, notes: net.notes || [] });
    if (/stewards\/notes$/.test(u)) return resp(200, { success: true, noteId: 55, created: !body.NoteID });
    if (/stewards\/rider\?/.test(u)) return resp(200, { success: true, rider: { PhoneMobile: '', Animals: [] } });
    if (/stewards\/timetables/.test(u)) return resp(200, { success: true, timetables: [{ TimeTableID: 5, RingName: 'Ring 1', Day1Key: '2026-12-09', StartTime: '09:00', ClassDesc: '1 - Open',
      Entries: [{ EntryID: 1, BackNo: 11, RiderAutoID: 1, FirstName: 'Ann', LastName: 'Able', HorseAutoID: 3, HorseName: 'Ace' }, { EntryID: 2, BackNo: 22, RiderAutoID: 2, FirstName: 'Bob', LastName: 'Brown', HorseAutoID: 4, HorseName: 'Bo' }] }] });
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
  w.openStewards();
  await wait(100);
  q();
  return { w, calls, net };
}

(async () => {
  {
    const { w, calls } = await boot({ notes: [N({ NoteID: 1, Text: 'Spoke about warm-up etiquette' }),
      N({ NoteID: 2, Text: 'Hat not done up', CreatedBy: 'Jo Other', CreatedByRiderAutoID: 8, UpdatedBy: 'Sam Steward', UpdatedAtNz: '2026-12-09 11:05', Mine: false }),
      N({ NoteID: 3, EventNo: 66, ThisEvent: false, EventDesc: 'Spring Show', Text: 'Old note', CreatedAtNz: '2026-10-01 09:00' })] });
    const row = (id) => w.document.querySelector('#stewards-rider-list [data-rider="' + id + '"]');
    check('counts read for the event', calls.some(c => /notes\/counts\?eventNo=77/.test(c.u)));
    check('rider list: marker on a rider with notes', row(1) && /2 notes/.test(row(1).textContent) && !!row(1).querySelector('.chip-note'));
    check('rider list: no marker without notes', row(2) && !row(2).querySelector('.chip-note'));
    let q = quiet(); w.setStewardsView('timetables'); await wait(); w.openTimetable(5); q();
    const ent = (i) => w.document.querySelector('#class-entry-list [data-entry="' + i + '"]');
    check('class list: marker on a rider with notes', ent(1) && /2 notes/.test(ent(1).textContent) && ent(2) && !/note/.test(ent(2).textContent));
    w.closeTimetable(); w.setStewardsView('riders');
    q = quiet(); w.openRiderDetails(1); await wait(); q();
    const box = () => w.document.getElementById('rider-notes');
    check('details: notes read for the rider', calls.some(c => /stewards\/notes\?eventNo=77&riderAutoID=1/.test(c.u)));
    check('details: notes listed with who and when', /Spoke about warm-up etiquette/.test(box().textContent) && /Sam Steward/.test(box().textContent) && /10:42/.test(box().textContent));
    check('details: change shown with who changed it', /Changed by Sam Steward/.test(box().querySelector('[data-note="2"]').textContent));
    check('details: other event notes marked, no Edit', /Spring Show/.test(box().querySelector('[data-note="3"]').textContent) && !box().querySelector('[data-edit-note="3"]'));
    check('details: Edit on this event\'s notes', !!box().querySelector('[data-edit-note="1"]') && !!box().querySelector('[data-edit-note="2"]'));
    check('details: count in header', /Steward notes \(2\)/.test(box().textContent));
    w.startRiderNote(0);
    check('add: box with Save, Voice and Cancel', !!w.document.getElementById('note-box') && !!w.document.getElementById('note-voice-btn') && /Save note/.test(box().textContent));
    q = quiet(); await w.saveRiderNote(); q();
    check('add: empty refused', /Type the note first/.test(w.document.getElementById('note-msg').textContent) && !calls.some(c => c.method === 'POST' && /stewards\/notes$/.test(c.u)));
    // Voice: browser speech recognition adds to what was typed
    let rec = null;
    w.webkitSpeechRecognition = function () { rec = this; this.start = () => {}; this.stop = () => { this.onend && this.onend(); }; };
    w.document.getElementById('note-box').value = 'Rider was';
    w.startVoiceToText('note-box', 'note-voice-btn');
    check('voice: listening, NZ English', rec && rec.lang === 'en-NZ' && /Listening/.test(w.document.getElementById('note-voice-btn').textContent));
    rec.onresult({ results: [[{ transcript: 'rude to the gate steward' }]] }); rec.onend();
    check('voice: words added after the typed text', w.document.getElementById('note-box').value === 'Rider was rude to the gate steward');
    check('voice: button back to Voice', w.document.getElementById('note-voice-btn').textContent === 'Voice');
    q = quiet(); await w.saveRiderNote(); await wait(); q();
    const post = calls.find(c => c.method === 'POST' && /stewards\/notes$/.test(c.u));
    check('add: POST with rider, text, new note, client id', post && post.body.RiderAutoID === 1 && post.body.NoteID === 0 && post.body.Text === 'Rider was rude to the gate steward' && /^note-/.test(post.body.ClientNoteId || ''), post && JSON.stringify(post.body));
    check('add: editor closes, list reloaded', !w.document.getElementById('note-box') && calls.filter(c => /stewards\/notes\?/.test(c.u)).length >= 2);
    w.startRiderNote(2);
    check('edit: box holds the note', w.document.getElementById('note-box').value === 'Hat not done up');
    w.document.getElementById('note-box').value = 'Hat not done up; fixed before class';
    q = quiet(); await w.saveRiderNote(); await wait(); q();
    const ed = calls.filter(c => c.method === 'POST' && /stewards\/notes$/.test(c.u)).pop();
    check('edit: POST with the note id', ed.body.NoteID === 2 && /fixed before class/.test(ed.body.Text));
  }
  {
    const { w, net } = await boot({ notes: [] });
    let q = quiet(); w.openRiderDetails(2); await wait(); q();
    net.offline = true;
    w.startRiderNote(0);
    w.document.getElementById('note-box').value = 'Asked to move truck';
    q = quiet(); await w.saveRiderNote(); q();
    check('no signal: note kept on the phone', w.readOutbox().length === 1 && w.readOutbox()[0].kind === 'note');
    check('no signal: shown as waiting to send', /Asked to move truck/.test(w.document.getElementById('rider-notes').textContent) && /Waiting to send/.test(w.document.getElementById('rider-notes').textContent));
    check('no signal: marker on the list', w.noteState.byRider[2] === 1);
    net.offline = false;
    q = quiet(); const sent = await w.flushOutbox(); q();
    check('signal back: note sent', sent === 1 && w.readOutbox().length === 0);
  }
  {
    const help = fs.readFileSync(web + 'training/Stewards_Help.html', 'utf8');
    check('help: steward notes explained', /id="stewards-n7"/.test(help) && /Voice/.test(help));
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, '..', 'package.json'), 'utf8'));
    check('store app: speech recognition plugin (same as XC)', !!pkg.dependencies['@capgo/capacitor-speech-recognition']);
  }
  console.log('\n' + pass + ' passed, ' + fail + ' failed');
  process.exit(fail ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
