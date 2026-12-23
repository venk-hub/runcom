#!/usr/bin/env node
// Contract tests for the runcom CLI and the control server it talks to: run, send, targets, msg and inbox,
// overlapping operations. Run: node --test scripts/test-contract.js
//
// Isolation: no Electron, no real panes, no real Runcom socket. Every test starts its own control server
// (control.start) on a short socket path inside a fresh /tmp/gtc-* folder, with its own mail folder, and talks to it
// over that socket, or spawns the real CLI (bin/gridterm.js) with an environment built from scratch (temporary HOME,
// GRIDTERM_SOCK pointing at the test socket), so nothing can reach the Runcom this may be running in.
// Panes are stand-ins ("fake PTYs") that record every byte written to them. A defect that is found but not yet fixed is
// marked { todo: '<what>' }: reported, not hidden, and it doesn't fail the run. There are none open now.
'use strict';
require('./temp-clean');
const { test, describe, after } = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const fs = require('fs');
const path = require('path');
const { execFile } = require('child_process');

const ROOT = path.join(__dirname, '..');
const control = require(path.join(ROOT, 'control.js'));
const CLI = path.join(ROOT, 'bin', 'gridterm.js');
const RUN_SH = path.join(ROOT, 'bin', 'run.sh');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ----- isolation -----
const made = [];
function tmpdir() {
  const d = fs.mkdtempSync('/tmp/gtc-'); // short: a Unix socket path must stay under ~104 bytes
  made.push(d);
  return d;
}
// Everything a test opened is closed here too, so a failed assertion (which skips the test's own close) can never
// leave a server or its mail timer running and keep the process alive.
const closers = [];
after(() => {
  for (const c of closers) { try { c(); } catch {} }
  for (const d of made) fs.rmSync(d, { recursive: true, force: true });
});
// Only ever a socket inside a folder this file made.
function safeSock(dir) {
  const s = path.join(dir, `control-${process.pid}.sock`);
  if (!made.includes(dir) || !s.startsWith('/tmp/gtc-')) throw new Error(`refusing socket outside the test folder: ${s}`);
  return s;
}

// ----- a control server with stand-in panes -----
// spec: { id: { process, createdBy, win, tab, name, bracketed } }. win: window id (default 1), tab: tab index (default 1).
// realPeer: use control.js's own peer check (ps + lsof) instead of the test seam; give such panes a real pid.
function harness(spec, { consent, realPeer = false, cookedWait } = {}) {
  const dir = tmpdir();
  const sockPath = safeSock(dir);
  const wcs = new Map();
  const wcOf = (id) => { if (!wcs.has(id)) wcs.set(id, { id, isDestroyed: () => false }); return wcs.get(id); };
  const panes = new Map();
  const creds = {};
  const meta = {};
  const asks = [];
  for (const [k, s] of Object.entries(spec)) {
    const id = Number(k);
    const rec = { p: { process: s.process || 'zsh', pid: 0, written: '', write(d) { this.written += d; } }, wc: wcOf(s.win || 1), lastOut: 0, taps: new Set() };
    // kernel: { readAfter, echo, canonUntil }: the pane's input behaves like a real macOS terminal. In raw mode nothing is ever dropped
    // (however long the text, however late the program reads). While the terminal is in line (cooked) mode, which lasts canonUntil ms
    // (default: never cooked), a line keeps at most 1023 bytes: the rest of it, its Enter included, is thrown away without a word.
    // The program reads nothing until readAfter ms have passed, then everything at once; echo: it writes something each time.
    if (s.kernel) {
      const k = s.kernel; const born = Date.now(); const cooked = () => Date.now() - born < (k.canonUntil || 0); let queue = []; const got = []; let dropped = 0; let line = 0;
      rec.p.write = function (d) {
        this.written += d;
        for (const b of Buffer.from(String(d))) {
          if (cooked()) { if (b === 13) { if (line >= 1023) { dropped++; line = 0; continue; } line = 0; } else if (line >= 1023) { dropped++; continue; } else line++; }
          queue.push(b);
        }
      };
      const t = setInterval(() => { if (Date.now() - born >= (k.readAfter || 0) && queue.length) { got.push(Buffer.from(queue)); queue = []; if (k.echo !== false) rec.lastOut = Date.now(); } }, 5);
      closers.push(() => clearInterval(t));
      rec.p.received = () => Buffer.concat([...got, Buffer.from(queue)]).toString('utf8');
      rec.p.dropped = () => dropped;
      meta[id] = meta[id] || {}; rec.ttyFn = () => ({ canon: cooked(), echo: true });
    }
    if (s.createdBy) rec.createdBy = s.createdBy;
    panes.set(id, rec);
    creds[id] = control.issueCredential(id);
    meta[id] = { ...(meta[id] || {}), tab: s.tab || 1, name: s.name || '', bracketed: !!s.bracketed, tty: s.tty || null };
  }
  const ask = async (wc, op, a) => {
    asks.push({ wc: wc.id, op, a });
    if (op === 'state') return [...panes.keys()].filter((id) => panes.get(id).wc === wc).map((id) => ({ id, tab: `tab${meta[id].tab}`, tabIndex: meta[id].tab, pane: id, name: meta[id].name, jid: `jpane${String(id).padStart(4, '0')}`, project: 'Home' }));
    if (op === 'bracketed') return !!(meta[a.id] && meta[a.id].bracketed);
    if (op === 'read') return { text: meta[a.id] && meta[a.id].screen ? meta[a.id].screen() : '' }; // an agent fixture can show a screen
    if (op === 'tabs' || op === 'projects') return [];
    if (op === 'new') return { ids: [9], names: [''], project: 'Home' };
    return {};
  };
  const questions = [];
  const server = control.start({ notice: control.noticeAccepted,
    sockPath, panes, ask, shellName: 'zsh', cwdOf: async () => dir, mailDir: path.join(dir, 'mail'), savedTabs: { list: () => [] }, home: dir,
    // The fake panes have no processes to look up: every holder of a pane's credential counts as inside it here.
    // (Whether a caller really runs inside its pane is control.js's own check, not part of this contract.)
    ...(realPeer ? {} : { peerCheck: async () => true }),
    ttyMode: async (id) => { const r = panes.get(id); return (r && r.ttyFn && r.ttyFn()) || (meta[id] && meta[id].tty) || null; },
    ...(cookedWait !== undefined ? { cookedWait } : {}),
    consent: async (_wc, q) => { questions.push(q); return consent ? consent(q) : { ok: false, checked: false }; },
  });
  // One request over the socket, the way the CLI sends it.
  const call = (from, op, args, { cred } = {}) => new Promise((resolve) => {
    const c = net.connect(sockPath);
    let data = '';
    c.setEncoding('utf8');
    c.on('connect', () => c.write(JSON.stringify({ op, args, from, cred: cred !== undefined ? cred : creds[from] }) + '\n'));
    c.on('data', (d) => { data += d; });
    c.on('end', () => { try { resolve(JSON.parse(data)); } catch { resolve({ ok: false, error: `bad reply: ${data}` }); } });
    c.on('error', (e) => resolve({ ok: false, error: e.message }));
  });
  let closed = false;
  const close = () => { if (closed) return; closed = true; server.close(); for (const r of panes.values()) if (r.child) r.child.kill(); };
  closers.push(close);
  const h = { dir, sockPath, panes, creds, meta, asks, questions, call, written: (id) => panes.get(id).p.written, close };
  return new Promise((resolve) => { const t = setInterval(() => { if (fs.existsSync(sockPath)) { clearInterval(t); resolve(h); } }, 10); });
}

// The real CLI, as a child process with an environment built from scratch (never this process's GRIDTERM_*).
function cli(argv, { sock, cred = '', pane = '', cwd, home, timeout = 20000 } = {}) {
  const env = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: home || cwd, GRIDTERM_SOCK: sock, LANG: 'en_US.UTF-8' };
  if (cred) env.GRIDTERM_CALLER_ID = cred;
  if (pane) env.GRIDTERM_PANE = String(pane);
  if (!sock || !sock.startsWith('/tmp/gtc-')) throw new Error('refusing to run the CLI against a socket outside the test folder');
  return new Promise((resolve) => {
    const child = execFile(process.execPath, [CLI, ...argv], { cwd, env, timeout, encoding: 'utf8' }, (err, stdout, stderr) => {
      resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr });
    });
    child.stdin.end(); // no input: the CLI's stdin reader sees end of file at once
  });
}

// A fake server that records what the CLI asks for and answers with reply(req).
function fakeServer(reply) {
  const dir = tmpdir();
  const sock = safeSock(dir);
  const reqs = [];
  const srv = net.createServer((c) => {
    let buf = '';
    c.setEncoding('utf8');
    c.on('data', async (d) => {
      buf += d;
      const i = buf.indexOf('\n');
      if (i < 0) return;
      const req = JSON.parse(buf.slice(0, i));
      reqs.push(req);
      c.end(JSON.stringify(await reply(req)) + '\n');
    });
  });
  const close = () => { try { srv.close(); } catch {} };
  closers.push(close);
  return new Promise((resolve) => srv.listen(sock, () => resolve({ dir, sock, reqs, close })));
}

// A pane whose "terminal" really runs what `runcom run` types, in zsh -f, with bin/run.sh as $GT_RUN, and feeds
// the shell's output (markers included) back to the server the way the pty would.
function realShellPane(h, id) {
  const r = h.panes.get(id);
  r.p.write = (d) => {
    r.p.written += d;
    if (!d.endsWith('\r')) return;
    const line = d.replace(/^\x15/, '').replace(/\r$/, '');
    const child = execFile('/bin/zsh', ['-f', '-c', line], { cwd: h.dir, env: { PATH: process.env.PATH, HOME: h.dir, GT_RUN: RUN_SH }, timeout: 15000, encoding: 'utf8' }, () => {});
    r.child = child;
    child.stdout.on('data', (out) => { r.lastOut = Date.now(); r.taps.forEach((tap) => tap(out)); });
  };
}

