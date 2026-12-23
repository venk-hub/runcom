// Park: the rules; the whole of parking through the real control.js and main.js with stand-in panes and a real child
// process as the agent (so the SIGTERM is real); and the window hooks in a HIDDEN instance.
'use strict';
require('../../scripts/temp-clean');
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const { spawn } = require('child_process');
const control = require('../../control');
const { makeHost } = require('../host');
const { check, draftOf } = require('./rules');
const { runApp } = require('../../scripts/ux-harness');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const row = (text, dim = false) => ({ text: [...text], dim: [...text].map(() => (dim ? '1' : '0')).join(''), inverse: '0'.repeat([...text].length) });
const RULE = row('─'.repeat(40));
const box = (...lines) => [row('❯ an earlier message'), row('● done'), RULE, ...lines, RULE, row('  ⏵⏵ auto mode on')];
// as Claude Code 2.1.356 draws it: the placeholder's letters are dim, the mark and the spaces are not
const placeholder = { text: [...'❯ Try "fix lint errors"'], dim: '00111011110111101111111', inverse: '0'.repeat(23) };

test('unsent text is told from the dim placeholder', () => {
  assert.deepEqual(draftOf(box(placeholder)), { found: true, text: '' });
  assert.deepEqual(draftOf(box(row('❯ '))), { found: true, text: '' });
  assert.equal(draftOf(box(row('❯ half typed'))).text, 'half typed');
  assert.equal(draftOf(box(row('❯ '), row('  second line only'))).text, 'second line only');
  assert.equal(draftOf(box(row('! rm -rf build'))).found, true);
  assert.ok(draftOf(box(row('! '))).text, 'shell mode counts as unsent');
  const drawnCursor = { text: [...'❯ Try'], dim: '00011', inverse: '00100' };
  assert.equal(draftOf(box(drawnCursor)).text, '');
  assert.equal(draftOf([row('❯ no box at all')]).found, false);
  assert.equal(draftOf([RULE, row('❯ half a box')]).found, false);
});

test('only a finished Claude with a saved, certain conversation may be parked', () => {
  const ok = { agent: 'claude', conv: { id: 'x', how: 'live' }, saved: true, pid: 1, start: 1, sessionStatus: 'idle', reported: 'done' };
  const code = (change, draft = { found: true, text: '' }) => check({ ...ok, ...change }, draft);
  assert.equal(code({}), '');
  assert.equal(code({ reported: 'idle' }), '');
  assert.equal(code({ agent: 'codex' }), 'not-claude');
  assert.equal(code({ agent: null }), 'not-claude');
  for (const how of ['cmdline', 'matched', 'guess']) assert.equal(code({ conv: { id: 'x', how } }), 'no-conversation');
  assert.equal(code({ conv: null }), 'no-conversation');
  assert.equal(code({ saved: false }), 'no-conversation');
  assert.equal(code({ reported: null }), 'unknown-state');
  assert.equal(code({ reported: 'error' }), 'unknown-state');
  assert.equal(code({ sessionStatus: null }), 'unknown-state');
  assert.equal(code({ sessionStatus: 'busy' }), 'working');
  assert.equal(code({ typing: true }), 'working');
  assert.equal(code({ sessionStatus: 'shell' }), 'busy-children');
  assert.equal(code({ sessionStatus: 'shell', reported: 'working' }), 'busy-children');
  assert.equal(code({ sessionStatus: 'waiting', waitingFor: 'permission prompt' }), 'waiting');
  assert.equal(code({}, { found: true, text: 'a' }), 'draft');
  assert.equal(code({}, { found: false, text: '' }), 'no-input-box');
});

