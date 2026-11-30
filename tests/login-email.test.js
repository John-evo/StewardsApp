// Sign-in email lookup on phones, ported from EvoXC (John, 17 Nov 2026: apply the XC sign-in fixes to every app).
// XC 14 Nov: an old iPhone said no one had the email; the same email worked on another phone.
// The email is cleaned (capitals, spaces, ". " from double-space, zero-width / non-breaking spaces), the box turns off
// iPhone auto-capitalise / autocorrect, and "not found", "not on this event" and "cannot reach the server" read differently.
//   cd tests && npm install && node login-email.test.js
const fs = require('fs');
const { JSDOM } = require('jsdom');
const root = require('path').resolve(__dirname, '../StewardsApi/wwwroot') + '/';
const html = fs.readFileSync(root + 'StewardsApp.html', 'utf8');
const resp = (status, obj) => { const t = JSON.stringify(obj); return { ok: status >= 200 && status < 300, status, statusText: String(status), headers: { get: (h) => (String(h).toLowerCase() === 'content-type' ? 'application/json' : null) }, text: async () => t, json: async () => JSON.parse(t) }; };
const sleep = (ms) => new Promise(r => setTimeout(r, ms));

let lookup = null;     // what the fake server does for lookup-eligible
let sent = [];
let lastBody = null;
async function boot() {
  const dom = new JSDOM(html.replace(/<script[\s\S]*?<\/script>/gi, ''), { url: 'https://app.evoevents.co.nz/stewardsapp/StewardsApp.html', runScripts: 'outside-only', pretendToBeVisual: true });
  const w = dom.window;
  w.fetch = async (url, opts) => {
    const u = String(url);
    if (/lookup-eligible/.test(u)) { const b = JSON.parse(opts.body); sent.push(b.email); lastBody = b; return lookup(); }
    if (/\/api\/config/.test(u)) return resp(200, { testEventNo: 999 });
    if (/\/api\/reference\/|\/api\/timetables/.test(u)) return resp(200, []);
    return resp(200, {});
  };
  w.confirm = () => true; w.alert = () => {};
  w.matchMedia = w.matchMedia || (() => ({ matches: false, addListener() {}, removeListener() {} }));
  for (const f of ['evo-env.js', 'evo-auth.js', 'evo-event.js', 'evo-update.js']) { try { w.eval(fs.readFileSync(root + f, 'utf8')); } catch (_) {} }
  w.eval(fs.readFileSync(root + 'app.js', 'utf8'));
  await sleep(200);
  return w;
}
let pass = 0, fail = 0;
const check = (n, c, x) => { if (c) { pass++; console.log('PASS ' + n); } else { fail++; console.log('FAIL ' + n + (x ? ' -> ' + x : '')); } };