// ======================================================================================================
describe('run: argv quoting, exit codes, timeout flag', { concurrency: true }, () => {
  const ARGS = ['two words', "it's", '$HOME', '`touch PWNED1`', '$(touch PWNED2)', '', 'héllo ✓', '-n', 'a;b|c>d && e', '*', '--timeout'];

  test('CLI → server → zsh: each argument arrives as exactly that argument; nothing in it runs', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    realShellPane(h, 2);
    const cwd = tmpdir();
    const res = await cli(['run', '2', 'printf', '[%s]\\n', ...ARGS], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd });
    h.close();
    assert.equal(res.code, 0, res.stderr);
    assert.deepEqual(res.stdout.split('\n').filter(Boolean), ARGS.map((a) => `[${a}]`));
    assert.ok(!fs.existsSync(path.join(cwd, 'PWNED1')) && !fs.existsSync(path.join(cwd, 'PWNED2')), 'the CLI ran a payload');
    assert.ok(!fs.existsSync(path.join(h.dir, 'PWNED1')) && !fs.existsSync(path.join(h.dir, 'PWNED2')), 'the shell ran a payload');
  });

  test('one quoted word is a whole command line (pipes and && work), and its exit code is the CLI\'s', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    realShellPane(h, 2);
    const cwd = tmpdir();
    const ok = await cli(['run', '2', 'printf "a\\nb\\nc\\n" | wc -l | tr -d " " && echo done'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd });
    const seven = await cli(['run', '2', 'echo before; exit_with() { return $1; }; exit_with 7'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd });
    h.close();
    assert.equal(ok.code, 0, ok.stderr);
    assert.equal(ok.stdout, '3\ndone\n');
    assert.equal(seven.code, 7);
    assert.equal(seven.stdout, 'before\n');
  });

  test('--timeout before the target is a flag; after the target it is part of the command', { timeout: 15000 }, async () => {
    const fake = await fakeServer(() => ({ ok: true, id: 2, output: '', exitCode: 0 }));
    const cwd = tmpdir();
    const res = await cli(['run', '--timeout', '7', '2', 'ls', '--timeout', '3'], { sock: fake.sock, cwd });
    const dash = await cli(['run', '2', '--', '-n', 'x'], { sock: fake.sock, cwd });
    fake.close();
    assert.equal(res.code, 0);
    assert.deepEqual(fake.reqs[0].args, { target: '2', command: 'ls --timeout 3', timeout: 7 });
    assert.equal(fake.reqs[1].args.command, '-n x');
  });

  test('--timeout is accepted before the pane, right after it, and at the very end (as the help shows); after "--" it is the command\'s own (F5 of the real-agent test)', { timeout: 20000 }, async () => {
    const fake = await fakeServer(() => ({ ok: true, id: 2, output: '', exitCode: 0 }));
    const cwd = tmpdir();
    await cli(['run', '--timeout', '9', '2', 'sleep', '8'], { sock: fake.sock, cwd });
    await cli(['run', '2', '--timeout', '9', 'sleep', '8'], { sock: fake.sock, cwd });
    await cli(['run', '2', 'sleep', '8', '--timeout', '9'], { sock: fake.sock, cwd });
    await cli(['run', '2', '--', 'curl', '--timeout', '3', 'u'], { sock: fake.sock, cwd });
    await cli(['run', '2', 'ls', '--timeout'], { sock: fake.sock, cwd });
    await cli(['run', '2', '--timeout', '5', 'ls', '--timeout', '3'], { sock: fake.sock, cwd });
    fake.close();
    assert.deepEqual(fake.reqs.map((r) => r.args), [
      { target: '2', command: 'sleep 8', timeout: 9 }, { target: '2', command: 'sleep 8', timeout: 9 }, { target: '2', command: 'sleep 8', timeout: 9 },
      { target: '2', command: 'curl --timeout 3 u', timeout: undefined }, { target: '2', command: 'ls --timeout', timeout: undefined },
      { target: '2', command: 'ls --timeout 3', timeout: 5 },
    ].map((a) => JSON.parse(JSON.stringify(a))));
  });

  test('exit code contract: exit N → N, timed out → 124, pane closed → 1, server error → 1', { timeout: 20000 }, async () => {
    const replies = { 3: { exitCode: 3 }, 4: { exitCode: null, timedOut: true }, 5: { exitCode: null, closed: true } };
    const fake = await fakeServer((req) => (req.args.target === '9' ? { ok: false, error: 'no pane 9 (see: runcom list)' } : { ok: true, id: Number(req.args.target), output: 'out', ...replies[req.args.target] }));
    const cwd = tmpdir();
    const [r3, r4, r5, r9] = await Promise.all(['3', '4', '5', '9'].map((t) => cli(['run', t, 'true'], { sock: fake.sock, cwd })));
    fake.close();
    assert.equal(r3.code, 3);
    assert.equal(r4.code, 124);
    assert.match(r4.stderr, /still running after the timeout/);
    assert.equal(r5.code, 1);
    assert.match(r5.stderr, /closed before the command finished/);
    assert.equal(r9.code, 1);
    assert.match(r9.stderr, /no pane 9/);
  });

  test('server: a real timeout reports timedOut, leaves the command running, and removes its output tap', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    realShellPane(h, 2);
    const res = await h.call(1, 'run', { target: '2', command: 'sleep 30', timeout: 1 });
    const taps = h.panes.get(2).taps.size;
    if (h.panes.get(2).child) h.panes.get(2).child.kill();
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(res.timedOut, true);
    assert.equal(res.exitCode, null);
    assert.equal(taps, 0);
  });

  test('server: a multi-line command is refused and nothing is typed', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const res = await h.call(1, 'run', { target: '2', command: 'echo a\nrm -rf b' });
    h.close();
    assert.equal(res.ok, false);
    assert.match(res.error, /single line/);
    assert.equal(h.written(2), '');
  });
});

// ======================================================================================================
// A stand-in agent: a program (not a shell) that reports its state over OSC 7501, takes a bracketed paste, and
// counts what it accepted. statusAt: ms after a submission before it reports "working" (null: never reports).
// questionAt: ms after a submission before it shows a permission question; an Enter then answers it ("yes").
// foldFirstEnter: the first Enter is swallowed (taken as part of the paste), so the text stays in the input box.
function fakeAgent(h, id, { statusAt = 500, questionAt = null, foldFirstEnter = false } = {}) {
  const r = h.panes.get(id);
  r.p.process = 'claude';
  r.proto = { state: 'idle', text: '', at: Date.now() - 60000 }; // it reported "idle" a while ago
  h.meta[id].bracketed = true;
  const ag = { submissions: [], implicitAnswers: 0, strayEnters: 0, input: '', paste: false, mode: 'input', folded: 0 };
  // What the pane shows: the input box with the typed text at the bottom, or the text with a question box under it.
  h.meta[id].screen = () => {
    const tail = (ag.input || ag.lastInput || '').split('\n').filter(Boolean).slice(-2);
    if (ag.mode === 'question') return ['● Working on it', ...tail, 'Allow edit to README.md?', '❯ 1. Yes', '  2. No'].join('\n');
    if (ag.mode === 'input') return ['', '╭' + '─'.repeat(40) + '╮', ...tail.map((l) => '│ > ' + l), '╰' + '─'.repeat(40) + '╯', '  shift+tab to cycle modes'].join('\n');
    return '● Working…';
  };
  r.p.write = (d) => {
    r.p.written += d;
    r.lastOut = Date.now(); // the program echoes what it is given
    let s = d;
    while (s.length) {
      if (s.startsWith('\x1b[200~')) { ag.paste = true; s = s.slice(6); continue; }
      if (s.startsWith('\x1b[201~')) { ag.paste = false; s = s.slice(6); continue; }
      const ch = s[0];
      s = s.slice(1);
      if (ch === '\x15') { ag.input = ''; continue; }
      if (ch === '\r' && !ag.paste) {
        if (ag.mode === 'question') { ag.implicitAnswers++; ag.mode = 'answered'; continue; }
        if (ag.mode === 'input' && ag.input.trim() && foldFirstEnter && !ag.folded) { ag.folded++; continue; }
        if (ag.mode === 'input' && ag.input.trim()) {
          ag.submissions.push(ag.input);
          ag.lastInput = ag.input;
          ag.input = '';
          ag.mode = 'thinking';
          if (questionAt != null) setTimeout(() => { if (ag.mode === 'thinking') { ag.mode = 'question'; r.lastOut = Date.now(); } }, questionAt);
          if (statusAt != null) setTimeout(() => { r.proto = { state: ag.mode === 'question' ? 'blocked' : 'working', text: '', at: Date.now() }; }, statusAt);
          continue;
        }
        ag.strayEnters++;
        continue;
      }
      if (ag.mode === 'input') ag.input += ch === '\r' ? '\n' : ch;
    }
  };
  return ag;
}
const BRIEF = Array.from({ length: 40 }, (_, i) => `Line ${i + 1} of the brief: fix the failing test in src/cart.js; don't touch the tests.`).join('\n');

describe('long multiline send: accepted once, never answers a question by itself', { concurrency: true }, () => {
  test('a long multiline brief is one bracketed paste, submitted exactly once; the result is "working"', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: 600 });
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(res.results[2], 'working');
    assert.equal(ag.submissions.length, 1);
    assert.equal(ag.submissions[0], BRIEF, 'the brief arrived changed');
    assert.equal(ag.strayEnters, 0);
    assert.equal((h.written(2).match(/\x1b\[200~/g) || []).length, 1, 'one paste');
  });

  test('status 4 s late, no question: still one task, and the late status is reported', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: 4000 });
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(ag.submissions.length, 1);
    assert.equal(ag.implicitAnswers, 0);
    assert.equal(res.results[2], 'working');
  });

  test('a program that never reports: one task, and the CLI is told it is uncertain ("unconfirmed")', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: null });
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(ag.submissions.length, 1);
    assert.equal(res.results[2], 'unconfirmed');
  });

  test('status 4 s late, permission question at 2.5 s: no Enter may answer it', {
    timeout: 20000,
  }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: 4000, questionAt: 2500 });
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(ag.submissions.length, 1);
    assert.equal(ag.implicitAnswers, 0, 'the send answered the permission question');
  });
});

