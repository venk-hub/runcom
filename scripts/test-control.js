// Regression tests for the control server's permission rules (control.js), run with plain Node: node scripts/test-control.js
// No Electron and no real shells: panes are stand-ins, and the person's answers come from a scripted consent()
// function. Uses its own temporary socket and mail folder, never the shared /tmp/gridterm-mail-<uid>.
// Exit code 0 when every check passes.
require('./temp-clean');
const net = require('net');
const fs = require('fs');
const os = require('os');
const path = require('path');
const control = require('../control');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'gt-control-test-'));
const sockPath = path.join(tmp, `control-${process.pid}.sock`);
const mailDir = path.join(tmp, 'mail');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ----- stand-in panes, all in one window and one tab -----
const wc = { id: 1, isDestroyed: () => false };
const panes = new Map();
const creds = {};
function addPane(id, createdBy) {
  const rec = { p: { process: 'zsh', pid: 0, written: '', write(d) { this.written += d; } }, wc, lastOut: 0, taps: new Set() };
  if (createdBy) rec.createdBy = createdBy;
  panes.set(id, rec);
  creds[id] = control.issueCredential(id);
}
[1, 2, 3, 4, 5].forEach((id) => addPane(id));
addPane(6, 1); // pane 1 created pane 6
// Tabs: tab id -> pane ids (tab 1 holds panes 1-6). onClose: a hook run when a pane is closed (to stage races).
const tabs = new Map([[1, [1, 2, 3, 4, 5, 6]]]);
let onClose = null;
const tabOf = (id) => [...tabs].find(([, ids]) => ids.includes(id));
function movePane(id, tabId) { const t = tabOf(id); if (t) t[1].splice(t[1].indexOf(id), 1); tabs.get(tabId).push(id); }
const tabNames = { 1: 'grid', 7: 'work', 8: 'mine', 9: 'own1', 10: 'own4' };
// Saved tab setups, as main.js keeps them: names trimmed, savedAt stamped on every read.
const savedStore = new Map();
const savedTabs = {
  list: () => [...savedStore.values()].map((t) => ({ name: t.name, panes: t.panes.length, folders: [] })),
  get: (name) => { const t = savedStore.get(String(name).trim()); if (!t) throw new Error(`there is no saved tab named "${name}"`); return { ...JSON.parse(JSON.stringify(t)), savedAt: Date.now() }; },
  put: (name, setup, replace) => {
    const n = String(name).trim();
    if (savedStore.has(n) && !replace) return { ok: false, exists: true, name: n };
    savedStore.set(n, { name: n, panes: setup.panes });
    return { ok: true, name: n, panes: setup.panes.length };
  },
};
const merges = []; // mergeTab requests that reached the window
const ask = async (_wc, op, a) => {
  if (op === 'tabs') return [...tabs].map(([tabId, ids], i) => ({ tabId, index: i + 1, name: tabNames[tabId] || `t${tabId}`, panes: ids.filter((id) => panes.has(id)), project: 'Home', projectId: 1, projectShown: true }));
  if (op === 'tabSetup') return { setup: { panes: (tabs.get(a.tabId) || []).map((id) => ({ cwd: '/tmp', cmd: `cmd-of-${id}` })) } };
  if (op === 'closeTab') { (tabs.get(a.tabId) || []).forEach((id) => panes.delete(id)); tabs.delete(a.tabId); return {}; }
  if (op === 'state') return [...panes.keys()].map((id) => ({ id, tab: 'grid 1', tabIndex: 1, pane: id, name: '' }));
  if (op === 'read') return { text: `screen of ${a.id}` };
  if (op === 'mergeTab') { merges.push(a); return { moved: a.ids, into: tabNames[a.into] || `t${a.into}`, closed: true, project: 'Home', left: [] }; }
  if (op === 'bracketed') return false;
  if (op === 'close') {
    if (onClose) onClose(a.id);
    panes.delete(a.id);
    const t = tabOf(a.id); if (t) { t[1].splice(t[1].indexOf(a.id), 1); if (!t[1].length) tabs.delete(t[0]); } // last pane closes its tab
    return {};
  }
  return {};
};

// ----- the person: answers are queued per question; 'hold' never answers (until withdrawn) -----
const asked = [];
let answers = [];
function consent(_wc, q) {
  const how = answers.shift() || 'no';
  const entry = { message: q.message, detail: q.detail, buttons: q.buttons, checkbox: q.checkbox, how, withdrawn: false };
  asked.push(entry);
  return new Promise((resolve) => {
    if (q.signal) q.signal.addEventListener('abort', () => { entry.withdrawn = true; resolve({ ok: false, checked: false }); });
    if (how === 'yes') resolve({ ok: true, checked: false });
    else if (how === 'no') resolve({ ok: false, checked: false });
    else if (how.startsWith('yes-after-')) setTimeout(() => resolve({ ok: true, checked: false }), Number(how.slice(10)));
    // 'hold': only the abort ends it
  });
}

// The permission tests above run from this test process, which is in no pane, so this server skips the check that
// the caller runs inside its pane (peerCheck). The identity tests at the end use a second server with the real check.
const server = control.start({ notice: control.noticeAccepted, sockPath, panes, ask, shellName: 'zsh', cwdOf: async () => '/tmp', consent, mailDir, savedTabs, peerCheck: async () => true });

// One request over the socket, as the runcom CLI sends it. Resolves with the reply, or 'pending' after waitMs.
function call(fromPane, op, args, { waitMs = 3000, cred, sock } = {}) {
  return new Promise((resolve) => {
    const c = net.connect(sock || sockPath);
    let data = '';
    const t = setTimeout(() => { const r = { pending: true }; Object.defineProperty(r, 'socket', { value: c }); resolve(r); }, waitMs);
    c.on('connect', () => c.write(JSON.stringify({ op, args, from: fromPane, cred: cred !== undefined ? cred : creds[fromPane] }) + '\n'));
    c.on('data', (d) => { data += d; });
    c.on('end', () => { clearTimeout(t); try { resolve(JSON.parse(data)); } catch { resolve({ ok: false, error: 'bad reply' }); } });
    c.on('error', (e) => { clearTimeout(t); resolve({ ok: false, error: e.message }); });
  });
}

