// Rider Details phone lines (John, 18 Dec 2026): numbers never shown, Call keeps the tel: link, Message sends through
// POST /api/stewards/message (server picks EvoEvents app notification or text). Loads the real StewardsApp.html + app.js in jsdom.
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

const RIDERS = [{ RiderAutoID: 1, FirstName: 'Ann', LastName: 'Able', BackNos: [11], YardNos: [], Entries: [] }];
const LIVE = { RiderAutoID: 1, FirstName: 'Ann', LastName: 'Able', Age: 15, AgeKnown: true, Under18: true, PhoneMobile: '021 555 1234', PhoneHome: '06 877 0000',
  AfterHours: { Name: 'Mum Able', Phone: '027 999 8888', RiderAutoID: 0 }, AccountHolders: [{ Name: 'Dad Able', Phone: '022 111 2222', RiderAutoID: -55 }],
  Animals: [], PhonesHidden: false, RiderYardNos: [] };
const TEST = Object.assign({}, LIVE, { PhoneMobile: '', PhoneHome: '', AfterHours: { Name: 'Mum Able', Phone: '', RiderAutoID: 0 },
  AccountHolders: [{ Name: 'Dad Able', Phone: '', RiderAutoID: -55 }], PhonesHidden: true });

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
    if (/stewards\/rider\?/.test(u)) return resp(200, { success: true, rider: net.details });
    if (/stewards\/message/.test(u)) return net.msgStatus ? resp(net.msgStatus, { success: false, message: 'You are not a steward on this event.' }) : resp(200, net.msgReply);
    if (/notes/.test(u)) return resp(200, { success: true, notes: [], counts: [] });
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
  w.openRiderDetails(1);
  await wait(120);
  q();
  return { w, calls, net };
}

(async () => {
  {
    const { w, calls, net } = await boot({ details: LIVE, msgReply: { success: true, via: 'text', message: 'Text sent to Ann Able.' } });
    const body = w.document.getElementById('rider-details-body');
    const txt = body.textContent.replace(/\s+/g, '');
    check('live: no phone number shown anywhere', !/0215551234|068770000|0279998888|0221112222/.test(txt), txt);
    const calls2 = [...body.querySelectorAll('a.call-btn')].map(a => a.getAttribute('href'));
    check('live: Call keeps the numbers (mobile, home, after-hours, account holder)', ['tel:0215551234', 'tel:068770000', 'tel:0279998888', 'tel:0221112222'].every(h => calls2.includes(h)), calls2.join(','));
    const msgs = [...body.querySelectorAll('.msg-btn')];
    check('live: Message on rider mobile, after-hours and account holder (not home)', msgs.length === 3 && msgs.map(b => b.dataset.msgTo).join() === 'rider,afterhours,holder', msgs.map(b => b.dataset.msgTo).join());
    check('live: account holder message carries their id', msgs[2].dataset.msgHolder === '-55');

    w.openMessageForm(msgs[0]);
    await wait(20);
    const modal = w.document.getElementById('msg-modal');
    check('message form opens with the name', !modal.classList.contains('hidden') && /Ann Able/.test(w.document.getElementById('msg-title').textContent));
    w.sendMessageForm(); await wait(30);
    check('empty message is refused on the phone', /Type a message/.test(w.document.getElementById('msg-body').textContent) && !calls.some(c => /stewards\/message/.test(c.u)));
    const ta = w.document.getElementById('msg-text');
    ta.value = 'Please come to the secretary tent'; w.msgTextInput(ta);
    w.sendMessageForm(); await wait(60);
    const sent = calls.find(c => /stewards\/message/.test(c.u));
    check('send posts event, rider, target and text (no phone number)', sent && sent.method === 'POST' && sent.body.EventNo === 77 && sent.body.RiderAutoID === 1
      && sent.body.To === 'rider' && sent.body.Text === 'Please come to the secretary tent' && !/\d{7}/.test(JSON.stringify(sent.body)), JSON.stringify(sent && sent.body));
    check('popup says what happened', /Text sent to Ann Able/.test(w.document.getElementById('msg-result').textContent));
    w.closeMessageForm();
    check('OK closes', modal.classList.contains('hidden'));

    w.openMessageForm(msgs[2]); await wait(20);
    const ta2 = w.document.getElementById('msg-text'); ta2.value = 'Hi'; w.msgTextInput(ta2);
    net.msgReply = { success: true, via: 'notification', message: 'Notification sent to Dad Able in the EvoEvents app.' };
    w.sendMessageForm(); await wait(60);
    const sent2 = calls.filter(c => /stewards\/message/.test(c.u)).pop();
    check('holder message posts HolderAutoID', sent2.body.To === 'holder' && sent2.body.HolderAutoID === -55);
    check('notification popup', /Notification sent to Dad Able/.test(w.document.getElementById('msg-result').textContent));

    net.msgStatus = 403;
    w.openMessageForm(msgs[1]); await wait(20);
    const ta3 = w.document.getElementById('msg-text'); ta3.value = 'Hi'; w.msgTextInput(ta3);
    w.sendMessageForm(); await wait(60);
    check('server refusal shown', /not a steward/.test(w.document.getElementById('msg-result').textContent));
  }
  {
    const { w } = await boot({ details: TEST, msgReply: { success: true } });
    const body = w.document.getElementById('rider-details-body');
    check('test event: Call greyed (no tel: link)', body.querySelectorAll('a.call-btn').length === 0 && body.querySelectorAll('.call-off').length >= 3);
    check('test event: Message still offered', body.querySelectorAll('.msg-btn').length === 3);
  }
  {
    const { w, calls } = await boot({ details: LIVE, offline: false, msgReply: { success: true } });
    w.openMessageForm(w.document.querySelector('.msg-btn')); await wait(20);
    const ta = w.document.getElementById('msg-text'); ta.value = 'Hi'; w.msgTextInput(ta);
    Object.defineProperty(w.navigator, 'onLine', { configurable: true, get: () => false });
    w.sendMessageForm(); await wait(30);
    check('no signal: not sent, says so', /No signal/.test(w.document.getElementById('msg-body').textContent) && !calls.some(c => /stewards\/message/.test(c.u)));
  }
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