// ======================================================================================================
describe('every target is checked before anything is typed', { concurrency: true }, () => {
  test('--expect mismatch on one of two panes: nothing is typed in either', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'claude' }, 3: { createdBy: 1, process: 'zsh' } });
    const res = await h.call(1, 'send', { target: '2,3', text: 'go', expect: 'claude' });
    h.close();
    assert.equal(res.ok, false);
    assert.match(res.error, /pane 3 is running "zsh", not "claude"/);
    assert.equal(h.written(2) + h.written(3), '');
  });

  test('a missing id or unknown name among the targets: nothing is typed anywhere', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 }, 3: { createdBy: 1, name: 'api' } });
    const a = await h.call(1, 'send', { target: '2,99', text: 'go' });
    const b = await h.call(1, 'send', { target: 'api,nosuch,2', text: 'go' });
    const c = await h.call(1, 'key', { target: '2,3', keys: ['enter', 'ctrl-?'] });
    h.close();
    assert.equal(a.ok, false);
    assert.match(a.error, /no pane 99/);
    assert.equal(b.ok, false);
    assert.match(b.error, /no pane is named "nosuch"/);
    assert.equal(c.ok, false);
    assert.equal(h.written(2) + h.written(3), '');
  });

  test('refused permission for one target: the target the caller owns gets nothing either', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 }, 3: {} }, { consent: () => ({ ok: false, checked: false }) });
    const res = await h.call(1, 'send', { target: '2,3', text: 'go' });
    h.close();
    assert.equal(res.ok, false);
    assert.equal(h.questions.length, 1);
    assert.equal(h.written(2) + h.written(3), '');
  });

  test('a pane that changes program while the person decides is checked again: nothing typed', { timeout: 10000 }, async () => {
    let h;
    h = await harness({ 1: {}, 2: { process: 'claude' } }, { consent: async () => { h.panes.get(2).p.process = 'zsh'; await sleep(50); return { ok: true, checked: false }; } });
    const res = await h.call(1, 'send', { target: '2', text: 'go', expect: 'claude' });
    h.close();
    assert.equal(res.ok, false);
    assert.match(res.error, /not "claude"/);
    assert.equal(h.written(2), '');
  });

  test('"others" means the caller\'s own tab in its own window only', { timeout: 15000 }, async () => {
    const h = await harness({
      1: {}, 2: { createdBy: 1 }, 3: { createdBy: 1 }, // window 1, tab 1
      4: { createdBy: 1, tab: 2 }, // window 1, tab 2
      5: { createdBy: 1, win: 2 }, // window 2, tab 1
    });
    const res = await h.call(1, 'send', { target: 'others', text: 'hi' });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.deepEqual(res.sent.sort(), [2, 3]);
    assert.equal(h.written(4) + h.written(5), '');
  });

  test('a name used in two windows is ambiguous and is refused', {
    timeout: 15000,
  }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, name: 'api' }, 3: { createdBy: 1, name: 'api', win: 2 } });
    const res = await h.call(1, 'send', { target: 'api', text: 'go' });
    h.close();
    assert.equal(res.ok, false);
    assert.equal(h.written(2) + h.written(3), '');
  });
});

// ======================================================================================================
describe('msg and inbox: delivery, peek vs drain, count, timeout', { concurrency: true }, () => {
  const MSGS = ['first: plain', 'second: ünïcödé ✓ and "quotes" and \'apostrophes\'', `third: multi\nline\n${'x'.repeat(100000)}`];

  test('three messages reach only their recipient, intact and in order; peek keeps them, drain empties', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {}, 2: {}, 3: {} });
    for (const m of MSGS) assert.equal((await h.call(2, 'msg', { target: '1', text: m })).ok, true);
    const p1 = await h.call(1, 'inbox', { peek: true });
    const p2 = await h.call(1, 'inbox', { peek: true });
    const d1 = await h.call(1, 'inbox', {});
    const d2 = await h.call(1, 'inbox', {});
    const other = await h.call(3, 'inbox', {});
    h.close();
    for (const r of [p1, p2, d1]) {
      assert.deepEqual(r.messages.map((m) => m.text), MSGS);
      assert.ok(r.messages.every((m) => m.from === 2 && m.verified === true));
    }
    assert.equal(d2.messages.length, 0);
    assert.equal(other.messages.length, 0);
  });

  test('two readers draining at once: every message once, no duplicates, none lost', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {}, 2: {} });
    for (const m of MSGS) await h.call(2, 'msg', { target: '1', text: m });
    const [a, b] = await Promise.all([h.call(1, 'inbox', {}), h.call(1, 'inbox', {})]);
    h.close();
    const got = [...a.messages, ...b.messages].map((m) => m.text);
    assert.deepEqual(got.sort(), [...MSGS].sort());
  });

  test('--count waits until that many have arrived; --timeout returns what came and says so', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {}, 2: {} });
    const waiting = h.call(1, 'inbox', { wait: true, count: 2, timeout: 10 });
    await sleep(400);
    await h.call(2, 'msg', { target: '1', text: 'one' });
    await sleep(400);
    await h.call(2, 'msg', { target: '1', text: 'two' });
    const w = await waiting;
    const t0 = Date.now();
    const t = await h.call(1, 'inbox', { wait: true, count: 1, timeout: 1 });
    const took = Date.now() - t0;
    h.close();
    assert.deepEqual(w.messages.map((m) => m.text), ['one', 'two']);
    assert.equal(w.timedOut, false);
    assert.equal(t.timedOut, true);
    assert.equal(t.messages.length, 0);
    assert.ok(took >= 900 && took < 3000, `timeout took ${took} ms`);
  });

  test('CLI: msg, inbox --peek, inbox, and inbox --count timing out exits 2', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: {} });
    const cwd = tmpdir();
    const as = (id) => ({ sock: h.sockPath, cred: h.creds[id], pane: id, cwd });
    const sent = await cli(['msg', '1', 'it\'s $HOME and `x`'], as(2));
    const peek = await cli(['inbox', '--peek'], as(1));
    const drain = await cli(['inbox'], as(1));
    const empty = await cli(['inbox'], as(1));
    const late = await cli(['inbox', '--count', '1', '--timeout', '1'], as(1));
    h.close();
    assert.equal(sent.code, 0, sent.stderr);
    assert.match(sent.stdout, /message left for pane 1/);
    assert.equal(peek.stdout, '--- from pane 2 (verified) ---\nit\'s $HOME and `x`\n');
    assert.equal(drain.stdout, peek.stdout);
    assert.equal(empty.stdout, 'no messages\n');
    assert.equal(late.code, 2);
    assert.match(late.stderr, /only 0 message\(s\) arrived before the timeout/);
  });

  test('"driver" means whoever last gave this pane instructions; a sender without a credential is marked unverified', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 }, 3: {} });
    await h.call(1, 'send', { target: '2', text: 'do it', enter: false });
    const toDriver = await h.call(2, 'msg', { target: 'driver', text: 'done' });
    const noDriver = await h.call(3, 'msg', { target: 'driver', text: 'hello?' });
    const anon = await h.call(0, 'msg', { target: '1', text: 'from outside', from: 3 }, { cred: '' });
    const box = await h.call(1, 'inbox', {});
    h.close();
    assert.equal(toDriver.ok, true, toDriver.error);
    assert.equal(toDriver.to, 1);
    assert.equal(noDriver.ok, false);
    assert.deepEqual(box.messages.map((m) => [m.text, m.from, m.verified]), [['done', 2, true], ['from outside', 3, false]]);
  });

  test('a message left as a file in this server\'s own drop folder is delivered once, and always UNVERIFIED (a file can\'t show who wrote it)', { timeout: 10000 }, async () => {
    const h = await harness({ 1: {}, 2: {} });
    const drop = path.join(h.dir, 'mail', String(process.pid));
    fs.writeFileSync(path.join(drop, 'm1.json'), JSON.stringify({ to: '1', from: 2, text: 'by file', cred: h.creds[2] }), { mode: 0o600 });
    let box = { messages: [] };
    for (let i = 0; i < 30 && !box.messages.length; i++) { await sleep(100); box = await h.call(1, 'inbox', { peek: true }); }
    await sleep(800); // another collection round must not deliver it again
    const again = await h.call(1, 'inbox', {});
    h.close();
    // The credential still names the sender's pane, but the message is never verified (by design).
    assert.deepEqual(again.messages.map((m) => [m.text, m.from, m.verified]), [['by file', 2, false]]);
    assert.equal(fs.existsSync(path.join(drop, 'm1.json')), false);
  });
});

// ======================================================================================================
describe('overlapping operations on one pane', { concurrency: true }, () => {
  test('a pane closing during run: the run ends ("closed") and its tap is removed', { timeout: 10000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const r = h.panes.get(2);
    const running = h.call(1, 'run', { target: '2', command: 'sleep 30', timeout: 20 });
    await sleep(300);
    const tapsDuring = r.taps.size;
    h.panes.delete(2);
    const res = await running;
    h.close();
    assert.equal(tapsDuring, 1);
    assert.equal(res.closed, true);
    assert.equal(r.taps.size, 0);
  });

  test('two runs on the same idle pane: the second is refused or waits; they never interleave', {
    timeout: 10000,
  }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const first = h.call(1, 'run', { target: '2', command: 'sleep 2', timeout: 1 });
    await sleep(200);
    const writesBefore = h.written(2).split('\r').length;
    const second = await h.call(1, 'run', { target: '2', command: 'echo second', timeout: 1 });
    const writesAfter = h.written(2).split('\r').length;
    await first;
    h.close();
    assert.ok(!second.ok || writesAfter === writesBefore, 'the second run typed into a pane that was still running the first');
  });
});