// ---------- the whole path, without a window ----------
const CONV = '11111111-2222-3333-4444-555555555555';
async function rig({ agent = 'claude', stubborn = false, status = 'idle', state = 'done', saved = true, session = true, userData, createdBy = 0 } = {}) {
  const tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'park-')));
  const home = path.join(tmp, 'home');
  const data = userData || path.join(tmp, 'data');
  const proj = path.join(tmp, "my 'proj");
  fs.mkdirSync(proj, { recursive: true });
  const projects = path.join(home, '.claude', 'projects', proj.replace(/[^A-Za-z0-9]/g, '-'));
  fs.mkdirSync(projects, { recursive: true });
  fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
  if (saved) fs.writeFileSync(path.join(projects, `${CONV}.jsonl`), '{}\n');
  const child = stubborn ? spawn(process.execPath, ['-e', "process.on('SIGTERM',()=>{});console.log('up');setTimeout(()=>{},30000)"]) : spawn('/bin/sleep', ['30']);
  if (stubborn) await new Promise((r) => child.stdout.once('data', r));
  const start = Date.now();
  const sessionFile = (pid, s = status) => fs.writeFileSync(path.join(home, '.claude', 'sessions', `${pid}.json`), JSON.stringify({ pid, sessionId: CONV, cwd: proj, status: s }));
  if (session) sessionFile(child.pid);
  const t = { tmp, home, data, proj, child, writes: [], asked: [], cells: box(placeholder), fg: { pid: child.pid, start, args: agent }, gone: false, sessionFile };
  child.on('exit', () => { t.gone = true; });
  const running = () => t.fg && !(t.fg.pid === child.pid && t.gone);
  const wc = { id: 1, isDestroyed: () => false, send() {} };
  const pane = { p: { pid: process.pid, get process() { return running() ? agent : 'zsh'; }, write: (d) => t.writes.push(d) }, wc, lastOut: 0, taps: new Set(), cmd: '', createdBy,
    proto: state ? { state, at: Date.now() + 1000 } : null };
  const caller = { p: { pid: process.pid, process: 'claude', write() {} }, wc, lastOut: 0, taps: new Set(), cmd: '' };
  t.panes = new Map([[1, pane], [2, caller]]);
  const ask = async (_wc, op, a) => {
    if (op === 'featurePane') return { jid: a.id === 1 ? 'pjidone123' : 'pjidtwo456', name: a.id === 1 ? 'worker' : 'lead' };
    if (op === 'cells') return typeof t.cells === 'function' ? t.cells() : t.cells;
    if (op === 'state') return [{ id: 1, jid: 'pjidone123', name: 'worker', status: { state: 'done', text: '' } }];
    t.asked.push([op, a]);
    return op === 'rerun' || op === 'resume' ? { started: [], skipped: [] } : true;
  };
  let server = null;
  const host = makeHost({ userData: () => data, names: ['park'], panes: t.panes, windows: () => [], control: () => server });
  t.host = host;
  const sockPath = path.join(tmp, 's', `control-${process.pid}.sock`);
  server = control.start({ sockPath, panes: t.panes, ask, shellName: 'zsh', cwdOf: async () => tmp, home, mailDir: path.join(tmp, 'mail'), features: host,
    consent: async (_wc, q) => { t.questions.push(q); return { ok: t.answer }; }, notice: control.noticeAccepted, peerCheck: async () => true,
    foregroundOf: (id) => (id === 1 ? (running() ? t.fg : undefined) : (t.callerFg || { pid: process.pid, start, args: 'claude' })) });
  t.server = server;
  t.questions = []; // what the person was asked
  t.answer = true; // and what they answer
  t.call = (op, args, from = 2) => new Promise((resolve, reject) => {
    const c = net.connect(sockPath, () => c.write(`${JSON.stringify({ op, args, cred: control.issueCredential(from) })}\n`));
    let buf = '';
    c.on('data', (d) => { buf += d; });
    c.on('end', () => resolve(JSON.parse(buf)));
    c.on('error', reject);
  });
  t.park = () => host.invoke('park', 'park', { panes: [1] }).then((r) => r.results[0]);
  t.wake = () => host.invoke('park', 'wake', { panes: [1] }).then((r) => r.results[0]);
  t.records = () => { try { return JSON.parse(fs.readFileSync(path.join(data, 'features', 'park.json'), 'utf8')).data.records; } catch { return {}; } };
  t.close = () => { server.close(); try { child.kill('SIGKILL'); } catch {} fs.rmSync(tmp, { recursive: true, force: true }); };
  await sleep(50); // the socket is listening
  return t;
}