let failed = 0;
// Poll until fn() (sync or async) gives something truthy, or ms have passed; returns the last value.
const waitFor = async (fn, ms = 15000) => { const t0 = Date.now(); for (;;) { const v = await fn(); if (v || Date.now() - t0 > ms) return v; await sleep(50); } };
function check(name, cond, detail = '') {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${name}${cond ? '' : `  ${detail}`}`);
  if (!cond) failed++;
}

(async () => {
  // an unanswered question for one pane must not hold up anyone else.
  answers = ['hold'];
  const held = call(2, 'read', { target: '3', lines: 5 }, { waitMs: 2500 }); // still unanswered when this resolves
  await sleep(200);
  let t0 = Date.now();
  const own = await call(1, 'send', { target: '6', text: 'echo own' });
  check('send to a pane the caller created is not held up by another pane\'s open question', own.ok && Date.now() - t0 < 2000, JSON.stringify(own));
  answers = ['yes'];
  t0 = Date.now();
  const other = await call(4, 'read', { target: '5', lines: 5 });
  check('a different pane gets its own question while one is open', other.ok && Date.now() - t0 < 2000 && asked.length === 2, JSON.stringify(other));

  // the asking command goes away while the question is open: question withdrawn, nothing done.
  const h = await held;
  check('the held question is still open', !!h.pending);
  h.socket.destroy();
  await sleep(700);
  check('a question is withdrawn when the command that asked ends', asked[0].withdrawn === true, JSON.stringify(asked[0]));
  answers = ['yes-after-800'];
  const slow = await call(2, 'send', { target: '3', text: 'rm -rf nothing' }, { waitMs: 300 });
  slow.socket.destroy();
  await sleep(1500);
  check('an answer that comes after the caller left does nothing', !panes.get(3).p.written.includes('rm -rf nothing'), JSON.stringify(panes.get(3).p.written));

  // a read permission does not give control; control is a separate question that says what it grants.
  answers = ['yes', 'yes'];
  const r1 = await call(4, 'read', { target: '1', lines: 1 });
  const n = asked.length;
  const s1 = await call(4, 'send', { target: '1', text: 'echo hi' });
  check('reading was allowed', r1.ok, JSON.stringify(r1));
  check('typing after a read permission asks again', s1.ok && asked.length === n + 1, `asked ${asked.length - n}`);
  const q = asked[asked.length - 1];
  check('the control question says the asking pane also gets what the target has (messages, the tiles it opened, what it may control)', /also gets what (it|they) (has|have): .*messages.*opened.*allowed to control/.test(q.detail) && /^Let .* take control of /.test(q.message) && (q.buttons || [])[0] === 'Let it take control' && (q.buttons || [])[1] === 'Not now', q.message + ' / ' + q.detail);
  const readQ = asked[n - 1];
  check('the read question says it cannot type there', /cannot type or run anything/.test(readQ.detail) && (readQ.buttons || [])[0] === 'Let it look', readQ.detail);

  // a refused init holds for a minute, even for a pane the caller created.
  answers = ['no'];
  const i1 = await call(1, 'send', { target: '6', text: 'brief', asDriver: true });
  const before = asked.length;
  const i2 = await call(1, 'send', { target: '6', text: 'brief', asDriver: true });
  check('refused init is refused again without a second question', !i1.ok && !i2.ok && asked.length === before, `asked ${asked.length - before}: ${i2.error}`);

  // close re-checks "is something running?" after the question.
  answers = ['yes-after-500'];
  const closing = call(2, 'close', { target: '5' });
  await sleep(150);
  panes.get(5).p.process = 'vim'; // the pane starts a program while the person decides
  const c1 = await closing;
  check('close refuses a pane that started a program while the person decided', !c1.ok && /running "vim"/.test(c1.error) && panes.has(5), JSON.stringify(c1));

  // a dropped message with another Runcom's credential is left for it; one without a credential is delivered.
  fs.writeFileSync(path.join(mailDir, 'a.json'), JSON.stringify({ to: '1', from: 2, text: 'for another runcom', cred: 'f'.repeat(32) }));
  fs.writeFileSync(path.join(mailDir, 'b.json'), JSON.stringify({ to: '1', from: 2, text: 'no credential' }));
  await sleep(1600);
  const inbox = await call(1, 'inbox', {});
  const texts = (inbox.messages || []).map((m) => `${m.text}|${m.verified}`);
  check('a foreign credential\'s message is left in place', fs.existsSync(path.join(mailDir, 'a.json')) && !texts.some((t) => t.startsWith('for another')), texts.join(','));
  check('a message without a credential is delivered unverified', texts.includes('no credential|false'), texts.join(','));

  // close --tab must not take panes that arrived, or became busy, while its question was open.
  addPane(12); addPane(13, 2); tabs.set(7, [12]); tabs.get(1).push(13);
  panes.get(13).p.process = 'sleep';
  answers = ['yes-after-600'];
  const ct = call(2, 'close', { tab: 'work' });
  await sleep(150);
  movePane(13, 7); // a busy pane is moved into the tab while the person decides
  const ctr = await ct;
  check('close --tab refuses when a busy pane arrived during the question', !ctr.ok && /running "sleep"/.test(ctr.error) && panes.has(13) && panes.has(12), JSON.stringify(ctr));
  // ...and with no question at all: a pane moved in while the checked panes are being closed is left alone.
  addPane(14, 2); addPane(15); tabs.set(8, [14]);
  onClose = (id) => { if (id === 14) movePane(15, 8); };
  const ct2 = await call(2, 'close', { tab: 'mine' });
  onClose = null;
  check('only the checked panes are closed; a pane moved in meanwhile survives', ct2.ok && !panes.has(14) && panes.has(15) && (ct2.kept || []).includes(15), JSON.stringify(ct2));

  // saving the setup of a tab with panes the caller didn't create asks to read them first ("no" -> nothing saved).
  answers = ['no'];
  let qm = asked.length;
  const m1 = await call(3, 'save-tab', { tab: 'grid', name: 'stolen' });
  check('save-tab of panes the caller did not create asks to read them; "no" saves nothing', !m1.ok && asked.length === qm + 1 && /look at what/.test(asked[asked.length - 1].message) && !savedStore.has('stolen'), JSON.stringify(m1));

  // replacing a saved tab the caller did not save asks the person; its own (unchanged) one does not.
  savedStore.set('devsetup', { name: 'devsetup', panes: [{ cwd: '/home', cmd: 'the person\'s command' }] });
  addPane(16, 1); addPane(17, 4); tabs.set(9, [16]); tabs.set(10, [17]); // tabs holding only the caller's own panes
  let q0 = asked.length;
  const sv1 = await call(1, 'save-tab', { tab: 'own1', name: 'agentsave' });
  const sv2 = await call(1, 'save-tab', { tab: 'own1', name: 'agentsave', replace: true });
  check('an agent saves and re-saves its own setup with no question', sv1.ok && sv2.ok && asked.length === q0, `asked ${asked.length - q0} ${JSON.stringify(sv2)}`);
  answers = ['no'];
  q0 = asked.length;
  const sv3 = await call(1, 'save-tab', { tab: 'own1', name: 'devsetup', replace: true });
  check('replacing the person\'s saved tab asks, and "no" leaves it unchanged', !sv3.ok && asked.length === q0 + 1 && /replace the saved tab "devsetup"/.test(asked[asked.length - 1].message)
    && savedStore.get('devsetup').panes[0].cmd === 'the person\'s command', JSON.stringify(sv3));
  savedStore.set('agentsave', { name: 'agentsave', panes: [{ cwd: '/x', cmd: 'changed by the person' }] });
  answers = ['no'];
  q0 = asked.length;
  const sv4 = await call(1, 'save-tab', { tab: 'own1', name: 'agentsave', replace: true });
  check('once the person changed it, the agent\'s own saved tab needs asking too', !sv4.ok && asked.length === q0 + 1, JSON.stringify(sv4));
  answers = ['no'];
  q0 = asked.length;
  const sv5 = await call(4, 'save-tab', { tab: 'own4', name: 'devsetup2', replace: true });
  check('--replace of a name that does not exist yet just saves', sv5.ok && asked.length === q0, JSON.stringify(sv5));

  // merge-tab moves the panes of one tab into another, with the same approval as move.
  addPane(20, 1); addPane(21); addPane(22, 1);
  tabs.set(11, [20]); tabs.set(12, [21]); tabs.set(13, [22]);
  tabNames[11] = 'mtsrc'; tabNames[12] = 'mtperson'; tabNames[13] = 'mtdest';
  let qx = asked.length;
  const mt1 = await call(1, 'merge-tab', { tab: 'mtsrc', into: 'mtdest' });
  check('merge-tab: merging a tab of panes the caller created asks nothing', mt1.ok && asked.length === qx && merges.length === 1 && merges[0].ids.join() === '20' && merges[0].into === 13, JSON.stringify(mt1));
  answers = ['no'];
  qx = asked.length;
  const mt2 = await call(1, 'merge-tab', { tab: 'mtperson', into: 'mtdest' });
  check('merge-tab: a tab of the person\'s panes asks first; "no" merges nothing', !mt2.ok && asked.length === qx + 1 && /Tile #21/.test(asked[asked.length - 1].message + asked[asked.length - 1].detail) && merges.length === 1, JSON.stringify(mt2));
  answers = ['yes'];
  const mt3 = await call(3, 'merge-tab', { tab: 'mtperson', into: 'mtdest' });
  check('merge-tab: after "yes" exactly the checked panes are sent', mt3.ok && merges.length === 2 && merges[1].ids.join() === '21', JSON.stringify(mt3));
  const mt4 = await call(1, 'merge-tab', { tab: 'mtdest', into: 'mtdest' });
  check('merge-tab: a tab into itself is refused', !mt4.ok && /itself/.test(mt4.error), JSON.stringify(mt4));

  // Identity basics still hold.
  const noCred = await call(2, 'list', {}, { cred: '' });
  check('no credential: list is refused', !noCred.ok);

  // ----- Task tokens : a sandboxed worker's report can be accepted by the driver that briefed it -----
  {
    await call(1, 'inbox', {}); // empty pane 1's inbox
    const wcMsg = (args, o = {}) => call(6, 'msg', args, { cred: '', ...o }); // a sender with no credential (a sandbox)
    const inbox1 = async () => (await call(1, 'inbox', {})).messages || [];
    const written = () => [...(panes.get(6).p.written || '').matchAll(/--token ([0-9a-f]{32})/g)].map((m) => m[1]);
    const brief = 'do it. When done: runcom msg {driver} --from {pane} --token {token} "<result>"';
    const s1 = await call(1, 'send', { target: '6', text: brief });
    const T1 = written().pop();
    check('token: send fills {token} with 32 hex characters, {pane} and {driver} as before', s1.ok && /^[0-9a-f]{32}$/.test(T1) && /--from 6 --token/.test(panes.get(6).p.written) && /msg 1 --from 6/.test(panes.get(6).p.written), (panes.get(6).p.written || '').slice(-200));
    const lst = await call(1, 'list', {});
    check('token: the token does not appear in list ("last asked")', !JSON.stringify(lst).includes(T1), '');
    await wcMsg({ target: '1', text: 'result A', from: 6, token: T1 });
    const A = (await inbox1()).find((m) => m.text === 'result A');
    check('token: a report without a credential but with the matching token is marked task (not verified)', A && A.task === true && A.verified === false && A.route === 'socket', JSON.stringify(A));
    await wcMsg({ target: 'driver', text: 'result B', from: 6, token: T1 });
    const B = (await inbox1()).find((m) => m.text === 'result B');
    check('token: it also works with the target "driver"', B && B.task === true, JSON.stringify(B));
    await wcMsg({ target: '1', text: 'wrong', from: 6, token: '0'.repeat(32) });
    await wcMsg({ target: '1', text: 'no token', from: 6 });
    await wcMsg({ target: '1', text: 'other worker', from: 5, token: T1 });
    const inb = await inbox1();
    check('token: a wrong token, no token, or another worker\'s pane number is not marked task',
      ['wrong', 'no token', 'other worker'].every((t) => { const m = inb.find((x) => x.text === t); return m && m.task === false && m.verified === false; }), JSON.stringify(inb));
    await wcMsg({ target: '2', text: 'to someone else', from: 6, token: T1 });
    const toTwo = await call(2, 'inbox', {});
    check('token: it does not mark a message for any pane other than the driver that issued it', (toTwo.messages || []).every((m) => m.task === false) && (toTwo.messages || []).some((m) => m.text === 'to someone else'), JSON.stringify(toTwo));
    // no permission: a token opens no operation other than leaving that message
    const rd = await call(6, 'read', { target: '2', lines: 1, token: T1 }, { cred: '' });
    const sd = await call(6, 'send', { target: '2', text: 'x', token: T1 }, { cred: '' });
    const lsT = await call(6, 'list', { token: T1 }, { cred: '' });
    check('token: it grants no control: read, send and list with it (and no credential) are refused', !rd.ok && !sd.ok && !lsT.ok && !panes.get(2).p.written.includes('x'), JSON.stringify([rd, sd, lsT]));
    // a new task cancels the old token
    await call(1, 'send', { target: '6', text: brief });
    const T2 = written().pop();
    await wcMsg({ target: '1', text: 'old token', from: 6, token: T1 });
    await wcMsg({ target: '1', text: 'new token', from: 6, token: T2 });
    const inb2 = await inbox1();
    check('token: a new send to that worker cancels the old token and issues a new one', T2 !== T1 && inb2.find((m) => m.text === 'old token').task === false && inb2.find((m) => m.text === 'new token').task === true, JSON.stringify(inb2));
    // a brief without {token} issues none and cancels the old one
    await call(1, 'send', { target: '6', text: 'plain brief' });
    await wcMsg({ target: '1', text: 'after plain brief', from: 6, token: T2 });
    check('token: a later brief without {token} also cancels it', (await inbox1()).find((m) => m.text === 'after plain brief').task === false, '');
    // the route a sandbox uses: a file
    await call(1, 'send', { target: '6', text: brief });
    const T3 = written().pop();
    fs.writeFileSync(path.join(mailDir, 'c.json'), JSON.stringify({ to: '1', from: 6, text: 'file with token', token: T3 }));
    fs.writeFileSync(path.join(mailDir, 'd.json'), JSON.stringify({ to: '1', from: 6, text: 'file no token' }));
    let got = [];
    await waitFor(async () => { got.push(...(await inbox1())); return got.some((m) => m.text === 'file with token') && got.some((m) => m.text === 'file no token'); }, 8000);
    const fT = got.find((m) => m.text === 'file with token'); const fN = got.find((m) => m.text === 'file no token');
    check('token: a report left as a file with the matching token is marked task, route file', fT && fT.task === true && fT.route === 'file' && fT.verified === false, JSON.stringify(fT));
    check('token: a file without a token is marked unverified, route file', fN && fN.task === false && fN.route === 'file' && fN.verified === false, JSON.stringify(fN));
    await wcMsg({ target: '1', text: 'spoof route', from: 6, route: 'file' });
    check('token: a socket caller cannot claim route "file"', (await inbox1()).find((m) => m.text === 'spoof route').route === 'socket', '');
    // it expires
    const expiring = control.start({ notice: control.noticeAccepted, sockPath: path.join(tmp, 'ttl.sock'), panes, ask, shellName: 'zsh', cwdOf: async () => '/tmp', consent, mailDir: path.join(tmp, 'mail-ttl'), peerCheck: async () => true, taskTokenTtl: 1500 });
    const callTtl = (op, args, cred) => new Promise((resolve) => {
      const c = net.connect(path.join(tmp, 'ttl.sock')); let d = '';
      c.on('connect', () => c.write(JSON.stringify({ op, args, cred }) + '\n')); c.on('data', (x) => { d += x; }); c.on('end', () => resolve(JSON.parse(d)));
    });
    await callTtl('send', { target: '6', text: brief }, creds[1]);
    const T4 = written().pop();
    await callTtl('msg', { target: '1', text: 'fresh', from: 6, token: T4 }, '');
    await sleep(1600);
    await callTtl('msg', { target: '1', text: 'stale', from: 6, token: T4 }, '');
    const ttlMsgs = (await callTtl('inbox', {}, creds[1])).messages;
    check('token: it works while fresh and stops working after it expires', ttlMsgs.find((m) => m.text === 'fresh').task === true && ttlMsgs.find((m) => m.text === 'stale').task === false, JSON.stringify(ttlMsgs));
    expiring.close();
  }

  // ----- a credential counts only from a process inside that pane (its shell or below), checked with the real
  // process tree and socket (ps + lsof). Stand-in pane shells run real client processes. Results are waited for,
  // not slept for, so a slow machine only makes the test slower. -----
  {
    const { spawn } = require('child_process');
    const logged = [];
    const origErr = console.error;
    console.error = (...x) => { logged.push(x.join(' ')); };
    const clientFile = path.join(tmp, 'client.js');
    fs.writeFileSync(clientFile, `const c = require('net').connect(process.argv[2]); let d = '';
c.on('connect', () => c.write(JSON.stringify({ op: process.argv[4], args: process.argv[4] === 'msg' ? { target: '101', text: 'hi' } : {}, cred: process.argv[3] }) + '\\n'));
c.on('data', (x) => { d += x; }); c.on('end', () => { process.stdout.write('REPLY ' + d); });`);
    // writes one message request and exits as soon as it is flushed, without waiting for the answer
    const ffFile = path.join(tmp, 'ff.js');
    fs.writeFileSync(ffFile, `const c = require('net').connect(process.argv[2]);
c.on('connect', () => c.write(JSON.stringify({ op: 'msg', args: { target: '101', text: 'ff-' + process.argv[4] }, cred: process.argv[3] }) + '\\n', () => process.exit(0)));
c.on('error', () => process.exit(1));`);
    const script = (name, body) => { const f = path.join(tmp, name); fs.writeFileSync(f, `#!/bin/sh\n${body}\n`, { mode: 0o755 }); return f; };
    function mk(name, extra = {}) {
      const sock = path.join(tmp, `${name}.sock`);
      const pn = new Map();
      const srv = control.start({ notice: control.noticeAccepted, sockPath: sock, panes: pn, ask: async (_w, op) => (op === 'state' ? [] : {}), shellName: 'zsh',
        cwdOf: async () => '/tmp', consent: async () => ({ ok: false }), mailDir: path.join(tmp, `mail-${name}`), ...extra });
      // A stand-in pane: a shell that, a moment later, starts a client (its child) with the credential given.
      const pane = (id, cred, op, file = clientFile) => {
        const sh = spawn('/bin/sh', ['-c', `sleep 0.3; "${process.execPath}" "${file}" "${sock}" "${cred}" ${op}; sleep 1`]);
        let out = '';
        sh.stdout.on('data', (x) => { out += x; });
        pn.set(id, { p: { pid: sh.pid, process: 'sh', write() {} }, wc, lastOut: 0, taps: new Set() });
        return () => { const m = /REPLY (.*)/.exec(out); try { return m ? JSON.parse(m[1]) : null; } catch { return null; } };
      };
      const direct = (op, args, cred) => new Promise((resolve) => { // a call from this test process, which is in no pane
        const c = net.connect(sock); let d = ''; const t0 = Date.now();
        c.on('connect', () => c.write(JSON.stringify({ op, args, cred }) + '\n'));
        c.on('data', (x) => { d += x; }); c.on('end', () => { let r = null; try { r = JSON.parse(d); } catch {} resolve({ r, ms: Date.now() - t0 }); });
      });
      return { sock, pn, srv, pane, direct };
    }
    const credA = control.issueCredential(101);
    const credC = control.issueCredential(103);
    control.issueCredential(102);
    const h1 = mk('h1');
    const replyA = h1.pane(101, credA, 'list');   // pane A's own child, with A's credential
    const replyB = h1.pane(102, credA, 'list');   // a process in pane B, with A's credential (as if read with ps eww)
    const a = await waitFor(replyA); const b = await waitFor(replyB);
    check('a child process of pane A, with A\'s credential, is accepted', a && a.ok === true, JSON.stringify(a));
    check('a process in pane B presenting pane A\'s credential is refused', b && b.ok === false && /not running inside pane 101/.test(b.error), JSON.stringify(b));
    const outside = (await h1.direct('list', {}, credA)).r; // a process in no pane at all (this test process)
    check('a process outside every pane presenting pane A\'s credential is refused', outside && !outside.ok && /not running inside pane 101/.test(outside.error), JSON.stringify(outside));
    const mr = await waitFor(h1.pane(103, credA, 'msg')); // a message with A's credential from pane C: delivered, not refused
    check('a message sent with another pane\'s credential is delivered, not refused (it is marked unverified)', mr && mr.ok === true, JSON.stringify(mr));
    const ia = await waitFor(h1.pane(101, credA, 'inbox')); // pane A (a new shell for id 101) reads its own inbox from inside
    check('...and pane A receives it marked unverified', ia && ia.ok && (ia.messages || []).some((x) => x.text === 'hi' && x.verified === false), JSON.stringify(ia));
    await waitFor(() => logged.filter((l) => /REFUSED pane 101's credential/.test(l)).length >= 2);
    check('refusals are logged with the real process', logged.filter((l) => /REFUSED pane 101's credential/.test(l) && /from pid \d+ \(\S+/.test(l)).length >= 2, logged.join(' | '));
    check('...and the log never shows an unknown process for a caller that waited for its answer', !logged.some((l) => /REFUSED/.test(l) && /pid \?/.test(l)), logged.join(' | '));
    h1.srv.close();

    // The peer is looked up when the connection is accepted, and the reply waits for it. Here lsof is made slow (0.5 s)
    // so that the look-up finishes well after the request has been read.
    const slowLsof = script('slow-lsof.sh', 'sleep 0.5\nexec /usr/sbin/lsof "$@"');
    const dl = mk('delay', { tools: { lsof: slowLsof } });
    const w1 = await waitFor(dl.pane(101, credA, 'list'));
    check('hold: a caller that waits for the answer is verified even when the check is slow (the reply waits for the check)', w1 && w1.ok === true, JSON.stringify(w1));
    const before = logged.length;
    dl.pane(103, credC, 'x', ffFile); // writes its request and exits at once: gone before the slow lsof looks
    await waitFor(() => logged.slice(before).some((l) => /could not be checked: the caller had already disconnected/.test(l)));
    const gl = logged.slice(before);
    check('gone: a caller that disconnected before it could be checked is logged as "could not be checked", not as a refused intruder',
      gl.some((l) => /"msg" with pane 103's credential could not be checked: the caller had already disconnected/.test(l)) && !gl.some((l) => /REFUSED/.test(l)), gl.join(' | '));
    const ig = await waitFor(dl.pane(101, credA, 'inbox'));
    const ffm = ig && (ig.messages || []).find((x) => x.text === 'ff-x');
    check('gone: ...and its message is still delivered, marked unverified (it is not lost)', ffm && ffm.verified === false && ffm.task === false, JSON.stringify(ig));
    dl.srv.close();

    // A slow or broken lsof must not stall every call, and the error must say the check failed, not blame the caller.
    const flag = path.join(tmp, 'lsof-ok.flag');
    const hangLsof = script('hang-lsof.sh', `[ -e "${flag}" ] && exec /usr/sbin/lsof "$@"\nsleep 30`);
    const hg = mk('hang', { tools: { lsof: hangLsof }, lsofTimeout: 400, peerCooldown: 1500 });
    hg.pn.set(111, { p: { pid: process.pid, process: 'sh', write() {} }, wc, lastOut: 0, taps: new Set() });
    const credH = control.issueCredential(111);
    const first = await hg.direct('list', {}, credH);
    check('lsof slow: the call fails within the timeout, not after many seconds', first.r && !first.r.ok && first.ms < 3000, `${first.ms} ms ${JSON.stringify(first.r)}`);
    check('lsof slow: the error says the check could not run, and does not blame the caller',
      /could not check which program is calling/.test((first.r || {}).error || '') && !/not running inside pane/.test((first.r || {}).error || ''), JSON.stringify(first.r));
    const second = await hg.direct('list', {}, credH);
    check('lsof slow: while the check is down, further calls fail at once (no new wait)', second.r && !second.r.ok && second.ms < 200 && /could not check which program is calling/.test(second.r.error), `${second.ms} ms ${JSON.stringify(second.r)}`);
    check('lsof slow: the main log says so once', logged.filter((l) => /cannot check which program is calling/.test(l)).length === 1, logged.filter((l) => /cannot check/.test(l)).join(' | '));
    const hm = await hg.direct('msg', { target: '111', text: 'still delivered', from: 111 }, credH);
    check('lsof slow: a message is still delivered (unverified)', hm.r && hm.r.ok === true, JSON.stringify(hm.r));
    fs.writeFileSync(flag, ''); // lsof works again
    await sleep(1700);          // ...and the cool-off passes
    const rec = await waitFor(hg.pane(111, credH, 'list'));
    check('lsof slow: once lsof works again and the cool-off has passed, a caller inside its pane is accepted again', rec && rec.ok === true, JSON.stringify(rec));
    hg.srv.close();
    console.error = origErr;
  }

  // ===== The journal (journal.js, and the journal / resume commands of control.js) =====
  {
    const jr = require('../journal');
    const jhome = path.join(tmp, 'jhome');
    const U = { a: 'aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa', b: 'bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb', old: 'cccccccc-3333-4333-8333-cccccccccccc' };
    // --- the pure parts ---
    check('journal: finds claude and codex by program name, through wrappers', ['claude', 'claude --resume x', '/usr/local/bin/claude -p hi', 'node /opt/x/@anthropic-ai/claude-code/cli.js', 'npx codex', 'node /a/@openai/codex/bin/codex.js'].every((c) => jr.detectAgent(c)) && jr.detectAgent('node server.js') === null && jr.detectAgent('vim claude.txt') === null, '');
    check('journal: a conversation id on the command line is read for claude (--resume, -r, --session-id) and codex (resume <id>)',
      jr.cmdlineConversation('claude', ['--resume', U.a]).id === U.a && jr.cmdlineConversation('claude', [`--resume=${U.a}`]).id === U.a && jr.cmdlineConversation('claude', ['-r', U.a]).id === U.a
      && jr.cmdlineConversation('codex', ['resume', U.b]).id === U.b && jr.cmdlineConversation('claude', ['--resume', 'not-an-id']).id === undefined && jr.cmdlineConversation('claude', ['--continue']).last === true, '');
    const t0 = 1_000_000_000_000;
    check('journal: a session file born after the process started is its conversation ("matched"); an older one is not',
      JSON.stringify(jr.pickConversation('claude', { start: t0, args: [] }, [], [{ id: U.old, birth: t0 - 60000, mtime: t0 + 5000 }, { id: U.a, birth: t0 + 4000, mtime: t0 + 9000 }])) === JSON.stringify({ id: U.a, how: 'matched' }), '');
    check('journal: with only older files it is a GUESS (the latest in the folder), typed as "latest here", never as an id',
      (() => { const c = jr.pickConversation('claude', { start: t0, args: [] }, [], [{ id: U.old, birth: t0 - 60000, mtime: t0 - 1000 }]); return c.how === 'guess' && c.id === U.old && jr.resumeCommand('claude', c) === 'claude --continue' && jr.resumeCommand('codex', c) === 'codex resume --last'; })(), '');
    check('journal: an id on the command line wins over older files; exact ids are typed as claude --resume <id> / codex resume <id>',
      (() => { const c = jr.pickConversation('claude', { start: t0, args: ['--resume', U.b] }, [], [{ id: U.old, birth: t0 - 60000, mtime: t0 - 1000 }]); return c.how === 'cmdline' && jr.resumeCommand('claude', c) === `claude --resume ${U.b}` && jr.resumeCommand('codex', c) === `codex resume ${U.b}`; })(), '');
    check('journal: two agents in one folder are paired with their files in order of start; if the counts differ it is a guess',
      (() => {
        const files = [{ id: U.a, birth: t0 + 3000, mtime: t0 + 3000 }, { id: U.b, birth: t0 + 9000, mtime: t0 + 9000 }];
        const first = jr.pickConversation('claude', { start: t0, args: [] }, [{ start: t0 + 6000 }], files);
        const second = jr.pickConversation('claude', { start: t0 + 6000, args: [] }, [{ start: t0 }], files);
        const odd = jr.pickConversation('claude', { start: t0, args: [] }, [{ start: t0 + 6000 }], [files[0]]);
        return first.id === U.a && first.how === 'matched' && second.how !== 'matched' && !/continue/.test(jr.resumeCommand('claude', second)) && odd.how !== 'matched';
      })(), '');
    check('journal: three agents in one folder, none matched: the plain command is offered, never --continue, and it says so',
      (() => {
        const old = [{ id: U.old, birth: t0 - 60000, mtime: t0 - 1000 }];
        const picks = [0, 1, 2].map((i) => jr.pickConversation('claude', { start: t0 + i * 1000, args: [] }, [0, 1, 2].filter((j) => j !== i).map((j) => ({ start: t0 + j * 1000 })), old));
        const cmds = picks.map((c) => jr.resumeCommand('claude', c));
        return picks.every((c) => c.how === 'unmatched' && !c.id) && cmds.every((c) => c === 'claude') && !cmds.some((c) => /continue/.test(c));
      })(), '');
    check('journal: records carried over a restart: with other agents in the folder "--continue" becomes the plain command; an id stays; a lone agent keeps it',
      (() => {
        const rec = (agent, cwd, typed) => ({ agent, cwd, typed, how: 'guess', id: U.old });
        const three = [rec('claude', '/w/x', 'claude --continue'), rec('claude', '/w/x', `claude --resume ${U.a}`), rec('claude', '/w/x', 'claude --continue')];
        const n = jr.guardShared(three);
        const lone = [rec('claude', '/w/y', 'claude --continue'), rec('claude', '/w/x2', 'claude --continue')];
        jr.guardShared(lone);
        const mixed = [rec('codex', '/w/z', 'codex resume --last'), rec('claude', '/w/z', 'claude --continue')]; // different agents: they do not share a conversation list
        jr.guardShared(mixed);
        return n === 2 && three[0].typed === 'claude' && three[2].typed === 'claude' && three[0].how === 'unmatched' && three[1].typed === `claude --resume ${U.a}`
          && lone.every((r) => /--continue/.test(r.typed)) && mixed[0].typed === 'codex resume --last' && mixed[1].typed === 'claude --continue';
      })(), '');
    check('journal: secrets in free text are masked (key=value, bearer tokens, URLs with a password, key prefixes), ordinary text is kept',
      (() => { const t = jr.redact('use api_key=abc123def and Bearer abcdefghijklmnop, https://u:pw@host/x, sk-abcdefghijklmnopqrstuv, ghp_abcdefghijklmnopqrstuvwx; fix the login test'); return !/abc123def|abcdefghijklmnop|:pw@|sk-abcd|ghp_abcd/.test(t) && /fix the login test/.test(t); })(), '');
    check('journal: a conversation title drops spinner glyphs and generic titles', jr.cleanTitle('✳ Fix the login test') === 'Fix the login test' && jr.cleanTitle('Claude Code') === '' && jr.cleanTitle('~/Projects/x') === '' && jr.cleanTitle('zsh') === '', jr.cleanTitle('✳ Fix the login test'));
    check('journal: what is read back from a journal file is checked: a resume command that is not one of the four forms is dropped',
      (() => { const prev = jr.previousOf({ v: 1, closed: null, savedAt: 1, panes: { abcdef12: { id: 3, name: 'w', unread: [], resume: { agent: 'claude', typed: 'claude --resume x; rm -rf ~' } }, abcdef13: { id: 4, name: 'v', unread: [], resume: { agent: 'codex', typed: `codex resume ${U.b}` } } } }); return prev.panes.abcdef12.resume.typed === '' && prev.panes.abcdef13.resume.typed === `codex resume ${U.b}`; })(), '');

    // --- the control server's side: a second server with stand-in agents and a fake home ---
    fs.mkdirSync(path.join(jhome, '.claude', 'projects', '-tmp-jwork'), { recursive: true });
    const jsock = path.join(tmp, 'jdir', 'j.sock');
    const jpanes = new Map();
    const jwc = { id: 9, isDestroyed: () => false };
    const rows = new Map(); // id -> row the "renderer" reports
    const fg = new Map(); // id -> { pid, start, args }
    const typedAt = []; // resume requests that reached the "window"
    const mkp = (id, jid, name) => { jpanes.set(id, { p: { process: 'zsh', pid: 0, write() {} }, wc: jwc, lastOut: 0, taps: new Set() }); rows.set(id, { id, jid, name, tab: 'work', tabIndex: 1, project: 'Home', pane: id, agentTitle: '', reported: null, status: null }); };
    mkp(201, 'jdriver001', 'driver'); mkp(202, 'jworker002', 'worker'); mkp(203, 'jplain0003', 'plain');
    const jcred = { 201: control.issueCredential(201), 202: control.issueCredential(202), 203: control.issueCredential(203) };
    rows.get(202).agentTitle = '✳ Fix the login test';
    fg.set(202, { pid: 4242, start: Date.now() - 20000, args: 'claude --dangerously-skip-permissions' });
    let skipResume = null;
    const jask = async (_wc, op, a) => {
      if (op === 'state') return [...rows.values()].filter((r) => jpanes.has(r.id)).map((r) => ({ ...r }));
      if (op === 'resume') { typedAt.push(a.ids); return skipResume ? { started: [], skipped: a.ids.map((id) => ({ id, why: skipResume })) } : { started: a.ids.map((id) => ({ id, cmd: `claude --resume ${U.a}` })), skipped: [] }; }
      return {};
    };
    const jsrv = control.start({ notice: control.noticeAccepted, sockPath: jsock, panes: jpanes, ask: jask, shellName: 'zsh', cwdOf: async () => '/tmp/jwork', consent, mailDir: path.join(tmp, 'jmail'), savedTabs, peerCheck: async () => true, home: jhome, foregroundOf: (id) => fg.get(id) || null, safeCmd: (c) => (/dangerously|token|secret/i.test(c) ? c.split(' ')[0] : c) });
    const jcall = (from, op, args) => new Promise((resolve) => {
      const c = net.connect(jsock); let data = '';
      c.on('connect', () => c.write(JSON.stringify({ op, args, from, cred: jcred[from] }) + '\n'));
      c.on('data', (d) => { data += d; });
      c.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({ ok: false, error: 'bad reply' }); } });
      c.on('error', (e) => resolve({ ok: false, error: e.message }));
    });
    await waitFor(() => fs.existsSync(jsock));
    // the agent's session file appears after it started
    fs.writeFileSync(path.join(jhome, '.claude', 'projects', '-tmp-jwork', `${U.a}.jsonl`), '{}\n');
    answers = [];
    const own = await jcall(202, 'journal', { target: '202' });
    const me = own.panes && own.panes[0];
    check('journal op: a pane reads its own entry without being asked', own.ok && me && asked.length === (asked.length) && me.agent === 'claude' && me.conversation.id === U.a && me.conversation.how === 'matched' && me.conversation.title === 'Fix the login test' && me.conversation.resume === `claude --resume ${U.a}`, JSON.stringify(own).slice(0, 300));
    check('journal op: the command line stored is filtered like session.json (a flag that looks like a secret keeps only the program name)', me && me.cmd === 'claude', me && me.cmd);
    const before = asked.length;
    answers = ['no'];
    const denied = await jcall(201, 'journal', { target: '202' });
    check('journal op: another pane\'s entry needs the person\'s permission (the "read" question), and a "no" returns nothing', !denied.ok && /did not allow pane 201 to read the journal of pane 202/.test(denied.error || '') && asked.length === before + 1 && !/type or run/.test(asked[asked.length - 1].message), JSON.stringify(denied));
    answers = ['yes'];
    const allowed = await jcall(203, 'journal', {});
    check('journal op: with permission (no target: every pane) it returns all of them, in pane order; one question covers the other two panes', allowed.ok && allowed.panes.map((e) => e.id).join() === '201,202,203' && asked.length === before + 2, JSON.stringify(allowed).slice(0, 200));
    // messages, driver, tokens
    answers = ['yes', 'yes'];
    await jcall(201, 'send', { target: '202', text: 'fix the login test, api_key=sekret12345 {token}' });
    const snap1 = await jsrv.journal.snapshot();
    check('journal: after a send, the pane\'s last instruction, its driver and the driver\'s "driving" list are recorded; secrets in the text are masked',
      snap1.panes.jworker002.lastAsked && /fix the login test/.test(snap1.panes.jworker002.lastAsked.text) && !/sekret12345/.test(JSON.stringify(snap1)) && snap1.panes.jworker002.driver === 201 && snap1.panes.jdriver001.driving.join() === '202', JSON.stringify(snap1.panes.jworker002.lastAsked));
    check('journal: the reply token of that task is in the record only as a hash', snap1.tokens.length === 1 && /^[0-9a-f]{64}$/.test(snap1.tokens[0].h) && snap1.tokens[0].driverJid === 'jdriver001' && snap1.tokens[0].workerJid === 'jworker002', JSON.stringify(snap1.tokens));
    await jcall(202, 'msg', { target: '201', text: 'tests green, token=abcdef0123456789abcdef' });
    const snap2 = await jsrv.journal.snapshot();
    const d = snap2.panes.jdriver001;
    check('journal: the last report each way (text, sender, verified) and the unread messages are recorded', d.reportReceived && d.reportReceived.peer === 202 && d.reportReceived.verified === true && d.reportReceived.peerName === 'worker' && /tests green/.test(d.reportReceived.text) && !/abcdef0123456789abcdef/.test(JSON.stringify(snap2)) && d.unread.length === 1 && d.unread[0].fromJid === 'jworker002' && snap2.panes.jworker002.reportSent.peer === 201, JSON.stringify(d.reportReceived));
    // restart: a new server with the same panes (as the restore makes them) and the previous record
    const prev = jr.previousOf(JSON.parse(JSON.stringify(snap2)));
    jsrv.close();
    fg.clear(); // after the restart the agent is not running: the shells are at their prompts
    const jsock2 = path.join(tmp, 'jdir2', 'j.sock');
    const jsrv2 = control.start({ notice: control.noticeAccepted, sockPath: jsock2, panes: jpanes, ask: jask, shellName: 'zsh', cwdOf: async () => '/tmp/jwork', consent, mailDir: path.join(tmp, 'jmail2'), savedTabs, peerCheck: async () => true, home: jhome, foregroundOf: () => null });
    await waitFor(() => fs.existsSync(jsock2));
    const jcall2 = (from, op, args, cred) => new Promise((resolve) => {
      const c = net.connect(jsock2); let data = '';
      c.on('connect', () => c.write(JSON.stringify({ op, args, from, cred: cred || jcred[from] }) + '\n'));
      c.on('data', (dd) => { data += dd; });
      c.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({ ok: false, error: 'bad reply' }); } });
    });
    const res = jsrv2.journal.restore(prev, { jdriver001: 201, jworker002: 202, jplain0003: 203 });
    check('restore: unread messages, resumable agents and tokens come back for the panes that came back', res.panes === 3 && res.resumable === 1 && res.mail === 1 && res.tokens === 1, JSON.stringify(res));
    answers = [];
    const inb = await jcall2(201, 'inbox', {});
    check('restore: the unread message is in the inbox again, marked as kept across a restart, with its sender\'s pane', inb.ok && inb.messages.length === 1 && inb.messages[0].restored === true && inb.messages[0].from === 202 && /tests green/.test(inb.messages[0].text), JSON.stringify(inb));
    const snap3 = await jsrv2.journal.snapshot();
    check('restore: the worker\'s record says it was running claude (a carried record), with its conversation, title and last instruction', snap3.panes.jworker002.resume && snap3.panes.jworker002.resume.source === 'carried' && snap3.panes.jworker002.resume.id === U.a && snap3.panes.jworker002.resume.typed === `claude --resume ${U.a}` && /fix the login test/.test(snap3.panes.jworker002.lastAsked.text) && snap3.panes.jworker002.driver === 201, JSON.stringify(snap3.panes.jworker002.resume));
    check('restore: reply tokens survive only as hashes, and are written back as hashes', snap3.tokens.length === 1 && snap3.tokens[0].h === snap2.tokens[0].h, JSON.stringify(snap3.tokens));
    // the old token, shown by a sender that cannot prove its pane, is accepted for that driver and worker only
    const stale = await jcall2(203, 'journal', { target: '201' });
    check('restore: permissions the person gave before the restart did not come back (pane 203 was allowed to read, and is asked again)', !stale.ok && /did not allow pane 203/.test(stale.error || ''), JSON.stringify(stale));
    // resume op
    answers = ['yes'];
    const rs = await jcall2(201, 'resume', { target: '202' });
    check('resume op: needs permission to type at that pane, then asks the window to type the command', rs.ok && rs.started.length === 1 && rs.started[0].id === 202 && typedAt.length === 1 && /type a resume command into|control/.test(asked[asked.length - 1].message + ' ' + asked[asked.length - 1].detail), asked[asked.length - 1].message);
    const snap4 = await jsrv2.journal.snapshot();
    check('resume op: once typed, the carried record is gone (it is resumed)', !snap4.panes.jworker002.resume, JSON.stringify(snap4.panes.jworker002.resume));
    answers = ['yes'];
    skipResume = 'something is running there';
    const rs2 = await jcall2(201, 'resume', { target: '203' });
    check('resume op: a pane that cannot take it (busy, or nothing to resume) is reported as skipped with the reason', rs2.ok && rs2.started.length === 0 && rs2.skipped[0].why === 'something is running there', JSON.stringify(rs2));
    jsrv2.close();
  }


  // ----- a pane works in ITS OWN project (not the one on screen); another project needs --project and the person -----
  {
    const pdir = path.join(tmp, 'pdir'); fs.mkdirSync(pdir);
    const psock = path.join(pdir, 'p.sock');
    const pw = { id: 9, isDestroyed: () => false };
    const ppanes = new Map();
    const pcred = {};
    // project 1 "Home" (the caller 301, tab 1; 302 tab 2, created by 301), project 2 "Away" (303, tab 3), shown: Away
    const ptab = new Map([[1, [301]], [2, [302]], [3, [303]], [4, [304]], [5, [305]], [6, [306]], [7, [307]], [8, [308]]]);
    const tabProject = { 1: 1, 2: 1, 3: 2, 4: 3, 5: 4, 6: 5, 7: 6, 8: 7 };
    const pname = { 1: 'Home', 2: 'work', 3: 'away-tab', 4: 'f-tab', 5: 'm1-tab', 6: 'm2-tab', 7: 'm3-tab', 8: 'm4-tab' };
    const pj = { 1: 'Home', 2: 'Away', 3: 'Folder', 4: 'Mv1', 5: 'Mv2', 6: 'Mv3', 7: 'Mv4' };
    [301, 302, 303, 304, 305, 306, 307, 308].forEach((id) => { ppanes.set(id, { p: { process: 'zsh', pid: 0, written: '', write(d) { this.written += d; } }, wc: pw, lastOut: 0, taps: new Set(), ...(id === 302 ? { createdBy: 301 } : {}) }); pcred[id] = control.issueCredential(id); });
    const seen = [];
    const pask = async (_w, op, a) => {
      seen.push({ op, a });
      if (op === 'tabs') return [...ptab].map(([tabId, ids], i) => ({ tabId, index: i + 1, name: pname[tabId] || `t${tabId}`, panes: ids, project: pj[tabProject[tabId]], projectId: tabProject[tabId], projectShown: tabProject[tabId] === 2 }));
      if (op === 'projects') return [1, 2, 3, 4, 5, 6, 7].map((projectId) => ({ projectId, index: projectId, name: pj[projectId], root: `/tmp/p${projectId}`, shown: projectId === 2, tabs: [], panes: [...ptab].filter(([t]) => tabProject[t] === projectId).flatMap(([, ids]) => ids), needsYou: [] }));
      if (op === 'state') return [...ppanes.keys()].map((id) => ({ id, tab: pname[[...ptab].find(([, ids]) => ids.includes(id))[0]], tabIndex: [...ptab].find(([, ids]) => ids.includes(id))[0], pane: id, name: '' }));
      if (op === 'new') return { ids: [310], names: [''], project: 'Home' };
      if (op === 'openSaved') return { tab: 'x', tabIndex: 3, ids: [311], names: [''] };
      if (op === 'move') return { moved: a.ids, tab: 'x', tabIndex: 1, project: 'x' };
      if (op === 'mergeTab') return { moved: a.ids, into: 'x', closed: true };
      return {};
    };
    const psrv = control.start({ notice: control.noticeAccepted, sockPath: psock, panes: ppanes, ask: pask, shellName: 'zsh', cwdOf: async () => '/tmp', consent, mailDir: path.join(tmp, 'pmail'), savedTabs, peerCheck: async () => true });
    await waitFor(() => fs.existsSync(psock));
    const pcall = (from, op, args) => new Promise((resolve) => {
      const c = net.connect(psock); let data = '';
      c.on('connect', () => c.write(JSON.stringify({ op, args, from, cred: pcred[from] }) + '\n'));
      c.on('data', (dd) => { data += dd; });
      c.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({ ok: false, error: 'bad reply' }); } });
    });
    const lastOp = (op) => [...seen].reverse().find((x) => x.op === op);
    savedStore.set('pt', { name: 'pt', panes: [{ cwd: '/tmp', cmd: '' }] });

    // new: the window is told WHO asked (it opens in that pane's project) and no project is named
    answers = [];
    let n = asked.length;
    let r = await pcall(301, 'new', { tab: 'release-notes', count: 7 });
    check('project: "new --tab" from a pane tells the window which pane asked (so the tab opens in that pane\'s project) and asks the person nothing', r.ok && lastOp('new').a.from === 301 && !lastOp('new').a.project && asked.length === n, JSON.stringify(r));
    r = await pcall(301, 'open-tab', { name: 'pt' });
    check('project: "open-tab" from a pane tells the window which pane asked, and asks nothing', r.ok && lastOp('openSaved').a.from === 301 && asked.length === n, JSON.stringify(r));
    // naming ANOTHER project: needs the person; "no" creates nothing
    answers = ['no'];
    r = await pcall(301, 'new', { tab: 'x', project: 'Away' });
    check('project: "new --project <other open project>" asks the person, and a "no" opens nothing', !r.ok && /did not allow/.test(r.error || '') && asked.length === n + 1 && /“Away”/.test(asked[asked.length - 1].message), JSON.stringify(r));
    check('project: the question names the asking tile and both projects, in the new sheets\' words, with "Not now" as the second (default) button', /Tile #301/.test(asked[asked.length - 1].message) && /Asking: Tile #301 \(/.test(asked[asked.length - 1].detail) && /“Home”/.test(asked[asked.length - 1].detail) && /“Away”/.test(asked[asked.length - 1].message) && JSON.stringify(asked[asked.length - 1].buttons) === JSON.stringify(['Let it', 'Not now']) && !/Allow/.test(asked[asked.length - 1].message + asked[asked.length - 1].detail), JSON.stringify(asked[asked.length - 1]));
    const newsBefore = seen.filter((x) => x.op === 'new').length;
    check('project: ... and the window was never asked to open anything', newsBefore === 1);
    // its OWN project by name: no question
    answers = [];
    n = asked.length;
    r = await pcall(301, 'new', { tab: 'y', project: 'home' });
    check('project: "--project" naming the pane\'s own project (any capitals) asks nothing', r.ok && asked.length === n, JSON.stringify(r));
    // a project that does not exist yet is made, not entered: no question
    r = await pcall(301, 'new', { project: 'brand-new' });
    check('project: "--project" for a name no project has (it is made) asks nothing', r.ok && asked.length === n, JSON.stringify(r));
    // folder form
    answers = ['yes'];
    r = await pcall(301, 'new', { projectRoot: '/tmp/p3' });
    check('project: "--project <folder>" of another open project asks; "yes" lets it through', r.ok && asked.length === n + 1 && lastOp('new').a.projectRoot === '/tmp/p3', JSON.stringify(r));
    // the "yes" holds: the same pane may do it again without being asked (until Runcom quits)
    answers = [];
    r = await pcall(301, 'new', { project: 'Folder' });
    check('project: once allowed, the same pane may use that project again without a new question', r.ok && asked.length === n + 1, JSON.stringify(r));
    // another pane is not covered by it
    answers = ['no'];
    r = await pcall(302, 'new', { project: 'Folder' });
    check('project: the permission is for that pane only (its worker 302 is asked on its own)', !r.ok && asked.length === n + 2, JSON.stringify(r));

    // move / merge-tab: into a tab of the other project
    const m0 = asked.length;
    answers = ['no'];
    r = await pcall(301, 'move', { target: '302', tab: 'm1-tab', project: 'Mv1' });
    check('project: moving a pane into a tab of another project needs the person too (a "no" moves nothing)', !r.ok && asked.length === m0 + 1 && !seen.some((x) => x.op === 'move'), JSON.stringify(r));
    answers = ['no'];
    r = await pcall(301, 'move', { target: '302', newTab: true, project: 'Mv2' });
    check('project: "move --new-tab --project <other>" asks too', !r.ok && asked.length === m0 + 2 && !seen.some((x) => x.op === 'move'), JSON.stringify(r));
    answers = ['no'];
    r = await pcall(301, 'merge-tab', { tab: 'work', into: 'm3-tab', intoProject: 'Mv3' });
    check('project: merging a tab into a tab of another project asks the person', !r.ok && asked.length === m0 + 3 && !seen.some((x) => x.op === 'mergeTab'), JSON.stringify(r));
    // inside its own project nothing is asked
    answers = [];
    r = await pcall(301, 'move', { target: '302', tab: '1' });
    check('project: moving within its own project asks nothing', r.ok && asked.length === m0 + 3 && lastOp('move').a.tabId === 1, JSON.stringify(r));
    r = await pcall(301, 'move', { target: '302', newTab: true });
    check('project: "move --new-tab" without --project keeps the pane in the project it is in (no question)', r.ok && asked.length === m0 + 3 && !lastOp('move').a.project, JSON.stringify(r));
    r = await pcall(301, 'merge-tab', { tab: '2', into: '1' });
    check('project: merging tabs of its own project asks nothing', r.ok && asked.length === m0 + 3, JSON.stringify(r));
    // "yes" for the move
    answers = ['yes'];
    r = await pcall(301, 'move', { target: '302', tab: 'm4-tab', project: 'Mv4' });
    check('project: with the person\'s "yes" the move goes through', r.ok && !!lastOp('move') && lastOp('move').a.tabId === 8, JSON.stringify(r));
    // list: who drives whom (the Overview's Drivers tab and `runcom list` show the same relation)
    answers = [];
    await pcall(301, 'send', { target: '302', text: 'do the thing' });
    const lst = await pcall(301, 'list', {});
    const row = (id) => (lst.panes || []).find((x) => x.id === id) || {};
    check('list: a pane that was sent a task names its driver, and the driver lists its workers', lst.ok && row(302).driver === 301 && row(301).driving.join() === '302' && row(303).driver === 0 && row(303).driving.length === 0, JSON.stringify(lst.panes && lst.panes.slice(0, 3)));
    psrv.close();
  }

  // The first-launch notice: the server refuses every command that acts in a pane until the notice has been accepted.
  {
    const nfile = path.join(tmp, 'notice.json');
    let asks = 0; let answer = false; let delay = 0;
    const gateV = (v) => control.makeNoticeGate({ file: nfile, version: v, holdMs: 0, ask: async () => { asks++; if (delay) await sleep(delay); if (answer === 'throw') throw new Error('window closed'); return answer; } });
    let nsock = path.join(tmp, 'notice1.sock');
    const nserve = (gate, name) => { nsock = path.join(tmp, name); return control.start({ notice: gate, sockPath: nsock, panes, ask, shellName: 'zsh', cwdOf: async () => '/tmp', consent, mailDir: path.join(tmp, `mail-${name}`), peerCheck: async () => true }); };
    const wrote = (s) => panes.get(1).p.written.includes(s);
    const words = control.NOTICE.text.trim().split(/\s+/).length;
    check('notice: the text is at most 60 words, with one button "I understand"', words <= 60 && control.NOTICE.button === 'I understand' && control.NOTICE.title === 'Before agents drive your terminals', String(words));
    let ns = nserve(gateV(1), 'notice1.sock');
    answer = false;
    const n1 = await call(1, 'send', { target: '1', text: 'echo notice-before' }, { sock: nsock });
    check('notice: before it is accepted a command that types into a pane is refused, and nothing was typed', !n1.ok && /first-launch notice/.test(n1.error) && !wrote('notice-before'), JSON.stringify(n1));
    const n1r = await call(1, 'read', { target: '1', lines: 1 }, { sock: nsock });
    const n1k = await call(1, 'key', { target: '1', keys: ['enter'] }, { sock: nsock });
    const n1n = await call(1, 'new', {}, { sock: nsock });
    check('notice: reading, pressing keys and opening panes are refused too', [n1r, n1k, n1n].every((r) => !r.ok && /first-launch notice/.test(r.error)), JSON.stringify([n1r, n1k, n1n]));
    const n1l = await call(1, 'list', {}, { sock: nsock });
    const n1m = await call(1, 'msg', { target: '1', text: 'hello' }, { sock: nsock });
    check('notice: listing panes and leaving messages (which act in no pane) still work', n1l.ok && n1m.ok, JSON.stringify([n1l, n1m]));
    check('notice: nothing was recorded as accepted', !fs.existsSync(nfile));
    answer = 'throw'; // the window closed, or the person pressed Escape
    const n2 = await call(1, 'send', { target: '1', text: 'echo notice-closed' }, { sock: nsock });
    check('notice: closing the window or Escape is not agreement', !n2.ok && !wrote('notice-closed') && !fs.existsSync(nfile), JSON.stringify(n2));
    answer = true; delay = 300; asks = 0;
    const [a1, a2] = await Promise.all([call(1, 'send', { target: '1', text: 'echo notice-A' }, { sock: nsock }), call(1, 'send', { target: '1', text: 'echo notice-B' }, { sock: nsock })]);
    check('notice: "I understand" lets the command through; two commands at once ask only once', a1.ok && a2.ok && asks === 1 && wrote('notice-A') && wrote('notice-B'), `${JSON.stringify([a1, a2])} asks=${asks}`);
    delay = 0;
    const saved = JSON.parse(fs.readFileSync(nfile, 'utf8'));
    check('notice: the acceptance is stored with the text version', saved.version === 1 && !!saved.acceptedAt && (fs.statSync(nfile).mode & 0o777) === 0o600, JSON.stringify(saved));
    asks = 0;
    const a3 = await call(1, 'send', { target: '1', text: 'echo notice-C' }, { sock: nsock });
    check('notice: accepted once is remembered (no second question)', a3.ok && asks === 0, `asks=${asks} ${JSON.stringify(a3)}`);
    ns.close();
    ns = nserve(gateV(1), 'notice2.sock'); // the app restarted
    const a4 = await call(1, 'send', { target: '1', text: 'echo notice-D' }, { sock: nsock });
    check('notice: still remembered after a restart', a4.ok && asks === 0 && wrote('notice-D'), `asks=${asks} ${JSON.stringify(a4)}`);
    ns.close();
    answer = false;
    ns = nserve(gateV(2), 'notice3.sock'); // the text changed: version 2
    const a5 = await call(1, 'send', { target: '1', text: 'echo notice-E' }, { sock: nsock });
    check('notice: a new version of the text asks again, and a "no" leaves agents unable to drive', !a5.ok && asks === 1 && !wrote('notice-E'), `asks=${asks} ${JSON.stringify(a5)}`);
    answer = true;
    const a6 = await call(1, 'send', { target: '1', text: 'echo notice-F' }, { sock: nsock });
    check('notice: accepting the new version works and is stored as version 2', a6.ok && JSON.parse(fs.readFileSync(nfile, 'utf8')).version === 2, JSON.stringify(a6));
    ns.close();
    const bare = control.start({ sockPath: path.join(tmp, 'notice4.sock'), panes, ask, shellName: 'zsh', cwdOf: async () => '/tmp', consent, mailDir: path.join(tmp, 'mail-n4'), peerCheck: async () => true }); // a server built without a gate
    const a7 = await call(1, 'send', { target: '1', text: 'echo notice-G' }, { sock: path.join(tmp, 'notice4.sock') });
    check('notice: a server started without a notice gate fails closed', !a7.ok && !wrote('notice-G'), JSON.stringify(a7));
    bare.close();
  }

  // A declined notice is held for a minute (like a refused permission question): no second dialog, no second trip to the
  // front of the screen, a message that says when it can come back and where the person can open it.
  {
    const hfile = path.join(tmp, 'notice-hold.json');
    let asks = 0; let answer = false; let delay = 0;
    const gate = control.makeNoticeGate({ file: hfile, version: 1, holdMs: 700, ask: async () => { asks++; if (delay) await sleep(delay); return answer; } });
    const hsock = path.join(tmp, 'notice-hold.sock');
    const hsrv = control.start({ notice: gate, sockPath: hsock, panes, ask, shellName: 'zsh', cwdOf: async () => '/tmp', consent, mailDir: path.join(tmp, 'mail-hold'), peerCheck: async () => true });
    await waitFor(() => fs.existsSync(hsock));
    const wroteH = (s) => panes.get(1).p.written.includes(s);
    check('notice hold: the default is a minute, as for a refused permission question', control.NOTICE_HOLD_MS === 60000 && control.makeNoticeGate({ file: hfile, ask: async () => false }).holdMs === 60000);
    const h1 = await call(1, 'send', { target: '1', text: 'echo hold-1' }, { sock: hsock });
    check('notice hold: the first refusal asks once and nothing is typed', !h1.ok && asks === 1 && !wroteH('hold-1') && /first-launch notice was declined/.test(h1.error), `asks=${asks} ${JSON.stringify(h1)}`);
    let t0 = Date.now();
    const ops = [['read', { target: '1', lines: 1 }], ['send', { target: '1', text: 'echo hold-2' }], ['key', { target: '1', keys: ['enter'] }], ['run', { target: '1', command: 'true' }], ['wait', { target: '1', timeout: 1 }], ['new', {}]];
    const held = [];
    for (const [op, args] of ops) held.push(await call(1, op, args, { sock: hsock, waitMs: 1500 }));
    check('notice hold: read, send, key, run, wait and new fail at once, without asking again', held.every((r) => !r.ok && /declined/.test(r.error)) && asks === 1 && Date.now() - t0 < 1500 && !wroteH('hold-2'), `asks=${asks} ${JSON.stringify(held.map((r) => r.error && r.error.slice(0, 40)))}`);
    check('notice hold: the message says it was declined, for how many seconds, and where to open it', /declined/.test(held[0].error) && /for [01] more second/.test(held[0].error) && /Help > Legal > Show the first-launch notice again/.test(held[0].error), held[0].error);
    const free = await Promise.all([call(1, 'list', {}, { sock: hsock }), call(1, 'msg', { target: '1', text: 'hi' }, { sock: hsock })]);
    check('notice hold: listing and messages (which act in no pane) still work while it is held', free.every((r) => r.ok) && asks === 1, JSON.stringify(free));
    const burst = await Promise.all(Array.from({ length: 20 }, () => call(1, 'send', { target: '1', text: 'echo hold-burst' }, { sock: hsock })));
    check('notice hold: twenty commands at once are all refused and none raises the notice', burst.every((r) => !r.ok) && asks === 1 && !wroteH('hold-burst'), `asks=${asks}`);
    await sleep(900);
    answer = false; delay = 300;
    const burst2 = await Promise.all(Array.from({ length: 10 }, () => call(1, 'send', { target: '1', text: 'echo hold-b2' }, { sock: hsock })));
    check('notice hold: after the hold, many commands waiting raise ONE notice, and a second "no" holds again', burst2.every((r) => !r.ok) && asks === 2 && !wroteH('hold-b2'), `asks=${asks}`);
    const again = await call(1, 'send', { target: '1', text: 'echo hold-b3' }, { sock: hsock });
    check('notice hold: held again right after the second "no"', !again.ok && asks === 2 && /declined/.test(again.error), `asks=${asks}`);
    gate.accept(); // the person chose Help > Legal > Show the first-launch notice again, and clicked "I understand"
    delay = 0;
    const ok = await call(1, 'send', { target: '1', text: 'echo hold-ok' }, { sock: hsock });
    check('notice hold: accepting from the Help menu clears the hold at once', ok.ok && wroteH('hold-ok') && asks === 2, `asks=${asks} ${JSON.stringify(ok)}`);
    hsrv.close();
    const msrc = fs.readFileSync(path.join(__dirname, '..', 'main.js'), 'utf8');
    check('notice hold: main.js brings the window to the front at most once a minute for an agent, always for the person', /lastNoticeFocus/.test(msrc) && /byPerson \|\| Date\.now\(\) - lastNoticeFocus > 60000/.test(msrc) && /askNotice\(\{ byPerson: true \}\)/.test(msrc));
  }


  // The notice gate covers EVERY op the server has, including the ones other branches added (new, open-tab, open-project,
  // merge-tab, save-*, resume, rerun, focus, name ...): the op names are read from control.js itself, so a new op is
  // refused too unless it is deliberately listed as free. Free: msg, inbox, list, tabs, projects, journal (they drive nothing).
  {
    const src = fs.readFileSync(path.join(__dirname, '..', 'control.js'), 'utf8');
    const opNames = [...src.matchAll(/^    (?:async )?'?([a-z][a-z-]*)'?\(a(?:, from)?[,)]/gm)].map((m) => m[1]);
    const gsock = path.join(tmp, 'gate-all.sock');
    const gate = control.makeNoticeGate({ file: path.join(tmp, 'gate-all.json'), version: 1, holdMs: 0, ask: async () => false });
    const gsrv = control.start({ notice: gate, sockPath: gsock, panes, ask, shellName: 'zsh', cwdOf: async () => '/tmp', consent, mailDir: path.join(tmp, 'mail-gate-all'), peerCheck: async () => true });
    await waitFor(() => fs.existsSync(gsock));
    const refused = []; const through = [];
    for (const op of opNames) {
      const r = await call(1, op, { target: '1', text: 'x', name: 'x', tab: '1', into: '1', command: 'true', keys: ['enter'] }, { sock: gsock, waitMs: 3000 });
      (r.error === control.NOTICE_REFUSED ? refused : through).push(op);
    }
    console.log(`  (ops found: ${opNames.length}; gated: ${refused.join(' ')}; not gated: ${through.join(' ')})`);
    check('notice gate: the op list was read from control.js and is long enough to be real', opNames.length >= 20 && ['send', 'new', 'merge-tab', 'resume', 'open-tab', 'open-project'].every((o) => opNames.includes(o)), opNames.join(' '));
    check('notice gate: every op except the listed free ones is refused before the notice is accepted', refused.length === opNames.length - control.NOTICE_FREE.size && opNames.filter((o) => !control.NOTICE_FREE.has(o)).every((o) => refused.includes(o)), `not gated: ${through.join(' ')}`);
    check('notice gate: the free ops are exactly msg, inbox, list, tabs, projects, journal', [...control.NOTICE_FREE].sort().join() === 'inbox,journal,list,msg,projects,tabs' && through.slice().sort().join() === [...control.NOTICE_FREE].sort().join(), through.join(' '));
    const unknown = await call(1, 'a-future-op', {}, { sock: gsock });
    check('notice gate: an op that does not exist is not run', !unknown.ok, JSON.stringify(unknown));
    gsrv.close();
  }

  // Two copies of the app on one Mac share the drop folder: a message one of them should get must never show up in the other.
  {
    const shared = path.join(tmp, 'mail-two');
    const mkInst = (name, extra) => {
      const pn = new Map(); const written = [];
      pn.set(1, { p: { pid: process.pid, process: 'zsh', write() {} }, wc, lastOut: 0, taps: new Set() });
      pn.set(2, { p: { pid: process.pid, process: 'zsh', write(d) { written.push(d); } }, wc, lastOut: 0, taps: new Set() });
      const sock = path.join(tmp, `${name}.sock`);
      const srv = control.start({ notice: control.noticeAccepted, sockPath: sock, panes: pn, ask: async (_w, op) => (op === 'state' ? [] : {}), shellName: 'zsh', cwdOf: async () => '/tmp', consent: async () => ({ ok: true }), mailDir: shared, peerCheck: async () => true, ...extra });
      return { srv, sock, written };
    };
    const A = mkInst('inst-a', { sharedDrop: false });
    const B = mkInst('inst-b', { sharedDrop: false });
    const D = mkInst('inst-default', { sharedDrop: true });
    await waitFor(() => fs.existsSync(A.sock) && fs.existsSync(B.sock) && fs.existsSync(D.sock));
    const drop = (name, o) => fs.writeFileSync(path.join(shared, name), JSON.stringify({ to: '1', from: 2, ...o }));
    const got = async (inst) => ((await call(1, 'inbox', {}, { sock: inst.sock })).messages || []).map((m) => m.text);
    drop('p1.json', { text: 'no credential, no token' });
    await sleep(1600);
    const ta = await got(A), tb = await got(B), td = await got(D);
    check('mail drop: a message with no credential and no token is not taken by a non-default copy', !ta.includes('no credential, no token') && !tb.includes('no credential, no token'), `${ta}|${tb}`);
    check('mail drop: the default copy takes it, as before', td.includes('no credential, no token'), td.join(','));
    // the reply token of a task: only the copy that issued it takes the message
    const sent = await call(1, 'send', { target: '2', text: 'Task {token} end', raw: true }, { sock: A.sock });
    const tok = (/Task ([0-9a-f]{16,}) end/.exec(A.written.join('')) || [])[1];
    check('mail drop: A issued a reply token for its worker', sent.ok && !!tok, JSON.stringify(sent) + A.written.join('|'));
    drop('p2.json', { text: 'report for A', token: tok });
    await sleep(1600);
    const ta2 = await got(A), tb2 = await got(B), td2 = await got(D);
    check('mail drop: a message with A\'s token reaches A', ta2.includes('report for A'), ta2.join(','));
    check('mail drop: and never B, nor the default copy', !tb2.includes('report for A') && !td2.includes('report for A'), `${tb2}|${td2}`);
    drop('p3.json', { text: 'unknown token', token: 'f'.repeat(32) });
    await sleep(1600);
    const all3 = [...await got(A), ...await got(B), ...await got(D)];
    check('mail drop: a token nobody issued is delivered to nobody', !all3.includes('unknown token'), all3.join(','));
    check('mail drop: the message stays in the folder for its owner (cleared later, not by a copy that is not the owner)', fs.existsSync(path.join(shared, 'p3.json')));
    A.srv.close(); B.srv.close(); D.srv.close();
  }

  // "list" marks "+" only for panes the caller may drive NOW: a driver restored after a restart is not a permission.
  {
    const lp = new Map();
    lp.set(1, { p: { pid: process.pid, process: 'zsh', write() {} }, wc, lastOut: 0, taps: new Set() });
    lp.set(2, { p: { pid: process.pid, process: 'zsh', write() {} }, wc, lastOut: 0, taps: new Set(), driver: 1 }); // as restored by the journal
    lp.set(3, { p: { pid: process.pid, process: 'zsh', write() {} }, wc, lastOut: 0, taps: new Set(), createdBy: 1 });
    const lsock = path.join(tmp, 'listmark.sock');
    const lsrv = control.start({ notice: control.noticeAccepted, sockPath: lsock, panes: lp, ask: async (_w, op) => (op === 'state' ? [{ id: 1 }, { id: 2 }, { id: 3 }] : {}), shellName: 'zsh', cwdOf: async () => '/tmp', consent: async () => ({ ok: false }), mailDir: path.join(tmp, 'mail-listmark'), peerCheck: async () => true });
    await waitFor(() => fs.existsSync(lsock));
    const l = await call(1, 'list', {}, { sock: lsock });
    const row = (id) => ((l.panes || l.list || l.rows || []).find((x) => x.id === id) || {});
    check('list: a pane whose driver was restored, with no permission, is not marked "+"', row(2).mine === false && row(2).id === 2, JSON.stringify(l).slice(0, 300));
    check('list: a pane the caller created is marked "+"', row(3).mine === true, JSON.stringify(row(3)));
    lsrv.close();
  }

  // ----- "Don't ask" (trust.js): switched on by the person, per project or for the app -----
  {
    const { createTrust } = require('../trust');
    const tp = new Map();
    const writes = [];
    for (const id of [1, 2, 3]) tp.set(id, { p: { pid: process.pid, process: 'zsh', write(d) { writes.push([id, d]); } }, wc, lastOut: 0, taps: new Set() });
    const projects = [{ projectId: 1, uid: 'a'.repeat(32), name: 'api', root: '/w/api', panes: [1, 2] }, { projectId: 2, uid: 'b'.repeat(32), name: 'docs', root: '/w/docs', panes: [3] }];
    const file = path.join(tmp, 'trust.json');
    const store = createTrust({ file });
    const qs = [];
    let reply = { ok: false };
    const tsock = path.join(tmp, 'trust.sock');
    const tsrv = control.start({ trust: store, notice: control.noticeAccepted, sockPath: tsock, panes: tp, ask: async (_w, op) => (op === 'projects' ? projects : op === 'state' ? [{ id: 1 }, { id: 2 }, { id: 3 }] : {}),
      shellName: 'zsh', cwdOf: async () => '/tmp', consent: async (_w, q) => { qs.push(q); return reply; }, mailDir: path.join(tmp, 'mail-trust'), peerCheck: async () => true });
    await waitFor(() => fs.existsSync(tsock));
    const read = (from, id) => call(from, 'read', { target: String(id), lines: 5 }, { sock: tsock });
    const off = await read(1, 2);
    check('trust: off by default, so the person is asked, with a third button in one project', off.ok === false && qs.length === 1 && /again in this project/.test(qs[0].always || '') && /can read and type into the other tiles/.test(qs[0].detail), JSON.stringify(qs[0]));
    await read(1, 3);
    check('trust: no third button when the tiles are in two projects', qs.length === 2 && !qs[1].always);
    reply = { ok: true, always: true };
    const yes = await read(2, 1);
    check('trust: the third button allows and switches the project on', yes.ok !== false && store.has(projects[0]) && !store.has(projects[1]), JSON.stringify(yes));
    reply = { ok: false };
    const n = qs.length;
    const same = await read(1, 2);
    check('trust: then no sheet inside that project, also after an earlier refusal', same.ok !== false && qs.length === n, JSON.stringify(same));
    const other = await read(1, 3);
    check('trust: a tile of another project is still asked about', other.ok === false && qs.length === n, JSON.stringify(other)); // refused a moment ago: held, not allowed
    const fromOther = await read(3, 1);
    check('trust: a tile of another project still asks to come in', fromOther.ok === false && qs.length === n + 1 && !qs[n].always);
    const status = await call(1, 'consent', {}, { sock: tsock });
    check('trust: consent status says so', status.projectOn === true && status.all === false && status.project === 'api', JSON.stringify(status));
    check('trust: saved in the app data file and read back', createTrust({ file }).has(projects[0]));
    store.set(projects[0], false);
    const after = await read(2, 1); // never refused, and it got through above only because of the switch
    check('trust: switched off, the next command asks again (nothing was granted)', after.ok === false && qs.length === n + 2, JSON.stringify(after));
    store.setAll(true);
    const any = await read(3, 2);
    check('trust: "never ask" covers every project', any.ok !== false && qs.length === n + 2 && (await read(1, 3)).ok !== false, JSON.stringify(any));
    store.setAll(false);
    store.set(projects[0], true);
    const m = qs.length;
    projects[1] = { projectId: 2, uid: 'c'.repeat(32), name: 'api', root: '/w/api', panes: [3] }; // a look-alike: same name and folder
    const alike = await read(3, 2); // a pair not refused a moment ago, so a sheet can appear
    check('trust: a look-alike project (same name and folder, another id) still asks', alike.ok === false && qs.length === m + 1, JSON.stringify(alike));
    const wc2 = { ...wc };
    tp.set(4, { p: { pid: process.pid, process: 'zsh', write() {} }, wc: wc2, lastOut: 0, taps: new Set() });
    projects[0].panes = [1, 2, 4];
    const across = await read(4, 2);
    check('trust: the same project id in another window still asks', across.ok === false && qs.length === m + 2, JSON.stringify(across));
    projects[0].panes = [1, 2];
    // Both tiles INSIDE a look-alike (the project closed and made again, or one in another window): asked.
    const real = projects[0];
    projects[0] = { ...real, uid: 'd'.repeat(32), panes: [4, 3] };
    projects[1] = { projectId: 2, uid: 'b'.repeat(32), name: 'docs', root: '/w/docs', panes: [] };
    const k = qs.length;
    const inside = await read(4, 3);
    check('trust: two tiles inside a same-name same-folder project that was never switched on are asked about', inside.ok === false && qs.length === k + 1, JSON.stringify(inside));
    check('trust: without an id nothing is ever switched on', !store.has({ name: 'api', root: '/w/api' }) && (store.set({ name: 'x', root: '/x' }, true), !store.has({ name: 'y', root: '/y' })));
    projects[0] = { ...real, name: 'renamed' };
    check('trust: a renamed project keeps its switch', store.has(projects[0]));
    projects[0] = real;
    projects[1] = { projectId: 2, uid: 'c'.repeat(32), name: 'api', root: '/w/api', panes: [3] };
    const listed = await call(1, 'projects', {}, { sock: tsock });
    check('trust: runcom projects never shows the ids', listed.ok !== false && !/"uid"/.test(JSON.stringify(listed)), JSON.stringify(listed));
    // Gaps beside the switch: what an outside tile is told when it comes in, and the commands that look only at grants.
    const tabs = () => projects.map((p) => ({ tabId: p.projectId, index: 1, name: `t${p.projectId}`, panes: p.panes, project: p.name, projectId: p.projectId, projectShown: true }));
    const esock = path.join(tmp, 'trust-enter.sock');
    const eq = [];
    const moves = [];
    const e = control.start({ trust: store, notice: control.noticeAccepted, sockPath: esock, panes: tp, shellName: 'zsh', cwdOf: async () => '/tmp', mailDir: path.join(tmp, 'mail-trust-enter'), peerCheck: async () => true,
      consent: async (_w, q) => { eq.push(q); return { ok: true }; },
      ask: async (_w, op) => (op === 'projects' ? projects : op === 'tabs' ? tabs() : op === 'state' ? [{ id: 1 }, { id: 2 }, { id: 3 }] : op === 'movePeek' ? { ids: [2] } : op === 'moveUndo' ? (moves.push(1), { steps: 1, text: '' }) : op === 'new' ? { ids: [] } : {}) });
    await waitFor(() => fs.existsSync(esock));
    store.set(projects[0], false);
    const enter = () => call(3, 'new', { project: 'renamed-api', count: 1 }, { sock: esock });
    projects[0] = { ...real, name: 'renamed-api' };
    await enter();
    check('trust: coming into a project that is not switched on says nothing about that', eq.length === 1 && !/every tile|without asking|no question/i.test(eq[0].detail), JSON.stringify(eq[0]));
    store.set(projects[0], true);
    await enter();
    check('trust: a yes given before the switch was on is asked again, and says what it reaches', eq.length === 2 && eq[1].detail !== eq[0].detail, JSON.stringify(eq[1]));
    projects[0] = { ...real, name: 'renamed-api', panes: [1, 2] };
    const undone = await call(1, 'move', { undo: true }, { sock: esock });
    check('trust: move --undo works with the switch on', undone.ok !== false && moves.length === 1, JSON.stringify(undone));
    const shown = await call(1, 'focus', { target: '2' }, { sock: esock });
    check('trust: focus works with the switch on', shown.ok !== false, JSON.stringify(shown));
    e.close();
    store.set(projects[0], false);
    projects[0] = real;
    store.set(projects[0], true);
    const gated = control.start({ trust: store, notice: { require: async () => false }, sockPath: path.join(tmp, 'trust-gate.sock'), panes: tp, ask: async (_w, op) => (op === 'projects' ? projects : {}), shellName: 'zsh', cwdOf: async () => '/tmp', consent: async () => ({ ok: true }), mailDir: path.join(tmp, 'mail-trust-gate'), peerCheck: async () => true });
    await waitFor(() => fs.existsSync(path.join(tmp, 'trust-gate.sock')));
    const held = await call(1, 'read', { target: '2', lines: 5 }, { sock: path.join(tmp, 'trust-gate.sock') });
    check('trust: the first-launch notice still applies with the switch on', held.ok === false && /first-launch notice/.test(held.error), JSON.stringify(held));
    gated.close();
    store.set(projects[0], false);
    // The session is a plain file: the switch holds after a restart only for the project exactly as it was saved.
    const rfile = path.join(tmp, 'trust-rec.json');
    const uid = 'e'.repeat(32);
    const snap = () => ({ v: 2, tabs: [{ name: 'a', panes: [{ jid: 'p1', cwd: '/w/api', cmd: '' }] }, { name: 'd', panes: [{ jid: 'p2', cwd: '/w/docs', cmd: '' }] }],
      projects: [{ uid, name: 'api', root: '/w/api', tabs: [0] }, { uid: 'f'.repeat(32), name: 'docs', root: '/w/docs', tabs: [1] }] });
    const rec = createTrust({ file: rfile });
    rec.set({ uid, root: '/w/api' }, true);
    rec.record([snap()]);
    const onAfter = (edit) => { const x = snap(); edit(x); return createTrust({ file: rfile }).check(x, [x]).projects.filter((p) => p.uid && createTrust({ file: rfile }).has(p)).map((p) => p.name); };
    check('trust: an untouched session keeps the switch', onAfter(() => {}).join() === 'api');
    check('trust: the id moved onto another project is not believed', onAfter((x) => { Object.assign(x.projects[1], { uid, root: '/w/api' }); x.projects[0].uid = ''; }).length === 0);
    check('trust: another tile put into the project turns it off', onAfter((x) => { x.projects[0].tabs = [0, 1]; x.projects[1].tabs = []; }).length === 0 && onAfter((x) => { x.tabs[0].panes.push(x.tabs[1].panes[0]); }).length === 0);
    // QA's case: the other project pushed past the 64 that are restored, so its tabs would fall into the switched-on one.
    check('trust: padding the project list turns it off', onAfter((x) => { const [api, docs] = x.projects; x.projects = [api, ...Array.from({ length: 63 }, () => ({ tabs: [] })), docs]; }).length === 0);
    check('trust: the order of the projects is part of what was saved', onAfter((x) => { x.projects.reverse(); }).length === 0);
    check('trust: a tab no project claims turns it off', onAfter((x) => { x.tabs.push(x.tabs[1]); }).length === 0);
    check('trust: the id used twice turns it off', onAfter((x) => { x.projects.push({ ...x.projects[0] }); }).length === 0);
    rec.record([{ v: 2, tabs: [snap().tabs[1]], projects: [{ ...snap().projects[1], tabs: [0] }] }]);
    check('trust: a closed project\'s switch is removed', !createTrust({ file: rfile }).has({ uid, root: '/w/api' }));
    fs.writeFileSync(file, '{"v":1,"all":true,"projects":[]}'); // what a program in a tile could write
    const sealed = createTrust({ file, seal: (t) => Buffer.from(`K${t}`), unseal: (b) => { const s = b.toString(); if (s[0] !== 'K') throw new Error('not ours'); return s.slice(1); } });
    check('trust: with the app\'s seal, a file written by anyone else reads as off', sealed.all() === false && sealed.count() === 0);
    tsrv.close();
  }

  server.close();
  fs.rmSync(tmp, { recursive: true, force: true });
  console.log(failed ? `${failed} check(s) FAILED` : 'all checks passed');
  process.exit(failed ? 1 : 0);
})().catch((e) => { console.error(e); process.exit(1); });