// ======================================================================================================
describe('the socket survives bad requests', () => {
  test('fragmented JSON, malformed line, unknown op, missing credential, early disconnect: each answered or dropped, server keeps serving', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {} });
    const raw = (chunks, { waitEnd = true } = {}) => new Promise((resolve) => {
      const c = net.connect(h.sockPath);
      let data = '';
      c.setEncoding('utf8');
      c.on('data', (d) => { data += d; });
      c.on('end', () => resolve(data));
      c.on('error', () => resolve(data));
      c.on('connect', async () => {
        for (const ch of chunks) { c.write(ch); await sleep(5); }
        if (!waitEnd) { c.destroy(); resolve(null); }
      });
    });
    const req = JSON.stringify({ op: 'list', args: {}, cred: h.creds[1] }) + '\n';
    const frag = JSON.parse(await raw(req.split(''))); // one byte at a time
    const bad = JSON.parse(await raw(['{"op": "list", \n']));
    const unknown = JSON.parse(await raw([JSON.stringify({ op: 'format-disk', cred: h.creds[1] }) + '\n']));
    const nocred = JSON.parse(await raw([JSON.stringify({ op: 'list', args: {} }) + '\n']));
    await raw(['{"op":"list"'], { waitEnd: false }); // no newline, then gone
    await raw([JSON.stringify({ op: 'inbox', args: { wait: true, timeout: 30 }, cred: h.creds[1] }) + '\n'], { waitEnd: false }); // gone mid-wait
    const still = await h.call(1, 'list', {});
    h.close();
    assert.equal(frag.ok, true);
    assert.equal(bad.ok, false);
    assert.equal(unknown.ok, false);
    assert.match(unknown.error, /unknown command "format-disk"/);
    assert.equal(nocred.ok, false);
    assert.equal(still.ok, true);
    assert.equal(still.panes.length, 1);
  });
});