test('park ends the agent, keeps the record, and nothing but wake types into the tile', { timeout: 30000 }, async (tt) => {
  const t = await rig();
  tt.after(() => t.close());
  let atDeath;
  t.child.on('exit', () => { atDeath = t.records(); });
  const r = await t.park();
  assert.equal(r.ok, true, JSON.stringify(r));
  assert.equal(t.child.signalCode, 'SIGTERM');
  assert.equal(atDeath.pjidone123.conv, CONV, 'the record was on disk before the agent ended');
  assert.equal(t.records().pjidone123.sessionCwd, t.proj);
  assert.ok(t.asked.some(([op]) => op === 'resetModes'));
  assert.equal((await t.park()).code, 'already-parked');
  t.panes.get(1).createdBy = 2; // so that pane 2 is refused for the parking, not for want of permission
  for (const [op, args] of [['send', { target: '1', text: 'hello' }], ['key', { target: '1', keys: ['enter'] }], ['run', { target: '1', command: 'ls' }],
    ['rerun', { target: '1' }], ['resume', { target: '1' }]]) {
    const res = await t.call(`${op}`, args);
    assert.equal(res.ok, false, op);
    assert.match(res.error, /parked: runcom wake 1/, op);
  }
  const person = t.server.person;
  for (const p of [person.send(1, 'hello', { shell: true }), person.keys(1, ['enter'], { shell: true }), person.answer(1, { key: 'enter', excerpt: 'x' })]) await assert.rejects(p, /parked: runcom wake 1/);
  assert.deepEqual(t.writes, [], 'nothing was typed');
  assert.equal(t.asked.filter(([op]) => op === 'rerun' || op === 'resume').length, 0);
  assert.equal((await t.call('list', {})).panes[0].status.state, 'parked');
  assert.equal((await t.call('msg', { target: '1', text: 'later' })).ok, true); // mail waits as usual

  // a tile that did not open it may not wake it
  t.panes.get(1).createdBy = 0;
  t.callerFg = { pid: process.pid, start: 1, args: 'claude' };
  assert.equal((await t.call('feature:park.wake', { panes: [1] })).results[0].code, 'not-yours');
  assert.deepEqual(t.writes, []);
  // wake: the shell is elsewhere, so cd first; the record stays until the conversation is confirmed
  const woke = Promise.all([t.wake(), t.wake()]);
  await sleep(300);
  assert.equal((await t.host.invoke('park', 'list', {})).records[0].state, 'waking');
  assert.deepEqual(t.writes, [`\x15cd '${t.proj.replace(/'/g, "'\\''")}' && claude --resume ${CONV}\r`], 'typed once, though asked twice');
  const again = spawn('/bin/sleep', ['10']);
  tt.after(() => again.kill('SIGKILL'));
  t.sessionFile(again.pid);
  t.fg = { pid: again.pid, start: Date.now(), args: 'claude' };
  assert.deepEqual((await woke).map((x) => x.ok), [true, true]);
  assert.deepEqual(t.records(), {});
});

test('an agent that does not end stays as it was: no SIGKILL, no record', { timeout: 30000 }, async (tt) => {
  const t = await rig({ stubborn: true });
  tt.after(() => t.close());
  const r = await t.park(); // waits the full 8 s
  assert.equal(r.code, 'did-not-exit', JSON.stringify(r));
  assert.equal(t.child.exitCode, null);
  assert.equal(t.child.signalCode, null);
  assert.deepEqual(t.records(), {});
  // …and if it goes after all, the tile is parked rather than left a bare shell
  t.child.kill('SIGKILL');
  await sleep(800);
  assert.equal(t.records().pjidone123.conv, CONV);
});