(async () => {
  const w = await boot();
  const n = w.normaliseLoginEmail;
  check('capitals and trailing space', n('Jane.Rider@Gmail.com ') === 'jane.rider@gmail.com', n('Jane.Rider@Gmail.com '));
  check('double-space full stop at the end', n('jane@gmail.com. ') === 'jane@gmail.com', n('jane@gmail.com. '));
  check('space inside', n('jane @ gmail.com') === 'jane@gmail.com');
  check('non-breaking and zero-width spaces', n(' jane​@gmail.com﻿') === 'jane@gmail.com');
  check('full-width @', n('jane＠gmail.com') === 'jane@gmail.com', n('jane＠gmail.com'));
  check('pasted with brackets', n('<jane@gmail.com>') === 'jane@gmail.com');
  check('apostrophe kept, curly one straightened', n('o’brien@xtra.co.nz') === "o'brien@xtra.co.nz");

  const input = w.document.getElementById('login-email');
  check('email box: no auto-capitalise', input.getAttribute('autocapitalize') === 'none');
  check('email box: no autocorrect', input.getAttribute('autocorrect') === 'off' && input.getAttribute('spellcheck') === 'false');
  check('email box: email keyboard', input.getAttribute('type') === 'email' && input.getAttribute('inputmode') === 'email');

  const err = () => w.document.getElementById('login-error');

  // Found: the cleaned email is what goes to the server.
  lookup = () => resp(200, { success: true, eventNo: 5, eventCode: '0000', users: [{ riderAutoID: 7, firstName: 'Jane', lastName: 'Rider', email: 'jane@gmail.com', phoneMobile: '', hasPassword: true }] });
  input.value = ' Jane@Gmail.com. ';
  await w.submitEmailLookupForLogin();
  check('cleaned email sent to the server', sent[sent.length - 1] === 'jane@gmail.com', sent[sent.length - 1]);
  check('cleaned email shown in the box', input.value === 'jane@gmail.com');
  check('app version sent with the lookup (for the server log)', !!lastBody.clientVersion && 'deviceName' in lastBody);
  check('found: person listed', /Jane Rider/.test(w.document.getElementById('login-user-list').innerHTML));
  w.document.getElementById('login-main-actions').style.display = '';

  lookup = () => resp(200, { success: true, eventNo: 0, eventCode: '0000', users: [], message: 'No account found for that email.' });
  input.value = 'nobody@gmail.com';
  await w.submitEmailLookupForLogin();
  check('not found: says no one has it and shows what was looked up', /No one in Evo has this email/.test(err().textContent) && /nobody@gmail\.com/.test(err().textContent), err().textContent);
  check('not found: shows the app version', /Version /.test(err().textContent));

  lookup = () => resp(200, { success: true, eventNo: 5, eventCode: '0000', users: [], message: 'No users found with that email assigned to the current event.' });
  await w.submitEmailLookupForLogin();
  check('not on the event: different message', /not listed as an official or volunteer/.test(err().textContent), err().textContent);

  lookup = () => { throw new Error('Load failed'); };
  await w.submitEmailLookupForLogin();
  check('network failure: says it could not reach the server', /could not reach the Evo server/.test(err().textContent) && !/No one in Evo/.test(err().textContent), err().textContent);

  lookup = () => { throw new Error('The certificate for this server is invalid.'); };
  await w.submitEmailLookupForLogin();
  check('native TLS failure: also a connection problem', /could not reach the Evo server/.test(err().textContent), err().textContent);

  lookup = () => resp(500, { error: 'boom' });
  await w.submitEmailLookupForLogin();
  check('server error: says the server had a problem', /server had a problem/.test(err().textContent), err().textContent);

  const before = sent.length;
  input.value = 'jane@gmail';
  await w.submitEmailLookupForLogin();
  check('incomplete email: not sent, asks to check it', sent.length === before && /does not look like a full email/.test(err().textContent));

  // Did you mean ...? for common domain typos, tap = look up the fixed address.
  check('suggest gmial.com', w.suggestLoginEmail('jane@gmial.com') === 'jane@gmail.com');
  check('suggest xtra.co', w.suggestLoginEmail('jane@xtra.co') === 'jane@xtra.co.nz');
  check('suggest comma for dot', w.suggestLoginEmail('jane@gmail,com') === 'jane@gmail.com');
  check('no suggestion for a fine address', w.suggestLoginEmail('jane@gmail.com') === '' && w.suggestLoginEmail('jane@xtra.co.nz') === '');
  lookup = () => resp(200, { success: true, eventNo: 0, eventCode: '0000', users: [], message: 'No account found for that email.' });
  input.value = 'jane@gmial.com';
  await w.submitEmailLookupForLogin();
  const sug = w.document.getElementById('login-email-suggestion');
  check('not found with a typo: Did you mean button', !!sug && /jane@gmail\.com/.test(sug.textContent), err().innerHTML);
  lookup = () => resp(200, { success: true, eventNo: 5, eventCode: '0000', users: [{ riderAutoID: 7, firstName: 'Jane', lastName: 'Rider', email: 'jane@gmail.com', phoneMobile: '', hasPassword: true }] });
  sug.onclick();
  await sleep(50);
  check('tapping it looks up the fixed address', sent[sent.length - 1] === 'jane@gmail.com' && input.value === 'jane@gmail.com');
  check('found after the fix', /Jane Rider/.test(w.document.getElementById('login-user-list').innerHTML));

  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
})();