// ======================================================================================================
// a pane's credential counts only from inside that pane's process tree. These use the
// real check (ps + lsof, no peerCheck seam) with real processes: the "shell" of pane 1 is a real zsh.
describe('Peer check · a credential works only inside its own pane', { concurrency: true }, () => {
  // Starts a real zsh as pane `id`'s shell, running the CLI as its child with that pane's credential.
  function cliInPane(h, id, argv) {
    const env = { PATH: process.env.PATH, HOME: h.dir, GRIDTERM_SOCK: h.sockPath, GRIDTERM_CALLER_ID: h.creds[id], GRIDTERM_PANE: String(id), NODE: process.execPath, CLI };
    const args = argv.map((a) => `'${a.replace(/'/g, `'\\''`)}'`).join(' ');
    return new Promise((resolve) => {
      // `; true` keeps zsh as the parent (no exec of the last command), so the CLI is a child of the pane's shell.
      const child = execFile('/bin/zsh', ['-f', '-c', `"$NODE" "$CLI" ${args}; s=$?; true; exit $s`], { cwd: h.dir, env, timeout: 15000, encoding: 'utf8' },
        (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr }));
      h.panes.get(id).p.pid = child.pid; // this zsh is pane `id`'s shell
    });
  }

  test('inside the pane\'s process tree: accepted, and it acts', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } }, { realPeer: true });
    const res = await cliInPane(h, 1, ['send', '2', '--no-enter', 'hello from pane 1']);
    h.close();
    assert.equal(res.code, 0, res.stderr);
    assert.equal(h.written(2), '\x15hello from pane 1'); // pane 2 is at a shell prompt: the half-typed line is cleared first (Ctrl-U)
  });

  test('the same credential from a process outside the pane: refused, and nothing is done', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } }, { realPeer: true });
    const shell = execFile('/bin/sleep', ['20']); // pane 1's shell: a real process the CLI below is NOT started from
    h.panes.get(1).p.pid = shell.pid;
    const cwd = tmpdir();
    const send = await cli(['send', '2', '--no-enter', 'stolen'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd });
    const read = await cli(['read', '2'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd });
    const msg = await cli(['msg', '2', 'from outside with a copied credential'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd });
    const box = await h.call(2, 'inbox', {}, {}); // pane 2 reads its own inbox through the seam-free server: see below
    shell.kill();
    h.close();
    assert.notEqual(send.code, 0);
    assert.match(send.stderr, /not running inside pane 1/);
    assert.notEqual(read.code, 0);
    assert.match(read.stderr, /not running inside pane 1/);
    assert.equal(h.written(2), '', 'a refused credential typed into a pane');
    // A message still goes through (anyone may leave one), but never as pane 1.
    assert.equal(msg.code, 0, msg.stderr);
    assert.ok(!box.ok || box.messages.every((m) => m.verified === false), JSON.stringify(box));
  });

  test('a message left through the /tmp file route is UNVERIFIED even with a valid credential', { timeout: 10000 }, async () => {
    const h = await harness({ 1: {}, 2: {} }, { realPeer: true });
    const drop = path.join(h.dir, 'mail', String(process.pid));
    fs.writeFileSync(path.join(drop, 'codex.json'), JSON.stringify({ to: '1', from: 2, text: 'report from a sandbox', cred: h.creds[2] }), { mode: 0o600 });
    // Pane 1's inbox, read from inside pane 1's process tree (real peer check).
    let res = { stdout: '' };
    for (let i = 0; i < 20 && !/report from a sandbox/.test(res.stdout); i++) { await sleep(200); res = await cliInPane(h, 1, ['inbox', '--peek']); }
    h.close();
    assert.equal(res.stdout, '--- from pane 2 (UNVERIFIED: left as a file, so Runcom cannot tell which program wrote it; no task token matches) ---\nreport from a sandbox\n');
  });
});

// ======================================================================================================
// Reply tokens: `runcom send` puts a fresh token where the brief says {token}. A worker that can't prove its pane
// (a sandboxed Codex leaving a file) passes it back; its report then shows "unverified sender, task token matches".
describe('Reply tokens · a report that carries the task token', { concurrency: true }, () => {
  const TOKEN_BRIEF = 'Fix the test. When you finish, run: runcom msg {driver} --from {pane} --token {token} "<result>"';
  // The driver (pane 1) briefs worker 2; the token is read from what the worker was actually typed.
  async function briefed() {
    const h = await harness({ 1: {}, 2: { createdBy: 1 }, 3: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: 300 });
    const sent = await h.call(1, 'send', { target: '2', text: TOKEN_BRIEF });
    assert.equal(sent.ok, true, sent.error);
    const token = (ag.submissions[0].match(/--token ([0-9a-f]{32})/) || [])[1];
    assert.ok(token, `the brief carried no token: ${ag.submissions[0]}`);
    assert.match(ag.submissions[0], /runcom msg 1 --from 2 --token /, '{driver} and {pane} are replaced too');
    return { h, token };
  }
  const drop = (h, m) => fs.writeFileSync(path.join(h.dir, 'mail', String(process.pid), `${Date.now()}-${Math.random()}.json`), JSON.stringify(m), { mode: 0o600 });
  async function readInbox(h, wanted) {
    let res = { stdout: '' };
    for (let i = 0; i < 25 && !res.stdout.includes(wanted); i++) { await sleep(200); res = await cli(['inbox', '--peek'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir }); }
    return res.stdout;
  }

  test('file-route report with the matching token: "unverified sender, task token matches"', { timeout: 20000 }, async () => {
    const { h, token } = await briefed();
    drop(h, { to: '1', from: 2, text: 'fixed cart.js, 5 passed', token });
    const out = await readInbox(h, 'fixed cart.js');
    h.close();
    assert.equal(out, '--- from pane 2 (unverified sender, task token matches) ---\nfixed cart.js, 5 passed\n');
  });

  test('file-route report with a wrong token: plain UNVERIFIED (left as a file), no match', { timeout: 20000 }, async () => {
    const { h } = await briefed();
    drop(h, { to: '1', from: 2, text: 'forged result', token: 'f'.repeat(32) });
    const out = await readInbox(h, 'forged result');
    h.close();
    assert.equal(out, '--- from pane 2 (UNVERIFIED: left as a file, so Runcom cannot tell which program wrote it; no task token matches) ---\nforged result\n');
  });

  test('a token works only for that worker and that driver, and a new send cancels it', { timeout: 40000 }, async () => {
    const { h, token } = await briefed();
    // 1. Used by the wrong worker, or for the wrong driver, while the token is still alive: no match.
    drop(h, { to: '1', from: 3, text: 'wrong worker', token }); // pane 3 shows pane 2's token
    drop(h, { to: '3', from: 2, text: 'wrong driver', token }); // addressed to a pane that never briefed pane 2
    const first = await h.call(1, 'inbox', { wait: true, count: 1, timeout: 8 });
    const other = await h.call(3, 'inbox', { wait: true, count: 1, timeout: 8 });
    // 2. The right sender and driver still match (the wrong uses did not spend or cancel the token).
    drop(h, { to: '1', from: 2, text: 'right one', token });
    const right = await h.call(1, 'inbox', { wait: true, count: 1, timeout: 8 });
    // 3. A later send to the same worker cancels it.
    const again = await h.call(1, 'send', { target: '2', text: 'another task, no token', enter: false });
    drop(h, { to: '1', from: 2, text: 'old task report', token });
    const old = await h.call(1, 'inbox', { wait: true, count: 1, timeout: 8 });
    h.close();
    assert.equal(again.ok, true, again.error);
    assert.deepEqual(first.messages.map((m) => [m.text, m.task]), [['wrong worker', false]]);
    assert.deepEqual(other.messages.map((m) => [m.text, m.task]), [['wrong driver', false]]);
    assert.deepEqual(right.messages.map((m) => [m.text, m.task]), [['right one', true]]);
    assert.deepEqual(old.messages.map((m) => [m.text, m.task]), [['old task report', false]]);
  });

  test('a token is not a credential: it opens nothing but leaving a message', { timeout: 20000 }, async () => {
    const { h, token } = await briefed();
    const noCred = (op, args) => h.call(0, op, { ...args, token }, { cred: '' });
    const send = await noCred('send', { target: '2', text: 'typed by a token holder' });
    const read = await noCred('read', { target: '2' });
    const run = await noCred('run', { target: '3', command: 'true' });
    h.close();
    for (const r of [send, read, run]) assert.equal(r.ok, false);
    assert.doesNotMatch(h.written(2), /typed by a token holder/);
  });
});

// ======================================================================================================
// The second Enter after a paste (security fix): pressed only when the typed text still sits in the input
// box at the bottom of the screen; never when a question has appeared. Uses a fixture that can show a screen.
describe('Second Enter · screen position decides', { concurrency: true }, () => {
  test('Enter folded into the paste, text still in the input box: the second Enter submits it, once', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: 300, foldFirstEnter: true });
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(ag.folded, 1, 'the fixture did not fold the first Enter');
    assert.equal(ag.submissions.length, 1);
    assert.equal(ag.submissions[0], BRIEF);
    assert.equal(ag.implicitAnswers, 0);
    assert.equal(res.results[2], 'working');
  });

  test('a question box under the text: no second Enter, and the result is "unconfirmed"', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: null, questionAt: 1500 });
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(ag.submissions.length, 1);
    assert.equal(ag.implicitAnswers, 0, 'the send answered the permission question');
    assert.equal(res.results[2], 'unconfirmed');
  });

  test('a screen that cannot be read: no second Enter (when in doubt, do not press)', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: 400, foldFirstEnter: true });
    h.meta[2].screen = () => ''; // nothing readable
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(ag.submissions.length, 0, 'an Enter was pressed on a screen nobody could read');
    assert.equal(res.results[2], 'unconfirmed');
  });
});

// ======================================================================================================
// The journal commands (journal.js, control.js): `runcom journal` and `runcom resume`, and what help and brief say.
describe('Journal · runcom journal / resume, help and brief', { concurrency: true }, () => {
  test('help lists both commands; brief tells a restarted driver to run runcom journal first, and what does not survive', async () => {
    const h = await harness({ 1: {} });
    const help = await cli(['help'], { sock: h.sockPath, cwd: h.dir });
    const brief = await cli(['brief'], { sock: h.sockPath, cwd: h.dir });
    h.close();
    assert.match(help.stdout, /runcom journal \[--json\] \[<panes>\]/);
    assert.match(help.stdout, /runcom resume \[<panes>\]/);
    assert.match(help.stdout, /WITHOUT pressing Enter/);
    assert.match(brief.stdout, /run\s+runcom journal\s+FIRST/);
    assert.match(brief.stdout, /Pane numbers survive a restart/);
    assert.match(brief.stdout, /does NOT survive/);
    assert.match(brief.stdout, /never holds terminal output or conversation text/);
  });

  test('journal: a pane sees its own entry, as text and as JSON, without being asked', async () => {
    const h = await harness({ 1: {} });
    const txt = await cli(['journal', '1'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    const json = await cli(['journal', '--json', '1'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    const q = h.questions.length;
    h.close();
    assert.equal(txt.code, 0, txt.stderr);
    assert.match(txt.stdout, /^journal written /);
    assert.match(txt.stdout, /#1 /);
    const j = JSON.parse(json.stdout);
    assert.equal(j.panes.length, 1);
    assert.equal(j.panes[0].id, 1);
    assert.equal(j.panes[0].jid, 'jpane0001');
    assert.ok(j.panes[0].state && j.panes[0].state.kind, 'the state is recorded');
    assert.equal(q, 0, 'a pane reading its own journal entry asked the person something');
  });

  test('journal: another pane needs the "read" permission; refused, it says so and returns nothing', async () => {
    const h = await harness({ 1: {}, 2: {} }, { consent: () => ({ ok: false, checked: false }) });
    const res = await cli(['journal', '2'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    const q = h.questions.map((x) => x.message);
    h.close();
    assert.notEqual(res.code, 0);
    assert.match(res.stderr, /did not allow pane 1 to read the journal of pane 2/);
    assert.equal(res.stdout, '');
    assert.equal(q.length, 1);
  });

  test('journal: with permission, all panes come back in order', async () => {
    const h = await harness({ 1: {}, 2: {}, 3: {} }, { consent: () => ({ ok: true, checked: false }) });
    const res = await cli(['journal', '--json'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    h.close();
    assert.equal(res.code, 0, res.stderr);
    assert.deepEqual(JSON.parse(res.stdout).panes.map((p) => p.id), [1, 2, 3]);
  });

  test('journal and resume: a caller that cannot prove its pane is refused (only msg is open)', async () => {
    const h = await harness({ 1: {} });
    const j = await h.call(0, 'journal', {}, { cred: '' });
    const r = await h.call(0, 'resume', {}, { cred: '' });
    h.close();
    assert.equal(j.ok, false);
    assert.equal(r.ok, false);
  });

  test('resume: with nothing to resume it says so, and it is asked about only when there is a target', async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const res = await cli(['resume'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    const named = await cli(['resume', '2'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    h.close();
    assert.equal(res.code, 0, res.stderr);
    assert.match(res.stdout, /nothing to resume/);
    assert.equal(named.code, 0, named.stderr);
    assert.match(named.stdout, /nothing to resume|not typed/);
  });
});

describe('Projects · what a pane creates belongs to the pane\'s own project', { concurrency: true }, () => {
  test('runcom new --tab / open-tab reach the window with the asking pane and NO project (the window then uses that pane\'s)', async () => {
    const h = await harness({ 1: {} });
    const newReq = () => h.asks.filter((x) => x.op === 'new').pop();
    let r = await cli(['new', '--tab', 'release-notes', '--count', '7'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(newReq().a.from, 1, 'the window is told which pane asked');
    assert.equal(newReq().a.tab, 'release-notes');
    assert.equal(newReq().a.count, 7);
    assert.ok(!newReq().a.project && !newReq().a.projectRoot, 'no project is sent unless --project was given');
    r = await cli(['new', '--name', 'w'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    assert.ok(newReq().a.from === 1 && !newReq().a.project);
    h.close();
  });
  test('--project <name> for a project that does not exist yet is sent as given and asks the person nothing', async () => {
    const asked = [];
    const h = await harness({ 1: {} }, { consent: (q) => { asked.push(q); return { ok: false, checked: false }; } });
    const base = h.asks.length;
    // the harness window knows no projects, so the name is a new project: nothing to ask
    const r = await cli(['new', '--tab', 'x', '--project', 'elsewhere'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    assert.equal(r.code, 0, r.stderr);
    assert.equal(h.asks.filter((x) => x.op === 'new').pop().a.project, 'elsewhere');
    assert.equal(asked.length, 0);
    assert.ok(h.asks.length > base);
    h.close();
  });
});

describe('Init · runcom init <pane> briefs a running agent with the working agreement', { concurrency: true }, () => {
  test('the line typed into the agent names the agreement and points at the brief section; the person is asked once', async () => {
    const asked = [];
    const h = await harness({ 1: {}, 2: { process: 'claude' } }, { consent: (q) => { asked.push(q); return { ok: true, checked: false }; } });
    const r = await cli(['init', '2'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    assert.equal(asked.length, 1, r.stderr);
    const typed = h.written(2);
    assert.match(typed, /How to organise a multi-agent job/);
    assert.match(typed, /report line/);
    assert.match(typed, /did not write the code review/);
    assert.match(typed, /own project/);
    h.close();
  });
});

// ======================================================================================================
// Codex as a worker. The screens are copies of what the real Codex 0.179.0 showed; the fixture is the same stand-in agent as above.
const CODEX_FOOTER = '  GPT-6.3-Astra low · /work/t1\n  ← for agents · ? for shortcuts';
const CODEX_TRUST = ['  Folder access', '  /work/t1', '', '  Trust this folder? Codex can read, edit, and run files here, subject to your', '  permission settings.', '', '› 1. Trust and continue', '  2. Back to Agent Command Center', '', '  enter continue · esc back · ⌃c quit'].join('\n');
const CODEX_APPROVAL = ['  Would you like to run the following command?', '', '  $ mkdir -p /Users/x/probe', '', '› 1. Yes, proceed (y)', '  2. Yes, and don\'t ask again for commands that start with `mkdir` (p)', '  3. No, and tell Codex what to do differently (esc)', '', '  Press enter to confirm or esc to cancel'].join('\n');

describe('Codex · a brief is never typed at a question, a "!" is never a task', { concurrency: true }, () => {
  test('agent blocked on an approval: a multi-line brief is refused with the next move, and nothing is typed', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: 300 });
    h.panes.get(2).p.process = 'codex';
    h.panes.get(2).proto = { state: 'blocked', text: 'permission', at: Date.now() };
    h.meta[2].screen = () => CODEX_APPROVAL;
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    const written = h.written(2);
    h.close();
    assert.equal(res.ok, false);
    assert.match(res.error, /waiting for an answer to a question, not for a task/);
    assert.match(res.error, /runcom key 2 y/);
    assert.match(res.error, /Nothing was typed/);
    assert.equal(written, '', 'something was typed into the question');
    assert.equal(ag.submissions.length, 0);
    assert.equal(ag.strayEnters, 0);
  });

  test('a one-word answer ("y") is not a brief: it goes through; --answer lets a long text through on purpose', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    fakeAgent(h, 2, { statusAt: 300 });
    h.panes.get(2).p.process = 'codex';
    h.panes.get(2).proto = { state: 'blocked', text: 'permission', at: Date.now() };
    h.meta[2].screen = () => CODEX_APPROVAL;
    const y = await h.call(1, 'send', { target: '2', text: 'y', enter: false });
    const forced = await h.call(1, 'send', { target: '2', text: 'No, do it in /tmp instead\nand tell me', enter: false, answer: true });
    h.close();
    assert.equal(y.ok, true, y.error);
    assert.equal(forced.ok, true, forced.error);
  });

  test('no state reported yet and the start-up trust question on the screen: refused (the Enter would trust the folder)', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    fakeAgent(h, 2, { statusAt: null });
    h.panes.get(2).p.process = 'codex';
    h.panes.get(2).proto = undefined;
    h.meta[2].screen = () => CODEX_TRUST;
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    const written = h.written(2);
    h.close();
    assert.equal(res.ok, false);
    assert.match(res.error, /whether it may read, edit and run files in this folder/);
    assert.equal(written, '');
  });

  test('a brief that starts with "!" is refused for a known agent, passes with --raw, and is no business of a plain shell', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 }, 3: { createdBy: 1 } });
    fakeAgent(h, 2, { statusAt: 300 });
    h.panes.get(2).p.process = 'codex';
    const no = await h.call(1, 'send', { target: '2', text: '!important: create f.txt\nthen report', enter: false });
    const writtenNo = h.written(2);
    const raw = await h.call(1, 'send', { target: '2', text: '!echo hi', enter: false, raw: true });
    const shell = await h.call(1, 'send', { target: '3', text: '!!', enter: false });
    h.close();
    assert.equal(no.ok, false);
    assert.match(no.error, /starts with "!"/);
    assert.equal(writtenNo, '');
    assert.equal(raw.ok, true, raw.error);
    assert.equal(shell.ok, true, shell.error);
  });
});

describe('Codex · what send reports', { concurrency: true }, () => {
  test('a startup "idle" report is not a reaction: the Enter that was swallowed is pressed again (Codex footer has "?")', { timeout: 25000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = fakeAgent(h, 2, { statusAt: 400, foldFirstEnter: true });
    h.panes.get(2).p.process = 'codex';
    const r = h.panes.get(2);
    const base = h.meta[2].screen;
    h.meta[2].screen = () => `${base()}\n${CODEX_FOOTER}`;
    const write = r.p.write;
    let idled = false;
    r.p.write = (d) => { write(d); if (d === '\r' && !idled) { idled = true; setTimeout(() => { r.proto = { state: 'idle', text: '', at: Date.now() }; }, 150); } }; // "ready" arrives just after the Enter
    const res = await h.call(1, 'send', { target: '2', text: BRIEF });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(ag.submissions.length, 1, 'the brief was never submitted');
    assert.equal(res.results[2], 'working', 'send must not call "idle" a reaction');
  });

  test('a known agent that has reported nothing in this pane: the result is "unreported", not "typed"', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    fakeAgent(h, 2, { statusAt: null });
    h.panes.get(2).p.process = 'codex';
    h.panes.get(2).proto = undefined;
    h.meta[2].screen = () => `\n${CODEX_FOOTER}`;
    const res = await h.call(1, 'send', { target: '2', text: 'Task: one line' });
    const cliRes = await cli(['send', '2', '--no-enter', 'x'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(res.results[2], 'unreported');
    assert.equal(cliRes.code, 0, cliRes.stderr);
  });

  test('CLI: "unreported" exits 5 and says why; a refusal prints the server\'s sentence', { timeout: 15000 }, async () => {
    const fake = await fakeServer((req) => (req.args.text === 'x' ? { ok: true, sent: [2], results: { 2: 'unreported' } } : { ok: false, error: 'pane 2 (Codex) is waiting for an answer to a question, not for a task: …' }));
    const cwd = tmpdir();
    const a = await cli(['send', '2', 'x'], { sock: fake.sock, cwd });
    const b = await cli(['send', '2', 'y'], { sock: fake.sock, cwd });
    fake.close();
    assert.equal(a.code, 5);
    assert.match(a.stdout, /has not reported any state in this pane/);
    assert.equal(b.code, 1);
    assert.match(b.stderr, /waiting for an answer/);
  });
});

describe('Codex · wait says what a blocked pane asks', { concurrency: true }, () => {
  test('blocked on a known prompt: wait carries the prompt, its answers and the last lines of the screen (own pane, no new permission)', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    fakeAgent(h, 2, { statusAt: null });
    h.panes.get(2).p.process = 'codex';
    h.panes.get(2).proto = { state: 'blocked', text: 'permission', at: Date.now() };
    h.meta[2].screen = () => CODEX_APPROVAL;
    const cliRes = await cli(['wait', '2', '--timeout', '5'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    h.close();
    assert.equal(cliRes.code, 3, cliRes.stderr);
    assert.match(cliRes.stdout, /BLOCKED, needs an answer: permission/);
    assert.match(cliRes.stdout, /it asks: Codex asks to run a command/);
    assert.match(cliRes.stdout, /yes = runcom key 2 y/);
    assert.match(cliRes.stdout, /\| .*mkdir -p \/Users\/x\/probe/);
  });

  test('a pane the caller may NOT read: wait still says blocked, but shows no screen', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: {} }); // pane 2 was not created by pane 1, and nobody has allowed reading it
    fakeAgent(h, 2, { statusAt: null });
    h.panes.get(2).p.process = 'codex';
    h.panes.get(2).proto = { state: 'blocked', text: 'permission', at: Date.now() };
    h.meta[2].screen = () => 'SECRET SCREEN TEXT\n' + CODEX_APPROVAL;
    const cliRes = await cli(['wait', '2', '--timeout', '5'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    h.close();
    assert.equal(cliRes.code, 3, cliRes.stderr);
    assert.match(cliRes.stdout, /BLOCKED/);
    assert.ok(!/SECRET SCREEN TEXT/.test(cliRes.stdout), 'wait showed a screen the caller was never allowed to read');
    assert.match(cliRes.stdout, /read the question: runcom read 2/);
  });
});

// A pane that starts as a shell and, when told to run codex, becomes a Codex that first asks to trust the folder.
function shellThenCodex(h, id, { trustQuestion }) {
  const r = h.panes.get(id);
  const ag = fakeAgent(h, id, { statusAt: 300 });
  const agentWrite = r.p.write;
  const agentScreen = h.meta[id].screen;
  let stage = 'shell';
  let typed = '';
  const ready = () => { stage = 'agent'; r.p.process = 'codex'; r.proto = { state: 'idle', text: '', at: Date.now() }; r.lastOut = Date.now(); };
  r.p.process = 'zsh';
  r.proto = undefined;
  h.meta[id].screen = () => (stage === 'trust' ? CODEX_TRUST : stage === 'agent' ? `${agentScreen()}\n${CODEX_FOOTER}` : '$ ');
  r.p.write = (d) => {
    if (stage === 'shell') {
      r.p.written += d;
      if (d === '\x15') typed = '';
      else if (d !== '\r') typed += d;
      if (d === '\r' && /codex/.test(typed)) {
        h.started = typed;
        setTimeout(() => {
          if (trustQuestion) { stage = 'trust'; r.p.process = 'codex'; r.proto = { state: 'blocked', text: 'permission', at: Date.now() }; r.lastOut = Date.now(); } else ready();
        }, 150);
      }
      return;
    }
    if (stage === 'trust') { r.p.written += d; if (d === '\r') { ag.trusted = true; setTimeout(ready, 150); } return; }
    agentWrite(d);
  };
  return ag;
}

describe('runcom start · one step: start, past the start-up question, brief, confirm', { concurrency: true }, () => {
  test('without --trust it stops at the folder question, presses nothing, and says whose call it is (exit 3)', { timeout: 30000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = shellThenCodex(h, 2, { trustQuestion: true });
    const task = path.join(h.dir, 'task.txt');
    fs.writeFileSync(task, 'Task: do the thing.\n');
    const res = await cli(['start', '2', 'codex', '--task', task], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir, timeout: 25000 });
    h.close();
    assert.equal(res.code, 3, res.stderr + res.stdout);
    assert.match(res.stderr, /Whether to trust a folder is your call/);
    assert.match(res.stderr, /start again with --trust/);
    assert.ok(!ag.trusted, 'the folder was trusted without --trust');
    assert.equal(ag.submissions.length, 0);
    assert.equal(h.started, 'codex -a never -s workspace-write');
  });

  test('with --trust it answers the folder question, waits for "ready", sends the brief with a reply token, and confirms "working"', { timeout: 30000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = shellThenCodex(h, 2, { trustQuestion: true });
    const task = path.join(h.dir, 'task.txt');
    fs.writeFileSync(task, 'Task: do the thing.\n');
    const res = await cli(['start', '2', 'codex', '--trust', '--task', task], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir, timeout: 25000 });
    h.close();
    assert.equal(res.code, 0, res.stderr + res.stdout);
    assert.ok(ag.trusted);
    assert.equal(ag.submissions.length, 1);
    assert.match(ag.submissions[0], /^Task: do the thing\./);
    assert.match(ag.submissions[0], /runcom msg 1 --from 2 --token [0-9a-f]{32} "<your result>"/, 'the report line, with the real driver, pane and token, was not added');
    assert.match(res.stdout, /has started working/);
    assert.match(res.stdout, /runcom wait 2/);
  });

  test('a task that already has its own {token} line is sent as written (no second report line)', { timeout: 30000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = shellThenCodex(h, 2, { trustQuestion: false });
    const task = path.join(h.dir, 'task.txt');
    fs.writeFileSync(task, 'Task: x.\nWhen you finish, run: runcom msg {driver} --from {pane} --token {token} "ok"\n');
    const res = await cli(['start', '2', 'codex', '--task', task], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir, timeout: 25000 });
    h.close();
    assert.equal(res.code, 0, res.stderr + res.stdout);
    assert.equal((ag.submissions[0].match(/runcom msg/g) || []).length, 1);
  });

  test('--ask starts the agent without -a never; --model is passed; an unknown agent is refused before anything is typed', { timeout: 30000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    shellThenCodex(h, 2, { trustQuestion: false });
    const ok = await cli(['start', '2', 'codex', '--ask', '--model', 'gpt-x'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir, timeout: 25000 });
    const started = h.started;
    const bad = await cli(['start', '2', 'emacs'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    h.close();
    assert.equal(ok.code, 0, ok.stderr + ok.stdout);
    assert.equal(started, 'codex -m gpt-x');
    assert.match(ok.stdout, /Next: runcom send 2 --expect codex/);
    assert.equal(bad.code, 1);
    assert.match(bad.stderr, /does not know how to start "emacs"/);
  });

  test('a pane that is busy with another program is refused', { timeout: 15000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'vim' } });
    const res = await cli(['start', '2', 'codex'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    h.close();
    assert.equal(res.code, 1);
    assert.match(res.stderr, /running "vim", not at a shell prompt/);
    assert.equal(h.written(2), '');
  });
});


// A long text given to `send` must arrive whole. Tested on macOS 25.5 with real terminals: a program in raw mode loses nothing however
// late it reads (30 KB after a 3 s pause, one write), and only a line over 1023 bytes in LINE (cooked) mode is dropped, Enter included.
// A starting agent is in line mode for its first moments. So: raw, write at once as always; line mode and a long line, wait for raw
// (bounded), else refuse before typing. The fake pane's `kernel` models exactly that (see harness).
describe('Long text · arrives whole, or send says it did not', { concurrency: true }, () => {
  const PARTS = {
    plain: 'We could call it something short (git, tmux, cmux, …) or a pun on the Unix tools / pipes, e.g. grep/sed/awk; compare, then reply. ',
    special: 'Quote "double" and \'single\', $HOME and ${X} and `backticks` and $(cmd) and back\\slash; (parens), [brackets] {braces} & | < > ! * ? ~ # % ^ ',
    nonascii: 'Ünïcödé — “smart quotes” … 日本語 émoji 🙂 naïve café. ',
    newlines: 'line one\nline two (git, tmux)\n\nline four, after a blank line\n',
  };
  const make = (kind, len) => { let t = ''; while (t.length < len) t += PARTS[kind]; return t.slice(0, len).replace(/\s+$/, '') + '.'; }; // no trailing blanks: the CLI trims them
  const wire = (t) => t.replace(/\r?\n/g, '\r') + '\r'; // what a program should receive: newlines as Enter keys, then the Enter that submits
  const cliIn = (argv, input, { sock, cred, pane, cwd }) => new Promise((resolve) => {
    const env = { PATH: process.env.PATH || '/usr/bin:/bin', HOME: cwd, GRIDTERM_SOCK: sock, GRIDTERM_CALLER_ID: cred, GRIDTERM_PANE: String(pane), LANG: 'en_US.UTF-8' };
    const child = execFile(process.execPath, [CLI, ...argv], { cwd, env, timeout: 60000, encoding: 'utf8' }, (err, stdout, stderr) => resolve({ code: err ? (typeof err.code === 'number' ? err.code : -1) : 0, stdout, stderr }));
    child.stdin.end(input);
  });
  const sleepMs = (ms) => new Promise((r) => setTimeout(r, ms));
  const send = (h, text, via, target = '2') => via === 'argument' ? cli(['send', target, text], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir }) : cliIn(['send', target], text + '\n', { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });

  for (const [what, kernel] of [['reads at once', { readAfter: 0 }], ['reads 1.5 s late', { readAfter: 1500 }], ['reads late and never writes anything (silent)', { readAfter: 1500, echo: false }], ['starts reading after 12 s', { readAfter: 12000 }]]) {
    const lens = kernel.readAfter === 12000 ? [8000] : [200, 1000, 2000, 8000];
    const kinds = kernel.readAfter === 12000 ? ['plain'] : Object.keys(PARTS);
    for (const len of lens) for (const kind of kinds) for (const via of ['argument', 'stdin']) {
      test(`raw mode, ${len} chars of "${kind}" by ${via}, program ${what}: every byte arrives`, { timeout: 90000 }, async () => {
        const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'probe', kernel } });
        const text = make(kind, len);
        const t0 = Date.now();
        const r = await send(h, text, via);
        await sleepMs(kernel.readAfter ? Math.max(100, kernel.readAfter - (Date.now() - t0) + 150) : 100);
        const pane = h.panes.get(2).p;
        const got = pane.received(), dropped = pane.dropped();
        h.close();
        assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
        assert.equal(dropped, 0, 'the terminal had to throw input away');
        assert.equal(got, wire(text), 'the program received something other than what was sent');
      });
    }
  }

  test('three recipients, reading at once, 1.5 s late and 12 s late: all three receive the whole text', { timeout: 60000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'probe', kernel: { readAfter: 0 } }, 3: { createdBy: 1, process: 'probe', kernel: { readAfter: 1500 } }, 4: { createdBy: 1, process: 'probe', kernel: { readAfter: 12000 } } });
    const text = make('plain', 2000);
    const r = await send(h, text, 'argument', '2,3,4');
    await sleepMs(12500);
    const got = [2, 3, 4].map((id) => h.panes.get(id).p.received());
    h.close();
    assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
    got.forEach((g) => assert.equal(g, wire(text)));
  });

  test('bracketed paste in raw mode: the markers wrap the whole text', { timeout: 60000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'probe', bracketed: true, kernel: { readAfter: 1200 } } });
    const text = make('newlines', 4000);
    const r = await send(h, text, 'argument');
    await sleepMs(1400);
    const got = h.panes.get(2).p.received();
    h.close();
    assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
    assert.equal(got, `\x1b[200~${text.replace(/\n/g, '\r')}\x1b[201~\r`);
  });

  test('line mode first, raw after 5 s (a starting agent): send waits, then delivers every byte', { timeout: 60000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'probe', kernel: { readAfter: 0, canonUntil: 5000 } } });
    const text = make('plain', 2000);
    const t0 = Date.now();
    const r = await send(h, text, 'argument');
    const waited = Date.now() - t0;
    await sleepMs(100);
    const pane = h.panes.get(2).p;
    const got = pane.received(), dropped = pane.dropped();
    h.close();
    assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
    // The probe's 5 s began before t0 (longer before on a slow machine). Not waiting takes well under this, and drops bytes.
    assert.ok(waited >= 2500, `send did not wait for raw mode (${waited} ms)`);
    assert.equal(dropped, 0);
    assert.equal(got, wire(text));
  });

  test('line mode and it stays that way: a text with a line over 1000 bytes is refused with nothing typed, whatever the flags', { timeout: 60000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'probe', kernel: { readAfter: 0, canonUntil: 600000 } } }, { cookedWait: 800 });
    const one = await send(h, make('plain', 2000), 'argument');
    const multi = await send(h, `${'x'.repeat(1500)}\nsecond line\nthird line`, 'stdin');
    const wrote = h.written(2);
    h.close();
    for (const r of [one, multi]) {
      assert.equal(r.code, 5, `${r.stdout}${r.stderr}`);
      assert.match(r.stdout, /pane 2: NOT SENT: its terminal is in line mode .*a line of \d+ bytes\. I waited \d+ seconds .*Nothing was typed/);
    }
    assert.match(multi.stdout, /a line of 1500 bytes/, 'the message names the long line, not the whole text');
    assert.equal(wrote, '', 'nothing may be typed when the text cannot arrive whole');
  });

  test('line mode, a long text made of short lines: sent as always (only a long LINE is lost)', { timeout: 60000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'probe', kernel: { readAfter: 0, canonUntil: 600000 } } }, { cookedWait: 800 });
    const text = Array.from({ length: 130 }, (_, i) => `line ${i}: a short line with (parentheses), commas and a slash /`).join('\n');
    const r = await send(h, text, 'stdin');
    await sleepMs(100);
    const pane = h.panes.get(2).p;
    const got = pane.received(), dropped = pane.dropped();
    h.close();
    assert.equal(r.code, 0, `${r.stdout}${r.stderr}`);
    assert.equal(dropped, 0);
    assert.equal(got, wire(text));
  });

  test('a brief that starts with "/" is refused for an agent (it would open the slash-command list) unless --raw; text that merely contains "/" is not', { timeout: 30000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'claude' }, 3: { createdBy: 1, process: 'codex' } });
    const a = await cli(['send', '2', '/compact the work so far'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    const b = await cli(['send', '3', '/private/tmp/x.txt must exist'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    const wroteRefused = h.written(2) + h.written(3);
    const ok = await cli(['send', '2', 'Task: see /private/tmp/x.txt'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    const forced = await cli(['send', '3', '--raw', '/private/tmp/x.txt must exist'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    const w3 = h.written(3);
    h.close();
    assert.notEqual(a.code, 0); assert.notEqual(b.code, 0);
    assert.match(a.stderr + a.stdout, /slash command .*Nothing was typed.*add --raw/s);
    assert.match(b.stderr + b.stdout, /slash command/);
    assert.equal(wroteRefused, '', 'a refused brief must not be typed');
    assert.ok(ok.code === 0 || ok.code === 5, `${ok.stdout}${ok.stderr}`);
    assert.ok(w3.includes('/private/tmp/x.txt must exist'), '--raw sends it anyway');
    assert.ok(forced.code === 0 || forced.code === 5);
  });
});

describe('send guards, as documented · the "/" and "!" first characters, bytes, and start before launch', { concurrency: true }, () => {
  test('runcom start with a task whose first character is "/" refuses BEFORE the agent is started (nothing launched, nothing typed)', { timeout: 30000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = shellThenCodex(h, 2, {});
    const task = path.join(h.dir, 'task.txt');
    fs.writeFileSync(task, '/tmp/notes.md has the details, please read it and summarise.\n');
    const res = await cli(['start', '2', 'codex', '--task', task], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir, timeout: 25000 });
    const bang = path.join(h.dir, 'bang.txt');
    fs.writeFileSync(bang, '!rm nothing\n');
    const res2 = await cli(['start', '2', 'codex', '--task', bang], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir, timeout: 25000 });
    const started = h.started;
    const wrote = h.written(2);
    h.close();
    for (const r of [res, res2]) {
      assert.equal(r.code, 1, r.stderr + r.stdout);
      assert.match(r.stderr, /Nothing was started/);
    }
    assert.match(res.stderr, /slash command/);
    assert.equal(started, undefined, 'the agent was launched');
    assert.equal(wrote, '', 'something was typed into the pane');
    assert.equal(ag.submissions.length, 0);
  });

  test('the refusal of a long line counts bytes and says bytes (a text of é characters)', { timeout: 60000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1, process: 'probe', kernel: { readAfter: 0, canonUntil: 600000 } } }, { cookedWait: 800 });
    const r = await cli(['send', '2', 'é'.repeat(1500)], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
    h.close();
    assert.equal(r.code, 5, r.stdout + r.stderr);
    assert.match(r.stdout, /a line of 3000 bytes\./);
    assert.doesNotMatch(r.stdout, /3000 characters|1023 characters/);
  });

  test('help and brief say that "!" AND any leading "/" are refused for codex and claude, and --raw sends them as they are', async () => {
    const h = await harness({ 1: {} });
    const help = await cli(['help'], { sock: h.sockPath, cwd: h.dir });
    const brief = await cli(['brief'], { sock: h.sockPath, cwd: h.dir });
    h.close();
    assert.match(help.stdout, /starts with "!"\s+or "\/" is refused for codex and claude/);
    assert.match(help.stdout, /--raw sends it as it is/);
    assert.match(brief.stdout, /with "\/" of any kind, a path\s+included/);
    assert.doesNotMatch(brief.stdout, /followed by a command name/);
  });
});

// ======================================================================================================
// A REAL Claude Code (2.1.353, 20 Dec 2026): its process is named "claude.exe", not "claude", and these screens are copies of what it
// showed (scripts/fixtures/agents/). The guards used to look at the bare name only, so on a real Claude Code every one of them was
// inert; the stand-ins above are named "codex" or "claude" and never showed it.
const FIXD = path.join(__dirname, 'fixtures', 'agents');
const real = (n) => fs.readFileSync(path.join(FIXD, n), 'utf8');
function realClaude(h, id, { screenText, state = 'blocked', text = 'trust this folder' } = {}) {
  const r = h.panes.get(id);
  const ag = fakeAgent(h, id, { statusAt: 300 });
  r.p.process = 'claude.exe';
  r.cmd = 'claude --model sonnet';
  r.proto = state ? { state, text, at: Date.now() } : undefined;
  h.meta[id].screen = () => screenText;
  return ag;
}
const BIG = `Task: please read the notes.\n${'More detail of the brief goes here, line after line.\n'.repeat(60)}`;

describe('Real Claude Code (claude.exe): the send guards work on its real screens', { concurrency: true }, () => {
  test('a long brief at the real "Trust this folder?" question: refused, nothing typed (it used to pick "No, exit")', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = realClaude(h, 2, { screenText: real('claude-trust.txt') });
    const res = await h.call(1, 'send', { target: '2', text: BIG });
    const written = h.written(2);
    h.close();
    assert.equal(res.ok, false);
    assert.match(res.error, /waiting for an answer to a question, not for a task/);
    assert.match(res.error, /whether it may work in this folder/);
    assert.match(res.error, /runcom key 2 down enter/, 'it must say the key that means yes: down, enter (plain Enter is "No, exit")');
    assert.equal(written, '');
    assert.equal(ag.submissions.length, 0);
  });

  test('a long brief at the real approval question ("Do you want to proceed?"): refused, nothing typed', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    realClaude(h, 2, { screenText: real('claude-approval.txt'), text: 'approve Bash: touch x' });
    const res = await h.call(1, 'send', { target: '2', text: BIG });
    const written = h.written(2);
    h.close();
    assert.equal(res.ok, false);
    assert.match(res.error, /waiting for an answer/);
    assert.match(res.error, /run a command or change a file/);
    assert.equal(written, '');
  });

  test('"!" and "/" first characters are refused for a real Claude Code, a 3 000-character "!" text included; --raw lets them through', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    realClaude(h, 2, { screenText: real('claude-idle-ghost.txt'), state: 'idle', text: '' });
    const texts = ['!ls -la', `!${'x'.repeat(3000)}`, '/clear', '/Users/x/file please read', `/${'y'.repeat(3000)}`];
    const res = [];
    for (const text of texts) res.push(await h.call(1, 'send', { target: '2', text, enter: false }));
    const writtenRefused = h.written(2);
    const raw = await h.call(1, 'send', { target: '2', text: '!echo hi', enter: false, raw: true });
    const fine = await h.call(1, 'send', { target: '2', text: 'Task: do it', enter: false });
    h.close();
    res.forEach((r, i) => { assert.equal(r.ok, false, `text ${i} was not refused`); assert.match(r.error, /Nothing was typed/); });
    assert.equal(writtenRefused, '', 'something was typed');
    assert.equal(raw.ok, true, raw.error);
    assert.equal(fine.ok, true, fine.error);
  });

  test('an idle real Claude Code with a suggested prompt shown as ghost text is not "blocked": a brief goes in', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = realClaude(h, 2, { screenText: real('claude-idle-ghost.txt'), state: 'idle', text: '' });
    h.meta[2].bracketed = true;
    const res = await h.call(1, 'send', { target: '2', text: BIG });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(ag.submissions.length, 1);
  });

  test('a real Claude Code whose process name is not yet followed by any state report is "unreported", not "typed"', { timeout: 20000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    realClaude(h, 2, { screenText: real('claude-startup-trusted.txt'), state: null });
    const res = await h.call(1, 'send', { target: '2', text: 'Task: one line' });
    h.close();
    assert.equal(res.ok, true, res.error);
    assert.equal(res.results[2], 'unreported');
  });
});

// A pane that starts as a shell and becomes a real Claude Code (claude.exe) that asks the real trust question, with the real behaviour
// of its keys: "No, exit" is highlighted, so Enter alone quits it; down moves the highlight to "Yes, I trust this folder".
function shellThenRealClaude(h, id) {
  const r = h.panes.get(id);
  const ag = fakeAgent(h, id, { statusAt: 300 });
  const agentWrite = r.p.write;
  const agentScreen = h.meta[id].screen;
  let stage = 'shell';
  let typed = '';
  ag.keys = [];
  ag.quit = false;
  r.p.process = 'zsh';
  r.proto = undefined;
  h.meta[id].screen = () => (stage === 'trust' ? real('claude-trust.txt') : stage === 'trust-yes' ? real('claude-trust-after-down.txt') : stage === 'agent' ? `${agentScreen()}\n⏸ manual mode on · ? for shortcuts · ← for agents` : '$ ');
  r.p.write = (d) => {
    if (stage === 'shell') {
      r.p.written += d;
      if (d === '\x15') typed = ''; else if (d !== '\r') typed += d;
      if (d === '\r' && /claude/.test(typed)) {
        h.started = typed;
        setTimeout(() => { stage = 'trust'; r.p.process = 'claude.exe'; r.cmd = 'claude --model sonnet'; r.proto = { state: 'blocked', text: 'trust this folder', at: Date.now() }; r.lastOut = Date.now(); }, 150);
      }
      return;
    }
    if (stage === 'trust' || stage === 'trust-yes') {
      r.p.written += d;
      for (const k of d.match(/\x1b\[[AB]|\r|\x1b|[^\x1b\r]+/g) || []) { // one write can carry several keys
        ag.keys.push(k === '\r' ? 'enter' : k === '\x1b[B' ? 'down' : k === '\x1b[A' ? 'up' : k === '\x1b' ? 'esc' : k);
        if (k === '\x1b[B') stage = 'trust-yes';
        else if (k === '\x1b[A') stage = 'trust';
        else if (k === '\r') {
          if (stage === 'trust-yes') { ag.trusted = true; setTimeout(() => { stage = 'agent'; r.proto = { state: 'idle', text: '', at: Date.now() }; r.lastOut = Date.now(); }, 150); } else { ag.quit = true; stage = 'shell'; r.p.process = 'zsh'; r.proto = undefined; }
        }
      }
      return;
    }
    agentWrite(d);
  };
  return ag;
}

describe('runcom start claude --trust: answers the real trust question with the right keys', { concurrency: true }, () => {
  test('with --trust it presses down, then Enter (never the default "No, exit"), then sends the task and confirms "working"', { timeout: 30000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = shellThenRealClaude(h, 2);
    const task = path.join(h.dir, 'task.txt');
    fs.writeFileSync(task, 'Task: do the thing.\n');
    const res = await cli(['start', '2', 'claude', '--trust', '--task', task], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir, timeout: 25000 });
    h.close();
    assert.equal(res.code, 0, res.stderr + res.stdout);
    assert.deepEqual(ag.keys, ['down', 'enter'], 'the keys that reached Claude Code');
    assert.equal(ag.quit, false, 'Claude Code was quit by pressing Enter on "No, exit"');
    assert.ok(ag.trusted);
    assert.match(res.stdout, /keys pressed: down enter/);
    assert.equal(ag.submissions.length, 1);
    assert.match(ag.submissions[0], /^Task: do the thing\./);
    assert.match(res.stdout, /has started working/);
  });

  test('without --trust it presses nothing and says which keys mean yes (exit 3)', { timeout: 30000 }, async () => {
    const h = await harness({ 1: {}, 2: { createdBy: 1 } });
    const ag = shellThenRealClaude(h, 2);
    const res = await cli(['start', '2', 'claude'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir, timeout: 25000 });
    h.close();
    assert.equal(res.code, 3, res.stderr + res.stdout);
    assert.match(res.stderr, /Whether to trust a folder is your call/);
    assert.match(res.stderr, /runcom key 2 down enter/);
    assert.deepEqual(ag.keys, []);
    assert.equal(ag.quit, false);
  });
});

describe('wait shows the real Claude Code questions with the keys that answer them', { concurrency: true }, () => {
  test('trust question: "yes = runcom key 2 down enter"; approval question: "yes = enter", "no = esc"', { timeout: 20000 }, async () => {
    for (const [file, text, yes] of [['claude-trust.txt', 'trust this folder', 'down enter'], ['claude-approval.txt', 'approve Bash', 'enter']]) {
      const h = await harness({ 1: {}, 2: { createdBy: 1 } });
      realClaude(h, 2, { screenText: real(file), text });
      const res = await cli(['wait', '2', '--timeout', '5'], { sock: h.sockPath, cred: h.creds[1], pane: 1, cwd: h.dir });
      h.close();
      assert.equal(res.code, 3, res.stderr);
      assert.match(res.stdout, new RegExp(`yes = runcom key 2 ${yes}`), res.stdout);
      assert.match(res.stdout, /(no|not now) = runcom key 2 esc/);
    }
  });
});