test('the card gets the report the tile sent, also after a restart; not one from an earlier conversation', { timeout: 30000 }, async (tt) => {
  const live = await rig();
  tt.after(() => live.close());
  assert.equal((await live.call('msg', { target: '2', text: 'pricing page rebuilt' }, 1)).ok, true);
  assert.equal((await live.park()).ok, true);
  assert.equal(live.records().pjidone123.report.text, 'pricing page rebuilt');
  // a restart: the journal's record of the run before brings it back (control.js restore, the real one)
  for (const [at, want] of [[Date.now() + 1000, 'sent before the quit'], [Date.now() - 3600000, null]]) {
    const t = await rig();
    tt.after(() => t.close());
    t.server.journal.restore({ closed: 'quit', savedAt: at, tokens: [], panes: { pjidone123: { driverJid: '', lastAsked: null, reportReceived: null,
      reportSent: { text: 'sent before the quit', at, verified: true, task: false, peer: 2 }, unread: [], resume: null } } }, { pjidone123: 1 });
    assert.equal((await t.park()).ok, true);
    assert.equal((t.records().pjidone123.report || {}).text || null, want);
  }
});

test('anything not certain is refused, and the agent is left running', { timeout: 60000 }, async () => {
  const cases = [
    ['not-claude', { agent: 'codex' }], ['no-conversation', { session: false }], ['no-conversation', { saved: false }], ['unknown-state', { state: null }],
    ['working', { status: 'busy' }], ['busy-children', { status: 'shell' }], ['waiting', { status: 'waiting' }],
    ['draft', {}, (t) => { t.cells = box(row('❯ not sent yet')); }],
    // typed between the first look and the signal
    ['draft', {}, (t) => { let n = 0; t.cells = () => (n++ ? box(row('❯ typed just now')) : box(placeholder)); }],
    // started working between the first look and the signal
    ['working', {}, (t) => { let n = 0; t.cells = () => { if (n++) t.sessionFile(t.child.pid, 'busy'); return box(placeholder); }; }],
  ];
  for (const [code, opts, then] of cases) {
    const t = await rig(opts);
    try {
      if (then) then(t);
      const r = await t.park();
      assert.equal(r.code, code, `${JSON.stringify(opts)} ${JSON.stringify(r)}`);
      await sleep(30);
      assert.equal(t.gone, false, code);
      assert.deepEqual(t.records(), {}, code);
    } finally { t.close(); }
  }
});

test('a tile parks only tiles it opened; the person in the window may park any', { timeout: 30000 }, async (tt) => {
  const t = await rig();
  tt.after(() => t.close());
  assert.equal((await t.call('feature:park.park', { panes: [1] })).results[0].code, 'not-yours');
  assert.equal(t.gone, false);
  assert.equal((await t.park()).ok, true);
  const mine = await rig({ createdBy: 2 });
  tt.after(() => mine.close());
  assert.equal((await mine.call('feature:park.park', { panes: [1] })).results[0].ok, true);
});

test('the person at a plain shell is asked, every time: a no ends nothing, a yes is for that once', { timeout: 30000 }, async (tt) => {
  const shell = { pid: process.pid, start: 1, args: '/x/Electron /x/bin/gridterm.js park 1' }; // the command itself: no agent
  const t = await rig();
  tt.after(() => t.close());
  t.callerFg = shell;
  t.answer = false;
  const no = await t.call('feature:park.park', { panes: [1] });
  assert.equal(no.ok, false);
  assert.match(no.error, /did not allow pane 2 to park pane 1; nothing was done/);
  assert.equal(t.questions.length, 1);
  assert.match(t.questions[0].message, /^Park /);
  assert.equal(t.gone, false);
  assert.deepEqual(t.records(), {});
  assert.match((await t.call('feature:park.park', { panes: [1] })).error, /less than a minute ago/);
  assert.equal(t.questions.length, 1);
  assert.deepEqual(t.writes, []);

  const u = await rig();
  tt.after(() => u.close());
  u.callerFg = shell;
  assert.deepEqual((await u.call('feature:park.finished', {})).panes, [1]); // all windows, no question yet
  assert.equal(u.questions.length, 0);
  assert.equal((await u.call('feature:park.park', { panes: [1] })).results[0].ok, true);
  assert.equal(u.questions.length, 1);
  u.answer = false;
  assert.equal((await u.call('feature:park.wake', { panes: [1] })).ok, false, 'the yes to park was not a yes to wake');
  assert.equal(u.questions.length, 2);
  assert.deepEqual(u.writes, []);
  // and nothing was granted: driving that tile still asks
  assert.equal((await u.call('close', { target: '1' })).ok, false);
  assert.equal(u.questions.length, 3);
});

test('after a restart the tile is still parked, before anything has been journalled', { timeout: 30000 }, async (tt) => {
  const first = await rig();
  tt.after(() => first.close());
  assert.equal((await first.park()).ok, true);
  const second = await rig({ userData: first.data });
  tt.after(() => second.close());
  second.fg = null; // a new shell, at its prompt
  second.panes.get(1).createdBy = 2;
  const res = await second.call('send', { target: '1', text: 'hello' });
  assert.match(res.error, /parked: runcom wake 1/);
  assert.deepEqual(second.writes, []);
});

// ---------- the window ----------
test('a covered tile has the keyboard and its shell gets nothing; the screen tells dim from typed; modes are reset', { timeout: 60000 }, async () => {
  const js = `(async () => { const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
    await sleep(1500); await addTab(2, 'two'); await sleep(1500);
    let api; features.register('deck', (a) => { api = a; });
    const [a, b] = cur.panes;
    const out = {};
    let returns = 0;
    setFocus(a); a.term.focus();
    setWas(a, 'npm run dev');
    const cover = api.tileCover(a.id, { onReturn: () => returns++ });
    out.again = api.tileCover(a.id, {});
    out.has = document.activeElement === cover.el;
    out.was = a.was;
    setWas(a, 'x'); setResume(a, { typed: 'claude' }); out.offered = [a.was, a.resume, runWas(a)];
    const key = (o) => cover.el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...o }));
    key({ repeat: true }); key({ metaKey: true }); key({});
    out.returns = returns;
    setFocus(b); b.term.focus(); setFocus(a); out.back = document.activeElement === cover.el;
    a.term.focus(); out.termFocus = document.activeElement === cover.el;
    // typing, paste, broadcast and the explorer's text: none reaches the covered shell
    a.term.paste('echo PASTED'); a.term.input('echo TYPED');
    sendText('echo SENT');
    setFocus(b); toggleBroadcast(); b.term.input('echo BROADCAST'); toggleBroadcast();
    await sleep(700);
    out.screenA = await api.screen(a.id, 30); out.screenB = await api.screen(b.id, 30);
    setFocus(a);
    cover.remove();
    out.after = document.activeElement === a.term.textarea;
    a.term.input('echo AGAIN'); await sleep(500);
    out.screenAfter = await api.screen(a.id, 30);
    await new Promise((r) => a.term.write('\\r\\n\\x1b[2mdim\\x1b[0m plain\\x1b[?1000h\\x1b[?1049h\\x1b[?25l', r));
    const dimRow = () => control.cells({ id: a.id }).map((r) => [r.text.join(''), r.dim]).find((r) => r[0].startsWith('dim plain'));
    out.before = [a.term.modes.mouseTrackingMode, a.term.buffer.active.type];
    await control.resetModes({ id: a.id });
    out.reset = [a.term.modes.mouseTrackingMode, a.term.buffer.active.type];
    out.dim = (dimRow() || [])[1].slice(0, 9);
    return JSON.stringify(out); })()`;
  const r = await runApp({ profile: 'existing', js, delay: 30000 });
  assert.ok(r.ok, r.error + r.log);
  const v = r.value;
  assert.equal(v.again, null);
  assert.equal(v.has, true);
  assert.equal(v.was, '');
  assert.deepEqual(v.offered, ['', null, null]);
  assert.equal(v.returns, 1);
  assert.equal(v.back, true);
  assert.equal(v.termFocus, true);
  assert.doesNotMatch(v.screenA, /PASTED|TYPED|SENT|BROADCAST/);
  assert.match(v.screenB, /BROADCAST/);
  assert.equal(v.after, true);
  assert.match(v.screenAfter, /echo AGAIN/);
  assert.deepEqual(v.before, ['vt200', 'alternate']);
  assert.deepEqual(v.reset, ['none', 'normal']);
  assert.equal(v.dim, '111000000');
});
